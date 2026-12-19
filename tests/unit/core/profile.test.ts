import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  area,
  boundsOf,
  extractBoardProfile,
  parseGerber,
  ParseError,
  signedArea,
} from '@zeroscrap/core';

const fileName = 'outline.GKO';
const box = 'X0Y0D02*X100D01*Y100D01*X0D01*Y0D01*';

function profile(body: string, decimal = 6) {
  const header = `%FSLAX2${decimal}Y2${decimal}*%%MOMM*%%ADD10C,.01*%%ADD11C,1*%D10*G75*G01*\n`;
  const file = parseGerber(new TextEncoder().encode(header + body + 'M02*'), fileName);
  return extractBoardProfile(file, { fileName });
}

function checkArea(actual: number, expected: number) {
  expect(Math.abs(actual / expected - 1)).toBeLessThanOrEqual(0.001);
}

describe('extractBoardProfile', () => {
  it('空板框没有外轮廓，重复原点的 D01 也不能构成轮廓', () => {
    expect(() => profile('')).toThrow(
      expect.objectContaining({ code: 'PROFILE_NO_OUTER', file: fileName }),
    );
    expect(profile(box + 'X0Y0D01*')).toEqual(profile(box));
    const tiny = profile('X1Y0D02*G03I-1J0D01*').outer;
    expect(tiny.at(-1)).not.toEqual(tiny[0]);
    expect(signedArea(tiny)).toBeGreaterThan(0);
  });

  it('乱序且部分反向的中心线，以包含关系识别先画、线宽更大的圆形挖槽', () => {
    const board = profile(
      'D11*X6000000Y5000000D02*G03I-1000000J0D01*' +
        'D10*G01*X0Y0D02*X10000000D01*' +
        'X0Y10000000D02*X10000000D01*' +
        'X0Y0D02*Y10000000D01*' +
        'X10000000Y10000000D02*Y0D01*',
    );
    expect(board.holes).toHaveLength(1);
    expect(board.outer).toHaveLength(4);
    expect(signedArea(board.outer)).toBe(100e12);
    checkArea(signedArea(board.holes[0]!), -Math.PI * 1e12);
    checkArea(area(board), (100 - Math.PI) * 1e12);
  });

  it('精确匹配优先，余下端点只容许一个文件网格，低分辨率时上限 1 µm', () => {
    const gap = (n: number) => box.replace('Y0D01*', `Y${n}D01*`);
    expect(profile(gap(1)).outer).toHaveLength(4);
    expect(() => profile(gap(2))).toThrow(expect.objectContaining({ code: 'PROFILE_OPEN' }));
    expect(() => profile(gap(1), 2)).toThrow(expect.objectContaining({ code: 'PROFILE_OPEN' }));
    expect(profile('X0Y0D02*X1D01*Y100D01*X0D01*Y0D01*').outer).toHaveLength(4);
  });

  it.each([
    ['没有中心线', 'X0Y0D03*', 'NO_OUTER'],
    ['没有闭合', 'X0Y0D02*X100D01*', 'OPEN'],
    ['单段短线不能自行闭合', 'X0Y0D02*X1D01*', 'OPEN'],
    ['顶点分叉', box + 'X50Y50D01*', 'BRANCH'],
    ['中途分叉', box + 'X50Y50D02*Y0D01*', 'BRANCH'],
    ['容差内有多解', 'X-1Y0D02*Y100D01*X0Y0D02*Y200D01*X1Y0D02*Y300D01*', 'BRANCH'],
    ['交叉', 'X0Y0D02*X100Y100D01*X0D01*X100Y0D01*X0D01*', 'INTERSECTION'],
    ['折返重叠', 'X0Y0D02*X100D01*X50D01*Y50D01*X0Y0D01*', 'INTERSECTION'],
    ['内外轮廓相切', box + 'X0Y50D02*X50Y10D01*Y90D01*X0Y50D01*', 'INTERSECTION'],
    ['内外轮廓相交', box + 'X50Y50D02*X150D01*Y20D01*X50D01*Y50D01*', 'INTERSECTION'],
    [
      '凹形外框的包围盒内还有一块独立板',
      'X0Y0D02*X100D01*Y40D01*X40D01*Y100D01*X0D01*Y0D01*' +
        'X50Y50D02*X90D01*Y90D01*X50D01*Y50D01*',
      'MULTIPLE_OUTERS',
    ],
    [
      '槽内有孤岛',
      box + 'X10Y10D02*X90D01*Y90D01*X10D01*Y10D01*X20Y20D02*X80D01*Y80D01*X20D01*Y20D01*',
      'NESTED',
    ],
  ])('明确报告%s', (_, body, code) => {
    try {
      profile(body);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      expect(error).toMatchObject({ code: 'PROFILE_' + code, file: fileName, line: 2 });
      expect(error.reason).toMatch(/\p{Script=Han}/u);
      return;
    }
    expect.fail('应抛出 PROFILE_' + code);
  });
});

const samples = new URL(
  '../../../runs/spike-eda/2026-12-18T06-07-40/files/gerber/',
  import.meta.url,
);
it('嘉立创 EDA 4.1.128 实测 GKO 板框、挖槽和净面积', () => {
  const name = 'Gerber_BoardOutlineLayer.GKO';
  const file = parseGerber(readFileSync(new URL(name, samples)), name);
  const board = extractBoardProfile(file);
  expect(board.holes).toHaveLength(1);
  expect(boundsOf(board.outer)).toEqual({ minX: 0, minY: 0, maxX: 35_560_000, maxY: 20_320_000 });
  expect(boundsOf(board.holes[0]!)).toEqual({
    minX: 26_670_000,
    minY: 10_160_000,
    maxX: 28_194_000,
    maxY: 17_780_000,
  });
  // 原文件第 21–29、31–37 行。外框四个半径 1.016 mm 的圆角，槽两端半径 0.762 mm。
  const outer = 35.56 * 20.32 - (4 - Math.PI) * 1.016 ** 2;
  const slot = 1.524 * (7.62 - 1.524) + Math.PI * 0.762 ** 2;
  checkArea(signedArea(board.outer) / 1e12, outer);
  checkArea(signedArea(board.holes[0]!) / 1e12, -slot);
  checkArea(area(board) / 1e12, outer - slot);
});
