import type { Point, Polygon } from '@zeroscrap/core';
import { parsePolygonPath, type PouredFill } from './poured.ts';
import { limits, milToMm, numeric, record, rows, str } from './verification.ts';

type Row = Record<string, unknown>;
export interface LineMm {
  start: Point;
  end: Point;
  width: number;
}
export interface HoleMm extends Point {
  diameter: number;
  slotLength?: number;
  angle?: number;
  plated: boolean | null;
}
export interface OpeningMm extends Point {
  width: number;
  height: number;
  areaMm2: number;
}
export type LayerKind = 'pads' | 'solder' | 'paste';

const mm = (row: Row, field: string) => milToMm(numeric(row[field], field));
const id = (row: Row) => str(row.PrimitiveId, 'PrimitiveId');
const center = (row: Row) => ({ x: mm(row, 'X'), y: mm(row, 'Y') });
const rad = (angle: number) => (angle * Math.PI) / 180;
const layerOf = (row: Row) => numeric(row.Layer, 'Layer');

function positive(value: number, name: string) {
  if (value <= 0) throw new Error(`data.json 中 ${name} 必须为正`);
  return value;
}
export function toNm({ x, y }: Point): Point {
  return { x: Math.round(x * 1e6), y: Math.round(y * 1e6) };
}

// docs/eda-api-notes §3：freePads 已包含全部器件焊盘。TPCB_PrimitivePadShape
// 4.1.128：RECT 圆角比例以短边的 1/200 为单位。面积使用解析公式。
function padSize(pad: Row, expansion: number): OpeningMm {
  const shape: unknown = pad.Pad;
  if (!Array.isArray(shape) || (shape[0] === 'RECT' ? shape.length !== 4 : shape.length !== 3))
    throw new Error(`${id(pad)} 焊盘外形元组错误`);
  const w = positive(milToMm(numeric(shape[1], 'Pad.width')), 'Pad.width');
  const h = positive(milToMm(numeric(shape[2], 'Pad.height')), 'Pad.height');
  const width = w + 2 * expansion,
    height = h + 2 * expansion;
  const angle = rad(numeric(pad.Rotation, 'Rotation'));
  const c = Math.abs(Math.cos(angle)),
    s = Math.abs(Math.sin(angle));
  if (shape[0] === 'ELLIPSE') {
    return {
      ...center(pad),
      width: Math.hypot(width * c, height * s),
      height: Math.hypot(width * s, height * c),
      areaMm2: (Math.PI * width * height) / 4,
    };
  }
  if (shape[0] !== 'RECT' && shape[0] !== 'OVAL') throw new Error(`${id(pad)} 不支持此焊盘外形`);
  const round = shape[0] === 'OVAL' ? 100 : numeric(shape[3], 'Pad.round');
  if (round < 0 || round > 100) throw new Error(`${id(pad)} 焊盘圆角比例越界`);
  const radius = Math.max(0, (Math.min(w, h) * round) / 200 + expansion);
  const d = radius * 2;
  return {
    ...center(pad),
    width: (width - d) * c + (height - d) * s + d,
    height: (width - d) * s + (height - d) * c + d,
    areaMm2: width * height - (4 - Math.PI) * radius ** 2,
  };
}

export function expectedOpenings(data: Row, layer: number, kind: LayerKind) {
  const openings: (OpeningMm & { id: string; expansion?: number; suppressed?: boolean })[] = [];
  for (const pad of rows(data.freePads, 'freePads')) {
    const belongs = layerOf(pad);
    if (belongs !== layer && belongs !== 12) continue;
    if (kind === 'paste' && (belongs === 12 || pad.Hole !== null)) continue;
    const base = padSize(pad, 0);
    const key = (layer === 1 ? 'top' : 'bottom') + (kind === 'solder' ? 'SolderMask' : 'PasteMask');
    const expansion =
      kind === 'pads' ? 0 : mm(record(pad.SolderMaskAndPasteMaskExpansion, id(pad)), key);
    const suppressed = Math.min(base.width, base.height) + 2 * expansion <= 0;
    if (suppressed && kind === 'solder') continue;
    // 扩展后无正面积时不能从焊盘推算独立钢网多边形的轮廓。
    openings.push({
      id: id(pad),
      ...(suppressed || !expansion ? base : padSize(pad, expansion)),
      expansion,
      suppressed,
    });
  }
  if (kind === 'pads')
    for (const via of rows(data.vias, 'vias')) {
      if (via.ViaType !== 0) throw new Error(`${id(via)} 未支持盲埋孔`);
      const width = positive(mm(via, 'Diameter'), 'Diameter');
      openings.push({
        id: id(via),
        ...center(via),
        width,
        height: width,
        areaMm2: (Math.PI * width ** 2) / 4,
      });
    }
  return openings;
}

// docs/formats §1、§2：槽长含两端半圆。HoleRotation 相对焊盘，0° 沿 X。
export function expectedHoles(data: Row) {
  const holes: (HoleMm & { id: string; via: boolean })[] = [];
  for (const pad of rows(data.freePads, 'freePads')) {
    const hole = pad.Hole;
    if (hole === null) continue;
    if (
      !Array.isArray(hole) ||
      !((hole[0] === 'ROUND' && hole.length === 2) || (hole[0] === 'SLOT' && hole.length === 3)) ||
      typeof pad.Metallization !== 'boolean'
    )
      throw new Error(`${id(pad)} 未知孔型或金属化状态`);
    const diameter = positive(milToMm(numeric(hole[1], 'Hole.diameter')), 'Hole.diameter');
    const rotation = numeric(pad.Rotation, 'Rotation'),
      a = rad(rotation);
    const dx = mm(pad, 'HoleOffsetX'),
      dy = mm(pad, 'HoleOffsetY');
    // TPCB_PrimitivePadHole 4.1.128 规定槽长小于槽宽时按槽宽处理。
    const slotLength =
      hole[0] === 'SLOT' ? Math.max(diameter, milToMm(numeric(hole[2], 'Hole.length'))) : undefined;
    holes.push({
      id: id(pad),
      via: false,
      x: mm(pad, 'X') + dx * Math.cos(a) - dy * Math.sin(a),
      y: mm(pad, 'Y') + dx * Math.sin(a) + dy * Math.cos(a),
      diameter,
      plated: pad.Metallization,
      slotLength,
      angle:
        slotLength === undefined ? undefined : rotation + numeric(pad.HoleRotation, 'HoleRotation'),
    });
  }
  for (const via of rows(data.vias, 'vias')) {
    holes.push({
      id: id(via),
      via: true,
      ...center(via),
      diameter: positive(mm(via, 'HoleDiameter'), 'HoleDiameter'),
      plated: true,
    });
  }
  return holes;
}

export function expectedTracks(data: Row, layer: number) {
  return rows(data.lines, 'lines')
    .filter((row) => layerOf(row) === layer)
    .map((row) => ({
      id: id(row),
      start: { x: mm(row, 'StartX'), y: mm(row, 'StartY') },
      end: { x: mm(row, 'EndX'), y: mm(row, 'EndY') },
      width: positive(mm(row, 'LineWidth'), 'LineWidth'),
    }));
}

// 独立构造圆头线段。局部坐标沿线长，采样两个端圆的凸包，最后映射到纳米网格。
// 不调用 Gerber 光圈或扫掠代码，避免由同一套线宽/端帽实现相互印证。
export function linePolygon({ start, end, width }: LineMm): Polygon {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const c = len ? dx / len : 1,
    s = len ? dy / len : 0;
  const r = width / 2;
  const steps = Math.max(
    16,
    Math.ceil(Math.PI / (4 * Math.acos(Math.max(0, 1 - (limits.chordNm - 1) / 1e6 / r)))),
  );
  if (!Number.isFinite(steps) || steps > 250_000) throw new Error('线宽超出离散范围');
  const outer: Point[] = [];
  for (const dir of [1, -1]) {
    for (let i = -steps; i <= steps; i++) {
      const a = (Math.PI * i) / (2 * steps);
      const u = (dir === 1 ? len : 0) + dir * r * Math.cos(a),
        v = dir * r * Math.sin(a);
      outer.push(toNm({ x: start.x + u * c - v * s, y: start.y + u * s + v * c }));
    }
  }
  return { outer, holes: [] };
}

export function expectedProfile(data: Row) {
  const contours = (field: 'polylines' | 'fills', layer: number, key: string) =>
    rows(data[field], field)
      .filter((row) => layerOf(row) === layer)
      .map((row) => {
        const ring = parsePolygonPath(record(row[key], key).polygonSource, id(row)).map(toNm);
        if (ring.length < 4 || ring[0]!.x !== ring.at(-1)!.x || ring[0]!.y !== ring.at(-1)!.y)
          throw new Error(`${id(row)} 板框或槽轮廓未闭合`);
        return { id: id(row), ring: ring.slice(0, -1) };
      });
  return {
    outer: contours('polylines', 11, 'Polygon'),
    holes: contours('fills', 12, 'ComplexPolygon'),
  };
}

// 同一填充的子路径按原方向采用非零环绕规则。用来回重叠、绕数为零的
// 连接线组成一个多边形，避免布尔运算将每个子路径都改成正方向。
export function pouredPolygons(fill: PouredFill, union: (p: Polygon[]) => Polygon[]): Polygon[] {
  const strokes: Polygon[] = [];
  const ring: Point[] = [];
  for (const path of fill.paths) {
    const start = path[0]!;
    const end = path.at(-1)!;
    const close = fill.fill && (start.x !== end.x || start.y !== end.y);
    if (fill.fill) {
      for (const point of path) ring.push(toNm(point));
      if (close) ring.push(toNm(start));
      ring.push(ring[0]!);
    }
    const width = fill.lineWidth;
    if (width > 0) {
      for (let i = 1; i < path.length; i++)
        strokes.push(linePolygon({ start: path[i - 1]!, end: path[i]!, width }));
      if (close) strokes.push(linePolygon({ start: end, end: start, width }));
    }
  }
  // 先单独求填充的非零区域。否则负绕数会抵消重叠描边的正绕数。
  return ring.length ? union([{ outer: ring, holes: [] }]).concat(strokes) : strokes;
}
