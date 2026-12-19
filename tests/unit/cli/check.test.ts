import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { hideHome } from '../../../packages/cli/src/commands/check.ts';

const run = promisify(execFile);
const bin = fileURLToPath(new URL('../../../packages/cli/bin/zs.js', import.meta.url));
const zs = (...args: string[]) => run(process.execPath, [bin, 'check', ...args]);

describe('zs check 参数（不连接 EDA）', () => {
  it('--help 写明退出码和目前执行的检查', async () => {
    const { stdout } = await zs('--help');
    expect(stdout).toContain('退出码');
    expect(stdout).toContain('未执行');
    for (const flag of [
      '--files',
      '--ipc356',
      '--config',
      '--allow-short',
      '--project',
      '--board',
      '--out',
      '--json',
      '--eda-cli',
      '--position-tolerance-mm',
      '--angle-tolerance-deg',
      '--stencil-thickness-mm',
      '--min-area-ratio',
      '--min-width-ratio',
    ])
      expect(stdout).toContain(flag);
  });

  it('参数错误以退出码 4 结束，不启动客户端', async () => {
    await expect(zs('--allow-short', 'AGND')).rejects.toMatchObject({ code: 4 });
    await expect(zs('--no-such-option')).rejects.toMatchObject({ code: 4 });
  });

  it('输出的路径不含用户名', () => {
    expect(hideHome('C:\\Users\\me\\a\\r.html', 'C:\\Users\\me')).toBe('%USERPROFILE%/a/r.html');
    expect(hideHome('D:/work/r.html', 'C:/Users/me')).toBe('D:/work/r.html');
  });
});
