const value = await zeroScrapTemplate();
// 第一行的调用由客户端替换成固定模板。异常直接传给 CLI，保留 EXECUTION_ERROR。
// [] 表示 undefined，[value] 表示其他值。Blob 把 JSON 编码为 UTF-8。
// 仅 CLI 导出指定 blobKey。小结果直接沿用原信封，大结果只传暂存的字节数。
const key = typeof __CLI__ !== 'undefined' && __CLI__.args?.blobKey;
let payload;
if (key) {
  if (!/^ZeroScrap_blob_[0-9a-f-]{36}$/.test(key) || key in globalThis)
    throw new Error('Blob 暂存键无效或已占用');
  const blob = new Blob([JSON.stringify(value)]);
  // 包装数组加两个字节，base64 再加 CLI 字符串两端的引号。
  if (4 * Math.ceil((blob.size + 2) / 3) + 2 > 8388608) {
    globalThis[key] = { owner: key, blob };
    payload = new Blob([JSON.stringify([blob.size])]);
  } else {
    payload = new Blob(['[', blob, ']']);
  }
} else {
  payload = new Blob([JSON.stringify(value === undefined ? [] : [value])]);
}
return await new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.onabort = () => reject(new Error('返回值编码被中止'));
  reader.readAsDataURL(payload);
});
