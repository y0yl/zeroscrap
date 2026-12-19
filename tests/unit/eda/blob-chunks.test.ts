import { describe, expect, it, vi } from 'vitest';

import { BlobNotRetainedError, readBlobChunks } from '@zeroscrap/eda';
import type { EdaClient, EdaEnvelope } from '@zeroscrap/eda';

function mockTransfer(input: Buffer) {
  const stage = vi.fn<(key: string) => Promise<number>>().mockResolvedValue(input.length);
  const read = vi.fn((offset: number, length: number): string | null =>
    input.subarray(offset, offset + length).toString('base64'),
  );
  const release = vi.fn((): boolean | null => true);
  const client: Pick<EdaClient, 'invokeTemplate'> = {
    invokeTemplate<T>(sessionId: string, template: string, args?: Record<string, unknown>) {
      expect(sessionId).toBe('test');
      expect(template).toBe('spike/blob-chunk');
      expect(args?.key).toMatch(/^ZeroScrap_/);
      expect(args?.key).toBe(stage.mock.calls[0]?.[0]);
      const value = args?.release ? release() : read(Number(args?.offset), Number(args?.length));
      return Promise.resolve<EdaEnvelope<T>>({ ok: true, value: value as T });
    },
  };
  const run = () => readBlobChunks(client, 'test', stage, 2);
  return { run, stage, read, release };
}

describe('[mock-eda] readBlobChunks', () => {
  it.each([
    {
      name: '整除',
      bytes: [0, 255, 1, 128],
      calls: [
        [0, 2],
        [2, 2],
      ],
    },
    {
      name: '有余数',
      bytes: [0, 255, 1],
      calls: [
        [0, 2],
        [2, 1],
      ],
    },
    { name: '空文件', bytes: [], calls: [] },
  ])('$name 时按偏移拼接二进制并释放一次', async ({ bytes, calls }) => {
    const input = Buffer.from(bytes);
    const { run, read, release } = mockTransfer(input);
    await expect(run()).resolves.toEqual(input);
    expect(read.mock.calls).toEqual(calls);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('暂存调用失败也尝试释放', async () => {
    const { run, stage, release } = mockTransfer(Buffer.alloc(1));
    stage.mockRejectedValueOnce(new Error('暂存超时'));
    release.mockReturnValueOnce(null);
    await expect(run()).rejects.toThrow('暂存超时');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('中途读取失败时仍释放', async () => {
    const { run, read, release } = mockTransfer(Buffer.alloc(5));
    read.mockReturnValueOnce('AAA=').mockImplementationOnce(() => {
      throw new Error('读取中断');
    });
    await expect(run()).rejects.toThrow('读取中断');
    expect(read).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('跨调用未保留暂存变量时明确失败', async () => {
    const { run, read, release } = mockTransfer(Buffer.alloc(1));
    read.mockReturnValueOnce(null);
    release.mockReturnValueOnce(null);
    await expect(run()).rejects.toThrow(BlobNotRetainedError);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('分块长度不符时报告偏移并释放', async () => {
    const { run, read, release } = mockTransfer(Buffer.alloc(3));
    read.mockReturnValueOnce('AA==');
    await expect(run()).rejects.toThrow('偏移 0 分块长度不符');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('读取成功但释放失败时拒绝返回结果', async () => {
    const { run, release } = mockTransfer(Buffer.alloc(2));
    release.mockReturnValueOnce(false);
    await expect(run()).rejects.toThrow('释放 Blob 失败');
  });
});
