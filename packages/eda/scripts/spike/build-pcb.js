// 草稿工程建 PCB：只写 ZeroScrap-Scratch。版图数据通过参数传入（单位 mil，Y 向上），可重复运行：
// 已有的器件只移动到参数位置；板框、挖槽、孔、覆铜按图层查重，已有就不再新建；没有走线时才自动布线。
// 参数：{
//   outline: { x, y, w, h, r },                       // 板框，(x, y) 为左上角
//   placements: { [designator]: { x, y, rotation } },
//   slot: { x, y, w, h, r },                          // MULTI 层（12）实心填充 = 挖槽
//   npth: { number, x, y, d },                        // 非金属化圆孔
//   platedSlot: { number, x, y, padW, padL, holeW, holeL, net },
//   pour: { net, layer, inset },
//   routeTimeoutMs
// }
const SCRATCH = 'ZeroScrap-Scratch';
const MULTI = 12;
const BOARD_OUTLINE = 11;
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
const board = (await eda.dmt_Board.getAllBoardsInfo())[0];
if (!board || !board.pcb || !board.schematic) throw new Error('Board 缺少原理图或 PCB');
const pcbUuid = board.pcb.uuid;
const tab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tab) throw new Error('打开 PCB 失败');
if (!(await eda.dmt_EditorControl.waitForDocumentReady(pcbUuid, 60000)))
  throw new Error('PCB 未就绪');
const steps = [];
const polygon = (r) => {
  const p = eda.pcb_MathPolygon.createPolygon(['R', r.x, r.y, r.w, r.h, 0, r.r || 0]);
  if (!p) throw new Error(`多边形数据不合法：${JSON.stringify(r)}`);
  return p;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1. 从原理图导入（PCB 上还没有器件时）
let comps = await eda.pcb_PrimitiveComponent.getAll();
if (comps.length === 0) {
  const imported = await eda.pcb_Document.importChanges(board.schematic.uuid, true);
  comps = await eda.pcb_PrimitiveComponent.getAll();
  steps.push({ step: 'importChanges', imported, components: comps.length });
  if (!imported || comps.length === 0) throw new Error('导入后 PCB 上没有器件');
}

// 2. 摆放器件
for (const comp of comps) {
  const des = comp.getState_Designator();
  const want = args.placements[des];
  if (!want) continue;
  await eda.pcb_PrimitiveComponent.modify(comp.getState_PrimitiveId(), {
    x: want.x,
    y: want.y,
    rotation: want.rotation || 0,
  });
  steps.push({ step: 'place', des, x: want.x, y: want.y, rotation: want.rotation || 0 });
}

// 3. 板框
if ((await eda.pcb_PrimitivePolyline.getAll(undefined, BOARD_OUTLINE)).length === 0) {
  const outline = await eda.pcb_PrimitivePolyline.create(
    '',
    BOARD_OUTLINE,
    polygon(args.outline),
    10,
  );
  steps.push({ step: 'outline', id: outline && outline.getState_PrimitiveId() });
}

// 4. 挖槽：MULTI 层实心填充
if ((await eda.pcb_PrimitiveFill.getAll(MULTI)).length === 0) {
  const fill = await eda.pcb_PrimitiveFill.create(MULTI, polygon(args.slot), '', 0);
  steps.push({ step: 'slotFill', id: fill && fill.getState_PrimitiveId() });
}

// 5. 自由焊盘：非金属化圆孔、金属化槽孔
const freePads = await eda.pcb_PrimitivePad.getAll();
const hasPad = (num) => freePads.some((p) => p.getState_PadNumber() === num);
if (!hasPad(args.npth.number)) {
  const n = args.npth;
  const pad = await eda.pcb_PrimitivePad.create(
    MULTI,
    n.number,
    n.x,
    n.y,
    0,
    ['ELLIPSE', n.d, n.d],
    '',
    ['ROUND', n.d],
    0,
    0,
    0,
    false,
  );
  steps.push({ step: 'npth', id: pad && pad.getState_PrimitiveId() });
}
if (!hasPad(args.platedSlot.number)) {
  const s = args.platedSlot;
  const pad = await eda.pcb_PrimitivePad.create(
    MULTI,
    s.number,
    s.x,
    s.y,
    0,
    ['OVAL', s.padW, s.padL],
    s.net,
    ['SLOT', s.holeW, s.holeL],
    0,
    0,
    0,
    true,
  );
  steps.push({ step: 'platedSlot', id: pad && pad.getState_PrimitiveId() });
}

// 6. 自动布线（还没有走线时）
const tracks = await eda.pcb_PrimitiveLine.getAll();
if (tracks.length === 0) {
  const job = await eda.pcb_Document.startAutoRouting();
  const started = Date.now();
  let status;
  for (;;) {
    status = await eda.pcb_Document.getAutoJobStatus(job.jobId);
    if (!status || ['completed', 'canceled', 'failed'].includes(status.state)) break;
    if (Date.now() - started > (args.routeTimeoutMs || 300000)) {
      await eda.pcb_Document.cancelAutoJob(job.jobId);
      status = { ...status, timedOut: true };
      break;
    }
    await sleep(1000);
  }
  steps.push({ step: 'autoRouting', jobId: job.jobId, status, ms: Date.now() - started });
}

// 7. 覆铜
const pourLayer = args.pour.layer;
if ((await eda.pcb_PrimitivePour.getAll(undefined, pourLayer)).length === 0) {
  const o = args.outline;
  const inset = args.pour.inset;
  const pour = await eda.pcb_PrimitivePour.create(
    args.pour.net,
    pourLayer,
    polygon({ x: o.x + inset, y: o.y - inset, w: o.w - 2 * inset, h: o.h - 2 * inset, r: 0 }),
    'solid',
    false,
    `${args.pour.net}_POUR`,
  );
  steps.push({ step: 'pour', id: pour && pour.getState_PrimitiveId() });
}
const poured = await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
steps.push({ step: 'rebuildPours', groups: poured.length });

// 8. 保存
const saved = await eda.pcb_Document.save();
steps.push({ step: 'save', saved });
return { pcbUuid, tab, steps };
