import type { LineMil } from './types.ts';

/** 故障规划只看 EDA 图元（单位 mil），不引用核验引擎的任何结果。 */
export interface ViaMil {
  net: string;
  x: number;
  y: number;
  diameter: number;
}

export interface PadMil {
  net: string;
  x: number;
  y: number;
  /** 以焊盘中心为圆心、完全落在焊盘内的半径。 */
  inner: number;
  /** 完全包住焊盘的半径。 */
  outer: number;
  layers: number[];
  through: boolean;
}

export interface BoardCopper {
  layers: number[];
  lines: LineMil[];
  vias: ViaMil[];
  pads: PadMil[];
  pourNets: Set<string>;
}

type Row = Record<string, unknown>;
const list = (value: unknown, name: string): Row[] => {
  if (!Array.isArray(value)) throw new Error(`快照缺少 ${name}`);
  return value as Row[];
};
const num = (row: Row, key: string): number => {
  const v = row[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`快照的 ${key} 不是有限数值`);
  return v;
};
const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function readCopper(data: Row): BoardCopper {
  const stackup = data.stackup as { layers?: unknown } | null;
  const layers = list(stackup?.layers, 'stackup.layers')
    .filter((l) => l.kind === 'copper')
    .map((l) => num(l, 'layerId'));
  if (list(data.arcs, 'arcs').some((a) => layers.includes(num(a, 'Layer'))))
    throw new Error('故障规划不支持圆弧走线');
  return {
    layers,
    lines: list(data.lines, 'lines')
      .filter((l) => layers.includes(num(l, 'Layer')))
      .map((l) => ({
        layer: num(l, 'Layer'),
        net: text(l.Net),
        x1: num(l, 'StartX'),
        y1: num(l, 'StartY'),
        x2: num(l, 'EndX'),
        y2: num(l, 'EndY'),
        width: num(l, 'LineWidth'),
      })),
    vias: list(data.vias, 'vias').map((v) => ({
      net: text(v.Net),
      x: num(v, 'X'),
      y: num(v, 'Y'),
      diameter: num(v, 'Diameter'),
    })),
    pads: list(data.freePads, 'freePads').map((p) => {
      const shape = Array.isArray(p.Pad) ? (p.Pad as unknown[]) : [];
      const w = typeof shape[1] === 'number' ? shape[1] : 0;
      const h = typeof shape[2] === 'number' ? shape[2] : 0;
      const layer = num(p, 'Layer');
      const through = layer === 12;
      return {
        net: text(p.Net),
        x: num(p, 'X'),
        y: num(p, 'Y'),
        inner: Math.min(w, h) / 2,
        // 自定义外形读不出尺寸时按 100 mil 估计，规划时离它远一些。
        outer: w && h ? Math.hypot(w, h) / 2 : 100,
        layers: through ? layers : [layer],
        through,
      };
    }),
    pourNets: new Set(list(data.pours, 'pours').map((p) => text(p.Net))),
  };
}

export interface Point {
  x: number;
  y: number;
}

/** 点到线段最近的点。 */
export function project(p: Point, l: LineMil): Point {
  const dx = l.x2 - l.x1,
    dy = l.y2 - l.y1;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - l.x1) * dx + (p.y - l.y1) * dy) / len)) : 0;
  return { x: l.x1 + t * dx, y: l.y1 + t * dy };
}

export const span = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function crossing(a: LineMil, b: LineMil): Point | undefined {
  const ax = a.x2 - a.x1,
    ay = a.y2 - a.y1,
    bx = b.x2 - b.x1,
    by = b.y2 - b.y1;
  const d = ax * by - ay * bx;
  if (Math.abs(d) < 1e-9) return undefined;
  const t = ((b.x1 - a.x1) * by - (b.y1 - a.y1) * bx) / d;
  const u = ((b.x1 - a.x1) * ay - (b.y1 - a.y1) * ax) / d;
  if (t < 0 || t > 1 || u < 0 || u > 1) return undefined;
  return { x: a.x1 + t * ax, y: a.y1 + t * ay };
}

/** 两条中心线的最近点对。 */
export function closest(a: LineMil, b: LineMil): { on: Point; to: Point; distance: number } {
  const cross = crossing(a, b);
  if (cross) return { on: cross, to: cross, distance: 0 };
  const pairs = [
    ...[
      { x: a.x1, y: a.y1 },
      { x: a.x2, y: a.y2 },
    ].map((p) => ({ on: p, to: project(p, b) })),
    ...[
      { x: b.x1, y: b.y1 },
      { x: b.x2, y: b.y2 },
    ].map((p) => ({ on: project(p, a), to: p })),
  ].map((pair) => ({ ...pair, distance: span(pair.on, pair.to) }));
  return pairs.reduce((best, p) => (p.distance < best.distance ? p : best));
}

/**
 * 去掉 skip 指定的走线或过孔后，同一网络的引脚分成几组。
 * 走线之间看铜皮是否相碰，焊盘用内切圆，宁可判成不连也不高估连接。
 */
export function pinGroups(
  board: BoardCopper,
  net: string,
  skip: { line?: LineMil; via?: ViaMil } = {},
): number {
  const lines = board.lines.filter((l) => l.net === net && l !== skip.line);
  const vias = board.vias.filter((v) => v.net === net && v !== skip.via);
  const pads = board.pads.filter((p) => p.net === net);
  const parent = Array.from({ length: lines.length + vias.length + pads.length }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (a: number, b: number) => (parent[root(a)] = root(b));
  const discs = [
    ...vias.map((v) => ({ x: v.x, y: v.y, r: v.diameter / 2, layers: board.layers })),
    ...pads.map((p) => ({ x: p.x, y: p.y, r: p.inner, layers: p.layers })),
  ];
  for (const [i, a] of lines.entries()) {
    for (const [j, b] of lines.entries())
      if (j < i && a.layer === b.layer && closest(a, b).distance < (a.width + b.width) / 2)
        join(i, j);
    for (const [k, d] of discs.entries())
      if (d.layers.includes(a.layer) && span(project(d, a), d) < d.r + a.width / 2)
        join(i, lines.length + k);
  }
  for (const [i, a] of discs.entries())
    for (const [j, b] of discs.entries())
      if (j < i && span(a, b) < a.r + b.r && a.layers.some((l) => b.layers.includes(l)))
        join(lines.length + i, lines.length + j);
  const first = lines.length + vias.length;
  return new Set(pads.map((_, i) => root(first + i))).size;
}
