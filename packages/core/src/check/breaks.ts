import { intersection } from '../geometry/boolean.ts';
import { area, pointInPolygon } from '../geometry/measure.ts';
import type { Point } from '../geometry/types.ts';
import { around, holeToleranceNm, type Landing } from './common.ts';
import { nearestGap, representativePoint } from './gap.ts';
import type { PhysicalBoard, PhysicalIsland } from './physical.ts';
import type { DesignReference, ReferenceHole } from './reference.ts';
import { UnionFind } from './union-find.ts';

/** 没有直接证据的跨层断口排在同层断口之后。 */
const crossLayerPenaltyNm = 1e12;

/** 同一设计网络在物理上分开的一片。没有引脚的片只用来帮助定位。 */
export interface Piece {
  root: number;
  landings: Landing[];
}

export interface Break {
  from: Piece;
  to: Piece;
  a: Point;
  b: Point;
  distanceNm: number;
  layer: number | null;
  kind: 'gap' | 'missing_hole' | 'missing_interlayer';
  hole?: ReferenceHole;
}

type Spot = Omit<Break, 'from' | 'to'> & { weight: number };

/** 没有引脚但属于本网络的铜。漏掉它们时，断成三截的走线会量到别处。 */
function strayPieces(
  board: PhysicalBoard,
  reference: DesignReference,
  net: string,
  known: Set<number>,
): Piece[] {
  const pieces: Piece[] = [];
  for (const { layer, net: owner, polygons } of reference.copper) {
    if (owner !== net) continue;
    for (const polygon of polygons) {
      const p = representativePoint(polygon);
      for (const island of board.search(layer, around(p))) {
        const root = board.nets.find(island.node);
        if (known.has(root) || !pointInPolygon(p, island)) continue;
        known.add(root);
        pieces.push({ root, landings: [] });
      }
    }
  }
  return pieces;
}

function crossLayerSpot(left: PhysicalIsland[], right: PhysicalIsland[]): Spot {
  const common = intersection(left, right).sort((a, b) => area(b) - area(a))[0];
  const p = common && representativePoint(common);
  const { a, b, distanceNm } = p ? { a: p, b: p, distanceNm: 0 } : nearestGap(left, right)!;
  const weight = crossLayerPenaltyNm + distanceNm;
  return { a, b, distanceNm, weight, layer: null, kind: 'missing_interlayer' };
}

/**
 * 各片之间取最小生成树，每条边是一处断口。候选位置按证据强弱排序：
 * 工程有而文件没有的孔、两层走线端点重合却没有孔、同层最近点对、跨层重叠。
 * 最后剪掉不通向引脚的分支。taken 为其他网络引脚所在的片，不参与搭桥。
 */
export function locateBreaks(
  board: PhysicalBoard,
  reference: DesignReference,
  net: string,
  pinned: readonly Piece[],
  missing: readonly ReferenceHole[],
  taken: Iterable<number>,
): Break[] {
  const pieces = [
    ...pinned,
    ...strayPieces(board, reference, net, new Set([...taken, ...pinned.map((p) => p.root)])),
  ];
  const islands = new Map(pieces.map((p) => [p.root, [] as PhysicalIsland[]]));
  for (const island of board.layers.flat()) islands.get(board.nets.find(island.node))?.push(island);
  const covers = ({ root }: Piece, p: Point, layer?: number) =>
    islands
      .get(root)!
      .some((i) => (layer === undefined || i.layer === layer) && pointInPolygon(p, i));
  const ends = reference.tracks
    .filter((t) => t.net === net)
    .flatMap(({ start, end, layer }) => [start, end].map((point) => ({ point, layer })));

  const spot = (from: Piece, to: Piece): Spot => {
    const at = (p: Point) => ({ a: p, b: p, distanceNm: 0, layer: null });
    const hole = missing.find((h) => covers(from, h.at) && covers(to, h.at));
    if (hole) return { ...at(hole.at), weight: 0, kind: 'missing_hole', hole };
    const joint = ends.find(
      (e) =>
        covers(from, e.point, e.layer) &&
        ends.some(
          (o) =>
            o.layer !== e.layer &&
            Math.hypot(o.point.x - e.point.x, o.point.y - e.point.y) <= holeToleranceNm &&
            covers(to, o.point, o.layer),
        ),
    );
    if (joint) return { ...at(joint.point), weight: 1, kind: 'missing_interlayer' };
    let best: Spot | undefined;
    for (let layer = 1; layer <= board.copperLayers; layer++) {
      const onLayer = ({ root }: Piece) => islands.get(root)!.filter((i) => i.layer === layer);
      const gap = nearestGap(onLayer(from), onLayer(to));
      if (gap && (!best || gap.distanceNm < best.weight))
        best = { ...gap, weight: gap.distanceNm, layer, kind: 'gap' };
    }
    return best ?? crossLayerSpot(islands.get(from.root)!, islands.get(to.root)!);
  };

  const edges = pieces.flatMap((from, i) =>
    pieces.slice(i + 1).map((to, j) => ({ from, to, i, j: i + 1 + j, ...spot(from, to) })),
  );
  edges.sort((a, b) => a.weight - b.weight);
  const sets = new UnionFind(pieces.length);
  let tree = edges.filter(({ i, j }) => sets.join(i, j));
  for (;;) {
    const degree = new Map<Piece, number>();
    for (const { from, to } of tree)
      for (const p of [from, to]) degree.set(p, (degree.get(p) ?? 0) + 1);
    const deadEnd = (p: Piece) => !p.landings.length && degree.get(p) === 1;
    const kept = tree.filter(({ from, to }) => !deadEnd(from) && !deadEnd(to));
    if (kept.length === tree.length) return tree;
    tree = kept;
  }
}
