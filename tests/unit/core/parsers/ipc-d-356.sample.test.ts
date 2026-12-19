// 嘉立创 EDA 4.1.128 实际导出，逐行保留尾部空格和末尾 LF，单测无需 runs/ 目录。
import { describe, expect, it } from 'vitest';

import { parseIpcD356 } from '@zeroscrap/core';

const fileName = 'ipcD356a--IPC_PCB1_ZeroScrap-Scratch_2026-12-18.356a';
const sample = [
  'C  Project Name:ZeroScrap-Scratch',
  'C  Board Name:',
  'C  PCB Name:PCB1',
  'C  Date:2026/12/18',
  'C  Time:06:08:02',
  'C  --------------- Layer Stackup --------------------',
  'C  Top Layer',
  'C  Bottom Layer',
  'C  ------------- Replace The Group ------------------',
  'C  --------------------------------------------------',
  'P  JOB ',
  'P  CODE  UTF-8',
  'P  UNITS  CUST 0',
  'P  TITLE  ',
  'P  NUM   1.0',
  'P  REV   A',
  'P  VER   IPC-D-356A',
  '367N/C                    -MH1  D1250UA00X 012500Y 001500X1250Y         S0',
  '317GND                    -SL1  D0400PA00X 012500Y 006000X0800Y         S0',
  '327GND              C1    -2         PA01X 005776Y 002500X0315Y0354R000 S2',
  '327VCC              C1    -1         PA01X 005224Y 002500X0315Y0354R000 S2',
  '317VCC              H1    -1    D0472PA00X 001500Y 004000X0787Y0787R000 S0',
  '317GND              H1    -2    D0472PA00X 002500Y 004000X0787Y         S0',
  '327GND              LED1  -2         PA01X 008205Y 005500X0315Y0315R000 S2',
  '327LED_A            LED1  -1         PA01X 008795Y 005500X0315Y0315R000 S2',
  '327LED_A            R1    -2         PA01X 005797Y 005500X0318Y0340R000 S2',
  '327VCC              R1    -1         PA01X 005203Y 005500X0318Y0340R000 S2',
  '317GND              VIA   -     D0120PA00X 007959Y 005746X0240Y         S3',
  '378GND            L01 X100 X8205Y5500 X7959Y5746  X7909Y5795  X5546  ',
  '078 X5517Y5766  Y5241  X4276Y4000  X2500',
  '378LED_A          L01 X100 X5797Y5500 X6079Y5217  X8512  X8795Y5500',
  '378VCC            L01 X200 X5203Y5500 X3000  X1500Y4000  X3000Y2500  X5224',
  '378GND            L01 X100 X4276Y4000 X5776Y2500',
  '378GND            L02 X100 X7959Y5746 X9407Y7193  X11307  X12500Y6000',
  '389BOARD_EDGE         X100Y100 X0Y400 X30Y247 X117Y117 X247Y30 X400Y0  ',
  '089 X13600  X13753Y30 X13883Y117 X13970Y247 X14000Y400  Y7600  X13970Y7753 ',
  '089 X13883Y7883 X13753Y7970 X13600Y8000  X400  X247Y7970 X117Y7883 ',
  '089 X30Y7753 X0Y7600  Y400',
  '999',
  '',
].join('\n');

describe('parseIpcD356（ZeroScrap-Scratch 实际导出）', () => {
  const file = parseIpcD356(new TextEncoder().encode(sample), fileName);

  it('保留头部与结束行号，按 CUST 0 解释单位', () => {
    expect(file.comments).toHaveLength(10);
    expect(file.parameters).toHaveLength(7);
    expect(file.parameters).toContainEqual({ line: 13, name: 'UNITS', value: 'CUST 0' });
    expect(file.units).toBe(0);
    expect(file.angleUnit).toBe('deg');
    expect(file.endLine).toBe(39);
    expect(file.warnings).toEqual([]);
  });

  it('逐行核对全部 11 个测试点的类型、网络、位号、引脚和纳米坐标', () => {
    expect(file.testPoints).toHaveLength(11);
    expect(
      file.testPoints.map(({ line, record, net, ref, pin, xNm, yNm }) => [
        line,
        record,
        net,
        ref,
        pin,
        xNm,
        yNm,
      ]),
    ).toEqual([
      [18, '367', null, null, 'MH1', 31_750_000, 3_810_000],
      [19, '317', 'GND', null, 'SL1', 31_750_000, 15_240_000],
      [20, '327', 'GND', 'C1', '2', 14_671_040, 6_350_000],
      [21, '327', 'VCC', 'C1', '1', 13_268_960, 6_350_000],
      [22, '317', 'VCC', 'H1', '1', 3_810_000, 10_160_000],
      [23, '317', 'GND', 'H1', '2', 6_350_000, 10_160_000],
      [24, '327', 'GND', 'LED1', '2', 20_840_700, 13_970_000],
      [25, '327', 'LED_A', 'LED1', '1', 22_339_300, 13_970_000],
      [26, '327', 'LED_A', 'R1', '2', 14_724_380, 13_970_000],
      [27, '327', 'VCC', 'R1', '1', 13_215_620, 13_970_000],
      [28, '317', 'GND', null, null, 20_215_860, 14_594_840],
    ]);
  });

  it('区分自由焊盘、器件和过孔，保留缺失的尺寸和显式零旋转', () => {
    const [mh1, sl1, c1Pin2] = file.testPoints;
    expect(mh1).toMatchObject({
      feature: 'freePad',
      kind: 'nonPlatedHole',
      holeDiameterNm: 3_175_000,
      plated: false,
      access: 0,
      solderMask: 0,
    });
    expect(sl1).toMatchObject({
      feature: 'freePad',
      kind: 'throughHole',
      holeDiameterNm: 1_016_000,
      plated: true,
      padXNm: 2_032_000,
      padYNm: null,
      rotation: null,
    });
    expect(c1Pin2).toMatchObject({
      feature: 'component',
      kind: 'smd',
      holeDiameterNm: null,
      isMidpoint: false,
      access: 1,
      padXNm: 800_100,
      padYNm: 899_160,
      rotation: 0,
      solderMask: 2,
    });
    expect(file.testPoints.at(-1)).toMatchObject({
      feature: 'via',
      holeDiameterNm: 304_800,
      plated: true,
      solderMask: 3,
    });
  });

  it('五条走线包含两个层的 GND，078 续行延续同一条折线', () => {
    expect(
      file.traces.map(({ line, net, layer, widthNm, points }) => [
        line,
        net,
        layer,
        widthNm,
        points.length,
      ]),
    ).toEqual([
      [29, 'GND', 'L01', 254_000, 8],
      [31, 'LED_A', 'L01', 254_000, 4],
      [32, 'VCC', 'L01', 508_000, 5],
      [33, 'GND', 'L01', 254_000, 2],
      [34, 'GND', 'L02', 254_000, 4],
    ]);
    expect(file.traces[0]?.points.slice(3)).toEqual([
      { line: 29, xNm: 14_086_840, yNm: 14_719_300 },
      { line: 30, xNm: 14_013_180, yNm: 14_645_640 },
      { line: 30, xNm: 14_013_180, yNm: 13_312_140 },
      { line: 30, xNm: 10_861_040, yNm: 10_160_000 },
      { line: 30, xNm: 6_350_000, yNm: 10_160_000 },
    ]);
  });

  it('三行 089 接回板框起点，外接框为 0–35.56 mm × 0–20.32 mm', () => {
    expect(file.outlines).toHaveLength(1);
    expect(file.outlines[0]).toMatchObject({
      line: 35,
      net: 'BOARD_EDGE',
      layer: null,
      widthNm: 254_000,
      widthYNm: 254_000,
    });
    const points = file.outlines[0]?.points ?? [];
    expect(points).toHaveLength(21);
    expect(points[0]).toEqual({ line: 35, xNm: 0, yNm: 1_016_000 });
    expect(points.at(-1)).toEqual({ line: 38, xNm: 0, yNm: 1_016_000 });
    const xs = points.map((point) => point.xNm);
    const ys = points.map((point) => point.yNm);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 35_560_000]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([0, 20_320_000]);
  });
});
