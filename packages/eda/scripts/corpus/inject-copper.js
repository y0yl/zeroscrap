// 设计层故障注入：把一块语料板复制成副本，只在副本上删线、加线，重铺覆铜后保存。原板不改。
// 只在 ZeroScrap-Scratch 里执行，原板的名字必须以 ZS- 开头。坐标单位 mil。
// 参数：{ board, remove: [line], add: [line] }，
//   line = { layer, net, x1, y1, x2, y2, width }，net 为空字符串表示无网络。
// 副本里图元的 ID 可能与原板不同，所以按图层、网络和端点找要删的走线。
const SCRATCH = 'ZeroScrap-Scratch';
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
if (!/^ZS-[\w-]+$/.test(args.board)) throw new Error('语料板名必须以 ZS- 开头');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ready = async () => {
  if (!(await eda.dmt_Project.waitForReady(project.uuid, 60000))) throw new Error('工程树未就绪');
};
const find = async (name) =>
  ((await eda.dmt_Board.getAllBoardsInfo()) || []).find((b) => b.name === name);
await ready();
const source = await find(args.board);
if (!source || !source.pcb) throw new Error(`找不到语料板 ${args.board}`);
const created = await eda.dmt_Board.copyBoard(args.board);
if (!created) throw new Error('复制板子失败');
await ready();
// 副本由编辑器命名为“原名_序号”。4.1.128 复制后立刻改名不稳定，所以沿用这个名字。
if (!created.startsWith(`${args.board}_`)) throw new Error(`副本名不符合预期：${created}`);
let board;
for (let i = 0; i < 80 && !(board && board.pcb && board.schematic); i++) {
  await ready();
  board = await find(created);
  if (!board || !board.pcb || !board.schematic) await sleep(250);
}
if (!board || !board.pcb || !board.schematic) throw new Error('副本缺少原理图或 PCB');
if (board.pcb.uuid === source.pcb.uuid) throw new Error('副本与原板是同一份 PCB，拒绝写入');

const tab = await eda.dmt_EditorControl.openDocument(board.pcb.uuid);
if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(board.pcb.uuid, 60000)))
  throw new Error('PCB 未就绪');
await eda.dmt_EditorControl.activateDocument(tab);

const near = (a, b) => Math.abs(a - b) < 0.01;
const lines = await eda.pcb_PrimitiveLine.getAll();
const ids = args.remove.map((r) => {
  const found = lines.filter((l) => {
    if (l.getState_Layer() !== r.layer || (l.getState_Net() || '') !== r.net) return false;
    const [x1, y1, x2, y2] = [
      l.getState_StartX(),
      l.getState_StartY(),
      l.getState_EndX(),
      l.getState_EndY(),
    ];
    return (
      (near(x1, r.x1) && near(y1, r.y1) && near(x2, r.x2) && near(y2, r.y2)) ||
      (near(x1, r.x2) && near(y1, r.y2) && near(x2, r.x1) && near(y2, r.y1))
    );
  });
  if (found.length !== 1)
    throw new Error(`要删的走线匹配到 ${found.length} 条：${JSON.stringify(r)}`);
  return found[0].getState_PrimitiveId();
});
if (ids.length && !(await eda.pcb_PrimitiveLine.delete(ids))) throw new Error('删除走线失败');
for (const a of args.add)
  if (!(await eda.pcb_PrimitiveLine.create(a.net, a.layer, a.x1, a.y1, a.x2, a.y2, a.width)))
    throw new Error(`加线失败：${JSON.stringify(a)}`);
const groups = (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;
if (!(await eda.pcb_Document.save())) throw new Error('PCB 保存失败');
return {
  board: created,
  pcbUuid: board.pcb.uuid,
  removed: ids.length,
  added: args.add.length,
  groups,
};
