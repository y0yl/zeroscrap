# 嘉立创EDA 接口实测笔记

所有结论都在本机已安装的客户端上核实，注明版本。客户端升级后要重新核实。查文档一律逐级缩小：`doc api --search` → `--class-name` → `--method-name`。

- **客户端**：嘉立创EDA专业版 `lceda-pro` 4.1.128.eafc08c8（buildId `v41.2.1-jlc-sa-win-x64.6`），安装在 `C:/Program Files/lceda-pro`，在 PATH 上。
- **运行模式**：`mode query` → `HALF_OFFLINE`（半离线）。
- **客户端数据目录**：`%USERPROFILE%/Documents/LCEDA-Pro`；`config.json` 的 `APP_PROJECT_DIR` 有两个工程根目录：`projects`、`example-projects`。

## 1. CLI 基础（2026-12-18 实测）

### 响应信封与退出码

- 标准输出永远是一个 JSON 信封，前面带一个空行（`\r\n`）：成功 `{"ok":true,"value":…,"logs":[],"durationMs":n}`，失败 `{"ok":false,"error":{"code","message","cause?"}}`。
- 标准错误只有给人看的摘要，例如 `EXECUTION_ERROR: boom`。
- 退出码：成功 0；`invoke` 里代码抛错（`EXECUTION_ERROR`）为 1；会话不存在（`SESSION_NOT_FOUND`）为 3。
- 解析：`packages/eda/src/envelope.ts` 从标准输出取第一个 `{` 起的 JSON，取不到时返回 `OUTPUT_NOT_JSON`，不抛异常。
- Windows 上用 Node 的 `child_process.execFile` 调用，标准输出能正常拿到（PowerShell 拿不到）。

### `doctor`

```json
{"endpoint":"JLCEDAProbc3d5353","connected":true,"bridgeVersion":"4.1.128.eafc08c8","versionMatch":true,"resultChannel":true}
```

编辑器没运行时 `connected:false`，`bridgeVersion`、`versionMatch`、`resultChannel` 为 null。`mode query` 不需要编辑器在运行。

### `open` 与 `session list`

- 编辑器没运行时执行 `open --headless true`：客户端启动，**除了无窗口的 CLI 会话，还会自动打开一个可见的主窗口**，它在 `session list` 里是 `origin:"user"`。
- `session list` 每项的字段：`sessionId`、`renderId`、`status`（`"alive"`）、`headless`、`origin`（`"cli"` / `"user"`）、`path`（用 `open --path` 打开的工程路径，否则为 null）、`title`（如 `嘉立创EDA(专业版) - V4.1.128`）。
- 用户在界面里打开的工程，`path` 可能是 null，所以 `zs doctor` 对每个窗口执行只读模板 `packages/eda/scripts/project-info.js`（只调用 `DMT_Project.getCurrentProjectInfo`）来识别。

### `invoke`

- `--code` / `--code-file` 是**异步函数体**（可以直接 `await`、`return`），参数用 `--args '<JSON 对象>'` 传入，代码里读 `__CLI__.args`。
- 返回值原样放进信封的 `value`。`ok:true` 只代表代码跑了。
- `--timeout` 默认 60000ms；超时后代码不会被中断，迟到的结果被丢弃。

## 2. 环境与文件系统接口（2026-12-18 实测）

| 调用 | 半离线模式下的结果 |
|---|---|
| `eda.sys_Environment.getEditorCurrentVersion()` | `"4.1.128"` |
| `eda.sys_Environment.isClient()` / `isHalfOfflineMode()` | `true` / `true` |
| `await eda.sys_FileSystem.getProjectsPaths()` | 两个工程根目录（反斜杠路径） |
| `await eda.sys_FileSystem.getEdaPath()` | `C:\Users\<用户>\Documents\LCEDA-Pro` |
| `await eda.sys_FileSystem.getLibrariesPaths()` | **抛错**：`错误：非全离线客户端环境无法调用本接口！`（只能在全离线模式下用） |
| `await eda.dmt_Project.getCurrentProjectInfo()` | 没有打开工程时为 `null` |

`DMT_Project.getCurrentProjectInfo()`（public，异步，无参数）返回 `IDMT_ProjectItem`：`itemType`（`"Project"` / `"CBB Project"`）、`uuid`、`friendlyName`、`teamUuid`、`folderUuid?`、`name`、`description?`、`data`（工程内文档数组）、`collaborationMode?`、`lastModifiedAt?`。它取的是"当前打开且拥有最后输入焦点的原理图、PCB、面板所关联的工程"。

## 3. 草稿工程、建板与导出（2026-12-18 实测，M0 EDA spike）

导出内容的格式见 `docs/formats.md`。一条命令 `npm run spike:eda` 约 37 秒跑完，证据在 `runs/spike-eda/2026-12-18T06-07-40/`（`summary.json` 的 `ok` 为 `true`，38 个产物文件）。

模板都在 `packages/eda/scripts/spike/`，由 `npm run spike:eda`（`scripts/spike-eda.ts`）调用；`build-*`、`create-*` 模板先核对当前工程是 `ZeroScrap-Scratch`，否则拒绝写入。

- **建工程**：`createProject('ZeroScrap-Scratch', 'ZeroScrap-Scratch', undefined, undefined, 描述, undefined, 'eprj3')` 返回 64 位十六进制 UUID，工程落在 `projects/ZeroScrap-Scratch/ZeroScrap-Scratch.eprj3`（另生成 `eprj3-intro.md`）。**不会自动打开**，要再调 `openProject(uuid)`。打开后工程里**已有** Board1（Schematic1/P1 + PCB1）和 Panel1，与文档"不初始化任何文档"不符。`getCurrentProjectInfo().name` 为 `/ZeroScrap-Scratch`。
- **器件库**：半离线模式下 `lib_Device.getByLcscIds('C25804')`、`lib_Device.search(关键字)` 都能用，系统库 UUID `0819f05c4eef4c71ace90d822a990e87`。KT-0603R（C2286）引脚 1=A、2=K。
- **原理图 Source API**：`sch_SourcePrimitiveComponent.add/get`、`sch_SourcePin.getGeometry`、`sch_SourcePrimitiveWire.add`（带 `net`）、`removePinWires` 都可用；`waitForPersistReady` 约 0.6–1 秒。
- **PCB**：无头会话里 `importChanges(原理图 UUID, true)` 导入 4 个器件；`startAutoRouting()` 约 2 秒完成；`pcb_PrimitivePour.rebuildAllCopperRegions()` 返回 1 组；`save()` 为 true，`PCB1.epcb2` 161 KB。
- **导出（无头会话，均在 0.4 秒内）**：

| 调用 | File.name | File.type | 字节 |
|---|---|---|---|
| `getGerberFile()` | `Gerber_PCB1_2026-12-18.zip` | `application/zip` | 29184 |
| `getPickAndPlaceFile('PickAndPlace','csv','mm')` | `PickAndPlace` | `text/csv` | 1900 |
| `getPickAndPlaceFile(…,'xlsx',…)` | `PickAndPlace` | xlsx MIME | 7243 |
| `getBomFile('BOM','csv')` / `'xlsx'` | `BOM.csv` / `BOM.xlsx` | `text/csv` / xlsx MIME | 780 / 7022 |
| `getIpcD356AFile()` | `IPC_PCB1_ZeroScrap-Scratch_2026-12-18.356a` | 空 | 1833 |
| `pcb_ManufactureData.getNetlistFile('PCB_Netlist')` | `PCB_Netlist.enet` | 空 | 9469 |

- **`pcb_Net.getNetlist(type)`**：JLCEDA、Allegro、PADS、Protel2、DISA 约 0.2 秒返回；**`EasyEDA`、`DSNET` 30 秒内不返回（挂起）**，两次复现。导出模板每步限时（`stepTimeoutMs`），默认跳过这两种并记进 `export.skipped`；客户端升级后用 `npm run spike:eda -- --retry-pcb-netlists` 复测。
- **`sch_ManufactureData.getNetlistFile`**：7 种类型都在 30 毫秒内返回（`.enet`、无后缀、`.tel`、`.asc`、`.net`、`.dnet`、`.dsnet`）；之前 `waitForAllDocsConsistent` 为 ok（94 毫秒）。
- **预览图**：`zoomToBoardOutline()` + `getCurrentRenderedAreaImage()` 在无头会话里也能拿到 PNG（90 KB，Blob 没有 name）。
- **窗口标题**：`open --path` 打开的会话，`title` 是 `<不带扩展名的工程路径> | 嘉立创EDA(专业版) - V4.1.128`，与用户主窗口不同，可供 gdigrab 按标题录屏。
- **图元读取**（每类都在几毫秒内）：
  - 实际覆铜：`pcb_PrimitivePoured.getAll()`（beta，只读），`getState_PourFills()` 每项有 `id`、`path`、`lineWidth`、`fill`；`path.getSourceStrictComplex()` 取出源数组，坐标单位是 10 mil（实测推断，见 `docs/formats.md`）。`pcb_PrimitivePour` 只有边框。
  - 器件 `pcb_PrimitiveComponent.getAll` 加 `getAllPinsByPrimitiveId`；焊盘 `pcb_PrimitivePad.getAll`。
  - **`pcb_PrimitivePad.getAll` 包含器件的焊盘**：样本返回 10 个，其中 8 个属于器件，2 个是自由焊盘。器件焊盘的 ID 是"器件 ID + 后缀"，按 `getAllPinsByPrimitiveId` 的结果排除后才是自由焊盘。
  - 焊盘：外形 `Pad`（`["RECT",w,h,r]`、`["ELLIPSE",w,h]`、`["OVAL",w,h]`），孔 `Hole`（`["ROUND",d]`、`["SLOT",w,l]`，贴片为 `null`）。贴片焊盘的 `Metallization` 也是 `true`，不能用它判断有没有孔。
  - 叠层 `pcb_Layer.getStackup()`：单位 mil，`kind` 有 `copper`、`dielectric`、`other`（丝印、阻焊、钢网）。样本总厚 62.994 mil，即 1.6 mm。
  - 开槽的表示见 `docs/formats.md` 第 2 节。
- **封装源码**：`lib_Footprint.getDocumentSource(封装 UUID, 库 UUID)`（beta，只读），两个 UUID 取自器件图元的 `Footprint`，毫秒级返回。每行是 `{头}||{体}|`，坐标单位 mil，以封装原点为零点。`lib_Footprint.getGeometry` 对系统库封装抛出 `Cannot read properties of undefined`，没有使用。
- **修改器件属性**：`pcb_PrimitiveComponent.modify(id, { addIntoBom: false })` 的返回值不一定反映结果，要重新 `get` 回读（只用在语料板副本上）。

## 3.1 多板工程、自动布线与判据（2026-12-18 实测，4.1.128）

- **工程树异步就绪**：`open --path` 之后约 10 秒内 `getAllBoardsInfo()` 可能是空的，先 `dmt_Project.waitForReady(工程 UUID, 60000)`。
- **建板**：`createBoard()` 不传参数时，编辑器自己建好一对原理图和 PCB，再用 `modifyBoardName` 改名。传入自建的原理图、PCB 时多次返回失败。
- **删板**：`deleteBoard` 只解除关联，原理图和 PCB 会留成游离文档，要另外 `deleteSchematic`、`deletePcb`。
- **复制板**：`copyBoard(名字)` 返回 `原名_序号`。复制后立刻改名会失败，或者改了却查不到，所以沿用编辑器给的名字。
- **同一会话切换板子**后，`pcb_Net.getNetlist` 可能一直返回空。每块板单独开会话；网表用 `pcb_ManufactureData.getNetlistFile`，内容与 `getNetlist('JLCEDA')` 相同。
- **自动布线**：`startAutoRouting({ optimization: ULTRA_FAST })` 布 30 个器件的板几秒完成，结果可复现；默认的 COMPLETION 在 4 层 30 个器件的板上 4 分钟只到 38%。任务状态要看 `getAutoJobStatus().state`，失败时只是布出 0 条线，不抛错。
- **极速引擎的层次序问题**：4 层板会把内层 16 当成最后一层（底层）。内层 16 设为平面时报 `top and bottom layer must be signal layers`；底层有贴片焊盘时，内层走线直接接到焊盘上而不打过孔，EDA 自身的飞线和 DRC 都报断路。语料生成器的规避办法：内层走信号时器件全放顶层；两面都放器件时先按 2 层布线，再改成 4 层并铺内层平面。
- **EDA 自身判据**：`pcb_Document.startCalculatingRatline()` 后用 `getRatlines` 分页取剩余飞线；`pcb_Drc.check(true, false, true)` 返回明细，断开是 `Connection Error`，间距是 `Clearance Error`。一段无网络的铜搭在两个网络上时不会报“短路”，而是分别报净距为 0。

## 4. invoke 返回值与文件传输（2026-12-18 实测）

- **上限 8388608 字节（8 MiB）**，按返回值 JSON 序列化后的 UTF-8 字节计，引号和转义都算。纯 ASCII 字符串最长 8388606 个字符；超过报 `RESULT_TOO_LARGE`。
- **lceda-pro 会静默损坏中文（4.1.128）**：标准输出每到约 64 KiB 边界，被切开的多字节字符变成 2 到 3 个 U+FFFD，信封仍是 `ok:true`。
  - 直接读标准输出的原始字节确认，第一处在偏移 65530，问题在 CLI 一侧，换 Node 的解码方式没有用。
  - 返回 2 万个汉字完好，3 万个开始损坏；接近上限的样本里损坏 86 个汉字。纯 ASCII 不受影响。
  - **处理**：`EdaClient.invokeTemplate` 统一把返回值做成 JSON → UTF-8 → base64 再过 CLI，Node 侧严格还原，还原失败报 `INVALID_TEMPLATE_RESULT`。实测 100 万个汉字逐字一致。**不要绕过它直接调 `lceda-pro invoke` 取含中文的数据**。base64 之后，单次可返回的 JSON 约 6 MiB。
- **导出文件交给 Node：用 invoke 返回值，不写工程目录**（PLAN §11 的二选一）。
  - 小文件：模板内转 base64 直接返回。
  - 大文件：`readBlobChunks`（`packages/eda/src/blob-chunks.ts`）。编辑器页面的全局变量**能跨 invoke 保留**，先暂存 Blob，再按 4 MiB 分块取，最后释放。实测 20 MiB 长度和 sha256 一致，约 5 秒。
  - 因此 `sys_FileSystem.saveFileToFileSystem` 没有使用，也没有实测。
- `session list` 会保留已关闭的会话（`status:"closed"`），统计窗口数时要排除。

## 5. 编辑器扩展（2026-12-19，4.1.128）

以下除注明“文档”的以外都是实测。

- **扩展包**（文档）：`.eext` 是 zip，根目录放 `extension.json`，入口 `./dist/index` 是 IIFE，全局名固定为 `edaEsbuildExportName`；页面放 `iframe/`，图标字段是 `images.logo`。安装方式是编辑器里的“高级 → 扩展管理器 → 导入”，没有找到对应的 CLI 命令。
- **面板**（文档）：`sys_IFrame.openIFrame` 只能由已安装的扩展调用，`invoke` 里不能用。
- **`getCurrentBoardInfo` 会崩溃**：工程里只要有一块没有 PCB 的板，`dmt_Board.getCurrentBoardInfo()` 就抛出 `Cannot read properties of undefined (reading 'uuid')`。改用 `getCurrentDocumentInfo()` 的 UUID 在 `getAllBoardsInfo()` 里匹配。
- **同一工程不能同时打开两次**：工程已在编辑器窗口里打开时，再用无头会话打开它，`waitForDocumentReady` 返回 `false`；换成工程副本就正常。
- **面板资源路径**：页面以 blob 地址加载，编辑器只替换以 `/` 开头、从扩展根目录算起的 `src` 和 `href`。写成 `./panel.js` 时脚本和样式都加载不到，也不报错，面板停在初始文字；要写 `/iframe/panel.js`。
- **主线程环境**：没有 `Worker`，也没有 `crypto.subtle`，计算会占用编辑器主线程。
- **全局变量访问很慢**：沙箱里每次访问 `Math`、`Map` 等全局对象，比访问局部变量慢约 15 倍。同一块 4 层 30 个器件的板，直接打包的核验共 34.5 秒；在打包函数开头把内建对象取成局部常量后为 6.8 秒，结果一致。
- **跳转与高亮**：`pcb_Document.navigateToCoordinates`、`navigateToRegion`，`pcb_Net.highlightNet`、`unhighlightNet`，`pcb_SelectControl.doSelectPrimitives`、`clearSelected` 在无头会话里都返回 `true`。坐标单位是 mil。`setCanvasOrigin` 会改动工程，不使用。
