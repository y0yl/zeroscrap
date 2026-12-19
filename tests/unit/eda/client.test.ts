import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { EdaClient, templatePath } from '@zeroscrap/eda';

import { option, output, runSource } from './mock-invoke.ts';

describe('EdaClient.invokeTemplate（mock EDA）', () => {
  it('超过 64 KiB 的中文和 emoji 以纯 ASCII 往返，数据只走 --args，保留信封元数据', async () => {
    const key = '中文"); throw Error("参数不能执行"); // 🔧';
    const text = '中'.repeat(30_000) + '🔧\n"\\\uFFFD';
    const input = { lcscIds: [key], keys: [] };
    let file = '';
    const client = new EdaClient('mock', async (_, argv, timeout) => {
      expect(option(argv, '--session')).toBe('sample');
      expect(option(argv, '--timeout')).toBe('12345');
      expect(timeout).toBe(27345);
      file = option(argv, '--code-file');
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('参数不能执行');
      expect(source).toContain(readFileSync(templatePath('spike/lib-probe'), 'utf8'));
      const args: unknown = JSON.parse(option(argv, '--args'));
      expect(args).toEqual(input);
      const value = await runSource(source, {
        __CLI__: { args },
        eda: { lib_Device: { getByLcscIds: () => [{ text }] } },
      });
      expect(value).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      return output(value);
    });
    const env = await client.invokeTemplate('sample', 'spike/lib-probe', input, 12345);
    expect(env).toEqual({
      ok: true,
      value: { byLcsc: { [key]: [{ text }] }, byKey: {} },
      logs: ['ok'],
      durationMs: 12,
    });
    expect(existsSync(file)).toBe(false);
  });

  it.each([undefined, null, false, 0, ''])('保留返回值 %s', async (original) => {
    const wrapper = readFileSync('packages/eda/scripts/invoke-ascii.js', 'utf8');
    const wire = await runSource(wrapper, { zeroScrapTemplate: () => original });
    const client = new EdaClient('mock', () => Promise.resolve(output(wire)));
    const env = await client.invokeTemplate('sample', 'project-info');
    if (!env.ok) throw new Error(env.error.message);
    expect(env.value).toBe(original);
  });

  it.each([
    { value: null, stage: 'base64' },
    { value: 'W10=!', stage: 'base64' },
    { value: 'W11=', stage: 'base64' }, // 非规范尾位，Buffer.from 会把它解成 []
    { value: Buffer.from([91, 34, 0xff, 34, 93]).toString('base64'), stage: 'UTF-8' },
    { value: Buffer.from('[true').toString('base64'), stage: 'JSON' },
    { value: Buffer.from('[true,false]').toString('base64'), stage: 'JSON' },
    { value: Buffer.from('{}').toString('base64'), stage: 'JSON' },
  ])('拒绝错误的 $stage 包装，返回失败信封', async ({ value, stage }) => {
    const client = new EdaClient('mock', () => Promise.resolve(output(value)));
    const env = await client.invokeTemplate('sample', 'project-info');
    if (env.ok) throw new Error('不应返回部分数据');
    expect(env.error.code).toBe('INVALID_TEMPLATE_RESULT');
    expect(env.error.message).toContain(stage);
  });

  it('模板抛错时保留 EXECUTION_ERROR、原行号和 cause，清理临时文件', async () => {
    let file = '';
    const failure = {
      ok: false,
      error: { code: 'EXECUTION_ERROR', message: 'length 超出探针范围', cause: { line: 5 } },
    };
    const client = new EdaClient('mock', async (_, argv) => {
      file = option(argv, '--code-file');
      const source = readFileSync(file, 'utf8');
      const original = readFileSync(templatePath('spike/size-probe'), 'utf8');
      expect(source.split('\n')[4]).toBe(original.split('\n')[4]);
      await expect(runSource(source, { __CLI__: { args: { length: -1 } } })).rejects.toThrow(
        failure.error.message,
      );
      return { ...output(null), exitCode: 1, stdout: JSON.stringify(failure) };
    });
    expect(await client.invokeTemplate('sample', 'spike/size-probe')).toEqual(failure);
    expect(existsSync(file)).toBe(false);
  });

  it('只有原始探针直接使用 size-probe 文件，常规调用仍包装相同模板', async () => {
    const args = { length: 1_000_000, chinese: 1_000_000, quote: false };
    const original = templatePath('spike/size-probe');
    const files: string[] = [];
    const client = new EdaClient('mock', async (_, argv) => {
      const file = option(argv, '--code-file');
      files.push(file);
      const value = await runSource(readFileSync(file, 'utf8'), { __CLI__: { args } });
      if (file === original) expect(value).toBe('中'.repeat(args.length));
      else expect(value).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      return output(value);
    });
    const raw = await client.invokeRawSizeProbe('sample', args);
    const normal = await client.invokeTemplate('sample', 'spike/size-probe', args);
    expect(files[0]).toBe(original);
    expect(files[1]).not.toBe(original);
    expect(raw).toMatchObject({ ok: true, value: '中'.repeat(args.length) });
    expect(normal).toEqual(raw);
  });
});
