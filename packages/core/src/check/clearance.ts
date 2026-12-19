import { intersection } from '../geometry/boolean.ts';
import { area, boundsOf, pointInPolygon } from '../geometry/measure.ts';
import {
  copperDistanceIndex,
  measureSurfacePaths,
  type SurfacePath,
} from '../geometry/surface-path.ts';
import type { Point, Polygon } from '../geometry/types.ts';
import { around, netKey, uniqueSorted } from './common.ts';
import { regionOf, toMm, type FindingDraft, type PositionMm } from './findings.ts';
import { representativePoint } from './gap.ts';
import type { PhysicalBoard } from './physical.ts';
import { layerName, type DesignReference } from './reference.ts';
import { UnionFind } from './union-find.ts';

export interface ClearanceConfig {
  groups: Record<string, string[]>;
  slotWidthMm: number;
  rules: { between: [string, string]; clearanceMm?: number; creepageMm?: number }[];
}

export interface DistanceReading {
  requiredMm: number;
  /** null 表示板面被完全隔断，不存在有限的同面路径。 */
  actualMm: number | null;
  start: PositionMm | null;
  end: PositionMm | null;
  path: PositionMm[];
  status: 'pass' | 'fail' | 'no_path';
}

export interface ClearanceMeasurement {
  ruleIndex: number;
  between: [string, string];
  layer: string;
  status: 'pass' | 'fail' | 'not_run';
  reason?: string;
  clearance?: DistanceReading;
  creepage?: DistanceReading;
}

export interface ClearanceResult {
  findings: FindingDraft[];
  measurements: ClearanceMeasurement[];
  /** 包括未被规则引用的错误分组，非空时不能将整组检查判为通过。 */
  configurationErrors: string[];
}

// 与连通性核对一致，EDA 焊盘覆盖超过自身面积 1% 的岛参与落位，IPC 只用中心。
// 另建并查集，避免调用顺序改变物理板。跨层连通只采信实际金属化孔接触。
function assignNets(board: PhysicalBoard, reference: DesignReference) {
  const islands = board.layers.flat();
  const sets = new UnionFind(islands.length);
  for (const island of islands) sets.join(island.node, board.nets.find(island.node));
  const pins: { node: number; net: string }[] = [];
  for (const pin of reference.pins) {
    const shape = reference.source === 'eda' ? pin.shape : undefined;
    const box = shape ? boundsOf(shape.outer) : around(pin.at);
    const threshold = shape ? area(shape) * 0.01 : 0;
    for (const layer of pin.layers) {
      const hits = board
        .search(layer, box)
        .filter((island) =>
          shape
            ? intersection([shape], [island]).reduce((sum, p) => sum + area(p), 0) > threshold
            : pointInPolygon(pin.at, island),
        );
      const first = hits[0];
      if (!first) continue;
      for (const hit of hits) sets.join(first.node, hit.node);
      pins.push({ node: first.node, net: netKey(pin) });
    }
  }
  const named = new Map<number, Set<string>>();
  for (const pin of pins) {
    const root = sets.find(pin.node);
    const names = named.get(root) ?? new Set<string>();
    names.add(pin.net);
    named.set(root, names);
  }
  return (node: number) => named.get(sets.find(node));
}

function face(board: PhysicalBoard, layer: number, namesOf: ReturnType<typeof assignNets>) {
  const floating: Polygon[] = [];
  const copper = new Map<string, Polygon[]>();
  function add(p: Polygon, node?: number) {
    const names = node === undefined ? undefined : namesOf(node);
    if (!names) {
      floating.push(p);
      return;
    }
    for (const name of names) {
      const list = copper.get(name) ?? [];
      list.push(p);
      copper.set(name, list);
    }
  }
  for (const island of board.layers[layer - 1]!) add(island, island.node);
  const cuts = [];
  for (const h of board.holes) {
    if (h.from > layer || h.to < layer) continue;
    if (!h.plated) cuts.push({ polygon: h.polygon, diameterNm: h.diameterNm });
    // 从板面外部接近时，最先到达孔壁，填实孔内不改变到孔壁的最小距离。
    else add(h.polygon, h.contacts[0]?.node);
  }
  return {
    layer: layerName(layer, board.copperLayers),
    floating,
    cuts,
    group: (names: string[]) => [...new Set(names.flatMap((name) => copper.get(name) ?? []))],
  };
}

// 沿折线累计到全长的一半，避免直取首尾中点把标记落在被绕开的槽里。
function halfway({ points, lengthNm }: SurfacePath): Point {
  let rest = lengthNm / 2;
  let a = points[0]!;
  for (const b of points.slice(1)) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (rest <= len) {
      const t = len ? rest / len : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    rest -= len;
    a = b;
  }
  return a;
}

function reading(
  code: 'C1' | 'C2',
  requiredMm: number,
  path: SurfacePath | null,
  measurement: ClearanceMeasurement,
  nets: string[],
  out: FindingDraft[],
): DistanceReading {
  if (!path)
    return { requiredMm, actualMm: null, start: null, end: null, path: [], status: 'no_path' };
  const actualMm = path.lengthNm / 1e6;
  const points = path.points.map(toMm);
  // 只容忍计算尾差，不按报告显示精度舍入后比较。
  const fail = actualMm + 1e-9 < requiredMm;
  if (fail) {
    const { layer, between, ruleIndex } = measurement;
    const title = code === 'C1' ? '电气间隙' : '爬电距离';
    measurement.status = 'fail';
    out.push({
      code,
      severity: 'error',
      kind: code === 'C1' ? 'clearance' : 'creepage',
      message: `${layer} 面 ${between.join(' 与 ')} 的${title}为 ${actualMm.toFixed(6)} mm，要求至少 ${requiredMm} mm`,
      layer,
      at: toMm(halfway(path)),
      region: regionOf(boundsOf(path.points)),
      nets,
      refs: [],
      evidence: {
        ruleIndex,
        between,
        layer,
        required_mm: requiredMm,
        actual_mm: actualMm,
        path: points,
        location: '沿最短路径累计至全长的一半',
      },
      hint:
        code === 'C1'
          ? '增大两组铜的直线间距，开槽不增加电气间隙。'
          : '增大铜间距，或检查开槽宽度和槽端的绕行距离。',
    });
  }
  return {
    requiredMm,
    actualMm,
    start: points[0]!,
    end: points.at(-1)!,
    path: points,
    status: fail ? 'fail' : 'pass',
  };
}

function valid(n: number) {
  return Number.isFinite(n) && n >= 0;
}

/** 每条规则独立判定两个外层。缺铜与有铜但无路径分别报告。 */
export function checkClearance(
  board: PhysicalBoard,
  reference: DesignReference,
  profile: Polygon,
  config: ClearanceConfig,
): ClearanceResult {
  const { groups, rules, slotWidthMm } = config;
  const findings: FindingDraft[] = [],
    measurements: ClearanceMeasurement[] = [];
  const errors = new Set<string>();
  const known = new Set(
    [...reference.pins, ...reference.holes, ...reference.copper, ...reference.tracks].map(
      (p) => p.net,
    ),
  );
  const invalid = new Map<string, string>();
  for (const [name, nets] of Object.entries(groups)) {
    const missing = nets.filter((net) => !known.has(net));
    if (!nets.length) invalid.set(name, `分组 ${name} 为空`);
    if (missing.length) invalid.set(name, `分组 ${name} 在设计中找不到网络 ${missing.join('、')}`);
  }
  for (const reason of invalid.values()) errors.add(reason);
  if (!rules.length) errors.add('没有配置距离规则');
  const namesOf = assignNets(board, reference);
  const faces = [...new Set([1, board.copperLayers])].map((layer) => face(board, layer, namesOf));
  for (const [ruleIndex, { between, clearanceMm, creepageMm }] of rules.entries()) {
    const issues: string[] = [];
    for (const name of between) {
      if (!Object.hasOwn(groups, name)) issues.push(`分组 ${name} 不存在`);
      else if (invalid.has(name)) issues.push(invalid.get(name)!);
    }
    if (!valid(slotWidthMm)) issues.push('槽宽阈值必须为非负有限数');
    if (clearanceMm === undefined && creepageMm === undefined) issues.push('未指定间隙或爬电距离');
    if ([clearanceMm, creepageMm].some((n) => n !== undefined && !valid(n)))
      issues.push('要求距离必须为非负有限数');
    if (board.copperLayers !== reference.copperLayers) issues.push('生产文件与设计的铜层数不一致');
    const [l, r] = between;
    const left = Object.hasOwn(groups, l) ? groups[l]! : [],
      right = Object.hasOwn(groups, r) ? groups[r]! : [];
    const shared = left.filter((name) => right.includes(name));
    if (shared.length) issues.push(`分组 ${l} 与 ${r} 含相同网络 ${shared.join('、')}`);
    for (const reason of issues) errors.add(reason);
    for (const { layer, cuts, group, floating } of faces) {
      const m: ClearanceMeasurement = { ruleIndex, between, layer, status: 'not_run' };
      measurements.push(m);
      if (issues.length) {
        m.reason = issues.join('；');
        continue;
      }
      const a = group(left),
        b = group(right);
      if (!a.length || !b.length) {
        m.reason = `分组 ${[...(!a.length ? [l] : []), ...(!b.length ? [r] : [])].join('、')} 在 ${layer} 面没有铜`;
        continue;
      }
      const nets = uniqueSorted([...left, ...right]);
      const { clearance, creepage } =
        creepageMm === undefined
          ? { clearance: copperDistanceIndex(a)(b)!, creepage: null }
          : measureSurfacePaths(a, b, profile, cuts, slotWidthMm * 1e6);
      m.status = 'pass';
      if (clearanceMm !== undefined)
        m.clearance = reading('C1', clearanceMm, clearance, m, nets, findings);
      if (creepageMm !== undefined)
        m.creepage = reading('C2', creepageMm, creepage, m, nets, findings);
      // 把浮铜视为零长度，前后两段直线距离之和是经该岛绕行的下界。
      // 仅作可能缩短路径的提示，不将下界当作实测值。
      const limit = (creepage ?? clearance).lengthNm;
      if (!floating.length || !limit) continue;
      const from = copperDistanceIndex(a),
        to = copperDistanceIndex(b);
      for (const island of floating) {
        const first = from([island], limit)?.lengthNm;
        if (first === undefined) continue;
        const second = to([island], limit - first)?.lengthNm;
        if (second === undefined) continue;
        findings.push({
          code: creepageMm === undefined ? 'C1' : 'C2',
          kind: 'floating_between',
          severity: 'warning',
          message: `${layer} 面 ${l} 与 ${r} 之间存在浮铜，可能缩短实际爬电距离`,
          layer,
          at: toMm(representativePoint(island)),
          nets,
          refs: [],
          evidence: {
            ruleIndex,
            between,
            layer,
            via_floating_lower_bound_mm: (first + second) / 1e6,
          },
          hint: '实测路径未计入浮铜的导电作用，请复核或移除该铜岛。',
        });
      }
    }
  }
  return { findings, measurements, configurationErrors: [...errors] };
}
