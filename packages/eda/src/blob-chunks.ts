import { randomUUID } from 'node:crypto';

import type { EdaClient } from './client.ts';

export class BlobNotRetainedError extends Error {
  constructor() {
    super('编辑器未跨 invoke 保留暂存的 Blob');
  }
}

/**
 * stage 在同一会话内把 { owner: key, blob } 暂存到 globalThis[key] 并返回 blob.size，
 * 或在无需暂存时直接返回 { inline: value }。
 * B(n) = 4 × ceil(n / 3)。4 MiB 分块先转 base64，再由 invokeTemplate 把 ["..."] 转 base64。
 * 计入 CLI 最外层 JSON 字符串的引号，共 B(B(4_194_304) + 4) + 2 = 7_456_554 < 8_388_608 字节。
 */
export async function readBlobChunks<T = never>(
  client: Pick<EdaClient, 'invokeTemplate'>,
  sessionId: string,
  stage: (key: string) => Promise<number | { inline: T }>,
  chunkBytes = 4 * 1024 * 1024,
): Promise<Buffer | T> {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) throw new Error('分块大小无效');
  const key = `ZeroScrap_blob_${randomUUID()}`;
  const invoke = async (args: Record<string, unknown>): Promise<unknown> => {
    const env = await client.invokeTemplate(sessionId, 'blob-chunk', { key, ...args });
    if (!env.ok) throw new Error(`${env.error.code} ${env.error.message}`);
    return env.value;
  };
  const release = async (): Promise<boolean> => {
    const released = await invoke({ release: true });
    if (released === null) return false;
    if (released !== true) throw new Error('编辑器未确认释放');
    return true;
  };

  let result: Buffer = Buffer.alloc(0);
  let failure: Error | undefined;
  let inline = false;
  try {
    const size = await stage(key);
    if (typeof size === 'object' && size && 'inline' in size) {
      inline = true;
      return size.inline;
    }
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Blob 长度无效：${size}`);
    result = Buffer.alloc(size);
    for (let offset = 0; offset < size; offset += chunkBytes) {
      const length = Math.min(chunkBytes, size - offset);
      const value = await invoke({ offset, length, size });
      if (value === null) throw new BlobNotRetainedError();
      if (typeof value !== 'string') throw new Error(`偏移 ${offset} 未返回 base64 字符串`);
      const chunk = Buffer.from(value, 'base64');
      if (chunk.length !== length) {
        throw new Error(`偏移 ${offset} 分块长度不符：需要 ${length}，收到 ${chunk.length}`);
      }
      if (chunk.toString('base64') !== value) throw new Error(`偏移 ${offset} 的 base64 无效`);
      chunk.copy(result, offset);
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  } finally {
    // 即使 stage 超时，编辑器也可能已暂存 Blob。
    if (!inline) {
      try {
        if (!(await release())) failure ??= new BlobNotRetainedError();
      } catch (error) {
        const message = `释放 Blob 失败：${error instanceof Error ? error.message : String(error)}`;
        failure = failure
          ? new AggregateError([failure, error], `${failure.message}；${message}`)
          : new Error(message, { cause: error });
      }
    }
  }
  if (failure) throw failure;
  return result;
}
