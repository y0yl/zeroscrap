import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  checkExport,
  runCheck,
  writeInputs,
  writeReport,
  type CheckRun,
} from '@zeroscrap/cli/check';
import { unzipPackage, type PackageFile } from '@zeroscrap/core';
import {
  buildReference,
  exportProduction,
  fileBytes,
  unwrap,
  withProject,
  type EdaClient,
  type ProductionExport,
  type TemplateName,
} from '@zeroscrap/eda';
import { zipSync } from 'fflate';

import { applyAssemblyFaults, planAssemblyFaults } from './assembly.ts';
import type { AssemblyKind } from './faults/assembly.ts';
import { removeHoles } from './faults/drill.ts';
import { bridgedNets, verdictOf, type DesignCheck, type EdaVerdict } from './faults/judge.ts';
import { planFaults, type FaultCounts } from './faults/plan.ts';
import type { Fault } from './faults/types.ts';
import { createDesign, type BoardDesign, type BoardSpec } from './generator/design.ts';
import { score, type Score } from './oracle/score.ts';
import { productionFault, type ProductionKind, type ProductionFault } from './faults/production.ts';
import { injectFile, hvConfig } from './production.ts';

/** 语料只写这个专用草稿工程。模板内部会再核对一次工程名。 */
export const SCRATCH_PROJECT = join(
  homedir(),
  'Documents/LCEDA-Pro/projects/ZeroScrap-Scratch/ZeroScrap-Scratch.eprj3',
);

async function call<T>(
  client: EdaClient,
  session: string,
  template: TemplateName,
  args: Record<string, unknown>,
): Promise<T> {
  return unwrap(await client.invokeTemplate<T>(session, template, args, 300_000), template);
}

export interface BuiltBoard {
  design: BoardDesign;
  counts: { components: number; lines: number; vias: number; arcs: number };
  eda: EdaVerdict;
}

/** 生成一块语料板。同名的旧板先删掉，所以结果只取决于 spec。 */
export async function buildBoard(client: EdaClient, spec: BoardSpec): Promise<BuiltBoard> {
  const design = createDesign(spec);
  const { name: board } = design;
  return withProject(client, SCRATCH_PROJECT, async (session) => {
    await call(client, session, 'corpus/delete-boards', { boards: [board], copies: true });
    await call(client, session, 'corpus/build-schematic', { board, ...design.schematic });
    const { counts } = await call<{ counts: BuiltBoard['counts'] }>(
      client,
      session,
      'corpus/build-pcb',
      { board, ...design.layout, routeTimeoutMs: 240_000 },
    );
    const eda = verdictOf(await call(client, session, 'corpus/design-check', { board }));
    return { design, counts, eda };
  });
}

/** 每块板单独开会话：4.1.128 在同一会话里切换板子后，个别接口会返回空值。 */
export function exportBoard(client: EdaClient, board: string): Promise<ProductionExport> {
  return withProject(client, SCRATCH_PROJECT, (s) => exportProduction(client, s, board));
}

export interface JudgedFault extends Fault {
  valid: boolean;
  evidence: string;
}

export interface FaultyBoard {
  source: ProductionExport;
  /** 被检的生产文件，钻孔缺失已经改好。 */
  files: PackageFile[];
  faults: JudgedFault[];
  eda: EdaVerdict;
}

/**
 * 断路和短路在设计副本上改铜皮再导出，钻孔缺失直接改导出的钻孔文件。
 * 断路以 EDA 的剩余飞线为准，短路以 DRC 报告同一段铜贴着两个网络为准，钻孔缺失由构造保证（去掉后引脚分成两组以上）。
 */
export async function injectFaults(
  client: EdaClient,
  clean: ProductionExport,
  seed: string,
  counts: FaultCounts,
): Promise<FaultyBoard> {
  const plan = planFaults(clean.data, seed, counts);
  const board = clean.board.name;
  let copy: string | undefined;
  try {
    const check = await withProject(client, SCRATCH_PROJECT, async (s) => {
      const copied = await call<{ board: string }>(client, s, 'corpus/inject-copper', {
        board,
        ...plan.copper,
      });
      copy = copied.board;
      return call<DesignCheck>(client, s, 'corpus/design-check', { board: copy });
    });
    if (!copy) throw new Error('没有得到设计副本');
    const eda = verdictOf(check);
    const source = await exportBoard(client, copy);
    const removed = plan.holes.map(() => 0);
    const files = unzipPackage(
      fileBytes(source.files.gerber, 'Gerber 压缩包'),
      source.board.name,
    ).map((file) => {
      if (!/\.drl$/i.test(file.name)) return file;
      const result = removeHoles(new TextDecoder().decode(file.bytes), plan.holes);
      result.removed.forEach((n, i) => (removed[i]! += n));
      return { name: file.name, bytes: new TextEncoder().encode(result.text) };
    });
    const bridged = bridgedNets(check);
    let hole = 0;
    const faults = plan.faults.map((fault): JudgedFault => {
      if (fault.kind === 'open') {
        const valid = eda.openNets.includes(fault.nets[0]!);
        return {
          ...fault,
          valid,
          evidence: `EDA 飞线：${fault.nets[0]} ${valid ? '未连通' : '仍连通'}`,
        };
      }
      if (fault.kind === 'short') {
        const valid = bridged.some((nets) => fault.nets.every((net) => nets.has(net)));
        const evidence = `EDA DRC：${valid ? '同一段铜' : '没有一段铜'}与 ${fault.nets.join('、')} 的净距都是 0`;
        return { ...fault, valid, evidence };
      }
      const n = removed[hole++]!;
      return { ...fault, valid: n > 0, evidence: `从钻孔文件删掉 ${n} 处坐标，去掉后引脚不再连通` };
    });
    return { source, files, faults, eda };
  } finally {
    const made = copy;
    if (made)
      await withProject(client, SCRATCH_PROJECT, (s) =>
        call(client, s, 'corpus/delete-boards', { boards: [made] }),
      );
  }
}

/** 副本先用自己的整套文件核验，通过后才换回原板 BOM。 */
export async function injectAssembly(
  client: EdaClient,
  clean: ProductionExport,
  seed: string,
  kinds: readonly AssemblyKind[],
  copyDir: string,
  extra: Record<string, unknown>,
) {
  const plan = planAssemblyFaults(clean, seed, kinds);
  const dnp = plan.find((f) => f.kind === 'dnp');
  if (!dnp) return { ...applyAssemblyFaults(clean, plan), copyErrors: undefined };
  const board = clean.board.name;
  const made = await withProject(client, SCRATCH_PROJECT, (s) =>
    call<{ board: string; pcbUuid: string }>(client, s, 'corpus/set-bom-flag', {
      board,
      ref: dnp.ref,
    }),
  );
  if (!made.board.startsWith(board + '_') || made.pcbUuid === clean.board.pcbUuid)
    throw new Error('不贴件副本标识无效');
  try {
    const copy = await exportBoard(client, made.board);
    if (copy.board.pcbUuid !== made.pcbUuid) throw new Error('导出的 PCB 不是不贴件副本');
    const checked = await checkClean(copyDir, copy, extra);
    if (checked.errors)
      throw new Error(`不贴件副本自身导出有 ${checked.errors} 个 error，停止注入`);
    return { ...applyAssemblyFaults(clean, plan, copy), copyErrors: checked.errors };
  } finally {
    await withProject(client, SCRATCH_PROJECT, (s) =>
      call(client, s, 'corpus/delete-boards', { boards: [made.board] }),
    );
  }
}

export interface CaseOutcome {
  run: CheckRun;
  errors: number;
}

export async function checkClean(
  dir: string,
  source: ProductionExport,
  extra: Record<string, unknown>,
  options: Parameters<typeof checkExport>[1] = {},
): Promise<CaseOutcome> {
  const run = checkExport(source, options);
  await writeReport(dir, source, run, extra);
  await writeInputs(join(dir, 'inputs'), source);
  return { run, errors: run.outcome.findings.filter((f) => f.severity === 'error').length };
}

export async function checkFaulty(
  dir: string,
  faulty: FaultyBoard | ReturnType<typeof applyAssemblyFaults>,
  extra: Record<string, unknown>,
): Promise<CaseOutcome & { score: Score }> {
  // 报告中的哈希和留档必须指向同一份被检压缩包。
  const source = { ...faulty.source, files: { ...faulty.source.files } };
  const original = unzipPackage(fileBytes(source.files.gerber, 'Gerber 压缩包'), 'gerber.zip');
  const changed =
    original.length !== faulty.files.length ||
    original.some(({ name, bytes }, i) => {
      const file = faulty.files[i]!;
      return file.name !== name || Buffer.compare(bytes, file.bytes) !== 0;
    });
  if (changed) {
    const bytes = zipSync(Object.fromEntries(faulty.files.map((f) => [f.name, f.bytes])));
    source.files.gerber = {
      ...source.files.gerber!,
      size: bytes.length,
      base64: Buffer.from(bytes).toString('base64'),
    };
  }
  const run = checkExport(source, {}, faulty.files);
  await writeReport(dir, source, run, extra);
  await writeInputs(join(dir, 'inputs'), source);
  const result = score(run.outcome.findings, faulty.faults);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'faults.json'),
    `${JSON.stringify({ board: faulty.source.board.name, eda: 'eda' in faulty ? faulty.eda : undefined, faults: faulty.faults, score: result }, null, 2)}\n`,
  );
  const errors = run.outcome.findings.filter((f) => f.severity === 'error').length;
  return { run, errors, score: result };
}

/** 保存被检的旧文件，runCheck 自行从指定工程和板重新导出对照包。 */
export async function checkProjectPackage(
  dir: string,
  input: ProductionExport,
  board: string,
  design: BoardDesign,
) {
  const inputs = join(dir, 'inputs');
  await writeInputs(inputs, input);
  const result = await runCheck({
    project: SCRATCH_PROJECT,
    board,
    out: dir,
    files: ['gerber.zip', 'pnp.csv', 'bom.csv'].map((name) => join(inputs, name)),
    options: design.spec.size === 'HV' ? { clearance: hvConfig } : {},
    severityOverrides: {},
  });
  if (result.context.mode !== 'project' || result.source?.board.name !== board)
    throw new Error('未按指定板子执行工程模式核验');
  return { run: result.run, source: result.source };
}

export interface ProductionBatch {
  fault: ProductionFault;
  score: Score;
  run: CheckRun;
  refreshed?: { pass: boolean; errors: number; timingsMs: Record<string, number> };
}

async function saveBatch(dir: string, batch: ProductionBatch) {
  const { fault, score, refreshed } = batch;
  await writeFile(
    join(dir, 'faults.json'),
    JSON.stringify({ faults: [fault], score, refreshed }, null, 2) + '\n',
  );
  return batch;
}

export async function runProductionFault(
  client: EdaClient,
  dir: string,
  clean: ProductionExport,
  design: BoardDesign,
  kind: ProductionKind,
): Promise<ProductionBatch> {
  const board = clean.board.name;
  if (kind !== 'stale') {
    const { source: input, fault } = injectFile(clean, design, kind);
    const { run, source } = await checkProjectPackage(dir, input, board, design);
    if (source.board.pcbUuid !== clean.board.pcbUuid) throw new Error('工程 PCB 已变更');
    return saveBatch(dir, { run, fault, score: score(run.outcome.findings, [fault]) });
  }
  // 垂直于两引脚的连线小幅移动，保留焊盘与走线的搭接。优先选顶面矩形阻容。
  const part = buildReference(clean.data)
    .components.filter(
      (c) =>
        c.mounted &&
        c.origin &&
        c.side &&
        /^[RC]0(402|603)$/.test(c.footprint ?? '') &&
        c.pads.length === 2 &&
        !c.pads.some((p) => p.hole),
    )
    .sort(
      (a, b) => Number(b.side === 'T') - Number(a.side === 'T') || a.ref.localeCompare(b.ref),
    )[0];
  if (!part?.origin || !part.side) throw new Error('缺少可移动的贴片阻容');
  const { ref, origin, side } = part;
  const vertical = part.pads[0]!.at.x === part.pads[1]!.at.x;
  const dx = vertical ? 5 : 0,
    dy = vertical ? 0 : 5;
  const made = await withProject(client, SCRATCH_PROJECT, (s) =>
    call<{ board: string; pcbUuid: string }>(client, s, 'corpus/move-component', {
      board,
      ref,
      x: origin.x / 25400,
      y: origin.y / 25400,
      dx,
      dy,
    }),
  );
  if (
    !made.board.startsWith(board + '_') ||
    !/^\d+$/.test(made.board.slice(board.length + 1)) ||
    !made.pcbUuid ||
    made.pcbUuid === clean.board.pcbUuid
  )
    throw new Error('移动副本标识无效');
  try {
    const { run, source } = await checkProjectPackage(dir, clean, made.board, design);
    if (source.board.pcbUuid !== made.pcbUuid) throw new Error('导出不是移动副本');
    const moved = buildReference(source.data).components.find((c) => c.ref === ref)?.origin;
    if (!moved || Math.hypot(moved.x - origin.x - dx * 25400, moved.y - origin.y - dy * 25400) > 25)
      throw new Error('副本导出坐标与预期不符');
    const mm = (p: { x: number; y: number }) => ({ x_mm: p.x / 1e6, y_mm: p.y / 1e6 });
    const fault = productionFault(
      kind,
      {
        type: 'move',
        ref,
        side,
        from: mm(origin),
        to: mm(moved),
      },
      '副本导出确认 ' + ref + ' 移动了 5 mil',
    );
    const fresh = await checkProjectPackage(join(dir, 'refreshed'), source, made.board, design);
    if (fresh.source.board.pcbUuid !== made.pcbUuid) throw new Error('重新核验时副本不符');
    const refreshed = {
      pass: fresh.run.outcome.checks.some((c) => c.code === 'F4' && c.status === 'pass'),
      errors: fresh.run.outcome.findings.filter((f) => f.severity === 'error').length,
      timingsMs: fresh.run.timings,
    };
    return saveBatch(dir, { run, fault, score: score(run.outcome.findings, [fault]), refreshed });
  } finally {
    await withProject(client, SCRATCH_PROJECT, (s) =>
      call(client, s, 'corpus/delete-boards', { boards: [made.board] }),
    );
  }
}
