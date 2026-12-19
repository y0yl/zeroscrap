# 零废板 ZeroScrap

**下单前生产包全等价核验引擎** · `#嘉立创EDA AI生态热身赛`

[![CI](https://github.com/y0yl/zeroscrap/actions/workflows/ci.yml/badge.svg)](https://github.com/y0yl/zeroscrap/actions/workflows/ci.yml)

在嘉立创下单 PCB/SMT 之前跑一下，确认你真正上传给工厂的 Gerber、钻孔、钢网、坐标、BOM，和你的嘉立创EDA工程完全一致。任何不一致都精确定位到图层和坐标。

> **当前状态：开发中。** 已能核验连通性（断路、短路、缺焊盘）、网表一致性、坐标与旋转、BOM、钢网、爬电与开槽，以及漏层、单位混用和文件过期；不开 EDA 时可用文件模式，也可以在编辑器插件里一键核验，或通过 MCP 供 AI 助手调用。条件不足而没有执行的检查，报告里会标为“未执行”并写明原因。下文每个命令和用例都如实标注了状态。本项目参加嘉立创EDA「AI 驱动硬件开发工具生态热身赛」工具生态赛道，立项已提交，审核中。

## 解决什么问题

EDA 的 DRC 检查的是设计数据库，不检查最终导出、真正发给工厂的文件。下面这些问题往往要等收到废板、贴错件之后才发现：

- 导出设置错误或漏层；导出后又改了工程，上传的却是旧文件；
- 铺铜造成意外短路或孤岛断路；钻孔文件缺失或未金属化；
- 坐标文件的旋转角、面别或坐标偏移错误；BOM 与坐标文件的位号、封装、不贴件标注对不上；
- 钢网漏开口或多开口；高压隔离区的开槽被删掉或变窄。

零废板以嘉立创EDA工程（原理图 + PCB）为标准答案：从 Gerber 和钻孔图形反向重建物理连通关系，与工程网表逐网络比对；再把坐标、BOM、钢网、开槽逐项交叉核对。连通性只由几何重建，不采信文件里自带的网络属性。

## 安装与运行

环境要求：

- Node.js 22.18 或更高版本（源码是 TypeScript，由 Node 内置的类型剥离直接运行，不需要构建）；
- 实时模式需要嘉立创EDA专业版桌面客户端 4.1.70 或更高版本（开发与验证使用 4.1.128）；只核验文件时不需要。

```bash
git clone https://github.com/y0yl/zeroscrap.git
cd zeroscrap
npm ci
npx zs doctor      # 检查嘉立创EDA客户端、CLI 连接、运行模式和当前打开的工程
npm test           # 运行单元测试
npx zs check --project <工程>.eprj3              # 导出并核验一个工程（只读），报告写到 runs/check/
npx zs check --files examples/file-mode/clean-2L --ipc356 examples/file-mode/clean-2L/board.ipc356   # 文件模式，不需要 EDA
npm run case -- T8                               # 运行用例，T8、T9 不需要 EDA
npm run corpus -- --seeds 1-6 --size M           # 多块语料板：解析率、误报、检出率
npm run render -- <生产包目录> <输出目录>            # 把 Gerber 和钻孔文件渲染成 SVG
npm run verify:geometry -- runs/spike-eda/2026-12-18T06-59-40   # 开发用：导出文件与 EDA 图元逐项核对
```

## 命令

| 命令 | 作用 | 状态 |
|---|---|---|
| `zs doctor` | 检查嘉立创EDA客户端、CLI 连接、运行模式和当前打开的工程 | 可用 |
| `zs check` | 实时模式：对当前打开的工程导出并核验；`--project` 指定工程，`--board` 指定板子 | 可用 |
| `zs check --project <工程> --files <文件…>` | 以工程为标准答案，核验你手上已有的生产文件 | 可用；连不上 EDA 且提供了 `--ipc356` 时自动转文件模式 |
| `zs check --files <文件…> --ipc356 <网表>` | 文件模式：不需要 EDA，以 IPC-D-356A 为标准答案 | 可用 |
| `zs mcp` | 启动 MCP 服务器（标准输入输出） | 可用 |
| `zs report runs/<id>` | 打开 HTML 报告 | 未实现（`zs check` 已直接生成 `report.html`） |
| `zs bench` | 合成语料 + 故障注入基准测试 | 未实现（目前用 `npm run corpus`） |

`--files` 可以混合传入 Gerber 压缩包、散放的图层文件、目录、坐标文件和 BOM，按内容识别。

退出码：0 通过；1 有 error 级问题；2 输入文件无法解析；3 EDA 错误；4 其他错误。

### 配置

当前目录的 `zeroscrap.yaml`（或 `--config` 指定的文件）可以设置容差、钢网厚度、允许短接的网络等，全部可选：

```yaml
positionToleranceMm: 0.05
angleToleranceDeg: 0.5
stencilThicknessMm: 0.12
allowedShorts:
  - [AGND, GND]
dnpRefs: [R12, C7]            # 不贴件
throughHoleReflowRefs: [J3]   # 通孔回流，允许有钢网开口
severityOverrides:
  S3: info
```

爬电和电气间隙要先说明哪些网络属于哪一侧、距离要求是多少；不配置时 C1、C2 标为“未执行”：

```yaml
clearance:
  groups:
    HV: [L, N]
    SELV: [GND, 3V3]
  slotWidthMm: 1        # 比这窄的槽不计入绕行，按直线跨过
  rules:
    - between: [HV, SELV]
      clearanceMm: 2    # 数值仅为示例，请按适用标准填写
      creepageMm: 3
```

完整示例见 [zeroscrap.example.yaml](zeroscrap.example.yaml)，全部选项见 `npx zs check --help`。

### 在编辑器里使用（插件）

```powershell
npm run build:plugin
```

生成 `packages/plugin/build/zeroscrap_v0.0.0.eext`，在嘉立创EDA 的“高级 → 扩展管理器 → 导入”里安装。打开要核验的 PCB，点“零废板 → 核验当前板”。点开一条问题会跳到画布位置并高亮网络，结果可以保存为 HTML 报告。需要核验手上已有的文件时，在“生产文件与配置”里选择。

核验在编辑器主线程里运行，大板（800 多个器件）约需 20 秒，期间编辑器会没有响应。

### 在 AI 助手里使用（MCP）

```json
{
  "mcpServers": {
    "zeroscrap": { "command": "node", "args": ["<仓库路径>/packages/cli/bin/zs.js", "mcp"] }
  }
}
```

提供三个工具：`zs_doctor` 检查环境，`zs_check` 核验并给出能否下单，`zs_findings` 按代码、严重度、位号或网络查问题。只读取工程并在本地写报告，不会下单。

### 文件过期

用 `--project` 加 `--files` 核验手上的文件时，会从当前工程重新导出一份来比较图形。不一致就报“文件过期”，并标出有差异的图层和区域。

### 不贴件

嘉立创EDA 把不贴件从 BOM 里去掉，但坐标文件和钢网开口仍然保留。因此不贴件出现在 BOM 里报错误，仍在坐标文件或钢网里只作提示。IPC-D-356A 不含贴装属性，文件模式下要用 `dnpRefs` 声明不贴件，否则会报 BOM 缺少位号。

## 测试用例

完整定义见 [docs/PLAN.md](docs/PLAN.md) §13，验收对应关系见 [docs/验收表.md](docs/验收表.md)。

| 用例 | 场景 | 预期结果 | 命令 | 状态 |
|---|---|---|---|---|
| T1 | 正常·干净工程 | 0 个 error 级问题，生成 HTML 报告 | `npm run case -- T1` | 通过 |
| T2 | 正常·连通性：注入 3 处断路、3 处短路、2 处钻孔缺失 | 全部检出，定位误差 ≤1mm | `npm run case -- T2` | 通过 |
| T3 | 正常·装配：旋转 +90°、180°，偏移 0.5mm，面别错误 | 全部检出，给出正确角度和偏移量 | `npm run case -- T3` | 通过 |
| T4 | 正常·BOM 与钢网 | 位号、封装、不贴件、钢网开口问题全部检出 | `npm run case -- T4` | 通过 |
| T5 | 正常·爬电（含开槽） | 槽在时通过；删槽或缩窄时报爬电不足 | `npm run case -- T5` | 通过 |
| T6 | 条件变化：漏层、英制单位、导出后改工程 | 全部检出，"文件过期"给出差异区域 | `npm run case -- T6` | 通过 |
| T7 | 基准：≥30 块合成板 × 全部故障类型 | 生成 `docs/基准测试.md` | `npm run bench` | 未实现 |
| T8 | 异常·坏文件 | 报出文件、行号、原因；退出码 2；不崩溃 | `npm run case -- T8` | 通过 |
| T9 | 异常·EDA 未运行 | 自动进入文件模式，说明哪些检查未执行 | `npm run case -- T9` | 通过（EDA 不可用为模拟：客户端路径指向不存在的文件） |

T1–T6 需要嘉立创EDA客户端，会在专用草稿工程 `ZeroScrap-Scratch` 里生成语料板，不读写其他工程。第一次运行前先用 `npm run spike:eda` 建好这个工程。

## 说明

作品本身不调用大模型，使用时不需要任何密钥。开发中使用了 AI 编程工具（Claude Code、Codex）。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/PLAN.md](docs/PLAN.md) | 实施方案 |
| [docs/立项申报稿.md](docs/立项申报稿.md) | 立项申报稿与审核记录 |
| [docs/验收表.md](docs/验收表.md) | 目标验收表（加权），逐项附证据 |
| [docs/dev-log.md](docs/dev-log.md) | 开发日志 |

## 已知限制（v1 不做）

- ODB++ 和 IPC-2581 输入（列为加分项）；
- 三维爬电（跨器件本体、穿板）；柔性板与刚柔结合板；嵌入式器件；
- 全套 DFM 规则（与嘉立创DFM 重复的部分不做，只做轻量的工艺下限检查）；
- 修改用户工程：核验永远只读。

另外，已实现的检查有这些限制：

- 钢网的宽厚比按开口整体宽度计算，不规则开口的局部细颈可能漏报；
- 文件模式没有器件角度，旋转靠同封装器件互相印证，同封装不足 3 个时跳过，并在报告里注明；
- 命令行核验的工程不能同时在编辑器里打开，否则会提示“PCB 未就绪”；
- 爬电只算板面路径；形状不规则的弯曲槽，宽度按近似值判断；两组网络之间有悬浮铜皮时只给警告，需要人工确认；
- 盲埋孔、拼板、六层及以上的板没有实测过。

## 许可证

[MIT](LICENSE)
