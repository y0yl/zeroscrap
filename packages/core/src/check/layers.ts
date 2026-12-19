import { displayLayer, layerFiles } from './package.ts';
import type { CheckInput } from './run.ts';
import type { FindingDraft } from './findings.ts';
import type { ExcellonFile } from '../model/excellon.ts';

export const isCopper = (key: string) => /^G(TL|BL|\d+)$/.test(key);
export const plating = (file: ExcellonFile) =>
  file.plated === null ? 'UNKNOWN' : file.plated ? 'PTH' : 'NPTH';
export const hasHits = (file: ExcellonFile) =>
  file.holes.length + file.slots.length + file.routes.length > 0;

export function requiredLayers(
  { package: pack, reference: r, options }: CheckInput,
  dnp: Set<string>,
  blocked: Set<string>,
  out: FindingDraft[],
) {
  const files = layerFiles(pack);
  const eda = r.source === 'eda';
  const count = eda ? r.copperLayers : options?.copperLayers;
  let checked = 0;
  function check(key: string, label: string, present = files.has(key), extra = false) {
    checked++;
    if (present) return;
    blocked.add(key);
    out.push({
      code: 'F1',
      severity: key === 'GTO' || key === 'GBO' ? 'warning' : 'error',
      kind: extra ? 'extra_layer' : 'missing_layer',
      layer: displayLayer(key),
      at: null,
      nets: [],
      refs: [],
      message: `${extra ? '多出' : '缺少'}${label}（${key}）`,
      evidence: { layer: key, expectedCopperLayers: count },
      hint: '核对叠层和导出选项，使用同一次导出的完整生产包。',
    });
  }
  check('GTL', '顶层铜');
  if (count !== 1) check('GBL', '底层铜');
  else if (files.has('GBL')) check('GBL', '底层铜', false, true);
  const inner = [...files.keys()]
    .filter((k) => /^G\d+$/.test(k))
    .map((k) => Number(k.slice(1)))
    .sort((a, b) => a - b);
  const last =
    count === undefined ? (inner.filter(Number.isSafeInteger).at(-1) ?? 0) : Math.max(0, count - 2);
  let next = 1;
  // 避免异常扩展名或配置按层数耗尽内存。
  function gap(end: number) {
    if (end - next > 1024) {
      check('G' + next + '…G' + end, '连续内层', false);
      next = end + 1;
    }
    while (next <= end) {
      check('G' + next, '第 ' + next + ' 个内层');
      next++;
    }
  }
  for (const i of inner) {
    if (i < 1 || i > last || !Number.isSafeInteger(i)) {
      check('G' + i, '内层铜', false, true);
      continue;
    }
    gap(i - 1);
    checked++;
    next = i + 1;
  }
  gap(last);
  for (const f of pack.drills) {
    if (f.layerPair && f.layerPair !== 'through' && f.layerPair.to > (count ?? last + 2)) {
      check(
        'DRILL',
        `钻孔文件 ${f.fileName} 对应的铜层（层对 ${f.layerPair.from}-${f.layerPair.to}）`,
        false,
      );
    }
  }
  check('GKO', '板框层', !!pack.outlineFile);
  if (eda) {
    for (const [side, index, name] of [
      ['T', 1, '顶'],
      ['B', r.copperLayers, '底'],
    ] as const) {
      check('G' + side + 'S', name + '层阻焊');
      check('G' + side + 'O', name + '层丝印');
      if (
        r.components.some(
          (c) => !dnp.has(c.ref) && c.pads.some((p) => !p.hole && p.layers.includes(index)),
        )
      )
        check('G' + side + 'P', name + '层钢网');
    }
    for (const plated of [true, false]) {
      const expected = r.holes.filter((h) => h.plated === plated);
      if (!expected.length) continue;
      const data = pack.drills.filter((f) => f.plated === plated && hasHits(f));
      // 过孔可能在两份文件中重复。只剩过孔副本不能证明通孔焊盘的钻孔数据存在。
      const viaOnly =
        plated &&
        expected.some((h) => h.kind === 'pad') &&
        expected.some((h) => h.kind === 'via') &&
        data.length > 0 &&
        data.every(
          (f) =>
            !f.routes.length &&
            !f.slots.length &&
            f.holes.every((p) =>
              expected.some(
                (h) => h.kind === 'via' && Math.hypot(p.xNm - h.at.x, p.yNm - h.at.y) < 10000,
              ),
            ),
        );
      check(
        plated ? 'PTH' : 'NPTH',
        (plated ? '金属化' : '非金属化') + '钻孔数据',
        data.length > 0 && !viaOnly,
      );
    }
  } else check('DRILL', '钻孔文件', pack.drills.some(hasHits));
  const note = eda
    ? `按工程 ${count} 层叠层、板框、双面阻焊与丝印、贴装表贴焊盘和孔的金属化属性核对。`
    : `文件模式按${count === undefined ? '顶底铜及内层编号连续性（未知总层数）' : '配置 copperLayers=' + count}、板框和钻孔数据核对。`;
  return { checked, skipped: 0, note };
}
