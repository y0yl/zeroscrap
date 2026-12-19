import { ParseError } from '../errors.ts';
import { sniffTable, type SniffedTable } from './table-sniff.ts';
import { readXlsx, type XlsxOptions, type XlsxTable } from './xlsx.ts';

export type InputTable = (SniffedTable & { format: 'text' }) | XlsxTable;

/** docs/PLAN.md §7：只看内容。容器或编码层错误尚无行号时，定位到文件开头。 */
export function readTable(
  bytes: Uint8Array,
  fileName: string,
  options: XlsxOptions = {},
): InputTable {
  // MS-CFB「Compound File Header」：旧版 Excel 和加密的 OOXML 都可能包装成 OLE。
  if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => bytes[i] === v)) {
    throw new ParseError({
      file: fileName,
      line: 1,
      code: 'UNSUPPORTED_WORKBOOK',
      reason: '不支持旧版 xls 或加密工作簿，请先另存为未加密的 xlsx',
    });
  }
  // PKWARE APPNOTE「Local file header」「End of central directory record」。
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))
  ) {
    return readXlsx(bytes, fileName, options);
  }
  try {
    return { format: 'text', ...sniffTable(bytes, fileName) };
  } catch (error) {
    if (error instanceof ParseError && error.line === undefined) {
      throw new ParseError({ code: error.code, file: fileName, line: 1, reason: error.reason });
    }
    throw error;
  }
}
