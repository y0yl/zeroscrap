import { limits, milToMm, numeric, pouredUnitMil, record, rows } from './verification.ts';

type PointMm = { x: number; y: number };

// 4.1.128：doc format TPcbBase 说明内部 1 像素为 10 mil，落盘 TPourFill.strokeWidth
// 才是 mil。doc api IPCB_PrimitivePouredPourFill 未标明 lineWidth 单位。
// 同次快照中辐条起点 (25,40)、(125,60) 对应 (250,400)、(1250,600) mil
// 的焊盘，外环相对 pours 四边各内缩 4 mil。path 和 lineWidth 均按内部单位
// 换算是实测推断，辐条宽 1 对应 10 mil。角度仍为度，不能随长度放大。
const pouredToMm = (value: number) => milToMm(value * pouredUnitMil);

export interface PourSegment {
  start: PointMm;
  end: PointMm;
  arc?: { center: PointMm; clockwise: boolean };
}

export interface PouredFill {
  primitiveId: string;
  pourId: string;
  id: string;
  layer: number;
  lineWidth: number;
  fill: boolean;
  /** lineWidth 由边框内缩量推断，见 withContourWidth。 */
  inferredWidth?: boolean;
  /** 单个 IPCB_ComplexPolygon 的子路径，单位 mm，保留方向（nonzero）。 */
  paths: PointMm[][];
  /** 保留离散前的端点和圆弧，以便核对每一笔。 */
  segments: PourSegment[];
}

function invalid(at: string, reason: string): never {
  throw new Error(`data.json 中 ${at}：${reason}`);
}

// 4.1.128 的 TPCB_PolygonSourceArray。板框、槽及 pours 用 mil。
// 与实测 H1、SL1 焊盘及避让弧位置一致，Y 向上、正角逆时针。
export function parsePolygonPath(value: unknown, context: string): PointMm[] {
  return readPath(value, context, milToMm);
}

function readPath(
  value: unknown,
  context: string,
  lengthToMm: (length: number) => number,
  segments?: PourSegment[],
): PointMm[] {
  if (!Array.isArray(value)) invalid(context, '需要单多边形源数组');
  const path: unknown[] = value;
  const number = (i: number) => numeric(path[i], `${context}[${i}]`);
  const mm = (i: number) => lengthToMm(number(i));
  const point = (i: number) => ({ x: mm(i), y: mm(i + 1) });
  const out: PointMm[] = [];
  const lineTo = (end: PointMm) => {
    const start = out.at(-1);
    if (start) {
      if (start.x === end.x && start.y === end.y) return;
      segments?.push({ start, end });
    }
    out.push(end);
  };
  // 弦高 e = 2r sin²(Δθ/4)。轴向极值和端点单独保留。
  const arc = (cx: number, cy: number, r: number, start: number, sweep: number, end: PointMm) => {
    segments?.push({
      start: out.at(-1)!,
      end,
      arc: { center: { x: cx, y: cy }, clockwise: sweep < 0 },
    });
    const step = 4 * Math.asin(Math.sqrt(Math.min(1, limits.chordNm / (2e6 * r))));
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.min(step, Math.PI / 2)));
    if (!Number.isFinite(n) || n > 1_000_000) invalid(context, '圆弧离散段数超限');
    for (let i = 1; i < n; i++) {
      const a = start + (sweep * i) / n;
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    out.push(end);
  };

  // ④ R 左上角、宽高、旋转、圆角半径；⑤ CIRCLE 中心、半径。
  if (path[0] === 'R' || path[0] === 'CIRCLE') {
    const circle = path[0] === 'CIRCLE';
    if (path.length !== (circle ? 4 : 7)) invalid(context, '矩形或圆形参数个数错误');
    if (!circle && number(5) !== 0) invalid(context, '暂不支持旋转矩形');
    const r = mm(circle ? 3 : 6),
      w = circle ? 2 * r : mm(3),
      h = circle ? 2 * r : mm(4);
    if (w <= 0 || h <= 0 || r < 0 || 2 * r > Math.min(w, h)) invalid(context, '矩形或圆形尺寸非法');
    const left = circle ? mm(1) : mm(1) + r,
      right = circle ? left : mm(1) + w - r;
    const top = circle ? mm(2) : mm(2) - r,
      bottom = circle ? top : mm(2) - h + r;
    const corner = (x: number, y: number, dx: number, dy: number, angle: number) => {
      const start = { x: x + r * dx, y: y + r * dy };
      lineTo(start);
      if (r) arc(x, y, r, angle, -Math.PI / 2, { x: x + r * dy, y: y - r * dx });
    };
    corner(right, top, 0, 1, Math.PI / 2);
    corner(right, bottom, 1, 0, 0);
    corner(left, bottom, 0, -1, -Math.PI / 2);
    corner(left, top, -1, 0, Math.PI);
    lineTo(out[0]!);
    return out;
  }

  if (typeof path[0] === 'string') invalid(context, `不支持的多边形类型 ${path[0]}`);
  lineTo(point(0));
  for (let i = 2; i < path.length;) {
    const cmd = path[i++];
    if (cmd === 'L') {
      // ① L 后至少一对坐标，可以省略后续的 L。
      do {
        lineTo(point(i));
        i += 2;
      } while (typeof path[i] === 'number');
    } else if (cmd === 'ARC' || cmd === 'CARC') {
      // ② ARC/CARC 先给圆心角（负值顺时针）再给终点。
      const a = (number(i) * Math.PI) / 180,
        p = out.at(-1)!,
        q = point(i + 1);
      if (!a || Math.abs(a) >= 2 * Math.PI || (p.x === q.x && p.y === q.y))
        invalid(context, '圆弧角或端点非法');
      const offset = 0.5 / Math.tan(a / 2);
      const x = (p.x + q.x) / 2 - (q.y - p.y) * offset;
      const y = (p.y + q.y) / 2 + (q.x - p.x) * offset;
      arc(x, y, Math.hypot(p.x - x, p.y - y), Math.atan2(p.y - y, p.x - x), a, q);
      i += 3;
    } else {
      // ③ C 三次贝塞尔曲线及未知命令不作直线近似。
      invalid(`${context}[${i - 1}]`, `不支持的多边形命令 ${JSON.stringify(cmd)}`);
    }
  }
  if (!out.some(({ x, y }) => x !== out[0]!.x || y !== out[0]!.y))
    invalid(context, '路径缺少不同的端点');
  return out;
}

function identifier(value: unknown, at: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(at, '需要非空 ID');
  return value;
}

/** IPCB_PrimitivePoured.getState_PourFills，来自实际填充，不取边框 pours。 */
export function parsePoured(value: unknown): PouredFill[] {
  return rows(value, 'poured').flatMap((p, i) => {
    const at = `poured[${i}]`;
    if (p.PrimitiveType !== 'Poured') invalid(at, '需要 Poured 图元');
    const primitiveId = identifier(p.PrimitiveId, `${at}.PrimitiveId`);
    const layer = numeric(p.Layer, `${at}.Layer`);
    if (layer !== 1 && layer !== 2 && !(Number.isInteger(layer) && layer >= 15 && layer <= 44))
      invalid(at, '不是铜箔层');
    // 内电层可能没有关联边框的 ID。
    const pourId =
      p.PourPrimitiveId === undefined
        ? primitiveId
        : identifier(p.PourPrimitiveId, `${at}.PourPrimitiveId`);
    return rows(p.PourFills, `${at}.PourFills`).map((item, j) => {
      const key = `${at}.PourFills[${j}]`;
      const id = identifier(item.id, `${key}.id`);
      const lineWidth = pouredToMm(numeric(item.lineWidth, `${key}.lineWidth`));
      const fill = item.fill;
      if (typeof fill !== 'boolean') invalid(key, 'fill 必须是布尔值');
      if (lineWidth < 0 || (!fill && !lineWidth)) invalid(key, 'lineWidth 非法');
      const source = record(item.path, `${key}.path`).polygonSource;
      const loc = `${key}.path.polygonSource`;
      if (!Array.isArray(source) || !source.length) invalid(loc, '需要非空复杂多边形数组');
      const segments: PourSegment[] = [];
      const paths = source.map((v: unknown, k) => {
        const path = readPath(v, `${loc}[${k}]`, pouredToMm, segments);
        if (fill) {
          const a = path[0]!;
          const b = path.find((p) => p.x !== a.x || p.y !== a.y);
          if (!b || !path.some((p) => (p.x - a.x) * (b.y - a.y) !== (p.y - a.y) * (b.x - a.x)))
            invalid(`${loc}[${k}]`, '填充区域至少需要三个不共线的点');
          const last = path.at(-1)!;
          // TPCB_PolygonSourceArray 隐式闭合。避免浮点尾差产生额外的零长描边。
          if (
            Math.round(last.x * 1e6) !== Math.round(a.x * 1e6) ||
            Math.round(last.y * 1e6) !== Math.round(a.y * 1e6)
          )
            segments.push({ start: last, end: a });
        }
        return path;
      });
      return { primitiveId, pourId, id, layer, lineWidth, fill, paths, segments };
    });
  });
}

/**
 * lineWidth 为 0 的填充，其轮廓在生产文件里仍有描边，但快照没有给出线宽。
 * 4.1.128 实测推断：轮廓中心线比 pours 边框四侧各内缩半个线宽，铜皮外缘正好落在边框上。
 * 一个边框里的铜皮会被走线切成多块，只有合起来的外框才贴着边框，所以按边框分组推断。
 * 线宽由同次快照的内缩量推出，不取自 Gerber。单位误读会使四侧内缩不等或尺度不符，在此报错。
 */
export function withContourWidth(fills: PouredFill[], pours: unknown): PouredFill[] {
  const borders = rows(pours, 'pours');
  const groups = new Map<string, PouredFill[]>();
  for (const fill of fills)
    if (fill.fill) groups.set(fill.pourId, [...(groups.get(fill.pourId) ?? []), fill]);
  const widths = new Map<string, number>();
  for (const [pourId, group] of groups) {
    const at = `边框 ${pourId} 的填充`;
    const border = borders.find((p) => p.PrimitiveId === pourId);
    if (!border) invalid(at, '找不到对应的 pours 边框，无法核对尺度');
    const source = record(border.ComplexPolygon, 'pours.ComplexPolygon').polygonSource;
    const frame = extent(parsePolygonPath(source, `pours ${pourId}`));
    const body = extent(group.flatMap((fill) => fill.paths.flat()));
    const insets = body.map((v, i) => (i < 2 ? v - frame[i]! : frame[i]! - v));
    if (insets.some((v) => v < -limits.positionMm))
      invalid(at, '填充超出 pours 边框，单位或尺度不符');
    const ratio = Math.min(
      (body[2]! - body[0]!) / (frame[2]! - frame[0]!),
      (body[3]! - body[1]!) / (frame[3]! - frame[1]!),
    );
    if (!(ratio >= limits.pourMinSpanRatio)) invalid(at, '填充远小于 pours 边框，单位或尺度不符');
    if (group.every((fill) => fill.lineWidth)) continue;
    const inset = Math.max(0, ...insets);
    if (inset - Math.min(...insets) > limits.positionMm)
      invalid(at, '填充相对 pours 边框四侧内缩不等，无法推断轮廓描边宽');
    widths.set(pourId, 2 * inset);
  }
  return fills.map((fill) =>
    fill.fill && !fill.lineWidth
      ? { ...fill, lineWidth: widths.get(fill.pourId)!, inferredWidth: true }
      : fill,
  );
}

/** [minX, minY, maxX, maxY] */
function extent(points: PointMm[]): number[] {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}
