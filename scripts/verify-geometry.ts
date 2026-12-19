import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  area,
  boundsOf,
  CORE_VERSION,
  extractBoardProfile,
  mergeDrillFiles,
  parseBom,
  parseExcellon,
  parseGerber,
  parseIpcD356,
  parsePickAndPlace,
  pointInPolygon,
  renderLayer,
  type ExcellonFile,
  type DrillSource,
  type GerberFile,
  type GerberObject,
  type Point,
  type Polygon,
  type Ring,
} from '@zeroscrap/core';
import {
  checkAssembly,
  checkHole,
  checkOpening,
  compareCenters,
  distance,
  EDA_ADAPTER_VERSION,
  expectedHoles,
  expectedOpenings,
  expectedProfile,
  expectedTracks,
  limits,
  linePolygon,
  matchStrokes,
  matchTracks,
  outcome,
  parsePoured,
  pouredPolygons,
  record,
  rows,
  toNm,
  withContourWidth,
  type AssemblyFiles,
  type Detail,
  type HoleMm,
  type LayerKind,
  type MeasuredOpening,
  type PouredFill,
  type StrokeMm,
} from '@zeroscrap/eda';
import { difference, union } from '../packages/core/src/geometry/boolean.ts';

const titles: Record<string, string> = {
  parse: '逐文件解析',
  pads: '焊盘与过孔',
  tracks: '走线',
  drills: '钻孔与槽孔',
  profile: '板框与挖槽',
  solder: '阻焊开口',
  paste: '钢网开口',
  ipc: 'IPC-D-356A 测试点',
  pnp: '器件坐标',
  bom: '物料清单',
  pnpConsistency: '坐标表双格式一致性',
  bomConsistency: '物料清单双格式一致性',
  poured: '实际覆铜',
  inner: '内层',
};
const methods = [
  '期望值只取自 data.json。freePads 已包含器件焊盘，层 12 焊盘和通孔过孔分别在两面匹配。坐标与尺寸为 mm，面积为 mm²，角度为度。JSON 中 Ratio 为小数，表格换算为百分数。',
  '两侧独立构造并离散化轮廓，共用纳米整数布尔运算和面积测量。焊盘期望面积用解析公式，开口中心用成像外接框中点，闪光点另行核对。异形钢网偏移仅作记录的条件见逐条说明。',
  '走线按同层双向端点、线宽一对一匹配，不使用注释。有覆铜的层只对匹配走线成像，其余非闪光对象按原顺序归入覆铜。无覆铜的层另检查所有笔画，防止漏报多余或平移的走线。',
  '覆铜比较三项：成像面积、对称差，以及轮廓和辐条逐笔的端点、圆心与线宽。填充坐标单位 10 mil、轮廓描边宽（填充相对 pours 边框内缩量的两倍）是从同次快照得到的实测推断，接口文档未写明。描边宽另由文件的逐笔线宽印证。',
  '面积相对误差和对称差占比均以 EDA 期望面积为分母。孔槽按中心及总长核对，0° 槽沿 X 轴。相同过孔的两份钻孔记录保留来源并单独说明。',
  '阈值按 PLAN §7 的中心和走线面积标准设定。其他尺寸沿用中心容差，线宽相对误差、其他面积及对称差占比沿用面积容差。未核对项和已说明的差异不计作通过，最大值包含已说明的偏差。',
];
type Data = Record<string, unknown>;
type Layer = { name: string; file: GerberFile };
type Details = Record<string, Detail[]>;

const mm = ({ x, y }: Point) => ({ x: x / 1e6, y: y / 1e6 });
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fail = (item: string, reason: string): Detail => ({ item, status: '不达标', reason });
const skipped = (item: string, reason: string): Detail => ({ item, status: '未核对', reason });
const sumArea = (image: Polygon[]) => image.reduce((sum, p) => sum + area(p), 0) / 1e12;
const geometry = { toleranceNm: limits.chordNm };

function parseInputs(root: string) {
  const hashes: Record<string, string> = Object.create(null) as Record<string, string>;
  const details: Detail[] = [];
  const layers = new Map<string, Layer>();
  const drills: ExcellonFile[] = [];
  const headers: NonNullable<AssemblyFiles['headers']> = {};
  const assembly: AssemblyFiles = { headers };
  let data: Data = {};
  let editor = '未获取';
  let pouredError: string | undefined;
  const inputFiles = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(root, join(f.parentPath, f.name)).replaceAll('\\', '/'))
    .filter((name) => !['report.md', 'report.json'].includes(name))
    .sort();
  if (!inputFiles.includes('data.json')) details.push(fail('data.json', '缺少本次导出的 EDA 快照'));
  const seen = new Set<string>();
  function unique(key: string) {
    if (seen.has(key)) throw new Error(`同一导出类型 ${key} 有多个文件，无法唯一核对`);
    seen.add(key);
  }
  for (const item of inputFiles) {
    const name = basename(item),
      ext = extname(name).slice(1).toUpperCase();
    const key = name.split('--')[0]!;
    try {
      const bytes = readFileSync(join(root, item));
      hashes[item] = createHash('sha256').update(bytes).digest('hex');
      let reason: string;
      if (item === 'data.json') {
        data = record(JSON.parse(bytes.toString('utf8')), item);
        reason = 'EDA 图元快照';
      } else if (item === 'summary.json') {
        const summary = record(JSON.parse(bytes.toString('utf8')), item);
        if (summary.export) {
          const info = record(summary.export, 'summary.export');
          if (typeof info.editorVersion === 'string') editor = info.editorVersion;
          const error = rows(info.errors ?? [], 'summary.export.errors').find(
            (r) => r.key === 'poured',
          );
          if (typeof error?.message === 'string') pouredError = error.message;
        }
        reason = '仅取导出工具版本和覆铜读取错误';
      } else if (/^G(?:[TB][LSPO]|KO|DD|DL|BR|BX|[MP]?\d+)$/.test(ext)) {
        const file = parseGerber(bytes, item);
        unique(ext);
        layers.set(ext, { name: item, file });
        reason = `Gerber，${file.objects.length} 个对象`;
      } else if (['DRL', 'XLN', 'XNC'].includes(ext)) {
        const drill = parseExcellon(bytes, item);
        drills.push(drill);
        reason = `钻孔，${drill.holes.length} 个圆孔，${drill.slots.length} 个槽，${drill.routes.length} 条铣削路径`;
      } else if (key === 'ipcD356a' || /^356A?$/.test(ext)) {
        const file = parseIpcD356(bytes, item);
        unique('ipc');
        assembly.ipc = file.testPoints;
        reason = `IPC-D-356A，${file.testPoints.length} 个测试点`;
      } else if (key === 'pnpCsv' || key === 'pnpXlsx' || key === 'bomCsv' || key === 'bomXlsx') {
        unique(key);
        const xlsx = key.endsWith('Xlsx');
        const read = <T>(table: { format: string; header: string[]; records: T[] }) => {
          if ((table.format === 'xlsx') !== xlsx) throw new Error('表格实际格式与导出类型不一致');
          headers[key] = table.header;
          return table.records;
        };
        if (key === 'pnpCsv' || key === 'pnpXlsx')
          assembly[key] = read(parsePickAndPlace(bytes, item));
        else assembly[key] = read(parseBom(bytes, item));
        reason = `${key}，${assembly[key].length} 条记录`;
      } else if (ext === 'JSON' || ext === 'ENET' || name === 'pcb-JLCEDA.txt') {
        JSON.parse(bytes.toString('utf8'));
        reason = '仅解析 JSON 语法，不作几何比较';
      } else {
        details.push({
          item,
          status: '不适用',
          reason:
            ext === 'ZIP'
              ? '压缩容器，逐文件核对解压目录'
              : item.startsWith('netlists/')
                ? '其他网表格式不在本次解析范围'
                : key === 'pcbPreview' || ext === 'TXT'
                  ? '预览图或说明文件'
                  : '无适用的生产文件解析器',
        });
        continue;
      }
      details.push({ item, status: '通过', reason });
    } catch (e) {
      details.push(fail(item, errorText(e)));
    }
  }
  return { details, hashes, data, editor, layers, drills, assembly, pouredError };
}

function imageOf(layer: Layer, objects: GerberObject[]) {
  return renderLayer({ ...layer.file, objects }, { ...geometry, fileName: layer.name });
}
function box(ring: Ring) {
  const { minX, minY, maxX, maxY } = boundsOf(ring);
  return {
    x: (minX + maxX) / 2e6,
    y: (minY + maxY) / 2e6,
    width: (maxX - minX) / 1e6,
    height: (maxY - minY) / 1e6,
  };
}

function openings(
  data: Data,
  layer: Layer | undefined,
  side: number,
  kind: LayerKind,
  item: string,
) {
  const expected = expectedOpenings(data, side, kind);
  const actual: MeasuredOpening[] = [];
  const shapes = new Map<MeasuredOpening, Polygon>();
  const details: Detail[] = [];
  if (layer)
    for (const obj of layer.file.objects) {
      if (kind === 'pads' && obj.kind !== 'flash') continue;
      if (obj.polarity !== 'dark' || (obj.kind !== 'flash' && obj.kind !== 'region')) {
        details.push(fail(item, `第 ${obj.line} 行有无法对应焊盘的 ${obj.polarity} ${obj.kind}`));
        continue;
      }
      const image = imageOf(layer, [obj]);
      if (image.length !== 1) {
        details.push(fail(item, `第 ${obj.line} 行单个开口成像得到 ${image.length} 个独立图形`));
        continue;
      }
      const p = image[0]!;
      const opening = {
        ...box(p.outer),
        line: obj.line,
        kind: obj.kind,
        areaMm2: sumArea(image),
        flash: obj.kind === 'flash' ? mm(obj.position) : undefined,
      };
      shapes.set(opening, p);
      actual.push(opening);
    }
  if (expected.length || actual.length)
    details.push(
      ...compareCenters(
        item,
        expected,
        actual,
        (e, a) =>
          checkOpening(
            `${item} 第 ${a.line} 行`,
            kind,
            e,
            a,
            pointInPolygon(toNm(e), shapes.get(a)!),
          ),
        (e, a) =>
          kind === 'paste' ||
          (Math.abs(e.width - a.width) <= limits.positionMm &&
            Math.abs(e.height - a.height) <= limits.positionMm),
      ),
    );
  if (!details.length) details.push(skipped(item, '该面无对应焊盘或开口'));
  return details;
}

function areaMetrics(expected: Polygon[], actual: Polygon[]) {
  const expectedMm2 = sumArea(expected),
    actualMm2 = sumArea(actual);
  if (expectedMm2 <= 0) throw new Error('期望面积非正，不能计算相对误差');
  const xorMm2 = sumArea(difference(expected, actual)) + sumArea(difference(actual, expected));
  return {
    expectedMm2,
    actualMm2,
    areaErrorRatio: Math.abs(expectedMm2 - actualMm2) / expectedMm2,
    xorMm2,
    xorRatio: xorMm2 / expectedMm2,
  };
}
function areaErrors(metrics: ReturnType<typeof areaMetrics>) {
  const errors = [];
  if (metrics.areaErrorRatio > limits.areaErrorRatio) errors.push('面积误差超限');
  if (metrics.xorRatio > limits.xorRatio) errors.push('对称差占比超限');
  return errors;
}

function profile(data: Data, layer?: Layer): Detail[] {
  const expected = expectedProfile(data);
  const details: Detail[] = [];
  const actual = layer
    ? extractBoardProfile(layer.file, { ...geometry, fileName: layer.name })
    : undefined;
  for (const obj of layer?.file.objects ?? []) {
    if (obj.kind === 'flash' || obj.kind === 'region' || obj.polarity === 'clear')
      details.push(fail('板框', `第 ${obj.line} 行多出非正极性中心线对象`));
  }
  for (const key of ['outer', 'holes'] as const) {
    const item = key === 'outer' ? '板框' : '板内挖槽';
    const rings = actual ? (key === 'outer' ? [actual.outer] : actual.holes) : [];
    const targets = expected[key].map(({ ring, id }) => ({ ...box(ring), id }));
    const observed = rings.map(box);
    if (!targets.length && !observed.length) {
      details.push(
        key === 'outer' ? fail(item, '两侧均无板框') : skipped(item, '两侧均无板内挖槽'),
      );
      continue;
    }
    details.push(
      ...compareCenters(item, targets, observed, (e, a) => {
        const metrics = areaMetrics(
          [{ outer: expected[key][targets.indexOf(e)]!.ring, holes: [] }],
          [{ outer: rings[observed.indexOf(a)]!, holes: [] }],
        );
        const positionMm = distance(e, a),
          widthErrorMm = Math.abs(e.width - a.width),
          heightErrorMm = Math.abs(e.height - a.height);
        const errors = areaErrors(metrics);
        if (Math.max(positionMm, widthErrorMm, heightErrorMm) > limits.positionMm)
          errors.push('尺寸或位置偏差超限');
        return outcome(item, e, a, { positionMm, widthErrorMm, heightErrorMm, ...metrics }, errors);
      }),
    );
  }
  return details;
}

function drillChecks(data: Data, drills: ExcellonFile[]) {
  const expected = expectedHoles(data);
  const merged = mergeDrillFiles(drills);
  const details: Detail[] = merged.routes.map((r) =>
    fail('铣削路径', `第 ${r.line} 行没有对应的 EDA 孔型`),
  );
  const observed: (HoleMm & { sources: DrillSource[] })[] = [];
  for (const hole of [...merged.holes, ...merged.slots]) {
    const { sources, plated } = hole;
    const diameter = hole.diameterNm / 1e6;
    if ('start' in hole) {
      const { start: s, end: e } = hole;
      const dx = e.xNm - s.xNm,
        dy = e.yNm - s.yNm;
      observed.push({
        sources,
        plated,
        diameter,
        x: (s.xNm + e.xNm) / 2e6,
        y: (s.yNm + e.yNm) / 2e6,
        slotLength: diameter + Math.hypot(dx, dy) / 1e6,
        angle: (Math.atan2(dy, dx) * 180) / Math.PI,
      });
    } else observed.push({ sources, plated, diameter, x: hole.xNm / 1e6, y: hole.yNm / 1e6 });
  }
  const checked = compareCenters(
    '钻孔',
    expected,
    observed,
    (e, a) => {
      const result = checkHole(e.slotLength ? '槽孔' : '圆孔', e, a);
      const via = a.sources.filter((s) => /_Via\./i.test(s.fileName));
      if (via.length && !e.via)
        details.push({
          ...fail('过孔钻孔来源', 'Via 文件误列了器件或自由焊盘的孔'),
          expected: e,
          actual: a,
        });
      if (a.sources.length > 1) {
        const duplicate =
          e.via &&
          result.status === '通过' &&
          via.length === 1 &&
          a.sources.length === 2 &&
          a.sources.some((s) => /_PTH_Through\./i.test(s.fileName)) &&
          a.sources.every((s) => Math.abs(e.diameter - s.diameterNm / 1e6) <= limits.positionMm);
        details.push({
          item: '重复钻孔来源',
          actual: a.sources,
          status: duplicate ? '已说明的差异' : '不达标',
          reason: duplicate
            ? 'docs/formats.md §1 记录的 Via 与 PTH 通孔文件重复，已与同一 EDA 过孔核对'
            : '存在未说明的重复加工',
        });
      }
      return result;
    },
    (e, a) => e.plated === a.plated && Math.abs(e.diameter - a.diameter) <= limits.positionMm,
  );
  details.push(...checked);
  return details;
}

function tracks(
  data: Data,
  layer: Layer | undefined,
  side: number,
  item: string,
  hasFill: boolean,
) {
  const expected = expectedTracks(data, side);
  const objects = layer?.file.objects ?? [];
  const draws = objects.flatMap((o, index) => {
    if (o.kind !== 'draw' || o.aperture.kind !== 'C' || o.aperture.hole || o.polarity !== 'dark')
      return [];
    return [
      {
        index,
        line: o.line,
        start: mm(o.start),
        end: mm(o.end),
        width: (o.aperture.diameter * o.transform.scale) / 1e6,
      },
    ];
  });
  const { matched, details } = matchTracks(item, expected, draws);
  const residual = objects.filter((o, i) => o.kind !== 'flash' && !matched.has(i));
  const hasPour =
    !Array.isArray(data.pours) ||
    rows(data.pours, 'pours').some((p) => p.Layer === side) ||
    hasFill;
  if (!hasPour)
    for (const obj of residual) {
      details.push(fail(item, `无覆铜的层多出未配对对象，第 ${obj.line} 行 ${obj.kind}`));
    }
  const strokes = objects.filter((o, i) => matched.has(i) || (!hasPour && o.kind !== 'flash'));
  if (expected.length) {
    const metrics = areaMetrics(
      union(expected.map(linePolygon)),
      layer ? imageOf(layer, strokes) : [],
    );
    details.push(
      outcome(
        item + ' 走线并集',
        { count: expected.length },
        { count: strokes.length, matched: matched.size },
        metrics,
        areaErrors(metrics),
      ),
    );
  } else if (!details.length) details.push(skipped(item, '该层无走线数据'));
  return { residual, details };
}

function copperFill(
  fills: PouredFill[] | undefined,
  layer: Layer | undefined,
  item: string,
  residual: GerberObject[],
): Detail[] {
  const image = layer ? imageOf(layer, residual) : [];
  const actual = {
    areaMm2: sumArea(image),
    objects: residual.map((o) => ({ line: o.line, kind: o.kind, polarity: o.polarity })),
  };
  if (!fills)
    return [
      {
        ...skipped(item, '旧快照无实际填充，pours 仅有边框。列出剩余笔画和区域的成像面积'),
        actual,
      },
    ];
  if (!fills.length)
    return [
      {
        ...(residual.length
          ? fail(item, '文件存在多余覆铜对象')
          : skipped(item, '两侧均无实际覆铜')),
        actual,
      },
    ];
  const expected = union(fills.flatMap((fill) => pouredPolygons(fill, union)));
  const metrics = areaMetrics(expected, image);
  const details = [
    outcome(
      item,
      fills.map(({ paths, segments, ...f }) => ({
        ...f,
        pathCount: paths.length,
        segmentCount: segments.length,
      })),
      actual,
      metrics,
      areaErrors(metrics),
    ),
  ];
  const strokes: StrokeMm[] = fills.flatMap(({ segments, lineWidth }) =>
    lineWidth ? segments.map((segment) => ({ ...segment, width: lineWidth })) : [],
  );
  const drawn: (StrokeMm & { line: number })[] = [];
  for (const o of residual) {
    if (o.kind !== 'draw' && o.kind !== 'arc') continue;
    if (o.aperture.kind !== 'C' || o.aperture.hole || o.polarity !== 'dark') {
      details.push(fail(item, `第 ${o.line} 行的覆铜笔画不是实心圆光圈或极性不为 dark`));
      continue;
    }
    drawn.push({
      line: o.line,
      start: mm(o.start),
      end: mm(o.end),
      width: (o.aperture.diameter * o.transform.scale) / 1e6,
      ...(o.kind === 'arc' && { arc: { center: mm(o.center), clockwise: o.clockwise } }),
    });
  }
  return details.concat(matchStrokes(item, strokes, drawn));
}

function verify(inputs: ReturnType<typeof parseInputs>) {
  const { data, layers, drills, assembly } = inputs;
  const groups: Details = { parse: inputs.details };
  let poured: PouredFill[] | undefined;
  try {
    if (data.poured === null && inputs.pouredError)
      throw new Error('覆铜读取失败，' + inputs.pouredError);
    if ('poured' in data) poured = withContourWidth(parsePoured(data.poured), data.pours);
  } catch (error) {
    groups.poured = [fail('data.json 的 poured', errorText(error))];
  }
  function collect(key: string, item: string, run: () => Detail[]) {
    const results = (groups[key] ??= []);
    try {
      const details = run();
      results.push(...(details.length ? details : [skipped(item, '两侧均无数据')]));
    } catch (e) {
      results.push(fail(item, errorText(e)));
    }
  }
  for (const [side, prefix] of [
    [1, 'GT'],
    [2, 'GB'],
  ] as const) {
    const layer = layers.get(prefix + 'L');
    for (const [kind, suffix] of [
      ['pads', 'L'],
      ['solder', 'S'],
      ['paste', 'P'],
    ] as const) {
      const key = prefix + suffix;
      collect(kind, key, () => openings(data, layers.get(key), side, kind, key));
    }
    const item = prefix + 'L';
    const fills = poured?.filter((f) => f.layer === side);
    let residual: GerberObject[] | undefined;
    collect('tracks', item, () => {
      const result = tracks(data, layer, side, item, !!fills?.length);
      residual = result.residual;
      return result.details;
    });
    if (poured || !('poured' in data))
      collect('poured', item, () =>
        residual ? copperFill(fills, layer, item, residual) : [skipped(item, '走线分类失败')],
      );
  }
  collect('inner', '内层', () => {
    const more = rows(record(data.stackup, 'stackup').layers, 'stackup.layers').filter(
      (r) => r.kind === 'copper' && r.layerId !== 1 && r.layerId !== 2,
    );
    const unknown = [...layers.keys()].filter((k) => /^GP?\d+$/.test(k));
    const extra = ['lines', 'freePads', 'pours', 'poured'].flatMap((k) =>
      Array.isArray(data[k])
        ? rows(data[k], k).filter(
            (r) => r.Layer !== 1 && r.Layer !== 2 && !(k === 'freePads' && r.Layer === 12),
          )
        : [],
    );
    if (more.length || unknown.length || extra.length)
      return [
        {
          ...fail('内层', '存在未支持的层，无法确认对应关系'),
          expected: { layers: more, objects: extra.map((r) => r.PrimitiveId) },
          actual: unknown,
        },
      ];
    return [skipped('内层', '叠层只有外层，样本无内层')];
  });
  collect('drills', '钻孔', () => drillChecks(data, drills));
  collect('profile', '板框', () => profile(data, layers.get('GKO')));
  try {
    Object.assign(groups, checkAssembly(data, assembly));
  } catch (e) {
    for (const key of ['ipc', 'pnp', 'bom', 'pnpConsistency', 'bomConsistency'])
      groups[key] = [fail(titles[key]!, errorText(e))];
  }
  return Object.fromEntries(
    Object.entries(groups).map(([key, details]) => {
      const max: Record<string, number> = {};
      for (const row of details)
        for (const [k, v] of Object.entries(row.metrics ?? {})) max[k] = Math.max(max[k] ?? 0, v);
      const statuses = new Set(details.map((row) => row.status));
      const status = statuses.has('不达标')
        ? '不达标'
        : statuses.has('通过')
          ? '通过'
          : statuses.has('已说明的差异')
            ? '已说明的差异'
            : '未核对';
      const count = (s: Detail['status']) => details.filter((row) => row.status === s).length;
      const counts = {
        passed: count('通过'),
        failed: count('不达标'),
        unchecked: count('未核对'),
        explained: count('已说明的差异'),
        notApplicable: count('不适用'),
      };
      return [key, { title: titles[key]!, status, counts, max, details }] as const;
    }),
  );
}

// 只读当前检出版本，不调用 git，也不依赖任何输入目录中的版本声明。
function commit() {
  try {
    const dir = fileURLToPath(new URL('../.git/', import.meta.url));
    const head = readFileSync(join(dir, 'HEAD'), 'utf8').trim();
    const sha = head.startsWith('ref: refs/')
      ? readFileSync(join(dir, head.slice(5)), 'utf8').trim()
      : head;
    if (/^[0-9a-f]{40,64}$/.test(sha)) return sha;
  } catch {
    /* 源码压缩包等场景无本地版本信息 */
  }
  return '未获取';
}

function reportFor(root: string) {
  const input = relative(process.cwd(), root).replaceAll('\\', '/') || '.';
  const inputs = parseInputs(root);
  const checks = verify(inputs);
  const failed = Object.values(checks).filter((c) => c.status === '不达标').length;
  return {
    input: input.startsWith('..') || input.includes(':') ? basename(root) : input,
    time: new Date().toISOString(),
    commit: commit(),
    versions: {
      node: process.version,
      core: CORE_VERSION,
      eda: EDA_ADAPTER_VERSION,
      editor: inputs.editor,
    },
    limits,
    methods,
    sha256: inputs.hashes,
    failed,
    checks,
  };
}

const metricNames: Record<string, string> = {
  positionMm: '位置偏差',
  flashMm: '闪光点偏差',
  regionOffsetMm: '独立区域偏移（仅记录）',
  widthErrorMm: '宽度偏差',
  heightErrorMm: '高度偏差',
  diameterErrorMm: '孔径偏差',
  lengthErrorMm: '槽长偏差',
  angleDeg: '角度偏差',
  originMm: '参考点偏差',
  pin1Mm: '1 脚偏差',
  areaErrorRatio: '面积相对误差',
  xorRatio: '对称差占比',
  widthErrorRatio: '线宽相对误差',
  xorMm2: '对称差面积',
  expectedMm2: '期望面积',
  actualMm2: '实际面积',
  changedFields: '差异字段数',
  quantityError: '数量偏差',
  chordNm: '离散弦高',
};
function measurements(values: Record<string, number> = {}, separator = '、') {
  return Object.entries(values)
    .map(([k, v]) => {
      const ratio = k.endsWith('Ratio');
      const unit = ratio
        ? '%'
        : k.endsWith('Mm2')
          ? ' mm²'
          : k.endsWith('Mm')
            ? ' mm'
            : k.endsWith('Deg')
              ? '°'
              : k.endsWith('Nm')
                ? ' nm'
                : '';
      return `${metricNames[k] ?? k} ${Number((ratio ? v * 100 : v).toPrecision(8))}${unit}`;
    })
    .join(separator);
}

function markdown(report: ReturnType<typeof reportFor>) {
  const cell = (value?: string) =>
    (value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('|', '\\|')
      .replace(/[\r\n]+/g, ' ');
  function code(value: unknown) {
    if (value === undefined) return '';
    const json = JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'number' ? Number(v.toPrecision(10)) : v,
    );
    return '`' + cell(json).replaceAll('`', '&#96;') + '`';
  }
  const { node, core, eda, editor } = report.versions;
  const lines = [
    '# 导出几何交叉核对',
    '',
    `输入目录 ${cell(report.input)} | 运行时间 ${report.time} | 提交 ${report.commit}`,
    '',
    `Node ${node} | 核心库 ${core} | EDA 适配层 ${eda} | 嘉立创 EDA ${cell(editor)}`,
    '',
    `判定上限为${measurements(report.limits)}。`,
    '',
    ...methods.map((s) => '- ' + s),
    '',
    `## 概览（${report.failed} 项不达标）`,
    '',
    '| 核对项 | 已核对部分 | 通过 | 不达标 | 未核对 | 已说明的差异 | 不适用 | 最大值 |',
    '|---|---|---:|---:|---:|---:|---:|---|',
  ];
  for (const { title, status, counts, max } of Object.values(report.checks)) {
    lines.push(
      `| ${title} | ${status} | ${Object.values(counts).join(' | ')} | ${measurements(max, '<br>') || '—'} |`,
    );
  }
  lines.push('', '## 需关注的条目', '');
  for (const { title, details } of Object.values(report.checks))
    for (const d of details) {
      if (d.status === '通过' || d.status === '不适用') continue;
      lines.push(
        `- **${d.status}** · ${title} · ${cell(d.item)} ${cell(d.reason)} ${measurements(d.metrics)}`,
      );
    }
  lines.push('', '## 输入文件 SHA-256', '', '| 路径 | SHA-256 |', '|---|---|');
  for (const [name, hash] of Object.entries(report.sha256))
    lines.push(`| ${cell(name)} | ${hash} |`);
  for (const { title, details } of Object.values(report.checks)) {
    lines.push(
      '',
      '## ' + title,
      '',
      '| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |',
      '|---|---|---|---|---|---|',
    );
    for (const d of details)
      lines.push(
        `| ${cell(d.item)} | ${d.status} | ${cell(d.reason)} | ${measurements(d.metrics, '<br>')} | ${code(d.expected)} | ${code(d.actual)} |`,
      );
  }
  return lines.join('\n') + '\n';
}

try {
  const [input, option, output, ...rest] = process.argv.slice(2);
  if (
    !input ||
    input.startsWith('--') ||
    rest.length ||
    (option !== undefined && (option !== '--out' || !output))
  )
    throw new Error('用法：npm run verify:geometry -- <spike 运行目录> [--out <目录>]');
  const out = resolve(output ?? 'tmp/verify');
  const report = reportFor(resolve(input));
  const json = JSON.stringify(
    report,
    (_key, value: unknown) =>
      typeof value === 'string'
        ? value.replace(/(?:[a-z]:[\\/]Users|\/Users|\/home)[\\/][^\\/\s"']+/gi, '~')
        : value,
    2,
  );
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'report.json'), json + '\n');
  writeFileSync(join(out, 'report.md'), markdown(JSON.parse(json) as typeof report));
  for (const { title, status, max, details } of Object.values(report.checks)) {
    const notes = details.filter(
      (d) => d.status === '未核对' || d.status === '已说明的差异',
    ).length;
    console.log(
      title,
      status,
      notes ? `（另有 ${notes} 条未核对或已说明的差异）` : '',
      measurements(max),
    );
  }
  if (report.failed) process.exitCode = 1;
} catch (e) {
  console.error(errorText(e));
  process.exitCode = 1;
}
