import type { GerberArc, GerberPoint, GerberSegment } from '../model/gerber.ts';
import type { GerberContext } from './gerber-common.ts';

function samePoint(a: GerberPoint, b: GerberPoint): boolean {
  return a.x === b.x && a.y === b.y;
}

// §4.2.2 允许 6 位整数和 6 位小数，纳米坐标的乘积可能超过安全整数范围。
function cross(ax: number, ay: number, bx: number, by: number): bigint {
  return BigInt(ax) * BigInt(by) - BigInt(ay) * BigInt(bx);
}

function dot(ax: number, ay: number, bx: number, by: number): bigint {
  return BigInt(ax) * BigInt(bx) + BigInt(ay) * BigInt(by);
}

/** §4.7.2 先在 FS 整数网格中求圆心，避免微英寸换算时两次取整。 */
export function makeGerberArc(
  ctx: GerberContext,
  start: GerberPoint,
  end: GerberPoint,
  i: number,
  j: number,
  clockwise: boolean,
  singleQuadrant: boolean,
): GerberArc {
  // §4.7.2.2 圆心不能落在任一端点上。§8.1.10 单象限的 I/J 是无符号距离。
  if (i === 0 && j === 0) ctx.fail('ARC_CENTER', '圆弧半径为零，圆心与起点重合');
  if (singleQuadrant && (i < 0 || j < 0)) {
    ctx.fail('ARC_OFFSET', 'G74 单象限圆弧的 I 和 J 距离不能为负');
  }

  const coincident = samePoint(start, end);
  const radius = Math.hypot(i, j);
  // §4.7.2.2 未规定数值阈值，取坐标取整能造成的最大半径差：起点、终点和 I/J 各自取整到网格，
  // 每个点最多偏 √2/2 格。起点侧半径只含 I/J 的误差，终点侧含三者，合计 4 × √2/2 = 2√2 格。
  const tolerance = 2 * Math.SQRT2;
  let center: GerberPoint | undefined;
  let deviation = Infinity;

  // §4.7.2 G75 偏移有符号。§8.1.10 G74 枚举符号，按方向和夹角筛选后
  // 取半径差最小的候选。同端点 G74 是 0°，此时任一候选的图像相同。
  for (const dx of singleQuadrant && i !== 0 ? [i, -i] : [i]) {
    for (const dy of singleQuadrant && j !== 0 ? [j, -j] : [j]) {
      const candidate = { x: start.x + dx, y: start.y + dy };
      const ex = end.x - candidate.x;
      const ey = end.y - candidate.y;
      if (!coincident) {
        const turn = cross(-dx, -dy, ex, ey);
        const projection = dot(-dx, -dy, ex, ey);
        // §4.7.2.2 共线时仅允许圆心严格介于两端点间的半圆。
        if (turn === 0n && projection >= 0n) continue;
        if (singleQuadrant) {
          if (clockwise ? turn >= 0n : turn <= 0n) continue;
          if (projection < 0n) continue;
        }
      }
      const error = Math.abs(Math.hypot(ex, ey) - radius);
      if (error < deviation) {
        center = candidate;
        deviation = error;
      }
    }
  }
  if (!center) {
    return ctx.fail(
      'ARC_CENTER',
      singleQuadrant
        ? 'G74 圆弧找不到符合方向且圆心角不超过 90° 的圆心'
        : '圆弧圆心与端点共线且未严格位于两端点之间',
    );
  }
  if (deviation > tolerance) {
    ctx.fail(
      'ARC_RADIUS',
      `圆弧两端半径相差 ${deviation.toFixed(3)} 个坐标单位，超过取整误差上限 ${tolerance.toFixed(3)} 格`,
    );
  }
  return {
    kind: 'arc',
    line: ctx.line,
    start,
    end,
    center,
    clockwise,
    fullCircle: coincident && !singleQuadrant,
  };
}

// §4.7.2.2、§4.10.3 在弦的叉积之外，加上有向弓形面积的两倍。
// 对半径略有偏差的弧，在允许的环带中取半径随角度线性变化的曲线。
function arcAreaCorrection({ start, end, center, clockwise, fullCircle }: GerberArc): number {
  const sx = start.x - center.x;
  const sy = start.y - center.y;
  const ex = end.x - center.x;
  const ey = end.y - center.y;
  const r0 = Math.hypot(sx, sy);
  const r1 = Math.hypot(ex, ey);
  let theta = Math.atan2(Number(cross(sx, sy, ex, ey)), Number(dot(sx, sy, ex, ey)));
  if (fullCircle || (clockwise ? theta > 0 : theta < 0)) theta += (clockwise ? -2 : 2) * Math.PI;
  // 极小圆心角直接相减会因消去误差把窄弓形当作零面积。
  const excess = Math.abs(theta) < 1e-4 ? theta ** 3 / 6 : theta - Math.sin(theta);
  return r0 * r1 * excess + ((r0 - r1) ** 2 * theta) / 3;
}

// §4.10.2–3 连续性由 D01 状态机保证。这里只做闭合、整圆和面积检查，
// 不离散化圆弧，也不在解析阶段做任意两段的相交测试。
export function validateGerberContour(
  ctx: GerberContext,
  segments: readonly GerberSegment[],
  transformed = false,
): void {
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last) return ctx.fail('EMPTY_CONTOUR', '区域轮廓缺少有效线段或圆弧');
  if (!samePoint(first.start, last.end))
    ctx.fail('OPEN_CONTOUR', '区域轮廓未闭合，首尾坐标必须相同');

  let chords = 0n;
  let curves = 0;
  let magnitude = 0;
  for (const [index, segment] of segments.entries()) {
    const { start, end } = segment;
    chords += cross(start.x, start.y, end.x, end.y);
    if (segment.kind === 'arc') {
      // §4.10.3 整圆必须单独成轮廓，或位于水平/竖直切入线末端。
      // §4.11 原始方向已在块定义时校验，块旋转后切入线可能不再平行于坐标轴。
      if (!transformed && segment.fullCircle && segments.length > 1) {
        const previous = segments.at(index - 1);
        const next = segments[index + 1] ?? first;
        if (
          previous?.kind !== 'draw' ||
          next.kind !== 'draw' ||
          !samePoint(previous.start, next.end) ||
          (previous.start.x !== start.x && previous.start.y !== start.y)
        ) {
          ctx.fail('CONTOUR_CIRCLE', '整圆必须单独成轮廓或位于切入线末端');
        }
      }
      const correction = arcAreaCorrection(segment);
      curves += correction;
      magnitude += Math.abs(correction);
    }
  }
  // §4.14 同一条弧被拆成不同段后原路折返，浮点弓形面积可能相消不尽。
  // 直线轮廓的叉积和全程是整数，判零无需容差。
  if (Math.abs(Number(chords) + curves) <= 8 * Number.EPSILON * magnitude)
    ctx.fail('ZERO_AREA', '区域轮廓的有向面积为零');
}
