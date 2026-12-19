import { difference, offset } from '../geometry/boolean.ts';
import { renderDrills } from '../geometry/drills.ts';
import { boundsOf } from '../geometry/measure.ts';
import type { Polygon } from '../geometry/types.ts';
import { mergeDrillFiles } from '../parsers/merge-drill-files.ts';
import { regionOf, toMm, type FindingDraft } from './findings.ts';
import type { ProductionPackage } from './package.ts';
import { width } from './stencil.ts';

function measure(shape: Polygon) {
  const box = boundsOf(shape.outer);
  const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const length =
    2 * shape.outer.reduce((d, p) => Math.max(d, Math.hypot(center.x - p.x, center.y - p.y)), 0);
  return { shape, box, center, width: width(shape.outer), length };
}

type Feature = ReturnType<typeof measure>;
const distance = (a: Feature, b: Feature) =>
  Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y);

export function checkCutouts(pack: ProductionPackage, design: Polygon[], out: FindingDraft[]) {
  const holes = mergeDrillFiles(pack.drills.filter((f) => f.plated === false));
  const actual = [
    ...pack.profile.holes.map((outer) => ({ outer, holes: [] })),
    ...renderDrills(holes),
  ].map(measure);
  const expected = design.map(measure);
  // 先匹配最近的轮廓，删除某个槽时不挤占相邻未变的槽。
  const pairs = expected
    .flatMap((a) => actual.map((b) => ({ a, b, d: distance(a, b) })))
    .sort((x, y) => x.d - y.d);
  const matched = new Map<Feature, Feature>();
  const used = new Set<Feature>();
  for (const { a, b } of pairs)
    if (!matched.has(a) && !used.has(b)) {
      matched.set(a, b);
      used.add(b);
    }
  function report(kind: string, description: string, a?: Feature, b?: Feature) {
    const feature = (a ?? b)!;
    const intended = (a?.width ?? 0) / 1e6,
      found = (b?.width ?? 0) / 1e6;
    out.push({
      code: 'C3',
      kind,
      severity: 'error',
      layer: 'GKO',
      nets: [],
      refs: [],
      at: toMm(feature.center),
      region: regionOf(feature.box),
      message: `开槽或非金属化孔${description}，设计宽度 ${intended.toFixed(3)} mm，实际 ${found.toFixed(3)} mm`,
      evidence: {
        designWidth_mm: intended,
        actualWidth_mm: found,
        designLength_mm: (a?.length ?? 0) / 1e6,
        actualLength_mm: (b?.length ?? 0) / 1e6,
        designAt: a ? toMm(a.center) : null,
        actualAt: b ? toMm(b.center) : null,
      },
      hint: '核对板框内轮廓和非金属化钻孔的尺寸、位置与导出设置。',
    });
  }
  // 双向包含检查也能发现外框不变的局部收窄。5 μm 覆盖两次圆弧离散误差。
  const tol = 5000;
  for (const a of expected) {
    const b = matched.get(a);
    if (!b) report('missing', '消失', a);
    else if (b.width < a.width - tol) report('narrowed', '变窄', a, b);
    else if (b.length < a.length - tol) report('shortened', '变短', a, b);
    else if (distance(a, b) > tol) report('moved', '移位', a, b);
    else if (
      difference([a.shape], offset([b.shape], tol)).length ||
      difference([b.shape], offset([a.shape], tol)).length
    )
      report('changed', '轮廓变化', a, b);
  }
  for (const b of actual) if (!used.has(b)) report('extra', '多出', undefined, b);
  return {
    checked: Math.max(actual.length, expected.length),
    skipped: 0,
    note:
      (expected.length
        ? `设计有 ${expected.length} 处开槽或非金属化孔`
        : '设计没有开槽或非金属化孔') +
      `，生产文件有 ${actual.length} 处。按轮廓核对，容差 0.005 mm。`,
  };
}
