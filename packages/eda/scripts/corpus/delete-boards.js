// 删除语料板：只在 ZeroScrap-Scratch 里执行，只删名字以 ZS- 开头的板及其原理图、PCB。
// dmt_Board.deleteBoard 只解除关联，原理图和 PCB 会变成游离文档，所以要另外删除。
// 参数：{ boards: string[], copies?: boolean, orphans?: boolean }，copies 表示连同复制出来的
// “原名_序号”一起删，orphans 表示同时清掉不属于任何板的原理图和 PCB。
const SCRATCH = 'ZeroScrap-Scratch';
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
if (!args.boards.every((name) => /^ZS-[\w-]+$/.test(name)))
  throw new Error('语料板名必须以 ZS- 开头');
const ready = async () => {
  if (!(await eda.dmt_Project.waitForReady(project.uuid, 60000))) throw new Error('工程树未就绪');
};
const deleted = { boards: [], schematics: [], pcbs: [] };
const removeDocs = async (schematics, pcbs) => {
  for (const uuid of schematics) {
    if (!(await eda.dmt_Schematic.deleteSchematic(uuid))) throw new Error('删除原理图失败');
    deleted.schematics.push(uuid);
  }
  for (const uuid of pcbs) {
    if (!(await eda.dmt_Pcb.deletePcb(uuid))) throw new Error('删除 PCB 失败');
    deleted.pcbs.push(uuid);
  }
  await ready();
};
await ready();
for (const board of (await eda.dmt_Board.getAllBoardsInfo()) || []) {
  const copy = args.copies && args.boards.includes(board.name.replace(/_\d+$/, ''));
  if (!args.boards.includes(board.name) && !copy) continue;
  if (!(await eda.dmt_Board.deleteBoard(board.name))) throw new Error(`删除 ${board.name} 失败`);
  deleted.boards.push(board.name);
  await ready();
  await removeDocs(
    board.schematic ? [board.schematic.uuid] : [],
    board.pcb ? [board.pcb.uuid] : [],
  );
}
if (args.orphans) {
  const loose = (list) => (list || []).filter((d) => !d.parentBoardName).map((d) => d.uuid);
  await removeDocs(
    loose(await eda.dmt_Schematic.getAllSchematicsInfo()),
    loose(await eda.dmt_Pcb.getAllPcbsInfo()),
  );
}
return { deleted, boards: ((await eda.dmt_Board.getAllBoardsInfo()) || []).map((b) => b.name) };
