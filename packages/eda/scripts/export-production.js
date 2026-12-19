// 生产文件导出模板（只读，不调用任何 create/modify/delete/save）：
// 导出生产文件、IPC-D-356A、两份网表，读取器件、焊盘、挖槽、板框、过孔、覆铜、叠层，文件转 base64 返回。
// board 为板名，省略时取工程里的第一块板。扩展可用 pcbUuid 指定当前文档，strictFocus 检查激活结果。
// 参数：{ board?: string, netlistTypes: string[], retryPcbNetlists?: boolean, withPreview: boolean, stepTimeoutMs?: number, only?: string[] }
// 每一步单独限时：超时记为错误并继续下一步（被超时的调用不会被中断）。only 用于排查，只跑列出的步骤。
const args = __CLI__.args || {};
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (!project) throw new Error('没有打开的工程');
// 刚打开的工程，工程树要过几秒才就绪，此前读到的板子列表是空的。
if (!(await eda.dmt_Project.waitForReady(project.uuid, 60000))) throw new Error('工程树未就绪');
const boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
const board = args.pcbUuid
  ? boards.find((b) => b.pcb?.uuid === args.pcbUuid)
  : args.board
    ? boards.find((b) => b.name === args.board)
    : boards[0];
if (args.board && !board) throw new Error(`工程里没有板子 ${args.board}`);
if (!board || !board.pcb || !board.schematic) throw new Error('Board 缺少原理图或 PCB');
const errors = [];
const skipped = [];
const timings = {};

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
const fileEntry = async (file) => {
  if (!file || !file.size) throw new Error('未返回文件或文件为空');
  return { name: file.name, type: file.type, size: file.size, base64: await toBase64(file) };
};
const STEP_TIMEOUT_MS = args.stepTimeoutMs || 120000;
const selected = (key) => !args.only || args.only.some((k) => key === k || key.startsWith(`${k}.`));
const attempt = async (key, fn) => {
  if (!selected(key) && !(key === 'components' && selected('footprints'))) return null;
  const t0 = Date.now();
  let timer;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`超过 ${STEP_TIMEOUT_MS}ms 未返回`)),
          STEP_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (e) {
    errors.push({ key, message: String((e && e.message) || e) });
    return null;
  } finally {
    clearTimeout(timer);
    timings[key] = Date.now() - t0;
  }
};
// 把图元对象的全部 getState_* 读成普通对象；多边形对象转成源数组
const snapshot = (obj) => {
  const names = new Set();
  for (
    let p = Object.getPrototypeOf(obj);
    p && p !== Object.prototype;
    p = Object.getPrototypeOf(p)
  ) {
    for (const k of Object.getOwnPropertyNames(p)) if (k.startsWith('getState_')) names.add(k);
  }
  const out = {};
  for (const k of names) {
    try {
      const v = obj[k]();
      out[k.slice(9)] =
        v && typeof v.getSource === 'function' ? { polygonSource: v.getSource() } : v;
    } catch (e) {
      const message = String((e && e.message) || e);
      errors.push({ key: `snapshot.${k}`, message });
      out[k.slice(9)] = { error: message };
    }
  }
  return out;
};

// 1. PCB 文档：生产文件、PCB 网表、图元
const pcbUuid = board.pcb.uuid;
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!pcbTab) throw new Error('打开 PCB 失败');
if (!(await eda.dmt_EditorControl.waitForDocumentReady(pcbUuid, 60000)))
  throw new Error('PCB 未就绪。如果这个工程已在另一个窗口打开，请关闭后重试');
// 工程里有多块板时，不激活就取不到后打开那块板的网表。
const activated = await eda.dmt_EditorControl.activateDocument(pcbTab);
if (args.strictFocus && !activated) throw new Error('无法激活 PCB');
const md = eda.pcb_ManufactureData;
const files = {};
files.gerber = await attempt('gerber', async () => fileEntry(await md.getGerberFile()));
files.pnpCsv = await attempt('pnpCsv', async () =>
  fileEntry(await md.getPickAndPlaceFile('PickAndPlace', 'csv', 'mm')),
);
files.pnpXlsx = await attempt('pnpXlsx', async () =>
  fileEntry(await md.getPickAndPlaceFile('PickAndPlace', 'xlsx', 'mm')),
);
files.bomCsv = await attempt('bomCsv', async () => fileEntry(await md.getBomFile('BOM', 'csv')));
files.bomXlsx = await attempt('bomXlsx', async () => fileEntry(await md.getBomFile('BOM', 'xlsx')));
files.ipcD356a = await attempt('ipcD356a', async () => fileEntry(await md.getIpcD356AFile()));
files.pcbNetlistFile = await attempt('pcbNetlistFile', async () =>
  fileEntry(await md.getNetlistFile('PCB_Netlist')),
);

const netlistTypes = args.netlistTypes || ['JLCEDA'];
const pcbNetlists = {};
for (const t of netlistTypes) {
  const key = `pcbNetlist.${t}`;
  if (!selected(key)) continue;
  if (!args.retryPcbNetlists && (t === 'EasyEDA' || t === 'DSNET')) {
    skipped.push({ key, reason: '4.1.128 上 pcb_Net.getNetlist 两次超过 30 秒未返回' });
    continue;
  }
  pcbNetlists[t] = await attempt(key, async () => {
    // 同一会话里刚切换到另一块板时，网表可能先返回空值，稍后才就绪。
    for (let tries = 0; tries < 20; tries++) {
      const text = await eda.pcb_Net.getNetlist(t);
      if (typeof text === 'string' && text.trim()) return text;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('未返回 PCB 网表或网表为空');
  });
}

const data = {};
data.components = await attempt('components', async () => {
  const out = [];
  for (const c of await eda.pcb_PrimitiveComponent.getAll()) {
    const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(c.getState_PrimitiveId());
    out.push({ ...snapshot(c), pins: pins.map(snapshot) });
  }
  return out;
});
// 4.1.128：器件内部的钢网图形只在封装源码里。每个 UUID 独立限时，失败不阻塞其余封装。
if (selected('footprints') && data.components) {
  const unique = new Map();
  for (const { Footprint: fp, PrimitiveId } of data.components) {
    if (!fp?.uuid) {
      errors.push({ key: `footprints.${PrimitiveId}`, message: '缺少封装 UUID' });
    } else unique.set(fp.uuid, fp);
  }
  const entries = await Promise.all(
    [...unique].map(async ([uuid, { libraryUuid, name }]) => {
      const source = await attempt(`footprints.${uuid}`, async () => {
        if (!libraryUuid) throw new Error('缺少封装库 UUID');
        const text = await eda.lib_Footprint.getDocumentSource(uuid, libraryUuid);
        if (typeof text !== 'string' || !text.trim()) throw new Error('未返回封装源码');
        return text;
      });
      return [uuid, { name, source }];
    }),
  );
  data.footprints = Object.fromEntries(entries);
}
data.freePads = await attempt('freePads', async () =>
  (await eda.pcb_PrimitivePad.getAll()).map(snapshot),
);
data.fills = await attempt('fills', async () =>
  (await eda.pcb_PrimitiveFill.getAll()).map(snapshot),
);
data.polylines = await attempt('polylines', async () =>
  (await eda.pcb_PrimitivePolyline.getAll()).map(snapshot),
);
data.vias = await attempt('vias', async () => (await eda.pcb_PrimitiveVia.getAll()).map(snapshot));
data.lines = await attempt('lines', async () =>
  (await eda.pcb_PrimitiveLine.getAll()).map(snapshot),
);
data.arcs = await attempt('arcs', async () => (await eda.pcb_PrimitiveArc.getAll()).map(snapshot));
data.pours = await attempt('pours', async () =>
  (await eda.pcb_PrimitivePour.getAll()).map(snapshot),
);
// 4.1.128 的实际填充和覆铜边框分开。PourFills 中的 path 是带方法的
// IPCB_ComplexPolygon，必须在编辑器里取出源数组，单轮廓也保持二维。
data.poured = await attempt('poured', async () =>
  (await eda.pcb_PrimitivePoured.getAll()).map((p) => ({
    PrimitiveType: p.getState_PrimitiveType(),
    PrimitiveId: p.getState_PrimitiveId(),
    PourPrimitiveId: p.getState_PourPrimitiveId(),
    Layer: p.getState_Layer(),
    PourFills: p.getState_PourFills().map(({ id, lineWidth, fill, path }) => ({
      id,
      lineWidth,
      fill,
      path: { polygonSource: path.getSourceStrictComplex() },
    })),
  })),
);
data.netNames = await attempt('netNames', () => eda.pcb_Net.getAllNetsName());
data.stackup = await attempt('stackup', () => eda.pcb_Layer.getStackup());
data.layers = await attempt('layers', async () =>
  (await eda.pcb_Layer.getAllLayers()).filter((l) => l.layerStatus !== 0),
);
if (args.withPreview) {
  files.pcbPreview = await attempt('pcbPreview', async () => {
    await eda.pcb_Document.zoomToBoardOutline();
    return fileEntry(await eda.dmt_EditorControl.getCurrentRenderedAreaImage());
  });
}

// 2. 原理图：先等画布一致，再导出原理图网表
const page = (board.schematic.page || [])[0];
const schNetlists = {};
const schTab = page && (await eda.dmt_EditorControl.openDocument(page.uuid));
if (!schTab) {
  errors.push({ key: 'schematic', message: '打不开原理图图页' });
} else if (!(await eda.dmt_EditorControl.waitForDocumentReady(page.uuid, 60000))) {
  errors.push({ key: 'schematic', message: '原理图未就绪' });
} else if (args.strictFocus && !(await eda.dmt_EditorControl.activateDocument(schTab))) {
  errors.push({ key: 'schematic', message: '无法激活原理图' });
} else {
  data.schConsistent = await attempt('schConsistent', async () => {
    const result = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
    if (!result?.ok || result.timeout) {
      throw new Error(result?.timeout ? '等待原理图一致超时' : '原理图未达到一致状态');
    }
    return result;
  });
  if (data.schConsistent || !selected('schConsistent')) {
    for (const t of netlistTypes) {
      schNetlists[t] = await attempt(`schNetlist.${t}`, async () =>
        fileEntry(await eda.sch_ManufactureData.getNetlistFile('SCH_Netlist', t)),
      );
    }
  }
}

return {
  editorVersion: eda.sys_Environment.getEditorCurrentVersion(),
  project: { uuid: project.uuid, name: project.name, friendlyName: project.friendlyName },
  board: { name: board.name, pcbUuid, schUuid: board.schematic.uuid, pageUuid: page && page.uuid },
  files,
  pcbNetlists,
  schNetlists,
  data,
  timings,
  skipped,
  errors,
};
