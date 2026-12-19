import { createRandom } from '../generator/random.ts';
import {
  closest,
  pinGroups,
  project,
  readCopper,
  span,
  type BoardCopper,
  type Point,
} from './net-graph.ts';
import { expectedCode, type Fault, type FaultKind, type FaultPlan, type LineMil } from './types.ts';

const MIL = 0.0254;
/** 断口两侧铜皮边缘的净距。 */
const GAP_MIL = 0.4 / MIL;
const BRIDGE_WIDTH_MIL = 8;
/** 桥接两端伸进走线里，保证搭接。 */
const MAX_SHORT_GAP_MIL = 1 / MIL;
const CLEARANCE_MIL = 6;

export interface FaultCounts {
  open: number;
  short: number;
  missing_hole: number;
}

const toMm = (p: Point) => ({ x_mm: p.x * MIL, y_mm: p.y * MIL });
const length = (l: LineMil) => Math.hypot(l.x2 - l.x1, l.y2 - l.y1);

/** 除给定网络外，其余同层铜皮到线段的净距是否足够。 */
function isClear(board: BoardCopper, line: LineMil, except: string[]): boolean {
  const need = line.width / 2 + CLEARANCE_MIL;
  for (const other of board.lines)
    if (
      other.layer === line.layer &&
      !except.includes(other.net) &&
      closest(line, other).distance < need + other.width / 2
    )
      return false;
  for (const v of board.vias)
    if (!except.includes(v.net) && span(project(v, line), v) < need + v.diameter / 2) return false;
  for (const p of board.pads)
    if (
      p.layers.includes(line.layer) &&
      !(p.net && except.includes(p.net)) &&
      span(project(p, line), p) < need + p.outer
    )
      return false;
  return true;
}

/**
 * 按固定种子选注入点。每个故障用不同的网络，互不影响，也避开覆铜网络：
 * 覆铜能绕过断口，断一段走线不一定构成断路。
 * - 断路：删掉后引脚会分开的走线，在中点留出 0.4 mm 缺口。
 * - 短路：两个网络的走线净距不超过 1 mm 处，加一小段无网络的铜。
 * - 钻孔缺失：去掉后引脚会分开的过孔。
 */
export function planFaults(
  data: Record<string, unknown>,
  seed: string,
  counts: FaultCounts,
): FaultPlan {
  const board = readCopper(data);
  const random = createRandom(`faults/${seed}`);
  const used = new Set(['', ...board.pourNets]);
  const nets = [...new Set(board.lines.map((l) => l.net))].filter((net) => !used.has(net));
  // 规划前就不连通的网络不能用来判断“删掉以后断开”。
  const whole = new Set(nets.filter((net) => pinGroups(board, net) === 1));
  const plan: FaultPlan = { faults: [], copper: { remove: [], add: [] }, holes: [] };
  const record = (
    kind: FaultKind,
    fault: Pick<Fault, 'nets' | 'layerId' | 'description'>,
    at: Point,
  ) => {
    for (const net of fault.nets) used.add(net);
    const n = plan.faults.filter((f) => f.kind === kind).length + 1;
    plan.faults.push({
      id: `${kind}-${n}`,
      kind,
      expected: expectedCode[kind],
      at: toMm(at),
      ...fault,
    });
  };
  const done = (kind: FaultKind) =>
    plan.faults.filter((f) => f.kind === kind).length >= counts[kind];

  // 可选位置最少的先挑：过孔，再断路，最后短路。
  for (const via of random.shuffle(board.vias)) {
    if (done('missing_hole')) break;
    if (used.has(via.net) || !whole.has(via.net)) continue;
    if (pinGroups(board, via.net, { via }) < 2) continue;
    plan.holes.push(toMm(via));
    record(
      'missing_hole',
      { nets: [via.net], layerId: null, description: `钻孔文件里删掉网络 ${via.net} 的一个过孔` },
      via,
    );
  }
  for (const line of random.shuffle(board.lines)) {
    if (done('open')) break;
    if (used.has(line.net) || !whole.has(line.net)) continue;
    // 两端各留一截走线，缺口不碰到端点处的焊盘和过孔。
    const cut = GAP_MIL + line.width;
    if (length(line) < cut + 20 || pinGroups(board, line.net, { line }) < 2) continue;
    const t = cut / 2 / length(line);
    const at = (k: number): Point => ({
      x: line.x1 + (line.x2 - line.x1) * k,
      y: line.y1 + (line.y2 - line.y1) * k,
    });
    const a = at(0.5 - t),
      b = at(0.5 + t);
    plan.copper.remove.push(line);
    plan.copper.add.push({ ...line, x2: a.x, y2: a.y }, { ...line, x1: b.x, y1: b.y });
    record(
      'open',
      {
        nets: [line.net],
        layerId: line.layer,
        description: `网络 ${line.net} 的走线中间断开 0.4 mm`,
      },
      at(0.5),
    );
  }
  for (const a of random.shuffle(board.lines)) {
    if (done('short')) break;
    if (used.has(a.net)) continue;
    for (const b of board.lines) {
      if (b.layer !== a.layer || b.net === a.net || used.has(b.net)) continue;
      const { on, to, distance } = closest(a, b);
      const gap = distance - (a.width + b.width) / 2;
      if (gap <= 0 || gap > MAX_SHORT_GAP_MIL) continue;
      const bridge: LineMil = {
        layer: a.layer,
        net: '',
        x1: on.x,
        y1: on.y,
        x2: to.x,
        y2: to.y,
        width: BRIDGE_WIDTH_MIL,
      };
      if (!isClear(board, bridge, [a.net, b.net])) continue;
      plan.copper.add.push(bridge);
      // 铜皮净距的中点，两条走线不等宽时与中心线的中点不同。
      const k = (a.width / 2 + gap / 2) / distance;
      record(
        'short',
        {
          nets: [a.net, b.net].sort(),
          layerId: a.layer,
          description: `网络 ${a.net} 与 ${b.net} 之间多出一段铜`,
        },
        { x: on.x + (to.x - on.x) * k, y: on.y + (to.y - on.y) * k },
      );
      break;
    }
  }
  for (const kind of ['open', 'short', 'missing_hole'] as const)
    if (!done(kind)) {
      const n = plan.faults.filter((f) => f.kind === kind).length;
      throw new Error(`种子 ${seed} 只找到 ${n} 处可注入的 ${kind}，需要 ${counts[kind]} 处`);
    }
  return plan;
}
