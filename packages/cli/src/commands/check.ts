import { access, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  CORE_VERSION,
  loadPackage,
  unzipPackage,
  parseIpcD356,
  referenceFromIpc356,
  parseJlcedaNetlist,
  ParseError,
  renderHtmlReport,
  runChecks,
  type CheckOutcome,
  type CheckInput,
  type ProductionPackage,
} from '@zeroscrap/core';
import {
  buildReference,
  EdaClient,
  EdaError,
  exportProduction,
  fileBytes,
  liveInput,
  locateEdaCli,
  withProject,
  type ProductionExport,
  type ExportedFile,
} from '@zeroscrap/eda';

import { applySeverity, type Config, type CheckOptions } from '../config.ts';
import {
  attachmentNote,
  fingerprint,
  parseLayers,
  readInput,
  readProduction,
  type Attachment,
  type InputHash,
} from '../files.ts';

export interface CheckRun {
  outcome: CheckOutcome;
  package: ProductionPackage;
  /** 各阶段耗时，毫秒。 */
  timings: Record<string, number>;
}

/** 对一次导出做核验。files 可以换成别处来的生产文件，标准答案始终取自这次导出的图元。 */
export function checkExport(
  source: ProductionExport,
  options: CheckOptions = {},
  files?: ReturnType<typeof liveInput>['files'],
): CheckRun {
  const timings: Record<string, number> = {};
  let last = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timings[name] = Math.round(now - last);
    last = now;
  };
  const input = liveInput(source);
  lap('标准答案');
  const pack = loadPackage(files ?? input.files);
  lap('解析');
  const current = files ? loadPackage(input.files) : undefined;
  if (current) lap('解析工程导出');
  const outcome = runChecks({
    current,
    package: pack,
    reference: input.reference,
    pickAndPlace: input.pickAndPlace,
    bom: input.bom,
    netlists: input.netlists,
    options,
  });
  lap('核验');
  if (outcome.freshnessMs !== undefined) {
    timings.F4 = Math.round(outcome.freshnessMs);
    timings['核验'] = timings['核验']! - timings.F4;
  }
  return { outcome, package: pack, timings };
}

/** 报告和入库的运行记录里不出现用户名。 */
export function hideHome(path: string, home = homedir()): string {
  const normal = (p: string) => p.replaceAll('\\', '/');
  const full = normal(path);
  const prefix = normal(home);
  return full.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)
    ? `%USERPROFILE%${full.slice(prefix.length)}`
    : full;
}

export function reportMeta(
  source: ProductionExport | undefined,
  timings: Record<string, number>,
  checkedAt: Date,
): [string, string][] {
  const project: [string, string][] = source
    ? [
        ['工程', source.project.friendlyName],
        ['板子', source.board.name],
        ['客户端', `嘉立创EDA专业版 ${source.editorVersion}`],
      ]
    : [];
  return [
    ...project,
    ['核验时间', checkedAt.toLocaleString('zh-CN', { hour12: false })],
    ['标准答案', source ? 'EDA 工程的图元与网表' : 'IPC-D-356A 测试点'],
    [
      '耗时',
      Object.entries(timings)
        .map(([k, ms]) => `${k} ${ms} ms`)
        .join('，'),
    ],
    ['版本', `ZeroScrap ${CORE_VERSION}`],
  ];
}

interface ReportContext {
  mode: 'live' | 'project' | 'file';
  inputs: InputHash[];
  attachments: Attachment[];
  fallbackReason?: string;
  severityOverrides: Config['severityOverrides'];
  severityChanges: string[];
  options: CheckOptions;
}

export const modeNames = {
  live: '实时模式',
  project: '工程模式（核验已有文件）',
  file: '文件模式',
};

function exportedInputs(source: ProductionExport, includeProduction: boolean) {
  const { gerber, pnpCsv, bomCsv, pcbNetlistFile } = source.files;
  const files = [pcbNetlistFile, source.schNetlists.JLCEDA];
  if (includeProduction) files.push(gerber, pnpCsv, bomCsv);
  else if (gerber) files.push({ ...gerber, name: '工程当场导出/' + gerber.name });
  return files.flatMap((f) =>
    f ? [fingerprint({ name: f.name, bytes: fileBytes(f, f.name) })] : [],
  );
}

/** 写出 findings.json 和 report.html。 */
export async function writeReport(
  dir: string,
  source: ProductionExport | undefined,
  run: CheckRun,
  extra: Record<string, unknown> = {},
  context?: ReportContext,
): Promise<void> {
  const mode = context?.mode ?? 'live';
  const inputs = context?.inputs ?? (source ? exportedInputs(source, true) : []);
  const title = source?.board.name ?? '生产文件';
  const checkedAt = new Date();
  await mkdir(dir, { recursive: true });
  const json = {
    tool: { name: 'ZeroScrap', version: CORE_VERSION },
    checkedAt: checkedAt.toISOString(),
    editorVersion: source?.editorVersion ?? null,
    project: source?.project.friendlyName ?? null,
    board: source?.board.name ?? null,
    mode,
    inputs,
    ...context,
    ...extra,
    timingsMs: run.timings,
    checks: run.outcome.checks,
    clearance: run.outcome.clearance,
    findings: run.outcome.findings,
    stats: run.outcome.stats,
    warnings: run.outcome.warnings,
  };
  await writeFile(join(dir, 'findings.json'), `${JSON.stringify(json, null, 2)}\n`);
  const meta = reportMeta(source, run.timings, checkedAt);
  meta.unshift(['模式', modeNames[mode]]);
  if (context?.fallbackReason) meta.push(['自动转文件模式', context.fallbackReason]);
  for (const change of context?.severityChanges ?? []) meta.push(['严重度覆盖', change]);
  for (const input of inputs) meta.push(['SHA-256', input.name + ' ' + input.sha256]);
  const html = renderHtmlReport({
    title,
    meta,
    outcome: run.outcome,
    package: run.package,
  });
  await writeFile(join(dir, 'report.html'), html);
}

/** 被检的生产文件原样留档，便于复核。zip 不入库。 */
export async function writeInputs(dir: string, source: ProductionExport): Promise<void> {
  await mkdir(dir, { recursive: true });
  const names: Record<string, string> = {
    gerber: 'gerber.zip',
    pnpCsv: 'pnp.csv',
    bomCsv: 'bom.csv',
    ipcD356a: 'board.ipc356',
    pcbNetlistFile: 'pcb-netlist.json',
  };
  for (const [key, name] of Object.entries(names))
    await writeFile(join(dir, name), fileBytes(source.files[key], key));
  await writeFile(
    join(dir, 'sch-netlist.json'),
    fileBytes(source.schNetlists.JLCEDA, '原理图网表'),
  );
}

export interface LiveCheckOptions {
  project?: string;
  board?: string;
  out: string;
  allowedShorts: [string, string][];
}

/** 已经打开的工程：恰好有一个时才自动选用，多个时让用户指定，不猜。 */
async function openSession(client: EdaClient): Promise<string> {
  const sessions = await client.sessionList();
  if (!sessions.ok) throw new EdaError(`取窗口列表失败：${sessions.error.message}`);
  const found: string[] = [];
  for (const s of sessions.value) {
    if (s.status === 'closed') continue;
    const info = await client.invokeTemplate<{ friendlyName?: string } | null>(
      s.sessionId,
      'project-info',
    );
    if (info.ok && info.value?.friendlyName) found.push(s.sessionId);
  }
  if (found.length === 1) return found[0]!;
  throw new EdaError(
    found.length
      ? '同时打开了多个工程，请用 --project 指定要核验的工程'
      : '编辑器里没有打开的工程。请先打开工程，或用 --project 指定工程路径',
  );
}

/** 只在确认无法连接时启用备用网表。 */
export class ConnectionError extends EdaError {}

export type ExportProject = (
  project?: string,
  board?: string,
  edaCli?: string,
) => Promise<ProductionExport>;
export const exportProject: ExportProject = async (project, board, edaCli) => {
  if (project)
    await access(project).catch(() => {
      throw new EdaError('工程路径不存在或不可访问：' + hideHome(project));
    });
  const { found, invalidPath } = locateEdaCli(undefined, edaCli);
  if (invalidPath !== undefined)
    throw new ConnectionError(
      '指定的客户端路径不存在或不是文件：' + (hideHome(invalidPath) || '（空路径）'),
    );
  if (!found) throw new ConnectionError('找不到嘉立创EDA客户端');
  const client = new EdaClient(found.executable);
  const probe = await client.doctor().catch((error: Error) => {
    throw new ConnectionError(error.message);
  });
  if (!probe.ok) throw new EdaError('EDA 连接探测失败：' + probe.error.message);
  if (!probe.value.connected) throw new ConnectionError('未连接到嘉立创EDA编辑器');
  if (probe.value.versionMatch === false) throw new EdaError('CLI 与编辑器版本不一致');
  const work = (sessionId: string) => exportProduction(client, sessionId, board);
  return project ? withProject(client, resolve(project), work) : work(await openSession(client));
};

// 只读工程图元和两份网表，避免把重新导出的坐标或 BOM 混入被检文件。
function projectReference(source: ProductionExport) {
  function netlist(file: ExportedFile | null | undefined, label: string) {
    const bytes = fileBytes(file, label);
    const name = file?.name || label;
    try {
      return parseJlcedaNetlist(new TextDecoder('utf-8', { fatal: true }).decode(bytes), name);
    } catch (error) {
      throw new ParseError({
        file: name,
        code: 'INVALID_NETLIST',
        reason: (error as Error).message,
      });
    }
  }
  return {
    reference: buildReference(source.data),
    netlists: {
      pcb: netlist(source.files.pcbNetlistFile, 'PCB 网表'),
      schematic: netlist(source.schNetlists.JLCEDA, '原理图网表'),
    },
  };
}

interface Request extends Config {
  out: string;
  edaCli?: string;
  project?: string;
  board?: string;
  files?: string[];
  ipc356?: string;
}

export async function runCheck(request: Request, getProject: ExportProject = exportProject) {
  const { files, ipc356, project, board, options, severityOverrides } = request;
  const start = performance.now();
  const production = files ? await readProduction(files, ipc356) : undefined;
  const attachments = production?.attachments ?? [];
  const pack = production ? parseLayers(production) : undefined;
  const parsed = performance.now();
  let source: ProductionExport | undefined;
  let fallbackReason: string | undefined;
  if (project || !ipc356) {
    try {
      source = await getProject(project, board, request.edaCli);
    } catch (error) {
      const unused = attachments.filter((a) => a.kind === 'ipc356').map((a) => a.name);
      if (error instanceof EdaError && !ipc356 && unused.length)
        throw new EdaError(
          `${error.message}。发现附带的 IPC-D-356A 网表（${unused.join('、')}），请用 --ipc356 <文件路径> 指定其中一份进行离线核验`,
          { cause: error },
        );
      if (!(error instanceof ConnectionError)) throw error;
      if (!ipc356 || !files)
        throw new EdaError(
          error.message + '。请用 --files <生产文件…> --ipc356 <IPC-D-356A 文件> 离线核验',
        );
      fallbackReason = error.message;
    }
  }
  const exported = performance.now();
  const inputs = production?.inputs ?? [];
  if (source) inputs.push(...exportedInputs(source, !production));
  let run: CheckRun;
  if (production && pack) {
    let standard: Pick<CheckInput, 'reference' | 'netlists'>;
    if (source) standard = projectReference(source);
    else {
      const ipc = await readInput(ipc356!);
      inputs.push(fingerprint(ipc));
      standard = {
        reference: referenceFromIpc356(
          parseIpcD356(ipc.bytes, ipc.name),
          pack,
          options.copperLayers,
        ),
      };
    }
    const current = source
      ? loadPackage(
          unzipPackage(fileBytes(source.files.gerber, 'Gerber 压缩包'), source.files.gerber!.name),
        )
      : undefined;
    const ready = performance.now();
    const outcome = runChecks({
      package: pack,
      ...standard,
      current,
      pickAndPlace: production.pickAndPlace,
      bom: production.bom,
      options,
    });
    outcome.warnings.push(...attachments.map(attachmentNote));
    run = {
      package: pack,
      outcome,
      timings: {
        解析: Math.round(parsed - start),
        标准答案: Math.round(ready - exported),
        核验: Math.round(performance.now() - ready - (outcome.freshnessMs ?? 0)),
        ...(current && { F4: Math.round(outcome.freshnessMs!) }),
      },
    };
  } else run = checkExport(source!, options);
  if (source) run.timings = { 导出: Math.round(exported - parsed), ...run.timings };
  const context: ReportContext = {
    mode: source ? (files ? 'project' : 'live') : 'file',
    inputs,
    attachments,
    fallbackReason,
    options,
    severityOverrides,
    severityChanges: applySeverity(run.outcome, severityOverrides),
  };
  await writeReport(request.out, source, run, {}, context);
  return { source, run, context };
}

export async function runLiveCheck(
  options: LiveCheckOptions,
): Promise<{ source: ProductionExport; run: CheckRun }> {
  const { source, run } = await runCheck({
    ...options,
    options: { allowedShorts: options.allowedShorts },
    severityOverrides: {},
  });
  return { source: source!, run };
}
