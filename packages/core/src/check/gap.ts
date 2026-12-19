import { boundsOf, pointInPolygon } from '../geometry/measure.ts';
import { spatialIndex } from '../geometry/spatial.ts';
import type { Bounds, Point, Polygon } from '../geometry/types.ts';

export interface Gap {
  a: Point;
  b: Point;
  distanceNm: number;
}

interface Edge {
  start: Point;
  end: Point;
  bounds: Bounds;
}

function edgesOf(polygons: readonly Polygon[]): Edge[] {
  const edges: Edge[] = [];
  for (const { outer, holes } of polygons)
    for (const ring of [outer, ...holes]) {
      let start = ring.at(-1)!;
      for (const end of ring) {
        edges.push({ start, end, bounds: boundsOf([start, end]) });
        start = end;
      }
    }
  return edges;
}

function closestOnEdge(p: Point, { start, end }: Edge): Point {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const len2 = dx * dx + dy * dy;
  const t = len2
    ? Math.max(0, Math.min(1, (dx * (p.x - start.x) + dy * (p.y - start.y)) / len2))
    : 0;
  return { x: start.x + t * dx, y: start.y + t * dy };
}

/**
 * 两组互不相交的铜皮之间的最近点对。两组多边形不相交时，最近点对必有一端是顶点，
 * 所以两个方向各做一遍“顶点到边”即可。每次只搜索当前最优距离的方框。
 */
export function nearestGap(left: readonly Polygon[], right: readonly Polygon[]): Gap | undefined {
  const edgesA = edgesOf(left),
    edgesB = edgesOf(right);
  if (!edgesA.length || !edgesB.length) return undefined;
  let best: Gap = { a: edgesA[0]!.start, b: edgesB[0]!.start, distanceNm: Infinity };
  const measure = (p: Point, edge: Edge, flip: boolean) => {
    const q = closestOnEdge(p, edge);
    const distanceNm = Math.hypot(p.x - q.x, p.y - q.y);
    if (distanceNm < best.distanceNm)
      best = flip ? { a: q, b: p, distanceNm } : { a: p, b: q, distanceNm };
  };
  for (const edge of edgesB) measure(edgesA[0]!.start, edge, false);
  const scan = (from: Edge[], to: Edge[], flip: boolean) => {
    const search = spatialIndex(to);
    for (const { start: p } of from) {
      const r = best.distanceNm;
      const box = { minX: p.x - r, maxX: p.x + r, minY: p.y - r, maxY: p.y + r };
      for (const edge of search(box)) measure(p, edge, flip);
    }
  };
  scan(edgesA, edgesB, false);
  scan(edgesB, edgesA, true);
  return best;
}

export function middle(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** 区域内的代表点：质心在区域内就取质心，否则取离质心最近的边界点。 */
export function representativePoint(polygon: Polygon): Point {
  const { outer } = polygon;
  const base = outer[0]!;
  let twice = 0,
    cx = 0,
    cy = 0;
  let prev = outer.at(-1)!;
  for (const p of outer) {
    const ax = prev.x - base.x,
      ay = prev.y - base.y,
      bx = p.x - base.x,
      by = p.y - base.y;
    const cross = ax * by - bx * ay;
    twice += cross;
    cx += (ax + bx) * cross;
    cy += (ay + by) * cross;
    prev = p;
  }
  if (!twice) return base;
  const center = {
    x: Math.round(base.x + cx / (3 * twice)),
    y: Math.round(base.y + cy / (3 * twice)),
  };
  if (pointInPolygon(center, polygon)) return center;
  let best = base,
    distance = Infinity;
  for (const edge of edgesOf([polygon])) {
    const q = closestOnEdge(center, edge);
    const d = Math.hypot(q.x - center.x, q.y - center.y);
    if (d < distance) [best, distance] = [q, d];
  }
  // 边界点取整后可能差不到 1 nm，调用方按含边界处理。
  return { x: Math.round(best.x), y: Math.round(best.y) };
}
