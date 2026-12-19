/** XNC Format Specification 2021.11；标为「非 XNC」的分支兼容 Excellon。 */
import { ParseError } from '../errors.ts';
import type {
  DrillHole,
  DrillPoint,
  DrillRoute,
  DrillSegment,
  DrillSlot,
  DrillTool,
  DrillWarning,
  ExcellonFile,
  ExcellonOptions,
} from '../model/excellon.ts';
import { drillEvidence } from './excellon-evidence.ts';

// §2.6、§3.4。十进制按有理数换算到纳米，只在最后舍入（半纳米远离零）。
// 进入 BigInt 前限制字长，避免不可信输入造成任意精度大数运算。
function nanometres(value: string, unit: ExcellonFile['unit']): number {
  if (value.length > 64 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return NaN;
  const dot = value.indexOf('.');
  const scale = 10n ** BigInt(dot < 0 ? 0 : value.length - dot - 1);
  const magnitude = BigInt(value.replace(/^[+-]/, '').replace('.', ''));
  const nm = (magnitude * (unit === 'METRIC' ? 1_000_000n : 25_400_000n) + scale / 2n) / scale;
  return Number(value.startsWith('-') ? -nm : nm);
}

// §3.13–3.14。A 为半径，取不超过半圆的解。逆时针圆心在有向弦的左侧。
// 用整数比较弦长与直径，避免半圆附近浮点相消造成假弧或拒绝合法的半圆。
function arcCenter(
  start: DrillPoint,
  end: DrillPoint,
  radiusNm: number,
  clockwise: boolean,
): DrillPoint | null {
  const dx = BigInt(end.xNm) - BigInt(start.xNm);
  const dy = BigInt(end.yNm) - BigInt(start.yNm);
  const chord2 = dx * dx + dy * dy;
  const height2 = 4n * BigInt(radiusNm) ** 2n - chord2;
  if (radiusNm <= 0 || chord2 === 0n || height2 < 0n) return null;
  const offset = (clockwise ? -0.5 : 0.5) * Math.sqrt(Number(height2) / Number(chord2));
  const xNm = Math.round((start.xNm + end.xNm) / 2 - Number(dy) * offset);
  const yNm = Math.round((start.yNm + end.yNm) / 2 + Number(dx) * offset);
  return Number.isSafeInteger(xNm) && Number.isSafeInteger(yNm)
    ? { xNm: xNm || 0, yNm: yNm || 0 }
    : null;
}

class ExcellonReader {
  private readonly fileName: string;
  private readonly decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  private line = 1;
  private readonly diagnostics = new Map<string, DrillWarning>();
  private readonly comments: { line: number; raw: string }[] = [];
  // §2.4、§2.10。初始无当前点、无刀具，铣削路径仅在落刀期间存在。
  private phase: 'start' | 'header' | 'body' | 'done' = 'start';
  private unit: ExcellonFile['unit'] | null = null;
  private hasUnitLine = false;
  private format: string | null;
  private zeroSuppression: ExcellonFile['zeroSuppression'];
  private readonly tools = new Map<number, DrillTool>();
  private readonly pending = new Map<number, { line: number; diameter: string }>();
  private selected: number | null = null;
  private point: DrillPoint | null = null;
  private mode: 'drill' | 'rout' | null = null;
  private path: Omit<DrillRoute, 'endLine'> | null = null;
  private readonly holes: DrillHole[] = [];
  private readonly slots: DrillSlot[] = [];
  private readonly routes: DrillRoute[] = [];

  constructor(fileName: string, options: ExcellonOptions) {
    this.fileName = fileName;
    this.format = options.format ?? null;
    this.zeroSuppression = options.zeroSuppression ?? null;
    // 非 XNC：调用方提供的零保留方式也必须明确，不能把未知值当作 TZ。
    if (
      this.zeroSuppression !== null &&
      this.zeroSuppression !== 'LZ' &&
      this.zeroSuppression !== 'TZ'
    )
      this.fail('INVALID_FORMAT', '零保留方式必须是 LZ 或 TZ');
    if (this.format !== null) this.checkFormat(this.format);
  }

  private fail(code: string, reason: string, line = this.line): never {
    throw new ParseError({
      file: this.fileName,
      line,
      code: 'EXCELLON_' + code,
      reason,
    });
  }

  private extension(code: string, reason: string) {
    const previous = this.diagnostics.get(code);
    if (previous) previous.count++;
    else
      this.diagnostics.set(code, {
        file: this.fileName,
        line: this.line,
        code: 'EXCELLON_' + code,
        reason: '非 XNC，' + reason,
        count: 1,
      });
  }

  // §2.2。一条命令一行。接受 LF、CRLF 和 CR。
  read(bytes: Uint8Array): ExcellonFile {
    // 非 XNC：只在整个文件的起始位置跳过一次 BOM，禁止解码器逐行吞掉 BOM。
    let start = 0;
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      start = 3;
      this.extension('UTF8_BOM', '文件以 UTF-8 BOM 开头');
    }
    while (start < bytes.length) {
      let end = start;
      while (end < bytes.length && bytes[end] !== 10 && bytes[end] !== 13) {
        // §3.1 注释最多 255 字符；此上限也足以容纳支持的所有扩展命令。
        if (end - start >= 4096) this.fail('LINE_TOO_LONG', '单行超过 4096 字节');
        end++;
      }
      const text = this.decodeLine(bytes.subarray(start, end));
      if (text) this.command(text);
      start = end + (bytes[end] === 13 && bytes[end + 1] === 10 ? 2 : 1);
      if (start < bytes.length) this.line++;
    }

    // §2.10、§3.2、§3.5、§3.15。允许空刀具表和空正文，仍需完整的文件结构。
    if (this.phase === 'start') this.fail('MISSING_M48', '文件缺少 M48 头部');
    if (this.phase === 'header') this.fail('UNTERMINATED_HEADER', '头部未以 % 结束');
    if (this.path) this.fail('TOOL_STATE', '文件截断，落刀后缺少 M16');
    if (this.phase !== 'done') this.fail('MISSING_M30', '文件截断，缺少 M30 结束命令');
    if (!this.unit) this.missingUnit();
    const { warnings, ...metadata } = drillEvidence(this.fileName, this.comments);
    return {
      fileName: this.fileName,
      unit: this.unit,
      format: this.format,
      zeroSuppression: this.zeroSuppression,
      tools: [...this.tools.values()],
      holes: this.holes,
      slots: this.slots,
      routes: this.routes,
      ...metadata,
      warnings: [...this.diagnostics.values(), ...warnings],
    };
  }

  private decodeLine(bytes: Uint8Array): string {
    // §2.2、§3.1。非 XNC：仅命令行尾允许空格和制表符，不用 trimEnd 吞掉其他字符。
    const comment = bytes[0] === 0x3b;
    let end = bytes.length;
    if (!comment) {
      while (end > 0 && (bytes[end - 1] === 32 || bytes[end - 1] === 9)) end--;
      if (end !== bytes.length) this.extension('TRAILING_WHITESPACE', '忽略命令行末的空格或制表符');
    }
    // §2.2。解码后检查控制字符，避免把合法的 UTF-8 续字节当作控制字符。
    const text = this.decoder.decode(end === bytes.length ? bytes : bytes.subarray(0, end));
    if (/\p{Cc}/u.test(text)) this.fail('INVALID_CHARACTER', '不允许控制字符');
    // 非 XNC：按注释行计数，UTF-8 非法序列由 TextDecoder 替换为 U+FFFD。
    if (/[^\x20-\x7e]/.test(text)) {
      if (!comment) this.fail('INVALID_CHARACTER', '命令行只允许可打印 ASCII 字符');
      this.extension('UTF8_COMMENT', '含非 ASCII 字符的注释按 UTF-8 解码，非法字节用替换字符表示');
    }
    return text;
  }

  private command(text: string) {
    // §3.15、§3.1、§4.1。注释可在 M48 之前，但 M30 必须是最后一条命令。
    if (this.phase === 'done') this.fail('AFTER_M30', 'M30 之后仍有数据');
    if (text.startsWith(';')) {
      if (text.length > 256 || text.includes(';', 1))
        this.extension('COMMENT', '注释超长或包含额外的分号');
      this.comments.push({ line: this.line, raw: text });
      return;
    }
    // §3.2、§3.5。
    if (this.phase === 'start') {
      if (text !== 'M48') this.fail('MISSING_M48', '首条命令必须是 M48');
      this.phase = 'header';
      return;
    }
    if (text === 'M48') this.fail('DUPLICATE_M48', '重复的 M48 头部');
    if (this.phase === 'header' && text === '%') {
      this.phase = 'body';
      return;
    }
    if (this.phase === 'header' && text === 'M30')
      this.fail('UNTERMINATED_HEADER', 'M30 之前头部未以 % 结束');

    // 非 XNC，增量、重复和阵列均会改变孔位或孔数，禁止跳过。
    if (text.startsWith('G91') || text === 'ICI,ON') this.fail('INCREMENTAL', '不支持增量坐标');
    if (/^(?:R|M2[5678])/.test(text)) this.fail('REPEAT', '不支持重复钻孔或阵列命令');
    if (this.setting(text)) return;
    // §3.4、§3.8，声明只能在头部，选刀只能在正文。
    if (text.startsWith('T')) return this.tool(text);
    if (this.phase === 'header') this.fail('HEADER_COMMAND', '无法识别的头部命令或缺少 % 结束符');

    // §3.15。未收刀时不能结束程序。
    if (text === 'M30') {
      this.requireUp();
      this.phase = 'done';
      return;
    }
    // §3.7、§3.10–3.14。
    if (text === 'M15' || text === 'M16' || /^G0[0-3]/.test(text)) return this.rout(text);
    // §3.9 或非 XNC G85。
    if (/^(?:X|Y|G85)/.test(text)) return this.drill(text);
    this.fail('UNKNOWN_COMMAND', '未知的钻孔命令“' + text.slice(0, 40) + '”');
  }

  private setting(text: string): boolean {
    // §3.3。非 XNC：单位后可附零保留方式和定点格式。
    if (this.phase === 'header' && /^(METRIC|INCH)/.test(text)) {
      const match = /^(METRIC|INCH)(?:,(LZ|TZ))?(?:,(0+\.0+))?$/.exec(text);
      if (!match) this.fail('INVALID_FORMAT', '非法的单位、零保留方式或坐标格式');
      const unit = match[1] === 'INCH' ? 'INCH' : 'METRIC';
      if (this.hasUnitLine) this.fail('DUPLICATE_UNIT', '重复声明文件单位');
      if (this.pending.size) this.missingUnit();
      this.hasUnitLine = true;
      this.setUnit(unit);
      if (match[2] === 'LZ' || match[2] === 'TZ') this.zeroSuppression = match[2];
      if (match[3]) {
        this.checkFormat(match[3]);
        this.format = match[3];
      }
      if (match[2] || match[3]) this.extension('FORMAT', '单位行附带定点坐标参数');
      return true;
    }
    // 非 XNC：M71、M72 可代替或重申单位，绝不在文件中途换算为另一单位。
    if (text === 'M71' || text === 'M72') {
      this.setUnit(text === 'M71' ? 'METRIC' : 'INCH');
      this.extension('UNIT_COMMAND', '使用 M71/M72 声明单位');
      return true;
    }
    // 非 XNC：绝对坐标与格式 2，可出现在头部或正文。
    if (text === 'G90' || text === 'FMAT,2') {
      this.extension(
        text === 'G90' ? 'G90' : 'FMAT',
        '显式声明' + (text === 'G90' ? '绝对坐标' : 'FMAT 格式 2'),
      );
      return true;
    }
    // §3.6，非 XNC：允许 G05 提前到头部。
    if (text === 'G05') {
      this.requireUp();
      if (this.phase === 'header') this.extension('HEADER_G05', '在头部声明钻孔模式');
      this.mode = 'drill';
      return true;
    }
    return false;
  }

  private missingUnit(): never {
    // §3.3–3.4。缺失单位时定位到第一把无法解释孔径的刀具。
    const first = this.pending.values().next().value;
    this.fail(
      'MISSING_UNIT',
      first ? '刀具缺少单位，须先声明 METRIC/INCH 或提供 M71/M72' : '未声明钻孔文件单位',
      first?.line,
    );
  }

  private setUnit(unit: ExcellonFile['unit']) {
    // §3.3。非 XNC：允许 M71/M72 在正文首次定位前才出现，刀具按同一单位一次换算。
    if (this.unit && this.unit !== unit) this.fail('UNIT_CONFLICT', '同一文件的公英制声明矛盾');
    this.unit = unit;
    for (const [tool, { diameter, line }] of this.pending)
      this.defineTool(tool, diameter, line, unit);
    this.pending.clear();
  }

  private defineTool(tool: number, diameter: string, line: number, unit: ExcellonFile['unit']) {
    // §3.4。迟到的单位也不能改变刀具声明行号。
    const diameterNm = nanometres(diameter, unit);
    if (!Number.isSafeInteger(diameterNm) || diameterNm <= 0)
      this.fail('INVALID_DIAMETER', '刀具孔径必须为可表示的正数', line);
    this.tools.set(tool, { tool, diameterNm, line });
  }

  private tool(text: string) {
    this.requireUp();
    const definition = this.phase === 'header';
    const match = (definition ? /^T(\d{1,2})C(.+)$/ : /^T(\d{1,2})$/).exec(text);
    if (!match?.[1] || Number(match[1]) === 0)
      this.fail('INVALID_TOOL', '刀具号应为 1 到 99，头部声明须指定 C 孔径');
    const tool = Number(match[1]);
    // §3.4。非 XNC：允许声明 T1，按同一编号检查 T01 重定义。C 始终为实际单位数值。
    if (definition) {
      if (match[1].length === 1) this.extension('SHORT_TOOL', '使用一位刀具号声明');
      if (this.tools.has(tool) || this.pending.has(tool))
        this.fail('DUPLICATE_TOOL', '刀具 T' + tool + ' 重复定义');
      if (this.unit) this.defineTool(tool, match[2]!, this.line, this.unit);
      else this.pending.set(tool, { diameter: match[2]!, line: this.line });
      return;
    }
    // §3.8。选刀允许 1–2 位编号，不改变当前点。
    if (!this.tools.has(tool) && !this.pending.has(tool))
      this.fail('UNDEFINED_TOOL', '选择了未定义的刀具 T' + tool);
    this.selected = tool;
  }

  private checkFormat(format: string) {
    // 非 XNC：整数位与小数位都必须明确，限制补零和后续数值转换的长度。
    if (typeof format !== 'string' || format.length > 63 || !/^0+\.0+$/.test(format))
      this.fail('INVALID_FORMAT', '定点格式应为 0000.00000 这样的零位串，最多 62 位');
  }

  private coordinate(value: string): number {
    if (!this.unit) this.missingUnit();
    // §2.6，有小数点时优先；非 XNC：无小数点的坐标必须有明确格式。
    if (!value.includes('.')) {
      if (!/^[+-]?\d+$/.test(value)) this.fail('INVALID_NUMBER', '坐标必须包含数字');
      if (!this.format)
        this.fail('MISSING_FORMAT', '无小数点的坐标缺少定点格式，请在文件或 options.format 中指定');
      const width = this.format.length - 1;
      const dot = this.format.indexOf('.');
      const sign = value.startsWith('-') ? '-' : '';
      let digits = value.replace(/^[+-]/, '');
      if (digits.length > width) this.fail('INVALID_NUMBER', '坐标位数超过定点格式宽度');
      if (!this.zeroSuppression && digits.length !== width && /[1-9]/.test(digits)) {
        this.fail('MISSING_ZERO_MODE', '定点坐标不足全宽，需指定 LZ 或 TZ');
      }
      // 非 XNC，LZ 保留前导零，右补零；TZ 保留尾随零，左补零。
      digits =
        this.zeroSuppression === 'LZ' ? digits.padEnd(width, '0') : digits.padStart(width, '0');
      value = sign + digits.slice(0, dot) + '.' + digits.slice(dot);
      this.extension('FIXED_POINT', '读取无小数点的定点坐标');
    }
    const nm = nanometres(value, this.unit);
    if (!Number.isSafeInteger(nm))
      this.fail('INVALID_NUMBER', '坐标或半径不是合法数值，或超出安全纳米范围');
    return nm;
  }

  private position(text: string, previous: DrillPoint | null): DrillPoint {
    // §2.6、§3.7、§3.9、§3.12–3.14。非 XNC：省略的轴沿用当前点，不能假定原点。
    const match = /^(?:X([+\d.-]+))?(?:Y([+\d.-]+))?$/.exec(text);
    if (!match || !text) this.fail('INVALID_NUMBER', '缺少坐标或坐标字段不合法');
    if (!match[1] || !match[2]) {
      if (!previous) this.fail('MISSING_AXIS', '首个坐标缺少 X 或 Y，无法继承');
      this.extension('MODAL', '坐标省略一个轴');
    }
    return {
      xNm: match[1] ? this.coordinate(match[1]) : previous!.xNm,
      yNm: match[2] ? this.coordinate(match[2]) : previous!.yNm,
    };
  }

  private requireUp() {
    // §2.10、§3.10–3.11。快速定位、换刀、换模式或结束前必须完成路径。
    if (this.path) this.fail('TOOL_STATE', '刀具已落下，需先用 M16 抬刀');
  }

  private operation(): DrillTool {
    // §3.8。
    if (!this.selected) this.fail('NO_TOOL', '加工前尚未选择刀具');
    const tool = this.tools.get(this.selected) ?? this.missingUnit();
    return { ...tool, line: this.line };
  }

  private drill(text: string) {
    // §3.6、§3.9、§3.12。非 XNC：允许在文件开头省略 G05，铣削后仍须显式切换。
    if (this.mode === 'rout')
      this.fail('TOOL_STATE', '铣削模式不能直接钻孔，请先抬刀并用 G05 切换');
    if (!this.mode) {
      this.extension('IMPLICIT_DRILL', '首次钻孔前省略 G05');
      this.mode = 'drill';
    }
    const operation = this.operation();
    const separator = text.indexOf('G85');
    if (separator === -1) {
      this.point = this.position(text, this.point);
      this.holes.push({ ...operation, ...this.point });
      return;
    }
    // 非 XNC：G85 前后分别是槽的起止圆心，结束点成为新的当前点。
    this.extension('G85', '使用 G85 直槽');
    const start = separator ? this.position(text.slice(0, separator), this.point) : this.point;
    if (!start) this.fail('MISSING_AXIS', 'G85 缺少起点');
    const end = this.position(text.slice(separator + 3), start);
    this.slots.push({ ...operation, start, end });
    this.point = end;
  }

  private rout(text: string) {
    // §3.7。§2.10 和 §3.12 的示例选刀顺序不同，两者均允许，M15 时必须已选刀。
    if (text.startsWith('G00')) {
      this.requireUp();
      this.mode = 'rout';
      this.point = this.position(text.slice(3), this.point);
      return;
    }
    // §3.10–3.11。一个 M15/M16 区间对应一条完整路径。
    if (text === 'M15') {
      this.requireUp();
      if (this.mode !== 'rout' || !this.point) this.fail('TOOL_STATE', 'M15 落刀前必须用 G00 定位');
      this.path = { ...this.operation(), start: this.point, segments: [] };
      return;
    }
    if (!this.path || !this.point) this.fail('TOOL_STATE', '未用 M15 落刀就铣削或抬刀');
    if (text === 'M16') {
      this.routes.push({ ...this.path, endLine: this.line });
      this.path = null;
      return;
    }
    const start = this.point;
    let segment: DrillSegment;
    if (text.startsWith('G01')) {
      // §3.12。直线从当前点开始。
      const end = this.position(text.slice(3), start);
      segment = { ...this.operation(), kind: 'line', start, end };
    } else {
      // §3.13–3.14。G02 顺时针，G03 逆时针，每条指令都要给出 A。
      const clockwise = text.startsWith('G02');
      const a = text.indexOf('A');
      if (a < 0) this.fail('INVALID_ARC', 'G02/G03 需要 A 半径，不支持其他圆心写法');
      const end = this.position(text.slice(3, a), start);
      const radiusNm = this.coordinate(text.slice(a + 1));
      const center = arcCenter(start, end, radiusNm, clockwise);
      if (!center)
        this.fail('INVALID_ARC', '铣弧半径必须为正，弦长须大于零且不超过直径，圆心须在安全范围内');
      segment = { ...this.operation(), kind: 'arc', start, end, radiusNm, center, clockwise };
    }
    this.path.segments.push(segment);
    this.point = segment.end;
  }
}

export function parseExcellon(
  bytes: Uint8Array,
  fileName: string,
  options: ExcellonOptions = {},
): ExcellonFile {
  return new ExcellonReader(fileName, options).read(bytes);
}
