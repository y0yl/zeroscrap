import {
  boundsOf,
  loadPackage,
  parseGerber,
  unzipPackage,
  type PackageFile,
  type ClearanceConfig,
} from '@zeroscrap/core';
import { fileBytes, type ProductionExport } from '@zeroscrap/eda';
import { zipSync } from 'fflate';
import { editSlot, productionFault, type FileKind, type Target } from './faults/production.ts';
import type { BoardDesign } from './generator/design.ts';

// 仅为合成板的测试条件，不能用作产品的安规限值。
export const hvConfig: ClearanceConfig = {
  groups: { primary: ['HV'], secondary: ['LV'] },
  slotWidthMm: 1,
  rules: [{ between: ['primary', 'secondary'], clearanceMm: 3, creepageMm: 6 }],
};

/** 独立解析解。矩形相对边平行，绕上端或下端均由两条斜边和一条槽宽组成。 */
export function analyticCreepage(design: BoardDesign, obstacle: boolean) {
  const { blocks, cutouts } = design.layout;
  const a = blocks?.find((b) => b.net === 'HV'),
    b = blocks?.find((b) => b.net === 'LV'),
    s = cutouts[0];
  if (!a || !b || !s || s.r) throw new Error('解析解需要两块矩形铜和矩形槽');
  const left = a.x + a.w,
    right = b.x;
  if (!obstacle) return (right - left) * 0.0254;
  const route = (y: number, ay: number, by: number) =>
    Math.hypot(s.x - left, y - ay) + s.w + Math.hypot(right - s.x - s.w, y - by);
  return Math.min(route(s.y, a.y, b.y), route(s.y - s.h, a.y - a.h, b.y - b.h)) * 0.0254;
}

const layers = {
  missing_copper: 'GTL',
  missing_mask: 'GTS',
  missing_paste: 'GTP',
  missing_outline: 'GKO',
  missing_drill: 'NPTH',
  unit: 'GTP',
} as const;

function slotFault(
  files: PackageFile[],
  design: BoardDesign,
  kind: 'missing_slot' | 'narrow_slot',
) {
  const pack = loadPackage(files);
  const s = design.layout.cutouts[0];
  if (!s || design.layout.cutouts.length !== 1 || pack.profile.holes.length !== 1)
    throw new Error('需要一条设计和导出均存在的槽');
  const slot: Extract<Target, { type: 'slot' }> = {
    type: 'slot',
    center: { x_mm: (s.x + s.w / 2) * 0.0254, y_mm: (s.y - s.h / 2) * 0.0254 },
    width: s.w * 0.0254,
    height: s.h * 0.0254,
    ...(design.spec.size === 'HV' && { creepage: analyticCreepage(design, false) }),
  };
  const verify = (ring: typeof pack.profile.outer, w: number, h: number) => {
    const b = boundsOf(ring);
    if (
      Math.abs((b.minX + b.maxX) / 2e6 - slot.center.x_mm) > 0.002 ||
      Math.abs((b.minY + b.maxY) / 2e6 - slot.center.y_mm) > 0.002 ||
      Math.abs((b.maxX - b.minX) / 1e6 - w) > 0.002 ||
      Math.abs((b.maxY - b.minY) / 1e6 - h) > 0.002
    )
      throw new Error('GKO 槽尺寸或中心不符');
  };
  const { width: w, height: h } = slot;
  verify(pack.profile.holes[0]!, w, h);
  if (Math.min(w, h) < hvConfig.slotWidthMm) throw new Error('原槽已经小于阈值');
  const file = files.find((f) => f.name === pack.outlineFile)!;
  const remove = kind === 'missing_slot';
  const changed = editSlot(Buffer.from(file.bytes).toString('latin1'), slot, remove);
  file.bytes = Buffer.from(changed, 'latin1');
  const after = loadPackage(files).profile;
  if (
    JSON.stringify(after.outer) !== JSON.stringify(pack.profile.outer) ||
    after.holes.length !== Number(!remove)
  )
    throw new Error('GKO 外框或槽数量不符');
  if (!remove) verify(after.holes[0]!, w < h ? 0.5 : w, w < h ? h : 0.5);
  return productionFault(
    kind,
    slot,
    file.name + ' 重新解析确认外框不变，' + (remove ? '内槽消失' : '内槽缩至 0.5 mm'),
  );
}

function layerFault(files: PackageFile[], kind: keyof typeof layers) {
  const layer = layers[kind];
  const candidates = files.filter((f) =>
    layer === 'NPTH'
      ? /Drill_NPTH_Through\.DRL$/i.test(f.name)
      : f.name.toUpperCase().endsWith('.' + layer),
  );
  if (candidates.length !== 1) throw new Error('未找到唯一的 ' + layer);
  const file = candidates[0]!;
  const target: Target = { type: 'layer', file: file.name, layer };
  if (kind === 'unit') {
    const before = parseGerber(file.bytes, file.name);
    const text = Buffer.from(file.bytes).toString('latin1');
    if (before.unit !== 'mm' || text.split('%MOMM*%').length !== 2 || before.objects.length < 2)
      throw new Error(file.name + ' 需要带多个开口及唯一公制声明的 Gerber');
    file.bytes = Buffer.from(text.replace('%MOMM*%', '%MOIN*%'), 'latin1');
    const after = parseGerber(file.bytes, file.name);
    if (after.unit !== 'in' || after.objects.length !== before.objects.length)
      throw new Error('单位改写未生效');
    return productionFault(
      kind,
      target,
      file.name + ' 仅改 MOMM 为 MOIN，重新解析为英制，图元数不变',
    );
  }
  const before = loadPackage(files);
  if (
    layer === 'NPTH' &&
    !before.drills.some((d) => d.fileName === file.name && d.plated === false && d.holes.length)
  )
    throw new Error('未找到非金属化孔');
  if (layer === 'GTP' && !before.paste.top?.gerber.objects.length) throw new Error('顶层钢网为空');
  files.splice(files.indexOf(file), 1);
  const after = loadPackage(files);
  if (layer === 'NPTH' && after.drills.some((d) => d.plated === false))
    throw new Error('仍有非金属化钻孔文件');
  return productionFault(kind, target, '删除 ' + file.name + '，剩余文件重新解析成功');
}

/** 每批从未改动的导出重新解包。source 仅用于被检输入留档，工程侧始终另取原始导出。 */
export function injectFile(clean: ProductionExport, design: BoardDesign, kind: FileKind) {
  const files = unzipPackage(fileBytes(clean.files.gerber, 'Gerber'), 'gerber.zip');
  const fault =
    kind === 'missing_slot' || kind === 'narrow_slot'
      ? slotFault(files, design, kind)
      : layerFault(files, kind);
  const bytes = zipSync(Object.fromEntries(files.map((f) => [f.name, f.bytes])));
  const gerber = {
    ...clean.files.gerber!,
    base64: Buffer.from(bytes).toString('base64'),
    size: bytes.length,
  };
  return { source: { ...clean, files: { ...clean.files, gerber } }, fault, files };
}
