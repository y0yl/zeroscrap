import type { GerberArc, GerberSegment } from '../model/gerber.ts';
import type { GeometryOptions, Point, Polygon, Ring } from './types.ts';

const TAU = 2 * Math.PI;

export function tolerance(options?: GeometryOptions): number {
  const nm = options?.toleranceNm ?? 1000;
  if (!Number.isFinite(nm) || nm <= 1) throw new RangeError('弦高容差须为大于 1 nm 的有限数');
  return nm;
}

/** 与解析层共用的规则：仅在落到纳米网格时舍入，消除 -0。 */
export function snap(x: number, y: number): Point {
  return { x: Math.round(x) + 0, y: Math.round(y) + 0 };
}

// e = 2r sin²(Δθ/4)，用 asin 避免 r 很大时 1-e/r 舍入成 1。
// 完整圆至少 96 边，正 96 边形面积相对误差约 0.0714%。取 4 的倍数保留轴向极值。
function circleSteps(radius: number, nm: number): number {
  const angle = 4 * Math.asin(Math.sqrt(Math.min(1, (nm - 1) / (2 * radius))));
  const n = Math.max(96, 4 * Math.ceil(TAU / (4 * angle)));
  if (!Number.isFinite(n) || n > 1_000_000) throw new RangeError('单圆离散段数超过上限');
  return n;
}

export function regular(center: Point, radius: number, count: number, angle = 0): Ring {
  const ring: Ring = [];
  for (let i = 0; i < count; i++) {
    const a = angle + (TAU * i) / count;
    ring.push(snap(center.x + radius * Math.cos(a), center.y + radius * Math.sin(a)));
  }
  return ring;
}

/** 同心内外环采用同一分段，避免薄环面积误差放大。 */
export function annulus(center: Point, outer: number, inner: number, nm: number): Polygon {
  const n = circleSteps(outer, nm);
  return {
    outer: regular(center, outer, n),
    holes: inner > 0 ? [regular(center, inner, n).reverse()] : [],
  };
}

/** 圆形光圈的直线扫掠，也用于 O 光圈与 G85 槽。 */
export function capsule(start: Point, end: Point, radius: number, nm: number): Polygon {
  if (start.x === end.x && start.y === end.y) return annulus(start, radius, 0, nm);
  const theta = Math.atan2(end.y - start.y, end.x - start.x);
  const half = circleSteps(radius, nm) / 2;
  const outer: Ring = [];
  for (const center of [end, start]) {
    const angle = theta + ((center === end ? -1 : 1) * Math.PI) / 2;
    for (let i = 0; i <= half; i++) {
      const a = angle + (Math.PI * i) / half;
      outer.push(snap(center.x + radius * Math.cos(a), center.y + radius * Math.sin(a)));
    }
  }
  return { outer, holes: [] };
}

// §4.7.2.2、§4.14：起终点半径有量化差时，与解析器一致，在允许环带中线性插值。
function arcSamples(arc: GerberArc, nm: number, offset: number) {
  const { start, end, center, clockwise, fullCircle } = arc;
  const sx = start.x - center.x,
    sy = start.y - center.y;
  const ex = end.x - center.x,
    ey = end.y - center.y;
  const r0 = Math.hypot(sx, sy),
    r1 = Math.hypot(ex, ey);
  const first = Math.atan2(sy, sx);
  const cross = BigInt(sx) * BigInt(ey) - BigInt(sy) * BigInt(ex);
  let sweep = Math.atan2(Number(cross), sx * ex + sy * ey);
  if (fullCircle) sweep = clockwise ? -TAU : TAU;
  else if (clockwise ? sweep > 0 : sweep < 0) sweep += clockwise ? -TAU : TAU;
  const radius = Math.max(r0, r1) + offset;
  const steps = circleSteps(radius, nm);
  // 极坐标半径变化项对弦插值的附加误差不超过 |Δr Δθ| / (4 n²)。
  let count = Math.max(1, Math.ceil((Math.abs(sweep) * steps) / TAU));
  if (r0 !== r1)
    count = Math.max(
      count,
      Math.ceil(
        Math.sqrt((radius * sweep * sweep + 2 * Math.abs((r1 - r0) * sweep)) / (8 * (nm - 1))),
      ),
    );
  if (count > 1_000_000) throw new RangeError('单弧离散段数超过上限');
  function path(delta: number, round = true): Ring {
    const result: Ring = [];
    for (let i = 0; i <= count; i++) {
      const a = first + (sweep * i) / count;
      const r = Math.max(0, r0 + ((r1 - r0) * i) / count + delta);
      const x = center.x + r * Math.cos(a),
        y = center.y + r * Math.sin(a);
      result.push(round ? snap(x, y) : { x, y });
    }
    if (!delta) {
      result[0] = start;
      result[count] = end;
    }
    return result;
  }
  return { path, r0, r1, sweep };
}

/** 返回中心线（含两端）。保留原始端点，防止相邻线段间出现缝隙。 */
export function flattenSegment(segment: GerberSegment, options?: GeometryOptions): Ring {
  const nm = tolerance(options);
  if (segment.kind === 'draw') return [segment.start, segment.end];
  return arcSamples(segment, nm, 0).path(0);
}

/** §4.7–8 圆弧扫掠。以下各片取并集，端帽重叠、笔宽超过直径也适用。 */
export function* stroke(segment: GerberSegment, radius: number, nm: number): Generator<Polygon> {
  if (!radius) return;
  const { start, end } = segment;
  if (segment.kind === 'draw') {
    yield capsule(start, end, radius, nm);
    return;
  }
  const { path, r0, r1, sweep } = arcSamples(segment, nm, radius);
  if (segment.fullCircle) {
    yield annulus(segment.center, r0 + radius, r0 - radius, nm);
    return;
  }
  if (!sweep) {
    yield annulus(start, radius, 0, nm);
    return;
  }
  if (r0 !== r1) {
    // 非等半径时切线不再与半径垂直。按弦扫掠，中心线和圆帽各占一半
    // 误差预算，保留小数直到扫掠结果落到整数网格，逐段交给成像器。
    const half = (nm + 1) / 2;
    const points = arcSamples(segment, half, radius).path(0, false);
    for (let i = 1; i < points.length; i++) yield capsule(points[i - 1]!, points[i]!, radius, half);
    return;
  }
  const sector = path(radius).concat(r0 > radius ? path(-radius).reverse() : [segment.center]);
  yield { outer: sweep > 0 ? sector : sector.reverse(), holes: [] };
  yield annulus(start, radius, 0, nm);
  yield annulus(end, radius, 0, nm);
}
