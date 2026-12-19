import { describe, expect, it } from 'vitest';

import { parseGerber, ParseError } from '@zeroscrap/core';

const file = 'curves.gbr';
const header = '%MOMM*%%FSLAX36Y36*%%ADD10C,0.1*%D10*';
function parse(body: string, prefix = header) {
  return parseGerber(new TextEncoder().encode(`${prefix}\r\n${body}\r\nM02*`), file);
}

function expectError(body: string, code: string) {
  try {
    parse(body);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error).toMatchObject({ file, line: 3, code: `GERBER_${code}` });
    expect(error.reason).toMatch(/[\u4e00-\u9fff]/);
    return;
  }
  expect.fail('应拒绝无效的圆弧或轮廓');
}

describe('Gerber §4.7.2、§8.1.10 圆弧', () => {
  // 圆心在原点，从 (3,4) μm 起每段转 90°，四组 I/J 符号各不相同。
  it.each([
    ['G74', 'G02'],
    ['G74', 'G03'],
    ['G75', 'G02'],
    ['G75', 'G03'],
  ])('%s %s 依次经过四个象限', (quadrant, plot) => {
    const clockwise = plot === 'G02';
    const points = [
      [3000, 4000],
      [-4000, 3000],
      [-3000, -4000],
      [4000, -3000],
      [3000, 4000],
    ] as const;
    const ordered = clockwise ? [...points].reverse() : points;
    const offset = (n: number) => (quadrant === 'G74' ? Math.abs(n) : -n);
    let body = `${quadrant}*${plot}*X3000Y4000D02*`;
    for (let k = 1; k < ordered.length; ++k) {
      const [sx, sy] = ordered[k - 1]!;
      const [ex, ey] = ordered[k]!;
      body += `\nX${ex}Y${ey}I${offset(sx)}J${offset(sy)}D01*`;
    }
    const result = parse(body);
    expect(result.objects).toHaveLength(4);
    for (const [k, arc] of result.objects.entries()) {
      expect(arc).toMatchObject({
        kind: 'arc',
        line: k + 3,
        clockwise,
        fullCircle: false,
        start: { x: ordered[k]![0], y: ordered[k]![1] },
        end: { x: ordered[k + 1]![0], y: ordered[k + 1]![1] },
        center: { x: 0, y: 0 },
      });
    }
    if (quadrant === 'G74')
      expect(result.warnings.some((w) => w.reason.includes('G74'))).toBe(true);
  });

  it('G74 遇多个方向和角度均合规的候选时取半径差最小者', () => {
    const result = parse('G74*G03*X0Y0D02*X1Y1I4J5D01*');
    expect(result.objects[0]).toMatchObject({ center: { x: -4, y: 5 } });
  });

  it('G74 英制 90° 弧不因整纳米量化偏差被误判为钝角', () => {
    const result = parse('G74*G03*X101Y2D02*X0Y101I100J1D01*', header.replace('MOMM', 'MOIN'));
    expect(result.objects[0]).toMatchObject({
      start: { x: 2565, y: 51 },
      end: { x: 0, y: 2565 },
      // 圆心的两个分量都是一格（25.4 nm），在文件网格上选圆心后才取整。
      center: { x: 25, y: 25 },
    });
  });

  it('G75 英寸起点与偏移相加后才量化圆心', () => {
    const result = parse('G75*G02*X1Y1D02*I1J1D01*', header.replace('MOMM', 'MOIN'));
    expect(result.objects[0]).toMatchObject({
      start: { x: 25, y: 25 },
      center: { x: 51, y: 51 },
      fullCircle: true,
    });
  });

  it('同端点的 G74 是零度弧，切换 G75 后为整圆，可省略 X、Y', () => {
    const result = parse('G74*G02*X10Y20D02*I50J0D01*G75*I-50J0D01*');
    expect(result.objects).toMatchObject([
      { kind: 'arc', fullCircle: false, start: { x: 10, y: 20 }, end: { x: 10, y: 20 } },
      { kind: 'arc', fullCircle: true, center: { x: -40, y: 20 }, clockwise: true },
    ]);
  });

  it('G75 保留小偏差弧的两个端点及指定圆心，容差随 FS 分辨率变化', () => {
    const result = parse(
      'G75*G03*X5000Y0D02*X0Y5001I-5000J0D01*',
      header.replace('X36Y36', 'X35Y35'),
    );
    expect(result.objects[0]).toMatchObject({
      start: { x: 50_000, y: 0 },
      end: { x: 0, y: 50_010 },
      center: { x: 0, y: 0 },
    });
    expectError('G75*G03*X50000Y0D02*\nX0Y50010I-50000J0D01*', 'ARC_RADIUS');
  });

  it('半径差的上限是坐标取整的最大误差 2√2 格', () => {
    // 起点半径 5000，终点半径 √(3000² + 4003²) ≈ 5002.4。
    parse('G75*G03*X5000Y0D02*\nX3000Y4003I-5000J0D01*');
    expectError('G75*G03*X5000Y0D02*\nX3000Y4004I-5000J0D01*', 'ARC_RADIUS');
  });

  it.each([
    ['G74 负距离', 'G74*G03*X100Y0D02*\nX0Y100I-100J0D01*', 'ARC_OFFSET'],
    ['G74 半圆', 'G74*G03*X100Y0D02*\nX-100I100J0D01*', 'ARC_CENTER'],
    ['G74 半径差过大', 'G74*G03*X100Y0D02*\nX0Y60I100J0D01*', 'ARC_RADIUS'],
    ['G75 零半径', 'G75*G02*X0Y0D02*\nI0J0D01*', 'ARC_CENTER'],
    ['G75 终点和圆心重合', 'G75*G02*X0Y0D02*\nX1I1J0D01*', 'ARC_CENTER'],
    ['G75 圆心在弦的延长线上', 'G75*G02*X0Y0D02*\nX1I500J0D01*', 'ARC_CENTER'],
  ])('%s', (_, body, code) => expectError(body, code));
});

describe('Gerber §4.10.2–3 区域轮廓', () => {
  it('各轮廓独立闭合，单段整圆和弧加弦围成的半圆都有面积', () => {
    const { objects } = parse(
      'G75*G36*X0Y0D02*G02*I20J0D01*X50Y0D02*G03*X100I25J0D01*G01*X50D01*G37*',
    );
    expect(objects).toMatchObject([
      {
        kind: 'region',
        contours: [
          [{ kind: 'arc', fullCircle: true, clockwise: true }],
          [{ kind: 'arc', fullCircle: false, clockwise: false }, { kind: 'draw' }],
        ],
      },
    ]);
  });

  it('切入线末端允许整圆，重合的往返线成对保留', () => {
    const { objects } = parse(
      'G75*G36*X0Y0D02*G01*X100D01*Y100D01*X50D01*Y80D01*G02*I0J-10D01*G01*Y100D01*X0D01*Y0D01*G37*',
    );
    const region = objects[0];
    if (region?.kind !== 'region') return expect.fail('应保留区域');
    expect(region.contours[0]).toHaveLength(8);
    expect(region.contours[0]?.[4]).toMatchObject({
      kind: 'arc',
      fullCircle: true,
      center: { x: 50, y: 70 },
    });
  });

  it('大坐标平移不影响极小三角形的非零面积判断', () => {
    const result = parse(
      'G36*X900000000Y900000000D02*G01*X900000001D01*Y900000001D01*X900000000Y900000000D01*G37*',
    );
    expect(result.objects[0]).toMatchObject({ kind: 'region' });
  });

  it.each([
    ['空轮廓', 'G36*X0Y0D02*\nG37*', 'EMPTY_CONTOUR'],
    ['G37 不自动补闭合线', 'G36*X0Y0D02*G01*X10D01*Y10D01*\nG37*', 'OPEN_CONTOUR'],
    ['D02 前一轮廓未闭合', 'G36*X0Y0D02*G01*X10D01*\nX0D02*G37*', 'OPEN_CONTOUR'],
    ['共线围成零面积', 'G36*X0Y0D02*G01*X30D01*X10D01*X0D01*\nG37*', 'ZERO_AREA'],
    ['沿圆弧原路折返', 'G75*G36*X0Y0D02*G03*X20I10J0D01*G02*X0I-10J0D01*\nG37*', 'ZERO_AREA'],
    [
      '半圆拆为两段折返',
      'G75*G36*X0Y0D02*G03*X20I10J0D01*G02*X10Y-10I-10J0D01*X0Y0I0J10D01*\nG37*',
      'ZERO_AREA',
    ],
    [
      '整圆不在切入线末端',
      'G75*G36*X0Y0D02*G03*I5J0D01*G01*X20D01*Y20D01*X0Y0D01*\nG37*',
      'CONTOUR_CIRCLE',
    ],
  ])('%s', (_, body, code) => expectError(body, code));
});
