import { difference, intersection } from '../geometry/boolean.ts';
import { renderDrills } from '../geometry/drills.ts';
import { splitIslands } from '../geometry/islands.ts';
import { renderLayer } from '../geometry/layer.ts';
import { area, boundsOf, distanceToPolygon } from '../geometry/measure.ts';
import { spatialIndex } from '../geometry/spatial.ts';
import type { Bounds, GeometryOptions, Island, Point, Polygon } from '../geometry/types.ts';
import type {
  DrillHole,
  DrillPoint,
  DrillRoute,
  DrillSlot,
  MergedDrill,
  MergedDrills,
} from '../model/excellon.ts';
import type { GerberFile } from '../model/gerber.ts';
import { UnionFind } from './union-find.ts';

export interface CopperInput {
  fileName: string;
  gerber: GerberFile;
}

export interface PhysicalIsland extends Island {
  /** 铜层序号，从 1 起。 */
  layer: number;
  /** 并查集中的节点号。 */
  node: number;
}

export interface PhysicalHole {
  at: Point;
  diameterNm: number;
  /** 圆孔可以直接用圆心距判断，槽和铣削路径要做布尔运算。 */
  round: boolean;
  plated: boolean;
  polygon: Polygon;
  bounds: Bounds;
  from: number;
  to: number;
  fileName: string;
  line: number;
  /** 孔壁接触到的铜岛。非金属化孔恒为空。 */
  contacts: PhysicalIsland[];
}

/** 只由铜层图形和钻孔得到的物理连接，不含任何设计信息。 */
export interface PhysicalBoard {
  copperLayers: number;
  layers: PhysicalIsland[][];
  holes: PhysicalHole[];
  nets: UnionFind;
  /** layer 从 1 起。 */
  search: (layer: number, box: Bounds) => PhysicalIsland[];
  warnings: string[];
}

// 点的包含判定只接受整数坐标。
const middle = (a: DrillPoint, b: DrillPoint): Point => ({
  x: Math.round((a.xNm + b.xNm) / 2),
  y: Math.round((a.yNm + b.yNm) / 2),
});

function holeRecords(
  drills: MergedDrills,
  copperLayers: number,
  options: GeometryOptions,
  warnings: string[],
): PhysicalHole[] {
  const records: PhysicalHole[] = [];
  const add = (
    item: MergedDrill<DrillHole | DrillSlot | DrillRoute>,
    drawn: { holes?: DrillHole[]; slots?: DrillSlot[]; routes?: DrillRoute[] },
    at: Point,
  ) => {
    const { fileName, line } = item.sources[0]!;
    const pair = item.layerPair;
    const span = pair && pair !== 'through' ? pair : { from: 1, to: copperLayers };
    if (span.to > copperLayers)
      throw new Error(
        `${fileName}:${line} 钻孔层对 ${span.from}-${span.to} 超出 ${copperLayers} 层板`,
      );
    if (item.plated === null) warnings.push(`${fileName}:${line} 金属化状态未知，按非金属化处理`);
    const image = renderDrills({ holes: [], slots: [], routes: [], ...drawn, fileName }, options);
    for (const polygon of image)
      records.push({
        at,
        diameterNm: item.diameterNm,
        round: drawn.holes !== undefined,
        plated: item.plated === true,
        polygon,
        bounds: boundsOf(polygon.outer),
        ...span,
        fileName,
        line,
        contacts: [],
      });
  };
  for (const hole of drills.holes) add(hole, { holes: [hole] }, { x: hole.xNm, y: hole.yNm });
  for (const slot of drills.slots) {
    const { start, end } = slot;
    add(slot, { slots: [slot] }, middle(start, end));
  }
  for (const route of drills.routes)
    add(route, { routes: [route] }, { x: route.start.xNm, y: route.start.yNm });
  return records;
}

/** 孔壁与铜岛相接：铜岛伸进孔内，且没有被孔整个钻掉。 */
function touches(hole: PhysicalHole, island: PhysicalIsland): boolean {
  if (hole.round) {
    if (distanceToPolygon(hole.at, island) >= hole.diameterNm / 2) return false;
  } else if (!intersection([hole.polygon], [island]).length) return false;
  const a = island.bounds,
    b = hole.bounds;
  if (a.minX < b.minX || a.maxX > b.maxX || a.minY < b.minY || a.maxY > b.maxY) return true;
  return difference([island], [hole.polygon]).length > 0;
}

const totalArea = (polygons: Polygon[]) => polygons.reduce((sum, p) => sum + area(p), 0);

/**
 * PLAN §8。铜层按给定次序从顶到底。非金属化孔、挖槽和板外的铜先切除，
 * 因为它们可能切断走线；金属化孔的孔壁把各层相接的铜岛连在一起。
 */
export function buildPhysicalBoard(
  copper: readonly CopperInput[],
  drills: MergedDrills,
  profile: Polygon,
  options: GeometryOptions = {},
): PhysicalBoard {
  const warnings: string[] = [];
  const copperLayers = copper.length;
  const holes = holeRecords(drills, copperLayers, options, warnings);
  const nets = new UnionFind();
  const layers = copper.map(({ gerber, fileName }, index) => {
    const layer = index + 1;
    const image = renderLayer(gerber, { ...options, fileName, warnings });
    const clipped = intersection(image, [{ outer: profile.outer, holes: [] }]);
    const lost = totalArea(image) - totalArea(clipped);
    if (lost > 1e9) warnings.push(`${fileName} 有 ${(lost / 1e12).toFixed(3)} mm² 铜皮在板框之外`);
    const remaining = difference(clipped, [
      ...profile.holes.map((outer) => ({ outer, holes: [] })),
      ...holes.filter((h) => !h.plated && h.from <= layer && h.to >= layer).map((h) => h.polygon),
    ]);
    return splitIslands(remaining).map((island): PhysicalIsland => ({
      ...island,
      layer,
      node: nets.add(),
    }));
  });
  const indexes = layers.map((islands) => spatialIndex(islands));
  const search = (layer: number, box: Bounds) => indexes[layer - 1]?.(box) ?? [];
  for (const hole of holes) {
    if (!hole.plated) continue;
    for (let layer = hole.from; layer <= hole.to; layer++)
      hole.contacts.push(...search(layer, hole.bounds).filter((island) => touches(hole, island)));
    for (const island of hole.contacts) nets.join(hole.contacts[0]!.node, island.node);
  }
  return { copperLayers, layers, holes, nets, search, warnings };
}
