// EDA 自身的判据：DRC 明细与剩余飞线。只读，不保存。参数：{ board }
const args = __CLI__.args;
const board = (await eda.dmt_Board.getAllBoardsInfo()).find((b) => b.name === args.board);
if (!board || !board.pcb) throw new Error(`找不到板子 ${args.board}`);
const tab = await eda.dmt_EditorControl.openDocument(board.pcb.uuid);
if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(board.pcb.uuid, 60000)))
  throw new Error('PCB 未就绪');
await eda.dmt_EditorControl.activateDocument(tab);
await eda.pcb_Document.startCalculatingRatline();
const ratlines = [];
let cursor;
do {
  const page = await eda.pcb_Document.getRatlines({ limit: 200, ...(cursor ? { cursor } : {}) });
  ratlines.push(...page.items);
  cursor = page.hasMore ? page.nextCursor : undefined;
} while (cursor);
const drc = await eda.pcb_Drc.check(true, false, true);
return { ratlines, drc };
