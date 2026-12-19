// 只读。length 为字符数。固定中文前缀，末尾增减 ASCII 即可逐字节测边界。
// quote 用一个双引号替换一个 a，只有 JSON 转义后的长度会增加。
const { length, chinese, quote } = __CLI__.args;
if (!Number.isInteger(length) || length < 1 || length > 16 * 1024 * 1024)
  throw new Error('length 超出探针范围');
if (!Number.isInteger(chinese) || chinese < 0 || chinese > length)
  throw new Error('chinese 超出探针范围');
const prefix = quote ? '"' : '中'.repeat(chinese);
return prefix + 'a'.repeat(length - prefix.length);
