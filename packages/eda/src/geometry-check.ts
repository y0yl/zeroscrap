import type { Point } from '@zeroscrap/core';

import type { HoleMm, LineMm, OpeningMm, LayerKind } from './expected-geometry.ts';
import { limits, matchPairs, type Detail } from './verification.ts';

function delta(a: number, b: number) {
  return Math.abs(Math.round(a * 1e6) - Math.round(b * 1e6)) / 1e6;
}
export function distance(a: Point, b: Point) {
  return Math.hypot(delta(a.x, b.x), delta(a.y, b.y));
}

export function outcome(
  item: string,
  expected: unknown,
  actual: unknown,
  metrics: Record<string, number>,
  errors: string[],
): Detail {
  return {
    item,
    expected,
    actual,
    metrics,
    ...(errors.length ? { status: '不达标', reason: errors.join('、') } : { status: '通过' }),
  };
}

// 先求容差内的最大匹配，再为落单的同类对象报告差值。代价为无穷的
// 对象始终分列缺项、多项，例如 IPC 中不同位号或引脚的测试点。
export function compare<E, A>(
  item: string,
  expected: E[],
  actual: A[],
  cost: (e: E, a: A) => number,
  check: (e: E, a: A) => Detail,
  threshold = Infinity,
  compatible: (e: E, a: A) => boolean = () => true,
): Detail[] {
  if (!expected.length && !actual.length)
    return [{ item, status: '未核对', reason: '两侧均无记录' }];
  const matched = matchPairs(expected, actual, (e, a) => {
    const d = cost(e, a);
    return d <= threshold && compatible(e, a) ? d : Infinity;
  });
  const rest = matchPairs(matched.missing, matched.extra, cost);
  return [
    ...matched.pairs.map(([e, a]) => check(e, a)),
    ...rest.pairs.map(([e, a]) => check(e, a)),
    ...rest.missing.map((e): Detail => ({
      item,
      status: '不达标',
      expected: e,
      reason: '缺少对应记录',
    })),
    ...rest.extra.map((a): Detail => ({
      item,
      status: '不达标',
      actual: a,
      reason: '多出记录',
    })),
  ];
}

export function compareCenters<E extends Point, A extends Point>(
  item: string,
  expected: E[],
  actual: A[],
  check: (e: E, a: A) => Detail,
  compatible?: (e: E, a: A) => boolean,
) {
  return compare(item, expected, actual, distance, check, limits.positionMm, compatible);
}

export interface MeasuredOpening extends OpeningMm {
  line: number;
  kind: 'region' | 'flash';
  flash?: Point;
}

export function checkOpening(
  item: string,
  kind: LayerKind,
  expected: OpeningMm & { suppressed?: boolean },
  actual: MeasuredOpening,
  containsPad: boolean,
): Detail {
  const positionMm = distance(expected, actual);
  const metrics: Record<string, number> = { positionMm };
  const errors: string[] = [];
  if (actual.flash) {
    metrics.flashMm = distance(expected, actual.flash);
    if (metrics.flashMm > limits.positionMm) errors.push('闪光点偏差超限');
  }
  if (kind === 'paste' && expected.suppressed && actual.kind === 'region' && containsPad) {
    return {
      item,
      status: '已说明的差异',
      metrics: { regionOffsetMm: positionMm },
      expected,
      actual,
      reason:
        '钢网扩展后焊盘开口尺寸非正。独立区域覆盖焊盘中心，所列偏差为区域外接框中心偏差。快照无独立钢网轮廓，未核对其设计偏移',
    };
  }
  if (expected.suppressed)
    errors.push('焊盘扩展后无开口，文件对象不能解释为覆盖焊盘中心的独立区域');
  if (positionMm > limits.positionMm) errors.push('成像中心偏差超限');
  if (kind !== 'paste') {
    metrics.widthErrorMm = delta(expected.width, actual.width);
    metrics.heightErrorMm = delta(expected.height, actual.height);
    if (Math.max(metrics.widthErrorMm, metrics.heightErrorMm) > limits.positionMm)
      errors.push('尺寸偏差超限');
  }
  if (kind === 'pads') {
    metrics.areaErrorRatio = Math.abs(expected.areaMm2 - actual.areaMm2) / expected.areaMm2;
    if (metrics.areaErrorRatio > limits.areaErrorRatio) errors.push('焊盘面积偏差超限');
  }
  return outcome(item, expected, actual, metrics, errors);
}

export function checkHole(item: string, e: HoleMm, a: HoleMm): Detail {
  const metrics: Record<string, number> = {
    positionMm: distance(e, a),
    diameterErrorMm: delta(e.diameter, a.diameter),
  };
  const errors: string[] = [];
  if (e.plated !== a.plated) errors.push('金属化状态不同或未知');
  if (metrics.positionMm! > limits.positionMm) errors.push('孔位偏差超限');
  if (metrics.diameterErrorMm! > limits.positionMm) errors.push('孔径偏差超限');
  if (e.slotLength !== undefined && a.slotLength !== undefined) {
    metrics.lengthErrorMm = delta(e.slotLength, a.slotLength);
    const diff = Math.abs((e.angle! - a.angle!) % 180);
    metrics.angleDeg = Math.min(diff, 180 - diff);
    if (metrics.lengthErrorMm > limits.positionMm) errors.push('槽长偏差超限');
    if (metrics.angleDeg > limits.angleDeg) errors.push('槽方向偏差超限');
  } else if (e.slotLength !== a.slotLength) errors.push('孔型不同');
  return outcome(item, e, a, metrics, errors);
}

function lineErrors(e: LineMm, a: LineMm) {
  const positionMm = Math.min(
    Math.max(distance(e.start, a.start), distance(e.end, a.end)),
    Math.max(distance(e.start, a.end), distance(e.end, a.start)),
  );
  const widthErrorMm = delta(e.width, a.width);
  return { positionMm, widthErrorMm, widthErrorRatio: widthErrorMm / e.width };
}

export function matchTracks<T extends LineMm & { index: number }>(
  item: string,
  expected: LineMm[],
  actual: T[],
) {
  const { pairs, missing, extra } = matchPairs(expected, actual, (e, a) => {
    const { positionMm, widthErrorMm, widthErrorRatio } = lineErrors(e, a);
    return positionMm <= limits.positionMm && widthErrorRatio <= limits.widthErrorRatio
      ? positionMm + widthErrorMm
      : Infinity;
  });
  const details = pairs.map(([e, a]) => outcome(item, e, a, lineErrors(e, a), []));
  for (const e of missing) {
    let nearest: T | undefined;
    let best = Infinity;
    for (const a of extra) {
      const { positionMm, widthErrorMm } = lineErrors(e, a);
      if (positionMm + widthErrorMm < best) {
        best = positionMm + widthErrorMm;
        nearest = a;
      }
    }
    details.push(
      outcome(item, e, nearest, nearest ? lineErrors(e, nearest) : {}, [
        nearest ? '无可匹配走线，仅列最近未配对笔画作诊断' : '文件缺少对应走线',
      ]),
    );
  }
  return { details, matched: new Set(pairs.map(([, a]) => a.index)), extra };
}

export interface StrokeMm extends LineMm {
  arc?: { center: Point; clockwise: boolean };
}

function strokeErrors(e: StrokeMm, a: StrokeMm) {
  if (!e.arc || !a.arc) return e.arc || a.arc ? undefined : lineErrors(e, a);
  // 半圆的端点和圆心都相同，只有走向能区分上下两半。反向描同一段弧时端点与走向一起对调。
  const [start, end] = e.arc.clockwise === a.arc.clockwise ? [a.start, a.end] : [a.end, a.start];
  const widthErrorMm = delta(e.width, a.width);
  return {
    positionMm: Math.max(
      distance(e.start, start),
      distance(e.end, end),
      distance(e.arc.center, a.arc.center),
    ),
    widthErrorMm,
    widthErrorRatio: widthErrorMm / e.width,
  };
}

/** 覆铜轮廓和辐条逐笔一对一匹配。面积占比很小的遗漏也会在这里报出。 */
export function matchStrokes<T extends StrokeMm & { line: number }>(
  item: string,
  expected: StrokeMm[],
  actual: T[],
): Detail[] {
  const { pairs, missing, extra } = matchPairs(expected, actual, (e, a) => {
    const errors = strokeErrors(e, a);
    return errors &&
      errors.positionMm <= limits.positionMm &&
      errors.widthErrorRatio <= limits.widthErrorRatio
      ? errors.positionMm + errors.widthErrorMm
      : Infinity;
  });
  const kind = (s: StrokeMm) => `${item} ${s.arc ? '圆弧' : '线段'}`;
  return [
    ...pairs.map(([e, a]) => outcome(kind(e), e, a, strokeErrors(e, a)!, [])),
    ...missing.map((e) => outcome(kind(e), e, undefined, {}, ['文件缺少对应的覆铜笔画'])),
    ...extra.map((a) =>
      outcome(kind(a), undefined, a, {}, [`文件第 ${a.line} 行多出无对应的覆铜笔画`]),
    ),
  ];
}
