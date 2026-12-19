import { groupBy } from './common.ts';
import { toMm, type FindingDraft } from './findings.ts';
import type { CheckInput } from './run.ts';

export const normalizedFootprint = (name: string) => name.replace(/\s/g, '').toUpperCase();

export function checkBom(
  { reference, bom, pickAndPlace }: CheckInput,
  dnp: Set<string>,
  openingsByRef: Map<string, string[]>,
  out: FindingDraft[],
) {
  const live = reference.source === 'eda';
  const components = groupBy(reference.components, (c) => c.ref);
  const placements = groupBy(pickAndPlace?.records ?? [], (r) => r.designator);
  const parts = groupBy(
    (bom?.records ?? []).flatMap((row) => row.designators.map((ref) => ({ ref, row }))),
    (p) => p.ref,
  );
  const refs = new Set([...(live ? components.keys() : []), ...placements.keys(), ...parts.keys()]);
  const missing = [!bom && 'BOM', !pickAndPlace && '坐标文件'].filter(Boolean).join('、');
  const reason = missing ? '缺少' + missing : '';
  const note = live ? '按位号与工程核对。' : '文件模式仅比对 BOM 和坐标文件。';
  const B1 = {
    checked: 0,
    skipped: missing ? refs.size : 0,
    note: reason || note + '扣除不贴件。',
  };
  const B2 = {
    checked: 0,
    skipped: missing ? refs.size : 0,
    note: reason || note + '跳过不贴件、封装名缺失及位号无法唯一匹配的行。',
  };
  const B4 = {
    checked: 0,
    skipped: 0,
    note: reason || (!dnp.size ? '没有声明不贴件。' : '按不贴件位号核对，钢网开口详见 S2。'),
  };
  const hint = live
    ? '核对工程中的位号和贴装属性，重新导出。'
    : '核对两份文件的位号，可在 dnpRefs 中声明不贴件。';
  if (bom && pickAndPlace) {
    for (const row of bom.records)
      if (row.quantity !== row.designators.length) {
        const mounted = row.designators.filter((ref) => !dnp.has(ref));
        if (mounted.length)
          out.push({
            code: 'B1',
            kind: 'quantity',
            severity: 'error',
            layer: null,
            at: null,
            nets: [],
            refs: mounted,
            message: `BOM 第 ${row.line} 行数量与位号数不同`,
            hint: '核对该行数量与位号列表。',
            evidence: { line: row.line, quantity: row.quantity, count: row.designators.length },
          });
      }
    for (const ref of refs) {
      const design = components.get(ref) ?? [],
        p = placements.get(ref) ?? [],
        b = parts.get(ref) ?? [];
      const origin = design[0]?.origin;
      const base = {
        refs: [ref],
        layer: null,
        at: origin ? toMm(origin) : null,
        nets: [],
        severity: 'error' as const,
        hint,
      };
      if (dnp.has(ref)) {
        B1.skipped++;
        B2.skipped++;
        continue;
      }
      B1.checked++;
      const counts = {
        bom: b.length,
        pickAndPlace: p.length,
        ...(live && { design: design.length }),
      };
      const duplicates = Object.values(counts).some((n) => n > 1);
      if (Object.values(counts).some((n) => n !== 1)) {
        out.push({
          ...base,
          code: 'B1',
          kind: duplicates ? 'duplicate' : 'membership',
          message: `${ref} ${duplicates ? '位号重复' : '位号集合不一致'}（BOM ${b.length}，坐标 ${p.length}${live ? '，工程 ' + design.length : ''}）`,
          evidence: {
            counts,
            bomLines: b.map((x) => x.row.line),
            placementLines: p.map((x) => x.line),
          },
        });
      }
      const labels = {
        bom: b[0]?.row.footprint,
        pickAndPlace: p[0]?.footprint,
        ...(live && { design: design[0]?.footprint }),
      };
      const names = Object.values(labels).map((n) => normalizedFootprint(n ?? ''));
      if (duplicates || names.includes('')) {
        B2.skipped++;
        continue;
      }
      B2.checked++;
      if (new Set(names).size > 1)
        out.push({
          ...base,
          code: 'B2',
          kind: 'footprint',
          message: `${ref} 封装名不一致`,
          evidence: labels,
          hint: '核对封装名，仅忽略大小写和空白。',
        });
    }
  }
  for (const ref of dnp) {
    if (missing) {
      B4.skipped++;
      continue;
    }
    B4.checked++;
    const inBom = parts.has(ref),
      placed = placements.has(ref);
    const origin = components.get(ref)?.[0]?.origin;
    const pads = openingsByRef.get(ref) ?? [];
    if (inBom || placed || pads.length)
      out.push({
        code: 'B4',
        severity: inBom ? 'error' : 'info',
        kind: inBom ? 'dnp_bom' : placed ? 'dnp_placement' : 'dnp_paste',
        message: `不贴件 ${ref} 仍有${[inBom && 'BOM 记录', placed && '坐标记录', pads.length && '钢网开口'].filter(Boolean).join('、')}`,
        refs: [ref],
        layer: null,
        at: origin ? toMm(origin) : null,
        nets: [],
        evidence: {
          mounted: false,
          padsWithPaste: pads,
          inBom,
          inPlacement: placed,
        },
        hint: '确认生产时跳过该位号。',
      });
  }
  return { B1, B2, B4 };
}
