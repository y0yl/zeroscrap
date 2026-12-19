import {
  parseBom,
  parsePickAndPlace,
  parseJlcedaNetlist,
  unzipPackage,
  type DesignReference,
  type Netlist,
  type PackageFile,
} from '@zeroscrap/core';

import { buildReference } from './reference.ts';

export interface ExportedFile {
  name: string;
  type: string;
  size: number;
  base64: string;
}

/** export-production 模板的返回值（只列用到的字段）。 */
export interface ProductionExport {
  editorVersion: string;
  project: { uuid: string; name: string; friendlyName: string };
  board: { name: string; pcbUuid: string; schUuid: string };
  files: Record<string, ExportedFile | null>;
  schNetlists: Record<string, ExportedFile | null>;
  data: Record<string, unknown>;
  timings: Record<string, number>;
  errors: { key: string; message: string }[];
}

/** EDA 没有响应、导出失败等问题。调用方据此返回退出码 3。 */
export class EdaError extends Error {
  override name = 'EdaError';
}

export function validateExport(result: ProductionExport, board?: string): ProductionExport {
  // 4.1.128 在同一会话里切换过板子后，pcb_Net.getNetlist 可能一直返回空。
  // 生产数据里的 PCB_Netlist.enet 内容相同且稳定，核验用的是后者，所以不因前者失败而中止。
  // 缺少封装源码时，由钢网核验单独记录无法判断的焊盘。
  const fatal = result.errors.filter(
    (e) => e.key !== 'pcbNetlist.JLCEDA' && !e.key.startsWith('footprints.'),
  );
  if (fatal.length)
    throw new EdaError(`导出不完整：${fatal.map((e) => `${e.key} ${e.message}`).join('；')}`);
  if (board !== undefined && result.board.name !== board)
    throw new EdaError(`要导出 ${board}，实际得到 ${result.board.name}`);
  return result;
}

// FileReader 输出标准 Base64。扩展宿主不一定提供 atob。
function decodeBase64(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const size = (text.length * 3) / 4 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  if (!Number.isInteger(size) || size < 0) throw new EdaError('Base64 长度无效');
  const bytes = new Uint8Array(size);
  let acc = 0,
    bits = 0,
    offset = 0;
  for (let i = 0; i < Math.ceil((size * 8) / 6); i++) {
    const value = alphabet.indexOf(text[i]!);
    if (value < 0) throw new EdaError('Base64 字符无效');
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = acc >>> bits;
    }
  }
  return bytes;
}

export function fileBytes(file: ExportedFile | null | undefined, what: string): Uint8Array {
  if (!file) throw new EdaError(`缺少${what}`);
  const bytes = decodeBase64(file.base64);
  if (bytes.length !== file.size) throw new EdaError(`${what}文件长度不符`);
  return bytes;
}

export interface LiveInput {
  files: PackageFile[];
  reference: DesignReference;
  pickAndPlace?: ReturnType<typeof parsePickAndPlace>;
  bom?: ReturnType<typeof parseBom>;
  netlists: { schematic: Netlist; pcb: Netlist };
}

/** 把一次导出整理成核验引擎的输入：被检文件来自导出，标准答案来自图元和网表。 */
export function liveInput(result: ProductionExport, bytes = fileBytes): LiveInput {
  const { gerber, pcbNetlistFile, pnpCsv, bomCsv } = result.files;
  const text = (file: ExportedFile | null | undefined, what: string) =>
    new TextDecoder('utf-8', { fatal: true }).decode(bytes(file, what));
  const reference = buildReference(result.data);
  if (!reference.components.length && !reference.pins.length && !reference.copper.length)
    throw new Error(`${result.board.name} 的 PCB 是空的，没有器件、焊盘和走线，无需核验。`);
  const netlists = {
    schematic: parseJlcedaNetlist(text(result.schNetlists.JLCEDA, '原理图网表'), '原理图网表'),
    pcb: parseJlcedaNetlist(text(pcbNetlistFile, 'PCB 网表'), 'PCB 网表'),
  };
  return {
    files: unzipPackage(bytes(gerber, 'Gerber 压缩包'), gerber!.name),
    reference,
    ...(pnpCsv && { pickAndPlace: parsePickAndPlace(bytes(pnpCsv, '坐标文件'), pnpCsv.name) }),
    ...(bomCsv && { bom: parseBom(bytes(bomCsv, 'BOM'), bomCsv.name) }),
    netlists,
  };
}
