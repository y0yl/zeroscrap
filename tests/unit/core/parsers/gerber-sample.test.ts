import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ParseError, parseGerber, type GerberSegment } from '@zeroscrap/core';

function expectClosed(segments: readonly GerberSegment[]) {
  expect(segments.length).toBeGreaterThan(0);
  for (const [index, segment] of segments.entries()) {
    expect(segment.start).toEqual(segments.at(index - 1)?.end);
  }
}

// Gerber 2026.05 §2.11，按示例图形重新编码，保留单轴省略、光圈切换与极性顺序。
describe('parseGerber（§2.11）', () => {
  const parse = (input: string) => parseGerber(new TextEncoder().encode(input), 'example.gbr');

  it('两个边长 5 mm、间距 1 mm 的方框', () => {
    const { objects } = parse(
      [
        'G04 Adjacent boxes*',
        '%MOMM*%%FSLAX26Y26*%%TF.Part,Other,Boxes*%',
        '%ADD20C,0.01*%%LPD*%D20*G01*',
        'X0Y0D02*X5000000D01*Y5000000D01*X0D01*Y0D01*',
        'X6000000D02*X11000000D01*Y5000000D01*X6000000D01*Y0D01*M02*',
      ].join('\n'),
    );
    expect(objects).toHaveLength(8);
    const strokes = objects.filter((o) => o.kind === 'draw');
    expect(strokes).toHaveLength(8);
    expect(strokes.every((o) => o.polarity === 'dark')).toBe(true);
    for (const [index, x] of [0, 6_000_000].entries()) {
      const box = strokes.slice(index * 4, index * 4 + 4);
      expectClosed(box);
      expect(box.map((o) => o.start)).toEqual([
        { x, y: 0 },
        { x: x + 5_000_000, y: 0 },
        { x: x + 5_000_000, y: 5_000_000 },
        { x, y: 5_000_000 },
      ]);
    }
  });

  it('极性与光圈示例，先画实心区域、挖空，再补线和焊盘', () => {
    const { objects } = parse(
      [
        'G04 Shapes and cutout*',
        '%MOMM*%%FSLAX36Y36*%%TF.FileFunction,Other,Shapes*%',
        '%AMRelief*7,0,0,$1,$2,$3,45*%%ADD27Relief,0.8X0.55X0.125*%',
        '%ADD20C,0.1*%%ADD21C,0.6*%%ADD22R,0.6X0.6*%%ADD23R,0.4X1*%',
        '%ADD24R,1X0.4*%%ADD25O,0.4X1*%%ADD26P,1X3*%',
        'G01*D20*X0Y2500000D02*Y0D01*X2500000D01*',
        'X10000000Y10000000D02*X15000000D01*X20000000Y15000000D01*',
        'X25000000D02*Y10000000D01*',
        'D21*X10000000D03*X20000000D03*X25000000D03*Y15000000D03*X20000000D03*',
        'D22*X10000000D03*D23*X30000000D03*D24*Y12500000D03*D25*Y10000000D03*',
        'D20*X37500000D02*G75*G03*I2500000J0D01*',
        'D26*X34000000D03*X35000000Y9000000D03*',
        'G01*G36*X5000000Y20000000D02*Y37500000D01*X37500000D01*Y20000000D01*X5000000D01*G37*',
        '%LPC*%G36*X10000000Y25000000D02*Y30000000D01*G02*X12500000Y32500000I2500000J0D01*',
        'G01*X30000000D01*G02*Y25000000I0J-3750000D01*G01*X10000000D01*G37*',
        '%LPD*%D20*X15000000Y28750000D02*X20000000D01*',
        'D21*X15000000D03*X20000000D03*D27*X28750000D03*M02*',
      ].join('\n'),
    );
    expect(objects).toHaveLength(23);
    expect(objects.filter((o) => o.kind === 'draw')).toHaveLength(6);
    expect(objects.filter((o) => o.kind === 'flash')).toHaveLength(14);
    expect(objects[14]).toMatchObject({
      kind: 'arc',
      fullCircle: true,
      clockwise: false,
      center: { x: 40_000_000, y: 10_000_000 },
    });
    expect(objects[17]).toMatchObject({ kind: 'region', polarity: 'dark' });
    const cutout = objects[18];
    if (cutout?.kind !== 'region') return expect.fail('缺少负极性区域');
    expect(cutout.contours[0]?.map((s) => s.kind)).toEqual(['draw', 'arc', 'draw', 'arc', 'draw']);
    expect(objects.every((o, i) => o.polarity === (i === 18 ? 'clear' : 'dark'))).toBe(true);
    expect(objects.at(-1)).toMatchObject({
      kind: 'flash',
      aperture: { kind: 'macro', primitives: [{ kind: 'thermal', rotation: 45 }] },
      position: { x: 28_750_000, y: 28_750_000 },
    });
  });
});

const samples = new URL(
  '../../../../runs/spike-eda/2026-12-18T06-07-40/files/gerber/',
  import.meta.url,
);
const bytes = (name: string) => readFileSync(new URL(name, samples));
const layer = (name: string) => parseGerber(bytes(name), name);

// 逐文件对照原始指令。G36 内的 D01 归入轮廓，不计入独立 draw/arc。
// 文件名、直线、圆弧、闪光、区域、光圈定义（含未选用项）。
const layers = [
  ['Gerber_TopLayer.GTL', 15, 0, 11, 0, 11],
  ['Gerber_BottomLayer.GBL', 25, 16, 5, 1, 8],
  ['Gerber_BoardOutlineLayer.GKO', 6, 8, 0, 0, 3],
  ['Gerber_TopSolderMaskLayer.GTS', 0, 0, 10, 0, 8],
  ['Gerber_BottomSolderMaskLayer.GBS', 0, 0, 4, 0, 5],
  ['Gerber_TopPasteMaskLayer.GTP', 0, 0, 4, 2, 3],
  ['Gerber_TopSilkscreenLayer.GTO', 88, 4, 0, 0, 5],
  ['Gerber_BottomSilkscreenLayer.GBO', 0, 0, 0, 0, 2],
  ['Gerber_DocumentLayer.GDL', 0, 0, 0, 3, 2],
  ['Gerber_DrillDrawingLayer.GDD', 2756, 0, 5, 4, 6],
] as const;

// 解压后的样本已入库。目录存在时，缺少任何一个文件均须失败。
describe.skipIf(!existsSync(samples))('parseGerber（嘉立创 EDA 4.1.128 实测导出）', () => {
  it.each(layers)('%s 的对象、光圈数和轮廓闭合性', (name, draw, arc, flash, region, apertures) => {
    const file = layer(name);
    expect(file.unit).toBe('mm');
    expect(file.format).toMatchObject({ integer: 4, decimal: 5, zeroOmission: 'leading' });
    expect(file.apertures.size).toBe(apertures);
    const counts = { draw: 0, arc: 0, flash: 0, region: 0 };
    for (const object of file.objects) {
      counts[object.kind]++;
      expect(object.polarity).toBe('dark');
      if (object.kind === 'region') {
        expect(object.contours.length).toBeGreaterThan(0);
        for (const contour of object.contours) expectClosed(contour);
      }
    }
    expect(counts).toEqual({ draw, arc, flash, region });
  });

  it('顶层铜依次有 10 个焊盘、1 个过孔和 15 段走线', () => {
    const { objects, apertures } = layer('Gerber_TopLayer.GTL');
    expect(objects.slice(0, 11).map((o) => o.aperture?.id)).toEqual([
      10, 11, 12, 12, 13, 14, 15, 15, 16, 16, 18,
    ]);
    expect(apertures.has(17)).toBe(true);
    expect(objects[10]).toMatchObject({
      kind: 'flash',
      line: 49,
      position: { x: 20_216_060, y: 14_593_790 },
    });
    expect(objects.slice(11).map((o) => o.line)).toEqual([
      55, 57, 58, 59, 62, 63, 65, 66, 69, 70, 71, 72, 73, 74, 76,
    ]);
  });

  it('底层覆铜保留切入线，圆弧半径差约 6 nm 时保留文件中的圆心和端点', () => {
    const { objects } = layer('Gerber_BottomLayer.GBL');
    const pour = objects[0];
    if (pour?.kind !== 'region') return expect.fail('缺少底层覆铜区域');
    expect(pour.contours).toHaveLength(1);
    // 第 27–249 行共 223 段，其中 76、126、151、202 行重画同一点。
    expect(pour.contours[0]).toHaveLength(219);
    expect(objects.find((o) => o.line === 266)).toMatchObject({
      kind: 'arc',
      clockwise: false,
      start: { x: 5_168_140, y: 9_490_870 },
      center: { x: 6_350_000, y: 10_160_000 },
      end: { x: 7_708_140, y: 10_160_000 },
    });
  });

  it('板框和槽各有 4 段顺时针圆角，半径为 1.016 和 0.762 mm', () => {
    const { objects } = layer('Gerber_BoardOutlineLayer.GKO');
    for (const [id, radius, length] of [
      [10, 1_016_000, 8],
      [11, 762_000, 6],
    ] as const) {
      const strokes = objects
        .filter((o) => o.kind === 'draw' || o.kind === 'arc')
        .filter((o) => o.aperture.id === id);
      expect(strokes).toHaveLength(length);
      expectClosed(strokes);
      const arcs = strokes.filter((o) => o.kind === 'arc');
      expect(arcs).toHaveLength(4);
      for (const arc of arcs) {
        expect(arc).toMatchObject({ clockwise: true, fullCircle: false });
        for (const p of [arc.start, arc.end]) {
          expect(Math.hypot(p.x - arc.center.x, p.y - arc.center.y)).toBe(radius);
        }
      }
    }
  });

  it('阻焊 D12 的 0.8 × 0.9 mm 矩形四角各叠加半径 0.0508 mm 的圆', () => {
    const aperture = layer('Gerber_TopSolderMaskLayer.GTS').apertures.get(12);
    if (aperture?.kind !== 'macro') return expect.fail('缺少 RoundRect 宏');
    expect(aperture.name).toBe('RoundRect');
    const corners = [
      { x: -400_000, y: 450_000 },
      { x: 400_000, y: 450_000 },
      { x: 400_000, y: -450_000 },
      { x: -400_000, y: -450_000 },
    ];
    expect(aperture.primitives).toMatchObject([
      ...corners.map((center) => ({ kind: 'circle', center, diameter: 101_600 })),
      ...corners.map((start, i) => ({
        kind: 'vector',
        start,
        end: corners[(i + 1) % 4],
        width: 101_600,
      })),
      { kind: 'outline', points: [...corners, corners[0]] },
    ]);
    expect(aperture.primitives.every((p) => p.exposure && p.rotation === 0)).toBe(true);
  });

  it('十个文件均在开头、内部及 M02 结束前多次截断', () => {
    for (const [name] of layers) {
      const input = bytes(name);
      const end = input.lastIndexOf('M02*');
      expect(end).toBeGreaterThan(0);
      for (const length of [
        0,
        1,
        Math.floor(end / 3),
        Math.floor(end / 2),
        end - 1,
        end,
        end + 1,
        end + 2,
        end + 3,
      ]) {
        expect(() => parseGerber(input.subarray(0, length), name)).toThrow(ParseError);
      }
    }
  });

  it('固定种子，10 个文件各做 200 次单字节替换，只允许成功或 ParseError', () => {
    let seed = 0x474252;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 0x1_0000_0000) * limit);
    };
    for (const [name] of layers) {
      const input = bytes(name);
      const trials = 200;
      expect(input.length).toBeGreaterThanOrEqual(trials);
      for (let trial = 0; trial < trials; trial++) {
        const changed = new Uint8Array(input);
        // 分段取样，覆盖头、中、尾并保证 2,000 个不同的替换位置。
        const start = Math.floor((trial * input.length) / trials);
        const end = Math.floor(((trial + 1) * input.length) / trials);
        const index = start + random(end - start);
        // 覆盖可打印字符与任意字节，保证每次只改动一个位置且不同于原字节。
        const value = trial % 2 === 0 ? 32 + random(95) : random(256);
        changed[index] = value === input[index] ? value ^ 1 : value;
        try {
          parseGerber(changed, name);
        } catch (error) {
          if (!(error instanceof ParseError)) throw error;
          expect(error.file).toBe(name);
          expect(error.line).toBeGreaterThan(0);
          expect(error.code).toMatch(/\S/);
          expect(error.reason).toMatch(/\p{Script=Han}/u);
        }
      }
    }
  }, 15_000);
});
