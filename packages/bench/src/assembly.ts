import {
  parseBom,
  parsePickAndPlace,
  parseGerber,
  pointInPolygon,
  renderLayer,
  unzipPackage,
  type PackageFile,
  type PickAndPlaceRecord,
} from '@zeroscrap/core';
import { buildReference, fileBytes, type ProductionExport } from '@zeroscrap/eda';
import { planAssembly, type AssemblyFault, type AssemblyKind } from './faults/assembly.ts';
import { editBom, editPlacements, addOpening, removeOpening } from './faults/files.ts';

const bomRows = (source: ProductionExport) =>
  parseBom(fileBytes(source.files.bomCsv, 'BOM'), 'bom.csv').records;
const placements = (source: ProductionExport) =>
  parsePickAndPlace(fileBytes(source.files.pnpCsv, '坐标文件'), 'pnp.csv').records;

export function planAssemblyFaults(
  clean: ProductionExport,
  seed: string,
  kinds: readonly AssemblyKind[],
) {
  const bom = new Set(bomRows(clean).flatMap((r) => r.designators));
  const rows = new Set(placements(clean).map((r) => r.designator));
  const parts = buildReference(clean.data).components.flatMap((c) => {
    const { ref, origin, side, rotation, footprint, pads } = c;
    return c.mounted &&
      origin &&
      side &&
      rotation !== null &&
      footprint &&
      bom.has(ref) &&
      rows.has(ref)
      ? [{ ref, origin, side, rotation, footprint, pads }]
      : [];
  });
  return planAssembly(parts, seed, kinds);
}

function verifyPlacement(f: AssemblyFault, a: PickAndPlaceRecord, b: PickAndPlaceRecord) {
  if (f.kind === 'side' && b.layer !== a.layer && a.layer === f.correct.side)
    return `面别由 ${a.layer} 改为 ${b.layer}`;
  if (
    f.kind === 'offset' &&
    b.midXNm - a.midXNm === 500000 &&
    b.refXNm! - a.refXNm! === 500000 &&
    b.padXNm! - a.padXNm! === 500000 &&
    b.midYNm === a.midYNm &&
    b.refYNm === a.refYNm &&
    b.padYNm === a.padYNm
  )
    return 'Mid、Ref、Pad 的 X 均增加 0.5 mm，Y 不变';
  if (
    f.correct.rotation !== undefined &&
    Math.abs(f.correct.rotation - a.rotation) < 1e-6 &&
    (b.rotation - a.rotation + 360) % 360 === (f.kind === 'rotate_90' ? 90 : 180)
  )
    return `角度由 ${a.rotation}° 改为 ${b.rotation}°，${a.footprint}`;
  throw new Error(f.ref + ' 坐标改写未生效');
}

export function editStencil(file: PackageFile, f: AssemblyFault) {
  const { name, bytes } = file;
  const at = { x: Math.round(f.at!.x_mm * 1e6), y: Math.round(f.at!.y_mm * 1e6) };
  const text = Buffer.from(bytes).toString('latin1');
  const before = parseGerber(bytes, name);
  const hits = before.objects.filter(
    (o) =>
      (o.kind === 'region' || o.kind === 'flash') &&
      o.polarity === 'dark' &&
      renderLayer({ ...before, objects: [o] }).some((p) => pointInPolygon(at, p)),
  );
  const remove = f.kind === 'missing_opening';
  if (hits.length !== Number(remove))
    throw new Error(`${name} 在 ${f.refs[0]} 有 ${hits.length} 个开口`);
  const changed = remove ? removeOpening(text, hits[0]!.line) : addOpening(text, f.at!);
  const result = Buffer.from(changed, 'latin1');
  const after = parseGerber(result, name);
  const covered = renderLayer(after).some((p) => pointInPolygon(at, p));
  if (covered === remove || after.objects.length !== before.objects.length + (remove ? -1 : 1))
    throw new Error(name + ' 钢网改写未生效 ' + f.refs[0]);
  return { name, bytes: result };
}

/** 在内存里改导出文件。设计标注来自副本，BOM 仍取原板。重新解析确认后才登记为有效。 */
export function applyAssemblyFaults(
  clean: ProductionExport,
  plan: readonly AssemblyFault[],
  copy?: ProductionExport,
) {
  const base = copy ?? clean;
  const source: ProductionExport = {
    ...base,
    files: { ...base.files, bomCsv: clean.files.bomCsv ?? null },
  };
  const files = unzipPackage(fileBytes(base.files.gerber, 'Gerber'), 'gerber.zip');
  const replace = (key: 'pnpCsv' | 'bomCsv', bytes: Buffer) => {
    source.files[key] = {
      ...source.files[key]!,
      base64: bytes.toString('base64'),
      size: bytes.length,
    };
  };
  const moves = plan.filter((f) => f.expected.startsWith('A'));
  const bom = plan.filter((f) => f.expected === 'B1' || f.expected === 'B2');
  if (moves.length)
    replace('pnpCsv', editPlacements(fileBytes(base.files.pnpCsv, '坐标文件'), moves));
  if (bom.length) replace('bomCsv', editBom(fileBytes(clean.files.bomCsv, 'BOM'), bom));
  const original = placements(base),
    edited = placements(source);
  const originalRows = bomRows(clean);
  const rows = bomRows(source);
  if (rows.some((r) => r.quantity !== r.designators.length))
    throw new Error('改写后 BOM 数量与位号数不同');
  const faults = plan.map((f) => {
    const { kind, ref } = f;
    let reason: string;
    let line: number | undefined;
    if (moves.includes(f)) {
      const a = original.find((r) => r.designator === ref),
        b = edited.find((r) => r.designator === ref);
      if (!a || !b) throw new Error('坐标文件缺少 ' + ref);
      line = b.line;
      reason = verifyPlacement(f, a, b);
    } else if (kind === 'missing_opening' || kind === 'extra_opening') {
      const i = files.findIndex((file) =>
        file.name.toUpperCase().endsWith(f.layerId === 1 ? '.GTP' : '.GBP'),
      );
      if (i < 0) throw new Error('没有找到对应钢网层');
      files[i] = editStencil(files[i]!, f);
      reason =
        kind === 'missing_opening'
          ? '贴片焊盘中心由一个开口变为无开口'
          : '通孔焊盘中心由无开口变为有开口';
    } else {
      const previous = originalRows.filter((r) => r.designators.includes(ref));
      const matches = rows.filter((r) => r.designators.includes(ref));
      line = matches[0]?.line;
      if (
        previous.length !== Number(kind !== 'extra_ref') ||
        matches.length !== Number(kind !== 'missing_ref')
      )
        throw new Error('BOM 位号变化不符 ' + ref);
      if (kind === 'dnp') {
        if (
          !copy ||
          buildReference(copy.data).components.find((c) => c.ref === ref)?.mounted !== false ||
          bomRows(copy).some((r) => r.designators.includes(ref))
        )
          throw new Error('副本未排除不贴件 ' + ref);
        reason = '副本标记不加入 BOM，副本 BOM 无此位号，原板 BOM 有此位号';
      } else if (kind === 'footprint') {
        if (matches[0]!.footprint !== f.correct.footprint + '_ALT')
          throw new Error('BOM 封装变化不符 ' + ref);
        reason = `封装由 ${f.correct.footprint} 改为 ${matches[0]!.footprint}`;
      } else
        reason =
          kind === 'extra_ref'
            ? '原板无此位号，BOM 新增一处，数量同步'
            : '原板含此位号，BOM 已删除，数量同步';
    }
    return { ...f, line, valid: true, evidence: `重新解析确认 ${f.refs[0]}：${reason}` };
  });
  return { source, files, faults };
}
