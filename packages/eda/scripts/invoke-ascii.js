const value = await zeroScrapTemplate();
// 第一行的调用由客户端替换成固定模板。异常直接传给 CLI，保留 EXECUTION_ERROR。
// [] 表示 undefined，[value] 表示其他值。Blob 把 JSON 编码为 UTF-8。
const json = JSON.stringify(value === undefined ? [] : [value]);
return await new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.onabort = () => reject(new Error('返回值编码被中止'));
  reader.readAsDataURL(new Blob([json]));
});
