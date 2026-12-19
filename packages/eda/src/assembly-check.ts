import type { BomRecord, IpcTestPoint, PickAndPlaceRecord, Point, TableRow } from '@zeroscrap/core';

import { compare, distance, outcome } from './geometry-check.ts';
import { limits, milToMm, numeric, rows, str, type Detail } from './verification.ts';

export interface AssemblyFiles {
  ipc?: IpcTestPoint[];
  pnpCsv?: PickAndPlaceRecord[];
  pnpXlsx?: PickAndPlaceRecord[];
  bomCsv?: BomRecord[];
  bomXlsx?: BomRecord[];
  headers?: Partial<Record<'pnpCsv' | 'pnpXlsx' | 'bomCsv' | 'bomXlsx', string[]>>;
}

const position = (row: Record<string, unknown>): Point => ({
  x: milToMm(numeric(row.X, 'X')),
  y: milToMm(numeric(row.Y, 'Y')),
});
const fromNm = (x: number, y: number): Point => ({ x: x / 1e6, y: y / 1e6 });
const optionalPoint = (x?: number | null, y?: number | null) =>
  typeof x === 'number' && typeof y === 'number' ? fromNm(x, y) : null;

// docs/eda-api-notes.md §3：freePads 已含全部器件焊盘；pins 只用于按 ID 归属。
function assemblyData(data: Record<string, unknown>) {
  const pads = rows(data.freePads, 'freePads').map((pad) => ({
    id: str(pad.PrimitiveId, 'freePads.PrimitiveId'),
    pin: str(pad.PadNumber, 'freePads.PadNumber'),
    net: str(pad.Net, 'freePads.Net') || null,
    ...position(pad),
  }));
  const byId = new Map(pads.map((p) => [p.id, p]));
  if (byId.size !== pads.length) throw new Error('data.json 的 freePads.PrimitiveId 重复');
  const owners = new Map<string, string>();
  const components = rows(data.components, 'components').map((c) => {
    const ref = str(c.Designator, 'components.Designator');
    const pins = rows(c.pins, ref + '.pins').map((p) => {
      const id = str(p.PrimitiveId, ref + '.pins.PrimitiveId');
      const pad = byId.get(id);
      if (!pad || owners.has(id)) throw new Error(`data.json 的 ${ref} 无法唯一关联焊盘 ${id}`);
      owners.set(id, ref);
      return pad;
    });
    if (c.Layer !== 1 && c.Layer !== 2) throw new Error(`data.json 的 ${ref} 器件层无法识别`);
    if (typeof c.AddIntoBom !== 'boolean') throw new Error(`data.json 的 ${ref}.AddIntoBom 无效`);
    const first = pins.filter((p) => p.pin === '1');
    if (first.length > 1) throw new Error(`data.json 的 ${ref} 有多个 1 脚，无法唯一定位`);
    return {
      ref,
      ...position(c),
      layer: c.Layer === 1 ? 'T' : 'B',
      angleDeg: numeric(c.Rotation, ref + '.Rotation'),
      pin1: first[0],
      inBom: c.AddIntoBom,
      supplierPart: str(c.SupplierId ?? '', ref + '.SupplierId'),
    };
  });
  const points = [
    ...pads.map((pad) => ({
      ...pad,
      ref: owners.get(pad.id) ?? null,
      feature: owners.has(pad.id) ? 'component' : 'freePad',
    })),
    ...rows(data.vias, 'vias').map((via) => ({
      id: str(via.PrimitiveId, 'vias.PrimitiveId'),
      net: str(via.Net, 'vias.Net') || null,
      ref: null,
      pin: null,
      feature: 'via',
      ...position(via),
    })),
  ];
  return { points, components };
}
type AssemblyData = ReturnType<typeof assemblyData>;

function checkIpc({ points }: AssemblyData, records: IpcTestPoint[]) {
  // docs/formats.md §5：自由焊盘没有位号，VIA 没有引脚。匹配不使用待核对的网络名。
  const actual = records.map(({ feature, ref, pin, net, line, xNm, yNm }) => ({
    feature,
    ref,
    pin,
    net,
    line,
    ...fromNm(xNm, yNm),
  }));
  return compare(
    'IPC 测试点',
    points,
    actual,
    (e, a) =>
      e.feature === a.feature && e.ref === a.ref && e.pin === a.pin ? distance(e, a) : Infinity,
    (e, a) => {
      const positionMm = distance(e, a);
      const errors = [];
      if (positionMm > limits.positionMm) errors.push('测试点偏移超限');
      if (e.net !== a.net) errors.push('网络名不同');
      return outcome(`IPC 第 ${a.line} 行`, e, a, { positionMm }, errors);
    },
    limits.positionMm,
  );
}

function checkPlacement({ components }: AssemblyData, records: PickAndPlaceRecord[], item: string) {
  // docs/formats.md §3：Pad X/Y 为 1 脚。此导出中 Mid、Ref 均按器件 X/Y 核对。
  const actual = records.map((r) => ({
    line: r.line,
    ref: r.designator,
    layer: r.layer,
    angleDeg: r.rotation,
    ...fromNm(r.midXNm, r.midYNm),
    origin: optionalPoint(r.refXNm, r.refYNm),
    pin1: optionalPoint(r.padXNm, r.padYNm),
  }));
  const checks = compare(
    item,
    components,
    actual,
    (e, a) => (e.ref === a.ref ? 0 : Infinity),
    (e, a) => {
      const delta = Math.abs((e.angleDeg - a.angleDeg) % 360);
      const angleDeg = Math.min(delta, 360 - delta);
      const positionMm = distance(e, a);
      const metrics: Record<string, number> = { positionMm, angleDeg };
      const errors = [];
      if (positionMm > limits.positionMm) errors.push('中点偏移超限');
      if (angleDeg > limits.angleDeg) errors.push('角度偏差超限');
      if (e.layer !== a.layer) errors.push('面别不同');
      if (a.origin) {
        metrics.originMm = distance(e, a.origin);
        if (metrics.originMm > limits.positionMm) errors.push('参考点偏移超限');
      } else errors.push('缺少参考点');
      if (e.pin1 && a.pin1) {
        metrics.pin1Mm = distance(e.pin1, a.pin1);
        if (metrics.pin1Mm > limits.positionMm) errors.push('1 脚偏移超限');
      } else if (e.pin1 || a.pin1) errors.push('只有一侧有 1 脚坐标');
      return outcome(item + ' ' + e.ref, e, a, metrics, errors);
    },
  );
  for (const c of components)
    if (!c.pin1) {
      checks.push({ item: item + ' ' + c.ref, status: '未核对', reason: 'EDA 无编号为 1 的焊盘' });
    }
  return checks;
}

function checkBom({ components }: AssemblyData, records: BomRecord[], item: string) {
  // docs/formats.md §4：逐位号展开，重复位号保留为独立记录。
  const expected = components
    .filter((c) => c.inBom)
    .map(({ ref, supplierPart }) => ({ ref, supplierPart }));
  const actual = records.flatMap((r) =>
    r.designators.map((ref) => ({
      ref,
      supplierPart: r.supplierPart,
      line: r.line,
      quantity: r.quantity,
      count: r.designators.length,
    })),
  );
  const checks = compare(
    item,
    expected,
    actual,
    (e, a) => (e.ref === a.ref ? 0 : Infinity),
    (e, a) => {
      const errors = [];
      if (a.quantity !== a.count) errors.push('数量与位号数不同');
      if (e.supplierPart !== a.supplierPart) errors.push('立创编号不同');
      if (!e.supplierPart && !errors.length)
        return {
          item: item + ' ' + e.ref,
          status: '未核对',
          reason: '两侧均无立创编号',
          expected: e,
          actual: a,
        };
      return outcome(
        item + ' ' + e.ref,
        e,
        a,
        { quantityError: Math.abs(a.quantity - a.count) },
        errors,
      );
    },
  );
  for (const c of components)
    if (!c.inBom) {
      checks.push({
        item: item + ' ' + c.ref,
        status: '已说明的差异',
        reason: '器件设置 AddIntoBom=false，不应出现在 BOM 中',
      });
    }
  return checks;
}

// 对照既有导出样本的格式测试，除源行号外，同时比对原始单元格和解析字段。
function consistency<T extends TableRow>(
  item: string,
  csv: T[] | undefined,
  xlsx: T[] | undefined,
  key: (row: T) => string,
  csvHeader?: string[],
  xlsxHeader?: string[],
): Detail[] {
  if (!csv || !xlsx) return [{ item, status: '未核对', reason: '缺少可解析的 CSV 或 XLSX' }];
  const checks = compare(
    item,
    csv,
    xlsx,
    (e, a) => (key(e) === key(a) ? 0 : Infinity),
    (e, a) => {
      const fields = new Set([...Object.keys(e), ...Object.keys(a)]);
      fields.delete('line');
      const changed = [...fields].filter(
        (k) => JSON.stringify(e[k as keyof T]) !== JSON.stringify(a[k as keyof T]),
      );
      return outcome(
        item + ' ' + key(e),
        { csvLine: e.line },
        { xlsxLine: a.line },
        { changedFields: changed.length },
        changed.map((k) => k + ' 不同'),
      );
    },
  );
  if ((csv.length || xlsx.length) && (csvHeader || xlsxHeader)) {
    const same = JSON.stringify(csvHeader) === JSON.stringify(xlsxHeader);
    checks.unshift(outcome(item + ' 表头', csvHeader, xlsxHeader, {}, same ? [] : ['表头不同']));
  }
  return checks;
}

export function checkAssembly(
  data: Record<string, unknown>,
  files: AssemblyFiles,
): Record<string, Detail[]> {
  const eda = assemblyData(data);
  const h = files.headers;
  const pnp = [
    ...checkPlacement(eda, files.pnpCsv ?? [], '坐标 CSV'),
    ...checkPlacement(eda, files.pnpXlsx ?? [], '坐标 XLSX'),
  ];
  if (!eda.components.some((c) => c.layer === 'B'))
    pnp.push({ item: '底层器件', status: '未核对', reason: 'EDA 无底层器件' });
  return {
    ipc: checkIpc(eda, files.ipc ?? []),
    pnp,
    bom: [
      ...checkBom(eda, files.bomCsv ?? [], 'BOM CSV'),
      ...checkBom(eda, files.bomXlsx ?? [], 'BOM XLSX'),
    ],
    pnpConsistency: consistency(
      '坐标 CSV 与 XLSX',
      files.pnpCsv,
      files.pnpXlsx,
      (r) => r.designator,
      h?.pnpCsv,
      h?.pnpXlsx,
    ),
    bomConsistency: consistency(
      'BOM CSV 与 XLSX',
      files.bomCsv,
      files.bomXlsx,
      (r) => r.designators.join(','),
      h?.bomCsv,
      h?.bomXlsx,
    ),
  };
}
