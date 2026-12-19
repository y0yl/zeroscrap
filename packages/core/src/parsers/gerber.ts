/** Gerber Layer Format Specification 2026.05。命令按顺序解释，不进行图像布尔运算。 */
import type {
  GerberAperture,
  GerberFile,
  GerberObject,
  GerberOptions,
  GerberPoint,
  GerberSegment,
  GerberTransform,
} from '../model/gerber.ts';
import { GerberTemplates } from './gerber-aperture.ts';
import { GerberAttributes } from './gerber-attributes.ts';
import { GerberStream } from './gerber-blocks.ts';
import { commands, decimal, GerberContext } from './gerber-common.ts';
import { GerberCoordinates, legacyParameter } from './gerber-coordinates.ts';
import { makeGerberArc, validateGerberContour } from './gerber-curves.ts';

export function parseGerber(
  bytes: Uint8Array,
  fileName: string,
  options: GerberOptions = {},
): GerberFile {
  return new GerberParser(fileName, options).parse(bytes);
}

class GerberParser {
  private readonly ctx: GerberContext;
  private readonly coordinates: GerberCoordinates;
  private readonly templates: GerberTemplates;
  private readonly metadata = new GerberAttributes();
  private readonly stream: GerberStream;
  private readonly apertures = new Map<number, GerberAperture>();
  private readonly reserved = new Set<number>();

  // §2.7 当前点、光圈和绘制模式均无初值。当前点保留在原始文件网格中。
  private gridPoint?: GerberPoint;
  private aperture?: GerberAperture;
  private plot?: 1 | 2 | 3;
  private quadrant?: 74 | 75;
  private modalPlot = false;
  private polarity: GerberObject['polarity'] = 'dark';
  private transform: GerberTransform = { mirror: 'N', rotation: 0, scale: 1 };
  private region?: { line: number; contours: GerberSegment[][] };
  private endLine?: number;

  constructor(file: string, options: GerberOptions) {
    this.ctx = new GerberContext(file, options);
    this.templates = new GerberTemplates(this.ctx);
    this.coordinates = new GerberCoordinates(this.ctx);
    this.stream = new GerberStream(this.ctx);
  }

  parse(bytes: Uint8Array): GerberFile {
    for (const { extended, body, invalidUtf8 } of commands(this.ctx, bytes)) {
      // §4.13
      if (this.endLine) this.ctx.fail('AFTER_END', '文件结束命令后仍有数据');
      if (extended) this.extended(body);
      else this.word(body, invalidUtf8);
    }
    if (!this.endLine) return this.ctx.fail('MISSING_END', '缺少 M02 结束命令，文件可能已截断');
    // §4.2 即使没有绘图也要求完整文件头，缺失时定位到结束命令。
    this.ctx.line = this.endLine;
    return {
      unit: this.coordinates.unit,
      format: this.coordinates.format,
      objects: this.stream.objects,
      apertures: this.apertures,
      attributes: this.metadata.log,
      comments: this.metadata.comments,
      warnings: [...this.ctx.warnings.values()],
    };
  }

  // §4.3.1、§4.11.2 先保留 AB 编号，避免嵌套 AB 或 AD 在定义完成前占用。
  private reserve(raw: string): number {
    const id = Number(raw);
    if (id < 10 || id > 2_147_483_647)
      this.ctx.fail('APERTURE_ID', '光圈编号必须在 10 至 2147483647 之间');
    if (this.reserved.has(id)) this.ctx.fail('DUPLICATE', '重复定义光圈 D' + raw);
    this.reserved.add(id);
    return id;
  }

  private extended(body: string): void {
    if (this.region) this.ctx.fail('REGION', '区域内不允许扩展命令');
    const code = body.slice(0, 2);
    const value = body.slice(2);
    switch (code) {
      case 'FS': // §4.2.2
      case 'MO': // §4.2.1
        if (this.stream.collecting) this.ctx.fail('BLOCK', 'AB 或 SR 内不能设置单位或坐标格式');
        if (code === 'FS') this.coordinates.setFormat(body);
        else this.coordinates.setUnit(value);
        return;
      case 'AM': // §4.5
        return this.templates.define(body);
      case 'AD': {
        // §4.3–5
        const match = /^D(\d+)(\.?[_a-zA-Z$][_a-zA-Z0-9]*)(?:,(.*))?$/.exec(value);
        if (!match) return this.ctx.fail('AD', 'AD 缺少光圈编号、模板名或参数格式非法');
        const id = this.reserve(match[1]!);
        const shape = this.templates.instantiate(match[2]!, match[3], this.coordinates.nmPerUnit);
        this.apertures.set(id, {
          ...shape,
          id,
          line: this.ctx.line,
          attributes: this.metadata.aperture.snapshot(this.ctx),
        });
        return;
      }
      case 'LP': // §4.9.2
        if (value !== 'D' && value !== 'C') this.ctx.fail('POLARITY', 'LP 极性只能为 D 或 C');
        this.polarity = value === 'D' ? 'dark' : 'clear';
        return;
      case 'LM': // §4.9.3
        if (value !== 'N' && value !== 'X' && value !== 'Y' && value !== 'XY')
          return this.ctx.fail('MIRROR', 'LM 镜像只能为 N、X、Y 或 XY');
        this.transform = { ...this.transform, mirror: value };
        return;
      case 'LR': // §4.9.4
        this.transform = { ...this.transform, rotation: decimal(this.ctx, value) };
        return;
      case 'LS': {
        // §4.9.5
        const scale = decimal(this.ctx, value);
        if (scale <= 0) this.ctx.fail('SCALE', 'LS 缩放系数必须大于零');
        this.transform = { ...this.transform, scale };
        return;
      }
      case 'AB': {
        // §4.11.2 结束后仅当前点变为未定义，不回滚图形状态。
        if (!value) {
          const block = this.stream.close(this.metadata.aperture.snapshot(this.ctx));
          this.apertures.set(block.id, block);
          this.gridPoint = undefined;
        } else {
          if (!/^D\d+$/.test(value)) this.ctx.fail('BLOCK', 'AB 必须指定光圈编号');
          this.stream.open(this.reserve(value.slice(1)));
        }
        return;
      }
      case 'SR': // §4.12、§8.3.4
        if (this.stream.step(body, this.coordinates)) this.gridPoint = undefined;
        return;
      case 'TF': // §5.2
      case 'TA': // §5.3
      case 'TO': // §5.4
      case 'TD': // §5.5
        return this.metadata.read(this.ctx, body);
      default: // §8.1
        return legacyParameter(this.ctx, body);
    }
  }

  // §8.3.3 容许 G1、g01、G001 等旧式命令码。字符串和名称大小写不变。
  private commandCode(letter: string, digits: string): number {
    const n = Number(digits);
    // §3.5 Dnn 光圈编号本身允许有前导零。
    if (
      letter !== letter.toUpperCase() ||
      (!(letter === 'D' && n >= 10) && digits !== String(n).padStart(2, '0'))
    )
      this.ctx.warn('OLD_STYLE', '使用了非标准大小写或位数的命令码');
    return n;
  }

  private word(body: string, invalidUtf8: boolean): void {
    // §3.3、§4.1 G04 后的数字也可以是注释正文。
    const prefix = /^([GgMm])(04|\d+)/.exec(body);
    if (!prefix) return this.operation(body);
    const code = this.commandCode(prefix[1]!, prefix[2]!);
    const rest = body.slice(prefix[0].length);
    if (prefix[1]!.toUpperCase() === 'M') {
      // §4.13、§8.1.1 M00 与 M02 等效，M01 无效果。
      if (this.region || this.stream.inBlock || rest || (code !== 0 && code !== 1 && code !== 2))
        this.ctx.fail('END', '未知 M 命令或在区域、光圈块中使用了 M 命令');
      if (code !== 2) this.ctx.warn('OLD_M0' + code, '使用已弃用的 M0' + code + ' 命令');
      if (code === 1) return;
      this.stream.finishRepeat(true);
      this.endLine = this.ctx.line;
      return;
    }
    // §4.10.2
    if (this.region && ![1, 2, 3, 37].includes(code))
      this.ctx.fail('REGION', '区域内不允许此 G 命令');
    if (rest && ![1, 2, 3, 4, 54, 55].includes(code)) this.ctx.fail('G_CODE', 'G 命令带有多余参数');
    switch (code) {
      case 1: // §4.7.1
      case 2: // §4.7.2
      case 3:
        this.plot = code;
        if (rest) {
          // §8.3.1 也兼容同块 D02 和 D03，先切换绘制模式，再执行操作。
          this.ctx.warn('COMBINED', '绘制模式与操作码写在同一块');
          this.operation(rest, code);
        } else if (this.region && !this.region.contours.length)
          this.ctx.fail('REGION', '区域须先用 D02 开始轮廓');
        return;
      case 4: // §4.1、§5.1.1
        return this.metadata.comment(this.ctx, rest, invalidUtf8);
      case 36: // §4.10.2
        this.region = { line: this.ctx.line, contours: [] };
        return;
      case 37:
        return this.endRegion();
      case 75: // §4.7.2
      case 74: // §8.1.10
        if (code === 74) this.ctx.warn('OLD_G74', '使用已弃用的 G74 单象限模式');
        this.quadrant = code;
        return;
      case 54: // §8.1.1
      case 55:
        this.ctx.warn('OLD_G' + code, '使用已弃用的 G' + code + ' 前缀');
        if (rest) this.operation(rest, code);
        return;
      case 70: // §8.1.1
      case 71:
        if (this.stream.collecting) this.ctx.fail('BLOCK', 'AB 或 SR 内不能设置单位');
        this.ctx.warn('OLD_G' + code, '使用已弃用的 G' + code + ' 单位命令');
        return this.coordinates.setUnit(code === 70 ? 'IN' : 'MM', true);
      case 90: // §8.1.1
        return this.ctx.warn('OLD_G90', '使用已弃用的 G90 绝对坐标命令');
      case 91: // §8.1.1
        return this.ctx.fail('INCREMENTAL', '不支持 G91 增量坐标');
      default:
        return this.ctx.fail('UNKNOWN', '无法识别的 G 命令');
    }
  }

  private info() {
    return {
      polarity: this.polarity,
      transform: this.transform,
      attributes: this.metadata.object.snapshot(this.ctx),
    };
  }

  private operation(body: string, prefix?: number): void {
    // §8.1.1 G55 可紧邻 D03，出现在坐标之后。
    const marker = body.indexOf('G55');
    if (marker > 0 && !prefix && /^D0*3$/.test(body.slice(marker + 3))) {
      this.ctx.warn('OLD_G55', '使用已弃用的 G55 前缀');
      body = body.slice(0, marker) + body.slice(marker + 3);
    }
    // §4.6、§4.8.1 坐标有固定顺序，I、J 只用于圆弧。
    const match =
      /^(?:X([+-]?\d+))?(?:Y([+-]?\d+))?(?:I([+-]?\d+))?(?:J([+-]?\d+))?(?:([Dd])(\d+))?$/.exec(
        body,
      );
    if (!match) return this.ctx.fail('UNKNOWN', '无法识别的命令或坐标格式错误');
    const [, x, y, i, j, d, digits] = match;
    const op = digits ? this.commandCode(d!, digits) : 1;
    if (op >= 10) {
      // §4.6、§8.3.2
      if (this.region || x || y || i || j || (prefix && prefix !== 54))
        this.ctx.fail('SELECT', '此处不能选择光圈');
      this.aperture = this.apertures.get(op) ?? this.ctx.fail('UNDEFINED', '选择了未定义的光圈');
      this.modalPlot = false;
      return;
    }
    if (op < 1 || op > 3 || prefix === 54 || (prefix === 55 && op !== 3))
      this.ctx.fail('OPERATION', '操作码或旧式前缀无效');
    if (!digits) {
      // §8.3.2 仅 D01 能延续。
      if (!this.modalPlot) this.ctx.fail('MODAL', '未处于 D01 模式，不能省略操作码');
      this.ctx.warn('MODAL', '使用已弃用的模态 D01 坐标');
    }
    this.modalPlot = op === 1;
    if ((i || j) && (op !== 1 || this.plot === 1)) this.ctx.fail('OFFSET', '非圆弧操作不能带 I、J');
    const start = this.gridPoint;
    const end = { x: this.coordinates.read(x, start?.x), y: this.coordinates.read(y, start?.y) };
    this.gridPoint = end;
    const grid = this.coordinates.gridNm;
    if (op === 2) {
      // §4.8.3、§4.10.2
      if (this.region) {
        const previous = this.region.contours.at(-1);
        if (previous) validateGerberContour(this.ctx, previous);
        this.region.contours.push([]);
      }
      return;
    }
    if (op === 3) {
      // §4.8.4、§4.11.1
      if (this.region) this.ctx.fail('REGION', '区域内不能执行 D03');
      const aperture = this.currentAperture();
      if (aperture.kind === 'block')
        this.stream.flash(
          aperture,
          { x: end.x * grid, y: end.y * grid },
          this.transform,
          this.polarity === 'clear',
          this.metadata.object.snapshot(this.ctx),
        );
      else
        this.stream.add({
          ...this.info(),
          kind: 'flash',
          aperture,
          line: this.ctx.line,
          position: this.stream.position(end, grid),
        });
      return;
    }
    // §4.8.2
    if (!start || !this.plot) return this.ctx.fail('PLOT', 'D01 缺少起点或未设置绘制模式');
    let segment: GerberSegment;
    if (this.plot === 1) segment = { kind: 'draw', line: this.ctx.line, start, end };
    else {
      // §4.7.2、§8.1.10
      if (!this.quadrant || !i || !j)
        return this.ctx.fail('ARC', '圆弧必须先指定 G75 或 G74，并同时给出 I、J');
      segment = makeGerberArc(
        this.ctx,
        start,
        end,
        this.coordinates.read(i),
        this.coordinates.read(j),
        this.plot === 2,
        this.quadrant === 74,
      );
      segment.center = this.stream.position(segment.center, grid);
    }
    segment.start = this.stream.position(start, grid);
    segment.end = this.stream.position(end, grid);
    if (this.region) {
      // §4.10.2–3 重复顶点不改变其余轮廓，移除并记录警告，仍检查闭合和面积。
      const contour = this.region.contours.at(-1);
      if (!contour) return this.ctx.fail('REGION', '区域须先用 D02 开始轮廓');
      if (
        start.x === end.x &&
        start.y === end.y &&
        (segment.kind === 'draw' || !segment.fullCircle)
      )
        return this.ctx.warn('ZERO_SEGMENT', '已忽略区域中的零长度段');
      this.ctx.consume('maxSegments');
      contour.push(segment);
      return;
    }
    // §2.3、§8.2.3 兼容实心矩形光圈。
    const aperture = this.currentAperture();
    if ((aperture.kind !== 'C' && aperture.kind !== 'R') || aperture.hole)
      this.ctx.fail('STROKE', 'D01 只允许使用实心圆或旧式实心矩形光圈');
    if (aperture.kind === 'R') this.ctx.warn('RECTANGLE_PLOT', '使用已弃用的矩形光圈绘制轨迹');
    this.stream.add({ ...segment, ...this.info(), aperture });
  }

  private currentAperture(): GerberAperture {
    return this.aperture ?? this.ctx.fail('APERTURE', '操作前没有选定当前光圈');
  }

  // §4.10.2、§5.3.1 每个 G36/G37 对产生一个区域，不依赖当前光圈。
  private endRegion(): void {
    const region = this.region;
    const last = region?.contours.at(-1);
    if (!region || !last) return this.ctx.fail('REGION', 'G37 缺少匹配的 G36 或区域没有轮廓');
    validateGerberContour(this.ctx, last);
    this.stream.add({
      ...region,
      ...this.info(),
      kind: 'region',
      aperture: null,
      apertureAttributes: this.metadata.aperture.snapshot(this.ctx),
    });
    this.region = undefined;
  }
}
