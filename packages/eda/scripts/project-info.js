// 零废板固定模板 project-info（只读）：返回当前窗口打开的工程的基本信息，没有打开工程时返回 null。
// 运行方式：lceda-pro invoke --session <id> --code-file <本文件>（函数体，可用 await / return）。
// 参数：无。只调用 DMT_Project.getCurrentProjectInfo（4.1.128 已核实，见 docs/eda-api-notes.md）。
const info = await eda.dmt_Project.getCurrentProjectInfo();
if (!info) return null;
const documents = {};
for (const doc of Array.isArray(info.data) ? info.data : []) {
  const type = doc && typeof doc.itemType === 'string' ? doc.itemType : 'unknown';
  documents[type] = (documents[type] || 0) + 1;
}
return {
  uuid: info.uuid,
  name: info.name,
  friendlyName: info.friendlyName,
  documents,
};
