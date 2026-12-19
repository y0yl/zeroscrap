import type { Target } from '../faults/production.ts';
import { productionMatch, relatedFindings } from './production.ts';

/**
 * 评分器。只认问题清单的公开字段，不引用 packages/core，核验引擎也不引用这里。
 * 判分规则：
 * - 检出：有一条 error 级问题代码相符，并且涉及故障的全部网络和位号。旋转与偏移还须给出正确值。位置不影响是否检出，单独统计误差。
 * - 一条问题只能对应一个故障，按距离从近到远配对。
 * - 生产包按目标层、槽或器件新旧位置匹配；配置爬电规则的槽还必须同时命中 C2。
 * - 误报：未匹配主问题或限定附带问题的 error。附带问题不另计检出。
 * - 只统计有效故障；无效故障既不算漏报，它引出的问题也不算误报。
 */
export interface ScoredFinding {
  kind?: string;
  layer?: string | null;
  regions?: readonly unknown[];
  id: string;
  code: string;
  severity: string;
  at: { x_mm: number; y_mm: number } | null;
  region?: unknown;
  refs?: string[];
  evidence?: Record<string, unknown>;
  nets: string[];
}

export interface ScoredFault {
  target?: Target;
  id: string;
  kind: string;
  expected: string;
  nets: string[];
  refs?: string[];
  correct?: { rotation?: number; offset?: { x_mm: number; y_mm: number } };
  at: { x_mm: number; y_mm: number } | null;
  valid: boolean;
}

export interface FaultScore {
  related?: string[];
  id: string;
  kind: string;
  valid: boolean;
  detected: boolean;
  finding: string | null;
  /** 报告位置到注入位置的距离。问题没有位置时为 null，视为定位失败。 */
  errorMm: number | null;
  hasRegion: boolean;
}

export interface KindScore {
  total: number;
  valid: number;
  detected: number;
  within: number;
  maxErrorMm: number | null;
}

export interface Score {
  faults: FaultScore[];
  byKind: Record<string, KindScore>;
  falsePositives: string[];
}

export const LOCATION_LIMIT_MM = 1;

function matches(f: ScoredFinding, fault: ScoredFault) {
  if (fault.target) return productionMatch(f, fault, fault.target);
  if (f.code !== fault.expected || !fault.nets.every((net) => f.nets.includes(net))) return false;
  if (fault.refs && !fault.refs.every((ref) => f.refs?.includes(ref))) return false;
  if (!fault.nets.length && !fault.refs?.length) return false;
  const { rotation, offset } = fault.correct ?? {};
  // 角度按一圈归一化，偏移按原点的有符号向量核对。只容许浮点运算尾差。
  if (rotation !== undefined) {
    const expected = f.evidence?.expected as { rotation?: unknown } | undefined;
    const angle = expected?.rotation;
    if (typeof angle !== 'number' || !(Math.abs((angle - rotation) % 360) < 1e-6)) return false;
  }
  if (offset) {
    const delta = f.evidence?.delta as { origin?: { x_mm?: unknown; y_mm?: unknown } } | undefined;
    const point = delta?.origin;
    if (
      typeof point?.x_mm !== 'number' ||
      typeof point.y_mm !== 'number' ||
      !(Math.hypot(point.x_mm - offset.x_mm, point.y_mm - offset.y_mm) < 1e-6)
    )
      return false;
  }
  return true;
}

export function score(findings: readonly ScoredFinding[], faults: readonly ScoredFault[]): Score {
  const errors = findings.filter((f) => f.severity === 'error');
  const pairs = faults.flatMap((fault) =>
    errors
      .filter((f) => matches(f, fault))
      .map((finding) => ({
        fault,
        finding,
        errorMm:
          finding.at && fault.at
            ? Math.hypot(finding.at.x_mm - fault.at.x_mm, finding.at.y_mm - fault.at.y_mm)
            : null,
      })),
  );
  pairs.sort((a, b) => (a.errorMm ?? Infinity) - (b.errorMm ?? Infinity));
  const matched = new Map<string, (typeof pairs)[number]>();
  const taken = new Set<string>();
  for (const pair of pairs) {
    if (matched.has(pair.fault.id) || taken.has(pair.finding.id)) continue;
    matched.set(pair.fault.id, pair);
    taken.add(pair.finding.id);
  }
  const scored = faults.map((fault): FaultScore => {
    const hit = matched.get(fault.id);
    const extra =
      hit && fault.target && fault.valid
        ? relatedFindings(fault.target, hit.finding, errors, taken)
        : undefined;
    return {
      id: fault.id,
      kind: fault.kind,
      valid: fault.valid,
      detected: hit !== undefined && (extra?.complete ?? true),
      ...(extra && { related: extra.related }),
      finding: hit?.finding.id ?? null,
      errorMm: hit?.errorMm ?? null,
      hasRegion: hit?.finding.region !== undefined,
    };
  });
  const byKind: Record<string, KindScore> = {};
  for (const f of scored) {
    const k = (byKind[f.kind] ??= { total: 0, valid: 0, detected: 0, within: 0, maxErrorMm: null });
    k.total++;
    if (!f.valid) continue;
    k.valid++;
    if (!f.detected) continue;
    k.detected++;
    if (f.errorMm === null) continue;
    if (f.errorMm <= LOCATION_LIMIT_MM) k.within++;
    k.maxErrorMm = Math.max(k.maxErrorMm ?? 0, f.errorMm);
  }
  return {
    faults: scored,
    byKind,
    falsePositives: errors.filter((f) => !taken.has(f.id)).map((f) => f.id),
  };
}
