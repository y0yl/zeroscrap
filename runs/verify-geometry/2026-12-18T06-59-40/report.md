# 导出几何交叉核对

输入目录 runs/spike-eda/2026-12-18T06-59-40 | 运行时间 2026-12-18T12:10:33.763Z | 提交 624fc5390f5d0d9daf5e8aff75e61023520d2deb

Node v26.13.0 | 核心库 0.0.0 | EDA 适配层 0.0.0 | 嘉立创 EDA 4.1.128

判定上限为位置偏差 0.01 mm、角度偏差 0.01°、面积相对误差 0.5%、对称差占比 0.5%、线宽相对误差 0.5%、离散弦高 100 nm、pourMinSpanRatio 31.622777%。

- 期望值只取自 data.json。freePads 已包含器件焊盘，层 12 焊盘和通孔过孔分别在两面匹配。坐标与尺寸为 mm，面积为 mm²，角度为度。JSON 中 Ratio 为小数，表格换算为百分数。
- 两侧独立构造并离散化轮廓，共用纳米整数布尔运算和面积测量。焊盘期望面积用解析公式，开口中心用成像外接框中点，闪光点另行核对。异形钢网偏移仅作记录的条件见逐条说明。
- 走线按同层双向端点、线宽一对一匹配，不使用注释。有覆铜的层只对匹配走线成像，其余非闪光对象按原顺序归入覆铜。无覆铜的层另检查所有笔画，防止漏报多余或平移的走线。
- 覆铜比较三项：成像面积、对称差，以及轮廓和辐条逐笔的端点、圆心与线宽。填充坐标单位 10 mil、轮廓描边宽（填充相对 pours 边框内缩量的两倍）是从同次快照得到的实测推断，接口文档未写明。描边宽另由文件的逐笔线宽印证。
- 面积相对误差和对称差占比均以 EDA 期望面积为分母。孔槽按中心及总长核对，0° 槽沿 X 轴。相同过孔的两份钻孔记录保留来源并单独说明。
- 阈值按 PLAN §7 的中心和走线面积标准设定。其他尺寸沿用中心容差，线宽相对误差、其他面积及对称差占比沿用面积容差。未核对项和已说明的差异不计作通过，最大值包含已说明的偏差。

## 概览（0 项不达标）

| 核对项 | 已核对部分 | 通过 | 不达标 | 未核对 | 已说明的差异 | 不适用 | 最大值 |
|---|---|---:|---:|---:|---:|---:|---|
| 逐文件解析 | 通过 | 26 | 0 | 0 | 0 | 13 | — |
| 焊盘与过孔 | 通过 | 16 | 0 | 0 | 0 | 0 | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.00102 mm<br>面积相对误差 0.12455224% |
| 阻焊开口 | 通过 | 14 | 0 | 0 | 0 | 0 | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.00102 mm |
| 钢网开口 | 通过 | 4 | 0 | 1 | 2 | 0 | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>独立区域偏移（仅记录） 0.040630001 mm |
| 走线 | 通过 | 20 | 0 | 0 | 0 | 0 | 位置偏差 0.0000070710678 mm<br>宽度偏差 0.000003 mm<br>线宽相对误差 0.00059055413%<br>期望面积 19.36058 mm²<br>实际面积 19.360692 mm²<br>面积相对误差 0.00065035448%<br>对称差面积 0.00039187619 mm²<br>对称差占比 0.0022996066% |
| 实际覆铜 | 通过 | 39 | 0 | 1 | 0 | 0 | 期望面积 620.75955 mm²<br>实际面积 620.75896 mm²<br>面积相对误差 0.000094123779%<br>对称差面积 0.0012786375 mm²<br>对称差占比 0.00020597952%<br>位置偏差 0.0000053851648 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% |
| 内层 | 未核对 | 0 | 0 | 1 | 0 | 0 | — |
| 钻孔与槽孔 | 通过 | 5 | 0 | 0 | 1 | 0 | 位置偏差 0.000005 mm<br>孔径偏差 0.00025 mm<br>槽长偏差 0 mm<br>角度偏差 0° |
| 板框与挖槽 | 通过 | 2 | 0 | 0 | 0 | 0 | 位置偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>期望面积 721.69268 mm²<br>实际面积 721.69269 mm²<br>面积相对误差 0.000001915083%<br>对称差面积 0.00020975617 mm²<br>对称差占比 0.000029064472% |
| IPC-D-356A 测试点 | 通过 | 11 | 0 | 0 | 0 | 0 | 位置偏差 0.0010733709 mm |
| 器件坐标 | 通过 | 8 | 0 | 1 | 0 | 0 | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.00138 mm |
| 物料清单 | 通过 | 8 | 0 | 0 | 0 | 0 | 数量偏差 0 |
| 坐标表双格式一致性 | 通过 | 5 | 0 | 0 | 0 | 0 | 差异字段数 0 |
| 物料清单双格式一致性 | 通过 | 5 | 0 | 0 | 0 | 0 | 差异字段数 0 |

## 需关注的条目

- **已说明的差异** · 钢网开口 · GTP 第 20 行 钢网扩展后焊盘开口尺寸非正。独立区域覆盖焊盘中心，所列偏差为区域外接框中心偏差。快照无独立钢网轮廓，未核对其设计偏移 独立区域偏移（仅记录） 0.040630001 mm
- **已说明的差异** · 钢网开口 · GTP 第 35 行 钢网扩展后焊盘开口尺寸非正。独立区域覆盖焊盘中心，所列偏差为区域外接框中心偏差。快照无独立钢网轮廓，未核对其设计偏移 独立区域偏移（仅记录） 0.040630001 mm
- **未核对** · 钢网开口 · GBP 该面无对应焊盘或开口 
- **未核对** · 实际覆铜 · GTL 两侧均无实际覆铜 
- **未核对** · 内层 · 内层 叠层只有外层，样本无内层 
- **已说明的差异** · 钻孔与槽孔 · 重复钻孔来源 docs/formats.md §1 记录的 Via 与 PTH 通孔文件重复，已与同一 EDA 过孔核对 
- **未核对** · 器件坐标 · 底层器件 EDA 无底层器件 

## 输入文件 SHA-256

| 路径 | SHA-256 |
|---|---|
| build.json | fe235d1876b6f139da19d97f9490aaa1a364c7657e247505cbd67f7ee855a7d4 |
| data.json | cbd27f4634b2d372f2d8d33ed1cc934aff29386c7d95af4c06b4afcd1331b912 |
| files/bomCsv--BOM.csv | 9095804528dbb12d45e1aee1bf94e3f3369e5d01e8eca6cb5ed090ebc2af5033 |
| files/bomXlsx--BOM.xlsx | 7eddf0e6bb24eb9613dae747e55683c1398d6a1a9c9749326956b1d9cadda7a6 |
| files/gerber--Gerber_PCB1_2026-12-18.zip | 83457b4d336beb3bfae14e092c9c8cdec3e143c98fbc9776bb9d073b06cfd57d |
| files/gerber/Drill_NPTH_Through.DRL | dfa0ef206898189e13c1c07b308d770838910f16c458fa4c3576d3f1ab1f7f7d |
| files/gerber/Drill_PTH_Through.DRL | b6391e17dc8cbdbb86cb95e73b4a28d47e0618717273494f6afd6c7a0b196795 |
| files/gerber/Drill_PTH_Through_Via.DRL | f44a00bd606e24c554f198c17b5f62de1f9292a250578eea84f3f80ba10043da |
| files/gerber/FlyingProbeTesting.json | 064d56c1d30d104e0944133c0a02670bafaf2e466134bd1faeb3b3e48c5c45d0 |
| files/gerber/Gerber_BoardOutlineLayer.GKO | 8d45677a55839cd7064ffbd3ffa9bd9b02b75f2758e4178f61d8dfad7a56d559 |
| files/gerber/Gerber_BottomLayer.GBL | f05dd77bf25eb288111170e5f2dad161ec88d8bb24acd56dac4aa1347e01a64d |
| files/gerber/Gerber_BottomSilkscreenLayer.GBO | 1e4ecd174263d8fb90cdc0d1b56f8f25b89022d060edd1978d215787877bbe96 |
| files/gerber/Gerber_BottomSolderMaskLayer.GBS | b52773bcf744c576ed5383487634bcceb154f87b7047b917513a4aade9680818 |
| files/gerber/Gerber_DocumentLayer.GDL | 2065fda3d9221f27d41f3a399ebcf681545ead0494b5535d1c50bd109ed812fd |
| files/gerber/Gerber_DrillDrawingLayer.GDD | d55943260987b85e782455a446382e682d7d533862164d778e5eeb20e77128c6 |
| files/gerber/Gerber_TopLayer.GTL | fcb708092464bbfc186f7e4ce44d11a1816f77ac7fe015bd7eecae752216526a |
| files/gerber/Gerber_TopPasteMaskLayer.GTP | 4cd57ddb913ac7e1133c642d2349d3abcfa6dcf36d7d206c97f0d057c503ae86 |
| files/gerber/Gerber_TopSilkscreenLayer.GTO | 033b69b5c338a3576bd7161f59eb44733d593142283d798d9dcffb084f9a8de4 |
| files/gerber/Gerber_TopSolderMaskLayer.GTS | 79efcb3451b795f900df81b95f69894b16cc16a74455764c0d0d2a789edc41b6 |
| files/gerber/PCB下单必读.txt | dcb3ee1c645c17a009d70726ad9ab708b68a074556fabcf75a4a059d3b43ec59 |
| files/ipcD356a--IPC_PCB1_ZeroScrap-Scratch_2026-12-18.356a | f3bddb2883caa094b017c03a749450f1b87fdcc19f0fee6518de332791f84c1d |
| files/pcbNetlistFile--PCB_Netlist.enet | 469c3831636a7fe56e7cdd7356fa7fb06bfce18f34e200bd6ed88fc9aef058b2 |
| files/pcbPreview--pcbPreview | bb54ea6d26ccb044c56759b35a911300e782cd7a1a0df8c20e5d638b59cce296 |
| files/pnpCsv--PickAndPlace | 9527892cda9e4768f1b3ef38066286598ecffe84bf2410c6a4f902d049127b59 |
| files/pnpXlsx--PickAndPlace | beab61ed8c2189964e03f9120461aa6e655c9164c492e0f392ecd662605ab285 |
| netlists/pcb-Allegro.txt | 6e0a8d90b5574aa96df58e9e9a5ffda572d0abfc67fbbe28f013cec95d6f3a60 |
| netlists/pcb-DISA.txt | 514a9a63b69a80f4d8277cdca4d0b01ec4723889a55de40d208dd039fe57ece7 |
| netlists/pcb-JLCEDA.txt | 469c3831636a7fe56e7cdd7356fa7fb06bfce18f34e200bd6ed88fc9aef058b2 |
| netlists/pcb-PADS.txt | 416c2fafcecb75cfdc6278336e30ce9e61dc5b61c2149d477f614ae49d7aef75 |
| netlists/pcb-Protel2.txt | ae0a0c4ce8b56e30280ba2e865e76b2e4b099dfd030927b56ebc3996f3f9655b |
| netlists/sch-Allegro--SCH_Netlist.tel | a404468495400c962012ae34c8899cbb8dd486409861d98147cbc8350d8adec7 |
| netlists/sch-DISA--SCH_Netlist.dnet | 3203633977e9852e3e5c08468fdd3c75a2214eb848b4e288bcc3866ca7901c6f |
| netlists/sch-DSNET--SCH_Netlist.dsnet | f7a1d242bd6bd99b1b9f5eeb37d63460f41e098ea509deac16d63255a0f932bf |
| netlists/sch-EasyEDA--SCH_Netlist | 83dc743fdf51e043fb62dddf23ae68053ed8c1b4dbdd28e3ed763bf69db0c12c |
| netlists/sch-JLCEDA--SCH_Netlist.enet | c776d561602417f51e57668c766c69569104211e11c7efd4a60e92d46167274e |
| netlists/sch-PADS--SCH_Netlist.asc | 2449cce8b8813ff57a07bd64486abd89def508274e399c3b0f51b75e565f84c0 |
| netlists/sch-Protel2--SCH_Netlist.net | 5fe85e18b55e151b8049018e9a1224fa90a81e8a0380ff04c56a536a1fa92134 |
| summary.json | 424984ada88bdf1cac19f38c949c165d157eb74c309413f6e04cd8a895de3946 |
| zs-doctor.json | ee86d7a80b92a476ea5ef087648415dc4e7b81f5e87ae132d864b92a7da65832 |

## 逐文件解析

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| build.json | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |
| data.json | 通过 | EDA 图元快照 |  |  |  |
| files/bomCsv--BOM.csv | 通过 | bomCsv，4 条记录 |  |  |  |
| files/bomXlsx--BOM.xlsx | 通过 | bomXlsx，4 条记录 |  |  |  |
| files/gerber--Gerber_PCB1_2026-12-18.zip | 不适用 | 压缩容器，逐文件核对解压目录 |  |  |  |
| files/gerber/Drill_NPTH_Through.DRL | 通过 | 钻孔，1 个圆孔，0 个槽，0 条铣削路径 |  |  |  |
| files/gerber/Drill_PTH_Through.DRL | 通过 | 钻孔，3 个圆孔，1 个槽，0 条铣削路径 |  |  |  |
| files/gerber/Drill_PTH_Through_Via.DRL | 通过 | 钻孔，1 个圆孔，0 个槽，0 条铣削路径 |  |  |  |
| files/gerber/FlyingProbeTesting.json | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |
| files/gerber/Gerber_BoardOutlineLayer.GKO | 通过 | Gerber，14 个对象 |  |  |  |
| files/gerber/Gerber_BottomLayer.GBL | 通过 | Gerber，47 个对象 |  |  |  |
| files/gerber/Gerber_BottomSilkscreenLayer.GBO | 通过 | Gerber，0 个对象 |  |  |  |
| files/gerber/Gerber_BottomSolderMaskLayer.GBS | 通过 | Gerber，4 个对象 |  |  |  |
| files/gerber/Gerber_DocumentLayer.GDL | 通过 | Gerber，3 个对象 |  |  |  |
| files/gerber/Gerber_DrillDrawingLayer.GDD | 通过 | Gerber，2765 个对象 |  |  |  |
| files/gerber/Gerber_TopLayer.GTL | 通过 | Gerber，26 个对象 |  |  |  |
| files/gerber/Gerber_TopPasteMaskLayer.GTP | 通过 | Gerber，6 个对象 |  |  |  |
| files/gerber/Gerber_TopSilkscreenLayer.GTO | 通过 | Gerber，92 个对象 |  |  |  |
| files/gerber/Gerber_TopSolderMaskLayer.GTS | 通过 | Gerber，10 个对象 |  |  |  |
| files/gerber/PCB下单必读.txt | 不适用 | 预览图或说明文件 |  |  |  |
| files/ipcD356a--IPC_PCB1_ZeroScrap-Scratch_2026-12-18.356a | 通过 | IPC-D-356A，11 个测试点 |  |  |  |
| files/pcbNetlistFile--PCB_Netlist.enet | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |
| files/pcbPreview--pcbPreview | 不适用 | 预览图或说明文件 |  |  |  |
| files/pnpCsv--PickAndPlace | 通过 | pnpCsv，4 条记录 |  |  |  |
| files/pnpXlsx--PickAndPlace | 通过 | pnpXlsx，4 条记录 |  |  |  |
| netlists/pcb-Allegro.txt | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/pcb-DISA.txt | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/pcb-JLCEDA.txt | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |
| netlists/pcb-PADS.txt | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/pcb-Protel2.txt | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-Allegro--SCH_Netlist.tel | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-DISA--SCH_Netlist.dnet | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-DSNET--SCH_Netlist.dsnet | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-EasyEDA--SCH_Netlist | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-JLCEDA--SCH_Netlist.enet | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |
| netlists/sch-PADS--SCH_Netlist.asc | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| netlists/sch-Protel2--SCH_Netlist.net | 不适用 | 其他网表格式不在本次解析范围 |  |  |  |
| summary.json | 通过 | 仅取导出工具版本和覆铜读取错误 |  |  |  |
| zs-doctor.json | 通过 | 仅解析 JSON 语法，不作几何比较 |  |  |  |

## 焊盘与过孔

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| GTL 第 29 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>面积相对误差 0.0081617326% | `{"id":"220c08e5f502630e","x":31.75,"y":3.81,"width":3.175,"height":3.175,"areaMm2":7.917304361,"expansion":0,"suppressed":false}` | `{"x":31.75,"y":3.81,"width":3.175,"height":3.175,"line":29,"kind":"flash","areaMm2":7.916658172,"flash":{"x":31.75,"y":3.81}}` |
| GTL 第 31 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>面积相对误差 0.0055749771% | `{"id":"a4a3ff8d112772b2","x":31.75,"y":15.24,"width":2.032,"height":4.064,"areaMm2":7.371951866,"expansion":0,"suppressed":false}` | `{"x":31.75,"y":15.24,"width":2.032,"height":4.064,"line":31,"kind":"flash","areaMm2":7.371540882,"flash":{"x":31.75,"y":15.24}}` |
| GTL 第 33 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.00084 mm<br>面积相对误差 0.080910412% | `{"id":"18c23c9ac5b46a36e14","x":14.67104,"y":6.35,"width":0.8001,"height":0.89916,"areaMm2":0.719417916,"expansion":0,"suppressed":false}` | `{"x":14.67002,"y":6.35,"width":0.8,"height":0.9,"line":33,"kind":"flash","areaMm2":0.72,"flash":{"x":14.67002,"y":6.35}}` |
| GTL 第 34 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.00084 mm<br>面积相对误差 0.080910412% | `{"id":"18c23c9ac5b46a36e15","x":13.26896,"y":6.35,"width":0.8001,"height":0.89916,"areaMm2":0.719417916,"expansion":0,"suppressed":false}` | `{"x":13.26998,"y":6.35,"width":0.8,"height":0.9,"line":34,"kind":"flash","areaMm2":0.72,"flash":{"x":13.26998,"y":6.35}}` |
| GTL 第 36 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm<br>面积相对误差 0.10207808% | `{"id":"8504062f35ab7a38e9","x":3.81,"y":10.16,"width":1.99898,"height":1.99898,"areaMm2":3.99592104,"expansion":0,"suppressed":false}` | `{"x":3.81,"y":10.16,"width":2,"height":2,"line":36,"kind":"flash","areaMm2":4,"flash":{"x":3.81,"y":10.16}}` |
| GTL 第 38 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm<br>面积相对误差 0.088943393% | `{"id":"8504062f35ab7a38e10","x":6.35,"y":10.16,"width":1.99898,"height":1.99898,"areaMm2":3.138389046,"expansion":0,"suppressed":false}` | `{"x":6.35,"y":10.16,"width":2,"height":2,"line":38,"kind":"flash","areaMm2":3.141180436,"flash":{"x":6.35,"y":10.16}}` |
| GTL 第 40 行 | 通过 |  | 位置偏差 0.00071175839 mm<br>闪光点偏差 0.00071175839 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.0001 mm<br>面积相对误差 0.024995313% | `{"id":"10ca46e19ecf2c3ae15","x":20.8407,"y":13.97,"width":0.8001,"height":0.8001,"areaMm2":0.64016001,"expansion":0,"suppressed":false}` | `{"x":20.83999,"y":13.96995,"width":0.8,"height":0.8,"line":40,"kind":"flash","areaMm2":0.64,"flash":{"x":20.83999,"y":13.96995}}` |
| GTL 第 41 行 | 通过 |  | 位置偏差 0.00081154174 mm<br>闪光点偏差 0.00081154174 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.0001 mm<br>面积相对误差 0.024995313% | `{"id":"10ca46e19ecf2c3ae16","x":22.3393,"y":13.97,"width":0.8001,"height":0.8001,"areaMm2":0.64016001,"expansion":0,"suppressed":false}` | `{"x":22.34011,"y":13.96995,"width":0.8,"height":0.8,"line":41,"kind":"flash","areaMm2":0.64,"flash":{"x":22.34011,"y":13.96995}}` |
| GTL 第 43 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.00041 mm<br>面积相对误差 0.10611575% | `{"id":"de4ee49a267b1dc8e7","x":14.72438,"y":13.97,"width":0.80772,"height":0.8636,"areaMm2":0.697546992,"expansion":0,"suppressed":false}` | `{"x":14.72336,"y":13.97,"width":0.80648,"height":0.86401,"line":43,"kind":"flash","areaMm2":0.6968067848,"flash":{"x":14.72336,"y":13.97}}` |
| GTL 第 44 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.00041 mm<br>面积相对误差 0.10611575% | `{"id":"de4ee49a267b1dc8e8","x":13.21562,"y":13.97,"width":0.80772,"height":0.8636,"areaMm2":0.697546992,"expansion":0,"suppressed":false}` | `{"x":13.21664,"y":13.97,"width":0.80648,"height":0.86401,"line":44,"kind":"flash","areaMm2":0.6968067848,"flash":{"x":13.21664,"y":13.97}}` |
| GTL 第 49 行 | 通过 |  | 位置偏差 0.000005 mm<br>闪光点偏差 0.000005 mm<br>宽度偏差 0.00051 mm<br>高度偏差 0.00051 mm<br>面积相对误差 0.12455224% | `{"id":"c00714a239130acf","x":20.2160632,"y":14.5937859,"width":0.6096,"height":0.6096,"areaMm2":0.291863508}` | `{"x":20.21606,"y":14.59379,"width":0.61011,"height":0.61011,"line":49,"kind":"flash","areaMm2":0.2922270305,"flash":{"x":20.21606,"y":14.59379}}` |
| GBL 第 307 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>面积相对误差 0.0081617326% | `{"id":"220c08e5f502630e","x":31.75,"y":3.81,"width":3.175,"height":3.175,"areaMm2":7.917304361,"expansion":0,"suppressed":false}` | `{"x":31.75,"y":3.81,"width":3.175,"height":3.175,"line":307,"kind":"flash","areaMm2":7.916658172,"flash":{"x":31.75,"y":3.81}}` |
| GBL 第 309 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>面积相对误差 0.0055749771% | `{"id":"a4a3ff8d112772b2","x":31.75,"y":15.24,"width":2.032,"height":4.064,"areaMm2":7.371951866,"expansion":0,"suppressed":false}` | `{"x":31.75,"y":15.24,"width":2.032,"height":4.064,"line":309,"kind":"flash","areaMm2":7.371540882,"flash":{"x":31.75,"y":15.24}}` |
| GBL 第 311 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm<br>面积相对误差 0.10207808% | `{"id":"8504062f35ab7a38e9","x":3.81,"y":10.16,"width":1.99898,"height":1.99898,"areaMm2":3.99592104,"expansion":0,"suppressed":false}` | `{"x":3.81,"y":10.16,"width":2,"height":2,"line":311,"kind":"flash","areaMm2":4,"flash":{"x":3.81,"y":10.16}}` |
| GBL 第 313 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm<br>面积相对误差 0.088943393% | `{"id":"8504062f35ab7a38e10","x":6.35,"y":10.16,"width":1.99898,"height":1.99898,"areaMm2":3.138389046,"expansion":0,"suppressed":false}` | `{"x":6.35,"y":10.16,"width":2,"height":2,"line":313,"kind":"flash","areaMm2":3.141180436,"flash":{"x":6.35,"y":10.16}}` |
| GBL 第 318 行 | 通过 |  | 位置偏差 0.000005 mm<br>闪光点偏差 0.000005 mm<br>宽度偏差 0.00051 mm<br>高度偏差 0.00051 mm<br>面积相对误差 0.12455224% | `{"id":"c00714a239130acf","x":20.2160632,"y":14.5937859,"width":0.6096,"height":0.6096,"areaMm2":0.291863508}` | `{"x":20.21606,"y":14.59379,"width":0.61011,"height":0.61011,"line":318,"kind":"flash","areaMm2":0.2922270305,"flash":{"x":20.21606,"y":14.59379}}` |

## 阻焊开口

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| GTS 第 27 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm | `{"id":"220c08e5f502630e","x":31.75,"y":3.81,"width":3.2766,"height":3.2766,"areaMm2":8.43211916,"expansion":0.0508,"suppressed":false}` | `{"x":31.75,"y":3.81,"width":3.2766,"height":3.2766,"line":27,"kind":"flash","areaMm2":8.431450365,"flash":{"x":31.75,"y":3.81}}` |
| GTS 第 29 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm | `{"id":"a4a3ff8d112772b2","x":31.75,"y":15.24,"width":2.1336,"height":4.1656,"areaMm2":7.910803173,"expansion":0.0508,"suppressed":false}` | `{"x":31.75,"y":15.24,"width":2.1336,"height":4.1656,"line":29,"kind":"flash","areaMm2":7.910366024,"flash":{"x":31.75,"y":15.24}}` |
| GTS 第 31 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.00084 mm | `{"id":"18c23c9ac5b46a36e14","x":14.67104,"y":6.35,"width":0.9017,"height":1.00076,"areaMm2":0.9001700517,"expansion":0.0508,"suppressed":false}` | `{"x":14.67002,"y":6.35,"width":0.9016,"height":1.0016,"line":31,"kind":"flash","areaMm2":0.900821498,"flash":{"x":14.67002,"y":6.35}}` |
| GTS 第 32 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.00084 mm | `{"id":"18c23c9ac5b46a36e15","x":13.26896,"y":6.35,"width":0.9017,"height":1.00076,"areaMm2":0.9001700517,"expansion":0.0508,"suppressed":false}` | `{"x":13.26998,"y":6.35,"width":0.9016,"height":1.0016,"line":32,"kind":"flash","areaMm2":0.900821498,"flash":{"x":13.26998,"y":6.35}}` |
| GTS 第 34 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm | `{"id":"8504062f35ab7a38e9","x":3.81,"y":10.16,"width":2.10058,"height":2.10058,"areaMm2":4.410221096,"expansion":0.0508,"suppressed":false}` | `{"x":3.81,"y":10.16,"width":2.1016,"height":2.1016,"line":34,"kind":"flash","areaMm2":4.414501498,"flash":{"x":3.81,"y":10.16}}` |
| GTS 第 36 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm | `{"id":"8504062f35ab7a38e10","x":6.35,"y":10.16,"width":2.10058,"height":2.10058,"areaMm2":3.465519395,"expansion":0.0508,"suppressed":false}` | `{"x":6.35,"y":10.16,"width":2.1016,"height":2.1016,"line":36,"kind":"flash","areaMm2":3.468462379,"flash":{"x":6.35,"y":10.16}}` |
| GTS 第 38 行 | 通过 |  | 位置偏差 0.00071175839 mm<br>闪光点偏差 0.00071175839 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.0001 mm | `{"id":"10ca46e19ecf2c3ae15","x":20.8407,"y":13.97,"width":0.9017,"height":0.9017,"areaMm2":0.8108476497,"expansion":0.0508,"suppressed":false}` | `{"x":20.83999,"y":13.96995,"width":0.9016,"height":0.9016,"line":38,"kind":"flash","areaMm2":0.810661498,"flash":{"x":20.83999,"y":13.96995}}` |
| GTS 第 39 行 | 通过 |  | 位置偏差 0.00081154174 mm<br>闪光点偏差 0.00081154174 mm<br>宽度偏差 0.0001 mm<br>高度偏差 0.0001 mm | `{"id":"10ca46e19ecf2c3ae16","x":22.3393,"y":13.97,"width":0.9017,"height":0.9017,"areaMm2":0.8108476497,"expansion":0.0508,"suppressed":false}` | `{"x":22.34011,"y":13.96995,"width":0.9016,"height":0.9016,"line":39,"kind":"flash","areaMm2":0.810661498,"flash":{"x":22.34011,"y":13.96995}}` |
| GTS 第 41 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.0004 mm | `{"id":"de4ee49a267b1dc8e7","x":14.72438,"y":13.97,"width":0.90932,"height":0.9652,"areaMm2":0.8754604237,"expansion":0.0508,"suppressed":false}` | `{"x":14.72336,"y":13.97,"width":0.90808,"height":0.9656,"line":41,"kind":"flash","areaMm2":0.874620986,"flash":{"x":14.72336,"y":13.97}}` |
| GTS 第 42 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm<br>宽度偏差 0.00124 mm<br>高度偏差 0.0004 mm | `{"id":"de4ee49a267b1dc8e8","x":13.21562,"y":13.97,"width":0.90932,"height":0.9652,"areaMm2":0.8754604237,"expansion":0.0508,"suppressed":false}` | `{"x":13.21664,"y":13.97,"width":0.90808,"height":0.9656,"line":42,"kind":"flash","areaMm2":0.874620986,"flash":{"x":13.21664,"y":13.97}}` |
| GBS 第 24 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm | `{"id":"220c08e5f502630e","x":31.75,"y":3.81,"width":3.2766,"height":3.2766,"areaMm2":8.43211916,"expansion":0.0508,"suppressed":false}` | `{"x":31.75,"y":3.81,"width":3.2766,"height":3.2766,"line":24,"kind":"flash","areaMm2":8.431450365,"flash":{"x":31.75,"y":3.81}}` |
| GBS 第 26 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm | `{"id":"a4a3ff8d112772b2","x":31.75,"y":15.24,"width":2.1336,"height":4.1656,"areaMm2":7.910803173,"expansion":0.0508,"suppressed":false}` | `{"x":31.75,"y":15.24,"width":2.1336,"height":4.1656,"line":26,"kind":"flash","areaMm2":7.910366024,"flash":{"x":31.75,"y":15.24}}` |
| GBS 第 28 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm | `{"id":"8504062f35ab7a38e9","x":3.81,"y":10.16,"width":2.10058,"height":2.10058,"areaMm2":4.410221096,"expansion":0.0508,"suppressed":false}` | `{"x":3.81,"y":10.16,"width":2.1016,"height":2.1016,"line":28,"kind":"flash","areaMm2":4.414501498,"flash":{"x":3.81,"y":10.16}}` |
| GBS 第 30 行 | 通过 |  | 位置偏差 0 mm<br>闪光点偏差 0 mm<br>宽度偏差 0.00102 mm<br>高度偏差 0.00102 mm | `{"id":"8504062f35ab7a38e10","x":6.35,"y":10.16,"width":2.10058,"height":2.10058,"areaMm2":3.465519395,"expansion":0.0508,"suppressed":false}` | `{"x":6.35,"y":10.16,"width":2.1016,"height":2.1016,"line":30,"kind":"flash","areaMm2":3.468462379,"flash":{"x":6.35,"y":10.16}}` |

## 钢网开口

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| GTP 第 53 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm | `{"id":"18c23c9ac5b46a36e14","x":14.67104,"y":6.35,"width":0.8001,"height":0.89916,"areaMm2":0.719417916,"expansion":0,"suppressed":false}` | `{"x":14.67002,"y":6.35,"width":0.8,"height":0.9,"line":53,"kind":"flash","areaMm2":0.72,"flash":{"x":14.67002,"y":6.35}}` |
| GTP 第 54 行 | 通过 |  | 位置偏差 0.00102 mm<br>闪光点偏差 0.00102 mm | `{"id":"18c23c9ac5b46a36e15","x":13.26896,"y":6.35,"width":0.8001,"height":0.89916,"areaMm2":0.719417916,"expansion":0,"suppressed":false}` | `{"x":13.26998,"y":6.35,"width":0.8,"height":0.9,"line":54,"kind":"flash","areaMm2":0.72,"flash":{"x":13.26998,"y":6.35}}` |
| GTP 第 56 行 | 通过 |  | 位置偏差 0.00071175839 mm<br>闪光点偏差 0.00071175839 mm | `{"id":"10ca46e19ecf2c3ae15","x":20.8407,"y":13.97,"width":0.8001,"height":0.8001,"areaMm2":0.64016001,"expansion":0,"suppressed":false}` | `{"x":20.83999,"y":13.96995,"width":0.8,"height":0.8,"line":56,"kind":"flash","areaMm2":0.64,"flash":{"x":20.83999,"y":13.96995}}` |
| GTP 第 57 行 | 通过 |  | 位置偏差 0.00081154174 mm<br>闪光点偏差 0.00081154174 mm | `{"id":"10ca46e19ecf2c3ae16","x":22.3393,"y":13.97,"width":0.8001,"height":0.8001,"areaMm2":0.64016001,"expansion":0,"suppressed":false}` | `{"x":22.34011,"y":13.96995,"width":0.8,"height":0.8,"line":57,"kind":"flash","areaMm2":0.64,"flash":{"x":22.34011,"y":13.96995}}` |
| GTP 第 20 行 | 已说明的差异 | 钢网扩展后焊盘开口尺寸非正。独立区域覆盖焊盘中心，所列偏差为区域外接框中心偏差。快照无独立钢网轮廓，未核对其设计偏移 | 独立区域偏移（仅记录） 0.040630001 mm | `{"id":"de4ee49a267b1dc8e7","x":14.72438,"y":13.97,"width":0.80772,"height":0.8636,"areaMm2":0.697546992,"expansion":-99.9998,"suppressed":true}` | `{"x":14.76501,"y":13.96999,"width":0.9,"height":0.9,"line":20,"kind":"region","areaMm2":0.6828995}` |
| GTP 第 35 行 | 已说明的差异 | 钢网扩展后焊盘开口尺寸非正。独立区域覆盖焊盘中心，所列偏差为区域外接框中心偏差。快照无独立钢网轮廓，未核对其设计偏移 | 独立区域偏移（仅记录） 0.040630001 mm | `{"id":"de4ee49a267b1dc8e8","x":13.21562,"y":13.97,"width":0.80772,"height":0.8636,"areaMm2":0.697546992,"expansion":-99.9998,"suppressed":true}` | `{"x":13.17499,"y":13.97001,"width":0.9,"height":0.9,"line":35,"kind":"region","areaMm2":0.6828995}` |
| GBP | 未核对 | 该面无对应焊盘或开口 |  |  |  |

## 走线

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| GTL | 通过 |  | 位置偏差 0.0000064031242 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"e13e2e7a424d3d8c","start":{"x":20.83988466,"y":13.96996444},"end":{"x":20.2160632,"y":14.5937859},"width":0.254}` | `{"index":11,"line":55,"start":{"x":20.83988,"y":13.96996},"end":{"x":20.21606,"y":14.59379},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.0000056568542 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"dc4856bc8912e628","start":{"x":14.7233259,"y":13.96996444},"end":{"x":15.4418919,"y":13.25140098},"width":0.254}` | `{"index":12,"line":57,"start":{"x":14.72333,"y":13.96996},"end":{"x":15.44189,"y":13.2514},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.000002236068 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"26ae6331fe233884","start":{"x":15.4418919,"y":13.25140098},"end":{"x":21.62144012,"y":13.25140098},"width":0.254}` | `{"index":13,"line":58,"start":{"x":15.44189,"y":13.2514},"end":{"x":21.62144,"y":13.2514},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.0000056568542 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"1234b51d6498a27f","start":{"x":21.62144012,"y":13.25140098},"end":{"x":22.34000612,"y":13.96996444},"width":0.254}` | `{"index":14,"line":59,"start":{"x":21.62144,"y":13.2514},"end":{"x":22.34001,"y":13.96996},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.000005 mm<br>宽度偏差 0.000003 mm<br>线宽相对误差 0.00059055413% | `{"id":"34b31b8071b391e4","start":{"x":13.21660298,"y":13.96996444},"end":{"x":7.61997968,"y":13.96996444},"width":0.50799746}` | `{"index":15,"line":62,"start":{"x":13.2166,"y":13.96996},"end":{"x":7.61998,"y":13.96996},"width":0.508}` |
| GTL | 通过 |  | 位置偏差 0.000005 mm<br>宽度偏差 0.000003 mm<br>线宽相对误差 0.00059055413% | `{"id":"20c6a8faf6e2ac8d","start":{"x":7.61997968,"y":13.96996444},"end":{"x":3.80998984,"y":10.1599746},"width":0.50799746}` | `{"index":16,"line":63,"start":{"x":7.61998,"y":13.96996},"end":{"x":3.80999,"y":10.15997},"width":0.508}` |
| GTL | 通过 |  | 位置偏差 0.0000058309519 mm<br>宽度偏差 0.000003 mm<br>线宽相对误差 0.00059055413% | `{"id":"261f72f60e8a46a4","start":{"x":13.26994298,"y":6.34998476},"end":{"x":7.61997968,"y":6.34998476},"width":0.50799746}` | `{"index":17,"line":65,"start":{"x":13.26994,"y":6.34998},"end":{"x":7.61998,"y":6.34998},"width":0.508}` |
| GTL | 通过 |  | 位置偏差 0.000005 mm<br>宽度偏差 0.000003 mm<br>线宽相对误差 0.00059055413% | `{"id":"eb12d788f3afdbb9","start":{"x":7.61997968,"y":6.34998476},"end":{"x":3.80998984,"y":10.1599746},"width":0.50799746}` | `{"index":18,"line":66,"start":{"x":7.61998,"y":6.34998},"end":{"x":3.80999,"y":10.15997},"width":0.508}` |
| GTL | 通过 |  | 位置偏差 0.0000070710678 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"a0e3d2df7442ddac","start":{"x":6.34998476,"y":10.1599746},"end":{"x":10.85999606,"y":10.1599746},"width":0.254}` | `{"index":19,"line":69,"start":{"x":6.34998,"y":10.15997},"end":{"x":10.86,"y":10.15997},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.0000064031242 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"2b759fcd564cedd1","start":{"x":10.85999606,"y":10.1599746},"end":{"x":14.01238244,"y":13.31236098},"width":0.254}` | `{"index":20,"line":70,"start":{"x":10.86,"y":10.15997},"end":{"x":14.01238,"y":13.31236},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"6e1a95fef24c3ab8","start":{"x":14.01238244,"y":13.31236098},"end":{"x":14.01238244,"y":14.6466179},"width":0.254}` | `{"index":21,"line":71,"start":{"x":14.01238,"y":13.31236},"end":{"x":14.01238,"y":14.64662},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.000004472136 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"008b69120d4cba9d","start":{"x":14.01238244,"y":14.6466179},"end":{"x":14.08629644,"y":14.7205319},"width":0.254}` | `{"index":22,"line":72,"start":{"x":14.01238,"y":14.64662},"end":{"x":14.0863,"y":14.72053},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.000004472136 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"5114f0a05659b729","start":{"x":14.08629644,"y":14.7205319},"end":{"x":20.0893172,"y":14.7205319},"width":0.254}` | `{"index":23,"line":73,"start":{"x":14.0863,"y":14.72053},"end":{"x":20.08932,"y":14.72053},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.000005 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"7f6c17d2a42cc8b4","start":{"x":20.0893172,"y":14.7205319},"end":{"x":20.2160632,"y":14.5937859},"width":0.254}` | `{"index":24,"line":74,"start":{"x":20.08932,"y":14.72053},"end":{"x":20.21606,"y":14.59379},"width":0.254}` |
| GTL | 通过 |  | 位置偏差 0.0000064031242 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"e9ca1bdaddf70e63","start":{"x":10.85999606,"y":10.1599746},"end":{"x":14.6699859,"y":6.34998476},"width":0.254}` | `{"index":25,"line":76,"start":{"x":10.86,"y":10.15997},"end":{"x":14.66999,"y":6.34998},"width":0.254}` |
| GTL 走线并集 | 通过 |  | 期望面积 19.36058 mm²<br>实际面积 19.360692 mm²<br>面积相对误差 0.00057898339%<br>对称差面积 0.00039187619 mm²<br>对称差占比 0.0020240933% | `{"count":15}` | `{"count":15,"matched":15}` |
| GBL | 通过 |  | 位置偏差 0.000005 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"846725cfe7df00a5","start":{"x":20.2160632,"y":14.5937859},"end":{"x":23.89295704,"y":18.27068228},"width":0.254}` | `{"index":44,"line":324,"start":{"x":20.21606,"y":14.59379},"end":{"x":23.89296,"y":18.27068},"width":0.254}` |
| GBL | 通过 |  | 位置偏差 0.0000036055513 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"b2e6a3b00b2846dc","start":{"x":23.89295704,"y":18.27068228},"end":{"x":28.71919834,"y":18.27068228},"width":0.254}` | `{"index":45,"line":325,"start":{"x":23.89296,"y":18.27068},"end":{"x":28.7192,"y":18.27068},"width":0.254}` |
| GBL | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"id":"9afd3962960aca17","start":{"x":28.71919834,"y":18.27068228},"end":{"x":31.74991872,"y":15.2399619},"width":0.254}` | `{"index":46,"line":326,"start":{"x":28.7192,"y":18.27068},"end":{"x":31.74992,"y":15.23996},"width":0.254}` |
| GBL 走线并集 | 通过 |  | 期望面积 3.6852213 mm²<br>实际面积 3.6852452 mm²<br>面积相对误差 0.00065035448%<br>对称差面积 0.00008474559 mm²<br>对称差占比 0.0022996066% | `{"count":3}` | `{"count":3,"matched":3}` |

## 实际覆铜

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| GTL | 未核对 | 两侧均无实际覆铜 |  |  | `{"areaMm2":0,"objects":[]}` |
| GBL | 通过 |  | 期望面积 620.75955 mm²<br>实际面积 620.75896 mm²<br>面积相对误差 0.000094123779%<br>对称差面积 0.0012786375 mm²<br>对称差占比 0.00020597952% | `[{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"10bf795353059454","layer":2,"lineWidth":0.2032,"fill":true,"inferredWidth":true,"pathCount":5,"segmentCount":31},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"c892b74fbddb8862","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"e12fd4815b60f7f8","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"0ee525ffabe58e57","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"149efe7b032c17a6","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"3910d577c07de6a6","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"5a3f79f90dd3f6ba","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1},{"primitiveId":"57ebfc06ba0d98b3","pourId":"57ebfc06ba0d98b3","id":"d9e766c1d7d773c2","layer":2,"lineWidth":0.254,"fill":false,"pathCount":1,"segmentCount":1}]` | `{"areaMm2":620.7589608,"objects":[{"line":25,"kind":"region","polarity":"dark"},{"line":253,"kind":"draw","polarity":"dark"},{"line":254,"kind":"draw","polarity":"dark"},{"line":255,"kind":"draw","polarity":"dark"},{"line":256,"kind":"draw","polarity":"dark"},{"line":258,"kind":"arc","polarity":"dark"},{"line":259,"kind":"draw","polarity":"dark"},{"line":260,"kind":"arc","polarity":"dark"},{"line":261,"kind":"draw","polarity":"dark"},{"line":262,"kind":"arc","polarity":"dark"},{"line":263,"kind":"draw","polarity":"dark"},{"line":264,"kind":"arc","polarity":"dark"},{"line":265,"kind":"draw","polarity":"dark"},{"line":266,"kind":"arc","polarity":"dark"},{"line":267,"kind":"arc","polarity":"dark"},{"line":268,"kind":"draw","polarity":"dark"},{"line":270,"kind":"arc","polarity":"dark"},{"line":271,"kind":"draw","polarity":"dark"},{"line":272,"kind":"arc","polarity":"dark"},{"line":273,"kind":"arc","polarity":"dark"},{"line":274,"kind":"draw","polarity":"dark"},{"line":275,"kind":"arc","polarity":"dark"},{"line":277,"kind":"arc","polarity":"dark"},{"line":278,"kind":"arc","polarity":"dark"},{"line":280,"kind":"arc","polarity":"dark"},{"line":281,"kind":"draw","polarity":"dark"},{"line":282,"kind":"arc","polarity":"dark"},{"line":283,"kind":"draw","polarity":"dark"},{"line":284,"kind":"arc","polarity":"dark"},{"line":285,"kind":"draw","polarity":"dark"},{"line":286,"kind":"arc","polarity":"dark"},{"line":287,"kind":"draw","polarity":"dark"},{"line":290,"kind":"draw","polarity":"dark"},{"line":292,"kind":"draw","polarity":"dark"},{"line":294,"kind":"draw","polarity":"dark"},{"line":296,"kind":"draw","polarity":"dark"},{"line":298,"kind":"draw","polarity":"dark"},{"line":300,"kind":"draw","polarity":"dark"},{"line":302,"kind":"draw","polarity":"dark"}]}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":0.6096,"y":19.7104},"end":{"x":34.9504,"y":19.7104},"width":0.2032}` | `{"line":253,"start":{"x":0.6096,"y":19.7104},"end":{"x":34.9504,"y":19.7104},"width":0.2032}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":34.9504,"y":19.7104},"end":{"x":34.9504,"y":0.6096},"width":0.2032}` | `{"line":254,"start":{"x":34.9504,"y":19.7104},"end":{"x":34.9504,"y":0.6096},"width":0.2032}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":34.9504,"y":0.6096},"end":{"x":0.6096,"y":0.6096},"width":0.2032}` | `{"line":255,"start":{"x":34.9504,"y":0.6096},"end":{"x":0.6096,"y":0.6096},"width":0.2032}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":0.6096,"y":0.6096},"end":{"x":0.6096,"y":19.7104},"width":0.2032}` | `{"line":256,"start":{"x":0.6096,"y":0.6096},"end":{"x":0.6096,"y":19.7104},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":5.168138,"y":11.159998},"end":{"x":4.809998,"y":11.518138},"arc":{"center":{"x":4.809998,"y":11.159998},"clockwise":false},"width":0.2032}` | `{"line":258,"start":{"x":5.16814,"y":11.16},"end":{"x":4.81,"y":11.51814},"width":0.2032,"arc":{"center":{"x":4.81,"y":11.16},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":4.809998,"y":11.518138},"end":{"x":2.810002,"y":11.518138},"width":0.2032}` | `{"line":259,"start":{"x":4.81,"y":11.51814},"end":{"x":2.81,"y":11.51814},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":2.810002,"y":11.518138},"end":{"x":2.451862,"y":11.159998},"arc":{"center":{"x":2.810002,"y":11.159998},"clockwise":false},"width":0.2032}` | `{"line":260,"start":{"x":2.81,"y":11.51814},"end":{"x":2.45186,"y":11.16},"width":0.2032,"arc":{"center":{"x":2.81,"y":11.16},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":2.451862,"y":11.159998},"end":{"x":2.451862,"y":9.160002},"width":0.2032}` | `{"line":261,"start":{"x":2.45186,"y":11.16},"end":{"x":2.45186,"y":9.16},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":2.451862,"y":9.160002},"end":{"x":2.810002,"y":8.801862},"arc":{"center":{"x":2.810002,"y":9.160002},"clockwise":false},"width":0.2032}` | `{"line":262,"start":{"x":2.45186,"y":9.16},"end":{"x":2.81,"y":8.80186},"width":0.2032,"arc":{"center":{"x":2.81,"y":9.16},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":2.810002,"y":8.801862},"end":{"x":4.809998,"y":8.801862},"width":0.2032}` | `{"line":263,"start":{"x":2.81,"y":8.80186},"end":{"x":4.81,"y":8.80186},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000028284271 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":4.809998,"y":8.801862},"end":{"x":5.168138,"y":9.160002},"arc":{"center":{"x":4.809998,"y":9.160002},"clockwise":false},"width":0.2032}` | `{"line":264,"start":{"x":4.81,"y":8.80186},"end":{"x":5.16814,"y":9.16},"width":0.2032,"arc":{"center":{"x":4.81,"y":9.16},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.0000053851648 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":5.168138,"y":9.160002},"end":{"x":5.168138,"y":9.490865454},"width":0.2032}` | `{"line":265,"start":{"x":5.16814,"y":9.16},"end":{"x":5.16814,"y":9.49087},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000053851648 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":5.168138,"y":9.490865454},"end":{"x":7.708138,"y":10.16},"arc":{"center":{"x":6.35,"y":10.16},"clockwise":false},"width":0.2032}` | `{"line":266,"start":{"x":5.16814,"y":9.49087},"end":{"x":7.70814,"y":10.16},"width":0.2032,"arc":{"center":{"x":6.35,"y":10.16},"clockwise":false}}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.0000053851648 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":7.708138,"y":10.16},"end":{"x":5.168138,"y":10.82913455},"arc":{"center":{"x":6.35,"y":10.16},"clockwise":false},"width":0.2032}` | `{"line":267,"start":{"x":7.70814,"y":10.16},"end":{"x":5.16814,"y":10.82913},"width":0.2032,"arc":{"center":{"x":6.35,"y":10.16},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.0000053851648 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":5.168138,"y":10.82913455},"end":{"x":5.168138,"y":11.159998},"width":0.2032}` | `{"line":268,"start":{"x":5.16814,"y":10.82913},"end":{"x":5.16814,"y":11.16},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":27.432,"y":9.80186},"end":{"x":28.55214,"y":10.922},"arc":{"center":{"x":27.432,"y":10.922},"clockwise":false},"width":0.2032}` | `{"line":270,"start":{"x":27.432,"y":9.80186},"end":{"x":28.55214,"y":10.922},"width":0.2032,"arc":{"center":{"x":27.432,"y":10.922},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":28.55214,"y":10.922},"end":{"x":28.55214,"y":17.018},"width":0.2032}` | `{"line":271,"start":{"x":28.55214,"y":10.922},"end":{"x":28.55214,"y":17.018},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":28.55214,"y":17.018},"end":{"x":27.432,"y":18.13814},"arc":{"center":{"x":27.432,"y":17.018},"clockwise":false},"width":0.2032}` | `{"line":272,"start":{"x":28.55214,"y":17.018},"end":{"x":27.432,"y":18.13814},"width":0.2032,"arc":{"center":{"x":27.432,"y":17.018},"clockwise":false}}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":27.432,"y":18.13814},"end":{"x":26.31186,"y":17.018},"arc":{"center":{"x":27.432,"y":17.018},"clockwise":false},"width":0.2032}` | `{"line":273,"start":{"x":27.432,"y":18.13814},"end":{"x":26.31186,"y":17.018},"width":0.2032,"arc":{"center":{"x":27.432,"y":17.018},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":26.31186,"y":17.018},"end":{"x":26.31186,"y":10.922},"width":0.2032}` | `{"line":274,"start":{"x":26.31186,"y":17.018},"end":{"x":26.31186,"y":10.922},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":26.31186,"y":10.922},"end":{"x":27.432,"y":9.80186},"arc":{"center":{"x":27.432,"y":10.922},"clockwise":false},"width":0.2032}` | `{"line":275,"start":{"x":26.31186,"y":10.922},"end":{"x":27.432,"y":9.80186},"width":0.2032,"arc":{"center":{"x":27.432,"y":10.922},"clockwise":false}}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":29.80436,"y":3.81},"end":{"x":33.69564,"y":3.81},"arc":{"center":{"x":31.75,"y":3.81},"clockwise":false},"width":0.2032}` | `{"line":277,"start":{"x":29.80436,"y":3.81},"end":{"x":33.69564,"y":3.81},"width":0.2032,"arc":{"center":{"x":31.75,"y":3.81},"clockwise":false}}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":33.69564,"y":3.81},"end":{"x":29.80436,"y":3.81},"arc":{"center":{"x":31.75,"y":3.81},"clockwise":false},"width":0.2032}` | `{"line":278,"start":{"x":33.69564,"y":3.81},"end":{"x":29.80436,"y":3.81},"width":0.2032,"arc":{"center":{"x":31.75,"y":3.81},"clockwise":false}}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":33.12414,"y":16.256},"end":{"x":30.37586,"y":16.256},"arc":{"center":{"x":31.75,"y":16.256},"clockwise":false},"width":0.2032}` | `{"line":280,"start":{"x":33.12414,"y":16.256},"end":{"x":30.37586,"y":16.256},"width":0.2032,"arc":{"center":{"x":31.75,"y":16.256},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":30.37586,"y":16.256},"end":{"x":30.37586,"y":16.02862807},"width":0.2032}` | `{"line":281,"start":{"x":30.37586,"y":16.256},"end":{"x":30.37586,"y":16.02863},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":30.37586,"y":16.02862807},"end":{"x":30.37586,"y":14.45137193},"arc":{"center":{"x":30.734,"y":15.24},"clockwise":false},"width":0.2032}` | `{"line":282,"start":{"x":30.37586,"y":16.02863},"end":{"x":30.37586,"y":14.45137},"width":0.2032,"arc":{"center":{"x":30.734,"y":15.24},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":30.37586,"y":14.45137193},"end":{"x":30.37586,"y":14.224},"width":0.2032}` | `{"line":283,"start":{"x":30.37586,"y":14.45137},"end":{"x":30.37586,"y":14.224},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":30.37586,"y":14.224},"end":{"x":33.12414,"y":14.224},"arc":{"center":{"x":31.75,"y":14.224},"clockwise":false},"width":0.2032}` | `{"line":284,"start":{"x":30.37586,"y":14.224},"end":{"x":33.12414,"y":14.224},"width":0.2032,"arc":{"center":{"x":31.75,"y":14.224},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":33.12414,"y":14.224},"end":{"x":33.12414,"y":14.45137193},"width":0.2032}` | `{"line":285,"start":{"x":33.12414,"y":14.224},"end":{"x":33.12414,"y":14.45137},"width":0.2032}` |
| GBL 圆弧 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":33.12414,"y":14.45137193},"end":{"x":33.12414,"y":16.02862807},"arc":{"center":{"x":32.766,"y":15.24},"clockwise":false},"width":0.2032}` | `{"line":286,"start":{"x":33.12414,"y":14.45137},"end":{"x":33.12414,"y":16.02863},"width":0.2032,"arc":{"center":{"x":32.766,"y":15.24},"clockwise":false}}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":33.12414,"y":16.02862807},"end":{"x":33.12414,"y":16.256},"width":0.2032}` | `{"line":287,"start":{"x":33.12414,"y":16.02863},"end":{"x":33.12414,"y":16.256},"width":0.2032}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":6.35,"y":10.16},"end":{"x":7.606538,"y":10.16},"width":0.254}` | `{"line":290,"start":{"x":6.35,"y":10.16},"end":{"x":7.60654,"y":10.16},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":6.35,"y":10.16},"end":{"x":6.35,"y":11.416538},"width":0.254}` | `{"line":292,"start":{"x":6.35,"y":10.16},"end":{"x":6.35,"y":11.41654},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0.000002 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":6.35,"y":10.16},"end":{"x":6.35,"y":8.903462},"width":0.254}` | `{"line":294,"start":{"x":6.35,"y":10.16},"end":{"x":6.35,"y":8.90346},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":31.75,"y":15.24},"end":{"x":29.96946,"y":15.24},"width":0.254}` | `{"line":296,"start":{"x":31.75,"y":15.24},"end":{"x":29.96946,"y":15.24},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":31.75,"y":15.24},"end":{"x":33.53054,"y":15.24},"width":0.254}` | `{"line":298,"start":{"x":31.75,"y":15.24},"end":{"x":33.53054,"y":15.24},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":31.75,"y":15.24},"end":{"x":31.75,"y":17.52854},"width":0.254}` | `{"line":300,"start":{"x":31.75,"y":15.24},"end":{"x":31.75,"y":17.52854},"width":0.254}` |
| GBL 线段 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>线宽相对误差 0% | `{"start":{"x":31.75,"y":15.24},"end":{"x":31.75,"y":12.95146},"width":0.254}` | `{"line":302,"start":{"x":31.75,"y":15.24},"end":{"x":31.75,"y":12.95146},"width":0.254}` |

## 内层

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| 内层 | 未核对 | 叠层只有外层，样本无内层 |  |  |  |

## 钻孔与槽孔

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| 重复钻孔来源 | 已说明的差异 | docs/formats.md §1 记录的 Via 与 PTH 通孔文件重复，已与同一 EDA 过孔核对 |  |  | `[{"fileIndex":1,"fileName":"files/gerber/Drill_PTH_Through.DRL","tool":1,"line":17,"diameterNm":305050},{"fileIndex":2,"fileName":"files/gerber/Drill_PTH_Through_Via.DRL","tool":1,"line":13,"diameterNm":305050}]` |
| 圆孔 | 通过 |  | 位置偏差 0 mm<br>孔径偏差 0 mm | `{"id":"220c08e5f502630e","via":false,"x":31.75,"y":3.81,"diameter":3.175,"plated":false}` | `{"sources":[{"fileIndex":0,"fileName":"files/gerber/Drill_NPTH_Through.DRL","tool":1,"line":13,"diameterNm":3175000}],"plated":false,"diameter":3.175,"x":31.75,"y":3.81}` |
| 槽孔 | 通过 |  | 位置偏差 0 mm<br>孔径偏差 0 mm<br>槽长偏差 0 mm<br>角度偏差 0° | `{"id":"a4a3ff8d112772b2","via":false,"x":31.75,"y":15.24,"diameter":1.016,"plated":true,"slotLength":3.048,"angle":0}` | `{"sources":[{"fileIndex":1,"fileName":"files/gerber/Drill_PTH_Through.DRL","tool":2,"line":19,"diameterNm":1016000}],"plated":true,"diameter":1.016,"x":31.75,"y":15.24,"slotLength":3.048,"angle":180}` |
| 圆孔 | 通过 |  | 位置偏差 0 mm<br>孔径偏差 0.000002 mm | `{"id":"8504062f35ab7a38e9","via":false,"x":3.81,"y":10.16,"diameter":1.1999976,"plated":true}` | `{"sources":[{"fileIndex":1,"fileName":"files/gerber/Drill_PTH_Through.DRL","tool":3,"line":21,"diameterNm":1200000}],"plated":true,"diameter":1.2,"x":3.81,"y":10.16}` |
| 圆孔 | 通过 |  | 位置偏差 0 mm<br>孔径偏差 0.000002 mm | `{"id":"8504062f35ab7a38e10","via":false,"x":6.35,"y":10.16,"diameter":1.1999976,"plated":true}` | `{"sources":[{"fileIndex":1,"fileName":"files/gerber/Drill_PTH_Through.DRL","tool":3,"line":22,"diameterNm":1200000}],"plated":true,"diameter":1.2,"x":6.35,"y":10.16}` |
| 圆孔 | 通过 |  | 位置偏差 0.000005 mm<br>孔径偏差 0.00025 mm | `{"id":"c00714a239130acf","via":true,"x":20.2160632,"y":14.5937859,"diameter":0.3048,"plated":true}` | `{"sources":[{"fileIndex":1,"fileName":"files/gerber/Drill_PTH_Through.DRL","tool":1,"line":17,"diameterNm":305050},{"fileIndex":2,"fileName":"files/gerber/Drill_PTH_Through_Via.DRL","tool":1,"line":13,"diameterNm":305050}],"plated":true,"diameter":0.30505,"x":20.21606,"y":14.59379}` |

## 板框与挖槽

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| 板框 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>期望面积 721.69268 mm²<br>实际面积 721.69269 mm²<br>面积相对误差 0.000001915083%<br>对称差面积 0.00020975617 mm²<br>对称差占比 0.000029064472% | `{"x":17.78,"y":10.16,"width":35.56,"height":20.32,"id":"03f628da741bf7f8"}` | `{"x":17.78,"y":10.16,"width":35.56,"height":20.32}` |
| 板内挖槽 | 通过 |  | 位置偏差 0 mm<br>宽度偏差 0 mm<br>高度偏差 0 mm<br>期望面积 11.114138 mm²<br>实际面积 11.114138 mm²<br>面积相对误差 0%<br>对称差面积 0 mm²<br>对称差占比 0% | `{"x":27.432,"y":13.97,"width":1.524,"height":7.62,"id":"79fafd4e5eca9ff3"}` | `{"x":27.432,"y":13.97,"width":1.524,"height":7.62}` |

## IPC-D-356A 测试点

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| IPC 第 18 行 | 通过 |  | 位置偏差 0 mm | `{"id":"220c08e5f502630e","pin":"MH1","net":null,"x":31.75,"y":3.81,"ref":null,"feature":"freePad"}` | `{"feature":"freePad","ref":null,"pin":"MH1","net":null,"line":18,"x":31.75,"y":3.81}` |
| IPC 第 19 行 | 通过 |  | 位置偏差 0 mm | `{"id":"a4a3ff8d112772b2","pin":"SL1","net":"GND","x":31.75,"y":15.24,"ref":null,"feature":"freePad"}` | `{"feature":"freePad","ref":null,"pin":"SL1","net":"GND","line":19,"x":31.75,"y":15.24}` |
| IPC 第 20 行 | 通过 |  | 位置偏差 0 mm | `{"id":"18c23c9ac5b46a36e14","pin":"2","net":"GND","x":14.67104,"y":6.35,"ref":"C1","feature":"component"}` | `{"feature":"component","ref":"C1","pin":"2","net":"GND","line":20,"x":14.67104,"y":6.35}` |
| IPC 第 21 行 | 通过 |  | 位置偏差 0 mm | `{"id":"18c23c9ac5b46a36e15","pin":"1","net":"VCC","x":13.26896,"y":6.35,"ref":"C1","feature":"component"}` | `{"feature":"component","ref":"C1","pin":"1","net":"VCC","line":21,"x":13.26896,"y":6.35}` |
| IPC 第 22 行 | 通过 |  | 位置偏差 0 mm | `{"id":"8504062f35ab7a38e9","pin":"1","net":"VCC","x":3.81,"y":10.16,"ref":"H1","feature":"component"}` | `{"feature":"component","ref":"H1","pin":"1","net":"VCC","line":22,"x":3.81,"y":10.16}` |
| IPC 第 23 行 | 通过 |  | 位置偏差 0 mm | `{"id":"8504062f35ab7a38e10","pin":"2","net":"GND","x":6.35,"y":10.16,"ref":"H1","feature":"component"}` | `{"feature":"component","ref":"H1","pin":"2","net":"GND","line":23,"x":6.35,"y":10.16}` |
| IPC 第 24 行 | 通过 |  | 位置偏差 0 mm | `{"id":"10ca46e19ecf2c3ae15","pin":"2","net":"GND","x":20.8407,"y":13.97,"ref":"LED1","feature":"component"}` | `{"feature":"component","ref":"LED1","pin":"2","net":"GND","line":24,"x":20.8407,"y":13.97}` |
| IPC 第 25 行 | 通过 |  | 位置偏差 0 mm | `{"id":"10ca46e19ecf2c3ae16","pin":"1","net":"LED_A","x":22.3393,"y":13.97,"ref":"LED1","feature":"component"}` | `{"feature":"component","ref":"LED1","pin":"1","net":"LED_A","line":25,"x":22.3393,"y":13.97}` |
| IPC 第 26 行 | 通过 |  | 位置偏差 0 mm | `{"id":"de4ee49a267b1dc8e7","pin":"2","net":"LED_A","x":14.72438,"y":13.97,"ref":"R1","feature":"component"}` | `{"feature":"component","ref":"R1","pin":"2","net":"LED_A","line":26,"x":14.72438,"y":13.97}` |
| IPC 第 27 行 | 通过 |  | 位置偏差 0 mm | `{"id":"de4ee49a267b1dc8e8","pin":"1","net":"VCC","x":13.21562,"y":13.97,"ref":"R1","feature":"component"}` | `{"feature":"component","ref":"R1","pin":"1","net":"VCC","line":27,"x":13.21562,"y":13.97}` |
| IPC 第 28 行 | 通过 |  | 位置偏差 0.0010733709 mm | `{"id":"c00714a239130acf","net":"GND","ref":null,"pin":null,"feature":"via","x":20.2160632,"y":14.5937859}` | `{"feature":"via","ref":null,"pin":null,"net":"GND","line":28,"x":20.21586,"y":14.59484}` |

## 器件坐标

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| 坐标 CSV C1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.00104 mm | `{"ref":"C1","x":13.97,"y":6.35,"layer":"T","angleDeg":0,"pin1":{"id":"18c23c9ac5b46a36e15","pin":"1","net":"VCC","x":13.26896,"y":6.35},"inBom":true,"supplierPart":"C14663"}` | `{"line":2,"ref":"C1","layer":"T","angleDeg":0,"x":13.97,"y":6.35,"origin":{"x":13.97,"y":6.35},"pin1":{"x":13.27,"y":6.35}}` |
| 坐标 CSV H1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0 mm | `{"ref":"H1","x":5.08,"y":10.16,"layer":"T","angleDeg":0,"pin1":{"id":"8504062f35ab7a38e9","pin":"1","net":"VCC","x":3.81,"y":10.16},"inBom":true,"supplierPart":"C492401"}` | `{"line":3,"ref":"H1","layer":"T","angleDeg":0,"x":5.08,"y":10.16,"origin":{"x":5.08,"y":10.16},"pin1":{"x":3.81,"y":10.16}}` |
| 坐标 CSV LED1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.0007 mm | `{"ref":"LED1","x":21.59,"y":13.97,"layer":"T","angleDeg":0,"pin1":{"id":"10ca46e19ecf2c3ae16","pin":"1","net":"LED_A","x":22.3393,"y":13.97},"inBom":true,"supplierPart":"C2286"}` | `{"line":4,"ref":"LED1","layer":"T","angleDeg":0,"x":21.59,"y":13.97,"origin":{"x":21.59,"y":13.97},"pin1":{"x":22.34,"y":13.97}}` |
| 坐标 CSV R1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.00138 mm | `{"ref":"R1","x":13.97,"y":13.97,"layer":"T","angleDeg":0,"pin1":{"id":"de4ee49a267b1dc8e8","pin":"1","net":"VCC","x":13.21562,"y":13.97},"inBom":true,"supplierPart":"C25804"}` | `{"line":5,"ref":"R1","layer":"T","angleDeg":0,"x":13.97,"y":13.97,"origin":{"x":13.97,"y":13.97},"pin1":{"x":13.217,"y":13.97}}` |
| 坐标 XLSX C1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.00104 mm | `{"ref":"C1","x":13.97,"y":6.35,"layer":"T","angleDeg":0,"pin1":{"id":"18c23c9ac5b46a36e15","pin":"1","net":"VCC","x":13.26896,"y":6.35},"inBom":true,"supplierPart":"C14663"}` | `{"line":2,"ref":"C1","layer":"T","angleDeg":0,"x":13.97,"y":6.35,"origin":{"x":13.97,"y":6.35},"pin1":{"x":13.27,"y":6.35}}` |
| 坐标 XLSX H1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0 mm | `{"ref":"H1","x":5.08,"y":10.16,"layer":"T","angleDeg":0,"pin1":{"id":"8504062f35ab7a38e9","pin":"1","net":"VCC","x":3.81,"y":10.16},"inBom":true,"supplierPart":"C492401"}` | `{"line":3,"ref":"H1","layer":"T","angleDeg":0,"x":5.08,"y":10.16,"origin":{"x":5.08,"y":10.16},"pin1":{"x":3.81,"y":10.16}}` |
| 坐标 XLSX LED1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.0007 mm | `{"ref":"LED1","x":21.59,"y":13.97,"layer":"T","angleDeg":0,"pin1":{"id":"10ca46e19ecf2c3ae16","pin":"1","net":"LED_A","x":22.3393,"y":13.97},"inBom":true,"supplierPart":"C2286"}` | `{"line":4,"ref":"LED1","layer":"T","angleDeg":0,"x":21.59,"y":13.97,"origin":{"x":21.59,"y":13.97},"pin1":{"x":22.34,"y":13.97}}` |
| 坐标 XLSX R1 | 通过 |  | 位置偏差 0 mm<br>角度偏差 0°<br>参考点偏差 0 mm<br>1 脚偏差 0.00138 mm | `{"ref":"R1","x":13.97,"y":13.97,"layer":"T","angleDeg":0,"pin1":{"id":"de4ee49a267b1dc8e8","pin":"1","net":"VCC","x":13.21562,"y":13.97},"inBom":true,"supplierPart":"C25804"}` | `{"line":5,"ref":"R1","layer":"T","angleDeg":0,"x":13.97,"y":13.97,"origin":{"x":13.97,"y":13.97},"pin1":{"x":13.217,"y":13.97}}` |
| 底层器件 | 未核对 | EDA 无底层器件 |  |  |  |

## 物料清单

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| BOM CSV C1 | 通过 |  | 数量偏差 0 | `{"ref":"C1","supplierPart":"C14663"}` | `{"ref":"C1","supplierPart":"C14663","line":2,"quantity":1,"count":1}` |
| BOM CSV H1 | 通过 |  | 数量偏差 0 | `{"ref":"H1","supplierPart":"C492401"}` | `{"ref":"H1","supplierPart":"C492401","line":3,"quantity":1,"count":1}` |
| BOM CSV LED1 | 通过 |  | 数量偏差 0 | `{"ref":"LED1","supplierPart":"C2286"}` | `{"ref":"LED1","supplierPart":"C2286","line":4,"quantity":1,"count":1}` |
| BOM CSV R1 | 通过 |  | 数量偏差 0 | `{"ref":"R1","supplierPart":"C25804"}` | `{"ref":"R1","supplierPart":"C25804","line":5,"quantity":1,"count":1}` |
| BOM XLSX C1 | 通过 |  | 数量偏差 0 | `{"ref":"C1","supplierPart":"C14663"}` | `{"ref":"C1","supplierPart":"C14663","line":2,"quantity":1,"count":1}` |
| BOM XLSX H1 | 通过 |  | 数量偏差 0 | `{"ref":"H1","supplierPart":"C492401"}` | `{"ref":"H1","supplierPart":"C492401","line":3,"quantity":1,"count":1}` |
| BOM XLSX LED1 | 通过 |  | 数量偏差 0 | `{"ref":"LED1","supplierPart":"C2286"}` | `{"ref":"LED1","supplierPart":"C2286","line":4,"quantity":1,"count":1}` |
| BOM XLSX R1 | 通过 |  | 数量偏差 0 | `{"ref":"R1","supplierPart":"C25804"}` | `{"ref":"R1","supplierPart":"C25804","line":5,"quantity":1,"count":1}` |

## 坐标表双格式一致性

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| 坐标 CSV 与 XLSX 表头 | 通过 |  |  | `["Designator","Device","Footprint","Mid X","Mid Y","Ref X","Ref Y","Pad X","Pad Y","Pins","Layer","Rotation","SMD","Comment","Value","Type","Supplier","Datasheet"]` | `["Designator","Device","Footprint","Mid X","Mid Y","Ref X","Ref Y","Pad X","Pad Y","Pins","Layer","Rotation","SMD","Comment","Value","Type","Supplier","Datasheet"]` |
| 坐标 CSV 与 XLSX C1 | 通过 |  | 差异字段数 0 | `{"csvLine":2}` | `{"xlsxLine":2}` |
| 坐标 CSV 与 XLSX H1 | 通过 |  | 差异字段数 0 | `{"csvLine":3}` | `{"xlsxLine":3}` |
| 坐标 CSV 与 XLSX LED1 | 通过 |  | 差异字段数 0 | `{"csvLine":4}` | `{"xlsxLine":4}` |
| 坐标 CSV 与 XLSX R1 | 通过 |  | 差异字段数 0 | `{"csvLine":5}` | `{"xlsxLine":5}` |

## 物料清单双格式一致性

| 对象 | 结论 | 依据或原因 | 测量值 | 期望 | 实际 |
|---|---|---|---|---|---|
| BOM CSV 与 XLSX 表头 | 通过 |  |  | `["No.","Quantity","Comment","Designator","Footprint","Value","Manufacturer Part","Manufacturer","Supplier Part","Supplier"]` | `["No.","Quantity","Comment","Designator","Footprint","Value","Manufacturer Part","Manufacturer","Supplier Part","Supplier"]` |
| BOM CSV 与 XLSX C1 | 通过 |  | 差异字段数 0 | `{"csvLine":2}` | `{"xlsxLine":2}` |
| BOM CSV 与 XLSX H1 | 通过 |  | 差异字段数 0 | `{"csvLine":3}` | `{"xlsxLine":3}` |
| BOM CSV 与 XLSX LED1 | 通过 |  | 差异字段数 0 | `{"csvLine":4}` | `{"xlsxLine":4}` |
| BOM CSV 与 XLSX R1 | 通过 |  | 差异字段数 0 | `{"csvLine":5}` | `{"xlsxLine":5}` |
