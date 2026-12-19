import { groupBy, uniqueSorted } from './common.ts';
import type { FindingDraft } from './findings.ts';

/** 一份网表：唯一 ID 到器件。依据 docs/formats.md §6 的 JLCEDA 格式。 */
export interface Netlist {
  components: Map<string, { designator: string; pins: Map<string, string | null> }>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseJlcedaNetlist(text: string, fileName: string): Netlist {
  const fail = (reason: string): never => {
    throw new Error(`${fileName}: ${reason}`);
  };
  let root: unknown;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    return fail(`网表不是有效的 JSON（${error instanceof Error ? error.message : String(error)}）`);
  }
  if (!isRecord(root) || !isRecord(root.components)) return fail('网表缺少 components');
  const components: Netlist['components'] = new Map();
  for (const [id, item] of Object.entries(root.components)) {
    if (!isRecord(item) || !isRecord(item.props) || !isRecord(item.pinInfoMap))
      return fail(`器件 ${id} 缺少 props 或 pinInfoMap`);
    const { Designator: designator } = item.props;
    if (typeof designator !== 'string') return fail(`器件 ${id} 没有位号`);
    const pins = new Map<string, string | null>();
    for (const [number, pin] of Object.entries(item.pinInfoMap)) {
      if (!isRecord(pin)) return fail(`${designator}.${number} 的引脚信息无效`);
      const { net } = pin;
      if (net !== undefined && net !== null && typeof net !== 'string')
        return fail(`${designator}.${number} 的网络名无效`);
      pins.set(number, net || null);
    }
    components.set(id, { designator, pins });
  }
  return { components };
}

function pinNets({ components }: Netlist): Map<string, string | null> {
  const nets = new Map<string, string | null>();
  for (const { designator, pins } of components.values())
    for (const [number, net] of pins) nets.set(`${designator}.${number}`, net);
  return nets;
}

/** N4：两份网表逐引脚比对。只有网络名不同、连接关系相同时降为提示。 */
export function compareNetlists(schematic: Netlist, pcb: Netlist): FindingDraft[] {
  const drafts: FindingDraft[] = [];
  const report = (
    kind: string,
    severity: FindingDraft['severity'],
    message: string,
    refs: string[],
    nets: string[],
    evidence: Record<string, unknown>,
  ) =>
    drafts.push({
      code: 'N4',
      severity,
      kind,
      message,
      layer: null,
      at: null,
      nets,
      refs,
      evidence: { scope: 'design', ...evidence },
      hint: '这是设计本身的差异，与生产文件无关。在 PCB 里从原理图导入变更后重新导出。',
    });
  const name = (net: string | null) => net ?? '（无网络）';
  const sch = pinNets(schematic),
    board = pinNets(pcb);
  for (const [from, to, where] of [
    [sch, board, 'PCB'],
    [board, sch, '原理图'],
  ] as const) {
    const missing = [...from.keys()].filter((ref) => !to.has(ref));
    for (const [part, refs] of groupBy(missing, (ref) => ref.slice(0, ref.lastIndexOf('.'))))
      report('missing_pin', 'error', `${where}缺少 ${refs.join('、')}`, refs, [], {
        part,
        missingIn: where,
      });
  }

  const shared = [...sch.keys()].filter((ref) => board.has(ref));
  const pcbNames = groupBy(shared, (ref) => sch.get(ref)!);
  const schNames = groupBy(shared, (ref) => board.get(ref)!);
  for (const [net, refs] of pcbNames) {
    const changed = refs.filter((ref) => board.get(ref) !== net);
    if (!changed.length) continue;
    const target = board.get(changed[0]!)!;
    // 双方的引脚集合相同才算改名。无网络的引脚互不相连，不能当作一个网络来比较。
    const renamed =
      net !== null &&
      target !== null &&
      changed.length === refs.length &&
      refs.every((ref) => board.get(ref) === target) &&
      schNames.get(target)!.length === refs.length;
    if (renamed) {
      report(
        'renamed_net',
        'info',
        `网络 ${net} 在 PCB 里叫 ${target}，连接关系相同`,
        uniqueSorted(refs),
        [net, target],
        {},
      );
      continue;
    }
    for (const ref of changed) {
      const actual = board.get(ref)!;
      report(
        'net_mismatch',
        'error',
        `${ref} 在原理图接 ${name(net)}，在 PCB 接 ${name(actual)}`,
        [ref],
        [net, actual].filter((n) => n !== null),
        { schematic: net, pcb: actual },
      );
    }
  }
  return drafts;
}
