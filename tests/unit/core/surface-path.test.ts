import { describe, expect, it } from 'vitest';
import { measureSurfacePaths } from '../../../packages/core/src/geometry/surface-path.ts';
import type { Point, Polygon } from '../../../packages/core/src/geometry/types.ts';

const mm = 1e6;
const point = (x: number, y: number) => ({ x: Math.round(x * mm), y: Math.round(y * mm) });
function rect(x: number, y: number, X: number, Y: number): Polygon {
  return { outer: [point(x, y), point(X, y), point(X, Y), point(x, Y)], holes: [] };
}
const left = rect(-6, -1, -4, 1),
  right = rect(4, -1, 6, 1);
const outline = rect(-15, -15, 15, 15);
const board = (...slots: Polygon[]) => ({ outer: outline.outer, holes: slots.map((s) => s.outer) });
const measure = (profile: Polygon) => measureSurfacePaths([left], [right], profile, [], mm);
function rotate(shape: Polygon) {
  const turn = ({ x, y }: Point) => ({
    x: Math.round((Math.sqrt(3) * x - y) / 2),
    y: Math.round((x + Math.sqrt(3) * y) / 2),
  });
  return { outer: shape.outer.map(turn), holes: shape.holes.map((r) => r.map(turn)) };
}

describe('板面测距', () => {
  it.each([
    [0, 0, 8],
    [2, 0, 2 + 2 * Math.hypot(3, 4)],
    [2, 1, 2 + 2 * Math.hypot(3, 3)],
    [0.8, 0, 8],
    [1, 0, 1 + 2 * Math.hypot(3.5, 4)],
  ])('槽宽 %d mm，中心偏移 %d mm', (width, dy, expected) => {
    const profile = width ? board(rect(-width / 2, -5 + dy, width / 2, 5 + dy)) : outline;
    for (const turn of [(s: Polygon) => s, rotate]) {
      const { clearance, creepage } = measureSurfacePaths(
        [turn(left)],
        [turn(right)],
        turn(profile),
        [],
        mm,
      );
      expect(clearance.lengthNm / mm).toBeCloseTo(8, 5);
      expect(creepage!.lengthNm / mm).toBeCloseTo(expected, 5);
      expect(creepage!.points).toHaveLength(expected === 8 ? 2 : 4);
    }
  });
  it('轴对齐时宽度差 1 nm 也能跨越，两道窄切口拼成宽槽则需绕行', () => {
    expect(measure(board(rect(0, -5, 0.999999, 5))).creepage!.lengthNm / mm).toBe(8);
    const joined = measureSurfacePaths(
      [left],
      [right],
      outline,
      [{ polygon: rect(-0.6, -5, 0, 5) }, { polygon: rect(0, -5, 0.6, 5) }],
      mm,
    );
    expect(joined.creepage!.lengthNm / mm).toBeCloseTo(1.2 + 2 * Math.hypot(3.4, 4), 8);
  });
  it('梯形槽在宽度达到阈值的截面截断', () => {
    const slot = {
      outer: [point(-0.75, -5), point(0.75, -5), point(0.25, 5), point(-0.25, 5)],
      holes: [],
    };
    for (const turn of [(s: Polygon) => s, rotate]) {
      const path = measureSurfacePaths(
        [turn(rect(-6, -3, -4, -2))],
        [turn(rect(4, -3, 6, -2))],
        turn(board(slot)),
        [],
        mm,
      ).creepage!;
      expect(path.lengthNm / mm).toBeCloseTo(1 + 2 * Math.hypot(3.5, 2), 4);
    }
  });
  it('两槽之间仅留 3 mm 板桥，路径穿过桥口', () => {
    const path = measure(board(rect(-1, -14, 1, 2), rect(-1, 5, 1, 14))).creepage!;
    expect(path.lengthNm / mm).toBeCloseTo(2 + 2 * Math.hypot(3, 1), 8);
    expect(path.points.slice(1, -1)).toEqual([point(-1, 2), point(1, 2)]);
  });
  it('两道错位的槽允许经中间 3 mm 桥转向', () => {
    const path = measure(board(rect(-2.5, -14, -1.5, 2), rect(1.5, -2, 2.5, 14))).creepage!;
    expect(path.lengthNm / mm).toBeCloseTo(2 + 2 * Math.hypot(1.5, 1) + Math.hypot(3, 4), 8);
  });
  it('U 形板边缺口不允许经板外抄近路', () => {
    const profile = {
      outer: [
        point(-10, -12),
        point(10, -12),
        point(10, 2),
        point(1, 2),
        point(1, -5),
        point(-1, -5),
        point(-1, 2),
        point(-10, 2),
      ],
      holes: [],
    };
    const path = measure(profile).creepage!;
    expect(path.lengthNm / mm).toBeCloseTo(2 + 2 * Math.hypot(3, 4), 8);
    expect(path.points.slice(1, -1)).toEqual([point(-1, -5), point(1, -5)]);
  });
  it('贯穿板面的非金属化槽切断路径，直线间隙仍有限', () => {
    const result = measureSurfacePaths(
      [left],
      [right],
      outline,
      [{ polygon: rect(-1, -15, 1, 15) }],
      mm,
    );
    expect(result.creepage).toBeNull();
    expect(result.clearance.lengthNm).toBe(8 * mm);
  });
  it('只拦住 2 mm 的宽段，0.5 mm 的窄尾可以跨过', () => {
    const slot = {
      outer: [
        point(-1, -5),
        point(1, -5),
        point(1, 0),
        point(0.25, 0),
        point(0.25, 5),
        point(-0.25, 5),
        point(-0.25, 0),
        point(-1, 0),
      ],
      holes: [],
    };
    for (const turn of [(s: Polygon) => s, rotate]) {
      const profile = turn(board(slot));
      const path = measureSurfacePaths([turn(left)], [turn(right)], profile, [], mm).creepage!;
      expect(path.lengthNm / mm).toBeCloseTo(8, 5);
    }
    const path = measureSurfacePaths(
      [rect(-6, -3, -4, -2)],
      [rect(4, -3, 6, -2)],
      board(slot),
      [],
      mm,
    ).creepage!;
    expect(path.lengthNm / mm).toBeCloseTo(2 + 2 * Math.hypot(3, 2), 8);
  });
  it('圆形非金属化孔按两条切线和圆弧验证，等于 X 时仍挡路', () => {
    const radius = 2;
    const circle = {
      outer: Array.from({ length: 128 }, (_, i) =>
        point(radius * Math.cos((i * Math.PI) / 64), radius * Math.sin((i * Math.PI) / 64)),
      ),
      holes: [],
    };
    const d = Math.hypot(4, 1);
    const angle = Math.PI - 2 * Math.atan2(1, 4) - 2 * Math.acos(radius / d);
    const expected = 2 * Math.sqrt(d * d - radius * radius) + radius * angle;
    const inner = measureSurfacePaths([left], [right], board(circle), [], 2 * radius * mm);
    expect(Math.abs(inner.creepage!.lengthNm / mm - expected)).toBeLessThan(0.05);
    for (const turn of [(s: Polygon) => s, rotate]) {
      const result = measureSurfacePaths(
        [turn(left)],
        [turn(right)],
        turn(outline),
        [{ polygon: turn(circle), diameterNm: 2 * radius * mm }],
        2 * radius * mm,
      );
      const actual = result.creepage!.lengthNm / mm;
      expect(Math.abs(actual - expected)).toBeLessThan(0.05);
      expect(actual).toBeLessThanOrEqual(expected);
      expect(result.clearance.lengthNm / mm).toBeCloseTo(8, 5);
    }
  });
  it('等径圆头槽按刀径而非圆头末端的短弦判宽', () => {
    const ends = [5, -5].flatMap((y, i) =>
      Array.from({ length: 65 }, (_, j) => {
        const angle = Math.PI * (i + j / 64);
        return point(0.5 * Math.cos(angle), y + 0.5 * Math.sin(angle));
      }),
    );
    const cut = { polygon: { outer: ends, holes: [] }, diameterNm: mm };
    expect(
      measureSurfacePaths([left], [right], outline, [cut], mm + 1).creepage!.lengthNm / mm,
    ).toBe(8);
    const path = measureSurfacePaths([left], [right], outline, [cut], mm).creepage!;
    const d = Math.hypot(4, 4);
    const expected = 2 * Math.sqrt(d * d - 0.25) + 0.5 * (1.5 * Math.PI - 2 * Math.acos(0.5 / d));
    expect(Math.abs(path.lengthNm / mm - expected)).toBeLessThan(0.05);
  });
  it('最近直线被挡，其他铜岛的直线可优于绕行', () => {
    const { creepage } = measureSurfacePaths(
      [left, rect(-6, 7, -4, 8)],
      [right, rect(5, 7, 6, 8)],
      board(rect(-1, -5, 1, 5)),
      [],
      mm,
    );
    expect(creepage!.lengthNm / mm).toBe(9);
  });
});

type Box = [number, number, number, number];
type XY = [number, number];

// 独立对照，只处理两条竖直铜边之间的轴对齐矩形，单位 mm。
// 对线段参数 t 分别求落在开区间 (lo,hi) 的范围，两轴有公共内点才穿槽。
function obstructed([x, y]: XY, [X, Y]: XY, [l, b, r, t]: Box) {
  function interval(a: number, z: number, lo: number, hi: number) {
    if (a === z) return lo < a && a < hi ? [-Infinity, Infinity] : [Infinity, -Infinity];
    return [(lo - a) / (z - a), (hi - a) / (z - a)].sort((u, v) => u - v);
  }
  const u = interval(x, X, l, r),
    v = interval(y, Y, b, t);
  return Math.max(0, u[0]!, v[0]!) < Math.min(1, u[1]!, v[1]!) - 1e-12;
}

function exhaustive(slots: Box[], a: number, b: number) {
  const vertices: XY[] = [];
  const ends = [a - 1, a + 1, b - 1, b + 1];
  for (const [l, y, r, Y] of slots) {
    vertices.push([l, y], [l, Y], [r, y], [r, Y]);
    ends.push(y, Y);
  }
  for (const h of ends) {
    vertices.push(
      [-4, Math.max(a - 1, Math.min(a + 1, h))],
      [4, Math.max(b - 1, Math.min(b + 1, h))],
    );
  }
  const d = vertices.map((p) =>
    vertices.map((q) =>
      slots.some((slot) => obstructed(p, q, slot))
        ? Infinity
        : Math.hypot(p[0] - q[0], p[1] - q[1]),
    ),
  );
  for (const k of d.keys())
    for (const row of d) for (const j of d.keys()) row[j] = Math.min(row[j]!, row[k]! + d[k]![j]!);
  let best = Infinity;
  for (const [i, p] of vertices.entries())
    if (p[0] === -4)
      for (const [j, q] of vertices.entries()) if (q[0] === 4) best = Math.min(best, d[i]![j]!);
  return best;
}

it('240 组固定种子布局与未裁剪的全量可见性图及 Floyd 最短路一致', () => {
  let seed = 39571;
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  }
  let worst = 0;
  for (let trial = 0; trial < 240; trial++) {
    const a = (random(81) - 40) / 10,
      b = (random(81) - 40) / 10;
    const slots: Box[] = [];
    for (let i = 0; i < 4; i++) {
      if (random(5) === 0) continue;
      const x = -3.8 + 2 * i + random(3) / 10,
        y = (random(121) - 80) / 10;
      slots.push([x, y, x + 1 + random(6) / 10, y + 1 + random(90) / 10]);
    }
    const expected = exhaustive(slots, a, b);
    const profile = board(...slots.map((s) => rect(...s)));
    const path = measureSurfacePaths(
      [rect(-6, a - 1, -4, a + 1)],
      [rect(4, b - 1, 6, b + 1)],
      profile,
      [],
      mm,
    ).creepage!;
    const error = Math.abs(expected - path.lengthNm / mm);
    expect(error, JSON.stringify({ a, b, slots })).toBeLessThan(1e-8);
    worst = Math.max(worst, error);
  }
  console.info('240 组矩形槽最大绝对误差 (mm)', worst);
});
