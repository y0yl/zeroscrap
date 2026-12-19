// 所有 clipper2-ts 依赖、方向约定及数值边界都在此处处理。
import {
  Clipper64,
  ClipType,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  PolyTree64,
  type PolyPath64,
} from 'clipper2-ts';
import { boundsOf, signedArea } from './measure.ts';
import { spatialIndex } from './spatial.ts';
import type { Polygon, Ring } from './types.ts';

// JS 版以 Number 表示坐标。给坐标差、两倍坐标留出两位，拒绝越界而非截断。
// 只使用整数接口；布尔交点按库内的 nearest / ties-to-even 量化到 nm。
const limit = Math.floor(Number.MAX_SAFE_INTEGER / 4);
function checkRange(ring: Ring): void {
  for (const { x, y } of ring) {
    if (
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(y) ||
      Math.abs(x) > limit ||
      Math.abs(y) > limit
    )
      throw new RangeError('坐标超出布尔运算的纳米整数范围');
  }
}

function oriented(ring: Ring, positive: boolean): Ring {
  checkRange(ring);
  const ccw = signedArea(ring) > 0;
  return ccw === positive ? ring : ring.toReversed();
}

function paths(polygons: Polygon[]): Ring[] {
  return polygons.flatMap(({ outer, holes }) => [
    oriented(outer, true),
    ...holes.map((h) => oriented(h, false)),
  ]);
}

function clip(
  type: ClipType,
  subjects: Ring[],
  clips: Ring[] = [],
  rule = FillRule.NonZero,
): Polygon[] {
  if (!subjects.length) return [];
  const engine = new Clipper64();
  engine.addSubject(subjects);
  if (clips.length) engine.addClip(clips);
  const tree = new PolyTree64();
  if (!engine.execute(type, rule, tree)) throw new Error('多边形布尔运算失败');
  // PolyTree 区分直接子孔和孔中的独立外轮廓。迭代遍历，允许深层嵌套。
  const result: Polygon[] = [];
  const stack: PolyPath64[] = [tree];
  while (stack.length) {
    const node = stack.pop()!;
    for (let i = 0; i < node.count; i++) {
      const child = node.child(i);
      const holes: Ring[] = [];
      for (let j = 0; j < child.count; j++) {
        const hole = child.child(j);
        holes.push(hole.polygon!);
        stack.push(hole);
      }
      result.push({ outer: child.polygon!, holes });
    }
  }
  return result;
}

/** §4.10.3 单个轮廓独立成像。 */
export function fillContour(ring: Ring): Polygon[] {
  return clip(ClipType.Union, [oriented(ring, true)], [], FillRule.EvenOdd);
}

/** 奇偶图像只用于求异或，不必为大面积铺铜的每个孔再建立一次包含树。 */
export function compareContourFills(ring: Ring) {
  const source = [oriented(ring, true)];
  const nonZero = clip(ClipType.Union, source);
  const engine = new Clipper64();
  engine.addSubject(source);
  const evenOdd: Ring[] = [];
  if (!engine.execute(ClipType.Union, FillRule.EvenOdd, evenOdd))
    throw new Error('多边形布尔运算失败');
  const delta = clip(ClipType.Xor, paths(nonZero), evenOdd, FillRule.EvenOdd);
  return { nonZero, delta };
}

export function difference(subject: Polygon[], cutters: Polygon[]): Polygon[] {
  return clip(ClipType.Difference, paths(subject), paths(cutters));
}

export function intersection(subject: Polygon[], other: Polygon[]): Polygon[] {
  return clip(ClipType.Intersection, paths(subject), paths(other));
}

export function union(polygons: Polygon[]): Polygon[] {
  if (polygons.length <= 256) return clip(ClipType.Union, paths(polygons));
  // 大批量时把不会接触任何其他图形的对象直接分出，避免上万个孤立焊盘
  // 同时进入一次扫描。稠密图层限制候选枚举量，退回整批扫描。
  const items = polygons.map((p) => ({ polygon: p, bounds: boundsOf(p.outer) }));
  const search = spatialIndex(items);
  const isolated: Polygon[] = [];
  const interacting: Polygon[] = [];
  let visits = 0;
  for (const { polygon, bounds } of items) {
    const hits = visits < 16 * items.length ? search(bounds).length : 2;
    visits += hits;
    if (hits > 1) interacting.push(polygon);
    else {
      const outer = oriented(polygon.outer, true);
      if (signedArea(outer))
        isolated.push({ outer, holes: polygon.holes.map((h) => oriented(h, false)) });
    }
  }
  return isolated.concat(clip(ClipType.Union, paths(interacting)));
}

/** §2.3.2 同极性连续批次一起做布尔，既可作用于整层，也可作用于宏内部。 */
export class Painter {
  private image: Polygon[] = [];
  private batch: Polygon[] = [];
  private add = true;
  private vertices = 0;

  paint(add: boolean, polygons: Iterable<Polygon>): void {
    if (add !== this.add) this.flush();
    this.add = add;
    for (const p of polygons) {
      // 在当前对象的行号仍然可用时检查。超大批次增量合并，避免扫描线
      // 同时持有整层所有光圈的顶点和交点。绝不跨过极性变化。
      for (const ring of [p.outer, ...p.holes]) {
        checkRange(ring);
        this.vertices += ring.length;
      }
      this.batch.push(p);
      if (this.vertices >= 262_144) this.flush();
    }
  }

  private flush() {
    if (!this.batch.length) return;
    this.image = this.add
      ? union(this.image.concat(this.batch))
      : difference(this.image, this.batch);
    this.batch = [];
    this.vertices = 0;
  }

  finish(): Polygon[] {
    this.flush();
    return this.image;
  }
}

/** 圆角外扩或内缩，用于比对时留出离散化容差。 */
export function offset(polygons: Polygon[], deltaNm: number): Polygon[] {
  if (!polygons.length) return [];
  const rings = inflatePaths(paths(polygons), deltaNm, JoinType.Round, EndType.Polygon, 2, 1000);
  return clip(ClipType.Union, rings);
}
