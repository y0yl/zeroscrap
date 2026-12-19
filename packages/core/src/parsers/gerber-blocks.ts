import type {
  GerberAperture,
  GerberAttribute,
  GerberObject,
  GerberPoint,
  GerberSegment,
  GerberTransform,
} from '../model/gerber.ts';
import { decimal, type GerberContext } from './gerber-common.ts';
import type { GerberCoordinates } from './gerber-coordinates.ts';
import { validateGerberContour } from './gerber-curves.ts';

interface Block {
  id: number;
  line: number;
  depth: number;
  objects: GerberObject[];
}

interface Repeat {
  x: number;
  y: number;
  i: number;
  j: number;
  objects: GerberObject[];
}

function reversed(mirror: GerberTransform['mirror']): boolean {
  return mirror === 'X' || mirror === 'Y';
}

// §4.9、§4.11 镜像穿过内层旋转时若改变手性，须将内层角度取反。
function compose(
  ctx: GerberContext,
  outer: GerberTransform,
  inner: GerberTransform,
): GerberTransform {
  const x = outer.mirror.includes('X') !== inner.mirror.includes('X');
  const y = outer.mirror.includes('Y') !== inner.mirror.includes('Y');
  const rotation = outer.rotation + (reversed(outer.mirror) ? -inner.rotation : inner.rotation);
  const scale = outer.scale * inner.scale;
  if (!Number.isFinite(rotation) || !Number.isFinite(scale) || scale <= 0)
    ctx.fail('TRANSFORM', '光圈块变换超出数值范围');
  return { mirror: x ? (y ? 'XY' : 'X') : y ? 'Y' : 'N', rotation, scale };
}

// §4.11、§4.12 复制的是对象，不重放命令。区域只变换轮廓一次。
function copy(
  ctx: GerberContext,
  object: GerberObject,
  offset: GerberPoint,
  reusable: boolean,
  transform?: GerberTransform,
  invert = false,
  blockFlash = object.blockFlash,
): GerberObject {
  const degrees = (transform?.rotation ?? 0) % 360;
  const angle = (degrees * Math.PI) / 180;
  const cos = degrees % 90 === 0 ? Math.round(Math.cos(angle)) : Math.cos(angle);
  const sin = degrees % 90 === 0 ? Math.round(Math.sin(angle)) : Math.sin(angle);
  const flipped = transform && reversed(transform.mirror);
  function point(source: GerberPoint): GerberPoint {
    const p = ctx.unrounded(source);
    const x = transform?.mirror.includes('X') ? -p.x : p.x;
    const y = transform?.mirror.includes('Y') ? -p.y : p.y;
    const k = transform?.scale ?? 1;
    return ctx.point(
      offset.x + k * (x * cos - y * sin),
      offset.y + k * (x * sin + y * cos),
      reusable,
    );
  }
  function segment(s: GerberSegment): GerberSegment {
    const start = point(s.start),
      end = point(s.end);
    if (s.kind === 'draw') return { kind: 'draw', line: s.line, start, end };
    const center = point(s.center);
    if (
      (center.x === start.x && center.y === start.y) ||
      (center.x === end.x && center.y === end.y) ||
      (!s.fullCircle &&
        start.x === end.x &&
        start.y === end.y &&
        (s.start.x !== s.end.x || s.start.y !== s.end.y))
    )
      ctx.fail('TRANSFORM', '块展开后圆弧在纳米网格上退化');
    return {
      kind: 'arc',
      line: s.line,
      start,
      end,
      center,
      clockwise: flipped ? !s.clockwise : s.clockwise,
      fullCircle: s.fullCircle,
    };
  }

  const info = {
    attributes: object.attributes,
    blockFlash,
    transform: transform ? compose(ctx, transform, object.transform) : object.transform,
    polarity: invert
      ? object.polarity === 'clear'
        ? ('dark' as const)
        : ('clear' as const)
      : object.polarity,
  };
  switch (object.kind) {
    case 'region':
      return {
        ...object,
        ...info,
        contours: object.contours.map((contour) => {
          ctx.consume('maxSegments', contour.length);
          const result = contour.map(segment);
          validateGerberContour(ctx, result, true);
          return result;
        }),
      };
    case 'flash':
      return { ...object, ...info, position: point(object.position) };
    case 'arc':
    case 'draw':
      return { ...segment(object), ...info, aperture: object.aperture };
  }
}

export class GerberStream {
  readonly objects: GerberObject[] = [];
  private readonly blocks: Block[] = [];
  private readonly depths = new Map<number, number>();
  private repeat?: Repeat;
  private identityLine?: number;
  private readonly ctx: GerberContext;
  constructor(ctx: GerberContext) {
    this.ctx = ctx;
  }

  get inBlock(): boolean {
    return this.blocks.length > 0;
  }

  get collecting(): boolean {
    return this.inBlock || !!this.repeat;
  }

  position(gridPoint: GerberPoint, gridNm: number): GerberPoint {
    return this.ctx.point(gridPoint.x * gridNm, gridPoint.y * gridNm, this.collecting);
  }

  private get destination(): GerberObject[] {
    return this.blocks.at(-1)?.objects ?? this.repeat?.objects ?? this.objects;
  }

  add(object: GerberObject): void {
    this.ctx.consume('maxObjects');
    this.destination.push(object);
  }

  // §4.11.2 仅在 AB 闭合后才可引用，嵌套定义与外层共用光圈表。
  open(id: number): void {
    if (this.blocks.length >= this.ctx.limits.maxBlockDepth)
      this.ctx.fail('LIMIT', 'AB 定义嵌套超过上限');
    this.blocks.push({ id, line: this.ctx.line, depth: 1, objects: [] });
  }

  close(attributes: readonly GerberAttribute[]): GerberAperture {
    const block = this.blocks.pop();
    if (!block) return this.ctx.fail('BLOCK', 'AB 结束命令没有对应的开始命令');
    const { id, line, objects, depth } = block;
    this.depths.set(id, depth);
    return { kind: 'block', id, line, objects, attributes };
  }

  // §4.11.1 定义里已经展开了所有子块。因此外层 LPC 只需逐个翻转极性。
  flash(
    block: GerberAperture & { kind: 'block' },
    offset: GerberPoint,
    transform: GerberTransform,
    invert: boolean,
    attributes: readonly GerberAttribute[],
  ): void {
    const parent = this.blocks.at(-1);
    if (parent) {
      parent.depth = Math.max(parent.depth, 1 + this.depths.get(block.id)!);
      if (parent.depth > this.ctx.limits.maxBlockDepth)
        this.ctx.fail('LIMIT', 'AB 引用深度超过上限');
    }
    this.ctx.consume('maxObjects', block.objects.length);
    const source = { id: block.id, line: this.ctx.line, attributes };
    for (const object of block.objects)
      this.destination.push(
        copy(this.ctx, object, offset, this.collecting, transform, invert, source),
      );
  }

  // §4.12、§8.3.4 返回是否刚结束一段 SR，调用者据此清空当前点。
  step(body: string, coordinates: GerberCoordinates): boolean {
    if (this.inBlock) this.ctx.fail('REPEAT', 'AB 内不能使用 SR');
    const existing = !!this.repeat;
    if (body === 'SR') {
      if (!existing && !this.identityLine) this.ctx.fail('REPEAT', 'SR 结束命令没有对应的开始命令');
      this.finishRepeat(false);
      return true;
    }
    const match = /^SRX(\d+)Y(\d+)I([^J]+)J(.+)$/.exec(body);
    if (!match) return this.ctx.fail('REPEAT', 'SR 必须按顺序指定 X、Y、I、J');
    const x = Number(match[1]),
      y = Number(match[2]);
    const dx = decimal(this.ctx, match[3]!);
    const dy = decimal(this.ctx, match[4]!);
    // §8.3.4 旧式文件头可能在单位设置前声明 1×1 零步距。
    const unit = x === 1 && y === 1 && dx === 0 && dy === 0 ? 1 : coordinates.nmPerUnit;
    const i = dx * unit,
      j = dy * unit;
    if (
      x < 1 ||
      y < 1 ||
      x > 2147483647 ||
      y > 2147483647 ||
      i < 0 ||
      j < 0 ||
      !Number.isFinite(i + j)
    )
      this.ctx.fail('REPEAT', 'SR 次数必须为正整数，间距必须为非负有限数');
    if (x * y > this.ctx.limits.maxRepeats) this.ctx.fail('LIMIT', 'SR 重复次数超过上限');
    this.finishRepeat(true);
    // §8.3.4 旧式零步距 1×1 可结束 SR 或仅声明默认值，不开启实际复制。
    // 单独使用时，若随后有显式结束符，则它仍是合法的单次 SR。
    if (x === 1 && y === 1 && i === 0 && j === 0) {
      if (!existing) this.identityLine = this.ctx.line;
    } else this.repeat = { x, y, i, j, objects: [] };
    return existing;
  }

  finishRepeat(implicit: boolean): void {
    if (implicit && (this.repeat || this.identityLine))
      this.ctx.warn('OLD_SR', '使用了旧式 SR 隐式结束或默认值写法', this.identityLine);
    this.identityLine = undefined;
    if (!this.repeat) return;
    const { x, y, i, j, objects } = this.repeat;
    this.repeat = undefined;
    if (!objects.length) return;
    this.ctx.consume('maxObjects', (x * y - 1) * objects.length);
    // §4.12 先 Y 后 X，保留块内极性覆盖顺序。步距乘以索引后才取整。
    for (let a = 0; a < x; a++) {
      for (let b = 0; b < y; b++) {
        const offset = { x: a * i, y: b * j };
        for (const object of objects)
          this.objects.push(a || b ? copy(this.ctx, object, offset, false) : object);
      }
    }
  }
}
