// 编码与分隔符嗅探的验收测试，补充用例见 table-sniff.extra.test.ts。
// 样本全部在测试里按字节构造，不依赖外部文件。
import { describe, expect, it } from 'vitest';

import {
  decodeText,
  ParseError,
  sniffDelimiter,
  sniffTable,
  splitDelimited,
} from '@zeroscrap/core';

const encoder = new TextEncoder();

function concat(...parts: ArrayLike<number>[]): Uint8Array {
  const out: number[] = [];
  for (const part of parts) out.push(...Array.from(part));
  return Uint8Array.from(out);
}

function utf8(text: string, bom = false): Uint8Array {
  return bom ? concat([0xef, 0xbb, 0xbf], encoder.encode(text)) : encoder.encode(text);
}

function utf16(text: string, littleEndian: boolean, bom: boolean): Uint8Array {
  const out: number[] = bom ? (littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]) : [];
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (littleEndian) out.push(unit & 0xff, unit >> 8);
    else out.push(unit >> 8, unit & 0xff);
  }
  return Uint8Array.from(out);
}

const GBK = {
  位号: [0xce, 0xbb, 0xba, 0xc5],
  封装: [0xb7, 0xe2, 0xd7, 0xb0],
};

function catchParseError(fn: () => unknown): ParseError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ParseError) return error;
    throw error;
  }
  throw new Error('期望抛出 ParseError，但没有抛出');
}

describe('decodeText', () => {
  it('嘉立创EDA 风格：带 BOM 的 UTF-16LE、CRLF', () => {
    const text = 'Designator\tFootprint\tMid X\r\nR1\tR0603\t10.16\r\n';
    expect(decodeText(utf16(text, true, true), 'pnp.csv')).toEqual({
      encoding: 'utf-16le',
      bom: true,
      text,
      lineEnding: 'crlf',
      warnings: [],
    });
  });

  it('带 BOM 的 UTF-8（Excel 另存为 UTF-8 CSV）', () => {
    const text = '位号,封装\r\nR1,0603\r\n';
    expect(decodeText(utf8(text, true), 'bom.csv')).toEqual({
      encoding: 'utf-8',
      bom: true,
      text,
      lineEnding: 'crlf',
      warnings: [],
    });
  });

  it('不带 BOM 的 UTF-8', () => {
    const text = '位号,坐标\nR1,1.0\n';
    expect(decodeText(utf8(text), 'a.csv')).toEqual({
      encoding: 'utf-8',
      bom: false,
      text,
      lineEnding: 'lf',
      warnings: [],
    });
  });

  it('纯 ASCII 按 UTF-8 处理', () => {
    const r = decodeText(utf8('a,b\nc,d'), 'ascii.csv');
    expect(r.encoding).toBe('utf-8');
    expect(r.bom).toBe(false);
    expect(r.text).toBe('a,b\nc,d');
  });

  it('带 BOM 的 UTF-16BE', () => {
    const text = 'Designator\tLayer\r\nR1\tT\r\n';
    const r = decodeText(utf16(text, false, true), 'be.csv');
    expect(r.encoding).toBe('utf-16be');
    expect(r.bom).toBe(true);
    expect(r.text).toBe(text);
  });

  it('不带 BOM 的 UTF-16LE：按零字节的分布识别，并给出提示', () => {
    const text = 'Designator\tMid X\r\nR1\t1.0\r\n';
    const r = decodeText(utf16(text, true, false), 'nobom.csv');
    expect(r.encoding).toBe('utf-16le');
    expect(r.bom).toBe(false);
    expect(r.text).toBe(text);
    expect(r.warnings.join('\n')).toMatch(/BOM/);
  });

  it('GBK / GB18030 编码（中文 Excel 的默认编码）', () => {
    const bytes = concat(GBK.位号, utf8(','), GBK.封装, utf8('\r\nR1,0603\r\n'));
    const r = decodeText(bytes, 'gbk.csv');
    expect(r.encoding).toBe('gb18030');
    expect(r.bom).toBe(false);
    expect(r.text).toBe('位号,封装\r\nR1,0603\r\n');
    expect(r.warnings.join('\n')).toMatch(/GB18030/);
  });

  it('空文件报 EMPTY_FILE', () => {
    const err = catchParseError(() => decodeText(new Uint8Array(0), 'empty.csv'));
    expect(err.code).toBe('EMPTY_FILE');
    expect(err.file).toBe('empty.csv');
    expect(err.line).toBeUndefined();
  });

  it('只有 BOM 也算空文件', () => {
    expect(catchParseError(() => decodeText(Uint8Array.from([0xff, 0xfe]), 'b.csv')).code).toBe(
      'EMPTY_FILE',
    );
  });

  it('xlsx（ZIP 容器）不是文本表格', () => {
    const bytes = concat([0x50, 0x4b, 0x03, 0x04], utf8('[Content_Types].xml'));
    expect(catchParseError(() => decodeText(bytes, 'bom.xlsx')).code).toBe('BINARY_CONTAINER');
  });

  it('xls（OLE2 复合文档）不是文本表格', () => {
    const bytes = concat([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], new Uint8Array(16));
    expect(catchParseError(() => decodeText(bytes, 'bom.xls')).code).toBe('BINARY_CONTAINER');
  });

  it('UTF-32LE 不支持', () => {
    const bytes = Uint8Array.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00]);
    expect(catchParseError(() => decodeText(bytes, 'u32.csv')).code).toBe('UNSUPPORTED_ENCODING');
  });

  it('UTF-16 字节数为奇数：文件被截断，报出所在的行', () => {
    const full = utf16('A\tB\r\nC\tD\r\nE', true, true);
    const err = catchParseError(() => decodeText(full.slice(0, full.length - 1), 'pnp.csv'));
    expect(err.code).toBe('TRUNCATED_UTF16');
    expect(err.file).toBe('pnp.csv');
    expect(err.line).toBe(3);
  });

  it('UTF-16 里有不成对的代理项：报出所在的行', () => {
    const bytes = concat(
      [0xff, 0xfe],
      utf16('a\r\n', true, false),
      [0x00, 0xd8],
      utf16('b', true, false),
    );
    const err = catchParseError(() => decodeText(bytes, 'bad16.csv'));
    expect(err.code).toBe('INVALID_UTF16');
    expect(err.line).toBe(2);
  });

  it('既不是 UTF-8 也不是 GB18030：报出第一个非法字节所在的行', () => {
    const bytes = concat(utf8('a,b\r\nc,'), [0xff], utf8('\r\n'));
    const err = catchParseError(() => decodeText(bytes, 'broken.csv'));
    expect(err.code).toBe('INVALID_ENCODING');
    expect(err.file).toBe('broken.csv');
    expect(err.line).toBe(2);
  });

  it('带 UTF-8 BOM 却含非法字节：报错，不改用 GB18030', () => {
    const bytes = concat([0xef, 0xbb, 0xbf], utf8('a,b\n'), GBK.封装);
    const err = catchParseError(() => decodeText(bytes, 'lying-bom.csv'));
    expect(err.code).toBe('INVALID_ENCODING');
    expect(err.line).toBe(2);
  });

  it('解码后含 NUL 字符：可能是二进制文件，报出所在的行', () => {
    const bytes = utf8('Designator,Footprint\nR1,R0603\nR2\u0000,R0603\n');
    const err = catchParseError(() => decodeText(bytes, 'nul.csv'));
    expect(err.code).toBe('BINARY_CONTENT');
    expect(err.line).toBe(3);
  });

  it('换行方式：LF / CR / 混合 / 没有换行', () => {
    expect(decodeText(utf8('a\nb\n'), 'x').lineEnding).toBe('lf');
    expect(decodeText(utf8('a\rb\r'), 'x').lineEnding).toBe('cr');
    expect(decodeText(utf8('a\r\nb\nc'), 'x').lineEnding).toBe('mixed');
    expect(decodeText(utf8('a,b'), 'x').lineEnding).toBe('none');
  });
});

describe('splitDelimited', () => {
  it('按制表符切分，跳过空行，行号是物理行号', () => {
    expect(splitDelimited('h1\th2\r\n\r\nR1\tx\r\nR2\ty', '\t', 't.tsv')).toEqual([
      { line: 1, cells: ['h1', 'h2'] },
      { line: 3, cells: ['R1', 'x'] },
      { line: 4, cells: ['R2', 'y'] },
    ]);
  });

  it('引号字段：内含分隔符和转义的双引号（RFC 4180 §2）', () => {
    const rows = splitDelimited('Designator,Comment\r\n"C1,C2,C3","say ""hi"""\r\n', ',', 'q.csv');
    expect(rows).toEqual([
      { line: 1, cells: ['Designator', 'Comment'] },
      { line: 2, cells: ['C1,C2,C3', 'say "hi"'] },
    ]);
  });

  it('引号字段可以跨行，后面记录的行号随之后移', () => {
    expect(splitDelimited('a,b\n"line1\nline2",x\nnext,y\n', ',', 'm.csv')).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['line1\nline2', 'x'] },
      { line: 4, cells: ['next', 'y'] },
    ]);
  });

  it('不在字段开头的双引号按普通字符处理', () => {
    expect(splitDelimited('12" ruler,x\n', ',', 'r.csv')).toEqual([
      { line: 1, cells: ['12" ruler', 'x'] },
    ]);
  });

  it('CR 换行', () => {
    expect(splitDelimited('a;b\rc;d\r', ';', 'cr.csv')).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['c', 'd'] },
    ]);
  });

  it('行尾多一个分隔符：最后一个字段为空字符串', () => {
    expect(splitDelimited('a\tb\t\nc\td\t\n', '\t', 'trail.tsv')).toEqual([
      { line: 1, cells: ['a', 'b', ''] },
      { line: 2, cells: ['c', 'd', ''] },
    ]);
  });

  it('只有分隔符的行不算空行', () => {
    expect(splitDelimited('a,b\n,\n', ',', 'e.csv')).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['', ''] },
    ]);
  });

  it('字段内容原样保留，不去掉首尾空格', () => {
    expect(splitDelimited(' a , b \n', ',', 's.csv')).toEqual([{ line: 1, cells: [' a ', ' b '] }]);
  });

  it('引号没有闭合：报出引号开始的行', () => {
    const err = catchParseError(() => splitDelimited('a,b\nc,"unterminated\nmore\n', ',', 'u.csv'));
    expect(err.code).toBe('UNTERMINATED_QUOTE');
    expect(err.file).toBe('u.csv');
    expect(err.line).toBe(2);
  });

  it('闭合引号后面跟着多余字符：报错', () => {
    const err = catchParseError(() => splitDelimited('a,b\n"x"y,z\n', ',', 'bq.csv'));
    expect(err.code).toBe('BAD_QUOTE');
    expect(err.line).toBe(2);
  });
});

describe('sniffDelimiter', () => {
  it('嘉立创EDA 风格的制表符 BOM：位号列里的逗号不干扰', () => {
    const text =
      'Comment\tDesignator\tFootprint\tQuantity\r\n' +
      '100nF\tC1,C2,C3\tC0402\t3\r\n' +
      '10k\tR1,R2\tR0603\t2\r\n' +
      '1uF\tC4\tC0603\t1\r\n';
    expect(sniffDelimiter(text, 'bom.csv')).toBe('\t');
  });

  it('逗号 CSV：引号里的逗号不算分隔符', () => {
    const text =
      'Comment,Designator,Footprint,Quantity\r\n' +
      '100nF,"C1,C2,C3",C0402,3\r\n' +
      '10k,"R1,R2",R0603,2\r\n';
    expect(sniffDelimiter(text, 'bom.csv')).toBe(',');
  });

  it('分号 CSV：小数逗号不干扰（欧洲区域设置的 Excel）', () => {
    const text =
      'Designator;Mid X;Mid Y;Rotation\r\n' + 'R1;10,5;20,25;90\r\n' + 'R2;11,5;21,25;180\r\n';
    expect(sniffDelimiter(text, 'pnp.csv')).toBe(';');
  });

  it('竖线分隔', () => {
    expect(sniffDelimiter('a|b|c\n1|2|3\n', 'p.txt')).toBe('|');
  });

  it('只有一列：找不到分隔符，报错', () => {
    expect(catchParseError(() => sniffDelimiter('Designator\nR1\nR2\n', 'one.csv')).code).toBe(
      'NO_DELIMITER',
    );
  });
});

describe('sniffTable', () => {
  it('嘉立创EDA 风格坐标文件：一步得到编码、分隔符和各行', () => {
    const text =
      'Designator\tFootprint\tMid X\tMid Y\tLayer\tRotation\r\n' +
      'R1\tR0603\t10.16mm\t20.32mm\tT\t90\r\n' +
      'U1\tSOIC-8\t30.48mm\t15.24mm\tB\t180\r\n' +
      '\r\n';
    expect(sniffTable(utf16(text, true, true), 'PickAndPlace.csv')).toEqual({
      encoding: 'utf-16le',
      bom: true,
      text,
      lineEnding: 'crlf',
      warnings: [],
      delimiter: '\t',
      rows: [
        { line: 1, cells: ['Designator', 'Footprint', 'Mid X', 'Mid Y', 'Layer', 'Rotation'] },
        { line: 2, cells: ['R1', 'R0603', '10.16mm', '20.32mm', 'T', '90'] },
        { line: 3, cells: ['U1', 'SOIC-8', '30.48mm', '15.24mm', 'B', '180'] },
      ],
    });
  });

  it('第一行是 sep=; 时按它指定的分隔符，表头在第 2 行', () => {
    const r = sniffTable(utf8('sep=;\r\nDesignator;Mid X\r\nR1;10,5\r\n'), 'excel.csv');
    expect(r.delimiter).toBe(';');
    expect(r.rows).toEqual([
      { line: 2, cells: ['Designator', 'Mid X'] },
      { line: 3, cells: ['R1', '10,5'] },
    ]);
  });

  it('列数和表头不一致的行给出带行号的提示', () => {
    const r = sniffTable(utf8('a,b,c\n1,2,3\n4,5\n6,7,8\n'), 'ragged.csv');
    expect(r.rows).toHaveLength(4);
    expect(r.warnings.some((w) => w.includes('第 3 行'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('第 2 行') || w.includes('第 4 行'))).toBe(false);
  });

  it('GBK 编码的逗号 CSV', () => {
    const bytes = concat(GBK.位号, utf8(','), GBK.封装, utf8('\r\nR1,0603\r\n'));
    const r = sniffTable(bytes, 'gbk.csv');
    expect(r.encoding).toBe('gb18030');
    expect(r.delimiter).toBe(',');
    expect(r.rows[0]?.cells).toEqual(['位号', '封装']);
  });

  it('xlsx 文件报 BINARY_CONTAINER', () => {
    const bytes = concat([0x50, 0x4b, 0x03, 0x04], new Uint8Array(30));
    expect(catchParseError(() => sniffTable(bytes, 'bom.xlsx')).code).toBe('BINARY_CONTAINER');
  });

  it('只有空行：报 EMPTY_TABLE', () => {
    expect(catchParseError(() => sniffTable(utf8('\r\n\r\n'), 'blank.csv')).code).toBe(
      'EMPTY_TABLE',
    );
  });
});
