// 参数 { board, ref, x, y, dx, dy } 的坐标和偏移单位为 mil。只在语料副本移动一个器件。
const SCRATCH = 'ZeroScrap-Scratch';
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
if (!/^ZS-[\w-]+$/.test(args.board)) throw new Error('语料板名必须以 ZS- 开头');
if (typeof args.ref !== 'string' || !args.ref) throw new Error('缺少位号');
const { x, y, dx, dy } = args;
if (![x, y, dx, dy].every(Number.isFinite) || Math.hypot(dx, dy) !== 5 || dx * dy !== 0)
  throw new Error('移动参数无效');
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
if (!created.startsWith(`${args.board}_`) || !/^\d+$/.test(created.slice(args.board.length + 1)))
  throw new Error(`副本名不符合预期：${created}`);
let board;
for (let i = 0; i < 80 && !(board && board.pcb && board.schematic); i++) {
  await ready();
  board = await find(created);
  if (!board || !board.pcb || !board.schematic) await sleep(250);
}
if (!board || !board.pcb || !board.schematic) throw new Error('副本缺少原理图或 PCB');
if (!board.pcb.uuid || !source.pcb.uuid || board.pcb.uuid === source.pcb.uuid)
  throw new Error('副本与原板是同一份 PCB，拒绝写入');
if (!board.schematic.uuid || board.schematic.uuid === source.schematic?.uuid)
  throw new Error('副本没有独立的原理图，拒绝写入');

const tab = await eda.dmt_EditorControl.openDocument(board.pcb.uuid);
if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(board.pcb.uuid, 60000)))
  throw new Error('PCB 未就绪');

if (!(await eda.dmt_EditorControl.activateDocument(tab))) throw new Error('激活副本失败');
const ensureCopy = async () => {
  const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (current?.uuid !== board.pcb.uuid || current.tabId !== tab)
    throw new Error('当前文档不是副本 PCB，拒绝写入');
};
await ensureCopy();
const api = eda.pcb_PrimitiveComponent;
const matches = (await api.getAll()).filter((c) => c.getState_Designator() === args.ref);

const at = (c, a, b) =>
  c?.getState_Designator() === args.ref &&
  Math.hypot(c.getState_X() - a, c.getState_Y() - b) < 0.001;
if (matches.length !== 1 || !at(matches[0], x, y)) throw new Error('位号或移动前坐标不符');
const id = matches[0].getState_PrimitiveId();
await ensureCopy();
await api.modify(id, { x: x + dx, y: y + dy });
if (!at(await api.get(id), x + dx, y + dy)) throw new Error('移动后回读失败');
await ensureCopy();
await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
await ensureCopy();
if (!(await eda.pcb_Document.save())) throw new Error('副本 PCB 保存失败');
return { board: created, pcbUuid: board.pcb.uuid, ref: args.ref };
