import { intersection, offset, union } from '../geometry/boolean.ts';
import { renderLayer } from '../geometry/layer.ts';
import { area, boundsOf, pointInPolygon } from '../geometry/measure.ts';
import { spatialIndex } from '../geometry/spatial.ts';
import type { Polygon, Ring } from '../geometry/types.ts';
import { around, refOf, uniqueSorted } from './common.ts';
import { toMm, type FindingDraft } from './findings.ts';
import { representativePoint } from './gap.ts';
import type { CheckInput } from './run.ts';

// 允许分格间的筋和常规缩孔，仅在合计覆盖不足期望面积一半时提示。此值是筛查阈值。
const minimumCoverage = 0.5;

function perimeter(ring: Ring) {
  let prev = ring.at(-1)!,
    sum = 0;
  for (const p of ring) {
    sum += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return sum;
}

// 最小卡尺宽度：沿每条外边的法线求投影跨度。凸多边形精确，圆受折线误差影响，
// 凹形和带孔开口只估计整体宽度，无法反映局部细颈和孔边余量。
export function width(ring: Ring) {
  let prev = ring.at(-1)!,
    best = Infinity;
  for (const p of ring) {
    const x = p.y - prev.y,
      y = prev.x - p.x;
    prev = p;
    if (!x && !y) continue;
    let lo = 0,
      hi = 0;
    for (const q of ring) {
      const projection = x * (q.x - p.x) + y * (q.y - p.y);
      lo = Math.min(lo, projection);
      hi = Math.max(hi, projection);
    }
    best = Math.min(best, (hi - lo) / Math.hypot(x, y));
  }
  return best;
}

function openingMetrics(p: Polygon, thicknessMm: number) {
  const areaMm2 = area(p) / 1e12;
  const perimeterMm = [p.outer, ...p.holes].reduce((n, r) => n + perimeter(r), 0) / 1e6;
  const widthMm = width(p.outer) / 1e6;
  return {
    areaMm2,
    perimeterMm,
    widthMm,
    thicknessMm,
    areaRatio: areaMm2 / (perimeterMm * thicknessMm),
    widthRatio: widthMm / thicknessMm,
  };
}

export function checkStencil(
  { reference, package: pack, options }: CheckInput,
  dnp: Set<string>,
  out: FindingDraft[],
  blocked: ReadonlySet<string> = new Set(),
  warnings?: string[],
) {
  const thickness = options?.stencilThicknessMm ?? 0.12;
  const minAreaRatio = options?.minAreaRatio ?? 0.66,
    minWidthRatio = options?.minWidthRatio ?? 1.5;
  if (
    ![thickness, minAreaRatio, minWidthRatio].every(Number.isFinite) ||
    thickness <= 0 ||
    minAreaRatio < 0 ||
    minWidthRatio < 0
  )
    throw new RangeError('钢网厚度须为正数，比例阈值须为非负有限数');
  const openingsByRef = new Map<string, string[]>();
  const allowed = new Set(options?.throughHoleReflowRefs);
  const S1 = {
    checked: 0,
    skipped: 0,
    note: '仅检查贴装器件的表贴焊盘。',
  };
  let inactivePads = 0,
    noPaste = 0,
    unavailable = 0;
  const complete = new Set(reference.components.filter((c) => c.paste?.complete).map((c) => c.ref));
  const S2 = { checked: 0, skipped: 0, note: '按实际开口与焊盘的交叠核对。' };
  const S3 = {
    checked: 0,
    skipped: 0,
    note: `钢网厚度 ${thickness} mm，面积比 ≥ ${minAreaRatio}，宽厚比 ≥ ${minWidthRatio}。`,
  };
  const pads = [
    ...reference.components.flatMap((c) => c.pads),
    ...reference.pins.filter((p) => !p.ref),
  ];
  const unknown = pads.filter(
    (p) => p.ref && !p.hole && !p.layers.some((l) => l === 1 || l === reference.copperLayers),
  );
  if (unknown.length) {
    S1.skipped += unknown.length;
    S1.note += ' 无法确定外层的焊盘跳过。';
  }
  if (reference.source === 'ipc356') S1.note += ' IPC 不含助焊扩展，按焊盘尺寸估算。';
  for (const side of ['top', 'bottom'] as const) {
    if (blocked.has(side === 'top' ? 'GTP' : 'GBP')) continue;
    const layer = side === 'top' ? 'TOP' : 'BOTTOM';
    const index = side === 'top' ? 1 : reference.copperLayers;
    const file = pack.paste[side];
    const openings = (
      file ? renderLayer(file.gerber, { fileName: file.fileName, warnings }) : []
    ).map((p) => ({ p, bounds: boundsOf(p.outer), refs: new Set<string>(), matched: false }));
    const search = spatialIndex(openings);
    const artwork = spatialIndex(
      reference.components.flatMap((c) =>
        (c.paste?.[side] ?? []).map((p) => ({ p, bounds: boundsOf(p.outer) })),
      ),
    );
    const missing: string[] = [];
    for (const pad of pads) {
      if (!pad.layers.includes(index)) continue;
      const id = refOf(pad),
        at = toMm(pad.at);
      const inactive = dnp.has(pad.ref);
      const expansion = pad.pasteExpansionNm ?? 0;
      const automatic = pad.shape
        ? expansion && !pad.hole
          ? offset([pad.shape], expansion)
          : [pad.shape]
        : [];
      // 按铜焊盘关联同面的完整图形，保留超出铜边的部分。并集避免重叠区域重复计面积。
      const drawn = artwork(pad.shape ? boundsOf(pad.shape.outer) : around(pad.at))
        .map(({ p }) => p)
        .filter((p) =>
          pad.shape ? intersection([pad.shape], [p]).length : pointInPolygon(pad.at, p),
        );
      const expected = drawn.length ? union([...automatic, ...drawn]) : automatic;
      const shape = expected.length ? expected : pad.shape ? [pad.shape] : [];
      const bounds = shape.length ? boundsOf(shape.flatMap((p) => p.outer)) : around(pad.at);
      let covered = 0,
        hits = 0,
        throughHoleHits = 0;
      for (const opening of search(bounds)) {
        const overlap = shape.length
          ? intersection(shape, [opening.p]).reduce((sum, p) => sum + area(p), 0)
          : Number(pointInPolygon(pad.at, opening.p));
        if (!overlap) continue;
        covered += overlap;
        hits++;
        if (pad.hole && !drawn.some((p) => intersection([p], [opening.p]).length))
          throughHoleHits++;
        opening.matched = true;
        opening.refs.add(id);
      }
      const base = { layer, at, nets: [], refs: [id] };
      if (inactive && hits) {
        const ids = openingsByRef.get(pad.ref) ?? [];
        ids.push(id);
        openingsByRef.set(pad.ref, ids);
      }
      if (hits && (inactive || (throughHoleHits && !allowed.has(pad.ref)))) {
        out.push({
          ...base,
          code: 'S2',
          severity: inactive ? 'info' : 'error',
          kind: inactive ? 'dnp_opening' : 'through_hole',
          message: `${inactive ? '不贴件' : '通孔'}焊盘 ${id} 有钢网开口`,
          evidence: {
            openings: inactive ? hits : throughHoleHits,
            file: file!.fileName,
            ref: pad.ref,
          },
          hint: inactive ? '确认不贴件是否保留锡膏。' : '核对钢网，通孔回流器件可按位号放行。',
        });
      }
      if (!pad.ref || pad.hole) continue;
      if (inactive) {
        inactivePads++;
        S1.skipped++;
        continue;
      }
      if (pad.shape && !expected.length) {
        S1.skipped++;
        if (!complete.has(pad.ref)) {
          unavailable++;
          continue;
        }
        noPaste++;
        if (hits)
          out.push({
            ...base,
            code: 'S2',
            severity: 'warning',
            kind: 'unexpected_opening',
            message: `表贴焊盘 ${id} 设计上无开口，钢网文件中却有开口`,
            evidence: { openings: hits, file: file!.fileName, ref: pad.ref },
            hint: '核对助焊扩展、封装钢网图形和钢网版本。',
          });
        continue;
      }
      S1.checked++;
      if (!file) {
        missing.push(id);
        continue;
      }
      const full = expected.reduce((sum, p) => sum + area(p), 0);
      if (!full && !S1.note.includes('中心点')) S1.note += ' 无外形时仅查中心点。';
      if (hits && (!full || covered >= minimumCoverage * full)) continue;
      out.push({
        ...base,
        code: 'S1',
        severity: hits ? 'warning' : 'error',
        kind: hits ? 'small_opening' : 'missing_opening',
        message: `焊盘 ${id} ${hits ? '开口面积明显不足' : '缺少钢网开口'}`,
        evidence: {
          file: file.fileName,
          expectedMm2: full ? full / 1e12 : null,
          coveredMm2: covered / 1e12,
          minimumCoverage,
          openings: hits,
        },
        hint: '检查钢网分格、缩孔和助焊扩展。',
      });
    }
    if (missing.length) {
      S2.note += ` 缺少 ${layer} 钢网，此面无法核对。`;
      S3.note += ` 缺少 ${layer} 钢网，此面无法核对。`;
      out.push({
        code: 'S1',
        kind: 'missing_layer',
        severity: 'error',
        layer,
        at: null,
        nets: [],
        refs: uniqueSorted(missing),
        message: `缺少 ${layer} 钢网文件`,
        evidence: { expectedPads: missing.length, extension: side === 'top' ? 'GTP' : 'GBP' },
        hint: '补齐此面的钢网文件。',
      });
    }
    for (const { p, refs, matched } of openings) {
      const base = {
        layer,
        at: toMm(representativePoint(p)),
        nets: [],
        refs: [...refs],
        severity: 'warning' as const,
      };
      S2.checked++;
      if (!matched && !artwork(boundsOf(p.outer)).some((a) => intersection([a.p], [p]).length))
        out.push({
          ...base,
          code: 'S2',
          kind: 'orphan_opening',
          message: '钢网开口不对应任何焊盘',
          evidence: { file: file!.fileName, areaMm2: area(p) / 1e12 },
          hint: '核对开口位置及钢网版本。',
        });
      S3.checked++;
      const metrics = openingMetrics(p, thickness);
      if (metrics.areaRatio < minAreaRatio || metrics.widthRatio < minWidthRatio)
        out.push({
          ...base,
          code: 'S3',
          kind: 'ratio',
          message: `钢网开口面积比 ${metrics.areaRatio.toFixed(3)}，宽厚比 ${metrics.widthRatio.toFixed(3)}`,
          evidence: { ...metrics, minAreaRatio, minWidthRatio, file: file!.fileName },
          hint: '核对开口尺寸与钢网厚度。',
        });
    }
  }
  if (inactivePads) S1.note += ` 不贴件跳过 ${inactivePads} 个焊盘。`;
  if (noPaste) S1.note += ` 设计上无开口，跳过 ${noPaste} 个焊盘。`;
  if (unavailable)
    S1.note += ` 封装源码缺失或解析不完整，且焊盘自带开口已关闭，跳过 ${unavailable} 个焊盘。`;
  const noPads =
    reference.source === 'eda' &&
    !S1.checked &&
    !unavailable &&
    !unknown.length &&
    !blocked.has('GTP') &&
    !blocked.has('GBP') &&
    reference.components.every((c) => c.pads.length || dnp.has(c.ref)) &&
    reference.pins.filter((p) => p.ref).length === pads.filter((p) => p.ref).length;
  if (noPads) S1.note = '没有需要开口的表贴焊盘。' + S1.note;
  if (!S2.checked)
    S2.note = S3.note = noPads
      ? '没有需要开口的表贴焊盘，也没有钢网开口。'
      : pack.paste.top || pack.paste.bottom
        ? '钢网没有开口'
        : '缺少钢网文件';
  return {
    S1: { ...S1, ...(noPads && { noTargets: true }) },
    S2: { ...S2, ...(noPads && !S2.checked && { noTargets: true }) },
    S3: { ...S3, ...(noPads && !S3.checked && { noTargets: true }) },
    openingsByRef,
    incompletePaste: unavailable > 0 || unknown.length > 0,
  };
}
