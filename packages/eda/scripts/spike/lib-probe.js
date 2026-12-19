// spike 只读探针：按立创 C 编号和关键字查系统库器件，只返回摘要字段。
// 参数：{ lcscIds: string[], keys: string[] }
const args = __CLI__.args || {};
const pick = (item) => {
  if (!item || typeof item !== 'object') return item;
  const out = {};
  for (const k of Object.keys(item)) {
    const v = item[k];
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
    else if (typeof v === 'object')
      out[k] = Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => x === null || typeof x !== 'object')
          .slice(0, 12),
      );
  }
  return out;
};
const result = { byLcsc: {}, byKey: {} };
for (const id of args.lcscIds || []) {
  try {
    const r = await eda.lib_Device.getByLcscIds(id);
    result.byLcsc[id] = Array.isArray(r) ? r.slice(0, 2).map(pick) : pick(r);
  } catch (e) {
    result.byLcsc[id] = { error: String((e && e.message) || e) };
  }
}
for (const key of args.keys || []) {
  try {
    const r = await eda.lib_Device.search(key, undefined, undefined, undefined, 5, 1);
    result.byKey[key] = (r || []).slice(0, 3).map(pick);
  } catch (e) {
    result.byKey[key] = { error: String((e && e.message) || e) };
  }
}
return result;
