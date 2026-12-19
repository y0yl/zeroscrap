import { ParseError } from '../errors.ts';
import type { TableRow } from './table-sniff.ts';
import { readXmlChildren, type XmlElement } from './xlsx-xml.ts';
import { unzipXlsx } from './xlsx-zip.ts';

export interface XlsxOptions {
  /** 全部 ZIP 条目解压后的合计上限，默认 32 MiB。 */
  maxUncompressedBytes?: number;
}

export interface XlsxTable {
  format: 'xlsx';
  sheetName: string;
  rows: TableRow[];
  warnings: string[];
}

function fail(file: string, code: string, reason: string, line = 1): never {
  throw new ParseError({ file, line, code, reason });
}

// ECMA-376 Part 2「Relationships」：目标相对来源部件（不是 .rels 文件）解析。
// 只在内存中的 ZIP 部件之间跳转，不访问外部地址。
function targetPath(file: string, source: string, rel: XmlElement): string {
  const target = rel.attrs.get('Target');
  if (
    !target ||
    rel.attrs.get('TargetMode') === 'External' ||
    /[:?#\\]/.test(target) ||
    target.startsWith('//')
  ) {
    fail(file, 'XLSX_INVALID_RELATIONSHIP', '工作簿引用了外部或无效的部件路径');
  }
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const piece of target.split('/')) {
    if (piece === '..') {
      if (!parts.pop()) fail(file, 'XLSX_INVALID_RELATIONSHIP', '部件路径超出压缩包根目录');
    } else if (piece && piece !== '.') parts.push(piece);
  }
  return parts.join('/');
}

function readWorkbook(parts: Map<string, Uint8Array>, file: string): XlsxTable {
  function read(path: string, parent: string, visit: (element: XmlElement, line: number) => void) {
    const bytes = parts.get(path);
    if (!bytes) fail(file, 'XLSX_MISSING_PART', '缺少工作簿部件 ' + path);
    readXmlChildren(bytes, file, path, parent, visit);
  }
  // ECMA-376 Part 2「Content Types」「Relationships」，Part 1「Workbook」「Worksheet」。
  read('[Content_Types].xml', 'Types', () => {});
  function relationships(source: string) {
    const index = source.lastIndexOf('/') + 1;
    const path = source.slice(0, index) + '_rels/' + source.slice(index) + '.rels';
    const rels = new Map<string, XmlElement>();
    read(path, 'Relationships', (rel) => {
      const id = rel.attrs.get('Id');
      if (rel.name !== 'Relationship' || !id || rels.has(id) || !rel.attrs.get('Type')) {
        fail(file, 'XLSX_INVALID_RELATIONSHIP', path + ' 的关系标识重复或格式无效');
      }
      rels.set(id, rel);
    });
    return rels;
  }

  const book = [...relationships('').values()].find((r) =>
    r.attrs.get('Type')?.endsWith('/officeDocument'),
  );
  if (!book) fail(file, 'XLSX_MISSING_PART', '缺少工作簿关系');
  const workbook = targetPath(file, '', book);
  const rels = relationships(workbook);
  const warnings: string[] = [];
  const visible: { name: string; path: string }[] = [];
  let count = 0;
  // ECMA-376 Part 1「sheets (Sheets)」「sheet (Sheet)」：顺序和可见性以 workbook 为准。
  read(workbook, 'workbook/sheets', (sheet) => {
    const id = [...sheet.attrs].find(([key]) => key.endsWith(':id'))?.[1];
    const rel = id && rels.get(id);
    const name = sheet.attrs.get('name');
    if (sheet.name !== 'sheet' || !name || !rel)
      fail(file, 'XLSX_MISSING_PART', '工作表缺少名称或关系');
    if (!rel.attrs.get('Type')?.endsWith('/worksheet')) return; // 图表工作表等没有 sheetData
    const path = targetPath(file, workbook, rel);
    if (!parts.has(path)) fail(file, 'XLSX_MISSING_PART', '缺少工作表部件 ' + path);
    count++;
    const state = sheet.attrs.get('state') ?? 'visible';
    if (state === 'visible') visible.push({ name, path });
    else if (state !== 'hidden' && state !== 'veryHidden')
      fail(file, 'XLSX_INVALID_SHEET', '工作表可见状态无效');
  });
  const sheet = visible[0];
  if (!sheet) fail(file, 'XLSX_NO_VISIBLE_SHEET', '未找到可见的工作表');
  if (count > 1)
    warnings.push('工作簿有 ' + count + ' 张工作表，只读取第一张可见工作表“' + sheet.name + '”');

  // ECMA-376 Part 1「Shared String Table」：全部使用内联字符串时可以没有这个部件。
  const sharedRel = [...rels.values()].find((r) => r.attrs.get('Type')?.endsWith('/sharedStrings'));
  const strings: string[] = [];
  if (sharedRel) {
    read(targetPath(file, workbook, sharedRel), 'sst', (si) => {
      if (si.name === 'si') strings.push(richText(si, file, 1));
      else if (si.name !== 'extLst')
        fail(file, 'XLSX_INVALID_XML', '共享字符串表包含未知元素 ' + si.name);
    });
  }

  const rows: TableRow[] = [];
  let previous = 0;
  let total = 0;
  read(sheet.path, 'worksheet/sheetData', (row, line) => {
    // ECMA-376 Part 1「row (Row)」「c (Cell)」「ST_CellRef」：空行不占记录，列空缺补空串。
    const r = row.attrs.get('r');
    if (
      row.name !== 'row' ||
      (r !== undefined && (!/^\d+$/.test(r) || Number(r) !== line)) ||
      line <= previous ||
      line > 1048576
    ) {
      fail(file, 'XLSX_INVALID_ROW', '工作表行号无效、重复或越界', line);
    }
    previous = line;
    if (row.text.trim()) fail(file, 'XLSX_INVALID_CELL', '行中含单元格之外的文本', line);
    const cells: string[] = [];
    for (const cell of row.children) {
      if (cell.name === 'extLst') continue;
      if (cell.name !== 'c') fail(file, 'XLSX_INVALID_CELL', '行中含未知元素 ' + cell.name, line);
      const ref = cell.attrs.get('r');
      let column = cells.length + 1;
      if (ref !== undefined) {
        const match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);
        if (!match || Number(match[2]) !== line)
          fail(file, 'XLSX_INVALID_CELL', '单元格地址无效或与所在行不符：' + ref, line);
        column = 0;
        for (const char of match[1]!) column = column * 26 + char.charCodeAt(0) - 64;
      }
      if (column <= cells.length || column > 16384)
        fail(file, 'XLSX_INVALID_CELL', '单元格列号重复、倒序或越界', line);
      // XML 很小时也可能用大量 XFD 列引用放大成巨型稠密数组。
      total += column - cells.length;
      if (total > 4_000_000) fail(file, 'XLSX_TOO_LARGE', '补齐稀疏列后超过 400 万个单元格', line);
      while (cells.length < column - 1) cells.push('');
      cells.push(cellValue(cell, sharedRel ? strings : undefined, file, line));
    }
    if (cells.some((value) => value !== '')) rows.push({ line, cells });
  });
  if (!rows.length) fail(file, 'EMPTY_TABLE', '工作表没有非空记录');
  return { format: 'xlsx', sheetName: sheet.name, rows, warnings };
}

// ECMA-376 Part 1「ST_Xstring」：单次替换，_x005F_x0041_ 是字面量 _x0041_。
function xstring(text: string) {
  return text.replace(/_x([\da-fA-F]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

// ECMA-376 Part 1「si (String Item)」「is (Rich Text Inline)」「r (Rich Text Run)」。
// 只取正文，不把拼音标注 rPh 里的 t 附到正文。
function richText(container: XmlElement, file: string, line: number): string {
  function invalid(): never {
    return fail(file, 'XLSX_INVALID_XML', '字符串分段格式错误', line);
  }
  if (container.text.trim()) invalid();
  let result = '';
  let plain = false;
  for (const child of container.children) {
    if (child.name === 'rPh' || child.name === 'phoneticPr') continue;
    if (plain) invalid();
    let t: XmlElement | undefined = child;
    if (child.name === 'r') {
      const offset = child.children[0]?.name === 'rPr' ? 1 : 0;
      if (child.text.trim() || child.children.length !== offset + 1) invalid();
      t = child.children[offset];
    } else {
      if (child !== container.children[0]) invalid();
      plain = true;
    }
    if (!t || t.name !== 't' || t.children.length) return invalid();
    result += xstring(t.text);
  }
  return result;
}

function cellValue(
  cell: XmlElement,
  strings: string[] | undefined,
  file: string,
  line: number,
): string {
  function invalid(reason: string): never {
    return fail(file, 'XLSX_INVALID_CELL', reason, line);
  }
  // ECMA-376 Part 1「f (Formula)」「v (Cell Value)」：不执行公式，只接受已缓存的值。
  const type = cell.attrs.get('t') ?? 'n';
  const formulas = cell.children.filter((e) => e.name === 'f');
  const values = cell.children.filter((e) => e.name === 'v' || e.name === 'is');
  const value = values[0];
  if (cell.text.trim() || formulas.length > 1 || formulas[0]?.children.length)
    invalid('单元格含意外的文本或公式格式错误');
  if (formulas.length && (value?.name !== 'v' || (!value.text.trim() && type !== 'str'))) {
    fail(file, 'XLSX_NO_CACHED_VALUE', '公式没有缓存值，无法读取', line);
  }
  if (values.length > 1 || cell.children.some((e) => !['f', 'v', 'is', 'extLst'].includes(e.name)))
    invalid('单元格有多个值或未知元素');
  if (value && (value.name === 'is') !== (type === 'inlineStr')) invalid('单元格类型与值不符');
  if (value?.name === 'v' && value.children.length) invalid('单元格值不能包含子元素');
  const raw = value?.text ?? '';
  const text = raw.trim();
  // ECMA-376 Part 1「ST_CellType (Cell Type)」。
  switch (type) {
    case 'inlineStr':
      return value ? richText(value, file, line) : '';
    case 'str':
      return xstring(raw);
    case 's': {
      if (!strings) fail(file, 'XLSX_MISSING_PART', '单元格引用的共享字符串表不存在', line);
      const index = Number(text);
      if (!/^\d+$/.test(text) || index >= strings.length)
        fail(file, 'XLSX_STRING_INDEX', '共享字符串索引无效或越界：' + text, line);
      return strings[index]!;
    }
    case 'b':
      if (text === '1' || text === 'true') return 'TRUE';
      if (text === '0' || text === 'false') return 'FALSE';
      return invalid('布尔值无效：' + text);
    case 'n':
      if (
        text &&
        (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ||
          !Number.isFinite(Number(text)))
      )
        invalid('数字无效：' + text);
      return text;
    case 'd':
      return raw;
    case 'e':
      return invalid('单元格含错误值：' + text);
    default:
      return invalid('不支持的单元格类型：' + type);
  }
}

/** 读取工作簿的第一张可见工作表。无工作表行号的容器错误定位到第 1 行。 */
export function readXlsx(
  bytes: Uint8Array,
  fileName: string,
  options: XlsxOptions = {},
): XlsxTable {
  try {
    return readWorkbook(
      unzipXlsx(bytes, fileName, options.maxUncompressedBytes ?? 32 * 1024 * 1024),
      fileName,
    );
  } catch (error) {
    if (error instanceof ParseError) throw error;
    return fail(fileName, 'XLSX_INVALID', '工作簿损坏，无法读取');
  }
}
