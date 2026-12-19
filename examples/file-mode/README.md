# 双层板文件模式样本

`clean-2L/` 包含一块双层板的生产文件，导出于 2026-12-19，使用嘉立创EDA专业版 4.1.128。板框尺寸为 44.45 mm × 45.72 mm，顶面有 22 个贴装位号，底面有 8 个。

| 文件 | 用途 |
| --- | --- |
| `gerber.zip` | Gerber 图层与钻孔文件，用于重建铜层连通性和检查钢网开口 |
| `pnp.csv` | 贴装坐标、角度与面别，UTF-16LE 编码，制表符分隔 |
| `bom.csv` | 物料清单，用于核对位号和封装，UTF-16LE 编码，制表符分隔 |
| `board.ipc356` | IPC-D-356A 参考网表，用于核对连通性和焊盘位置 |

在仓库根目录运行以下命令，无需启动编辑器。

```sh
npm run zs -- check --files examples/file-mode/clean-2L --ipc356 examples/file-mode/clean-2L/board.ipc356
```

默认配置下预期退出码为 0。可在 `runs/check/<时间>/` 中查看 `report.html` 和 `findings.json`。
