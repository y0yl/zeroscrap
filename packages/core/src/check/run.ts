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
import type { DesignReference } from './reference.ts';

export interface CheckInput {
  package: ProductionPackage;
  reference: DesignReference;
  netlists?: { schematic: Netlist; pcb: Netlist };
  pickAndPlace?: AssemblyTable<PickAndPlaceRecord>;
  bom?: AssemblyTable<BomRecord>;
  options?: ConnectivityOptions & {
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
  checks: CheckResult[];
  findings: Finding[];
  stats: ConnectivityStats;
  warnings: string[];
}

/** 还没有实现的检查。报告里必须标“未执行”，不能算通过。 */
const pending: CheckCode[] = ['F1', 'F3', 'F4', 'A4', 'B3', 'C1', 'C2', 'C3', 'M1'];

export function runChecks(input: CheckInput): CheckOutcome {
  const { package: pack, reference, netlists, options } = input;
  const dnp = new Set(options?.dnpRefs);
  for (const c of reference.components) if (c.mounted === false) dnp.add(c.ref);
  const board = buildPhysicalBoard(pack.copper, mergeDrillFiles(pack.drills), pack.profile);
  const { findings: drafts, stats } = checkConnectivity(board, reference, options);
  const all: FindingDraft[] = [...drafts];
  if (netlists) all.push(...compareNetlists(netlists.schematic, netlists.pcb));
  const { openingsByRef, incompletePaste, ...stencil } = checkStencil(input, dnp, all);
  const coverage = {
    ...checkPlacement(input, drafts, all),
    ...stencil,
    ...checkBom(input, dnp, openingsByRef, all),
  };
  const findings = numberFindings(all);
  // 走到这里说明所有文件都已解析，且板框闭合，所以 F2 有结论。
  const results = new Map<CheckCode, CheckResult>(
    (['F2', 'N1', 'N2', 'N3', 'N5'] as const).map((code) => [code, summarizeCheck(code, findings)]),
  );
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
  return {
    checks: (Object.keys(checkTitles) as CheckCode[]).map((code) => results.get(code)!),
    findings,
    stats,
    warnings: [
      ...new Set([
        ...pack.warnings,
        ...board.warnings,
        ...reference.warnings,
        ...(input.bom?.warnings ?? []),
        ...(input.pickAndPlace?.warnings ?? []),
      ]),
    ],
  };
}
