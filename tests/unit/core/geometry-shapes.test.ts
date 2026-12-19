import { describe, expect, it } from 'vitest';
import {
  area,
  boundsOf,
  parseExcellon,
  parseGerber,
  pointInPolygon,
  renderDrills,
  renderLayer,
  type Polygon,
  type Ring,
} from '@zeroscrap/core';

const mm = 1_000_000;
const pi = Math.PI;
const encoder = new TextEncoder();
function image(body: string, toleranceNm?: number) {
  const source = '%FSLAX36Y36*%%MOMM*%' + body + 'M02*';
  const fileName = 'geometry.gbr';
  return renderLayer(parseGerber(encoder.encode(source), fileName), { fileName, toleranceNm });
}
function flash(template: string, toleranceNm?: number) {
  return image('%ADD10' + template + '*%D10*X0Y0D03*', toleranceNm);
}
function checkArea(polygons: Polygon[], expected: number) {
  const actual = polygons.reduce((total, p) => total + area(p), 0) / mm ** 2;
  expect(Math.abs(actual / expected - 1)).toBeLessThanOrEqual(0.001);
}

// 从输出反查解析边界。对每条边取端点、弦中点和四分点，坐标以 mm 传入。
function checkEdges(ring: Ring, error: (x: number, y: number) => number, maxNm = 1000) {
  let worst = 0;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length]!;
    expect(Number.isSafeInteger(a.x) && Number.isSafeInteger(a.y)).toBe(true);
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const x = (a.x + t * (b.x - a.x)) / mm,
        y = (a.y + t * (b.y - a.y)) / mm;
      worst = Math.max(worst, Math.abs(error(x, y)) * mm);
    }
  }
  expect(worst).toBeLessThanOrEqual(maxNm);
}

describe('§4.4–5 光圈解析解与弦高', () => {
  it('圆、薄圆环、配置弦高和纳米取整', () => {
    const circle = flash('C,1');
    checkArea(circle, pi / 4);
    checkEdges(circle[0]!.outer, (x, y) => Math.hypot(x, y) - 0.5);
    const ring = flash('C,18X17.8', 125);
    checkArea(ring, pi * (9 ** 2 - 8.9 ** 2));
    expect(ring[0]!.holes).toHaveLength(1);
    checkEdges(ring[0]!.outer, (x, y) => Math.hypot(x, y) - 9, 125);
    checkEdges(ring[0]!.holes[0]!, (x, y) => Math.hypot(x, y) - 8.9, 125);
    expect(ring[0]!.outer.length).toBeGreaterThan(flash('C,18')[0]!.outer.length);
    expect(flash('C,0')).toEqual([]);
    expect(() => flash('C,1', 0)).toThrow(/容差/);
  });

  it('带孔的长圆和矩形，透明孔不擦除先前的图形', () => {
    const oval = flash('O,2X5X.8');
    checkArea(oval, 6 + pi * (1 - 0.4 ** 2));
    checkEdges(oval[0]!.outer, (x, y) => Math.hypot(x, Math.max(0, Math.abs(y) - 1.5)) - 1);
    checkEdges(oval[0]!.holes[0]!, (x, y) => Math.hypot(x, y) - 0.4);
    checkArea(flash('R,4X3X2'), 12 - pi);
    checkArea(image('%ADD10R,1X1*%%ADD11C,6X2*%D10*X0Y0D03*D11*D03*'), 8 * pi + 1);
  });

  it('正六边形的外径、旋转与旧式矩形孔', () => {
    const hex = flash('P,6X6X30X2X1');
    checkArea(hex, (6 * 9 * Math.sin(pi / 3)) / 2 - 2);
    expect(hex[0]!.outer).toHaveLength(6);
    // 六边形各边到原点的距离恒为内切圆半径。
    checkEdges(
      hex[0]!.outer,
      (x, y) =>
        Math.max(Math.abs(x), Math.abs(x / 2) + (Math.abs(y) * Math.sqrt(3)) / 2) -
        (3 * Math.sqrt(3)) / 2,
    );
    expect(boundsOf(hex[0]!.holes[0]!)).toEqual({
      minX: -mm,
      minY: -mm / 2,
      maxX: mm,
      maxY: mm / 2,
    });
  });

  it('两条中心线和四个偏心圆组成圆角矩形', () => {
    const rect = image(
      '%AMBox*21,1,5,4,0,0,0*21,1,6,3,0,0,0*1,1,1,-2.5,1.5*1,1,1,2.5,1.5*1,1,1,-2.5,-1.5*1,1,1,2.5,-1.5*%%ADD10Box*%D10*X0Y0D03*',
    );
    checkArea(rect, 24 - (4 - pi) * 0.5 ** 2);
    checkEdges(
      rect[0]!.outer,
      (x, y) => Math.hypot(Math.max(0, Math.abs(x) - 2.5), Math.max(0, Math.abs(y) - 1.5)) - 0.5,
    );
  });

  it('宏图元先绕原点旋转，向量端面为直角，闭合轮廓和正多边形独立填充', () => {
    const macro = image(
      '%AMShapes*20,1,1,1,0,4,4,90*4,1,3,6,0,8,0,6,2,6,0,0*5,1,4,6,0,2,-90*%%ADD10Shapes*%D10*X0Y0D03*',
    );
    expect(macro).toHaveLength(3);
    checkArea(macro, 5 + 2 + 2);
    for (const [x, y] of [
      [-2, 2.5],
      [6.5, 0.5],
      [0, -6],
    ] as const) {
      expect(macro.some((p) => pointInPolygon({ x: x * mm, y: y * mm }, p))).toBe(true);
    }
  });

  it('热焊盘间隙跟随旋转，摩尔纹中心剩余不足时成实心圆', () => {
    const thermal = image('%AMHeat*7,0,0,6,2,.5,45*%%ADD10Heat*%D10*X0Y0D03*');
    expect(thermal).toHaveLength(4);
    expect(thermal.some((p) => pointInPolygon({ x: mm, y: mm }, p))).toBe(false);
    expect(thermal.some((p) => pointInPolygon({ x: 2 * mm, y: 0 }, p))).toBe(true);
    const rings = image('%AMRings*6,0,0,5,1,1,50,0,0,0*%%ADD10Rings*%D10*X0Y0D03*');
    expect(rings).toHaveLength(2);
    checkArea(rings, pi * (2.5 ** 2 - 1.5 ** 2 + 0.5 ** 2));
    const cross = image('%AMCross*6,0,0,0,0,0,0,.5,2,0*%%ADD10Cross*%D10*X0Y0D03*');
    checkArea(cross, 1.75);
  });
});

describe('§4.7–9 扫掠', () => {
  it.each([
    [5, 0],
    [0, -5],
    [3, 4],
    [-4, 3],
    [0, 0],
  ])('圆光圈到 (%d,%d) 的胶囊', (dx, dy) => {
    const line = image(`%ADD10C,.5*%D10*%LS2*%G01*X0Y0D02*X${dx * mm}Y${dy * mm}D01*`);
    const len = Math.hypot(dx, dy);
    checkArea(line, len + pi / 4);
    checkEdges(line[0]!.outer, (x, y) => {
      const t = len ? Math.min(1, Math.max(0, (x * dx + y * dy) / len ** 2)) : 0;
      return Math.hypot(x - t * dx, y - t * dy) - 0.5;
    });
  });

  it('90° 弧含端帽和外侧弦高，顺逆时针等价', () => {
    const start = '%ADD10C,6*%G75*D10*';
    for (const arc of [
      'X8000000Y0D02*G03X0Y8000000I-8000000J0D01*',
      'X0Y8000000D02*G02X8000000Y0I0J-8000000D01*',
    ]) {
      const result = image(start + arc, 300);
      expect(result).toHaveLength(1);
      checkArea(result, (pi / 2) * 8 * 6 + pi * 9);
      checkEdges(
        result[0]!.outer,
        (x, y) => {
          if (x < 0) return Math.hypot(x, y - 8) - 3;
          if (y < 0) return Math.hypot(x - 8, y) - 3;
          return Math.abs(Math.hypot(x, y) - 8) - 3;
        },
        300,
      );
    }
  });

  it('整圆弧线，笔宽覆盖圆心时无内孔', () => {
    const full = (diameter: number) =>
      image(`%ADD10C,${diameter}*%G75*D10*X3000000Y4000000D02*G02I-3000000J-4000000D01*`);
    const ring = full(2);
    checkArea(ring, 20 * pi);
    checkEdges(ring[0]!.outer, (x, y) => Math.hypot(x, y) - 6);
    checkEdges(ring[0]!.holes[0]!, (x, y) => Math.hypot(x, y) - 4);
    const disk = full(12);
    expect(disk[0]!.holes).toEqual([]);
    checkArea(disk, 121 * pi);
  });

  it('端点半径相差一格，扫掠仍沿圆弧并保留两端', () => {
    const result = image('%ADD10C,1*%G75*D10*X5000000Y0D02*G03X0Y5000001I-5000000J0D01*');
    expect(result).toHaveLength(1);
    checkArea(result, 2.5 * pi + pi / 4);
    checkEdges(result[0]!.outer, (x, y) => {
      if (x < 0) return Math.hypot(x, y - 5.000001) - 0.5;
      if (y < 0) return Math.hypot(x - 5, y) - 0.5;
      return Math.abs(Math.hypot(x, y) - 5) - 0.5;
    });
  });

  it('越界对象报告原文件和出错行，即使同批后续还有合法图形', () => {
    const source = '%ADD10R,2X2*%D10*%LS3000000000*%\nX0Y0D03*\n%LS1*%X1Y1D03*';
    expect(() => image(source)).toThrow(/geometry.gbr:2: .*整数范围/);
  });

  it('§8.2.3 矩形直线取端部光圈的凸包，明确拒绝矩形圆弧', () => {
    const start = '%ADD10R,4X2*%D10*%LR90*%G75*G01*X0Y0D02*';
    const line = image(start + 'X3000000Y4000000D01*');
    checkArea(line, 4 * 2 + 4 * 3 + 2 * 4);
    expect(line[0]!.outer).toHaveLength(6);
    expect(() => image(start + '\nG03X2000000Y0I1000000J0D01*')).toThrow(/geometry.gbr:2: .*矩形/);
  });
});

it('圆孔、G85、直线接半圆的连续铣槽，重复走刀不叠加面积', () => {
  const source = [
    'M48',
    'METRIC',
    'T01C1',
    '%',
    'G05',
    'T1',
    'X0.Y0.',
    'X0.Y0.',
    'X4.Y0.G85X7.Y0.',
    'G00X12.Y-2.',
    'M15',
    'G01X12.Y0.',
    'G02X16.Y0.A2.',
    'M16',
    'M30',
  ].join('\n');
  const holes = renderDrills(parseExcellon(encoder.encode(source), 'holes.DRL'));
  expect(holes).toHaveLength(3);
  checkArea(holes, (3 * pi) / 4 + 3 + 2 + 2 * pi);
  expect(holes.some((p) => pointInPolygon({ x: 14 * mm, y: 2 * mm }, p))).toBe(true);
  expect(holes.some((p) => pointInPolygon({ x: 14 * mm, y: -2 * mm }, p))).toBe(false);
});
