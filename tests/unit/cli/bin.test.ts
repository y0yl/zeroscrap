import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const bin = fileURLToPath(new URL('../../../packages/cli/bin/zs.js', import.meta.url));

describe('zs 命令入口', () => {
  it('--version 输出版本号并以 0 退出', async () => {
    const { stdout } = await run(process.execPath, [bin, '--version']);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('--help 输出中文帮助', async () => {
    const { stdout } = await run(process.execPath, [bin, '--help']);
    expect(stdout).toContain('零废板 ZeroScrap');
    expect(stdout).toContain('doctor');
    expect(stdout).toContain('mcp');
  });

  it('未知命令以退出码 4 结束', async () => {
    await expect(run(process.execPath, [bin, 'no-such-command'])).rejects.toMatchObject({
      code: 4,
    });
  });
});
