// 读取或释放本次传输的暂存 Blob。若 invoke 间没有保留该变量，返回 null。
const { key, offset, length, size, release } = __CLI__.args;
if (!/^ZeroScrap_blob_[0-9a-f-]{36}$/.test(key)) throw new Error('Blob 暂存键无效');
const slot = globalThis[key];
if (!slot || slot.owner !== key) return null;
if (release === true) return Reflect.deleteProperty(globalThis, key);
if (slot.blob.size !== size) throw new Error(`Blob 长度不符：需要 ${size}，实际 ${slot.blob.size}`);

const part = slot.blob.slice(offset, offset + length);
return await new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(reader.error);
  reader.onabort = () => reject(new Error('分块读取被中止'));
  reader.readAsDataURL(part);
});
