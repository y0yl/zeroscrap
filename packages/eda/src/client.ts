import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseEnvelope } from './envelope.ts';
import type { EdaEnvelope } from './envelope.ts';
import { parseHelpHeader } from './version.ts';
import type { EdaClientVersion } from './version.ts';

export interface ExecResult {
  stdout: string;
  stderr: string;
  /** 进程退出码；被信号终止时为 null。 */
  exitCode: number | null;
  timedOut: boolean;
  /** 输出超过 MAX_OUTPUT_BYTES，进程被终止。 */
  outputTooLarge?: boolean;
}

/** 运行一个外部程序。测试里用假实现替换（mock EDA，结果不进入报告）。 */
export type Exec = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<ExecResult>;

/** 单次 CLI 输出的上限。导出文件经 invoke 返回时会很大，M0 spike 实测后再调整。 */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

export const nodeExec: Exec = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const code = error?.code;
        if (code === 'ENOENT' || code === 'EACCES') {
          reject(new Error(`无法运行 ${file}（${code}）`, { cause: error }));
          return;
        }
        const outputTooLarge = code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
        resolve({
          stdout,
          stderr,
          exitCode: error ? (typeof code === 'number' ? code : null) : 0,
          timedOut: Boolean(error?.killed) && !outputTooLarge,
          outputTooLarge,
        });
      },
    );
  });

export interface EdaDoctorValue {
  endpoint: string;
  connected: boolean;
  bridgeVersion: string | null;
  versionMatch: boolean | null;
  resultChannel?: unknown;
}

export type EdaRunMode = 'ONLINE' | 'OFFLINE' | 'HALF_OFFLINE';

/** `session list` 的一项（4.1.128 实测字段）。 */
export interface EdaSession {
  sessionId: string;
  renderId?: number;
  status?: string;
  headless?: boolean;
  /** `cli`：由命令行打开；`user`：用户在界面里打开。 */
  origin?: string;
  /** 用 `open --path` 打开的工程路径；其他情况为 null。 */
  path: string | null;
  title?: string;
}

/** packages/eda/scripts/ 里的固定模板（编辑器内只执行这些代码，数据通过参数传入）。 */
const TEMPLATE_NAMES = [
  'project-info',
  'export-production',
  'blob-chunk',
  // M0 spike（scripts/spike-eda.ts）；build-* 和 create-* 只写专用草稿工程 ZeroScrap-Scratch
  'spike/projects-paths',
  'spike/lib-probe',
  'spike/create-scratch-project',
  'spike/build-schematic',
  'spike/build-pcb',
  'spike/blob-probe',
  'spike/size-probe',
  // 语料生成与故障注入，只写 ZeroScrap-Scratch 里名字以 ZS- 开头的板
  'corpus/build-schematic',
  'corpus/build-pcb',
  'corpus/design-check',
  'corpus/delete-boards',
  'corpus/inject-copper',
  'corpus/move-component',
  'corpus/set-bom-flag',
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

/** `open` 的返回值（4.1.128 实测字段）。 */
export interface EdaOpenValue {
  sessionId: string;
  renderId?: number;
  path: string | null;
  headless: boolean;
}

export function templatePath(name: TemplateName): string {
  if (!TEMPLATE_NAMES.includes(name)) throw new Error('未登记的 EDA 模板');
  return fileURLToPath(new URL(`../scripts/${name}.js`, import.meta.url)).replace(/\\/g, '/');
}

/** 只组合仓库里的固定源码。模板从第一行开始，末尾加换行以容纳行尾注释。 */
async function asciiTemplate(template: TemplateName): Promise<string> {
  const [body, wrapper] = await Promise.all([
    readFile(templatePath(template), 'utf8'),
    readFile(new URL('../scripts/invoke-ascii.js', import.meta.url), 'utf8'),
  ]);
  // 回调使模板自身的 $&、$' 等字符保持原样。
  return wrapper.replace('zeroScrapTemplate()', () => `(async () => {${body}\n})()`);
}

/** Buffer.from(base64) 会忽略非法字符，普通 UTF-8 解码会替换坏字节，两个阶段均须严格检查。 */
function decodeTemplateResult<T>(env: EdaEnvelope): EdaEnvelope<T> {
  if (!env.ok) return env;
  const invalid = (reason: string): EdaEnvelope<T> => ({
    ok: false,
    error: { code: 'INVALID_TEMPLATE_RESULT', message: `模板返回值还原失败：${reason}` },
  });
  if (typeof env.value !== 'string') return invalid('缺少 base64 字符串');
  const bytes = Buffer.from(env.value, 'base64');
  if (bytes.toString('base64') !== env.value) return invalid('base64 编码无效');
  if (!isUtf8(bytes)) return invalid('UTF-8 编码无效');
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    return invalid('JSON 解析失败');
  }
  if (!Array.isArray(decoded) || decoded.length > 1) return invalid('JSON 包装格式无效');
  return { ...env, value: decoded[0] as T };
}

export class EdaClient {
  readonly executable: string;
  private readonly exec: Exec;

  constructor(executable: string, exec: Exec = nodeExec) {
    this.executable = executable;
    this.exec = exec;
  }

  async run<T>(args: readonly string[], timeoutMs = 30_000): Promise<EdaEnvelope<T>> {
    const result = await this.exec(this.executable, args, timeoutMs);
    if (result.outputTooLarge) {
      return {
        ok: false,
        error: { code: 'CLI_OUTPUT_TOO_LARGE', message: `命令 ${args[0] ?? ''} 的输出超过上限` },
      };
    }
    if (result.timedOut) {
      return {
        ok: false,
        error: {
          code: 'CLI_TIMEOUT',
          message: `命令 ${args.join(' ')} 超过 ${timeoutMs}ms 未返回`,
        },
      };
    }
    return parseEnvelope(result.stdout) as EdaEnvelope<T>;
  }

  /** 读取 `--help` 头部的产品名和版本。 */
  async version(): Promise<EdaClientVersion | null> {
    const result = await this.exec(this.executable, ['--help'], 30_000);
    return parseHelpHeader(result.stdout);
  }

  doctor(): Promise<EdaEnvelope<EdaDoctorValue>> {
    return this.run<EdaDoctorValue>(['doctor']);
  }

  modeQuery(): Promise<EdaEnvelope<{ mode: EdaRunMode }>> {
    return this.run<{ mode: EdaRunMode }>(['mode', 'query']);
  }

  sessionList(): Promise<EdaEnvelope<EdaSession[]>> {
    return this.run<EdaSession[]>(['session', 'list']);
  }

  /** 打开一个编辑器窗口；给 `path` 时同时打开该工程。用完必须调用 `sessionClose`。 */
  open(path?: string, headless = true, timeoutMs = 120_000): Promise<EdaEnvelope<EdaOpenValue>> {
    const args = ['open', '--headless', String(headless)];
    if (path !== undefined) args.push('--path', path.replace(/\\/g, '/'));
    return this.run<EdaOpenValue>(args, timeoutMs);
  }

  /** 关闭自己打开的会话并销毁窗口。不要用于 origin 为 user 的窗口。 */
  sessionClose(sessionId: string): Promise<EdaEnvelope<unknown>> {
    return this.run(['session', 'close', '--session', sessionId, '--destroy', 'true']);
  }

  /** 4.1.128 的 stdout 在 64 KiB 附近可能损坏多字节字符。统一以纯 ASCII 返回。 */
  async invokeTemplate<T>(
    sessionId: string,
    template: TemplateName,
    args?: Record<string, unknown>,
    timeoutMs = 60_000,
  ): Promise<EdaEnvelope<T>> {
    const source = await asciiTemplate(template);
    const path = join(tmpdir(), `ZeroScrap-${randomUUID()}-${basename(template)}.js`);
    await writeFile(path, source, { flag: 'wx', mode: 0o600 });
    try {
      return decodeTemplateResult<T>(await this.invokeFile(sessionId, path, args, timeoutMs));
    } finally {
      await unlink(path);
    }
  }

  /** 仅供 M0 探针测量原始 CLI 边界和传输损坏，固定为 size-probe。 */
  invokeRawSizeProbe(
    sessionId: string,
    args: Record<string, unknown>,
    timeoutMs = 60_000,
  ): Promise<EdaEnvelope<string>> {
    return this.invokeFile(sessionId, templatePath('spike/size-probe'), args, timeoutMs);
  }

  private invokeFile<T>(
    sessionId: string,
    path: string,
    args: Record<string, unknown> | undefined,
    timeoutMs: number,
  ): Promise<EdaEnvelope<T>> {
    const cliArgs = [
      'invoke',
      '--session',
      sessionId,
      '--code-file',
      path.replace(/\\/g, '/'),
      '--timeout',
      String(timeoutMs),
    ];
    if (args !== undefined) cliArgs.push('--args', JSON.stringify(args));
    return this.run<T>(cliArgs, timeoutMs + 15_000);
  }
}
