import type { Bounds, Point, Polygon, Ring } from './types.ts';

export function boundsOf(ring: Ring): Bounds {
  if (!ring.length) throw new RangeError('空轮廓没有外接框');
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { x, y } of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

// 用局部原点避免远离原点的小图形相消。乘积或累加值超出安全整数时改用 BigInt。
function twiceArea(ring: Ring): bigint {
  if (ring.length < 3) return 0n;
  const base = ring[0]!;
  let prev = ring[1]!;
  let sum = 0,
    wide = 0n;
  for (let i = 2; i < ring.length; i++) {
    const p = ring[i]!;
    const ax = prev.x - base.x,
      ay = prev.y - base.y;
    const bx = p.x - base.x,
      by = p.y - base.y;
    const a = ax * by,
      b = ay * bx;
    if (
      Number.isSafeInteger(a) &&
      Number.isSafeInteger(b) &&
      Number.isSafeInteger(a - b) &&
      Number.isSafeInteger(sum + (a - b))
    ) {
      sum += a - b;
    } else {
      wide += BigInt(ax) * BigInt(by) - BigInt(ay) * BigInt(bx);
    }
    prev = p;
  }
  return wide + BigInt(sum);
}

/** 有向面积，逆时针为正，单位 nm²。 */
export function signedArea(ring: Ring): number {
  return Number(twiceArea(ring)) / 2;
}

/** 净面积（nm²），不依赖各环的方向。 */
export function area(polygon: Polygon): number {
  const abs = (n: bigint) => (n < 0n ? -n : n);
  let sum = abs(twiceArea(polygon.outer));
  for (const hole of polygon.holes) sum -= abs(twiceArea(hole));
  return Number(sum) / 2;
}

/** 左转 +1，右转 -1，共线 0。 */
export function orientation(a: Point, b: Point, c: Point): number {
  const x = b.x - a.x,
    y = b.y - a.y,
    u = c.x - a.x,
    v = c.y - a.y;
  const left = x * v,
    right = y * u;
  if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) return Math.sign(left - right);
  return Math.sign(Number(BigInt(x) * BigInt(v) - BigInt(y) * BigInt(u)));
}

/** 水平射线对顶点用半开区间计数，边界单独报告。 */
export function pointInRing(point: Point, ring: Ring): 'inside' | 'outside' | 'boundary' {
  let inside = false;
  let a = ring.at(-1)!;
  for (const b of ring) {
    if (point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y)) {
      const side = orientation(a, b, point);
      if (side === 0 && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x))
        return 'boundary';
      const upward = a.y <= point.y && b.y > point.y;
      const downward = a.y > point.y && b.y <= point.y;
      if ((upward && side > 0) || (downward && side < 0)) inside = !inside;
    }
    a = b;
  }
  return inside ? 'inside' : 'outside';
}

/** 铜面是闭集，含外环及孔边界，不含孔的内部。 */
export function pointInPolygon(point: Point, polygon: Polygon): boolean {
  return (
    pointInRing(point, polygon.outer) !== 'outside' &&
    !polygon.holes.some((h) => pointInRing(point, h) === 'inside')
  );
}

/** 到实心区域的最短距离（nm），内部为零，孔内到最近孔边。 */
export function distanceToPolygon(point: Point, polygon: Polygon): number {
  if (pointInPolygon(point, polygon)) return 0;
  let min = Infinity;
  for (const ring of [polygon.outer, ...polygon.holes]) {
    let a = ring.at(-1)!;
    for (const b of ring) {
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const u = point.x - a.x,
        v = point.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, (dx * u + dy * v) / len2)) : 0;
      min = Math.min(min, Math.hypot(u - t * dx, v - t * dy));
      a = b;
    }
  }
  return min;
}
