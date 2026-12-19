import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sample = join(root, 'runs/spike-eda/2026-12-18T06-07-40');
const pouredSample = join(root, 'runs/spike-eda/2026-12-18T06-59-40');
const script = join(root, 'scripts/verify-geometry.ts');
const top = 'files/gerber/Gerber_TopLayer.GTL';
const bottom = 'files/gerber/Gerber_BottomLayer.GBL';
const flash = 'G01X1467002Y635000D03*';

interface Check {
  status: string;
  counts: { passed: number };
  max: Record<string, number>;
  details: { item: string; status: string; reason?: string }[];
}

type Edit = (text: string) => string;

// 正例只读真实目录。所有改动都在临时副本中完成，副本模拟未入库 ZIP 的情况。
function verifySample(
  source: string,
  exit: number,
  file?: string,
  edit?: Edit,
  additional?: [string, Edit],
) {
  const tmp = join(root, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'verify-geometry-'));
  const copy = join(dir, 'input');
  const output = join(dir, 'output');
  try {
    const input = file || additional ? copy : source;
    if (input === copy)
      cpSync(source, copy, { recursive: true, filter: (name) => !name.endsWith('.zip') });
    function change(name: string, transform?: Edit) {
      const path = join(copy, name);
      if (transform) {
        const encoding = name.includes('Csv--') ? 'utf16le' : 'utf8';
        const original = readFileSync(path, encoding);
        const changed = transform(original);
        expect(changed).not.toBe(original);
        writeFileSync(path, changed, encoding);
      } else {
        rmSync(path);
      }
    }
    if (file) change(file, edit);
    if (additional) change(...additional);
    const run = spawnSync(process.execPath, [script, input, '--out', output], { encoding: 'utf8' });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stdout + run.stderr).toBe(exit);
    const json = readFileSync(join(output, 'report.json'), 'utf8');
    const markdown = readFileSync(join(output, 'report.md'), 'utf8');
    const { checks } = JSON.parse(json) as { checks: Record<string, Check> };
    return { checks, json, markdown };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const verify = verifySample.bind(null, sample);
const verifyPoured = verifySample.bind(null, pouredSample);

describe('verify:geometry 离线核对真实生产文件', () => {
  it('逐项核对，旧样本没有实际覆铜数据，两个报告均保留哈希并隐藏本机路径', () => {
    const { checks, json, markdown } = verify(0);
    const count = (key: string, status: string) =>
      checks[key]?.details.filter((row) => row.status === status).length;
    // 11 个顶层 flash、5 个底层 flash。每层走线除逐段记录外还有一条并集比较。
    const expected = {
      pads: 16,
      tracks: 15 + 3 + 2,
      drills: 5,
      profile: 2,
      solder: 14,
      paste: 4,
      ipc: 11,
      pnp: 8,
      bom: 8,
    };
    for (const [key, total] of Object.entries(expected)) {
      expect(checks[key]?.status, key).toBe('通过');
      expect(count(key, '通过'), key).toBe(total);
    }
    expect(checks.pnpConsistency?.status).toBe('通过');
    expect(checks.bomConsistency?.status).toBe('通过');
    expect(count('drills', '已说明的差异')).toBe(1);
    expect(count('paste', '已说明的差异')).toBe(2);
    expect(count('paste', '未核对')).toBe(1);
    expect(count('pnp', '未核对')).toBe(1);
    expect(checks.inner?.status).toBe('未核对');
    expect(checks.poured?.status).toBe('未核对');
    const inputs = readdirSync(sample, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => relative(sample, join(f.parentPath, f.name)).replaceAll('\\', '/'));
    expect(checks.parse?.status).toBe('通过');
    expect(checks.parse?.details.map((row) => row.item).sort()).toEqual(inputs.sort());
    for (const text of [json, markdown]) {
      expect(text).toContain('未核对');
      expect(text.replace(/\\+/g, '/')).not.toContain(root.replaceAll('\\', '/'));
      for (const file of inputs) {
        const hash = createHash('sha256')
          .update(readFileSync(join(sample, file)))
          .digest('hex');
        expect(text).toContain(hash);
      }
    }
  });

  it('把底层的覆铜和走线注释对调，同线宽的热焊盘辐条仍不会被误认成走线', () => {
    const { checks } = verify(0, bottom, (s) =>
      s.replace(
        /G04 (Copper|Track) (Start|End)/g,
        (_, kind: string, edge: string) => `G04 ${kind === 'Track' ? 'Copper' : 'Track'} ${edge}`,
      ),
    );
    expect(checks.tracks?.status).toBe('通过');
    expect(checks.tracks?.max.xorRatio).toBeLessThanOrEqual(0.005);
  });

  // 顶层单位 mm，%FSLAX45Y45*% 的最低位为 0.00001 mm。平移全部 D01/D02，保留 D03。
  it('全部顶层走线平移 0.1 mm，总面积仍达标，但对称差应超限', () => {
    const { checks } = verify(1, top, (s) =>
      s.replace(/G01X(\d+)(?=Y\d+D0[12]\*)/g, (_, x: string) => 'G01X' + (Number(x) + 10000)),
    );
    expect(checks.parse?.status).toBe('通过');
    expect(checks.pads?.status).toBe('通过');
    expect(checks.tracks?.status).toBe('不达标');
    expect(checks.tracks?.max.areaErrorRatio).toBeLessThanOrEqual(0.005);
    expect(checks.tracks?.max.xorRatio).toBeGreaterThan(0.005);
  });

  const cases: [string, string, string, Edit][] = [
    ['焊盘沿 X 移动 0.02 mm', 'pads', top, (s) => s.replace('X1467002Y', 'X1469002Y')],
    [
      '两种线宽各增加 2%',
      'tracks',
      top,
      (s) => s.replace('D19C,0.254', 'D19C,0.25908').replace('D20C,0.508', 'D20C,0.51816'),
    ],
    ['少一个 flash', 'pads', top, (s) => s.replace(flash, '')],
    ['同位置重复 flash', 'pads', top, (s) => s.replace(flash, flash + flash)],
    [
      '孔径增大 0.1 mm',
      'drills',
      'files/gerber/Drill_NPTH_Through.DRL',
      (s) => s.replaceAll('3.17500', '3.27500'),
    ],
    [
      'MH1 图元改为金属化，导出孔仍是非金属化孔',
      'drills',
      'data.json',
      (s) => s.replace(/"Metallization"\s*:\s*false/, '"Metallization": true'),
    ],
    [
      '同一文件中重复钻孔',
      'drills',
      'files/gerber/Drill_NPTH_Through.DRL',
      (s) => s.replace('X31.75Y3.81', 'X31.75Y3.81\r\nX31.75Y3.81'),
    ],
    [
      'Via 文件误列 H1 的 1 脚孔，合并后孔集合未变',
      'drills',
      'files/gerber/Drill_PTH_Through_Via.DRL',
      (s) => s.replaceAll('0.30505', '1.20000').replace('X20.21606Y14.59379', 'X3.81Y10.16'),
    ],
    [
      '槽孔两端各缩短 0.5 mm，中心和槽宽不变',
      'drills',
      'files/gerber/Drill_PTH_Through.DRL',
      (s) => s.replace('X32.766Y15.24G85X30.734', 'X32.266Y15.24G85X31.234'),
    ],
    [
      '只平移板内挖槽，外框、槽面积和尺寸均不变',
      'profile',
      'files/gerber/Gerber_BoardOutlineLayer.GKO',
      (s) => s.replace(/X(2\d{6})Y/g, (_, x: string) => 'X' + (Number(x) + 10000) + 'Y'),
    ],
    [
      '仅放大顶层阻焊开窗，中心不变',
      'solder',
      'files/gerber/Gerber_TopSolderMaskLayer.GTS',
      (s) => s.replace('D12RoundRect,0.1016', 'D12RoundRect,0.2016'),
    ],
    [
      '钢网开口偏移',
      'paste',
      'files/gerber/Gerber_TopPasteMaskLayer.GTP',
      (s) => s.replace('X1467002Y', 'X1469002Y'),
    ],
    [
      'IPC 测试点网络错误',
      'ipc',
      'files/ipcD356a--IPC_PCB1_ZeroScrap-Scratch_2026-12-18.356a',
      (s) => s.replace('327GND', '327VCC'),
    ],
    [
      '坐标表有一个角度增大 90°',
      'pnp',
      'files/pnpCsv--PickAndPlace',
      (s) => s.replace('"T"\t"0"', '"T"\t"90"'),
    ],
    ['BOM 立创编号错误', 'bom', 'files/bomCsv--BOM.csv', (s) => s.replace('C14663', 'C14664')],
  ];

  it.each(cases)('%s，文件仍可解析但核对失败', (_, key, file, edit) => {
    const { checks } = verify(1, file, edit);
    expect(checks.parse?.status).toBe('通过');
    expect(checks[key]?.status).toBe('不达标');
    expect(checks[key]?.details.some((row) => row.status === '不达标')).toBe(true);
    if (key === 'tracks') expect(checks.tracks?.max.areaErrorRatio).toBeGreaterThan(0.005);
    if (key === 'pnp') expect(checks.pnp?.max.angleDeg).toBe(90);
    if (key === 'pnp' || key === 'bom') {
      expect(checks[key + 'Consistency']?.status).toBe('不达标');
    }
  });

  it('顶层铜文件缺失仍能从 EDA 方向发现缺失的焊盘和走线', () => {
    const { checks } = verify(1, top);
    expect(checks.pads?.status).toBe('不达标');
    expect(checks.tracks?.status).toBe('不达标');
  });

  it('不参与几何比较的文档层一旦截断，也要单独报出解析错误并退出 1', () => {
    const name = 'Gerber_DocumentLayer.GDL';
    const { checks } = verify(1, 'files/gerber/' + name, (s) => s.replace('M02*', ''));
    const failure = checks.parse?.details.find((row) => row.item.includes(name));
    expect(checks.parse?.status).toBe('不达标');
    expect(failure?.status).toBe('不达标');
    expect(failure?.reason).toContain('M02');
    expect(checks.tracks?.status).toBe('通过');
  });

  // 在临时副本中补入合成图元，未连接 EDA。
  function withPoured(path: unknown[]): Edit {
    return (s) => {
      const data = JSON.parse(s) as Record<string, unknown>;
      data.pours = [
        {
          PrimitiveType: 'Pour',
          PrimitiveId: 'test-border',
          Layer: 2,
          LineWidth: 0,
          ComplexPolygon: { polygonSource: ['R', 100, 500, 100, 100, 0, 0] },
        },
      ];
      data.poured = [
        {
          PrimitiveId: 'synthetic',
          PourPrimitiveId: 'test-border',
          PrimitiveType: 'Poured',
          Layer: 2,
          PourFills: [{ id: 'fill', lineWidth: 0, fill: true, path: { polygonSource: [path] } }],
        },
      ];
      return JSON.stringify(data);
    };
  }

  it.each([0, 1])('合成覆铜与文件相差 %i mil，面积相等时仍以对称差判断', (offset) => {
    // 只替换测试副本的覆铜区段，保留原始走线和闪光。矩形范围为
    // X 2.54–5.08 mm、Y 10.16–12.70 mm，填充坐标每单位 10 mil。
    const region =
      'G36*G01X254000Y1016000D02*X508000Y1016000D01*X508000Y1270000D01*X254000Y1270000D01*X254000Y1016000D01*G37*'.replace(
        /X(\d+)/g,
        (_, x: string) => 'X' + (Number(x) + offset * 2540),
      );
    const { checks } = verify(offset, 'data.json', withPoured(['R', 10, 50, 10, 10, 0, 0]), [
      bottom,
      (s) => s.replace(/G04 Copper Start\*[\s\S]*?G04 Copper End\*/, region),
    ]);
    expect(checks.tracks?.status).toBe('通过');
    expect(checks.poured?.status).toBe(offset ? '不达标' : '通过');
    expect(checks.poured?.max.areaErrorRatio).toBe(0);
    expect(checks.poured?.max.xorRatio).toBeCloseTo(0.02 * offset, 9);
  });

  it('底层合成填充只有 100 × 100 mil，走线仍通过，覆铜面积与对称差均超限', () => {
    const { checks } = verify(1, 'data.json', withPoured(['R', 10, 50, 10, 10, 0, 0]));
    expect(checks.tracks?.status).toBe('通过');
    expect(checks.poured?.status).toBe('不达标');
    expect(checks.poured?.max.expectedMm2).toBeCloseTo(2.54 ** 2, 8);
    expect(checks.poured?.max.areaErrorRatio).toBeGreaterThan(1);
    expect(checks.poured?.max.xorRatio).toBeGreaterThan(1);
  });

  it('未知的覆铜路径必须给出原因，不能退回到旧样本的未核对状态', () => {
    const { checks } = verify(1, 'data.json', withPoured(['UNKNOWN', 0, 0]));
    expect(checks.poured?.status).toBe('不达标');
    expect(checks.poured?.details.some((row) => row.reason?.includes('UNKNOWN'))).toBe(true);
  });
});

describe('verify:geometry 4.1.128 实测覆铜', () => {
  interface Fill {
    lineWidth: number;
    fill: boolean;
    path: { polygonSource: (string | number)[][] };
  }
  function mutate(change: (fills: Fill[]) => void): Edit {
    return (source) => {
      const data = JSON.parse(source) as { poured: { PourFills: Fill[] }[] };
      const fills = data.poured[0]!.PourFills;
      expect(fills).toHaveLength(8);
      const before = JSON.stringify(fills);
      change(fills);
      expect(JSON.stringify(fills)).not.toBe(before);
      return JSON.stringify(data);
    };
  }

  function failure(file: string, edit: Edit) {
    const { checks } = verifyPoured(1, file, edit);
    expect(checks.parse?.status).toBe('通过');
    expect(checks.tracks?.status).toBe('通过');
    expect(checks.poured?.status).toBe('不达标');
    expect(checks.poured?.details.some((d) => d.status === '不达标')).toBe(true);
    return checks.poured!;
  }

  it('旧快照缺少的实际填充在新样本中可以核对，底层走线仍独立通过', () => {
    const { checks } = verifyPoured(0);
    for (const [key, c] of Object.entries(checks)) {
      if (c.status !== '通过') continue;
      expect(c.counts.passed, key).toBeGreaterThan(0);
      expect(c.counts.passed, key).toBe(c.details.filter((d) => d.status === '通过').length);
    }
    expect(checks.poured?.status).toBe('通过');
    expect(checks.tracks?.status).toBe('通过');
    expect(checks.poured?.max.actualMm2).toBeCloseTo(620.759, 3);
    expect(checks.poured?.max.areaErrorRatio).toBeLessThanOrEqual(0.005);
    expect(checks.poured?.max.xorRatio).toBeLessThanOrEqual(0.005);
    expect(checks.poured?.details.some((d) => d.status === '已说明的差异')).toBe(false);
  });

  it.each([0.1, 10])('填充坐标及线宽缩放为原值的 %s 倍时，与同次边框的自检明确报错', (scale) => {
    const result = failure(
      'data.json',
      mutate((fills) => {
        for (const f of fills) {
          f.lineWidth *= scale;
          for (const path of f.path.polygonSource) {
            // 样本仅有 L 和 ARC，圆心角保持不变。
            for (const [i, v] of path.entries())
              if (typeof v === 'number' && path[i - 1] !== 'ARC') path[i] = v * scale;
          }
        }
      }),
    );
    expect(
      result.details.some((d) => d.status === '不达标' && /边框|尺度|单位/.test(d.reason ?? '')),
    ).toBe(true);
  });

  it('Gerber 中全部覆铜沿 X 平移 0.1 mm，面积未超限但对称差超限', () => {
    // 仅在测试副本里按注释划定修改范围。I/J 是相对圆心，不随 X 平移。
    const result = failure(bottom, (s) =>
      s.replace(/G04 Copper Start\*[\s\S]*?G04 Copper End\*/, (body) =>
        body.replace(/X(\d+)/g, (_, x: string) => 'X' + (Number(x) + 10000)),
      ),
    );
    expect(result.max.areaErrorRatio).toBeLessThanOrEqual(0.005);
    expect(result.max.xorRatio).toBeGreaterThan(0.005);
  });

  const spoke = /G01X635000Y1016000D02\*\s*G01X760654Y1016000D01\*/;
  const localCases: [string, string, Edit][] = [
    ['Gerber 少一条辐条', bottom, (s) => s.replace(spoke, '')],
    ['Gerber 同位置重复绘制一条辐条', bottom, (s) => s.replace(spoke, '$&$&')],
    [
      'Gerber 一条辐条的端点偏移 0.02 mm',
      bottom,
      (s) => s.replace('X760654Y1016000D01*', 'X762654Y1016000D01*'),
    ],
    [
      'EDA 少一条辐条',
      'data.json',
      mutate((fills) => {
        fills.splice(1, 1);
      }),
    ],
    [
      'EDA 一条辐条线宽增加 2%',
      'data.json',
      mutate((fills) => {
        fills[1]!.lineWidth *= 1.02;
      }),
    ],
    // 在 EDA 外环内部补入逆时针的 1.016 mm 方形子路径，Gerber 缺少这个避让孔。
    [
      'Gerber 缺小避让孔',
      'data.json',
      mutate((fills) => {
        fills[0]!.path.polygonSource.push([10, 10, 'L', 14, 10, 14, 14, 10, 14, 10, 10]);
      }),
    ],
  ];
  it.each(localCases)('%s，两个面积指标均未超限仍会失败', (_, file, edit) => {
    const result = failure(file, edit);
    expect(result.max.areaErrorRatio).toBeLessThanOrEqual(0.005);
    expect(result.max.xorRatio).toBeLessThanOrEqual(0.005);
  });

  it('从 EDA 填充中删除 MH1 的圆形避让孔', () => {
    failure(
      'data.json',
      mutate((fills) => {
        const paths = fills[0]!.path.polygonSource;
        expect(paths[3]?.slice(0, 4)).toEqual([117.34, 15, 'ARC', 180]);
        paths.splice(3, 1);
      }),
    );
  });
});
