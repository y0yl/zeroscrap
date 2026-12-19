import { boundsOf } from '../geometry/measure.ts';
import { spatialIndex } from '../geometry/spatial.ts';
import type { Point } from '../geometry/types.ts';
import type { GerberFile } from '../model/gerber.ts';
import type { ExcellonFile } from '../model/excellon.ts';
import { around } from './common.ts';
import { toMm, type FindingDraft } from './findings.ts';
import { displayLayer, layerFiles } from './package.ts';
import { isCopper, plating } from './layers.ts';
import type { CheckInput } from './run.ts';

function corners(points: Point[]) {
  const b = boundsOf(points);
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.maxY },
  ];
}

function anchors(file: GerberFile, artwork: boolean) {
  const points: Point[] = [];
  for (const o of file.objects) {
    if (o.polarity === 'clear') continue;
    if (o.kind === 'flash') points.push(o.position);
    else if (o.kind === 'region') {
      const [a, b] = corners(o.contours.flatMap((c) => c.map((s) => s.start)));
      points.push({ x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
    } else if (artwork) points.push(o.start, o.end);
  }
  return points;
}

function drillPoints(file: ExcellonFile) {
  return [
    ...file.holes.map((p) => ({ x: p.xNm, y: p.yNm })),
    ...file.routes.flatMap((route) =>
      [route.start, ...route.segments.map((s) => s.end)].map((p) => ({ x: p.xNm, y: p.yNm })),
    ),
    ...file.slots.map(({ start: a, end: b }) => ({
      x: (a.xNm + b.xNm) / 2,
      y: (a.yNm + b.yNm) / 2,
    })),
  ];
}

const scales = [
  25.4,
  1 / 25.4,
  ...Array.from({ length: 6 }, (_, i) => [10 ** (i + 1), 10 ** (-i - 1)]).flat(),
];
const unique = (points: Point[]) => [...new Map(points.map((p) => [p.x + ',' + p.y, p])).values()];

// 文件坐标 = 设计坐标 × scale + offset。至少两个不同位置支持同一变换，
// 同一参照点不能投票多次。只对整体失配的层搜索平移，避免单点误差或局部修改触发。
function consensus(actual: Point[], expected: Point[]) {
  const a = unique(actual),
    e = unique(expected);
  if (a.length < 2 || e.length < 2) return;
  const search = spatialIndex(e.map((p) => ({ p, bounds: around(p) })));
  const hits = (scale: number, dx = 0, dy = 0) => {
    const used = new Set<Point>();
    for (const p of a) {
      const q = { x: (p.x - dx) / scale, y: (p.y - dy) / scale };
      const hit = search(around(q, 10000)).find((item) => !used.has(item.p));
      if (hit) used.add(hit.p);
    }
    return used.size;
  };
  const min = Math.max(2, Math.ceil(a.length * 0.8));
  const aligned = hits(1);
  // 等间距阵列整体偏移一个间距时，内部点仍能与邻居对上。用两端共同位移复核。
  if (a.length === e.length && aligned < a.length) {
    const from = boundsOf(e),
      to = boundsOf(a);
    const dx = Math.round((to.minX + to.maxX - from.minX - from.maxX) / 2);
    const dy = Math.round((to.minY + to.maxY - from.minY - from.maxY) / 2);
    if (Math.hypot(dx, dy) > 10000 && hits(1, dx, dy) === a.length)
      return { scale: 1, dx, dy, hits: a.length };
  }
  if (aligned >= min) return { scale: 1, dx: 0, dy: 0, hits: aligned };
  for (const scale of scales) {
    const n = hits(scale);
    if (n >= min && n > aligned) return { scale, dx: 0, dy: 0, hits: n };
  }
  if (aligned > a.length / 4) return;
  const votes = new Map<string, { x: number; y: number; n: number }>();
  // 均匀采样产生候选向量，全量点集复核得票最高的向量。
  const sample = Math.min(a.length, 12);
  for (let i = 0; i < sample; i++) {
    const p = a[Math.floor((i * a.length) / sample)]!;
    for (const q of e) {
      const x = p.x - q.x,
        y = p.y - q.y;
      const key = Math.round(x / 20000) + ',' + Math.round(y / 20000);
      const vote = votes.get(key) ?? { x: 0, y: 0, n: 0 };
      vote.n++;
      vote.x += x;
      vote.y += y;
      votes.set(key, vote);
    }
  }
  for (const v of [...votes.values()].sort((l, r) => r.n - l.n).slice(0, 8)) {
    const dx = Math.round(v.x / v.n),
      dy = Math.round(v.y / v.n);
    if (Math.hypot(dx, dy) <= 10000) continue;
    const n = hits(1, dx, dy);
    if (n >= min) return { scale: 1, dx, dy, hits: n };
  }
  return undefined;
}

export function checkAlignment(
  { package: pack, reference: r, current }: CheckInput,
  blocked: Set<string>,
  out: FindingDraft[],
) {
  const fresh = current && layerFiles(current);
  let checked = 0;
  const skipped: string[] = [];
  function compare(
    key: string,
    file: string,
    points: Point[],
    targets: Point[],
    basis: string,
    alternate?: () => Point[],
  ) {
    let fit = consensus(points, targets);
    if (!fit && alternate) {
      fit = consensus(points, alternate());
      basis = '工程重新导出的同层图形';
    }
    if (!fit) {
      skipped.push(file);
      return;
    }
    checked++;
    const { scale, dx, dy, hits } = fit;
    if (scale === 1 && !dx && !dy) return;
    blocked.add(key);
    const offset = toMm({ x: dx, y: dy });
    const detail =
      scale === 1
        ? `整体偏移 (${offset.x_mm}, ${offset.y_mm}) mm`
        : `坐标比例为 ${Number(scale.toPrecision(7))} 倍`;
    out.push({
      code: 'F3',
      severity: 'error',
      kind: scale === 1 ? 'translation' : 'scale',
      layer: displayLayer(key),
      at: null,
      nets: [],
      refs: [],
      message: `${file} 相对${basis}${detail}（${hits} 个位置吻合）`,
      evidence: { file, basis, scale, offset, hits },
      hint: '检查单位、小数位、补零方式和输出原点。',
    });
  }
  function declaration(key: string, file: string, before: string, after: string) {
    if (before === after) return;
    out.push({
      code: 'F3',
      severity: 'info',
      kind: 'declaration',
      layer: key,
      at: null,
      nets: [],
      refs: [],
      message: `${file} 格式声明与工程导出不同（${before} → ${after}），没有坐标缩放证据`,
      evidence: { file, before, after, scale: null, offset: null },
      hint: '空层没有坐标可比，带小数点的钻孔坐标以实际数值为准。',
    });
  }
  for (const [ext, { fileName, gerber }] of layerFiles(pack)) {
    if (blocked.has(ext)) {
      skipped.push(fileName);
      continue;
    }
    const other = fresh?.get(ext)?.gerber;
    if (ext === 'GKO') {
      compare(
        ext,
        fileName,
        corners(pack.profile.outer),
        r.outline?.length ? corners(r.outline) : [],
        '设计板框外接框',
        current?.outlineFile ? () => corners(current.profile.outer) : undefined,
      );
      continue;
    }
    const artwork = !isCopper(ext) && !/^G[TB][PS]$/.test(ext);
    const points = anchors(gerber, artwork);
    if (!artwork && other && points.length < 2) {
      // 纯走线层没有足够的焊盘中心，改用当场导出的轨迹端点。
      compare(ext, fileName, anchors(gerber, true), anchors(other, true), '工程重新导出的同层图形');
      continue;
    }
    if (artwork) {
      if (other && !points.length && !other.objects.length)
        declaration(
          ext,
          fileName,
          other.unit + ' / ' + other.format.decimal + ' 位',
          gerber.unit + ' / ' + gerber.format.decimal + ' 位',
        );
      compare(ext, fileName, points, other ? anchors(other, true) : [], '工程重新导出的同层图形');
      continue;
    }
    const index = ext.startsWith('GT')
      ? 1
      : ext.startsWith('GB')
        ? r.copperLayers
        : Number(ext.slice(1)) + 1;
    const targets = r.pins
      .filter((p) => p.layers.includes(index) && (!ext.endsWith('P') || !p.hole))
      .map((p) => p.at);
    if (!ext.endsWith('P'))
      for (const h of r.holes) if (index >= h.from && index <= h.to) targets.push(h.at);
    compare(
      ext,
      fileName,
      points,
      targets,
      '设计焊盘和孔心',
      other ? () => anchors(other, false) : undefined,
    );
  }
  for (const file of pack.drills) {
    const key = plating(file);
    const points = drillPoints(file);
    const targets = r.holes
      .filter((h) => file.plated === null || h.plated === file.plated)
      .map((h) => h.at);
    const other = current?.drills.find(
      (f) => f.fileName.split(/[\\/]/).at(-1) === file.fileName.split(/[\\/]/).at(-1),
    );
    if (
      other &&
      other.unit === file.unit &&
      other.format !== file.format &&
      JSON.stringify(points) === JSON.stringify(drillPoints(other))
    )
      declaration(key, file.fileName, String(other.format), String(file.format));
    compare(
      key,
      file.fileName,
      points,
      targets,
      '设计孔心',
      other ? () => drillPoints(other) : undefined,
    );
  }
  return {
    checked,
    skipped: skipped.length,
    note:
      '铜、阻焊、钢网与钻孔按焊盘和孔心核对，板框按外框，丝印和文档等按工程当场导出图形核对。' +
      (skipped.length ? '参照或一致点不足，跳过 ' + skipped.join('、') : ''),
  };
}
