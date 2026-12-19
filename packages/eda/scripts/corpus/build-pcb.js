// 语料板的 PCB：只写 ZeroScrap-Scratch 里名字以 ZS- 开头、刚由 build-schematic 建好的空板。
// 单位 mil，Y 向上。参数：{
//   board, copperLayers: 2 | 4, routedCopperLayers: 2 | 4,   // 先按后者布线，再改成前者
//   outline: { x, y, w, h, r },                                  // (x, y) 为左上角
//   placements: { [designator]: { x, y, rotation, layer } },     // layer 1 顶层、2 底层
//   npth: [{ number, x, y, d }], cutouts: [{ x, y, w, h, r }],
//   routeLayers: [{ id, use, net? }], pours: [{ net, layer }], pourInset, routeTimeoutMs
// }
const SCRATCH = 'ZeroScrap-Scratch';
const MULTI = 12;
const BOARD_OUTLINE = 11;
const args = __CLI__.args;
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project || project.friendlyName !== SCRATCH)
  throw new Error(`当前工程不是 ${SCRATCH}，拒绝写入`);
if (!/^ZS-[\w-]+$/.test(args.board)) throw new Error('语料板名必须以 ZS- 开头');
const board = (await eda.dmt_Board.getAllBoardsInfo()).find((b) => b.name === args.board);
if (!board || !board.pcb || !board.schematic) throw new Error(`找不到语料板 ${args.board}`);
const pcbUuid = board.pcb.uuid;
const tab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbUuid, 60000)))
  throw new Error('PCB 未就绪');
await eda.dmt_EditorControl.activateDocument(tab);
if ((await eda.pcb_PrimitiveComponent.getAllPrimitiveId()).length)
  throw new Error('语料板不是空板，拒绝在已有内容上生成');

const steps = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const polygon = (r) => {
  const p = eda.pcb_MathPolygon.createPolygon(['R', r.x, r.y, r.w, r.h, 0, r.r || 0]);
  if (!p) throw new Error(`多边形数据不合法：${JSON.stringify(r)}`);
  return p;
};
const need = (primitive, what) => {
  if (!primitive) throw new Error(`${what} 创建失败`);
  return primitive.getState_PrimitiveId();
};

const setCopperLayers = async (n) => {
  if (!(await eda.pcb_Layer.setTheNumberOfCopperLayers(n))) throw new Error('设置铜箔层数失败');
};
if (args.routedCopperLayers !== 2) await setCopperLayers(args.routedCopperLayers);
if (!(await eda.pcb_Document.importChanges(board.schematic.uuid, true)))
  throw new Error('从原理图导入失败');
const comps = await eda.pcb_PrimitiveComponent.getAll();
const wanted = new Set(Object.keys(args.placements));
for (const comp of comps) {
  const des = comp.getState_Designator();
  const p = args.placements[des];
  if (!p) throw new Error(`导入了参数之外的器件 ${des}`);
  const id = comp.getState_PrimitiveId();
  if (p.layer === 2) await eda.pcb_PrimitiveComponent.modify(id, { layer: 2 });
  await eda.pcb_PrimitiveComponent.modify(id, { x: p.x, y: p.y, rotation: p.rotation });
  wanted.delete(des);
}
if (wanted.size) throw new Error(`未导入器件：${[...wanted].join('、')}`);
steps.push({ step: 'place', components: comps.length });

need(await eda.pcb_PrimitivePolyline.create('', BOARD_OUTLINE, polygon(args.outline), 10), '板框');
for (const c of args.cutouts || [])
  need(await eda.pcb_PrimitiveFill.create(MULTI, polygon(c), '', 0), '挖槽');
for (const n of args.npth || [])
  need(
    await eda.pcb_PrimitivePad.create(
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
    ),
    '非金属化孔',
  );

if (args.blocks?.length) {
  for (const block of args.blocks)
    need(await eda.pcb_PrimitiveFill.create(1, polygon(block), block.net, 0), '矩形铜块');
} else {
  const started = Date.now();
  const job = await eda.pcb_Document.startAutoRouting({
    optimization: EPCB_AutoRoutingOptimization.ULTRA_FAST,
    existingPrimitiveMode: EPCB_AutoRoutingExistingPrimitiveMode.REMOVE,
    engineConfig: { layers: args.routeLayers },
  });
  let status;
  for (;;) {
    status = await eda.pcb_Document.getAutoJobStatus(job.jobId);
    if (!status || ['completed', 'canceled', 'failed'].includes(status.state)) break;
    if (Date.now() - started > (args.routeTimeoutMs || 300000)) {
      await eda.pcb_Document.cancelAutoJob(job.jobId);
      status = { ...status, timedOut: true };
      break;
    }
    await sleep(500);
  }
  steps.push({ step: 'autoRouting', status, ms: Date.now() - started });
  if (!status || status.state !== 'completed' || status.timedOut)
    throw new Error(`自动布线未完成：${JSON.stringify(status)}`);
}

if (args.copperLayers !== args.routedCopperLayers) await setCopperLayers(args.copperLayers);

const o = args.outline;
const i = args.pourInset;
for (const p of args.pours || [])
  need(
    await eda.pcb_PrimitivePour.create(
      p.net,
      p.layer,
      polygon({ x: o.x + i, y: o.y - i, w: o.w - 2 * i, h: o.h - 2 * i, r: 0 }),
      'solid',
      false,
      `${p.net}_POUR_${p.layer}`,
    ),
    '覆铜',
  );
if (args.pours && args.pours.length)
  steps.push({
    step: 'pour',
    groups: (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length,
  });
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB 保存失败');
return {
  pcbUuid,
  steps,
  counts: {
    components: comps.length,
    lines: (await eda.pcb_PrimitiveLine.getAllPrimitiveId()).length,
    vias: (await eda.pcb_PrimitiveVia.getAllPrimitiveId()).length,
    arcs: (await eda.pcb_PrimitiveArc.getAllPrimitiveId()).length,
  },
};
