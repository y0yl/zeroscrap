/** Gerber Layer Format 2026.05 §4.3–4.5、§8.2.2、§8.2.4–6。 */
import type { GerberHole, GerberPrimitive, GerberShape } from '../model/gerber-aperture.ts';
import { decimal, type GerberContext } from './gerber-common.ts';

type Standard = Exclude<GerberShape, { kind: 'macro' }>;
const standardNames = new Set(['C', 'R', 'O', 'P']);
const maxInt = 2_147_483_647;

function finite(ctx: GerberContext, value: number): number {
  if (!Number.isFinite(value)) ctx.fail('APERTURE_NUMBER', '光圈参数或计算结果超出数值范围');
  return value;
}

function checkVertices(ctx: GerberContext, vertices: number): number {
  // §4.4.5、§4.5.1.7
  if (!Number.isInteger(vertices) || vertices < 3 || vertices > 12)
    ctx.fail('POLYGON', '正多边形顶点数应为 3 至 12 的整数');
  return vertices;
}

// §4.4.5–6 三角形内切圆直径恰好为外径的一半。cos(π/3) 略大于 0.5。
function inscribedDiameter(shape: Extract<Standard, { kind: 'P' }>): number {
  return shape.diameter * (shape.vertices === 3 ? 0.5 : Math.cos(Math.PI / shape.vertices));
}

// §4.4.6、§8.2.2 检查居中孔的包容关系，全部用直径和全宽，免去除以 2。
function fits(shape: Standard, hole: GerberHole): boolean {
  if (hole.kind === 'circle') {
    switch (shape.kind) {
      case 'C':
        return hole.diameter < shape.diameter;
      case 'P':
        return hole.diameter < inscribedDiameter(shape);
      default:
        return hole.diameter < Math.min(shape.width, shape.height);
    }
  }
  const { width, height } = hole;
  switch (shape.kind) {
    case 'C':
      return Math.hypot(width, height) < shape.diameter;
    case 'R':
      return width < shape.width && height < shape.height;
    case 'O': {
      // 以长轴中线为中心的胶囊，检查矩形角到中线段的距离。
      const d = Math.min(shape.width, shape.height);
      return (
        Math.hypot(
          Math.max(0, width - (shape.width - d)),
          Math.max(0, height - (shape.height - d)),
        ) < d
      );
    }
    case 'P': {
      // §8.2.2 旧式矩形孔保持轴对齐，沿旋转后各边法线投影。
      const acrossFlats = inscribedDiameter(shape);
      for (let i = 0; i < shape.vertices; i++) {
        const angle =
          ((shape.rotation % 360) * Math.PI) / 180 + ((2 * i + 1) * Math.PI) / shape.vertices;
        if (width * Math.abs(Math.cos(angle)) + height * Math.abs(Math.sin(angle)) >= acrossFlats)
          return false;
      }
      return true;
    }
  }
}

function standard(ctx: GerberContext, name: string, params: string, nmPerUnit: number): Standard {
  const fields = params.split('X', 6);
  // §8.2.2 文字语法以 Y 分隔矩形孔尺寸，示例用 X；Y 仅可分隔最后两项。
  const y = fields.at(-1)!.includes('Y');
  if (y) fields.push(...fields.pop()!.split('Y', 3));
  const p = fields.map((field) => decimal(ctx, field));
  function length(i: number): number {
    const value = p[i];
    // §4.3.3 标准模板只有 C 外径允许 0。
    if (value === undefined || value < 0 || (value === 0 && !(name === 'C' && i === 0)))
      return ctx.fail('APERTURE_SIZE', '光圈缺少尺寸或尺寸非法');
    return finite(ctx, value * nmPerUnit);
  }

  let shape: Standard;
  let base: number;
  switch (name) {
    case 'C': // §4.4.2
      shape = { kind: 'C', diameter: length(0) };
      base = 1;
      break;
    case 'R': // §4.4.3
    case 'O': // §4.4.4
      shape = { kind: name, width: length(0), height: length(1) };
      base = 2;
      break;
    default: // §4.4.5 P 须先给旋转角才能带孔。
      shape = {
        kind: 'P',
        diameter: length(0),
        vertices: checkVertices(ctx, p[1]!),
        rotation: p[2] ?? 0,
      };
      base = 3;
  }
  const extras = p.length - base;
  if (extras > 2 || (y && (extras !== 2 || params.indexOf('Y') !== params.lastIndexOf('Y'))))
    ctx.fail('APERTURE_PARAMS', '标准光圈参数数量或孔格式错误');
  if (extras === 1) shape.hole = { kind: 'circle', diameter: length(base) };
  if (extras === 2) {
    ctx.warn('RECTANGULAR_HOLE', '使用已弃用的矩形孔');
    shape.hole = { kind: 'rectangle', width: length(base), height: length(base + 1) };
  }
  if (shape.hole && !fits(shape, shape.hole)) ctx.fail('APERTURE_HOLE', '孔必须完全位于光圈内部');
  return shape;
}

// §4.5.4 编译为后缀式；解析和求值都用显式栈，平坦的长算式不会递归。
const precedence = { '+': 1, '-': 1, x: 2, '/': 2, negate: 3 };
type Operator = keyof typeof precedence;
type Expression = (number | { variable: number } | Operator)[];
type Instruction =
  { variable: number; value: Expression } | { code: string; parameters: Expression[] };
interface Template {
  instructions: Instruction[];
  cost: number;
}

function variableId(ctx: GerberContext, text: string): number {
  // §3.4.1、§4.5.4
  const n = Number(text.slice(1));
  if (n < 1 || n > maxInt) ctx.fail('MACRO_VARIABLE', '宏变量编号须为正的 32 位有符号整数');
  return n;
}

function compile(ctx: GerberContext, source: string): Expression {
  const output: Expression = [];
  const ops: (Operator | '(')[] = [];
  const tokenizer = /\$\d+|\d+(?:\.\d*)?|\.\d+|./gs;
  let needValue = true;
  let depth = 0;
  for (const [token] of source.matchAll(tokenizer)) {
    ctx.charge(1);
    if (needValue) {
      // §4.5.4.2 一元符号优先于乘除，括号可嵌套。
      if (token === '(') {
        if (++depth > ctx.maxMacroDepth) ctx.fail('MACRO_DEPTH', '宏表达式括号嵌套超限');
        ops.push('(');
      } else if (token === '-' || token === '+') {
        if (token === '-') ops.push('negate');
      } else if (token.startsWith('$') && token.length > 1) {
        output.push({ variable: variableId(ctx, token) });
        needValue = false;
      } else if (/^[\d.]/.test(token)) {
        output.push(finite(ctx, Number(token)));
        needValue = false;
      } else return ctx.fail('MACRO_EXPRESSION', '宏表达式缺少操作数');
    } else if (token === ')') {
      if (--depth < 0) ctx.fail('MACRO_EXPRESSION', '宏表达式右括号多余');
      while (ops.at(-1) !== '(') output.push(ops.pop()! as Operator);
      ops.pop();
    } else if (token === '+' || token === '-' || token === 'x' || token === '/') {
      // §4.5.4.2 二元运算同级左结合，仅小写 x 表示乘法。
      let top = ops.at(-1);
      while (top && top !== '(' && precedence[top] >= precedence[token]) {
        output.push(top);
        ops.pop();
        top = ops.at(-1);
      }
      ops.push(token);
      needValue = true;
    } else return ctx.fail('MACRO_EXPRESSION', '宏表达式运算符错误');
  }
  if (needValue || depth !== 0) ctx.fail('MACRO_EXPRESSION', '宏表达式不完整或括号未闭合');
  while (ops.length) output.push(ops.pop()! as Operator);
  return output;
}

function evaluate(ctx: GerberContext, expr: Expression, variables: Map<number, number>): number {
  const stack: number[] = [];
  for (const item of expr) {
    // §4.5.4.1–2 AD 缺省的变量取 0。
    if (typeof item === 'number') stack.push(item);
    else if (typeof item === 'object') stack.push(variables.get(item.variable) ?? 0);
    else if (item === 'negate') stack.push(-stack.pop()!);
    else {
      const right = stack.pop()!;
      const left = stack.pop()!;
      switch (item) {
        case '+':
          stack.push(finite(ctx, left + right));
          break;
        case '-':
          stack.push(finite(ctx, left - right));
          break;
        case 'x':
          stack.push(finite(ctx, left * right));
          break;
        case '/':
          if (right === 0) ctx.fail('MACRO_DIVISION', '宏表达式除数不能为零');
          stack.push(finite(ctx, left / right));
          break;
      }
    }
  }
  return stack[0]!;
}

// §4.5.1 先校验图元代码和字段数，即使没有 AD 调用也不能漏掉语法错误。
function checkPrimitive(ctx: GerberContext, code: string, count: number): void {
  let expected: number;
  switch (code) {
    case '1':
      expected = count === 4 ? 4 : 5;
      break; // §4.5.1.3
    case '2': // §8.2.4
    case '20':
      expected = 7;
      break; // §4.5.1.4
    case '21': // §4.5.1.5
    case '22': // §8.2.5
    case '5': // §4.5.1.7
    case '7':
      expected = 6;
      break; // §4.5.1.8
    case '4': // §4.5.1.6 n+1 对点，最多 5000 个顶点。
      expected = count >= 11 && count <= 10005 && count % 2 === 1 ? count : -1;
      break;
    case '6':
      expected = 9;
      break; // §8.2.6
    default:
      return ctx.fail('MACRO_PRIMITIVE', '无法识别的宏图元代码');
  }
  if (count !== expected) ctx.fail('MACRO_PARAMS', '宏图元参数数量不符');
  if (code === '2' || code === '22' || code === '6')
    ctx.warn('MACRO_LEGACY_' + code, '已弃用的宏图元 ' + code);
}

// §4.5.1.6、§4.14 仅吸收浮点表达式的舍入误差，不把宏坐标吸附到整纳米。
function sameCoordinate(a: number, b: number): boolean {
  return Math.abs(a - b) <= 4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b));
}

function primitive(ctx: GerberContext, code: string, p: number[], unit: number): GerberPrimitive {
  const nm = (i: number) => finite(ctx, p[i]! * unit);
  const point = (i: number) => ({ x: nm(i), y: nm(i + 1) });
  function size(i: number): number {
    if (p[i]! < 0) ctx.fail('MACRO_SIZE', '宏图元尺寸不能为负数');
    return nm(i);
  }
  // §4.5.2–3 摩尔纹和热焊盘始终曝光，圆允许省略末尾的旋转角。
  const alwaysOn = code === '6' || code === '7';
  if (!alwaysOn && p[0] !== 0 && p[0] !== 1) ctx.fail('MACRO_EXPOSURE', '曝光值只能是 0 或 1');
  const exposure = alwaysOn || p[0] === 1;
  const rotation = code === '1' && p.length === 4 ? 0 : p.at(-1)!;
  switch (code) {
    case '1': // §4.5.1.3
      return { kind: 'circle', exposure, rotation, center: point(2), diameter: size(1) };
    case '2': // §8.2.4
    case '20': // §4.5.1.4
      return { kind: 'vector', exposure, rotation, width: size(1), start: point(2), end: point(4) };
    case '21': // §4.5.1.5
    case '22': {
      // §8.2.5 在未旋转的局部坐标系里将左下角换算成中心。
      const width = size(1),
        height = size(2);
      const center = point(3);
      if (code === '22') {
        center.x = finite(ctx, center.x + width / 2);
        center.y = finite(ctx, center.y + height / 2);
      }
      return { kind: 'center', exposure, rotation, width, height, center };
    }
    case '4': {
      // §4.5.1.6、§4.10.3
      if (p[1] !== (p.length - 5) / 2) ctx.fail('MACRO_OUTLINE', '宏轮廓顶点数与坐标不符');
      const start = point(2);
      const points = [start];
      let prev = start;
      let area = 0;
      for (let i = 4; i < p.length - 1; i += 2) {
        let next = point(i);
        if (i === p.length - 3) {
          if (!sameCoordinate(next.x, start.x) || !sameCoordinate(next.y, start.y))
            ctx.fail('MACRO_OUTLINE', '宏轮廓未闭合');
          next = start;
        }
        if (sameCoordinate(prev.x, next.x) && sameCoordinate(prev.y, next.y))
          ctx.fail('MACRO_OUTLINE', '宏轮廓含零长边');
        area += (prev.x - start.x) * (next.y - start.y) - (next.x - start.x) * (prev.y - start.y);
        points.push(next);
        prev = next;
      }
      if (finite(ctx, area) === 0) ctx.fail('MACRO_OUTLINE', '宏轮廓面积为零');
      return { kind: 'outline', exposure, rotation, points };
    }
    case '5': // §4.5.1.7
      return {
        kind: 'polygon',
        exposure,
        rotation,
        vertices: checkVertices(ctx, p[1]!),
        center: point(2),
        diameter: size(4),
      };
    case '7': {
      // §4.5.1.8
      const outerDiameter = size(2),
        innerDiameter = size(3),
        gap = size(4);
      if (outerDiameter <= innerDiameter || gap >= outerDiameter / 2)
        ctx.fail('MACRO_THERMAL', '热焊盘要求外径大于内径且间隙小于外半径');
      return {
        kind: 'thermal',
        exposure,
        rotation,
        center: point(0),
        outerDiameter,
        innerDiameter,
        gap,
      };
    }
    case '6': {
      // §8.2.6
      const maxRings = p[5]!;
      if (!Number.isInteger(maxRings) || maxRings < 0 || maxRings > maxInt)
        ctx.fail('MACRO_MOIRE', '摩尔纹圈数必须为非负的 32 位有符号整数');
      return {
        kind: 'moire',
        exposure,
        rotation,
        center: point(0),
        outerDiameter: size(2),
        ringThickness: size(3),
        gap: size(4),
        maxRings,
        crosshairThickness: size(6),
        crosshairLength: size(7),
      };
    }
    default:
      return ctx.fail('MACRO_PRIMITIVE', '无法识别的宏图元代码');
  }
}

export class GerberTemplates {
  private readonly ctx: GerberContext;
  private readonly templates = new Map<string, Template>();

  constructor(ctx: GerberContext) {
    this.ctx = ctx;
  }

  define(body: string): void {
    const ctx = this.ctx;
    // §3.4.5、§4.5 模板名区分大小写，标准模板与 AM 共用名称空间。
    const [name, ...words] = body.slice(2).split('*');
    if (!name || !/^[_a-zA-Z$][_a-zA-Z0-9]*$/.test(name))
      return ctx.fail('MACRO_NAME', '宏名称不合法');
    if (standardNames.has(name) || this.templates.has(name))
      ctx.fail('MACRO_NAME', '宏名称已被占用');
    if (!words.length) ctx.fail('MACRO_BODY', '宏定义缺少内容');
    const assigned = new Set<number>();
    const instructions: Instruction[] = [];
    let cost = 0;
    function expression(text: string): Expression {
      const program = compile(ctx, text);
      cost += program.length;
      return program;
    }
    for (const word of words) {
      ctx.charge(1);
      if (word === '0' || word.startsWith('0 ')) continue; // §4.5.1.2 注释不生成图元。
      if (word.startsWith('$')) {
        // §4.5.4.2
        const lhs = /^(\$\d+)=/.exec(word);
        if (!lhs) return ctx.fail('MACRO_VARIABLE', '宏赋值语法错误');
        const variable = variableId(ctx, lhs[1]!);
        if (assigned.has(variable)) ctx.fail('MACRO_VARIABLE', '宏变量不能重复赋值');
        assigned.add(variable);
        instructions.push({ variable, value: expression(word.slice(lhs[0].length)) });
      } else {
        // §4.5.1
        const [code, ...fields] = word.split(',', 10007);
        checkPrimitive(ctx, code!, fields.length);
        instructions.push({ code: code!, parameters: fields.map(expression) });
      }
    }
    this.templates.set(name, { instructions, cost: cost + instructions.length });
  }

  instantiate(template: string, params: string | undefined, nmPerUnit: number): GerberShape {
    const ctx = this.ctx;
    if (standardNames.has(template)) return standard(ctx, template, params ?? '', nmPerUnit); // §4.4
    // §4.3、§4.5.4 每次 AD 都使用独立变量表，运算在文件单位下进行。
    const macro = this.templates.get(template);
    if (!macro) return ctx.fail('MACRO_UNDEFINED', '引用了未定义的光圈模板');
    ctx.charge(macro.cost);
    const variables = new Map<number, number>();
    if (params !== undefined) {
      let index = 0;
      for (const field of params.split('X')) {
        ctx.charge(1);
        variables.set(++index, decimal(ctx, field));
      }
    }
    const run = (expr: Expression) => evaluate(ctx, expr, variables);
    const primitives: GerberPrimitive[] = [];
    for (const instruction of macro.instructions) {
      if ('variable' in instruction) {
        // §4.5.4.2
        if (variables.has(instruction.variable))
          ctx.fail('MACRO_VARIABLE', '宏赋值不能重定义 AD 已提供的参数');
        variables.set(instruction.variable, run(instruction.value));
      } else {
        // §4.5.1–3
        primitives.push(
          primitive(ctx, instruction.code, instruction.parameters.map(run), nmPerUnit),
        );
      }
    }
    return { kind: 'macro', name: template, primitives };
  }
}
