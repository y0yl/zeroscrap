import { orientation } from './measure.ts';
import { spatialIndex } from './spatial.ts';
import type { Bounds, Point, Ring } from './types.ts';

export interface RingEdge {
  bounds: Bounds;
  ringIndex: number;
  /** 起点在轮廓中的下标，末点连回首点。 */
  index: number;
  /** 忽略零长度段后的全局边号，供去重与判断相邻关系。 */
  order: number;
  start: Point;
  end: Point;
}

type Intersection = 'cross' | 'touch' | 'overlap';

// 调用方已确认外接框有交集。两线段共线时，任意一轴的交集有正长度即为重叠。
function classify(a: RingEdge, b: RingEdge): Intersection | undefined {
  const s = orientation(a.start, a.end, b.start);
  const t = orientation(a.start, a.end, b.end);
  if (s * t > 0) return;
  if (s === 0 && t === 0) {
    const left = a.bounds;
    const right = b.bounds;
    return Math.max(left.minX, right.minX) < Math.min(left.maxX, right.maxX) ||
      Math.max(left.minY, right.minY) < Math.min(left.maxY, right.maxY)
      ? 'overlap'
      : 'touch';
  }
  const u = orientation(b.start, b.end, a.start);
  const v = orientation(b.start, b.end, a.end);
  if (u * v > 0) return;
  return s * t < 0 && u * v < 0 ? 'cross' : 'touch';
}

/** 检查路径，默认隐式闭合。忽略零长度段，只排除相邻边在公共端点的正常接触。 */
export function forEachIntersection(
  rings: readonly Ring[],
  visit: (a: RingEdge, b: RingEdge, kind: Intersection) => void,
  closed = true,
): void {
  const edges: RingEdge[] = [];
  const counts: number[] = [];
  for (const [ringIndex, ring] of rings.entries()) {
    const first = edges.length;
    for (const [index, start] of ring.entries()) {
      if (!closed && index === ring.length - 1) break;
      const end = ring[(index + 1) % ring.length]!;
      if (start.x === end.x && start.y === end.y) continue;
      edges.push({
        ringIndex,
        index,
        order: edges.length,
        start,
        end,
        bounds: {
          minX: Math.min(start.x, end.x),
          maxX: Math.max(start.x, end.x),
          minY: Math.min(start.y, end.y),
          maxY: Math.max(start.y, end.y),
        },
      });
    }
    counts.push(edges.length - first);
  }
  const search = spatialIndex(edges);
  for (const a of edges) {
    for (const b of search(a.bounds)) {
      if (b.order <= a.order) continue;
      const kind = classify(a, b);
      if (!kind) continue;
      if (kind === 'touch' && a.ringIndex === b.ringIndex) {
        const offset = b.order - a.order;
        if (offset === 1 || (closed && offset === counts[a.ringIndex]! - 1)) continue;
      }
      visit(a, b, kind);
    }
  }
}
