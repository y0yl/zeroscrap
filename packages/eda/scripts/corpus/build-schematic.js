// 语料板的原理图：只写 ZeroScrap-Scratch，且只碰名字以 ZS- 开头的板。
// 参数：{ board, parts: [{ designator, lcsc, x, y }], nets: { [net]: ["R1.1", ...] } }
const SCRATCH = 'ZeroScrap-Scratch';
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
if (!/^ZS-[\w-]+$/.test(args.board)) throw new Error('语料板名必须以 ZS- 开头');
const projectId = project.uuid;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (res, what) => {
  if (!res || !res.ok)
    throw new Error(
      `${what}: ${res && res.error ? `${res.error.code} ${res.error.message}` : '无返回'}`,
    );
  return res.value;
};
const ready = () => eda.dmt_Project.waitForReady(projectId, 60000);
const find = async () =>
  (await eda.dmt_Board.getAllBoardsInfo()).find((b) => b.name === args.board);
// 工程树异步刷新，读到旧数据时重试。
const settle = async (wanted) => {
  for (let i = 0; i < 40; i++) {
    await ready();
    const board = await find();
    if (wanted(board)) return board;
    await sleep(250);
  }
  throw new Error(`工程树未刷新到预期状态：${args.board}`);
};

if (!(await ready())) throw new Error('工程树未就绪');
if (await find()) throw new Error(`语料板 ${args.board} 已存在，请先用 delete-boards 删除`);
// 不传参数时由编辑器建好一对原理图和 PCB 并关联。
const created = await eda.dmt_Board.createBoard();
if (!created) throw new Error('createBoard 失败');
await ready();
if (!(await eda.dmt_Board.modifyBoardName(created, args.board))) throw new Error('板子改名失败');
const board = await settle((b) => b && b.pcb && b.schematic);
const page = (board.schematic.page || [])[0];
if (!page) throw new Error('原理图没有图页');
const identity = { projectId, schematicName: board.schematic.name, pageName: page.name };

const devices = {};
const pinsOf = {};
for (const part of args.parts) {
  if (!devices[part.lcsc]) {
    const found = await eda.lib_Device.getByLcscIds(part.lcsc);
    const item = Array.isArray(found) ? found[0] : found;
    if (!item || !item.libraryUuid || !item.name) throw new Error(`系统库里找不到 ${part.lcsc}`);
    devices[part.lcsc] = { libraryUuid: item.libraryUuid, name: item.name };
  }
  const { primitiveId } = check(
    await eda.sch_SourcePrimitiveComponent.add({
      ...identity,
      ...devices[part.lcsc],
      x: part.x,
      y: part.y,
      rotation: 0,
      designator: part.designator,
    }),
    `放置 ${part.designator}`,
  );
  pinsOf[part.designator] = check(
    await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId }),
    `引脚几何 ${part.designator}`,
  );
}

const STUB = 10;
const DIR = { left: [-STUB, 0], right: [STUB, 0], top: [0, STUB], bottom: [0, -STUB] };
let wires = 0;
for (const [net, refs] of Object.entries(args.nets)) {
  for (const ref of refs) {
    const [des, num] = ref.split('.');
    const pin = (pinsOf[des] || []).find((p) => p.pinNumber === num);
    if (!pin) throw new Error(`找不到引脚 ${ref}`);
    const d = DIR[pin.side];
    if (!d) throw new Error(`引脚 ${ref} 所在边未知：${pin.side}`);
    check(
      await eda.sch_SourcePrimitiveWire.add({
        ...identity,
        line: [
          [pin.x, pin.y],
          [pin.x + d[0], pin.y + d[1]],
        ],
        net,
      }),
      `导线 ${ref}`,
    );
    wires++;
  }
}
const persisted = check(
  await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 }),
  '原理图落盘',
);
return {
  board: board.name,
  schUuid: board.schematic.uuid,
  pcbUuid: board.pcb.uuid,
  pageUuid: page.uuid,
  parts: Object.fromEntries(
    Object.entries(pinsOf).map(([des, pins]) => [des, pins.map((p) => p.pinNumber)]),
  ),
  wires,
  persisted,
};
