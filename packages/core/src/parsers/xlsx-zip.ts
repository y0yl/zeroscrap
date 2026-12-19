import { inflateSync } from 'fflate';

import { ParseError } from '../errors.ts';

// PKWARE APPNOTE「CRC-32」：fflate 解压时不核验 ZIP 的 CRC，另行检查每个部件。
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return ~crc >>> 0;
}

/** ECMA-376 Part 2「Physical Packaging Model」：只读单卷 ZIP32 的存储和 DEFLATE 条目。 */
export function unzipXlsx(
  bytes: Uint8Array,
  file: string,
  maxUncompressedBytes: number,
): Map<string, Uint8Array> {
  // 容器层错误还没有工作表行号，统一定位到文件开头。
  function fail(reason: string, code = 'XLSX_INVALID_ZIP'): never {
    throw new ParseError({ file, line: 1, code, reason });
  }

  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const u16 = (i: number) => view.getUint16(i, true);
    const u32 = (i: number) => view.getUint32(i, true);
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

    // APPNOTE「End of central directory record」：注释长度要恰好覆盖到文件尾。
    let end = bytes.length - 22;
    const lower = Math.max(0, end - 0xffff);
    while (end >= lower && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) {
      end--;
    }
    if (end < lower) fail('缺少完整的 ZIP 中央目录结束记录');
    const count = u16(end + 10);
    const directory = u32(end + 16);
    if (u32(end + 4) !== 0 || u16(end + 8) !== count || directory + u32(end + 12) !== end) {
      fail('ZIP 中央目录损坏或使用了不支持的分卷、ZIP64 格式');
    }

    const parts = new Map<string, Uint8Array>();
    let total = 0;
    let pos = directory;
    for (let i = 0; i < count; i++) {
      // APPNOTE「Central directory structure」「Local file header」：交叉检查部件元数据。
      if (pos + 46 > end || u32(pos) !== 0x02014b50) fail('ZIP 中央目录条目损坏');
      const flags = u16(pos + 8);
      const method = u16(pos + 10);
      const crc = u32(pos + 16);
      const compressed = u32(pos + 20);
      const size = u32(pos + 24);
      const nameLength = u16(pos + 28);
      const local = u32(pos + 42);
      if (local + 30 > directory || u32(local) !== 0x04034b50) fail('ZIP 本地文件头损坏');
      const localFlags = u16(local + 6);
      // APPNOTE「General purpose bit flag」：传统加密、强加密或加密中央目录。
      if ((flags | localFlags) & 0x2041 || method === 99) {
        fail('不支持加密的工作簿，请先解密', 'XLSX_ENCRYPTED');
      }
      if (method !== 0 && method !== 8) fail(`不支持 ZIP 压缩方法 ${method}`);
      // fflate Zip 流式写入只在本地文件头置位 bit 3，仍需验证描述符。
      if (
        (flags | (localFlags & 8)) !== localFlags ||
        method !== u16(local + 8) ||
        u16(pos + 34) !== 0
      ) {
        fail('ZIP 文件头与中央目录不一致');
      }
      const start = local + 30 + nameLength + u16(local + 28);
      const stop = start + compressed;
      if (stop > directory || nameLength !== u16(local + 26)) fail('ZIP 条目长度错误');
      const name = utf8.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
      if (
        !name ||
        name !== utf8.decode(bytes.subarray(local + 30, local + 30 + nameLength)) ||
        parts.has(name)
      ) {
        fail('ZIP 部件名称缺失、不一致或重复');
      }
      // APPNOTE「Data descriptor」：流式写入时，校验和与长度紧随数据，签名可省略。
      let info = local + 14;
      if (localFlags & 8) {
        info = u32(stop) === 0x08074b50 ? stop + 4 : stop;
        if (info + 12 > directory) fail('ZIP 数据描述符缺失');
      }
      if (u32(info) !== crc || u32(info + 4) !== compressed || u32(info + 8) !== size) {
        fail(`ZIP 部件 ${name} 的校验和或长度与中央目录不一致`);
      }
      total += size;
      if (!Number.isSafeInteger(maxUncompressedBytes) || total > maxUncompressedBytes) {
        fail(`ZIP 解压后总大小超过限制（${maxUncompressedBytes} 字节）`, 'XLSX_TOO_LARGE');
      }
      // APPNOTE「Compression method」：存储条目零拷贝。DEFLATE 用固定缓冲区限制实际
      // 输出，多留一字节识别伪造的小尺寸（fflate 会截断超出 out 长度的结果）。
      // RFC 1951「Compressed blocks (length and distance codes)」：长度和距离至少各占 1 bit，
      // 一对最多输出 258 字节。与 fflate 的 unzipSync 一样，在分配前排除不可能的尺寸。
      if (method === 8 && (compressed < 2 || size > compressed * 4 * 258)) {
        fail(`ZIP 部件 ${name} 的 DEFLATE 长度无效`);
      }
      const data = bytes.subarray(start, stop);
      const part = method === 0 ? data : inflateSync(data, { out: new Uint8Array(size + 1) });
      if (part.length !== size || crc32(part) !== crc) fail(`ZIP 部件 ${name} 长度或 CRC 校验失败`);
      parts.set(name, part);
      pos += 46 + nameLength + u16(pos + 30) + u16(pos + 32);
    }
    if (pos !== end) fail('ZIP 中央目录长度错误');
    return parts;
  } catch (error) {
    if (error instanceof ParseError) throw error;
    fail('ZIP 文件损坏，无法读取部件或解压数据');
  }
}
