/**
 * 坐标文件 / BOM 等文本表格的编码与分隔符嗅探。
 *
 * 按内容判断，不按文件后缀判断（docs/PLAN.md §7）。嘉立创EDA 导出的 csv 实际是
 * 带 BOM（FF FE）的 UTF-16LE、制表符分隔的文本。
 */
import { ParseError } from '../errors.ts';

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';

export type Delimiter = '\t' | ',' | ';' | '|';

/** 文本里实际出现的换行方式；`none` 表示没有换行。 */
export type LineEnding = 'crlf' | 'lf' | 'cr' | 'mixed' | 'none';

export interface DecodedText {
  encoding: TextEncoding;
  /** 文件以 BOM 开头。BOM 不会出现在 `text` 里。 */
  bom: boolean;
  text: string;
  lineEnding: LineEnding;
  /** 非致命的提示（中文），例如"没有 BOM，按 GB18030 解码"。 */
  warnings: string[];
}

export interface TableRow {
  /** 这一行（记录）开始处的物理行号，从 1 开始。 */
  line: number;
  cells: string[];
}

export interface SniffedTable extends DecodedText {
  delimiter: Delimiter;
  /** 全部非空记录，第一项是表头。 */
  rows: TableRow[];
}

const DELIMITERS: readonly Delimiter[] = ['\t', ',', ';', '|'];
const MAX_COLUMN_WARNINGS = 10;

// WHATWG Encoding §6 BOM sniff 的补充策略：无 BOM 时仅检查完整字节对。
function guessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | undefined {
  const pairs = Math.floor(Math.min(bytes.length, 4096) / 2);
  if (pairs < 2) return undefined;

  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < pairs * 2; i += 2) {
    if (bytes[i] === 0) evenZeros++;
    if (bytes[i + 1] === 0) oddZeros++;
  }
  if (oddZeros / pairs >= 0.3 && evenZeros / pairs <= 0.05) return 'utf-16le';
  if (evenZeros / pairs >= 0.3 && oddZeros / pairs <= 0.05) return 'utf-16be';
  return undefined;
}

// WHATWG Encoding §7 TextDecoder：BOM 已由调用方去掉，严格解码不以 U+FFFD 替代错误。
function tryDecode(bytes: Uint8Array, encoding: TextEncoding): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

// WHATWG Encoding「UTF-8 decoder」「shared UTF-16 decoder」：CR/LF 都是独立的码元。
// TextDecoder 不报告出错位置。仅在失败时按码元找行界，逐行严格复查，避免误判合法的 U+FFFD。
function encodingErrorLine(bytes: Uint8Array, encoding: Exclude<TextEncoding, 'gb18030'>): number {
  const width = encoding === 'utf-8' ? 1 : 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unitAt = (i: number) =>
    width === 1 ? view.getUint8(i) : view.getUint16(i, encoding === 'utf-16le');
  const truncated = bytes.length % width !== 0;
  const decoder = new TextDecoder(encoding, { fatal: true });
  let line = 1;
  let start = 0;
  for (let i = 0; i + width <= bytes.length; i += width) {
    const unit = unitAt(i);
    if (unit !== 13 && unit !== 10) continue;
    // 奇数字节的 UTF-16 优先定位末尾残缺的码元，只需统计完整部分的换行。
    if (!truncated) {
      try {
        decoder.decode(bytes.subarray(start, i));
      } catch {
        return line;
      }
    }
    if (unit === 13 && i + 2 * width <= bytes.length && unitAt(i + width) === 10) i += width;
    line++;
    start = i + width;
  }
  return line;
}

// RFC 4180 §2 规则 1、6：CRLF 算一次换行，另兼容单独的 CR 和 LF。
function newlineWidth(text: string, i: number): number {
  if (text[i] === '\r') return text[i + 1] === '\n' ? 2 : 1;
  return text[i] === '\n' ? 1 : 0;
}

function inspectText(text: string, file: string): LineEnding {
  let line = 1;
  let ending: LineEnding = 'none';
  for (let i = 0; i < text.length; i++) {
    // RFC 4180 §2 的 TEXTDATA 不含 NUL。须在解码后检查，以免误拒 UTF-16。
    if (text[i] === '\0') {
      throw new ParseError({
        code: 'BINARY_CONTENT',
        file,
        line,
        reason: '文本含 NUL 字符，可能是二进制文件',
      });
    }
    const width = newlineWidth(text, i);
    if (!width) continue;
    const kind = width === 2 ? 'crlf' : text[i] === '\r' ? 'cr' : 'lf';
    if (ending === 'none') ending = kind;
    else if (ending !== kind) ending = 'mixed';
    line++;
    i += width - 1;
  }
  return ending;
}

/** 把字节解码成文本，并判断编码、BOM 和换行方式。 */
export function decodeText(bytes: Uint8Array, fileName: string): DecodedText {
  const file = fileName;
  const warnings: string[] = [];
  const startsWith = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);

  // 先排除非文本容器，再执行 WHATWG Encoding §6 BOM sniff。
  if (!bytes.length) {
    throw new ParseError({ code: 'EMPTY_FILE', file, reason: '文件为空' });
  }
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) {
    throw new ParseError({
      code: 'BINARY_CONTAINER',
      file,
      reason: '文件是 ZIP 容器（如 xlsx），不是文本表格',
    });
  }
  if (startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) {
    throw new ParseError({
      code: 'BINARY_CONTAINER',
      file,
      reason: '文件是 OLE2 容器（如 xls），不是文本表格',
    });
  }
  // WHATWG Encoding §6 BOM sniff 不包含 UTF-32，先排除与 UTF-16LE 重叠的前缀。
  if (startsWith(0xff, 0xfe, 0, 0) || startsWith(0, 0, 0xfe, 0xff)) {
    throw new ParseError({ code: 'UNSUPPORTED_ENCODING', file, reason: '不支持 UTF-32 编码' });
  }

  let encoding: TextEncoding;
  let bomLength = 0;
  if (startsWith(0xef, 0xbb, 0xbf)) {
    encoding = 'utf-8';
    bomLength = 3;
  } else if (startsWith(0xff, 0xfe) || startsWith(0xfe, 0xff)) {
    encoding = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be';
    bomLength = 2;
  } else {
    encoding = guessUtf16(bytes) ?? 'utf-8';
    if (encoding !== 'utf-8') warnings.push(`没有 BOM，按 ${encoding.toUpperCase()} 解码`);
  }
  const bom = bomLength > 0;
  const body = bytes.subarray(bomLength);
  if (!body.length) {
    throw new ParseError({ code: 'EMPTY_FILE', file, reason: '文件只有 BOM，没有正文' });
  }

  // WHATWG Encoding「shared UTF-16 decoder」：区分不完整码元与不成对的代理项。
  if (encoding !== 'utf-8' && body.length % 2 !== 0) {
    throw new ParseError({
      code: 'TRUNCATED_UTF16',
      file,
      line: encodingErrorLine(body, encoding),
      reason: 'UTF-16 字节数为奇数，文件末尾的码元不完整',
    });
  }
  let text = tryDecode(body, encoding);
  if (text === undefined) {
    if (encoding !== 'utf-8') {
      throw new ParseError({
        code: 'INVALID_UTF16',
        file,
        line: encodingErrorLine(body, encoding),
        reason: 'UTF-16 含不成对的代理项',
      });
    }
    // WHATWG Encoding「UTF-8 decoder」「gb18030 decoder」：只有无 BOM 的 UTF-8 失败才回退。
    if (!bom) text = tryDecode(body, 'gb18030');
    if (text === undefined) {
      throw new ParseError({
        code: 'INVALID_ENCODING',
        file,
        line: encodingErrorLine(body, 'utf-8'),
        reason: bom ? '带 UTF-8 BOM 的文件含非法 UTF-8 字节' : '文件无法按 UTF-8 或 GB18030 解码',
      });
    }
    encoding = 'gb18030';
    warnings.push('没有 BOM 且 UTF-8 解码失败，按 GB18030 解码');
  }
  return { encoding, bom, text, lineEnding: inspectText(text, file), warnings };
}

function readQuoted(text: string, start: number, startLine: number, file: string) {
  let line = startLine;
  for (let i = start + 1; i < text.length; i++) {
    // RFC 4180 §2 规则 7：连续两个引号表示字段内的一个引号。
    if (text[i] === '"') {
      if (text[i + 1] === '"') {
        i++;
        continue;
      }
      return { value: text.slice(start + 1, i).replaceAll('""', '"'), end: i + 1, line };
    }
    // RFC 4180 §2 规则 6：跨行只更新物理行号，切片保留原始换行和分隔符。
    const width = newlineWidth(text, i);
    if (width) {
      line++;
      i += width - 1;
    }
  }
  throw new ParseError({
    code: 'UNTERMINATED_QUOTE',
    file,
    line: startLine,
    reason: '引号字段直到文件末尾仍未闭合',
  });
}

function readRows(text: string, delimiter: Delimiter, file: string, limit: number): TableRow[] {
  const rows: TableRow[] = [];
  let line = 1;
  let i = 0;
  while (i < text.length && rows.length < limit) {
    // RFC 4180 §2 规则 1、2：跳过记录间的换行和空行，末条记录无需换行。
    const width = newlineWidth(text, i);
    if (width) {
      line++;
      i += width;
      continue;
    }

    const row: TableRow = { line, cells: [] };
    for (;;) {
      // RFC 4180 §2 规则 5、6：只在字段开头识别引号，闭合后必须是字段或记录边界。
      if (text[i] === '"') {
        const field = readQuoted(text, i, line, file);
        i = field.end;
        line = field.line;
        if (i < text.length && text[i] !== delimiter && !newlineWidth(text, i)) {
          throw new ParseError({
            code: 'BAD_QUOTE',
            file,
            line: row.line,
            reason: '闭合引号后应为分隔符、换行或文件末尾',
          });
        }
        row.cells.push(field.value);
      } else {
        // RFC 4180 §2 规则 4、5：保留空格，放宽为允许普通字段内的双引号。
        const start = i;
        while (i < text.length && text[i] !== delimiter && !newlineWidth(text, i)) i++;
        row.cells.push(text.slice(start, i));
      }
      // RFC 4180 §2 规则 4 的扩展：尾部分隔符也引出一个空字段。
      if (text[i] !== delimiter) break;
      i++;
    }
    rows.push(row);
  }
  return rows;
}

/** 按分隔符把文本切成记录和字段（处理双引号，RFC 4180）。跳过空行。 */
export function splitDelimited(text: string, delimiter: Delimiter, fileName: string): TableRow[] {
  return readRows(text, delimiter, fileName, Infinity);
}

// RFC 4180 §2 规则 3、4：按表头和记录列数的一致性评分。并列众数取较大的列数。
function scoreRows(rows: TableRow[]) {
  const counts = new Map<number, number>();
  let mode = 0;
  let frequency = 0;
  for (const { cells } of rows) {
    const count = (counts.get(cells.length) ?? 0) + 1;
    counts.set(cells.length, count);
    if (count > frequency || (count === frequency && cells.length > mode)) {
      mode = cells.length;
      frequency = count;
    }
  }
  return { mode, consistency: frequency / rows.length };
}

/** 在制表符、逗号、分号、竖线中判断文本使用的分隔符。 */
export function sniffDelimiter(text: string, fileName: string): Delimiter {
  let best: { delimiter: Delimiter; mode: number; consistency: number } | undefined;
  for (const delimiter of DELIMITERS) {
    let rows: TableRow[];
    try {
      // RFC 4180 §2 规则 5–7：每个候选独立确定引号边界，只读前 50 条非空记录。
      rows = readRows(text, delimiter, fileName, 50);
    } catch (error) {
      if (error instanceof ParseError) continue;
      throw error;
    }
    // RFC 4180 §2 规则 3、4 的嗅探策略：表头和众数都必须有多列。
    if ((rows[0]?.cells.length ?? 0) < 2) continue;
    const { mode, consistency } = scoreRows(rows);
    if (mode < 2) continue;
    if (
      !best ||
      consistency > best.consistency ||
      (consistency === best.consistency && mode > best.mode)
    ) {
      best = { delimiter, mode, consistency };
    }
  }
  if (!best) {
    throw new ParseError({
      code: 'NO_DELIMITER',
      file: fileName,
      line: 1,
      reason: '已尝试制表符、逗号、分号和竖线，无法确定分隔符',
    });
  }
  return best.delimiter;
}

/** 解码 + 判断分隔符 + 切分，一步完成。 */
export function sniffTable(bytes: Uint8Array, fileName: string): SniffedTable {
  const decoded = decodeText(bytes, fileName);
  // RFC 4180 §2 规则 3 的 Excel 扩展：只去掉首行的 sep=X，保留换行以维持物理行号。
  const directive = /^sep=(.)(?=[\r\n]|$)/i.exec(decoded.text);
  const specified = DELIMITERS.find((d) => d === directive?.[1]);
  const body = directive && specified ? decoded.text.slice(directive[0].length) : decoded.text;
  if (!/[^\r\n]/.test(body)) {
    throw new ParseError({ code: 'EMPTY_TABLE', file: fileName, reason: '表格没有非空记录' });
  }

  const delimiter = specified ?? sniffDelimiter(body, fileName);
  const rows = splitDelimited(body, delimiter, fileName);
  // RFC 4180 §2 规则 3、4：以表头为准，列数不一致时保留原记录并提示。
  const expected = rows[0]?.cells.length;
  let mismatches = 0;
  for (const { line, cells } of rows) {
    if (cells.length === expected) continue;
    mismatches++;
    if (mismatches <= MAX_COLUMN_WARNINGS) {
      decoded.warnings.push(`第 ${line} 行有 ${cells.length} 列，表头有 ${expected} 列`);
    }
  }
  if (mismatches > MAX_COLUMN_WARNINGS) {
    decoded.warnings.push(`另有 ${mismatches - MAX_COLUMN_WARNINGS} 行列数不一致`);
  }
  return { ...decoded, delimiter, rows };
}
