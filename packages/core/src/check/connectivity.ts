import { intersection } from '../geometry/boolean.ts';
import { area, boundsOf, pointInPolygon } from '../geometry/measure.ts';
import { locateBreaks, type Break, type Piece } from './breaks.ts';
import {
  around,
  boardLayerName,
  findHole,
  groupBy,
  holeToleranceNm,
  netKey,
  netLabel,
  refOf,
  uniqueSorted,
  type Landing,
} from './common.ts';
import { regionOf, toMm, type FindingDraft } from './findings.ts';
import { middle, representativePoint } from './gap.ts';
import type { PhysicalBoard } from './physical.ts';
import type { DesignReference, ReferencePin } from './reference.ts';
import { locateShorts } from './shorts.ts';
import { UnionFind } from './union-find.ts';

export interface ConnectivityOptions {
  /** 允许短接的网络组，例如 [['AGND', 'GND']]。 */
  allowedShorts?: readonly (readonly string[])[];
  /** 网络短接器件的位号，其各引脚的网络允许短接。 */
  netTieRefs?: readonly string[];
}

export interface ConnectivityStats {
  /** 各铜层的铜岛数，从顶层到底层。 */
  islands: number[];
  holes: number;
  platedHoles: number;
  pins: number;
  nets: number;
  /** 由图形和钻孔重建出的、互不相连的铜的数目。 */
  physicalNets: number;
}

/** 焊盘外形被铜覆盖不足一半，按缺焊盘处理。 */
const minCoverage = 0.5;

/** 引脚落位。同一焊盘上的几块铜在焊接后相连，因此合并。 */
function landPins(
  board: PhysicalBoard,
  pins: readonly ReferencePin[],
  findings: FindingDraft[],
  useShape: boolean,
) {
  const landings: Landing[] = [];
  for (const pin of pins) {
    const ref = refOf(pin);
    const shape = useShape ? pin.shape : undefined;
    for (const layer of pin.layers) {
      const candidates = board.search(layer, shape ? boundsOf(shape.outer) : around(pin.at));
      let hits: typeof candidates;
      let coverage: number;
      if (shape) {
        const full = area(shape);
        const covered = candidates.map((island) =>
          intersection([shape], [island]).reduce((sum, p) => sum + area(p), 0),
        );
        hits = candidates.filter((_, i) => covered[i]! > full * 0.01);
        coverage = covered.reduce((sum, a) => sum + a, 0) / full;
      } else {
        hits = candidates.filter((island) => pointInPolygon(pin.at, island));
        coverage = hits.length ? 1 : 0;
      }
      const name = boardLayerName(board, layer);
      if (coverage < minCoverage)
        findings.push({
          code: 'N3',
          severity: 'error',
          kind: 'missing_pad',
          message: `${ref} 在 ${name} 层的焊盘${hits.length ? '铜皮残缺' : '没有铜'}`,
          layer: name,
          at: toMm(pin.at),
          nets: pin.net === null ? [] : [pin.net],
          refs: [ref],
          evidence: { coverage: Number(coverage.toFixed(4)) },
          hint: '检查该层是否漏导出、导出后被修改，或焊盘所在层是否正确。',
        });
      if (!hits.length) continue;
      const node = hits[0]!.node;
      for (const island of hits) board.nets.join(node, island.node);
      landings.push({ net: netKey(pin), ref, layer, at: pin.at, node });
    }
  }
  return landings;
}

/** 把允许短接的网络归到同一组，返回网络所属的组名。 */
function shortGroups(pins: readonly ReferencePin[], options: ConnectivityOptions) {
  const ids = new Map<string, number>();
  const sets = new UnionFind();
  const allow = (nets: readonly string[]) => {
    const members = nets.map((net) => {
      const id = ids.get(net) ?? sets.add();
      ids.set(net, id);
      return id;
    });
    for (const id of members) sets.join(members[0]!, id);
  };
  for (const nets of options.allowedShorts ?? []) allow(nets);
  for (const tie of options.netTieRefs ?? [])
    allow(pins.flatMap((p) => (p.ref === tie && p.net !== null ? [p.net] : [])));
  return (net: string) => {
    const id = ids.get(net);
    return id === undefined ? net : sets.find(id);
  };
}

/**
 * 错连：引脚离开了本网络的主体，落进另一个网络的主体。
 * 两边引脚数相同时分不清谁接错了，按断路加短路报告。
 */
function findMisplaced(
  board: PhysicalBoard,
  byRoot: Map<number, Landing[]>,
  byNet: Map<string, Landing[]>,
  groupOf: (net: string) => string | number,
) {
  const main = new Map<string, { root: number; size: number }>();
  for (const [net, list] of byNet) {
    const pieces = [...groupBy(list, (l) => board.nets.find(l.node))];
    pieces.sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
    main.set(net, { root: pieces[0]![0], size: pieces[0]![1].length });
  }
  const misplaced = new Map<Landing, string>();
  for (const [root, list] of byRoot) {
    const members = [...groupBy(list, (l) => l.net)];
    for (const [net, own] of members) {
      const home = main.get(net)!;
      if (home.root === root || home.size <= own.length) continue;
      const host = members
        .filter(([other, l]) => main.get(other)!.root === root && l.length > own.length)
        .sort((a, b) => b[1].length - a[1].length)[0];
      if (host && groupOf(host[0]) !== groupOf(net))
        for (const landing of own) misplaced.set(landing, host[0]);
    }
  }
  return misplaced;
}

function breakFinding(board: PhysicalBoard, net: string, b: Break): FindingDraft {
  const refs = [b.from, b.to].map((p) => uniqueSorted(p.landings.map((l) => l.ref)));
  const what = {
    gap: `铜皮断开，间隙 ${(b.distanceNm / 1e6).toFixed(3)} mm`,
    missing_hole: `钻孔文件缺少 ${b.hole?.label ?? ''} 的金属化孔`,
    missing_interlayer: '上下层的铜之间没有金属化孔相连',
  }[b.kind];
  return {
    code: 'N1',
    severity: 'error',
    kind: b.kind,
    message: `网络 ${netLabel(net)} 断路：${what}`,
    layer: boardLayerName(board, b.layer),
    at: toMm(middle(b.a, b.b)),
    ...(b.kind === 'missing_interlayer' ? { approximate: true } : {}),
    region: regionOf(boundsOf([b.a, b.b])),
    nets: [netLabel(net)],
    refs: uniqueSorted(refs.flat()),
    evidence: {
      sideA: refs[0],
      sideB: refs[1],
      pointA: toMm(b.a),
      pointB: toMm(b.b),
      gap_mm: b.distanceNm / 1e6,
    },
    hint:
      b.kind === 'gap'
        ? '检查断口处是否漏了走线，或覆铜没有连上。'
        : '检查是否漏传钻孔文件，或过孔在导出后被删除。',
  };
}

/** N5：没有引脚的铜，以及只有一层接了铜的过孔。都不影响连通。 */
function findFloating(
  board: PhysicalBoard,
  reference: DesignReference,
  pinned: ReadonlyMap<number, unknown>,
): FindingDraft[] {
  const floating = board.layers.flat().filter((i) => !pinned.has(board.nets.find(i.node)));
  const copper = [...groupBy(floating, (i) => board.nets.find(i.node)).values()].map(
    (islands): FindingDraft => {
      const largest = islands.reduce((a, b) => (b.areaNm2 > a.areaNm2 ? b : a));
      return {
        code: 'N5',
        severity: 'info',
        kind: 'floating_copper',
        message: '孤铜：没有接到任何引脚',
        layer: boardLayerName(board, largest.layer),
        at: toMm(representativePoint(largest)),
        region: regionOf(largest.bounds),
        nets: [],
        refs: [],
        evidence: {
          islands: islands.length,
          area_mm2: islands.reduce((sum, i) => sum + i.areaNm2, 0) / 1e12,
        },
        hint: '确认是否为有意保留的铜（文字、标记）。',
      };
    },
  );
  const vias = reference.holes.flatMap((via): FindingDraft[] => {
    const hole = via.kind === 'via' && via.padDiameterNm ? findHole(board.holes, via) : undefined;
    if (!hole) return [];
    // 铜岛不比过孔焊盘大，说明这一层除过孔自身外没有接线。
    const limit = via.padDiameterNm! + 2 * holeToleranceNm;
    const used = hole.contacts.filter(
      ({ bounds: b }) => b.maxX - b.minX > limit || b.maxY - b.minY > limit,
    );
    if (new Set(used.map((i) => i.layer)).size > 1) return [];
    const layer = used[0] ? boardLayerName(board, used[0].layer) : null;
    return [
      {
        code: 'N5',
        severity: 'info',
        kind: 'dangling_via',
        message: layer ? `悬空过孔：只接到 ${layer} 层` : '悬空过孔：没有接到任何铜',
        layer,
        at: toMm(via.at),
        nets: via.net === null ? [] : [via.net],
        refs: [],
        evidence: { diameter_mm: via.diameterNm / 1e6 },
        hint: '多余的过孔不影响连通，可以删除。',
      },
    ];
  });
  return copper.concat(vias);
}

/** 把物理连接与设计网络逐网络比对，给出 N1、N2、N3、N5（PLAN §8.5）。 */
export function checkConnectivity(
  board: PhysicalBoard,
  reference: DesignReference,
  options: ConnectivityOptions = {},
): { findings: FindingDraft[]; stats: ConnectivityStats } {
  if (board.copperLayers !== reference.copperLayers)
    return {
      findings: [
        {
          code: 'F1',
          severity: 'error',
          kind: 'layer_count',
          message: `生产文件有 ${board.copperLayers} 个铜层，设计有 ${reference.copperLayers} 个铜层`,
          layer: null,
          at: null,
          nets: [],
          refs: [],
          evidence: { actual: board.copperLayers, expected: reference.copperLayers },
          hint: '核对叠层并重新导出。',
        },
      ],
      stats: {
        islands: board.layers.map((l) => l.length),
        holes: board.holes.length,
        platedHoles: board.holes.filter((h) => h.plated).length,
        pins: reference.pins.length,
        nets: 0,
        physicalNets: 0,
      },
    };
  const findings: FindingDraft[] = [];
  const landings = landPins(board, reference.pins, findings, reference.source === 'eda');
  // 落位时会合并铜岛，之后物理网络不再变化。
  const rootOf = (l: { node: number }) => board.nets.find(l.node);
  const byNet = groupBy(landings, (l) => l.net);
  const byRoot = groupBy(landings, rootOf);
  const groupOf = shortGroups(reference.pins, options);

  const misplaced = findMisplaced(board, byRoot, byNet, groupOf);
  for (const [l, host] of misplaced)
    findings.push({
      code: 'N3',
      severity: 'error',
      kind: 'wrong_net',
      message: `${l.ref} 应接 ${netLabel(l.net)}，实际接到 ${netLabel(host)}`,
      layer: boardLayerName(board, l.layer),
      at: toMm(l.at),
      nets: [netLabel(l.net), netLabel(host)],
      refs: [l.ref],
      evidence: { expected: netLabel(l.net), actual: netLabel(host) },
      hint: '检查该引脚附近的走线是否接错，或导出后是否改过网络。',
    });

  const missing = reference.holes.filter((h) => h.plated && !findHole(board.holes, h));
  const explained = new Set<unknown>();
  for (const [net, list] of byNet) {
    const pieces = [
      ...groupBy(
        list.filter((l) => !misplaced.has(l)),
        rootOf,
      ),
    ].map(([root, landings]): Piece => ({ root, landings }));
    if (pieces.length < 2) continue;
    for (const b of locateBreaks(board, reference, net, pieces, missing, byRoot.keys())) {
      explained.add(b.hole);
      findings.push(breakFinding(board, net, b));
    }
  }
  for (const hole of missing) {
    if (explained.has(hole)) continue;
    findings.push({
      code: 'N1',
      severity: 'warning',
      kind: 'missing_hole_redundant',
      message: `钻孔文件缺少 ${hole.label} 的金属化孔，网络仍由其他路径连通`,
      layer: null,
      at: toMm(hole.at),
      nets: hole.net === null ? [] : [hole.net],
      refs: hole.kind === 'pad' ? [hole.label] : [],
      evidence: { diameter_mm: hole.diameterNm / 1e6 },
      hint: '检查是否漏传钻孔文件，或过孔在导出后被删除。',
    });
  }

  for (const [root, members] of byRoot) {
    const nets = new Set(members.filter((l) => !misplaced.has(l)).map((l) => l.net));
    const groups = [...groupBy([...nets].sort(), groupOf).values()];
    if (groups.length > 1) findings.push(...locateShorts(board, reference, root, groups, members));
  }
  findings.push(...findFloating(board, reference, byRoot));

  const named = reference.pins.flatMap((p) => (p.net === null ? [] : [p.net]));
  return {
    findings,
    stats: {
      islands: board.layers.map((l) => l.length),
      holes: board.holes.length,
      platedHoles: board.holes.filter((h) => h.plated).length,
      pins: reference.pins.length,
      nets: new Set(named).size,
      physicalNets: new Set(board.layers.flat().map(rootOf)).size,
    },
  };
}
