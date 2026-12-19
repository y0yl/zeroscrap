import { ParseError } from '../errors.ts';
import type { GerberOptions, GerberPoint, GerberWarning } from '../model/gerber.ts';

const defaults: Required<GerberOptions> = {
  maxObjects: 1_000_000,
  maxSegments: 2_000_000,
  maxRepeats: 100_000,
  maxBlockDepth: 64,
  maxMacroDepth: 128,
  maxMacroTokens: 2_000_000,
  maxCommands: 4_000_000,
  maxCommandBytes: 4_194_304,
  maxAttributeEntries: 1_000_000,
};

export class GerberContext {
  readonly file: string;
  line = 1;
  readonly warnings = new Map<string, GerberWarning>();
  readonly limits = { ...defaults };
  private readonly fractions = new WeakMap<GerberPoint, GerberPoint>();

  constructor(file: string, options: GerberOptions) {
    this.file = file;
    for (const key of Object.keys(defaults) as (keyof GerberOptions)[]) {
      const limit = options[key] ?? defaults[key];
      if (!Number.isSafeInteger(limit) || limit < 0)
        this.fail('LIMIT', '解析上限必须是非负安全整数');
      this.limits[key] = limit;
    }
  }

  get maxMacroDepth(): number {
    return this.limits.maxMacroDepth;
  }

  // §4.14 对外一律给出整数纳米。仅为可能再次参与 AB、SR 运算的点保留小数。
  point(x: number, y: number, reusable: boolean): GerberPoint {
    // 加零将 -0 规范为 +0，保留 NaN 供下方范围检查。
    const rounded = { x: Math.round(x) + 0, y: Math.round(y) + 0 };
    if (!Number.isSafeInteger(rounded.x) || !Number.isSafeInteger(rounded.y))
      this.fail('RANGE', '坐标超出纳米安全整数范围');
    if (reusable && (rounded.x !== x || rounded.y !== y)) this.fractions.set(rounded, { x, y });
    return rounded;
  }

  unrounded(point: GerberPoint): GerberPoint {
    return this.fractions.get(point) ?? point;
  }

  charge(count: number): void {
    this.consume('maxMacroTokens', count);
  }

  consume(
    key: 'maxMacroTokens' | 'maxObjects' | 'maxSegments' | 'maxCommands' | 'maxAttributeEntries',
    count = 1,
  ): void {
    if (count > this.limits[key]) this.fail('LIMIT', '解析工作量超过上限 ' + key);
    this.limits[key] -= count;
  }

  fail(code: string, reason: string): never {
    throw new ParseError({ file: this.file, line: this.line, code: 'GERBER_' + code, reason });
  }

  warn(code: string, reason: string, line = this.line): void {
    const previous = this.warnings.get(code);
    if (previous) previous.count++;
    else this.warnings.set(code, { code: 'GERBER_' + code, line, reason, count: 1 });
  }
}

// §3.4.2 十进制数允许省略小数点一侧的数字，不能使用指数。
export function decimal(ctx: GerberContext, value: string): number {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))
    ctx.fail('DECIMAL', '参数必须是有限十进制数');
  return Number(value);
}

// §4.1、§8.3.3 在解码前只识别 G04 前缀。标准 G04 后可直接跟数字正文，
// 旧式 G4、G004 则要读完命令码，避免把 G40 等未知命令当成注释。
function startsComment(bytes: Uint8Array, start: number): boolean {
  if (bytes[start] !== 71 && bytes[start] !== 103) return false; // G、g
  if (bytes[start + 1] === 48 && bytes[start + 2] === 52) return true; // 04
  let pos = start + 1;
  while (bytes[pos] === 48) pos++;
  const next = bytes[pos + 1] ?? -1;
  return bytes[pos] === 52 && (next < 48 || next > 57);
}

/** §3.1、§3.3 在字节上识别分隔符，UTF-8 错误也能定位到整条命令起始行。 */
export function* commands(ctx: GerberContext, bytes: Uint8Array) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const commentDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let pos = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  let line = 1;
  const star = 42,
    percent = 37,
    comma = 44;
  function skipNewlines() {
    while (bytes[pos] === 13 || bytes[pos] === 10) {
      if (bytes[pos++] === 13 && bytes[pos] === 10) pos++;
      line++;
    }
  }
  skipNewlines();
  while (pos < bytes.length) {
    ctx.line = line;
    ctx.consume('maxCommands');
    const extended = bytes[pos] === percent;
    if (extended) pos++;
    const start = pos;
    const comment = !extended && startsComment(bytes, start);
    let last = percent;
    while (pos < bytes.length) {
      if (pos - start > ctx.limits.maxCommandBytes) ctx.fail('LIMIT', '单条命令过长');
      const byte = bytes[pos]!;
      if (byte === (extended ? percent : star)) break;
      if (!extended && !comment && byte === percent)
        ctx.fail('DELIMITER', '普通命令缺少星号结束符');
      if (byte === 13 || byte === 10) {
        if (last !== star && last !== percent && last !== comma)
          ctx.fail('NEWLINE', '命令内部只能在分隔符或逗号后换行');
        skipNewlines();
        continue;
      }
      if (byte < 32 || byte === 127) ctx.fail('CHARACTER', '命令含非法控制字符');
      last = byte;
      pos++;
    }
    if (pos === bytes.length || (extended && last !== star))
      ctx.fail('TRUNCATED', '命令缺少结束分隔符，文件可能已截断');
    if (pos - start > ctx.limits.maxCommandBytes) ctx.fail('LIMIT', '单条命令过长');
    let body: string;
    let invalidUtf8 = false;
    const raw = bytes.subarray(start, pos);
    try {
      body = decoder.decode(raw);
    } catch {
      if (!comment) return ctx.fail('UTF8', '命令含无效 UTF-8 字节');
      // §4.1 仅在注释内替换坏字节。显式标记解码错误，区分文件中合法的 U+FFFD。
      invalidUtf8 = true;
      body = commentDecoder.decode(raw);
    }
    if (line !== ctx.line) body = body.replace(/[\r\n]/g, '');
    if (extended) body = body.slice(0, -1);
    if (!body || (extended && !body.startsWith('AM') && body.includes('*')))
      ctx.fail('WORD', '命令为空或扩展命令包含多余的字');
    yield { extended, body, invalidUtf8 };
    pos++;
    skipNewlines();
  }
  ctx.line = line;
}
