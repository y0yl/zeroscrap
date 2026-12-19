import { statSync } from 'node:fs';

export interface LocateDeps {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  fileExists: (path: string) => boolean;
}

export interface LocatedCli {
  /** 可执行文件的路径（正斜杠）。 */
  executable: string;
  command: 'lceda-pro' | 'easyeda-pro';
  /** 找到它的途径。 */
  source: 'env' | 'path' | 'default-location';
}

/** 环境变量 ZS_EDA_CLI 可指定客户端可执行文件，优先级最高。 */
export const EDA_CLI_ENV = 'ZS_EDA_CLI';

const COMMANDS = ['lceda-pro', 'easyeda-pro'] as const;

const defaultDeps: LocateDeps = {
  env: process.env,
  platform: process.platform,
  fileExists(path) {
    try {
      return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
      return false;
    }
  },
};

function toForwardSlashes(path: string): string {
  return path.replace(/\\/g, '/');
}

function commandOf(executable: string): LocatedCli['command'] {
  return /easyeda-pro(\.exe)?$/i.test(executable) ? 'easyeda-pro' : 'lceda-pro';
}

/**
 * 显式指定的客户端无效时立即返回。未指定时依次查找 PATH 和 Windows 默认安装位置。
 * 同时装了国内版和国际版时优先国内版（lceda-pro）；所有候选都在 `candidates` 里返回，便于提示。
 */
export function locateEdaCli(
  deps: LocateDeps = defaultDeps,
  explicitPath = deps.env[EDA_CLI_ENV],
): {
  found: LocatedCli | null;
  candidates: LocatedCli[];
  invalidPath?: string;
} {
  const candidates: LocatedCli[] = [];
  const seen = new Set<string>();
  const add = (path: string, source: LocatedCli['source']): void => {
    const executable = toForwardSlashes(path);
    const key = deps.platform === 'win32' ? executable.toLowerCase() : executable;
    if (seen.has(key) || !deps.fileExists(executable)) return;
    seen.add(key);
    candidates.push({ executable, command: commandOf(executable), source });
  };

  if (explicitPath !== undefined) {
    add(explicitPath, 'env');
    if (!candidates.length)
      return { found: null, candidates, invalidPath: toForwardSlashes(explicitPath) };
  }

  const isWindows = deps.platform === 'win32';
  const exeSuffix = isWindows ? '.exe' : '';
  const pathVar = deps.env.PATH ?? deps.env.Path ?? '';
  const dirs = pathVar
    .split(isWindows ? ';' : ':')
    .map((d) => toForwardSlashes(d.trim().replace(/^"(.*)"$/, '$1')).replace(/\/+$/, ''))
    .filter((d) => d !== '');
  for (const command of COMMANDS) {
    for (const dir of dirs) add(`${dir}/${command}${exeSuffix}`, 'path');
  }

  if (isWindows) {
    const bases = [deps.env.ProgramFiles, deps.env['ProgramFiles(x86)'], 'C:/Program Files'];
    for (const command of COMMANDS) {
      for (const base of bases) {
        if (base) add(`${toForwardSlashes(base)}/${command}/${command}.exe`, 'default-location');
      }
    }
  }

  const found =
    candidates.find((c) => c.source === 'env') ??
    candidates.find((c) => c.command === 'lceda-pro') ??
    candidates.find((c) => c.command === 'easyeda-pro') ??
    null;
  return { found, candidates };
}
