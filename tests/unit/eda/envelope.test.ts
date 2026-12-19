import { describe, expect, it } from 'vitest';

import { compareVersions, parseEnvelope, parseHelpHeader } from '@zeroscrap/eda';

// 样本取自 lceda-pro 4.1.128 的真实输出（2026-12-18 本机实测，见 docs/eda-api-notes.md）
describe('parseEnvelope', () => {
  it('解析带前导空行的成功信封', () => {
    const env = parseEnvelope(
      '\r\n{"ok":true,"value":{"mode":"HALF_OFFLINE"},"logs":[],"durationMs":1}\n',
    );
    expect(env).toEqual({ ok: true, value: { mode: 'HALF_OFFLINE' }, logs: [], durationMs: 1 });
  });

  it('解析失败信封并保留 cause', () => {
    const env = parseEnvelope(
      '\r\n{"ok":false,"error":{"code":"EXECUTION_ERROR","message":"boom","cause":{"name":"Error"}}}\n',
    );
    expect(env).toEqual({
      ok: false,
      error: { code: 'EXECUTION_ERROR', message: 'boom', cause: { name: 'Error' } },
    });
  });

  it('输出不是 JSON 时返回 OUTPUT_NOT_JSON，不抛异常', () => {
    const env = parseEnvelope('EXECUTION_ERROR: boom\n');
    expect(env.ok).toBe(false);
    if (!env.ok) expect(env.error.code).toBe('OUTPUT_NOT_JSON');
  });

  it('空输出返回 OUTPUT_NOT_JSON', () => {
    const env = parseEnvelope('');
    expect(env.ok).toBe(false);
  });

  it('缺少 ok 字段的 JSON 不算信封', () => {
    const env = parseEnvelope('{"value":1}');
    expect(env.ok).toBe(false);
    if (!env.ok) expect(env.error.code).toBe('OUTPUT_NOT_JSON');
  });
});

describe('parseHelpHeader', () => {
  it('国内版帮助头', () => {
    expect(parseHelpHeader('JLCEDA Pro 4.1.128.eafc08c8\n\nUsage:\n')).toEqual({
      product: 'JLCEDA Pro',
      edition: 'mainland',
      version: '4.1.128',
      build: 'eafc08c8',
    });
  });

  it('国际版帮助头，没有构建号', () => {
    expect(parseHelpHeader('EasyEDA Pro 4.1.124\n')).toEqual({
      product: 'EasyEDA Pro',
      edition: 'international',
      version: '4.1.124',
    });
  });

  it('不认识的输出返回 null', () => {
    expect(parseHelpHeader('something else')).toBeNull();
  });
});

describe('compareVersions', () => {
  it('按数字逐段比较', () => {
    expect(compareVersions('4.1.128', '4.1.70')).toBeGreaterThan(0);
    expect(compareVersions('4.1.70', '4.1.128')).toBeLessThan(0);
    expect(compareVersions('22.18.0', '22.18')).toBe(0);
    expect(compareVersions('26.13.0', '22.18.0')).toBeGreaterThan(0);
  });
});
