import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { EdaClient, readBlobChunks, templatePath } from '@zeroscrap/eda';
import { probeChunks, probeSize, probeWrappedChinese } from '../../../scripts/spike-eda.ts';
import { option, output, runSource } from './mock-invoke.ts';

describe('返回值边界（mock EDA）', () => {
  const generate = compileFunction(readFileSync(templatePath('spike/size-probe'), 'utf8'), [
    '__CLI__',
  ]) as (cli: object) => string;

  it.each([
    { json: true, unit: 'utf8-bytes', limit: 128 },
    { json: false, unit: 'utf8-bytes', limit: 128 },
    { json: true, unit: 'characters', limit: 128 },
    { json: false, unit: 'characters', limit: 141 },
    { json: true, unit: 'utf8-bytes', limit: 90 },
  ])('以 $unit 计，JSON=$json，上限 $limit', async ({ json, unit, limit }) => {
    const result = await probeSize((args) => {
      const value = generate({ args });
      const wire = json ? JSON.stringify(value) : value;
      const count = unit === 'characters' ? wire.length : Buffer.byteLength(wire);
      return Promise.resolve(
        count <= limit
          ? { ok: true, value }
          : { ok: false, error: { code: 'RESULT_TOO_LARGE', message: '超限' } },
      );
    }, 128);
    if (!result.ok) throw new Error(result.error);
    expect(result.unit).toBe(unit);
    expect(result.countsJsonEscapes).toBe(json);
    const max = limit - (json ? 2 : 0);
    expect(result.ascii).toEqual({ maxSuccessLength: max, minFailureLength: max + 1 });
    const mixed = result.nonAscii;
    expect(mixed.chinese).toBeGreaterThan(0);
    expect(mixed.minFailureUtf8Bytes - mixed.maxSuccessUtf8Bytes).toBe(1);
    expect(unit === 'characters' ? mixed.maxSuccessLength : mixed.maxSuccessUtf8Bytes).toBe(max);
  });

  it('超时或截断不会被误报为边界', async () => {
    const timeout = await probeSize(() =>
      Promise.resolve({ ok: false, error: { code: 'CLI_TIMEOUT', message: '超时' } }),
    );
    expect(timeout.ok).toBe(false);
    expect(timeout.error).toContain('CLI_TIMEOUT');
    const truncated = await probeSize(() => Promise.resolve({ ok: true, value: 'a' }), 128);
    expect(truncated.ok).toBe(false);
    expect(truncated.error).toContain('内容不符');
  });

  it.each(['utf8-bytes', 'characters'])('原始通道损坏汉字仍可测出 %s 边界', async (unit) => {
    const result = await probeSize((args) => {
      const value = generate({ args });
      const count = unit === 'characters' ? value.length : Buffer.byteLength(value);
      if (count > 127) {
        return Promise.resolve({ ok: false, error: { code: 'RESULT_TOO_LARGE', message: '超限' } });
      }
      // 两个汉字各分裂为 2、3 个替换字符，后面的 ASCII 位置发生偏移。
      const output = args.chinese
        ? value.slice(0, 5) +
          '\uFFFD\uFFFD' +
          value.slice(6, 10) +
          '\uFFFD\uFFFD\uFFFD' +
          value.slice(11)
        : value;
      return Promise.resolve({ ok: true, value: output });
    }, 128);
    if (!result.ok) throw new Error(result.error);
    expect(result.unit).toBe(unit);
    const max = unit === 'characters' ? 127 : 43;
    const corruption = {
      corrupted: true,
      damagedChinese: 2,
      replacementCharacters: 5,
      firstMismatchIndex0: 5,
    };
    expect(result.nonAscii).toMatchObject({
      maxSuccessLength: max,
      minFailureLength: max + 1,
      corruption,
    });
    expect(result.attempts).toContainEqual(
      expect.objectContaining({ ok: true, length: max, returnedLength: max + 3, corruption }),
    );
  });

  it('原始通道的非 ASCII 样本超时仍失败', async () => {
    const result = await probeSize((args) => {
      if (args.chinese)
        return Promise.resolve({ ok: false, error: { code: 'CLI_TIMEOUT', message: '超时' } });
      return Promise.resolve(
        args.length <= 127
          ? { ok: true, value: generate({ args }) }
          : { ok: false, error: { code: 'RESULT_TOO_LARGE', message: '超限' } },
      );
    }, 128);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('CLI_TIMEOUT');
  });

  it('正常模板通道逐字还原百万个汉字，只记录统计', async () => {
    const result = await probeWrappedChinese((args) =>
      Promise.resolve({ ok: true, value: generate({ args }) }),
    );
    expect(result).toMatchObject({
      ok: true,
      chinese: 1_000_000,
      returnedLength: 1_000_000,
      corruption: {
        corrupted: false,
        damagedChinese: 0,
        replacementCharacters: 0,
        firstMismatchIndex0: null,
      },
    });
    expect(JSON.stringify(result)).not.toContain('中中');
  });

  it('正常模板通道等长内容损坏、截断和调用异常均失败', async () => {
    const prefix = '中'.repeat(999_999);
    for (const tail of ['文', '', '中中']) {
      const probe = await probeWrappedChinese(() =>
        Promise.resolve({ ok: true, value: prefix + tail }),
      );
      expect(probe).toMatchObject({
        ok: false,
        corruption: { corrupted: true, firstMismatchIndex0: tail === '中中' ? 1_000_000 : 999_999 },
      });
      expect(probe.error).toContain('内容不符');
    }
    const failure = await probeWrappedChinese(() => Promise.reject(new Error('还原失败')));
    expect(failure).toMatchObject({ ok: false, error: '还原失败', chinese: 1_000_000 });
  });
});

describe('20 MiB 分块校验（mock EDA）', () => {
  function simulatePage(retain: boolean) {
    const page = {};
    const sizes: number[] = [];
    const client = new EdaClient('mock', async (_, argv) => {
      const args: unknown = JSON.parse(option(argv, '--args'));
      const value = await runSource(readFileSync(option(argv, '--code-file'), 'utf8'), {
        __CLI__: { args },
        globalThis: retain ? page : {},
      });
      sizes.push(Buffer.byteLength(JSON.stringify(value)));
      return output(value);
    });
    const read = () =>
      readBlobChunks(client, 'mock', async (key) => {
        const env = await client.invokeTemplate<number>('mock', 'spike/blob-probe', { key });
        if (!env.ok) throw new Error(env.error.message);
        return env.value;
      });
    return { page, read, sizes };
  }

  it('五个 4 MiB 分块包装后均未超限，释放后长度和摘要与 Node 独立计算一致', async () => {
    const { page, read, sizes } = simulatePage(true);
    const probe = await probeChunks(read);
    expect(probe).toMatchObject({ ok: true, retained: true, expectedBytes: 20 * 1024 * 1024 });
    // 首尾分别为暂存和释放。CLI 计量 JSON 序列化后的 value。
    expect(sizes.slice(1, -1)).toEqual(Array<number>(5).fill(7_456_554));
    expect(Math.max(...sizes)).toBeLessThan(8_388_608);
    expect(Object.keys(page)).toEqual([]);
  });

  it('等长但摘要不符会失败', async () => {
    const probe = await probeChunks(() => Promise.resolve(Buffer.alloc(20 * 1024 * 1024)));
    expect(probe).toMatchObject({ ok: false, retained: true });
    expect(probe.error).toContain('sha256');
  });

  it('全局变量不保留有独立标记', async () => {
    const probe = await probeChunks(simulatePage(false).read);
    expect(probe).toMatchObject({ ok: false, retained: false });
  });
});
