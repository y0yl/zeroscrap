import { union } from './boolean.ts';
import { area, boundsOf } from './measure.ts';
import type { Island, Point, Polygon, Ring } from './types.ts';

function comparePoint(a: Point, b: Point) {
  return a.x - b.x || a.y - b.y;
}
function canonical(ring: Ring): Ring {
  let first = 0;
  for (let i = 1; i < ring.length; i++) {
    if (comparePoint(ring[i]!, ring[first]!) < 0) first = i;
  }
  return ring.slice(first).concat(ring.slice(0, first));
}

function compareRing(a: Ring, b: Ring): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = comparePoint(a[i]!, b[i]!);
    if (order) return order;
  }
  return a.length - b.length;
}

/**
 * 以正宽度接触为连通：共享一条边即合并，只有一点接触时分为两个铜岛。
 * 不用容差膨胀铜面。按外环最左下点、随后各顶点排序，编号不依赖绘制顺序。
 */
export function splitIslands(polygons: Polygon[]): Island[] {
  const ordered = union(polygons)
    .map((p) => ({
      outer: canonical(p.outer),
      holes: p.holes.map(canonical).sort(compareRing),
    }))
    .sort((a, b) => compareRing(a.outer, b.outer));
  return ordered.map((p, i) => ({ ...p, id: i + 1, bounds: boundsOf(p.outer), areaNm2: area(p) }));
}
