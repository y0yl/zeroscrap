import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { EdaClient, locateEdaCli } from '@zeroscrap/eda';

export function stamp(d = new Date()): string {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19).replaceAll(':', '-');
}

/** 相对路径和原始内容共同确定版本，不受遍历顺序和运行产物影响。 */
function sourceSha256(root: string) {
  const hash = createHash('sha256');
  function visit(dir: string) {
    const entries = readdirSync(join(root, dir), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = entry.name;
      const path = dir ? dir + '/' + name : name;
      if (entry.isDirectory()) {
        if (!dir && !['packages', 'scripts', 'tests'].includes(name)) continue;
        if (!['node_modules', 'dist', 'coverage', 'tmp', 'runs'].includes(name)) visit(path);
      } else if (
        entry.isFile() &&
        (/\.[cm]?[jt]sx?$/.test(name) ||
          /^(?:package(?:-lock)?|tsconfig(?:\.base)?)\.json$/.test(name))
      ) {
        const bytes = readFileSync(join(root, path));
        hash.update(path + '\0' + bytes.length + '\0').update(bytes);
      }
    }
  }
  visit('');
  return hash.digest('hex');
}

/** 没有可用的提交时，保留源码指纹。 */
export function gitState(root = process.cwd()): {
  commit: string | null;
  dirty: boolean;
  sourceSha256?: string;
} {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  let commit: string;
  try {
    commit = git('rev-parse', '--short', '--verify', 'HEAD');
  } catch {
    return { commit: null, dirty: true, sourceSha256: sourceSha256(root) };
  }
  return { commit, dirty: git('status', '--porcelain', '--', '.', ':!runs') !== '' };
}

export function connect(): EdaClient {
  const { found } = locateEdaCli();
  if (!found) throw new Error('找不到嘉立创EDA客户端，运行 npm run zs -- doctor 查看详情');
  return new EdaClient(found.executable);
}
