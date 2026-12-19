import { difference, intersection, offset, union } from '../geometry/boolean.ts';
import { area, boundsOf } from '../geometry/measure.ts';
import type { Bounds, Point, Polygon } from '../geometry/types.ts';
import { boardLayerName, netKey, netLabel, uniqueSorted, type Landing } from './common.ts';
import { regionOf, toMm, type FindingDraft, type FindingRegion } from './findings.ts';
import { middle, representativePoint } from './gap.ts';
import type { PhysicalBoard } from './physical.ts';
import type { DesignReference } from './reference.ts';
import { UnionFind } from './union-find.ts';

/** 期望铜皮与文件铜皮分别离散，留 5 µm，避免把边界误差当成多余的铜。 */
const copperToleranceNm = 5_000;
/** 小于 1 µm² 的重叠视为离散误差。 */
const minOverlapNm2 = 1e6;

const overlaps = (a: Bounds, b: Bounds) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

interface Bridge {
  nets: string[];
  layer: number | null;
  at: Point;
  kind: 'bridge' | 'bridge_hole' | 'unlocated';
  region: FindingRegion;
  approximate?: boolean;
  evidence: Record<string, unknown>;
}

/**
 * 一块物理网络里有多组互不允许短接的设计网络，找出把它们连起来的铜（PLAN §8.5）。
 * groups 的每一项是彼此允许短接的网络。每处桥接给一条结果，保证每组网络至少出现一次。
 */
export function locateShorts(
  board: PhysicalBoard,
  reference: DesignReference,
  root: number,
  groups: readonly string[][],
  members: readonly Landing[],
): FindingDraft[] {
  const groupOf = new Map(groups.flatMap((nets, i) => nets.map((net) => [net, i] as const)));
  const joined = new UnionFind(groups.length);
  const bridges: Bridge[] = [];
  const add = (bridge: Bridge) => {
    const ids = bridge.nets.map((net) => groupOf.get(net)!);
    for (const id of ids) joined.join(ids[0]!, id);
    bridges.push(bridge);
  };

  const expected = new Map<number, Map<string, Polygon[]>>();
  const layers = reference.source === 'ipc356' ? 0 : board.copperLayers;
  for (let layer = 1; layer <= layers; layer++) {
    const islands = board.layers[layer - 1]!.filter((i) => board.nets.find(i.node) === root);
    if (!islands.length) continue;
    // 期望铜皮按网络归组。无网络的引脚没有网络名，用焊盘外形充当。
    const copper = new Map<string, Polygon[]>();
    const collect = (net: string, polygons: Polygon[]) => {
      const near = polygons.filter(({ outer }) => {
        const b = boundsOf(outer);
        return islands.some((i) => overlaps(i.bounds, b));
      });
      if (near.length) copper.set(net, (copper.get(net) ?? []).concat(near));
    };
    for (const c of reference.copper)
      if (c.layer === layer && c.net !== null) collect(c.net, c.polygons);
    for (const pin of reference.pins)
      if (pin.net === null && pin.shape && pin.layers.includes(layer))
        collect(netKey(pin), [pin.shape]);
    for (const [net, polygons] of copper) copper.set(net, union(polygons));
    const all = [...copper.values()].flat();
    const involved = [...copper].filter(([net]) => groupOf.has(net));
    expected.set(layer, new Map(involved));

    // 一类是文件里有、任何网络都不该有的铜，另一类是两个网络的期望铜皮重叠。
    const regions = difference(islands, offset(union(all), copperToleranceNm));
    for (const [i, [a, left]] of involved.entries())
      for (const [b, right] of involved.slice(i + 1))
        if (groupOf.get(a) !== groupOf.get(b))
          regions.push(...intersection(intersection(left, right), islands));
    const grown = involved.map(
      ([net, polygons]) => [net, offset(polygons, 2 * copperToleranceNm)] as const,
    );
    for (const region of union(regions)) {
      if (area(region) < minOverlapNm2) continue;
      const nets = grown
        .filter(([, polygons]) => intersection([region], polygons).length)
        .map(([net]) => net);
      if (new Set(nets.map((net) => groupOf.get(net))).size < 2) continue;
      const area_mm2 = area(region) / 1e12;
      add({
        nets: uniqueSorted(nets),
        layer,
        at: representativePoint(region),
        kind: 'bridge',
        region: {
          ...regionOf(boundsOf(region.outer)),
          outline: region.outer.map(toMm),
          area_mm2,
        },
        evidence: { bridge_area_mm2: area_mm2 },
      });
    }
  }

  // 金属化孔把不同层、不同网络的铜连在一起。
  for (const hole of board.holes) {
    if (!hole.contacts.length || board.nets.find(hole.contacts[0]!.node) !== root) continue;
    const nets = new Set<string>();
    for (const { layer } of hole.contacts)
      for (const [net, polygons] of expected.get(layer) ?? [])
        if (intersection([hole.polygon], polygons).length) nets.add(net);
    const ids = new Set([...nets].map((net) => joined.find(groupOf.get(net)!)));
    if (ids.size < 2) continue;
    const { fileName: file, line, diameterNm } = hole;
    add({
      nets: uniqueSorted(nets),
      layer: null,
      at: hole.at,
      kind: 'bridge_hole',
      region: regionOf(hole.bounds),
      evidence: { hole: { file, line, diameter_mm: diameterNm / 1e6 } },
    });
  }

  // 还有没解释清楚的网络时，取两网最近的一对引脚作为近似位置，不漏报。
  for (let i = 1; i < groups.length; i++) {
    if (joined.find(i) === joined.find(0)) continue;
    const side = (j: number) =>
      members.filter((l) => {
        const id = groupOf.get(l.net);
        return id !== undefined && joined.find(id) === joined.find(j);
      });
    let best: { a: Landing; b: Landing; d: number } | undefined;
    for (const a of side(i))
      for (const b of side(0)) {
        const d = Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y);
        if (!best || d < best.d) best = { a, b, d };
      }
    const { a, b } = best!;
    add({
      nets: [a.net, b.net],
      layer: a.layer === b.layer ? a.layer : null,
      at: middle(a.at, b.at),
      kind: 'unlocated',
      approximate: true,
      region: regionOf(boundsOf([a.at, b.at])),
      evidence: { note: '没有找到桥接铜皮，位置取两网最近的一对引脚' },
    });
  }

  return bridges.map(({ nets, layer, at, ...rest }) => ({
    code: 'N2',
    severity: 'error',
    message: `网络 ${nets.map(netLabel).join('、')} 短路`,
    layer: boardLayerName(board, layer),
    at: toMm(at),
    nets: nets.map(netLabel),
    refs: uniqueSorted(members.filter((l) => nets.includes(l.net)).map((l) => l.ref)),
    hint: '检查桥接区域的走线、覆铜或填充；若是有意短接，请加入允许短接的网络。',
    ...rest,
  }));
}
