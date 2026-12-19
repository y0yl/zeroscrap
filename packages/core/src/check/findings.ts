import type { Bounds, Point } from '../geometry/types.ts';

export type Severity = 'error' | 'warning' | 'info';

/** PLAN §9 的规则代码。 */
export type CheckCode =
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'N1'
  | 'N2'
  | 'N3'
  | 'N4'
  | 'N5'
  | 'A1'
  | 'A2'
  | 'A3'
  | 'A4'
  | 'B1'
  | 'B2'
  | 'B3'
  | 'B4'
  | 'S1'
  | 'S2'
  | 'S3'
  | 'C1'
  | 'C2'
  | 'C3'
  | 'M1';

export interface PositionMm {
  x_mm: number;
  y_mm: number;
}

/** 桥接区域、断口等需要画出来的范围。 */
export interface FindingRegion {
  min: PositionMm;
  max: PositionMm;
  /** 外轮廓，仅桥接铜皮提供。 */
  outline?: PositionMm[];
  area_mm2?: number;
}

export interface Finding {
  id: string;
  code: CheckCode;
  severity: Severity;
  /** 同一代码下的具体情形，例如 N1 的 gap / missing_hole。 */
  kind: string;
  message: string;
  /** 铜层名、Gerber 扩展名或钻孔类别，例如 TOP、IN1、GTS、PTH。跨层或与图层无关时为 null。 */
  layer: string | null;
  /** 没有几何位置的问题（例如网表比对）为 null。 */
  at: PositionMm | null;
  /** true 表示位置是近似值，不是由铜皮直接量出的。 */
  approximate?: boolean;
  region?: FindingRegion;
  /** 同层其余差异区域，按面积从大到小排列。 */
  regions?: FindingRegion[];
  nets: string[];
  refs: string[];
  evidence: Record<string, unknown>;
  hint: string;
}

export type FindingDraft = Omit<Finding, 'id'>;

export type CheckStatus = 'pass' | 'fail' | 'not_run';

export interface CheckCoverage {
  /** 设计和生产数据可确认没有适用对象，不能从 checked 为零推断。 */
  noTargets?: boolean;
  checked: number;
  skipped: number;
  note: string;
}

export interface CheckResult {
  coverage?: CheckCoverage;
  code: CheckCode;
  title: string;
  status: CheckStatus;
  /** 未执行时必填。 */
  reason?: string;
  counts: Record<Severity, number>;
}

export const checkTitles: Record<CheckCode, string> = {
  F1: '必需层与叠层、钻孔一致',
  F2: '解析与格式合规',
  F3: '各层坐标单位、格式与原点一致',
  F4: '生产文件与工程导出图形一致',
  N1: '断路',
  N2: '短路',
  N3: '错连或缺焊盘',
  N4: '原理图与 PCB 网表一致',
  N5: '孤铜、悬空过孔',
  A1: '坐标与焊盘一致',
  A2: '旋转角偏置',
  A3: '面别与镜像',
  A4: '1 脚与极性',
  B1: '位号集合一致',
  B2: '封装一致',
  B3: '料号与封装匹配',
  B4: '不贴件标注一致',
  S1: '钢网缺开口',
  S2: '钢网多开口',
  S3: '面积比与宽厚比',
  C1: '电气间隙',
  C2: '爬电距离（含开槽）',
  C3: '开槽与非金属化孔的尺寸和位置',
  M1: '工艺下限',
};

export const toMm = ({ x, y }: Point): PositionMm => ({ x_mm: x / 1e6, y_mm: y / 1e6 });

export function regionOf(bounds: Bounds): FindingRegion {
  return {
    min: toMm({ x: bounds.minX, y: bounds.minY }),
    max: toMm({ x: bounds.maxX, y: bounds.maxY }),
  };
}

const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** 按严重程度、代码、位置排序后编号，编号不依赖检查的执行次序。 */
export function numberFindings(drafts: readonly FindingDraft[]): Finding[] {
  const counters = new Map<string, number>();
  return [...drafts]
    .sort(
      (a, b) =>
        order[a.severity] - order[b.severity] ||
        (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
        (a.at?.x_mm ?? 0) - (b.at?.x_mm ?? 0) ||
        (a.at?.y_mm ?? 0) - (b.at?.y_mm ?? 0),
    )
    .map((draft) => {
      const n = (counters.get(draft.code) ?? 0) + 1;
      counters.set(draft.code, n);
      return { id: `${draft.code}-${String(n).padStart(3, '0')}`, ...draft };
    });
}

export function summarizeCheck(code: CheckCode, findings: readonly Finding[]): CheckResult {
  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const f of findings) if (f.code === code) counts[f.severity]++;
  return { code, title: checkTitles[code], status: counts.error ? 'fail' : 'pass', counts };
}

export function notRun(code: CheckCode, reason: string): CheckResult {
  return {
    code,
    title: checkTitles[code],
    status: 'not_run',
    reason,
    counts: { error: 0, warning: 0, info: 0 },
  };
}
