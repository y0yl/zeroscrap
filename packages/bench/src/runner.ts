import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { checkExport, writeInputs, writeReport, type CheckRun } from '@zeroscrap/cli/check';
import { unzipPackage, type PackageFile } from '@zeroscrap/core';
import {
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
): Promise<CaseOutcome> {
  const run = checkExport(source);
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
