/** EDA 的 DRC 和飞线结果。只用来判断故障是否有效，不参与核验。 */
export interface DrcRow {
  net?: string;
  errorType?: string;
  obj1?: { suffix?: string };
  obj2?: { suffix?: string };
  explanation?: { errData?: { obj1?: string; obj2?: string; minDistance?: number } };
  list?: DrcRow[];
}

export interface DesignCheck {
  ratlines: { net: string; length: number }[];
  drc: DrcRow[];
}

/** EDA 自身对一块板的判断，不经过核验引擎。 */
export interface EdaVerdict {
  /** 有剩余飞线的网络。 */
  openNets: string[];
  /** DRC 各类错误的条数。 */
  drc: Record<string, number>;
}

const leaves = (rows: readonly DrcRow[]): DrcRow[] =>
  rows.flatMap((row) => (row.list ? leaves(row.list) : [row]));

export function verdictOf(check: DesignCheck): EdaVerdict {
  const drc: Record<string, number> = {};
  for (const row of leaves(check.drc)) {
    const type = row.errorType ?? '未分类';
    drc[type] = (drc[type] ?? 0) + 1;
  }
  return { openNets: [...new Set(check.ratlines.map((r) => r.net))].sort(), drc };
}

/** 干净板的条件：EDA 自己认为没有断开的网络，DRC 也没有错误。 */
export function isClean({ openNets, drc }: EdaVerdict): boolean {
  return openNets.length === 0 && Object.keys(drc).length === 0;
}

/** 后缀形如 “(SIG1): e104”，无网络时是 “: e369”。 */
const netOf = (suffix = '') => /^\((.*)\): /.exec(suffix)?.[1] ?? '';

/**
 * DRC 报告的、由同一段无网络铜搭接在一起（净距为 0）的网络。
 * EDA 不会直接说“短路”，但一段铜同时贴着两个网络就是短路。
 */
export function bridgedNets(check: DesignCheck): Set<string>[] {
  const touching = new Map<string, Set<string>>();
  for (const row of leaves(check.drc)) {
    const data = row.explanation?.errData;
    if (!data || data.minDistance !== 0) continue;
    const a = netOf(row.obj1?.suffix),
      b = netOf(row.obj2?.suffix);
    const [bridge, net] = a === '' ? [data.obj1, b] : b === '' ? [data.obj2, a] : [];
    if (!bridge || !net) continue;
    const nets = touching.get(bridge) ?? new Set();
    touching.set(bridge, nets.add(net));
  }
  return [...touching.values()].filter((nets) => nets.size > 1);
}
