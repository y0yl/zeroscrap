// 仅在页面内存暂存 20 MiB 测试数据，不使用工程或文件系统。
const { key } = __CLI__.args;
if (!/^ZeroScrap_blob_[0-9a-f-]{36}$/.test(key) || key in globalThis) {
  throw new Error('Blob 暂存键无效或已占用');
}

// xorshift32，每轮取低 8 位。期望值在 Node 端独立生成。
const bytes = new Uint8Array(20 * 1024 * 1024);
let x = 0x12345678;
for (let i = 0; i < bytes.length; i++) {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  bytes[i] = x & 0xff;
}
const blob = new Blob([bytes]);
globalThis[key] = { owner: key, blob };
return blob.size;
