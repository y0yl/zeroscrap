/**
 * 依据 docs/formats.md §5 和嘉立创EDA 4.1.128 的导出样本。
 * 没有 IPC-D-356A 规范原文。列号按公开的 80 列布局从 1 起算，
 * 样本的测试点实际止于第 74 列，走线和板框有变长的坐标区。
 */
import { ParseError } from '../errors.ts';
import { decodeText } from './table-sniff.ts';

export interface IpcPoint {
  line: number;
  xNm: number;
  yNm: number;
}

export interface IpcTestPoint extends IpcPoint {
  record: '317' | '327' | '367';
  kind: 'throughHole' | 'smd' | 'nonPlatedHole';
  feature: 'component' | 'freePad' | 'via';
  /** N/C 没有网络，不能把这些点连到同一个网络上。 */
  net: string | null;
  /** 仅器件有位号。自由焊盘仍可能有引脚号。 */
  ref: string | null;
  pin: string | null;
  isMidpoint: boolean;
  holeDiameterNm: number | null;
  plated: boolean | null;
  /** A 后的访问码。样本未覆盖：A02 等值按原码保留，层数未知时不推断面别。 */
  access: number;
  padXNm: number | null;
  padYNm: number | null;
  /** R 字段的数值，单位见文件的 angleUnit。 */
  rotation: number | null;
  solderMask: number | null;
}

export interface IpcPath {
  /** 主记录行号，续行行号保留在各个点上。 */
  line: number;
  record: '378' | '389';
  /** 板框在同一字段中给出名称，如 BOARD_EDGE。 */
  net: string | null;
  layer: string | null;
  widthNm: number;
  widthYNm: number | null;
  points: IpcPoint[];
}

export interface IpcD356File {
  /** UNITS CUST 后的代码，所有长度已换算成整数纳米。 */
  units: 0 | 1 | 2;
  angleUnit: 'deg' | 'rad';
  comments: { line: number; text: string }[];
  parameters: { line: number; name: string; value: string }[];
  testPoints: IpcTestPoint[];
  traces: IpcPath[];
  outlines: IpcPath[];
  endLine?: number;
  warnings: string[];
}

interface Row {
  file: string;
  line: number;
  text: string;
}

function fail(row: Row, code: string, reason: string): never {
  throw new ParseError({ file: row.file, line: row.line, code, reason });
}

function netName(row: Row, aliases: Map<string, string>): string | null {
  // 4–17 列，先判断原始的 N/C 标记，再展开别名。
  const name = row.text.slice(3, 17).trim();
  return name === 'N/C' || !name ? null : (aliases.get(name) ?? name);
}

// 样本未覆盖：兼容 P NNAME1 全名和 P NNAME 别名 全名两种写法。
function addAlias(row: Row, aliases: Map<string, string>, name: string, value: string): void {
  let alias = name;
  let fullName = value;
  if (name === 'NNAME') {
    const pair = /^(\S+)\s+(.+)$/.exec(value);
    if (!pair?.[1] || !pair[2]) fail(row, 'INVALID_NNAME', 'NNAME 需要别名和完整网络名');
    alias = pair[1];
    fullName = pair[2];
  }
  if (!fullName || alias.length > 14) {
    fail(row, 'INVALID_NNAME', 'NNAME 需要能放入网络字段的别名和完整网络名');
  }
  if (aliases.has(alias) && aliases.get(alias) !== fullName) {
    fail(row, 'INVALID_NNAME', `网络别名 ${alias} 重复定义且全名不同`);
  }
  aliases.set(alias, fullName);
}

function readUnits(row: Row, value: string): IpcD356File['units'] {
  // 样本为 CUST 0。样本未覆盖：CUST 1 用微米，CUST 2 用 0.0001 英寸和弧度。
  const code = /^CUST\s+([012])$/.exec(value)?.[1];
  if (code === undefined) fail(row, 'INVALID_UNITS', `无法识别 UNITS 参数“${value}”`);
  return code === '0' ? 0 : code === '1' ? 1 : 2;
}

function parseTestPoint(
  row: Row,
  record: IpcTestPoint['record'],
  net: string | null,
  scale: number,
): IpcTestPoint {
  const { text, line } = row;
  if (text.length < 74) fail(row, 'SHORT_RECORD', `${record} 测试点不足 74 列`);
  // 样本未覆盖：保留列非空时不猜其含义，避免截断溢出的网络名、旋转或阻焊码。
  if (text.slice(17, 20) !== '   ' || text[71] !== ' ' || text.slice(74).trim()) {
    fail(row, 'INVALID_FIELD', '测试点第 18–20、72 列及第 74 列后的内容应为空，请检查字段宽度');
  }

  // 21–26 位号，27 分隔符，28–31 引脚，32 中间点。样本未覆盖：M 和无引脚时留空的分隔符。
  const ref = text.slice(20, 26).trim();
  const pin = text.slice(27, 31).trim() || null;
  if (text[26] !== '-' && !(text[26] === ' ' && !pin)) {
    fail(row, 'INVALID_FIELD', '测试点第 27 列缺少引脚分隔符');
  }
  if (text[31] !== ' ' && text[31] !== 'M') {
    fail(row, 'INVALID_FIELD', '测试点第 32 列中间点标志应为 M 或空格');
  }
  // 38 金属化标志。样本未覆盖：未标注 P/U 时保留未知状态。
  const plating = text[37];
  if (plating !== 'P' && plating !== 'U' && plating !== ' ') {
    fail(row, 'INVALID_FIELD', '测试点第 38 列金属化标志应为 P、U 或空格');
  }

  // 按列读取带前缀的数值。只有坐标可带符号（样本未覆盖：显式正负号）。
  function field(start: number, end: number, tag: string, signed = false): number {
    const raw = text.slice(start - 1, end);
    const digits = raw.slice(1).trim();
    if (raw[0] !== tag || !(signed ? /^[+-]?\d+$/ : /^\d+$/).test(digits)) {
      fail(row, 'INVALID_NUMBER', `第 ${start}–${end} 列应为 ${tag} 和整数，实际为“${raw}”`);
    }
    return Number(digits);
  }

  // SL1 只有 Y 标记没有数值，不能以 0 补齐，也不能从孔径推断槽长。
  // 样本未覆盖：X 尺寸缺失、显式零尺寸、非零旋转。按字段内容区分缺失和 0。
  function optional(start: number, end: number, tag: string, factor = 1): number | null {
    const raw = text.slice(start - 1, end);
    return !raw.trim() || (raw[0] === tag && !raw.slice(1).trim())
      ? null
      : field(start, end, tag) * factor;
  }

  return {
    line,
    record,
    kind: record === '317' ? 'throughHole' : record === '327' ? 'smd' : 'nonPlatedHole',
    feature: ref === 'VIA' ? 'via' : ref ? 'component' : 'freePad',
    net,
    ref: ref === 'VIA' || !ref ? null : ref,
    pin,
    isMidpoint: text[31] === 'M',
    holeDiameterNm: optional(33, 37, 'D', scale),
    plated: plating === ' ' ? null : plating === 'P',
    access: field(39, 41, 'A'),
    xNm: field(42, 49, 'X', true) * scale,
    yNm: field(50, 57, 'Y', true) * scale,
    padXNm: optional(58, 62, 'X', scale),
    padYNm: optional(63, 67, 'Y', scale),
    rotation: optional(68, 71, 'R'),
    solderMask: optional(73, 74, 'S'),
  };
}

function lengthNm(row: Row, digits: string, scale: number): number {
  const value = Number(digits) * scale;
  if (!Number.isSafeInteger(value)) fail(row, 'INVALID_NUMBER', `长度“${digits}”超出安全整数范围`);
  return value;
}

function appendPoints(row: Row, path: IpcPath, data: string, scale: number): void {
  // 仅变长坐标区按空白分组。一个组是 X…Y…、X… 或 Y…；续行继承同一条折线的末点。
  // 样本未覆盖：坐标带显式正负号，或首点缺轴且没有可以继承的坐标。
  const coordinates = data.trim();
  if (!coordinates) fail(row, 'SHORT_RECORD', '折线记录缺少坐标');
  for (const token of coordinates.split(/\s+/)) {
    const match = /^(?:X([+-]?\d+))?(?:Y([+-]?\d+))?$/.exec(token);
    if (!match) fail(row, 'INVALID_NUMBER', `非法折线坐标“${token}”`);
    const last = path.points.at(-1);
    const xNm = match[1] ? lengthNm(row, match[1], scale) : last?.xNm;
    const yNm = match[2] ? lengthNm(row, match[2], scale) : last?.yNm;
    if (xNm === undefined || yNm === undefined) {
      fail(row, 'MISSING_AXIS', '折线首点必须同时给出 X 和 Y 坐标');
    }
    path.points.push({ line: row.line, xNm, yNm });
  }
}

function parsePath(
  row: Row,
  record: IpcPath['record'],
  net: string | null,
  scale: number,
): IpcPath {
  // 378 的 19–21 列为 Lnn，389 在样本中留空。23 列起先写线宽，再写坐标。
  // 样本未覆盖：389 给出层号，378 同时给出 X/Y 尺寸。
  const { text, line } = row;
  if (text.length < 23) fail(row, 'SHORT_RECORD', `${record} 记录不足 23 列`);
  if (text[17] !== ' ' || text[21] !== ' ') {
    fail(row, 'INVALID_FIELD', '折线第 18、22 列应为空，请检查网络名和层号宽度');
  }
  const layer = text.slice(18, 21);
  if (!/^L\d{2}$/.test(layer) && !(record === '389' && layer === '   ')) {
    fail(row, 'INVALID_LAYER', `第 19–21 列层号“${layer}”无效`);
  }
  const width = /^X(\d+)(?:Y(\d+))?(?=\s|$)/.exec(text.slice(22));
  if (!width?.[1]) fail(row, 'INVALID_NUMBER', '第 23 列起应为线宽 X 和整数，可附加 Y 尺寸');
  const path: IpcPath = {
    line,
    record,
    net,
    layer: layer.trim() || null,
    widthNm: lengthNm(row, width[1], scale),
    widthYNm: width[2] ? lengthNm(row, width[2], scale) : null,
    points: [],
  };
  appendPoints(row, path, text.slice(22 + width[0].length), scale);
  return path;
}

/** 解析 IPC-D-356A 文本，行号从 1 开始，保留解码器的警告。 */
export function parseIpcD356(bytes: Uint8Array, fileName: string): IpcD356File {
  const { text, warnings } = decodeText(bytes, fileName);
  const comments: IpcD356File['comments'] = [];
  const parameters: IpcD356File['parameters'] = [];
  const aliases = new Map<string, string>();
  const testPoints: IpcTestPoint[] = [];
  const traces: IpcPath[] = [];
  const outlines: IpcPath[] = [];
  let units: IpcD356File['units'] | undefined;
  let path: IpcPath | undefined;
  let endLine: number | undefined;

  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    if (!raw.trim()) continue;
    const line = index + 1;
    const row = { file: fileName, line, text: raw };
    // 样本未覆盖：缺少 999 或 999 后仍有内容时只警告，结束后的记录不参与解析。
    if (endLine !== undefined) {
      warnings.push(`第 ${line} 行在 999 结束记录之后仍有内容，已忽略后续内容`);
      break;
    }

    const record = raw.slice(0, 3);
    if (record !== '078' && record !== '089') path = undefined;
    // 头部 C 注释和 P 参数。保留 JOB 等空值和参数值内部的空格。
    if (/^C(?:\s|$)/.test(raw)) {
      comments.push({ line, text: raw.slice(1).trim() });
      continue;
    }
    if (/^P(?:\s|$)/.test(raw)) {
      const param = /^P\s+(\S+)(?:\s+(.*))?$/.exec(raw);
      const name = param?.[1];
      if (!name) fail(row, 'SHORT_RECORD', 'P 记录缺少参数名');
      const value = param[2]?.trim() ?? '';
      parameters.push({ line, name, value });
      if (name === 'UNITS') {
        const code = readUnits(row, value);
        if (units !== undefined && code !== units) fail(row, 'INVALID_UNITS', 'UNITS 参数相互冲突');
        units = code;
      } else if (name === 'NNAME' || /^NNAME\d+$/.test(name)) {
        addAlias(row, aliases, name, value);
      }
      continue;
    }

    if (units === undefined) fail(row, 'MISSING_UNITS', '头部缺少 UNITS 参数，无法确定长度单位');
    const scale = units === 1 ? 1000 : 2540;
    switch (record) {
      case '317':
      case '327':
      case '367':
        testPoints.push(parseTestPoint(row, record, netName(row, aliases), scale));
        break;
      case '378':
      case '389':
        path = parsePath(row, record, netName(row, aliases), scale);
        if (record === '378') traces.push(path);
        else outlines.push(path);
        break;
      case '078':
      case '089':
        if (!path || path.record !== (record === '078' ? '378' : '389')) {
          fail(row, 'ORPHAN_CONTINUATION', `孤立的 ${record} 续行，前面没有匹配的主记录`);
        }
        appendPoints(row, path, raw.slice(3), scale);
        break;
      case '999':
        endLine = line;
        if (raw.slice(3).trim()) warnings.push(`第 ${line} 行的 999 结束标记后仍有内容`);
        break;
      default:
        fail(row, 'UNKNOWN_RECORD', `未知的 IPC-D-356A 记录类型“${record}”`);
    }
  }
  if (units === undefined) {
    throw new ParseError({
      file: fileName,
      line: 1,
      code: 'MISSING_UNITS',
      reason: '缺少 UNITS 参数',
    });
  }
  if (endLine === undefined) warnings.push('文件缺少 999 结束记录');
  return {
    units,
    angleUnit: units === 2 ? 'rad' : 'deg',
    comments,
    parameters,
    testPoints,
    traces,
    outlines,
    endLine,
    warnings,
  };
}
