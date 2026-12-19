import { crc32, deflateSync } from 'node:zlib';

function integer(value) {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(value);
  return data;
}
function chunk(tag, data) {
  const body = Buffer.concat([Buffer.from(tag), data]);
  return Buffer.concat([integer(data.length), body, integer(crc32(body))]);
}

// 圆角板框、两条走线及带焊盘的对勾。坐标系 64 × 64，四点采样。
function pixel(x, y) {
  if (Math.hypot(Math.max(0, Math.abs(x - 32) - 18), Math.max(0, Math.abs(y - 32) - 18)) > 12)
    return [0, 0, 0, 0];
  const pad = (a, b) => Math.hypot(x - a, y - b);
  const line = (a, b, c, d) => {
    const u = c - a,
      v = d - b;
    const t = Math.max(0, Math.min(1, ((x - a) * u + (y - b) * v) / (u * u + v * v)));
    return pad(a + u * t, b + v * t);
  };
  if (
    Math.min(line(15, 32, 27, 44), line(27, 44, 49, 20)) < 3.4 ||
    pad(15, 32) < 4.6 ||
    pad(49, 20) < 4.6
  )
    return [235, 255, 245, 255];
  const r = Math.min(pad(27, 19), pad(42, 47));
  if (
    r >= 1.6 &&
    (r < 4 || (x < 27 && Math.abs(y - 19) < 1.3) || (x > 42 && Math.abs(y - 47) < 1.3))
  )
    return [88, 223, 177, 255];
  return [7, Math.round(108 - y * 0.65), 81, 255];
}
export function logo() {
  const n = 512;
  const header = Buffer.concat([integer(n), integer(n), Buffer.from([8, 6, 0, 0, 0])]);
  const pixels = Buffer.alloc(n * (1 + n * 4));
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const offset = y * (1 + n * 4) + 1 + x * 4;
      const sum = [0, 0, 0, 0];
      for (const dx of [0.25, 0.75])
        for (const dy of [0.25, 0.75]) {
          const sample = pixel((x + dx) / 8, (y + dy) / 8);
          for (let c = 0; c < 4; c++) sum[c] += sample[c];
        }
      for (let c = 0; c < 4; c++) pixels[offset + c] = Math.round(sum[c] / 4);
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
