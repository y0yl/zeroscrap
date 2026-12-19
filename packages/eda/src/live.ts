import {
  parseBom,
  parsePickAndPlace,
  parseJlcedaNetlist,
  unzipPackage,
  type DesignReference,
  type Netlist,
  type PackageFile,
} from '@zeroscrap/core';

import type { EdaClient } from './client.ts';
import type { EdaEnvelope } from './envelope.ts';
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

export function unwrap<T>(envelope: EdaEnvelope<T>, what: string): T {
  if (!envelope.ok)
    throw new EdaError(`${what}失败：${envelope.error.code} ${envelope.error.message}`);
  return envelope.value;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 在自己打开的无头会话里处理一个工程，结束后关闭并销毁这个会话，不影响用户的窗口。 */
export async function withProject<T>(
  client: EdaClient,
  path: string,
  work: (sessionId: string) => Promise<T>,
): Promise<T> {
  const { sessionId } = unwrap(await client.open(path, true), '打开工程');
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const info = await client.invokeTemplate<{ friendlyName?: string } | null>(
        sessionId,
        'project-info',
        undefined,
        10_000,
      );
      if (info.ok && info.value?.friendlyName) break;
      if (Date.now() > deadline) throw new EdaError(`工程 60 秒内没有就绪：${path}`);
      await sleep(500);
    }
    return await work(sessionId);
  } finally {
    await client.sessionClose(sessionId);
  }
}

/** 只读导出一块板的生产文件、网表和图元，缺少必需数据时报错。 */
export async function exportProduction(
  client: EdaClient,
  sessionId: string,
  board?: string,
): Promise<ProductionExport> {
  const result = unwrap(
    await client.invokeTemplate<ProductionExport>(
      sessionId,
      'export-production',
      { ...(board !== undefined && { board }), netlistTypes: ['JLCEDA'], withPreview: false },
      300_000,
    ),
    '导出生产文件',
  );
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

export function fileBytes(file: ExportedFile | null | undefined, what: string): Uint8Array {
  if (!file) throw new EdaError(`缺少${what}`);
  return Buffer.from(file.base64, 'base64');
}

export interface LiveInput {
  files: PackageFile[];
  reference: DesignReference;
  pickAndPlace?: ReturnType<typeof parsePickAndPlace>;
  bom?: ReturnType<typeof parseBom>;
  netlists: { schematic: Netlist; pcb: Netlist };
}

/** 把一次导出整理成核验引擎的输入：被检文件来自导出，标准答案来自图元和网表。 */
export function liveInput(result: ProductionExport): LiveInput {
  const { gerber, pcbNetlistFile, pnpCsv, bomCsv } = result.files;
  const text = (file: ExportedFile | null | undefined, what: string) =>
    new TextDecoder('utf-8', { fatal: true }).decode(fileBytes(file, what));
  const reference = buildReference(result.data);
  const netlists = {
    schematic: parseJlcedaNetlist(text(result.schNetlists.JLCEDA, '原理图网表'), '原理图网表'),
    pcb: parseJlcedaNetlist(text(pcbNetlistFile, 'PCB 网表'), 'PCB 网表'),
  };
  return {
    files: unzipPackage(fileBytes(gerber, 'Gerber 压缩包'), gerber!.name),
    reference,
    ...(pnpCsv && { pickAndPlace: parsePickAndPlace(fileBytes(pnpCsv, '坐标文件'), pnpCsv.name) }),
    ...(bomCsv && { bom: parseBom(fileBytes(bomCsv, 'BOM'), bomCsv.name) }),
    netlists,
  };
}
