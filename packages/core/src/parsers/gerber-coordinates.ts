import type { GerberFile, GerberFormat } from '../model/gerber.ts';
import type { GerberContext } from './gerber-common.ts';

// §4.2、§8.2.1
export class GerberCoordinates {
  private currentUnit?: GerberFile['unit'];
  private currentFormat?: GerberFormat;
  private readonly ctx: GerberContext;
  private moSeen = false;

  constructor(ctx: GerberContext) {
    this.ctx = ctx;
  }

  get format(): GerberFormat {
    return this.currentFormat ?? this.ctx.fail('MISSING_FS', '尚未用 FS 设置坐标格式');
  }

  get unit(): GerberFile['unit'] {
    return this.currentUnit ?? this.ctx.fail('MISSING_MO', '尚未用 MO 设置单位');
  }

  get nmPerUnit(): number {
    return this.unit === 'in' ? 25_400_000 : 1_000_000;
  }

  get gridNm(): number {
    return this.nmPerUnit / 10 ** this.format.decimal;
  }

  // §4.2.1、§8.1.1 允许旧式 G70/G71 重申同一个单位，MO 只能有一条。
  setUnit(value: string, legacy = false): void {
    if (value !== 'IN' && value !== 'MM') this.ctx.fail('UNIT', 'MO 单位只能是 MM 或 IN');
    const unit = value === 'IN' ? 'in' : 'mm';
    if ((this.moSeen && !legacy) || (this.currentUnit && this.currentUnit !== unit))
      this.ctx.fail('UNIT', '单位重复定义或前后冲突');
    if (!legacy) this.moSeen = true;
    this.currentUnit = unit;
  }

  // §4.2.2、§8.2.1.1–3 两轴位数必须相同。
  setFormat(body: string): void {
    if (this.currentFormat) this.ctx.fail('FORMAT', '不能重复设置 FS 格式');
    const match = /^FS([LT])([AI])X([1-6])([0-6])Y\3\4$/.exec(body);
    if (!match) return this.ctx.fail('FORMAT', 'FS 格式非法或 X、Y 位数不一致');
    if (match[2] === 'I') this.ctx.fail('INCREMENTAL', '不支持增量坐标');
    const trailing = match[1] === 'T';
    if (trailing) this.ctx.warn('TRAILING', 'FS 使用了旧式尾零省略');
    const places = Number(match[4]);
    if (places < 6) this.ctx.warn('LOW_RESOLUTION', 'FS 小数位不足六位，坐标分辨率较低');
    this.currentFormat = {
      integer: Number(match[3]),
      decimal: places,
      zeroOmission: trailing ? 'trailing' : 'leading',
    };
  }

  // §4.8.1、§8.2.1.1 返回 FS 网格的整数格数。符号不占位。
  read(raw: string | undefined, fallback?: number): number {
    if (raw === undefined) return fallback ?? this.ctx.fail('POINT', '没有当前点，不能省略坐标');
    const format = this.format;
    const digits = raw[0] === '+' || raw[0] === '-' ? raw.slice(1) : raw;
    const width = format.integer + format.decimal;
    if (digits.length > width) this.ctx.fail('COORDINATE', '坐标位数超出 FS 格式');
    const value = Number(format.zeroOmission === 'trailing' ? digits.padEnd(width, '0') : digits);
    return raw[0] === '-' && value !== 0 ? -value : value;
  }
}

// §8.1.2–9 只接受不会改变图像的旧式设置。IN、LN 仅用于命名。
export function legacyParameter(ctx: GerberContext, body: string): void {
  const code = body.slice(0, 2);
  const value = body.slice(2);
  let neutral: boolean;
  switch (code) {
    case 'AS': // §8.1.2
      neutral = value === 'AXBY';
      break;
    case 'IN': // §8.1.3
    case 'LN': // §8.1.6
      neutral = true;
      break;
    case 'IP': // §8.1.4
      neutral = value === 'POS';
      break;
    case 'IR': // §8.1.5
      neutral = value === '0';
      break;
    case 'MI': // §8.1.7
      neutral = /^(?:A0)?(?:B0)?$/.test(value);
      break;
    case 'OF': // §8.1.8
    case 'SF': {
      // §8.1.9
      const match = /^(?:A([^B]+))?(?:B(.+))?$/.exec(value);
      // 直接核对十进制写法，避免将极小偏移或接近 1 的缩放误舍入为默认值。
      const standard = code === 'OF' ? /^[+-]?(?:0+(?:\.0*)?|\.0+)$/ : /^\+?0*1(?:\.0*)?$/;
      neutral = !!match && match.slice(1).every((v) => v === undefined || standard.test(v));
      break;
    }
    default:
      return ctx.fail('UNKNOWN', '无法识别的扩展命令');
  }
  if (!neutral) ctx.fail('IMAGE_TRANSFORM', '不支持非默认或非法的旧式图像参数 ' + code);
  ctx.warn('OLD_' + code, '使用已弃用的 ' + code + ' 命令');
}
