# 嘉立创EDA 导出格式实测

- **来源**：草稿工程 `ZeroScrap-Scratch` 的真实导出，`lceda-pro` 4.1.128.eafc08c8，半离线模式，2026-12-18。
- **样本**：`runs/spike-eda/2026-12-18T06-07-40/`（Gerber 的 zip 按规则不入库，解压后的各层文件已入库）。板子是 2 层，4 个器件、3 个网络，含板内挖槽、非金属化孔、金属化槽孔、1 个过孔、底层 GND 覆铜。
- **语料样本**：内层、底层器件和多位号 BOM 的结论来自 2 层、4 层语料板的真实导出，汇总在 `runs/corpus/`。
- **边界**：下面只写样本里看到的。盲埋孔、拼板、六层及以上、自定义导出选项都**未验证**。

## 1. Gerber 包

`getGerberFile()` 不传参数（等同一键导出），得到一个 zip，文件在根目录，共 15 个。

| 文件名 | 内容 |
|---|---|
| `Gerber_TopLayer.GTL` / `Gerber_BottomLayer.GBL` | 铜层 |
| `Gerber_TopSolderMaskLayer.GTS` / `Gerber_BottomSolderMaskLayer.GBS` | 阻焊 |
| `Gerber_InnerLayer1.G1` / `Gerber_InnerLayer2.G2` | 内层铜，序号从顶往底数（4 层板） |
| `Gerber_TopPasteMaskLayer.GTP` / `Gerber_BottomPasteMaskLayer.GBP` | 钢网 |
| `Gerber_TopSilkscreenLayer.GTO` / `Gerber_BottomSilkscreenLayer.GBO` | 丝印 |
| `Gerber_BoardOutlineLayer.GKO` | 板框与板内挖槽 |
| `Gerber_DocumentLayer.GDL` | 文档层 |
| `Gerber_DrillDrawingLayer.GDD` | 钻孔图（给人看，不是钻孔数据） |
| `Drill_PTH_Through.DRL` / `Drill_NPTH_Through.DRL` / `Drill_PTH_Through_Via.DRL` | 钻孔 |
| `FlyingProbeTesting.json` | 飞针测试数据 |
| `PCB下单必读.txt` | 下单说明链接 |

没有底层贴片器件的板子，包里没有 `.GBP`；有底层贴片器件的都有。缺文件不等于导出出错。

### Gerber 语法

- **没有 X2 属性**：所有层都没有 `%TF`、`%TA`、`%TO`。层的用途只能靠文件名和 `G04 Layer:` 注释判断，**网络名不在 Gerber 里**，连通性比对要靠几何加 IPC-D-356A 或网表。
- 坐标格式 `%FSLAX45Y45*%`，单位 `%MOMM*%`，换行 CRLF。
- 选光圈用旧写法 `G54D10*`；圆弧用 `G75` 多象限；`G01` 与坐标写在同一块，操作码在块尾（`G01X0Y101600D02*`）。
- 光圈：`C`、`R`、`O`，以及宏。阻焊层的矩形开口用宏 `RoundRect`，参数表达式里有 `0-$2` 这种减法。钻孔图另有 `IconRect`、`IconTriangle`、`IconStar6`，且出现带孔的圆光圈 `C,0.616X0.522667`。
- 覆铜输出为 `G36` 区域，圆弧避让已离散成直线段。样本里没有 `%LP` 极性指令。
- **覆铜不只是区域**：底层除 `G36` 区域外，覆铜的边框和热焊盘辐条用 `D01` 画线、画弧输出，和走线混在同一层。不能把所有 draw 都当成走线。
- **覆铜的实际填充**用 `pcb_PrimitivePoured.getAll`（beta，只读）读取，`PourFills` 里有填充区域和热焊盘辐条。`path` 的坐标单位是 **10 mil**，不是 mil（实测推断：辐条起点 (25, 40)、(125, 60) 对应 (250, 400)、(1250, 600) mil 处的焊盘）。`pours` 只有边框，单位仍是 mil。填充外环比边框四边各内缩 4 mil，Gerber 会再用 8 mil 的笔画描一遍轮廓，铜皮外缘正好到边框；`PourFills` 里这一项的 `lineWidth` 却是 0，不能照字面使用。
- **内层**的写法与外层覆铜相同：正片，`G36` 区域加 `D01` 描边，没有 `%LP` 极性指令，过孔和通孔焊盘用 `D03`。
- 一个覆铜边框里的铜皮会被走线切成多块，`PourFills` 里是多个 `fill: true` 的项。只有合起来的外框才比边框四边各内缩 4 mil。
- 圆弧起点、终点到圆心的半径差由坐标取整造成，语料里实测到 2.12 格（21 nm）。起点、终点、`I/J` 各自取整，上限是 2√2 格，解析容差按此取值；区域轮廓里会出现重复顶点。
- 钢网层里不是所有开口都是闪光：`R1` 的两个开口用区域输出。
- **封装自画的钢网图形**：R0603、R0402、部分 QFN 等封装把焊盘的助焊扩展设为 -3937 mil（-100 mm），关掉焊盘自带的开口，再用钢网层（7 或 8）的 `FILL` 画出开口，在 Gerber 里输出为 `G36` 区域。扩展值为 -3937 不代表没有开口。这些图形不在 `pcb_Primitive*` 的图元里，要从封装源码读取，见 `docs/eda-api-notes.md` 第 3 节。
- 头部注释含生成时间，所以同一工程两次导出的字节不会相同。
- 光圈表里有定义了却没有使用的项，不能把光圈表当作焊盘清单。

### 钻孔

- 头部 `METRIC,LZ,0000.00000`，但坐标**带小数点**（`X31.75Y3.81`），按小数点读，不按补零规则读。换行 CRLF。
- 文件头注释 `;TYPE=PLATED` / `;TYPE=NON_PLATED` 标明是否金属化。
- **金属化槽孔**用 `G85`：`X32.766Y15.24G85X30.734Y15.24`，刀具直径等于槽宽（1.016 mm = 40 mil），两点是两端圆心。
  - 图元 `["SLOT", 40, 120]` 在旋转角为 0 时，长度 120 沿 **X** 方向，从最左到最右共 3.048 mm。样本里 `SL1` 的焊盘是竖直长圆 `["OVAL", 80, 160]`，两者方向垂直，槽的两端超出焊盘。这是草稿工程画板脚本造成的，导出文件如实反映了工程。
- **过孔会重复出现**：`Drill_PTH_Through_Via.DRL` 的孔在 `Drill_PTH_Through.DRL` 里也有。合并钻孔时必须去重，否则孔数会多算。
- 12 mil 过孔的刀具写成 `0.30505` mm，精确换算是 0.3048 mm，差 0.00025 mm。孔径比对要留容差。

## 2. 开槽的表示方式

| 种类 | 工程里 | 导出文件里 |
|---|---|---|
| 板内挖槽 | `PCB_PrimitiveFill`，层 12（MULTI），无网络，`polygonSource: ["R", 1050, 700, 60, 300, 0, 30]`（左、上、宽、高、旋转、圆角，mil） | `GKO` 里另一条闭合轮廓，**钻孔文件里没有** |
| 金属化槽孔 | 焊盘（层 12）的 `Hole: ["SLOT", 40, 120]`，`Metallization: true` | `Drill_PTH_Through.DRL` 的 `G85` |
| 非金属化圆孔 | 焊盘（层 12）的 `Hole: ["ROUND", 125]`，`Metallization: false` | `Drill_NPTH_Through.DRL` |
| 板框 | `PCB_PrimitivePolyline`，层 11 | `GKO`，闭合轮廓 |

- `GKO` 里板框和挖槽在同一段注释内，没有文字区分。样本里板框用 0.254 mm 光圈，挖槽用 0.0254 mm 光圈；线宽是否可靠未验证，判定应靠几何包含关系（外轮廓之内的闭合轮廓是挖槽）。
- 尺寸核对：挖槽 X 26.67–28.194 mm、Y 10.16–17.78 mm，与工程里的 1050–1110、400–700 mil 一致。
- IPC-D-356A 里**没有挖槽**，只有板框。

## 3. 坐标文件

`getPickAndPlaceFile('PickAndPlace', 'csv', 'mm')`，返回的文件名没有扩展名。

- **编码**：UTF-16LE，带 BOM（FF FE），制表符分隔，CRLF。数据行每格加双引号，**表头不加**。
- **列**（18 个）：`Designator`、`Device`、`Footprint`、`Mid X`、`Mid Y`、`Ref X`、`Ref Y`、`Pad X`、`Pad Y`、`Pins`、`Layer`、`Rotation`、`SMD`、`Comment`、`Value`、`Type`、`Supplier`、`Datasheet`。
- 坐标带单位后缀，例如 `13.97mm`。`Layer` 顶层是 `T`，底层是 `B`。`SMD` 是 `Yes` / `No`，直插件也会列出。
- `Pad X/Y` 是 1 号焊盘的位置，可以用来核对极性和旋转。
- 没有立创 C 编号，要和 BOM 按位号关联。
- **底层器件的变换**：封装局部坐标先 y 取反，再逆时针旋转 `Rotation`，最后平移到器件原点。把顶层 SOT-23 翻到底层，对照焊盘位置实测得出。
- 图元里的角度可能是负数并带浮点误差（`-90.00000000000001`），坐标文件写成 `270`。
- 现有样本里 `Mid`、`Ref` 都等于器件原点；封装原点不在中心时两者的差别没有实测。

## 4. BOM

`getBomFile('BOM', 'csv')`。

- **编码**：UTF-16LE，带 BOM，制表符分隔，**LF** 换行，不加引号（与坐标文件不同）。
- **列**（10 个）：`No.`、`Quantity`、`Comment`、`Designator`、`Footprint`、`Value`、`Manufacturer Part`、`Manufacturer`、`Supplier Part`、`Supplier`。
- 立创 C 编号在 `Supplier Part`。同一行多个位号用英文逗号分隔，没有空格，例如 `C1,C4,C6`。
- **不贴件**（器件属性“加入 BOM”为否，即 `AddIntoBom: false`）只从 BOM 里去掉，坐标文件里仍有这一行，钢网层也仍有它的开口。

## 5. IPC-D-356A

- 头部 `P  UNITS  CUST 0`，坐标单位是 0.0001 英寸（`X 012500` = 1250 mil）。编码声明为 UTF-8。
- `317` 是通孔，`327` 是贴片，`367` 是非金属化孔；`378` 是走线，`389` 是板框，`078` / `089` 是续行。
- 过孔的位号写成 `VIA`。无网络写成 `N/C`。
- **不属于器件的焊盘**（`MH1`、`SL1`）位号为空，只有引脚号。
- 金属化槽孔只写槽宽（`D0400`），**槽长丢失**，槽孔长度要从钻孔文件取。
- 不含覆铜。GND 的底层覆铜在这里看不到。

## 6. 网表

| 类型 | PCB `pcb_Net.getNetlist` | 原理图 `sch_ManufactureData.getNetlistFile` |
|---|---|---|
| JLCEDA | 可用（JSON） | 可用，`.enet` |
| EasyEDA | **挂起**（30 秒未返回，两次复现） | 可用，无扩展名 |
| DSNET | **挂起**（同上） | 可用，`.dsnet` |
| Allegro / PADS / Protel2 / DISA | 可用 | 可用，`.tel` / `.asc` / `.net` / `.dnet` |

- **选用 JLCEDA 格式**：两边都能导出，结构相同，是 JSON，不用处理各家的转义规则。
  - 顶层：`version`（`"2.0.0"`）、`projectId`、`components`、`designRule`、`netClass` 等。
  - `components` 的键是器件唯一 ID（如 `gge4`），样本里两份网表的键一致，可以直接关联。
  - 位号在 `props.Designator`，立创编号在 `props["Supplier Part"]`，引脚网络在 `pinInfoMap[引脚号].net`。
  - 原理图一侧的 `props.Name` 可能是没展开的表达式 `={Manufacturer Part}`，PCB 一侧是展开后的值，不能直接比。
- **网表不含自由焊盘**：接了 GND 的 `SL1` 在所有网表里都没有。PCB 上的自由焊盘网络要从焊盘图元或 IPC-D-356A 取。

## 7. 飞针测试 JSON

单位 mil，`components` 和 `pins` 都是 `fields` + `rows`。直插焊盘在 `pins` 里重复出现两行，使用时要去重；`PIN_NO` 不是引脚号，真正的引脚在 `PIN_NAME`（`C1_1`）。
