import type { GerberSegment } from '../model/gerber.ts';
import { fillContour } from './boolean.ts';
import { flattenSegment } from './curves.ts';
import { forEachIntersection } from './intersections.ts';
import { area, signedArea } from './measure.ts';
import type { Point, Polygon, Ring } from './types.ts';

function equal(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

const key = (p: Point) => `${p.x},${p.y}`;

function cutAxis(p: Point, q: Point, previous?: boolean): boolean {
  const horizontal = p.y === q.y;
  if ((!horizontal && p.x !== q.x) || (previous !== undefined && horizontal !== previous))
    throw new Error('同一轮廓的切入线必须全水平或全竖直');
  return horizontal;
}

// §4.11 展开后的 AB 可能已旋转，水平/垂直约束要在块定义的坐标系中核对。
export function checkBlockCuts(segments: GerberSegment[]): void {
  const lines = new Set<string>();
  let horizontal: boolean | undefined;
  for (const s of segments) {
    if (s.kind !== 'draw') continue;
    const start = key(s.start),
      end = key(s.end);
    if (lines.has(end + '/' + start)) horizontal = cutAxis(s.start, s.end, horizontal);
    lines.add(start + '/' + end);
  }
}

/**
 * §4.10.3、§4.10.4.7–9。单个轮廓内只允许成对、反向且完全重合的直切线。
 * 真正自交的轮廓没有规定的图像，不能自动按奇偶填充修复。
 * linear 保留原始直线，不能把圆弧离散出来的弦误认为切入线。
 */
export function contourImage(
  ring: Ring,
  linear: Map<number, [Point, Point]>,
  transformed = false,
): Polygon[] {
  const cuts = new Set<string>();
  const touches = new Set<string>();
  let horizontal: boolean | undefined;
  forEachIntersection([ring], (a, b, kind) => {
    if (kind === 'cross') throw new Error('区域轮廓自交');
    if (kind === 'touch') {
      const p = [a.start, a.end].find((p) => equal(p, b.start) || equal(p, b.end));
      if (!p) throw new Error('区域轮廓顶点落在非相邻边上');
      touches.add(key(p));
      return;
    }
    const original = linear.get(a.index);
    if (!original || !linear.has(b.index) || !equal(a.start, b.end) || !equal(a.end, b.start))
      throw new Error('区域轮廓重叠，切入线须为完全重合、方向相反的直线');
    if (!transformed) horizontal = cutAxis(...original, horizontal);
    for (const point of [a.start, a.end]) {
      const name = key(point);
      if (cuts.has(name)) throw new Error('区域切入线端点重复');
      cuts.add(name);
    }
  });
  for (const name of touches) if (!cuts.has(name)) throw new Error('区域轮廓自接触');
  const signed = signedArea(ring);
  if (!signed) throw new Error('区域轮廓在纳米网格上退化');
  if (!cuts.size) return [{ outer: signed > 0 ? ring : ring.toReversed(), holes: [] }];

  // 每个端点经过两次。立即折返的尖刺只经过一次，额外自接触则超过两次。
  const counts = new Map<string, number>();
  for (const p of ring) {
    const name = key(p);
    if (cuts.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  for (const count of counts.values()) if (count !== 2) throw new Error('区域切入线端点接续异常');

  // 有效切入轮廓的绕数只能为 0 和同号的 ±1。孔若与外环同向，
  // 有向面积之和会与实际填充面积不符。
  const result = fillContour(ring);
  const filled = result.reduce((sum, p) => sum + area(p), 0);
  if (Math.abs(Math.abs(signed) - filled) > Number.EPSILON * filled * (result.length + 1))
    throw new Error('区域切入线两侧轮廓绕向不合法');
  return result;
}

export function regionContour(
  segments: GerberSegment[],
  nm: number,
  transformed: boolean,
): Polygon[] {
  const ring: Ring = [];
  const linear = new Map<number, [Point, Point]>();
  for (const segment of segments) {
    const path = flattenSegment(segment, { toleranceNm: nm });
    if (segment.kind === 'draw') linear.set(ring.length, [segment.start, segment.end]);
    for (let i = 0; i + 1 < path.length; i++) {
      if (!equal(path[i]!, path[i + 1]!)) ring.push(path[i]!);
    }
  }
  return contourImage(ring, linear, transformed);
}
