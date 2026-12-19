import { requiredLayers, isCopper } from './layers.ts';
import { checkAlignment } from './alignment.ts';
import { checkFreshness } from './freshness.ts';
import { checkCutouts } from './cutouts.ts';
import { checkClearance, type ClearanceConfig, type ClearanceResult } from './clearance.ts';
import type { AssemblyTable, BomRecord, PickAndPlaceRecord } from '../parsers/assembly.ts';
import { mergeDrillFiles } from '../parsers/merge-drill-files.ts';
import { checkPlacement } from './placement.ts';
import { checkBom } from './bom.ts';
import { checkStencil } from './stencil.ts';
import {
  checkConnectivity,
  type ConnectivityOptions,
  type ConnectivityStats,
} from './connectivity.ts';
import {
  checkTitles,
  notRun,
  numberFindings,
  summarizeCheck,
  type CheckCode,
  type CheckResult,
  type Finding,
  type FindingDraft,
} from './findings.ts';
import { compareNetlists, type Netlist } from './netlist.ts';
import type { ProductionPackage } from './package.ts';
import { buildPhysicalBoard } from './physical.ts';
import { layerName, type DesignReference } from './reference.ts';

export interface CheckInput {
  package: ProductionPackage;
  /** 工程模式下当场导出的生产包。 */
  current?: ProductionPackage;
  reference: DesignReference;
  netlists?: { schematic: Netlist; pcb: Netlist };
  pickAndPlace?: AssemblyTable<PickAndPlaceRecord>;
  bom?: AssemblyTable<BomRecord>;
  options?: ConnectivityOptions & {
    clearance?: ClearanceConfig;
    copperLayers?: number;
    positionToleranceMm?: number;
    angleToleranceDeg?: number;
    stencilThicknessMm?: number;
    minAreaRatio?: number;
    minWidthRatio?: number;
    dnpRefs?: readonly string[];
    throughHoleReflowRefs?: readonly string[];
  };
}

export interface CheckOutcome {
  clearance?: Omit<ClearanceResult, 'findings'> & { rules: ClearanceConfig['rules'] };
  checks: CheckResult[];
  findings: Finding[];
  stats: ConnectivityStats;
  warnings: string[];
  freshnessMs?: number;
}

/** 还没有实现的检查。报告里必须标“未执行”，不能算通过。 */
const pending: CheckCode[] = ['A4', 'B3', 'M1'];

function distanceCheck(
  code: 'C1' | 'C2',
  result: CheckOutcome['clearance'],
  findings: Finding[],
): CheckResult {
  if (!result) return notRun(code, '未配置爬电规则');
  const key = code === 'C1' ? 'clearance' : 'creepage';
  const limit = code === 'C1' ? 'clearanceMm' : 'creepageMm';
  const requested = result.measurements.filter(
    (m) => result.rules[m.ruleIndex]![limit] !== undefined,
  );
  const measured = requested.filter((m) => m[key]);
  const rules = new Set(measured.map((m) => m.ruleIndex)).size;
  const faces = new Set(measured.map((m) => m.layer)).size;
  const total = result.rules.filter((r) => r[limit] !== undefined).length;
  const issues = new Set(result.configurationErrors);
  if (!total) issues.add('未配置' + checkTitles[code] + '要求');
  // 一面没有这两组铜时保留另一面的结果，整条规则没有测量结果时不能通过。
  if (rules < total) for (const m of requested) if (m.reason) issues.add(m.reason);
  const reason = [...issues].join('；');
  const coverage = {
    checked: measured.length,
    skipped: requested.length - measured.length,
    note: `已查 ${rules}/${total} 条规则，涉及 ${faces} 个板面，按规则与板面的组合计数。` + reason,
  };
  const summary = summarizeCheck(code, findings);
  if (!reason) return { ...summary, coverage };
  return { ...summary, status: summary.status === 'fail' ? 'fail' : 'not_run', reason, coverage };
}

export function runChecks(input: CheckInput): CheckOutcome {
  const { package: pack, reference, netlists, options } = input;
  const dnp = new Set(options?.dnpRefs);
  for (const c of reference.components) if (c.mounted === false) dnp.add(c.ref);
  const all: FindingDraft[] = [];
  const blocked = new Set<string>();
  const F1 = requiredLayers(input, dnp, blocked, all);
  const F3 = checkAlignment(input, blocked, all);
  const unavailable = [...blocked];
  const electrical = unavailable.filter(
    (k) => isCopper(k) || k.includes('…') || ['PTH', 'NPTH', 'UNKNOWN', 'DRILL', 'GKO'].includes(k),
  );
  const paste = unavailable.filter((k) => k === 'GTP' || k === 'GBP');
  const mechanical = unavailable.filter((k) => ['NPTH', 'GKO', 'UNKNOWN'].includes(k));
  const board = electrical.length
    ? undefined
    : buildPhysicalBoard(pack.copper, mergeDrillFiles(pack.drills), pack.profile);
  const dependent = (keys: string[]) => '依赖的图层缺失或异常（F1/F3）：' + keys.join('、');
  const config = options?.clearance;
  let clearance: CheckOutcome['clearance'];
  if (config?.rules.length) {
    // 连通性核对会合并焊盘接触的铜岛，距离测量先从原始物理连通关系独立落位。
    const misaligned = all.some((f) => f.code === 'F3' && f.severity === 'error');
    if (board && !misaligned) {
      const { findings, ...result } = checkClearance(board, reference, pack.profile, config);
      all.push(...findings);
      clearance = { rules: config.rules, ...result };
    } else {
      const reason = electrical.length ? dependent(electrical) : 'F3 判定图层坐标异常';
      const faces = [...new Set([1, reference.copperLayers])];
      clearance = {
        rules: config.rules,
        configurationErrors: [],
        measurements: config.rules.flatMap(({ between }, ruleIndex) =>
          faces.map((layer) => ({
            ruleIndex,
            between,
            layer: layerName(layer, reference.copperLayers),
            status: 'not_run' as const,
            reason,
          })),
        ),
      };
    }
  }
  const { findings: drafts, stats } = board
    ? checkConnectivity(board, reference, options)
    : {
        findings: [],
        stats: {
          islands: [],
          holes: 0,
          platedHoles: 0,
          pins: reference.pins.length,
          nets: 0,
          physicalNets: 0,
        },
      };
  all.push(...drafts);
  const geometryWarnings: string[] = [];
  const started = Date.now();
  const F4 =
    input.current && reference.source === 'eda'
      ? checkFreshness(pack, input.current, blocked, all, geometryWarnings)
      : undefined;
  const freshnessMs = F4 ? Date.now() - started : undefined;
  const C3 =
    reference.source === 'eda' && reference.cutouts && !mechanical.length
      ? checkCutouts(pack, reference.cutouts, all)
      : undefined;
  if (netlists) all.push(...compareNetlists(netlists.schematic, netlists.pcb));
  const { openingsByRef, incompletePaste, ...stencil } = checkStencil(
    input,
    dnp,
    all,
    blocked,
    geometryWarnings,
  );
  const coverage = {
    ...checkPlacement(input, drafts, all),
    ...stencil,
    ...checkBom(input, dnp, openingsByRef, all),
  };
  const findings = numberFindings(all);
  const results = new Map<CheckCode, CheckResult>();
  for (const code of ['C1', 'C2'] as const)
    results.set(code, distanceCheck(code, clearance, findings));
  results.set('F1', { ...summarizeCheck('F1', findings), coverage: F1 });
  results.set(
    'F2',
    pack.outlineFile ? summarizeCheck('F2', findings) : notRun('F2', '缺少 GKO，无法确认板框闭合'),
  );
  results.set('F3', {
    ...(F3.checked ? summarizeCheck('F3', findings) : notRun('F3', F3.note)),
    coverage: F3,
  });
  results.set(
    'F4',
    F4
      ? { ...(F4.checked ? summarizeCheck('F4', findings) : notRun('F4', F4.note)), coverage: F4 }
      : notRun(
          'F4',
          reference.source === 'eda'
            ? '实时模式直接核验工程导出，没有另一份用户文件'
            : '文件模式没有工程当场导出可供比对',
        ),
  );
  results.set(
    'C3',
    C3
      ? { ...summarizeCheck('C3', findings), coverage: C3 }
      : notRun(
          'C3',
          reference.source !== 'eda'
            ? '文件模式没有工程开槽数据'
            : mechanical.length
              ? dependent(mechanical)
              : '工程板框或开槽图元不完整',
        ),
  );
  for (const code of ['N1', 'N2', 'N3', 'N5'] as const)
    results.set(code, board ? summarizeCheck(code, findings) : notRun(code, dependent(electrical)));
  results.set(
    'N4',
    netlists ? summarizeCheck('N4', findings) : notRun('N4', '没有原理图和 PCB 网表'),
  );
  for (const code of pending) results.set(code, notRun(code, '本版本尚未实现'));
  for (const [key, detail] of Object.entries(coverage)) {
    const code = key as CheckCode;
    const summary = summarizeCheck(code, findings);
    // 未取得封装开口时不能把部分覆盖报成通过，已发现的缺口仍判失败。
    const incomplete = code === 'S1' && incompletePaste && summary.status === 'pass';
    const result =
      !incomplete && (detail.checked || findings.some((f) => f.code === code))
        ? summary
        : { ...notRun(code, detail.note), counts: summary.counts };
    results.set(code, { ...result, coverage: detail });
  }
  // A1 仍可核对器件原点，但没有 N3 落位结果时不能给铜层一致的通过结论。
  const placement = results.get('A1')!;
  if (!board && reference.source === 'eda' && placement.status === 'pass')
    results.set('A1', {
      ...notRun('A1', dependent(electrical) + '，无法核对焊盘落铜'),
      counts: placement.counts,
    });
  if (paste.length)
    for (const code of ['S1', 'S2', 'S3'] as const) {
      const result = results.get(code)!;
      if (result.status !== 'fail')
        results.set(code, { ...notRun(code, dependent(paste)), counts: result.counts });
      else if (result.coverage) result.coverage.note += dependent(paste);
    }
  return {
    clearance,
    freshnessMs,
    checks: (Object.keys(checkTitles) as CheckCode[]).map((code) => results.get(code)!),
    findings,
    stats,
    warnings: [
      ...new Set([
        ...pack.warnings,
        ...(board?.warnings ?? []),
        ...geometryWarnings,
        ...reference.warnings,
        ...(input.bom?.warnings ?? []),
        ...(input.pickAndPlace?.warnings ?? []),
      ]),
    ],
  };
}
