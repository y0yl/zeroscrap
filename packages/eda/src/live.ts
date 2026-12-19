import { readBlobChunks } from './blob-chunks.ts';
import type { EdaClient } from './client.ts';
import type { EdaEnvelope } from './envelope.ts';
import {
  EdaError,
  liveInput as convert,
  validateExport,
  type ProductionExport,
  type ExportedFile,
  type LiveInput,
} from './production.ts';
export {
  EdaError,
  type ProductionExport,
  type ExportedFile,
  type LiveInput,
} from './production.ts';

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
  let result: ProductionExport;
  try {
    const transfer = await readBlobChunks(client, sessionId, async (blobKey) => {
      const value = unwrap(
        await client.invokeTemplate<ProductionExport | number>(
          sessionId,
          'export-production',
          {
            blobKey,
            ...(board !== undefined && { board }),
            netlistTypes: ['JLCEDA'],
            withPreview: false,
          },
          300_000,
        ),
        '导出生产文件',
      );
      return typeof value === 'number' ? value : { inline: value };
    });
    result = Buffer.isBuffer(transfer)
      ? (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(transfer)) as ProductionExport)
      : transfer;
  } catch (error) {
    if (error instanceof EdaError) throw error;
    throw new EdaError(
      `导出生产文件传输失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return validateExport(result, board);
}

export function fileBytes(file: ExportedFile | null | undefined, what: string): Uint8Array {
  if (!file) throw new EdaError(`缺少${what}`);
  return Buffer.from(file.base64, 'base64');
}

export function liveInput(result: ProductionExport): LiveInput {
  return convert(result, fileBytes);
}
