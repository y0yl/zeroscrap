import { strToU8, Zip, ZipPassThrough, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { ParseError } from '@zeroscrap/core';
import { unzipXlsx } from '../../../../packages/core/src/parsers/xlsx-zip.ts';

const file = '工作簿';

function expectError(bytes: Uint8Array, code = 'XLSX_INVALID_ZIP', limit = 1024): void {
  try {
    unzipXlsx(bytes, file, limit);
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
    expect(error).toMatchObject({ code, file, line: 1 });
    expect((error as ParseError).reason).toMatch(/[一-龥]/);
    return;
  }
  expect.fail(`期望抛出 ${code}`);
}

// 单部件、无 ZIP 注释，便于构造相互矛盾的文件头或损坏的压缩流。
function fixture(content = 'part', level: 0 | 6 = 6) {
  const bytes = zipSync({ x: strToU8(content) }, { level });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const central = view.getUint32(bytes.length - 6, true);
  const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  return { bytes, view, central, start };
}

describe('xlsx 的 ZIP 容器', () => {
  it('按所有部件的总解压字节数限额，兼容非零起始偏移、UTF-8 名称和 ZIP 注释', () => {
    const zip = zipSync({ 甲: strToU8('1'), 乙: [strToU8('ab'), { level: 0 }] });
    const bytes = Uint8Array.of(0, ...zip, 1, 2).subarray(1);
    bytes[zip.length - 2] = 2;
    expect(unzipXlsx(bytes, file, 3)).toEqual(
      new Map([
        ['甲', strToU8('1')],
        ['乙', strToU8('ab')],
      ]),
    );
    expectError(bytes, 'XLSX_TOO_LARGE', 2);
  });

  it('拒绝伪造的小解压尺寸和相符的前缀 CRC', () => {
    const { bytes, view, central } = fixture('a'.repeat(100_000));
    const crc = fixture('a').view.getUint32(14, true);
    for (const offset of [14, central + 16]) {
      view.setUint32(offset, crc, true);
      view.setUint32(offset + 8, 1, true);
    }
    expectError(bytes, 'XLSX_INVALID_ZIP', 1);
  });

  it('校验流式 ZIP 的数据描述符', () => {
    const chunks: number[] = [];
    const zip = new Zip((error, bytes) => {
      if (error) throw error;
      chunks.push(...bytes);
    });
    const entry = new ZipPassThrough('x');
    zip.add(entry);
    entry.push(strToU8('abc'), true);
    zip.end();
    const bytes = Uint8Array.from(chunks);
    expect(unzipXlsx(bytes, file, 3).get('x')).toEqual(strToU8('abc'));
    const central = new DataView(bytes.buffer).getUint32(bytes.length - 6, true);
    bytes[central - 4] = 4;
    expectError(bytes);
  });

  it('拒绝本地文件头或中央目录中有加密标记的文件', () => {
    const { bytes, central } = fixture();
    for (const offset of [6, central + 8]) {
      const encrypted = bytes.slice();
      encrypted[offset] = 1;
      expectError(encrypted, 'XLSX_ENCRYPTED');
    }
  });

  it('拒绝 CRC 不符、压缩流损坏、签名损坏及截断的 ZIP', () => {
    const stored = fixture('abc', 0);
    stored.bytes[stored.start] = 0;
    expectError(stored.bytes);
    const { bytes, start, central } = fixture();
    for (const offset of [0, start, central, bytes.length - 22]) {
      const damaged = bytes.slice();
      damaged[offset] = 0xff;
      expectError(damaged);
    }
    expectError(bytes.subarray(0, -1));
    expectError(bytes.subarray(0, 4));
  });
});
