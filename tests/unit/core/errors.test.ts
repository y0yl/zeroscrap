import { describe, expect, it } from 'vitest';

import { ParseError } from '@zeroscrap/core';

describe('ParseError', () => {
  it('消息里带文件名、行号和原因', () => {
    const err = new ParseError({
      code: 'TRUNCATED',
      file: 'top.gbr',
      line: 12,
      reason: '文件在 G36 区域内结束',
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ParseError');
    expect(err.message).toBe('top.gbr:12: 文件在 G36 区域内结束');
    expect(err.code).toBe('TRUNCATED');
    expect(err.file).toBe('top.gbr');
    expect(err.line).toBe(12);
    expect(err.reason).toBe('文件在 G36 区域内结束');
  });

  it('没有行号时只带文件名', () => {
    const err = new ParseError({ code: 'EMPTY', file: 'pnp.csv', reason: '文件为空' });
    expect(err.line).toBeUndefined();
    expect(err.message).toBe('pnp.csv: 文件为空');
  });
});
