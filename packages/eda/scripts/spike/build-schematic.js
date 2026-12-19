// 草稿工程建原理图：只写 ZeroScrap-Scratch。设计数据通过参数传入，可重复运行。
// 参数：{ parts: [{ designator, lcsc, x, y, rotation? }], nets: { [net]: ["R1.1", ...] } }
// - 器件按位号查找，已存在就不再放置（也不移动）；
// - 参数里列出的每个引脚：先删掉引脚上的导线，再按所在边引出一小段带网络名的导线。
const SCRATCH = 'ZeroScrap-Scratch';
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
const projectId = project.uuid;
const check = (res, what) => {
  if (!res || !res.ok) {
    throw new Error(
      `${what}: ${res && res.error ? `${res.error.code} ${res.error.message}` : '无返回'}`,
    );
  }
  return res.value;
};

// 1. 文档：4.1.128 实测新建的 eprj3 工程打开后已带 Board1（Schematic1/P1 + PCB1）；没有 Board 时才新建
let board = (await eda.dmt_Board.getAllBoardsInfo())[0];
let created = false;
if (!board) {
  const schUuid = await eda.dmt_Schematic.createSchematic();
  if (!schUuid) throw new Error('createSchematic 返回 undefined');
  if (!(await eda.dmt_Schematic.createSchematicPage(schUuid))) {
    throw new Error('createSchematicPage 返回 undefined');
  }
  const pcbUuid = await eda.dmt_Pcb.createPcb();
  if (!pcbUuid) throw new Error('createPcb 返回 undefined');
  if (!(await eda.dmt_Board.createBoard(schUuid, pcbUuid)))
    throw new Error('createBoard 返回 undefined');
  await eda.dmt_Project.waitForReady(projectId, 60000);
  board = (await eda.dmt_Board.getAllBoardsInfo())[0];
  created = true;
}
if (!board || !board.schematic || !board.pcb) throw new Error('Board 缺少原理图或 PCB');
const page = (board.schematic.page || [])[0];
if (!page) throw new Error('原理图没有图页');
const identity = { projectId, schematicName: board.schematic.name, pageName: page.name };
const docs = {
  boardName: board.name,
  schUuid: board.schematic.uuid,
  pageUuid: page.uuid,
  pcbUuid: board.pcb.uuid,
  created,
};

// 2. 器件：按位号查，没有才放；再取引脚几何
const parts = {};
for (const part of args.parts) {
  const got = await eda.sch_SourcePrimitiveComponent.get({
    ...identity,
    designator: part.designator,
  });
  let primitiveId;
  let placedNow = false;
  let device;
  if (got && got.ok) {
    primitiveId = got.value.primitiveId;
  } else {
    const found = await eda.lib_Device.getByLcscIds(part.lcsc);
    const item = Array.isArray(found) ? found[0] : found;
    if (!item || !item.libraryUuid || !item.name) throw new Error(`系统库里找不到 ${part.lcsc}`);
    device = item.name;
    const added = check(
      await eda.sch_SourcePrimitiveComponent.add({
        ...identity,
        libraryUuid: item.libraryUuid,
        name: item.name,
        x: part.x,
        y: part.y,
        rotation: part.rotation || 0,
        designator: part.designator,
      }),
      `放置 ${part.designator}`,
    );
    primitiveId = added.primitiveId;
    placedNow = true;
  }
  if (!primitiveId) throw new Error(`${part.designator} 没有图元 ID`);
  const pins = check(
    await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId }),
    `引脚几何 ${part.designator}`,
  );
  parts[part.designator] = { primitiveId, placedNow, device, lcsc: part.lcsc, pins };
}

// 3. 导线：先删引脚上的旧导线，再按所在边引出带网络名的短导线
const STUB = 20;
const DIR = { left: [-STUB, 0], right: [STUB, 0], top: [0, STUB], bottom: [0, -STUB] };
const wires = [];
for (const [net, refs] of Object.entries(args.nets)) {
  for (const ref of refs) {
    const [des, num] = ref.split('.');
    const part = parts[des];
    const pin = (part ? part.pins : []).find((p) => p.pinNumber === num);
    if (!pin) throw new Error(`找不到引脚 ${ref}`);
    const d = DIR[pin.side];
    if (!d) throw new Error(`引脚 ${ref} 所在边未知：${pin.side}`);
    const removed = check(
      await eda.sch_SourcePrimitiveWire.removePinWires({
        ...identity,
        primitiveId: part.primitiveId,
        pinId: pin.pinId,
      }),
      `删除 ${ref} 的旧导线`,
    );
    const added = check(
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
    wires.push({ ref, pinName: pin.pinName, net, side: pin.side, removed, added });
  }
}
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 });
return { projectId, identity, ...docs, parts, wires, persisted };
