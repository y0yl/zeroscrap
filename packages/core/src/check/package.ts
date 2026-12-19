import { unzipSync } from 'fflate';

import { ParseError } from '../errors.ts';
import { extractBoardProfile } from '../geometry/profile.ts';
import type { GeometryOptions, Polygon } from '../geometry/types.ts';
import type { ExcellonFile } from '../model/excellon.ts';
import type { GerberFile } from '../model/gerber.ts';
import { parseExcellon } from '../parsers/excellon.ts';
import { parseGerber } from '../parsers/gerber.ts';

export interface PackageFile {
  /** 显示名，用于错误信息。层的用途只看最后一段文件名。 */
  name: string;
  bytes: Uint8Array;
}

/** 展开生产文件压缩包。目录项不算文件。 */
export function unzipPackage(bytes: Uint8Array, archive: string): PackageFile[] {
  try {
    // ZIP 中央目录可含重名条目，在解压结果按名称合并前检查。
    const names = new Set<string>();
    const files = unzipSync(bytes, {
      filter({ name }) {
        if (name.endsWith('/')) return false;
        if (names.has(name)) throw new Error(`文件名重复：${name}`);
        names.add(name);
        return true;
      },
    });
    return Object.entries(files).map(([name, content]) => ({ name, bytes: content }));
  } catch (error) {
    const reason = `压缩包无法解开：${error instanceof Error ? error.message : String(error)}`;
    throw new ParseError({ file: archive, code: 'BAD_ARCHIVE', reason });
  }
}

/** 铜层按从顶到底编号，inner 从 1 起。 */
export type LayerRole =
  | { kind: 'copper'; side: 'top' | 'bottom' }
  | { kind: 'copper'; side: 'inner'; index: number }
  | { kind: 'paste'; side: 'top' | 'bottom' }
  | { kind: 'outline' }
  | { kind: 'drill' }
  | { kind: 'other' }
  | { kind: 'ignored' };

/**
 * 文件名只用来分派解析器和给出铜层次序，依据 docs/formats.md §1。
 * 命名对不对由几何核对把关：铜层弄混时焊盘会对不上，报 N3。
 */
export function classifyFile(name: string): LayerRole {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const ext = base.slice(base.lastIndexOf('.') + 1).toUpperCase();
  if (ext === 'GTL') return { kind: 'copper', side: 'top' };
  if (ext === 'GBL') return { kind: 'copper', side: 'bottom' };
  const inner = /^G(\d+)$/.exec(ext);
  if (inner) return { kind: 'copper', side: 'inner', index: Number(inner[1]) };
  if (ext === 'GKO') return { kind: 'outline' };
  if (ext === 'DRL' || ext === 'XLN') return { kind: 'drill' };
  if (ext === 'GTP' || ext === 'GBP')
    return { kind: 'paste', side: ext === 'GTP' ? 'top' : 'bottom' };
  if (/^G[TB][SO]$/.test(ext) || ext === 'GDL' || ext === 'GDD') return { kind: 'other' };
  return { kind: 'ignored' };
}

export interface ProductionPackage {
  /** 从顶层到底层。 */
  copper: { fileName: string; gerber: GerberFile }[];
  paste: Partial<Record<'top' | 'bottom', { fileName: string; gerber: GerberFile }>>;
  drills: ExcellonFile[];
  /** 缺板框时轮廓为空，outlineFile 为空字符串。 */
  profile: Polygon;
  outline?: GerberFile;
  outlineFile: string;
  others: { fileName: string; gerber: GerberFile }[];
  /** 不认识的文件，没有解析。 */
  ignored: string[];
  warnings: string[];
}

/** 解析整个生产包。任何一个文件解析失败都直接抛出 ParseError。 */
export function loadPackage(
  files: readonly PackageFile[],
  options: GeometryOptions = {},
): ProductionPackage {
  const copper: { order: number; fileName: string; gerber: GerberFile }[] = [];
  const paste: ProductionPackage['paste'] = {};
  const drills: ExcellonFile[] = [];
  const others: ProductionPackage['others'] = [];
  const ignored: string[] = [];
  const warnings: string[] = [];
  let outline: { fileName: string; gerber: GerberFile } | undefined;
  const fail = (file: string, code: string, reason: string): never => {
    throw new ParseError({ file, code, reason });
  };
  const seen = new Set<string>();
  for (const { name, bytes } of files) {
    const role = classifyFile(name);
    if (role.kind === 'ignored') {
      ignored.push(name);
      continue;
    }
    const key = role.kind === 'other' ? extension(name) : name.split(/[\\/]/).at(-1)!.toUpperCase();
    if (seen.has(key)) fail(name, 'DUPLICATE_LAYER', '生产文件重复');
    seen.add(key);
    if (role.kind === 'drill') {
      const drill = parseExcellon(bytes, name);
      drills.push(drill);
      warnings.push(...drill.warnings.map((w) => `${w.file}:${w.line} ${w.reason}`));
      continue;
    }
    const gerber = parseGerber(bytes, name);
    warnings.push(...gerber.warnings.map((w) => `${name}:${w.line} ${w.reason}`));
    if (role.kind === 'outline') {
      if (outline) fail(name, 'DUPLICATE_LAYER', `板框层重复，另一份是 ${outline.fileName}`);
      outline = { fileName: name, gerber };
    } else if (role.kind === 'paste') {
      const same = paste[role.side];
      if (same) fail(name, 'DUPLICATE_LAYER', `钢网层重复，另一份是 ${same.fileName}`);
      paste[role.side] = { fileName: name, gerber };
    } else if (role.kind === 'other') others.push({ fileName: name, gerber });
    else {
      const order = role.side === 'inner' ? role.index : role.side === 'top' ? 0 : Infinity;
      const same = copper.find((c) => c.order === order);
      if (same) fail(name, 'DUPLICATE_LAYER', `铜层重复，另一份是 ${same.fileName}`);
      copper.push({ order, fileName: name, gerber });
    }
  }
  copper.sort((a, b) => a.order - b.order);
  if (!seen.size)
    fail('生产包', 'MISSING_LAYER', '缺少顶层铜等生产数据，未识别到 Gerber 或钻孔文件');
  return {
    copper: copper.map(({ fileName, gerber }) => ({ fileName, gerber })),
    paste,
    drills,
    profile: outline
      ? extractBoardProfile(outline.gerber, { ...options, fileName: outline.fileName })
      : { outer: [], holes: [] },
    outline: outline?.gerber,
    outlineFile: outline?.fileName ?? '',
    others,
    ignored,
    warnings,
  };
}

export function extension(name: string) {
  const ext = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
  return /^G\d+$/.test(ext) ? 'G' + Number(ext.slice(1)) : ext;
}

export function layerFiles(pack: ProductionPackage) {
  const files = new Map<string, ProductionPackage['copper'][number]>();
  for (const file of [...pack.copper, ...pack.others]) files.set(extension(file.fileName), file);
  if (pack.outline) files.set('GKO', { fileName: pack.outlineFile, gerber: pack.outline });
  if (pack.paste.top) files.set('GTP', pack.paste.top);
  if (pack.paste.bottom) files.set('GBP', pack.paste.bottom);
  return files;
}

export function displayLayer(ext: string) {
  if (ext === 'GTL') return 'TOP';
  if (ext === 'GBL') return 'BOTTOM';
  return /^G\d+$/.test(ext) ? 'IN' + ext.slice(1) : ext;
}
