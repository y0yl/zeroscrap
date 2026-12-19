import { ParseError } from '../errors.ts';
import { readTable, type InputTable } from './table.ts';
import { decodeText, splitDelimited, type SniffedTable, type TableRow } from './table-sniff.ts';
import type { XlsxOptions, XlsxTable } from './xlsx.ts';

export type CoordinateUnit = 'mm' | 'mil' | 'inch' | 'in';

export interface PickAndPlaceOptions extends XlsxOptions {
  /** 仅用于没有后缀的坐标。 */
  unit?: CoordinateUnit;
}

/** cells 始终保持原样。可选列缺失为 undefined，空文本为 ''，空数值或布尔为 null。 */
export interface PickAndPlaceRecord extends TableRow {
  designator: string;
  device?: string;
  footprint?: string;
  midXNm: number;
  midYNm: number;
  refXNm?: number | null;
  refYNm?: number | null;
  padXNm?: number | null;
  padYNm?: number | null;
  pins?: number | null;
  layer: 'T' | 'B';
  /** 单位为度，范围 [0, 360)。 */
  rotation: number;
  smd?: boolean | null;
  comment?: string;
  value?: string;
  type?: string;
  supplier?: string;
  datasheet?: string;
}

export interface BomRecord extends TableRow {
  no?: string;
  quantity: number;
  comment?: string;
  designators: string[];
  footprint?: string;
  value?: string;
  manufacturerPart?: string;
  manufacturer?: string;
  supplierPart?: string;
  supplier?: string;
}

export type AssemblyTable<T extends TableRow> = {
  header: string[];
  records: T[];
} & (({ format: 'text' } & Omit<SniffedTable, 'text' | 'rows'>) | Omit<XlsxTable, 'rows'>);

// docs/formats.md §3、§4：每组首项为实测表头，其余为兼容别名。
const common = {
  designator: [
    'Designator',
    'Designators',
    'RefDes',
    'Ref',
    'Ref.',
    'Reference',
    'References',
    'Reference Designator',
    'Reference Designators',
    '位号',
    '元件位号',
    '器件位号',
    '参考标号',
  ],
  footprint: ['Footprint', 'Package', 'Package Name', 'Pattern', '封装', '封装名称'],
  comment: ['Comment', 'Description', '备注', '注释', '描述'],
  value: ['Value', 'Val', 'Part Value', '值', '参数值', '元件值', '器件值'],
  supplier: ['Supplier', 'Vendor', '供应商'],
};

const placementColumns = {
  ...common,
  device: ['Device', 'Part', 'Component', '器件', '元件', '器件名称'],
  midX: [
    'Mid X',
    'Center X',
    'Centre X',
    'X',
    'Pos X',
    'X Position',
    '中点X',
    '中心X',
    '中心点X',
    '中心X坐标',
    '中心坐标X',
    'X坐标',
  ],
  midY: [
    'Mid Y',
    'Center Y',
    'Centre Y',
    'Y',
    'Pos Y',
    'Y Position',
    '中点Y',
    '中心Y',
    '中心点Y',
    '中心Y坐标',
    '中心坐标Y',
    'Y坐标',
  ],
  refX: ['Ref X', 'Reference X', 'Origin X', '参考X', '参考点X', '原点X'],
  refY: ['Ref Y', 'Reference Y', 'Origin Y', '参考Y', '参考点Y', '原点Y'],
  padX: ['Pad X', 'Pad 1 X', 'Pin 1 X', '焊盘X', '1号焊盘X', '1脚X'],
  padY: ['Pad Y', 'Pad 1 Y', 'Pin 1 Y', '焊盘Y', '1号焊盘Y', '1脚Y'],
  pins: ['Pins', 'Pin Count', '引脚数', '管脚数', '引脚数量'],
  layer: ['Layer', 'Side', 'Board Side', '层', '层别', '层面', '所在层', '贴装面', '贴片层'],
  rotation: ['Rotation', 'Angle', 'Rot', 'Rotation (deg)', '旋转', '角度', '旋转角', '旋转角度'],
  smd: ['SMD', 'SMT', '贴片', '是否贴片', '表贴', '是否表贴', '是否SMD'],
  type: ['Type', '类型', '器件类型'],
  datasheet: ['Datasheet', '数据手册', '规格书'],
};

const bomColumns = {
  ...common,
  no: ['No.', 'No', 'Item', 'Item No.', '#', '序号', '编号'],
  quantity: ['Quantity', 'Qty', 'Qty.', 'Count', '数量', '用量'],
  manufacturerPart: [
    'Manufacturer Part',
    'Manufacturer Part Number',
    'Manufacturer Part No.',
    'Manufacturer Part #',
    'MPN',
    'Mfr Part',
    '制造商型号',
    '制造商料号',
    '厂商型号',
    '厂家型号',
    '型号',
  ],
  manufacturer: ['Manufacturer', 'Mfr', '制造商', '厂商', '厂家', '品牌'],
  supplierPart: [
    'Supplier Part',
    'Supplier Part Number',
    'Supplier Part #',
    'LCSC',
    'LCSC Part',
    'LCSC Part #',
    'LCSC Part Number',
    'LCSC Part No.',
    'LCSC #',
    '立创编号',
    '立创料号',
    '立创商城编号',
    '嘉立创编号',
    '供应商料号',
    '供应商编号',
  ],
};

function normalize(name: string) {
  return name.toLowerCase().replace(/[\s_-]/g, '');
}

type Reject = (code: string, reason: string) => never;

function mapRecords<K extends string, T extends TableRow>(
  bytes: Uint8Array,
  file: string,
  options: XlsxOptions,
  aliases: Record<K, string[]>,
  required: NoInfer<K>[],
  convert: (
    fields: Partial<Record<K, string>>,
    row: TableRow,
    reject: Reject,
    warnings: string[],
  ) => T,
): AssemblyTable<T> {
  const names = new Map<string, K>();
  for (const field in aliases) {
    for (const name of aliases[field]) names.set(normalize(name), field);
  }
  function mapHeader(header: TableRow) {
    function headerError(code: string, reason: string): never {
      throw new ParseError({
        code,
        file,
        line: header.line,
        reason: reason + '，实际表头：' + header.cells.join(' | '),
      });
    }
    const columns = new Map<K, number>();
    header.cells.forEach((name, i) => {
      const key = names.get(normalize(name));
      if (!key) return;
      if (columns.has(key)) headerError('DUPLICATE_COLUMN', '多列对应同一字段 ' + aliases[key][0]);
      columns.set(key, i);
    });
    const missing = required.filter((key) => !columns.has(key));
    if (missing.length)
      headerError('MISSING_COLUMN', '缺少必需列 ' + missing.map((k) => aliases[k][0]).join('、'));
    return columns;
  }

  let table: InputTable;
  try {
    table = readTable(bytes, file, options);
  } catch (error) {
    // RFC 4180「Definition of the CSV Format」：只剩一列时没有分隔符可嗅探。
    // 仅对能识别的单列表头补充缺列诊断，不猜测正文的分隔符。
    if (error instanceof ParseError && error.code === 'NO_DELIMITER') {
      const { text } = decodeText(bytes, file);
      const first = /^[\r\n]*([^\r\n]+)/.exec(text);
      if (first && names.has(normalize(first[1]!.replace(/^"([^"]*)"$/, '$1')))) {
        mapHeader(splitDelimited(first[0], '\t', file)[0]!);
      }
    }
    throw error;
  }
  const header = table.rows[0]!;
  const columns = mapHeader(header);
  const records: T[] = [];
  for (const row of table.rows.slice(1)) {
    if (row.cells.every((value) => value === '')) continue;
    const fields: Partial<Record<K, string>> = {};
    for (const [key, i] of columns) fields[key] = row.cells[i]?.trim() ?? '';
    records.push(
      convert(
        fields,
        row,
        (code, reason) => {
          throw new ParseError({ file, line: row.line, code, reason });
        },
        table.warnings,
      ),
    );
  }
  const result = { header: header.cells, records, warnings: table.warnings };
  return table.format === 'xlsx'
    ? { ...result, format: 'xlsx', sheetName: table.sheetName }
    : {
        ...result,
        format: 'text',
        encoding: table.encoding,
        bom: table.bom,
        delimiter: table.delimiter,
        lineEnding: table.lineEnding,
      };
}

// docs/formats.md §3：只接受完整的十进制数，可含指数（xlsx 的数字缓存）。单位逐格确定。
const decimal = /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i;
const nmPerUnit = new Map<string, number>([
  ['mm', 1_000_000],
  ['mil', 25_400],
  ['in', 25_400_000],
  ['inch', 25_400_000],
]);

// 按十进制移动小数点。数量必须恰为整数；坐标乘以单位倍率后取最近纳米，
// 恰好半纳米时向远离零的方向取整。直接用浮点数相乘会把 0.0725mil 舍成 1841nm。
function scaledInteger(match: RegExpExecArray, scale?: number): number {
  const mantissa = match[2]!;
  const dot = mantissa.indexOf('.');
  const digits = mantissa.replace('.', '').replace(/^0+/, '');
  if (!digits) return 0;
  const shift = Number(match[3] ?? 0) - (dot < 0 ? 0 : mantissa.length - dot - 1);
  const point = digits.length + shift;
  if (point > 16) return NaN;
  if (scale === undefined && /[1-9]/.test(digits.slice(Math.max(0, point)))) return NaN;
  // 最大倍率 25 400 000，小于 1e-8 的坐标必定舍为 0。避免按巨大指数循环。
  if (point <= -8) return 0;
  const whole = Number(digits.slice(0, Math.max(0, point))) * 10 ** Math.max(shift, 0);
  let carry = 0;
  let roundUp = false;
  // 小数部分从低位向高位乘，每一步只保留进位和当前位。
  const factor = scale ?? 1;
  for (let i = digits.length - 1; i >= point; i--) {
    const product = Number(digits[i] ?? 0) * factor + carry;
    carry = Math.floor(product / 10);
    roundUp = product % 10 >= 5;
  }
  const magnitude = whole * factor + carry + Number(roundUp);
  return match[1] === '-' && magnitude ? -magnitude : magnitude;
}

function coordinate(
  text: string,
  field: string,
  unit: CoordinateUnit | undefined,
  reject: Reject,
): number {
  const suffix = /(?:mm|mil|inch|in)$/i.exec(text)?.[0];
  const number = suffix ? text.slice(0, -suffix.length).trimEnd() : text;
  const match = decimal.exec(number);
  if (!match) return reject('INVALID_COORDINATE', field + ' 坐标无效：' + text);
  const chosen = suffix?.toLowerCase() ?? unit;
  if (!chosen) return reject('MISSING_UNIT', field + ' 坐标缺少单位，请在单元格中标注或指定 unit');
  const scale = nmPerUnit.get(chosen);
  if (!scale) return reject('INVALID_COORDINATE', field + ' 的坐标单位无效');
  const nm = scaledInteger(match, scale);
  if (!Number.isSafeInteger(nm))
    reject('INVALID_COORDINATE', field + ' 坐标超出安全整数范围：' + text);
  return nm;
}

function count(text: string, field: 'PINS' | 'QUANTITY', reject: Reject): number {
  const match = decimal.exec(text);
  const n = match ? scaledInteger(match) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) {
    reject('INVALID_' + field, (field === 'PINS' ? '引脚数' : '数量') + ' 必须是非负整数：' + text);
  }
  return n;
}

function rotation(text: string, reject: Reject) {
  const number = text.replace(/(?:°|deg|度)$/i, '').trimEnd();
  const angle = Number(number) % 360;
  if (!decimal.test(number) || !Number.isFinite(angle))
    reject('INVALID_ROTATION', '旋转角度无效：' + text);
  return (angle < 0 ? (angle + 360) % 360 : angle) || 0;
}

function layer(text: string, reject: Reject) {
  if (/^(?:t|top(?:[\s_-]?(?:layer|side))?|front|f\.cu|顶层|顶面|正面)$/i.test(text)) return 'T';
  if (/^(?:b|bot(?:tom)?(?:[\s_-]?(?:layer|side))?|back|b\.cu|底层|底面|反面)$/i.test(text))
    return 'B';
  return reject('INVALID_LAYER', '无法识别的贴装层：' + text);
}

function smd(text: string, reject: Reject) {
  if (['yes', 'y', 'true', '1', '是'].includes(text.toLowerCase())) return true;
  if (['no', 'n', 'false', '0', '否'].includes(text.toLowerCase())) return false;
  return reject('INVALID_SMD', '无法识别的 SMD 标记：' + text);
}

function optional<T>(text: string | undefined, parse: (value: string) => T) {
  if (text === undefined) return undefined;
  return text === '' ? null : parse(text);
}

/** docs/formats.md §3：只要求位号、中点、层和角度。 */
export function parsePickAndPlace(
  bytes: Uint8Array,
  fileName: string,
  options: PickAndPlaceOptions = {},
): AssemblyTable<PickAndPlaceRecord> {
  return mapRecords(
    bytes,
    fileName,
    options,
    placementColumns,
    ['designator', 'midX', 'midY', 'layer', 'rotation'],
    (fields, row, reject) => {
      const {
        designator,
        midX,
        midY,
        refX,
        refY,
        padX,
        padY,
        pins,
        layer: side,
        rotation: angle,
        smd: mount,
        ...labels
      } = fields;
      if (!designator) return reject('EMPTY_DESIGNATOR', '位号为空');
      const nm = (text: string, field: string) => coordinate(text, field, options.unit, reject);
      return {
        ...row,
        ...labels,
        designator,
        midXNm: nm(midX!, 'Mid X'),
        midYNm: nm(midY!, 'Mid Y'),
        refXNm: optional(refX, (t) => nm(t, 'Ref X')),
        refYNm: optional(refY, (t) => nm(t, 'Ref Y')),
        padXNm: optional(padX, (t) => nm(t, 'Pad X')),
        padYNm: optional(padY, (t) => nm(t, 'Pad Y')),
        pins: optional(pins, (t) => count(t, 'PINS', reject)),
        layer: layer(side!, reject),
        rotation: rotation(angle!, reject),
        smd: optional(mount, (t) => smd(t, reject)),
      };
    },
  );
}

/** docs/formats.md §4：一行一条记录，位号列表保留原顺序及重复项。 */
export function parseBom(
  bytes: Uint8Array,
  fileName: string,
  options: XlsxOptions = {},
): AssemblyTable<BomRecord> {
  const seen = new Map<string, number>();
  return mapRecords(
    bytes,
    fileName,
    options,
    bomColumns,
    ['designator', 'quantity'],
    (fields, row, reject, warnings) => {
      const { designator, quantity: raw, ...labels } = fields;
      // 多位号分隔符未在 EDA 实测，兼容常见标点及空白。
      // 先识别 R1 - R4 一类带空格的范围，防止把连字符算成一个位号。
      const designators = designator!
        .replace(/(\d)\s*([-~–—])\s*(?=[\p{L}]*\d)/gu, '$1$2')
        .split(/[,，;；、\s]+/)
        .filter(Boolean);
      if (!designators.length) reject('EMPTY_DESIGNATOR', '位号为空');
      const quantity = count(raw!, 'QUANTITY', reject);
      const prefix = '第 ' + row.line + ' 行';
      for (const ref of designators) {
        if (/\d[-~–—]\D*\d/u.test(ref))
          warnings.push(prefix + '位号范围 ' + ref + ' 未展开，保留原文');
        const first = seen.get(ref);
        if (first !== undefined)
          warnings.push(prefix + '位号 ' + ref + ' 重复，首次在第 ' + first + ' 行');
        else seen.set(ref, row.line);
      }
      if (quantity !== designators.length)
        warnings.push(prefix + '数量 ' + quantity + ' 与位号个数 ' + designators.length + ' 不符');
      return { ...row, ...labels, quantity, designators };
    },
  );
}
