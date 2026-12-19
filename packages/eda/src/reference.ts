import {
  area,
  difference,
  pointInRing,
  union,
  type DesignReference,
  type Point,
  type Polygon,
  type ReferenceComponent,
  type ReferenceCopper,
} from '@zeroscrap/core';
import { expectedHoles, linePolygon, pouredPolygons, toNm } from './expected-geometry.ts';
import { footprintPaste } from './footprint-paste.ts';
import { parsePolygonPath, parsePoured, withContourWidth } from './poured.ts';
import { limits, milToMm, numeric, record, rows, str } from './verification.ts';

type Row = Record<string, unknown>;

const multiLayer = 12;
const mm = (row: Row, field: string) => milToMm(numeric(row[field], field));
const center = (row: Row): Point => ({ x: mm(row, 'X'), y: mm(row, 'Y') });
const idOf = (row: Row) => str(row.PrimitiveId, 'PrimitiveId');
/** 空字符串和 null 都表示没有网络。 */
const netOf = (row: Row): string | null =>
  typeof row.Net === 'string' && row.Net ? row.Net : null;

/** 铜层 ID 换成从 1 起的层序：1 顶层，15 起为内层，2 底层。 */
function copperOrder(stackup: unknown): Map<number, number> {
  const copper = rows(record(stackup, 'stackup').layers, 'stackup.layers')
    .filter((layer) => layer.kind === 'copper')
    .sort((a, b) => numeric(a.zIndex, 'zIndex') - numeric(b.zIndex, 'zIndex'))
    .map((layer) => numeric(layer.layerId, 'layerId'));
  if (copper[0] !== 1 || copper.at(-1) !== 2 || copper.length < 2)
    throw new Error(`叠层的铜层次序异常：${copper.join('、')}`);
  return new Map(copper.map((id, i) => [id, i + 1]));
}

function circle(at: Point, diameter: number): Polygon {
  return linePolygon({ start: at, end: at, width: diameter });
}

/**
 * 焊盘铜皮外形。局部坐标先构造轮廓，再绕焊盘中心旋转。
 * RECT 的圆角以短边的 1/200 为单位，与 expected-geometry 的面积公式一致。
 */
function padPolygon(pad: Row): Polygon | undefined {
  const shape: unknown = pad.Pad;
  if (!Array.isArray(shape)) return undefined;
  const at = center(pad);
  const a = (numeric(pad.Rotation, 'Rotation') * Math.PI) / 180;
  const c = Math.cos(a),
    s = Math.sin(a);
  const place = (x: number, y: number): Point => ({
    x: at.x + x * c - y * s,
    y: at.y + x * s + y * c,
  });
  const kind: unknown = shape[0];
  if (kind === 'POLYGON') {
    // 4.1.128：自定义焊盘的源数组相对焊盘中心，单位 mil。
    try {
      const ring = parsePolygonPath(shape[1], idOf(pad)).map((p) => toNm(place(p.x, p.y)));
      return union([{ outer: ring, holes: [] }]).sort((p, q) => area(q) - area(p))[0];
    } catch {
      return undefined;
    }
  }
  if (kind !== 'RECT' && kind !== 'ELLIPSE' && kind !== 'OVAL') return undefined;
  const w = milToMm(numeric(shape[1], 'Pad.width')),
    h = milToMm(numeric(shape[2], 'Pad.height'));
  const short = Math.min(w, h);
  if (short <= 0) return undefined;
  if (kind === 'ELLIPSE' && w !== h) {
    const outer = Array.from({ length: 256 }, (_, i) => {
      const t = (2 * Math.PI * i) / 256;
      return toNm(place((w / 2) * Math.cos(t), (h / 2) * Math.sin(t)));
    });
    return { outer, holes: [] };
  }
  const radius = kind === 'RECT' ? (short * numeric(shape[3] ?? 0, 'Pad.round')) / 200 : short / 2;
  const dx = w / 2 - radius,
    dy = h / 2 - radius;
  const outer: Point[] = [];
  const corners = [
    [dx, dy, 0],
    [-dx, dy, 1],
    [-dx, -dy, 2],
    [dx, -dy, 3],
  ] as const;
  const steps = radius ? 64 : 0;
  for (const [x, y, quarter] of corners)
    for (let i = 0; i <= steps; i++) {
      const t = (Math.PI / 2) * (quarter + (steps ? i / steps : 0));
      const p = toNm(place(x + radius * Math.cos(t), y + radius * Math.sin(t)));
      const last = outer.at(-1);
      if (!last || last.x !== p.x || last.y !== p.y) outer.push(p);
    }
  return { outer, holes: [] };
}

/** 圆弧走线拆成短线段，弦高不超过 limits.chordNm。 */
function arcLines(row: Row): { start: Point; end: Point }[] {
  const start = { x: mm(row, 'StartX'), y: mm(row, 'StartY') };
  const end = { x: mm(row, 'EndX'), y: mm(row, 'EndY') };
  const angle = (numeric(row.ArcAngle, 'ArcAngle') * Math.PI) / 180;
  if (!angle || (start.x === end.x && start.y === end.y))
    throw new Error(`${idOf(row)} 圆弧走线的角度或端点无效`);
  const k = 0.5 / Math.tan(angle / 2);
  const cx = (start.x + end.x) / 2 - (end.y - start.y) * k;
  const cy = (start.y + end.y) / 2 + (end.x - start.x) * k;
  const r = Math.hypot(start.x - cx, start.y - cy);
  const first = Math.atan2(start.y - cy, start.x - cx);
  const step = 4 * Math.asin(Math.sqrt(Math.min(1, limits.chordNm / (2e6 * r))));
  const n = Math.max(2, Math.ceil(Math.abs(angle) / step));
  const points = Array.from({ length: n + 1 }, (_, i) => {
    const t = first + (angle * i) / n;
    return i === 0 ? start : i === n ? end : { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
  });
  return points.slice(1).map((p, i) => ({ start: points[i]!, end: p }));
}

/** 把 export-production 的图元快照换成核验用的标准答案。只读 EDA 数据，不看生产文件。 */
export function buildReference(data: Row): DesignReference {
  const order = copperOrder(data.stackup);
  const copperLayers = order.size;
  const every = Array.from({ length: copperLayers }, (_, i) => i + 1);
  const warnings: string[] = [];
  const copper: ReferenceCopper[] = [];
  const pins: DesignReference['pins'] = [];
  const holes: DesignReference['holes'] = [];
  const tracks: DesignReference['tracks'] = [];

  const cutouts: Polygon[] = [];
  let complete = Array.isArray(data.polylines);
  const outlines: Polygon[] = [];
  function contour(row: Row, field: string, target: Polygon[]) {
    try {
      const source = record(row[field], field).polygonSource;
      const outer = parsePolygonPath(source, idOf(row)).map(toNm);
      const polygon = { outer, holes: [] };
      if (outer.length < 3 || !area(polygon)) throw new Error('轮廓退化');
      target.push(polygon);
    } catch (error) {
      complete = false;
      warnings.push(`板框或开槽 ${String(row.PrimitiveId)} 无法换算：${(error as Error).message}`);
    }
  }
  for (const row of rows(data.polylines ?? [], 'polylines'))
    if (row.Layer === 11) contour(row, 'Polygon', outlines);
  outlines.sort((a, b) => area(b) - area(a));
  const outline = outlines.shift()?.outer;
  for (const p of outlines) {
    if (outline && p.outer.every((q) => pointInRing(q, outline) === 'inside')) cutouts.push(p);
    else {
      complete = false;
      warnings.push('工程有多个板框或相交轮廓，无法确定内槽');
    }
  }
  for (const row of [...rows(data.lines, 'lines'), ...rows(data.arcs ?? [], 'arcs')])
    if (row.Layer === 11) {
      complete = false;
      warnings.push(`板框散段 ${idOf(row)} 无法换算为闭合轮廓`);
    }
  const drilled = new Map(expectedHoles({ ...data, freePads: [] }).map((hole) => [hole.id, hole]));
  for (const pad of rows(data.freePads, 'freePads')) {
    if (pad.Hole === null) continue;
    try {
      const [hole] = expectedHoles({ freePads: [pad], vias: [] });
      if (hole) drilled.set(hole.id, hole);
    } catch (error) {
      complete = false;
      warnings.push(`焊盘 ${idOf(pad)} 的孔无法换算：${(error as Error).message}`);
    }
  }
  const owners = new Map<string, ReferenceComponent>();
  const addPaste = footprintPaste(data.footprints, warnings);
  const components = rows(data.components, 'components').map((c): ReferenceComponent => {
    const ref = str(c.Designator, 'Designator');
    if (c.Layer !== 1 && c.Layer !== 2) throw new Error(`${ref} 的器件层无法识别`);
    if (typeof c.AddIntoBom !== 'boolean') throw new Error(`${ref} 的 AddIntoBom 无效`);
    const { name, uuid } = record(c.Footprint, 'Footprint');
    const component: ReferenceComponent = {
      ref,
      footprint: typeof name === 'string' ? name : null,
      side: c.Layer === 1 ? 'T' : 'B',
      origin: toNm(center(c)),
      rotation: numeric(c.Rotation, 'Rotation'),
      mounted: c.AddIntoBom,
      pads: [],
    };
    addPaste(uuid, component);
    for (const pin of rows(c.pins, 'pins')) {
      const id = idOf(pin);
      if (owners.has(id)) throw new Error(`焊盘 ${id} 重复归属`);
      owners.set(id, component);
    }
    return component;
  });

  // 器件引脚以 components.pins 为准，自由焊盘取 freePads 中其余的项。
  for (const pad of rows(data.freePads, 'freePads')) {
    const id = idOf(pad);
    const owner = owners.get(id);
    const ref = owner?.ref ?? '';
    const number = str(pad.PadNumber, 'PadNumber');
    const net = netOf(pad);
    const layerId = numeric(pad.Layer, 'Layer');
    const single = order.get(layerId);
    if (layerId !== multiLayer && single === undefined) {
      warnings.push(`${ref}.${number} 不在铜层（层 ${layerId}），未参与核对`);
      continue;
    }
    const layers = single === undefined ? every : [single];
    const hole = drilled.get(id);
    let shape = padPolygon(pad);
    if (!shape) warnings.push(`${ref}.${number} 的外形无法换算，只按中心点核对`);
    if (hole) {
      holes.push({
        kind: 'pad',
        at: toNm(hole),
        diameterNm: Math.round(hole.diameter * 1e6),
        plated: hole.plated === true,
        net,
        from: 1,
        to: copperLayers,
        label: `${ref || '（自由焊盘）'}.${number}`,
      });
      if (!hole.plated) {
        const angle = ((hole.angle ?? 0) * Math.PI) / 180;
        const half = ((hole.slotLength ?? hole.diameter) - hole.diameter) / 2;
        const end = (sign: number) => ({
          x: hole.x + sign * half * Math.cos(angle),
          y: hole.y + sign * half * Math.sin(angle),
        });
        cutouts.push(linePolygon({ start: end(-1), end: end(1), width: hole.diameter }));
        if (!shape) continue;
        // 非金属化孔把铜钻掉。剩余环宽为零的是纯机械孔，没有电气意义。
        const rest = difference(
          [shape],
          [linePolygon({ start: end(-1), end: end(1), width: hole.diameter + 0.002 })],
        );
        shape = rest.sort((a, b) => area(b) - area(a))[0];
        if (!shape) continue;
      }
    }
    const expansion = record(pad.SolderMaskAndPasteMaskExpansion ?? {}, '助焊扩展')[
      layerId === 2 ? 'bottomPasteMask' : 'topPasteMask'
    ];
    const pin = {
      ref,
      pin: number,
      net,
      at: toNm(center(pad)),
      layers,
      ...(shape && { shape }),
      ...(hole && { hole: holes.at(-1)! }),
      ...(typeof expansion === 'number' && {
        pasteExpansionNm: Math.round(milToMm(expansion) * 1e6),
      }),
    };
    pins.push(pin);
    owner?.pads.push(pin);
    if (shape && net !== null)
      for (const layer of layers) copper.push({ layer, net, polygons: [shape] });
  }

  for (const via of rows(data.vias, 'vias')) {
    const hole = drilled.get(idOf(via))!;
    const net = netOf(via);
    const diameter = mm(via, 'Diameter');
    holes.push({
      kind: 'via',
      at: toNm(hole),
      diameterNm: Math.round(hole.diameter * 1e6),
      plated: true,
      net,
      from: 1,
      to: copperLayers,
      padDiameterNm: Math.round(diameter * 1e6),
      label: `过孔（${hole.x.toFixed(3)}, ${hole.y.toFixed(3)}）`,
    });
    for (const layer of every) copper.push({ layer, net, polygons: [circle(hole, diameter)] });
  }

  const addTrack = (row: Row, pieces: { start: Point; end: Point }[]) => {
    const layer = order.get(numeric(row.Layer, 'Layer'));
    if (layer === undefined) return;
    const net = netOf(row);
    const width = mm(row, 'LineWidth');
    copper.push({ layer, net, polygons: pieces.map((p) => linePolygon({ ...p, width })) });
    tracks.push({
      layer,
      net,
      start: toNm(pieces[0]!.start),
      end: toNm(pieces.at(-1)!.end),
    });
  };
  for (const line of rows(data.lines, 'lines'))
    addTrack(line, [
      {
        start: { x: mm(line, 'StartX'), y: mm(line, 'StartY') },
        end: { x: mm(line, 'EndX'), y: mm(line, 'EndY') },
      },
    ]);
  for (const arc of rows(data.arcs ?? [], 'arcs'))
    if (order.has(numeric(arc.Layer, 'Layer'))) addTrack(arc, arcLines(arc));

  const pourNets = new Map(rows(data.pours, 'pours').map((p) => [idOf(p), netOf(p)]));
  if (data.poured === undefined && pourNets.size)
    warnings.push('快照缺少覆铜填充，短路定位可能不完整');
  for (const fill of withContourWidth(parsePoured(data.poured ?? []), data.pours)) {
    const layer = order.get(fill.layer);
    if (layer === undefined) throw new Error(`覆铜 ${fill.primitiveId} 不在叠层的铜层上`);
    copper.push({
      layer,
      net: pourNets.get(fill.pourId) ?? null,
      polygons: pouredPolygons(fill, union),
    });
  }
  for (const fill of rows(data.fills, 'fills')) {
    if (fill.Layer === multiLayer && netOf(fill) === null) contour(fill, 'ComplexPolygon', cutouts);
    const layer = order.get(numeric(fill.Layer, 'Layer'));
    if (layer === undefined) continue;
    const source = record(fill.ComplexPolygon, 'ComplexPolygon').polygonSource;
    copper.push({
      layer,
      net: netOf(fill),
      polygons: union([{ outer: parsePolygonPath(source, idOf(fill)).map(toNm), holes: [] }]),
    });
  }
  return {
    source: 'eda',
    outline,
    cutouts: complete && outline ? cutouts : undefined,
    components,
    copperLayers,
    pins,
    holes,
    copper,
    tracks,
    warnings,
  };
}
