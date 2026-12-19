export const layerKinds = [
  'missing_copper',
  'missing_mask',
  'missing_paste',
  'missing_outline',
  'missing_drill',
  'unit',
] as const;
export const slotKinds = ['missing_slot', 'narrow_slot'] as const;
export const productionKinds = [...layerKinds, ...slotKinds, 'stale'] as const;
export type ProductionKind = (typeof productionKinds)[number];
export type FileKind = Exclude<ProductionKind, 'stale'>;
export type Position = { x_mm: number; y_mm: number };
export type Box = { min: Position; max: Position };
export type Target =
  | { type: 'layer'; layer: string; file: string }
  | { type: 'slot'; center: Position; width: number; height: number; creepage?: number }
  | { type: 'move'; ref: string; from: Position; to: Position; side: 'T' | 'B' };

export interface ProductionFault {
  id: string;
  kind: ProductionKind;
  expected: 'F1' | 'F3' | 'C3' | 'F4';
  target: Target;
  at: Position | null;
  nets: string[];
  valid: true;
  evidence: string;
}

export function productionFault(
  kind: ProductionKind,
  target: Target,
  evidence: string,
): ProductionFault {
  const expected =
    target.type === 'move' ? 'F4' : target.type === 'slot' ? 'C3' : kind === 'unit' ? 'F3' : 'F1';
  const at = target.type === 'move' ? target.from : target.type === 'slot' ? target.center : null;
  return { id: kind + '-1', kind, expected, target, at, nets: [], valid: true, evidence };
}

// 仅改 4.1.128 GKO 的独立闭合路径。坐标为公制 4.5，D02 定位，D01 画直线或圆弧。
export function editSlot(text: string, slot: Extract<Target, { type: 'slot' }>, remove: boolean) {
  if (!text.includes('%FSLAX45Y45*%') || !text.includes('%MOMM*%'))
    throw new Error('需要 4.5 公制 GKO');
  const lines = text.split('\n');
  const cx = Math.round(slot.center.x_mm * 1e5),
    cy = Math.round(slot.center.y_mm * 1e5);
  const w = Math.round(slot.width * 5e4),
    h = Math.round(slot.height * 5e4);
  const matches: { start: number; end: number; arcs: boolean }[] = [];
  for (const [start, line] of lines.entries()) {
    if (!/^(?:G01)?X-?\d+Y-?\d+D02\*$/.test(line.trim())) continue;
    const xs: number[] = [],
      ys: number[] = [];
    let arcs = false;
    for (let i = start; i < lines.length; i++) {
      const m = /^(?:G0([123]))?X(-?\d+)Y(-?\d+)(?:I-?\d+J-?\d+)?D0([12])\*$/.exec(
        lines[i]!.trim(),
      );
      if (!m || (i > start && m[4] !== '1')) break;
      if (m[1] === '2' || m[1] === '3') arcs = true;
      xs.push(Number(m[2]));
      ys.push(Number(m[3]));
      if (i === start || xs.at(-1) !== xs[0] || ys.at(-1) !== ys[0]) continue;
      if (
        Math.abs(Math.min(...xs) - cx + w) <= 2 &&
        Math.abs(Math.max(...xs) - cx - w) <= 2 &&
        Math.abs(Math.min(...ys) - cy + h) <= 2 &&
        Math.abs(Math.max(...ys) - cy - h) <= 2
      )
        matches.push({ start, end: i, arcs });
      break;
    }
  }
  if (matches.length !== 1) throw new Error('未找到唯一的 GKO 槽轮廓');
  const { start, end, arcs } = matches[0]!;
  const r = 25000; // 缩到 0.5 mm，中心和长轴范围不变。
  const x = w < h ? r : w,
    y = w < h ? h : r;
  const line = (a: number, b: number, move = false) =>
    'G01X' + (cx + a) + 'Y' + (cy + b) + (move ? 'D02*' : 'D01*');
  const arc = (a: number, b: number, i: number, j: number) =>
    'G02X' + (cx + a) + 'Y' + (cy + b) + 'I' + i + 'J' + j + 'D01*';
  if (arcs && w <= h) throw new Error('只支持横向圆头槽或矩形槽');
  const path = arcs
    ? [
        line(-x, 0, true),
        arc(-x + r, r, r, 0),
        line(x - r, r),
        arc(x, 0, 0, -r),
        arc(x - r, -r, -r, 0),
        line(-x + r, -r),
        arc(-x, 0, 0, r),
      ]
    : [line(-x, -y, true), line(-x, y), line(x, y), line(x, -y), line(-x, -y)];
  const cr = lines[start]!.endsWith('\r') ? '\r' : '';
  lines.splice(start, end - start + 1, ...(remove ? [] : path.map((s) => s + cr)));
  return lines.join('\n');
}
