import { describe, expect, it } from 'vitest';

import {
  decodeText,
  ParseError,
  sniffDelimiter,
  sniffTable,
  splitDelimited,
} from '@zeroscrap/core';

const file = 'table.txt';
const encoder = new TextEncoder();

function utf16be(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(2 * i, text.charCodeAt(i), false);
  return bytes;
}

function expectError(run: () => unknown, code: string, line?: number): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
    expect(error).toMatchObject({ file, code });
    if (line !== undefined) expect(error).toMatchObject({ line });
    return;
  }
  expect.fail('期望抛出 ' + code);
}

describe('编码边界与错误行号', () => {
  it('无 BOM 的 UTF-16BE 识别包含零字节比例恰为 30% 和 5% 的边界', () => {
    // 20 个码元中有 6 个高字节为零，只有“一”的低字节为零。
    const text = 'abc123一' + '位'.repeat(13);
    expect(decodeText(utf16be(text), file)).toMatchObject({ encoding: 'utf-16be', text });
  });

  it('零字节统计只取前 4096 字节，解码仍覆盖全文', () => {
    const text = 'A'.repeat(2048) + '一'.repeat(2048);
    expect(decodeText(utf16be(text), file).text).toBe(text);
  });

  it('GB18030 回退支持四字节字符', () => {
    const bytes = Uint8Array.of(0x90, 0x30, 0x81, 0x30);
    expect(decodeText(bytes, file)).toMatchObject({ encoding: 'gb18030', text: '\u{10000}' });
  });

  it('合法 U+FFFD 不影响首个非法 UTF-8 字节的定位', () => {
    const bytes = Uint8Array.of(...encoder.encode('\uFFFD中\r\nA\rB\n'), 0xb7, 0xe2, 10, 0xff);
    expectError(() => decodeText(bytes, file), 'INVALID_ENCODING', 4);
  });

  it('按 UTF-16BE 码元计数换行，区分孤立低代理项和末尾半个码元', () => {
    const prefix = utf16be('\uFFFD\r\n😀\n\u010d\u010a\r');
    const invalid = Uint8Array.of(0xfe, 0xff, ...prefix, 0xdc, 0);
    expectError(() => decodeText(invalid, file), 'INVALID_UTF16', 4);
    expectError(() => decodeText(invalid.slice(0, -1), file), 'TRUNCATED_UTF16', 4);
  });

  it('拒绝 UTF-32BE 文件头', () => {
    const bytes = Uint8Array.of(0, 0, 0xfe, 0xff);
    expectError(() => decodeText(bytes, file), 'UNSUPPORTED_ENCODING');
  });
});

describe('记录切分与分隔符评分', () => {
  it('保留空格、引号空字段和跨行字段中的原始换行，仅跳过空行', () => {
    expect(splitDelimited(' \r\n\r""\n"x\r\ny\rz\nw"|\r\n|', '|', file)).toEqual([
      { line: 1, cells: [' '] },
      { line: 3, cells: [''] },
      { line: 4, cells: ['x\r\ny\rz\nw', ''] },
      { line: 8, cells: ['', ''] },
    ]);
  });

  it('依次比较一致率、列数众数和候选优先级', () => {
    expect(sniffDelimiter('a\tb\tc;d\n1\t2\t3;4\nx;y', file)).toBe(';');
    expect(sniffDelimiter('a\tb,c,d\n1\t2,3,4', file)).toBe(',');
    expect(sniffDelimiter('a\tb,c;d|e\n1\t2,3;4|5', file)).toBe('\t');
  });

  it('同一候选有多个并列众数时取更大的列数', () => {
    expect(sniffDelimiter('a\tb,c\nx,y,z', file)).toBe(',');
  });

  it('排除引号不合法或列数众数为 1 的候选', () => {
    expect(sniffDelimiter('a,b;c\nx,"y"z;d', file)).toBe(';');
    expectError(() => sniffDelimiter('a,b\nx\ny', file), 'NO_DELIMITER', 1);
  });

  it('只用前 50 条非空记录评分，仍切分第 51 条', () => {
    // 前 49 条和全文都是逗号、分号平分，只有取满 50 条时分号胜出。
    const text = '\n' + 'a,b;c\n'.repeat(49) + 'x;y\n1,2';
    const table = sniffTable(encoder.encode(text), file);
    expect(table.delimiter).toBe(';');
    expect(table.rows).toHaveLength(51);
    expect(table.rows.at(-1)).toEqual({ line: 52, cells: ['1,2'] });
  });

  it('采样后出现的引号错误由全文切分报告，行号包含跨行字段', () => {
    const text = 'a,b\n' + '"x\r\ny",z\n'.repeat(49) + '1,"open';
    expectError(() => sniffTable(encoder.encode(text), file), 'UNTERMINATED_QUOTE', 100);
  });
});

describe('Excel 分隔符声明', () => {
  it('跨行后分别定位到未闭合字段起始行和记录起始行', () => {
    const text = 'SeP=|\ra|b\r\n"p\r\nq"|"open';
    expectError(() => sniffTable(encoder.encode(text), file), 'UNTERMINATED_QUOTE', 4);
    expectError(() => sniffTable(encoder.encode(text + '"x'), file), 'BAD_QUOTE', 3);
  });

  it('只有声明和空行时为空表', () => {
    expectError(() => sniffTable(encoder.encode('sep=;\r\n\r'), file), 'EMPTY_TABLE');
  });

  it('保留编码提示，列数不一致只列前 10 条并汇总余数', () => {
    const text = 'sep=,\rA,B,C\r\n"x\r\ny",z,w\n' + '1,2\n'.repeat(12);
    const table = sniffTable(utf16be(text), file);
    expect(table.text).toBe(text);
    expect(table.lineEnding).toBe('mixed');
    expect(table.warnings).toHaveLength(12);
    expect(table.warnings[0]).toContain('BOM');
    expect(table.warnings[1]).toContain('第 5 行');
    expect(table.warnings[1]).toContain('2');
    expect(table.warnings[1]).toContain('3');
    expect(table.warnings[10]).toContain('第 14 行');
    expect(table.warnings[11]).toContain('另有 2 行列数不一致');
  });
});
