// 新建专用草稿工程 ZeroScrap-Scratch（语料生成器以后也只复用这一个工程）。
// 工程名写死在模板里，不从参数读取，防止误建或误写其他工程。无参数。
const NAME = 'ZeroScrap-Scratch';
const before = await eda.dmt_Project.getCurrentProjectInfo();
if (before) throw new Error(`会话里已打开工程 ${before.name}，为免丢失未保存数据，不在此会话新建`);
const uuid = await eda.dmt_Project.createProject(
  NAME,
  NAME,
  undefined,
  undefined,
  'ZeroScrap 专用草稿工程：spike 与合成语料生成器只写这个工程。',
  undefined,
  'eprj3',
);
if (!uuid) throw new Error('createProject 返回 undefined');
let current = await eda.dmt_Project.getCurrentProjectInfo();
let opened = false;
if (!current || current.uuid !== uuid) {
  opened = await eda.dmt_Project.openProject(uuid);
  current = await eda.dmt_Project.getCurrentProjectInfo();
}
const ready = await eda.dmt_Project.waitForReady(uuid, 60000);
return {
  uuid,
  openedByCall: opened,
  ready,
  current: current
    ? { uuid: current.uuid, name: current.name, friendlyName: current.friendlyName }
    : null,
  projectsPaths: await eda.sys_FileSystem.getProjectsPaths(),
};
