import { describe, expect, it } from 'vitest';

import { parseExcellon } from '@zeroscrap/core';

function parse(text: string, name = 'PTH_Through.xnc') {
  return parseExcellon(new TextEncoder().encode(text), name);
}

describe('XNC 2021.11 示例的等价输入', () => {
  it('§2.8 四把刀，先钻六孔，再铣直槽和闭合轮廓，最后换回钻孔模式', () => {
    const file = parse(`M48
METRIC
T01C0.45
T02C0.60
T03C0.75
T04C1.50
%
G05
T01
X6.25Y3.0125
X6.25Y4.9875
T02
X3.4Y5.5
X3.4Y2.5
X5.1Y2.5
X5.1Y5.5
T03
G00X5.1Y4.0
M15
G01X3.4Y4.0
M16
T04
G00X2.0Y3.0
M15
G03X4.0Y1.0A2.0
G01X9.0Y1.0
G01X9.0Y6.0
G03X7.0Y8.0A2.0
G01X2.0Y8.0
G01X2.0Y3.0
M16
G05
T03
X10.0Y10.0
M30
`);
    expect(file.warnings).toEqual([]);
    expect(file.tools).toEqual([
      { tool: 1, diameterNm: 450_000, line: 3 },
      { tool: 2, diameterNm: 600_000, line: 4 },
      { tool: 3, diameterNm: 750_000, line: 5 },
      { tool: 4, diameterNm: 1_500_000, line: 6 },
    ]);
    expect(
      file.holes.map(({ line, tool, diameterNm, xNm, yNm }) => [line, tool, diameterNm, xNm, yNm]),
    ).toEqual([
      [10, 1, 450_000, 6_250_000, 3_012_500],
      [11, 1, 450_000, 6_250_000, 4_987_500],
      [13, 2, 600_000, 3_400_000, 5_500_000],
      [14, 2, 600_000, 3_400_000, 2_500_000],
      [15, 2, 600_000, 5_100_000, 2_500_000],
      [16, 2, 600_000, 5_100_000, 5_500_000],
      [34, 3, 750_000, 10_000_000, 10_000_000],
    ]);
    expect(file.slots).toEqual([]);
    expect(file.routes).toHaveLength(2);
    const [slot, outline] = file.routes;
    expect(slot).toMatchObject({
      tool: 3,
      diameterNm: 750_000,
      line: 19,
      endLine: 21,
      segments: [
        {
          kind: 'line',
          tool: 3,
          diameterNm: 750_000,
          line: 20,
          start: { xNm: 5_100_000, yNm: 4_000_000 },
          end: { xNm: 3_400_000, yNm: 4_000_000 },
        },
      ],
    });
    expect(outline).toMatchObject({
      tool: 4,
      diameterNm: 1_500_000,
      line: 24,
      endLine: 31,
      start: { xNm: 2_000_000, yNm: 3_000_000 },
    });
    const segments = outline?.segments ?? [];
    expect(segments.map(({ line, kind, end }) => [line, kind, end.xNm, end.yNm])).toEqual([
      [25, 'arc', 4_000_000, 1_000_000],
      [26, 'line', 9_000_000, 1_000_000],
      [27, 'line', 9_000_000, 6_000_000],
      [28, 'arc', 7_000_000, 8_000_000],
      [29, 'line', 2_000_000, 8_000_000],
      [30, 'line', 2_000_000, 3_000_000],
    ]);
    for (const [i, segment] of segments.entries()) {
      expect(segment).toMatchObject({ tool: 4, diameterNm: 1_500_000 });
      expect(segment.start).toEqual(i ? segments[i - 1]?.end : outline?.start);
    }
    expect(segments[0]).toMatchObject({
      clockwise: false,
      radiusNm: 2_000_000,
      center: { xNm: 4_000_000, yNm: 3_000_000 },
    });
    expect(segments[3]).toMatchObject({
      clockwise: false,
      radiusNm: 2_000_000,
      center: { xNm: 7_000_000, yNm: 6_000_000 },
    });
  });

  it('§4.2 保留文件和刀具属性，三组钻孔按选刀顺序生成', () => {
    const file = parse(
      `M48
; #@! TF.FileFunction,Plated,1,6,PTH
; #@! TF.CreationDate,2020-01-01T12:00:00+00:00
; #@! TF.GenerationSoftware,Example,CAD,1.0
METRIC
; #@! TA.AperFunction,ViaDrill
T01C0.250
; #@! TA.AperFunction,ComponentDrill
T02C0.850
T03C1.100
%
G05
T01
X004.125Y006.500
X005.125Y007.500
T02
X015.200Y030.400
X015.200Y032.940
T03
X020.000Y040.000
X020.000Y042.540
M30`,
      'board.xnc',
    );
    expect(file.warnings).toEqual([]);
    expect(file.plated).toBe(true);
    expect(file.layerPair).toEqual({ from: 1, to: 6 });
    expect(file.evidence).toMatchObject([
      { source: 'x2', line: 2, plated: true, layerPair: { from: 1, to: 6 } },
      { source: 'x2', line: 3, raw: '; #@! TF.CreationDate,2020-01-01T12:00:00+00:00' },
      { source: 'x2', line: 4, raw: '; #@! TF.GenerationSoftware,Example,CAD,1.0' },
      { source: 'x2', line: 6, raw: '; #@! TA.AperFunction,ViaDrill' },
      { source: 'x2', line: 8, raw: '; #@! TA.AperFunction,ComponentDrill' },
    ]);
    expect(
      file.holes.map(({ line, tool, diameterNm, xNm, yNm }) => [line, tool, diameterNm, xNm, yNm]),
    ).toEqual([
      [14, 1, 250_000, 4_125_000, 6_500_000],
      [15, 1, 250_000, 5_125_000, 7_500_000],
      [17, 2, 850_000, 15_200_000, 30_400_000],
      [18, 2, 850_000, 15_200_000, 32_940_000],
      [20, 3, 1_100_000, 20_000_000, 40_000_000],
      [21, 3, 1_100_000, 20_000_000, 42_540_000],
    ]);
  });
});

describe('XNC §3.7–3.14 铣削', () => {
  it.each([
    ['G02', true, 2_964_102, -3_598_076],
    ['G03', false, -3_964_102, 1_598_076],
  ] as const)('%s 斜弦取短弧，圆心舍入到纳米，接半圆后保持方向', (code, clockwise, xNm, yNm) => {
    // 弦向量 (3,4)，半径 5，圆心在弦中点 (-0.5,-1) 加减 (-2√3, 1.5√3) mm 处。
    const file = parse(`M48
METRIC
T01C0.8
%
G00X-2.0Y-3.0
T01
M15
${code}X1.0Y1.0A5.0
${code}X-5.0Y-7.0A5.0
M16
M30`);
    expect(file.warnings).toEqual([]);
    expect(file.routes[0]?.segments).toMatchObject([
      { kind: 'arc', line: 8, clockwise, center: { xNm, yNm }, radiusNm: 5_000_000 },
      {
        kind: 'arc',
        line: 9,
        clockwise,
        center: { xNm: -2_000_000, yNm: -3_000_000 },
        radiusNm: 5_000_000,
      },
    ]);
  });

  it('非 XNC 模态坐标跨 G00、铣削和 G05 沿用上一点', () => {
    const file = parse(`M48
METRIC
T01C0.8
%
G05
T01
X4.5Y9.5
G00Y3.0
M15
G01X5.25
G02Y1.0A1.0
M16
G05
X3.25
M30`);
    expect(file.routes[0]?.segments).toMatchObject([
      { start: { xNm: 4_500_000, yNm: 3_000_000 }, end: { xNm: 5_250_000, yNm: 3_000_000 } },
      { center: { xNm: 5_250_000, yNm: 2_000_000 }, end: { xNm: 5_250_000, yNm: 1_000_000 } },
    ]);
    expect(file.holes).toMatchObject([
      { line: 7, xNm: 4_500_000, yNm: 9_500_000 },
      { line: 14, xNm: 3_250_000, yNm: 1_000_000 },
    ]);
    expect(file.warnings).toMatchObject([{ code: 'EXCELLON_MODAL', line: 8, count: 4 }]);
  });
});
