// 4.1.128 TPcbBase 描述的编辑器内部单位。适用的快照字段及依据见 poured.ts。
export const pouredUnitMil = 10;

// PLAN §7 规定中心和走线面积容差。其余线性尺寸沿用中心容差，
// 面积、对称差和逐段线宽沿用 0.5%。角度按百分之一度比较。
export const limits = {
  positionMm: 0.01,
  angleDeg: 0.01,
  areaErrorRatio: 0.005,
  xorRatio: 0.005,
  widthErrorRatio: 0.005,
  chordNm: 100,
  // 十倍单位误读与等尺度两种情况的几何中点，低于此值不能确认填充的量级。
  pourMinSpanRatio: 1 / Math.sqrt(pouredUnitMil),
} as const;

export interface Detail {
  item: string;
  status: '通过' | '不达标' | '未核对' | '已说明的差异' | '不适用';
  reason?: string;
  metrics?: Record<string, number>;
  expected?: unknown;
  actual?: unknown;
}

export function numeric(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`data.json 中 ${field} 不是有限数`);
  return value;
}

export function str(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`data.json 中 ${field} 不是字符串`);
  return value;
}

export function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`data.json 中 ${field} 不是对象`);
  return value as Record<string, unknown>;
}

export function rows(value: unknown, field: string) {
  if (!Array.isArray(value)) throw new Error(`data.json 中 ${field} 不是数组`);
  return value.map((row: unknown, i) => record(row, `${field}[${i}]`));
}

export function milToMm(mil: number) {
  return numeric(mil, 'mil') * 0.0254;
}

/**
 * 二分图最大匹配。非有限代价表示禁止匹配，有限代价只决定搜索次序。
 * 逐条找增广路，避免贪心最近邻占掉另一项唯一的候选。按下标保留重复对象。
 */
export function matchPairs<E, A>(
  expected: readonly E[],
  actual: readonly A[],
  cost: (e: E, a: A) => number,
) {
  const edges = expected.map((e) =>
    actual
      .map((a, j) => ({ j, distance: cost(e, a) }))
      .filter(({ distance }) => Number.isFinite(distance))
      .sort((a, b) => a.distance - b.distance),
  );
  const left = new Map<number, number>();
  const right = new Map<number, number>();
  for (let start = 0; start < expected.length; start++) {
    const queue = [start];
    const from = new Map<number, number>();
    search: for (const i of queue) {
      for (const { j } of edges[i]!) {
        if (from.has(j)) continue;
        from.set(j, i);
        const owner = right.get(j);
        if (owner !== undefined) {
          queue.push(owner);
          continue;
        }
        let next: number | undefined = j;
        while (next !== undefined) {
          const k = from.get(next)!;
          right.set(next, k);
          const previous = left.get(k);
          left.set(k, next);
          next = previous;
        }
        break search;
      }
    }
  }
  const pairs: [E, A][] = [];
  const missing = expected.filter((e, i) => {
    const j = left.get(i);
    if (j === undefined) return true;
    pairs.push([e, actual[j]!]);
    return false;
  });
  return { pairs, missing, extra: actual.filter((_, j) => !right.has(j)) };
}
