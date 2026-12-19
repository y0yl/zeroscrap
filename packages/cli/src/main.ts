import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';

import { CORE_VERSION, ParseError } from '@zeroscrap/core';
import { EDA_CLI_ENV, EdaError, locateEdaCli } from '@zeroscrap/eda';
import { serveMcp, summarizeRun, type CheckArgs } from '@zeroscrap/mcp';

import { applyFlags, loadConfig } from './config.ts';
import { attachmentNote } from './files.ts';
import { hideHome, modeNames, runCheck, type ExportProject } from './commands/check.ts';

import { defaultDoctorDeps, formatDoctorText, runDoctor } from './commands/doctor.ts';

/** 退出码（docs/PLAN.md §4）。 */
export const ExitCode = {
  OK: 0,
  FINDINGS: 1,
  PARSE_ERROR: 2,
  EDA_ERROR: 3,
  OTHER_ERROR: 4,
} as const;

const HELP = `零废板 ZeroScrap ${CORE_VERSION}：下单前生产包全等价核验

用法：
  zs <命令> [选项]

命令：
  doctor      检查嘉立创EDA客户端、CLI 连接、运行模式和当前打开的工程
  check       核验生产文件的连通性、装配、BOM 和钢网
  mcp         通过标准输入输出启动 MCP 服务器
  bench       合成语料 + 故障注入基准测试（未实现）

选项：
  -h, --help     显示帮助
  -v, --version  显示版本
`;

const DOCTOR_HELP = `用法：
  zs doctor [--json] [--eda-cli <路径>]

检查嘉立创EDA客户端、CLI 连接、运行模式和当前打开的工程。只读，不打开、不关闭、不修改任何窗口和工程。

选项：
  --json            输出 JSON
  --eda-cli <路径>  指定 lceda-pro / easyeda-pro 可执行文件（也可用环境变量 ${EDA_CLI_ENV}）

退出码：0 实时模式就绪；3 EDA 未就绪（文件模式仍可用）；4 其他错误
`;

async function doctorCommand(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      json: { type: 'boolean', default: false },
      'eda-cli': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(DOCTOR_HELP);
    return ExitCode.OK;
  }
  const report = await runDoctor({
    ...defaultDoctorDeps,
    locate: () => locateEdaCli(undefined, values['eda-cli']),
  });
  process.stdout.write(
    values.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorText(report),
  );
  return report.liveMode.ready ? ExitCode.OK : ExitCode.EDA_ERROR;
}

const CHECK_HELP = `用法：
  zs check [--project <工程路径>] [--board <板名>] [选项]
  zs check [--project <工程路径>] --files <路径…> [--ipc356 <文件>] [选项]

省略 --files 时导出工程生产文件。提供 --files 时只核验给定文件。
--files 和 --ipc356 同用且没有 --project 时完全离线。指定工程时优先使用工程，
仅在 EDA 无法连接时改用备用 IPC-D-356A。报告列出未执行的检查和原因。

选项：
  --files <路径…>        Gerber zip、散放的层与钻孔、目录、坐标或 BOM（文本或 xlsx），可混合
  --ipc356 <文件>        IPC-D-356A 网表，须与 --files 同用。目录中的其他网表只作附件
  --project <路径>       在单独的无头会话里打开工程，否则使用编辑器当前工程
  --board <板名>         指定工程里的板，默认第一块
  --out <目录>           输出 findings.json 和 report.html，默认 runs/check/<时间>
  --config <文件>        YAML 配置，默认读取当前目录的 zeroscrap.yaml，缺省使用内置值
  --allow-short <A,B,…>  允许短接的网络组，可重复，覆盖配置中的全部组
  --position-tolerance-mm <数值>  位置容差（默认 0.05 mm）
  --angle-tolerance-deg <数值>    角度容差（默认 0.5 度）
  --stencil-thickness-mm <数值>   钢网厚度（默认 0.12 mm）
  --min-area-ratio <数值>         S3 最小面积比（默认 0.66）
  --min-width-ratio <数值>        S3 最小宽厚比（默认 1.5）
  --json                 在终端输出 JSON 摘要
  --eda-cli <路径>       指定客户端可执行文件，优先于 ${EDA_CLI_ENV}，路径无效时不查找其他客户端
  -h, --help             显示帮助

配置键（命令行优先）：copperLayers（文件模式铜层数，正整数）、positionToleranceMm、angleToleranceDeg、stencilThicknessMm、
minAreaRatio、minWidthRatio、allowedShorts（网络名列表的列表）、dnpRefs（不贴件位号列表）、
throughHoleReflowRefs（通孔回流位号列表）、severityOverrides（检查代码到 error、warning、info 的映射）、
clearance（网络分组、槽宽阈值和距离规则，见 zeroscrap.example.yaml）。

退出码：0 没有错误；1 有错误级问题；2 生产文件无法解析；3 EDA 错误；4 参数、配置或其他错误
`;

const stamp = (d = new Date()) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19)
    .replaceAll(':', '-');

// parseArgs 的 multiple 只接受重复选项，先展开连续路径。
function fileArgs(args: readonly string[]) {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    result.push(arg);
    if (arg === '--files' || arg.startsWith('--files=')) {
      if (arg === '--files') {
        if (!args[i + 1] || args[i + 1]!.startsWith('-'))
          throw new Error('--files 需要至少一个路径');
        result.push(args[++i]!);
      }
      while (args[i + 1] !== undefined && !args[i + 1]!.startsWith('-'))
        result.push('--files', args[++i]!);
    }
  }
  return result;
}

async function checkCommand(args: readonly string[], getProject?: ExportProject): Promise<number> {
  const { values } = parseArgs({
    args: fileArgs(args),
    options: {
      project: { type: 'string' },
      board: { type: 'string' },
      out: { type: 'string' },
      'allow-short': { type: 'string', multiple: true },
      files: { type: 'string', multiple: true },
      ipc356: { type: 'string', multiple: true },
      config: { type: 'string' },
      'position-tolerance-mm': { type: 'string' },
      'angle-tolerance-deg': { type: 'string' },
      'stencil-thickness-mm': { type: 'string' },
      'min-area-ratio': { type: 'string' },
      'min-width-ratio': { type: 'string' },
      json: { type: 'boolean', default: false },
      'eda-cli': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(CHECK_HELP);
    return ExitCode.OK;
  }
  if (values.ipc356 && !values.files) throw new Error('--ipc356 需要与 --files 一起使用');
  if (values.ipc356 && values.ipc356.length !== 1)
    throw new Error('--ipc356 重复，只能提供一份 IPC-D-356A');
  if (values.files?.includes('') || values.ipc356?.includes('') || values.project === '')
    throw new Error('输入路径不能为空');
  const config = await loadConfig(values.config);
  applyFlags(config.options, values);
  const out = resolve(values.out ?? join('runs', 'check', stamp()));
  const { source, run, context } = await runCheck(
    {
      ...config,
      project: values.project,
      edaCli: values['eda-cli'],
      board: values.board,
      files: values.files,
      ipc356: values.ipc356?.[0],
      out,
    },
    getProject,
  );
  const { checks, findings } = run.outcome;
  const errors = findings.filter((f) => f.severity === 'error');
  if (values.json) {
    const summary = {
      ...context,
      board: source?.board.name ?? null,
      out,
      timingsMs: run.timings,
      warnings: run.outcome.warnings,
      clearance: run.outcome.clearance,
      checks,
      findings,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    if (context.fallbackReason)
      process.stdout.write(context.fallbackReason + '，自动转文件模式。\n');
    for (const file of context.attachments)
      if (file.kind === 'ipc356') process.stdout.write(attachmentNote(file) + '\n');
    for (const change of context.severityChanges)
      process.stdout.write('严重度覆盖：' + change + '\n');
    const label = source
      ? source.project.friendlyName +
        ' / ' +
        source.board.name +
        '（' +
        modeNames[context.mode] +
        '）'
      : modeNames.file;
    const line = findings
      .filter((f) => f.severity !== 'info')
      .map((f) => `  ${f.id}  ${f.layer ?? ''}  ${f.message}\n`);
    const skipped = checks.filter((c) => c.status === 'not_run').length;
    process.stdout.write(
      `${label}：错误 ${errors.length} 个，` +
        `警告 ${findings.filter((f) => f.severity === 'warning').length} 个，未执行的检查 ${skipped} 项\n` +
        line.join('') +
        `报告：${hideHome(join(out, 'report.html'))}\n`,
    );
  }
  return errors.length ? ExitCode.FINDINGS : ExitCode.OK;
}

// 核验在独立线程里运行，避免几何计算阻塞标准输入。
if (parentPort && workerData === 'zs_check') {
  const port = parentPort;
  port.once('message', (args: CheckArgs) => {
    void checkForMcp(args).then(
      (result) => port.postMessage(result),
      (error: unknown) => {
        const message =
          error instanceof ParseError && error.line === undefined
            ? `${error.file}:1: ${error.reason}（无法定位具体行）`
            : error instanceof Error
              ? error.message
              : String(error);
        port.postMessage({ error: message });
      },
    );
  });
}

async function checkForMcp({ config, limit, ...request }: CheckArgs) {
  const { run, context } = await runCheck({ ...(await loadConfig(config)), ...request });
  return summarizeRun(run.outcome, context, request.out, limit);
}

export async function main(argv: readonly string[], getProject?: ExportProject): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === undefined || command === '-h' || command === '--help' || command === 'help') {
      process.stdout.write(HELP);
      return ExitCode.OK;
    }
    if (command === '-v' || command === '--version') {
      process.stdout.write(`${CORE_VERSION}\n`);
      return ExitCode.OK;
    }
    if (command === 'doctor') return await doctorCommand(rest);
    if (command === 'mcp') {
      if (rest.length) throw new Error('用法：zs mcp');
      await serveMcp(runDoctor, new URL(import.meta.url));
      return ExitCode.OK;
    }
    if (command === 'check') return await checkCommand(rest, getProject);
    process.stderr.write(`zs：命令「${command}」尚未实现。运行 zs --help 查看可用命令。\n`);
    return ExitCode.OTHER_ERROR;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`zs：${message}\n`);
    if (error instanceof ParseError) return ExitCode.PARSE_ERROR;
    if (error instanceof EdaError) return ExitCode.EDA_ERROR;
    return ExitCode.OTHER_ERROR;
  }
}
