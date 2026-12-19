import { compileFunction } from 'node:vm';

import type { ExecResult } from '@zeroscrap/eda';

class MockReader {
  result = '';
  onload?: () => void;
  async readAsDataURL(blob: Blob) {
    this.result = `data:;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
    this.onload?.();
  }
}

export function output(value: unknown): ExecResult {
  return {
    stdout: JSON.stringify({ ok: true, value, logs: ['ok'], durationMs: 12 }),
    stderr: '',
    exitCode: 0,
    timedOut: false,
  };
}

export function option(argv: readonly string[], flag: string): string {
  const index = argv.indexOf(flag);
  const value = argv[index + 1];
  if (index < 0 || !value) throw new Error(`未传入 ${flag}`);
  return value;
}

/** 只编译仓库固定模板或客户端按固定模板生成的临时文件，模拟 CLI 的异步函数体。 */
export function runSource(source: string, bindings: Record<string, unknown>): Promise<unknown> {
  const globals = { ...bindings, FileReader: MockReader };
  const run = compileFunction(`return (async () => {${source}\n})();`, Object.keys(globals)) as (
    ...args: unknown[]
  ) => Promise<unknown>;
  return run(...Object.values(globals));
}
