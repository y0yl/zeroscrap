import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { gitState } from '../../../scripts/lib.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

it('无提交或无仓库时记录稳定的源码摘要，忽略运行产物', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zs-source-'));
  try {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error('没有 HEAD');
    });
    mkdirSync(join(dir, 'packages'));
    const file = join(dir, 'packages', 'source.ts');
    writeFileSync(file, 'export const x=1;');
    const original = gitState(dir);
    expect(original.commit).toBeNull();
    expect(original.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    mkdirSync(join(dir, 'runs'));
    writeFileSync(join(dir, 'runs', 'temp.js'), 'data');
    expect(gitState(dir)).toEqual(original);
    writeFileSync(file, 'export const x=2;');
    expect(gitState(dir).sourceSha256).not.toBe(original.sourceSha256);
    vi.mocked(execFileSync).mockReturnValueOnce('abc123\n').mockReturnValueOnce('');
    expect(gitState(dir)).toEqual({ commit: 'abc123', dirty: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
