import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  area,
  boundsOf,
  extractBoardProfile,
  parseGerber,
  pointInPolygon,
  renderLayer,
  splitIslands,
  type Polygon,
} from '@zeroscrap/core';
import { difference, intersection, union } from '../../../packages/core/src/geometry/boolean.ts';

const mm = 1_000_000;
const point = (x: number, y: number) => ({ x: Math.round(x * mm), y: Math.round(y * mm) });
const contains = (image: Polygon[], x: number, y: number) =>
  image.some((p) => pointInPolygon(point(x, y), p));
const totalArea = (image: Polygon[]) => image.reduce((sum, p) => sum + area(p), 0);

function render(body: string) {
  const source = '%FSLAX26Y26*%%MOMM*%' + body + 'M02*';
  return renderLayer(parseGerber(new TextEncoder().encode(source), 'layer.gbr'));
}

describe('Gerber 分层成像与绘图顺序', () => {
  it('§4.9 挖去内方块后，后画的焊盘在空白区恢复铜', () => {
    const image = render(
      '%ADD10R,8X8*%%ADD11R,6X6*%%ADD12R,2X2*%' + 'D10*X0Y0D03*%LPC*%D11*D03*%LPD*%D12*D03*',
    );
    expect(totalArea(image)).toBe((64 - 36 + 4) * mm ** 2);
    expect([0, 2, 3.5, 5].map((x) => contains(image, x, 0))).toEqual([true, false, true, false]);
  });

  it('§4.5 宏曝光关只擦除本宏中已画的部分，保留底下的铜和宏中随后补画的铜', () => {
    const image = render(
      '%AMWindow*21,1,6,4,0,0,0*21,0,4,2,0,0,0*21,1,.5,.5,1,0,0*%' +
        '%ADD10R,1X6*%%ADD11Window*%D10*X0Y0D03*D11*D03*',
    );
    // 先有 1×6 的竖条。宏外框与竖条重叠 2 mm²，补画的方块与竖条分离。
    expect(totalArea(image)).toBe((6 + 24 - 8 - 2 + 0.25) * mm ** 2);
    expect([0, -1, 1, 2.5].map((x) => contains(image, x, 0))).toEqual([true, false, true, true]);
  });

  it('§4.4.6 在 clear 极性下闪光带孔光圈时，孔内的铜保持不变', () => {
    const image = render('%ADD10R,10X10*%%ADD11R,8X8X4X4*%D10*X0Y0D03*%LPC*%D11*D03*');
    expect(totalArea(image)).toBe((100 - 64 + 16) * mm ** 2);
    expect([0, 3, 4.5].map((x) => contains(image, x, 0))).toEqual([true, false, true]);
  });

  it('§4.9 偏心 L 形先镜像 X，再逆时针旋转和缩放，最后平移到闪光点', () => {
    const image = render(
      '%AMCorner*21,1,3,1,2.5,1.5,0*21,1,1,2,1.5,3,0*%%ADD10Corner*%' +
        'D10*%LS2*%%LR90*%%LMX*%X10000000Y20000000D03*',
    );
    // (x,y) → (10−2y,20−2x)，与下发变换命令的先后次序无关。
    expect(image).toHaveLength(1);
    expect(boundsOf(image[0]!.outer)).toEqual({
      minX: 2 * mm,
      minY: 12 * mm,
      maxX: 8 * mm,
      maxY: 18 * mm,
    });
    expect(totalArea(image)).toBe(20 * mm ** 2);
    expect(contains(image, 3, 17)).toBe(true);
    expect(contains(image, 7, 13)).toBe(true);
    expect(contains(image, 3, 13)).toBe(false);
  });

  const squares = '%ADD10R,12X12*%%ADD11R,4X4*%%ADD12R,2X2*%';
  const block = '%ABD21*%D11*X0Y0D03*%LPC*%D12*D03*%AB*%';

  it('§4.11 AB 内的 clear 能擦除块外的底铜', () => {
    const image = render(squares + block + '%LPD*%D10*X0Y0D03*D21*D03*');
    expect(totalArea(image)).toBe((144 - 4) * mm ** 2);
    expect(contains(image, 0, 0)).toBe(false);
    expect(contains(image, 3, 0)).toBe(true);
  });

  it('§4.11 嵌套 AB 内反转极性，外层把内部位移一起旋转和缩放', () => {
    // D21 以 clear 闪光，先擦后补。块内 (1,0) 经外层变换后位于 (1,2)。
    const image = render(
      squares +
        '%ABD20*%' +
        block +
        '%LPC*%D21*X1000000Y0D03*%AB*%' +
        '%LPD*%D10*X1000000Y2000000D03*D20*%LR90*%%LS2*%X1000000Y0D03*',
    );
    expect(totalArea(image)).toBe((144 - 64 + 16) * mm ** 2);
    expect([1, 4, 6].map((x) => contains(image, x, 2))).toEqual([true, false, true]);
  });

  it('§4.12 SR 的 clear 影响块外的铜，重叠的副本按先 Y 后 X 的次序覆盖', () => {
    const image = render(
      '%ADD10R,1X1*%D10*X3000000Y-3000000D03*%SRX2Y2I3J3*%' +
        'X0Y0D03*%LPC*%X3000000Y-3000000D03*X-3000000Y3000000D03*%SR*%',
    );
    // (0,3) 和 (3,0) 互相擦除对方，后绘制的 (3,0) 应保留。
    expect(totalArea(image)).toBe(3 * mm ** 2);
    expect(contains(image, 3, -3)).toBe(false);
    expect(contains(image, 0, 3)).toBe(false);
    expect(contains(image, 3, 0)).toBe(true);
    expect(contains(image, 0, 0)).toBe(true);
    expect(contains(image, 3, 3)).toBe(true);
  });
});

it('固定种子，连续同极性批处理与逐对象串行布尔的面积及覆盖区域一致', () => {
  let seed = 0x80b5;
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  }
  // 矩形与 45° 菱形的顶点落在 1/4 mm 网格上，交点必在 1/8 mm 网格上，
  // 串行与批量求交均无亚纳米舍入差异，可要求面积完全一致。
  for (let trial = 0; trial < 16; trial++) {
    let body = '%ADD10R,3X2*%%ADD11P,4X4*%';
    let serial: Polygon[] = [];
    for (let i = 0; i < 24; i++) {
      const x = (random(33) - 16) / 4;
      const y = (random(33) - 16) / 4;
      const scale = random(3) + 1;
      const add = random(5) < 3;
      const diamond = random(2) === 1;
      body += `%LP${add ? 'D' : 'C'}*%%LS${scale}*%D${diamond ? 11 : 10}*X${x * mm}Y${y * mm}D03*`;
      const dx = 1.5 * scale;
      const dy = scale;
      const r = 2 * scale;
      const shape = {
        outer: diamond
          ? [point(x + r, y), point(x, y + r), point(x - r, y), point(x, y - r)]
          : [
              point(x - dx, y - dy),
              point(x + dx, y - dy),
              point(x + dx, y + dy),
              point(x - dx, y + dy),
            ],
        holes: [],
      };
      serial = add ? union([...serial, shape]) : difference(serial, [shape]);
    }
    const batch = render(body);
    expect(totalArea(batch), `第 ${trial} 组`).toBe(totalArea(serial));
    expect(totalArea(intersection(batch, serial)), `第 ${trial} 组交集`).toBe(totalArea(serial));
  }
});

const samples = new URL(
  '../../../runs/spike-eda/2026-12-18T06-07-40/files/gerber/',
  import.meta.url,
);
const sample = (name: string) => parseGerber(readFileSync(new URL(name, samples)), name);

describe('嘉立创 EDA 4.1.128 实测导出', () => {
  it('顶层共 5 岛，SL1 独立成岛', () => {
    const islands = splitIslands(renderLayer(sample('Gerber_TopLayer.GTL')));
    expect(islands.length).toBe(5);
  });

  it('按 GTL 实际走线核对顶层所有焊盘和过孔的归属', () => {
    const islands = splitIslands(renderLayer(sample('Gerber_TopLayer.GTL')));
    function islandAt(x: number, y: number) {
      const matches = islands.filter((p) => pointInPolygon(point(x, y), p));
      expect(matches.length, `(${x},${y})`).toBe(1);
      return matches[0]!.id;
    }
    // GTL 第 54–76 行给出走线。名称来自同次导出的 IPC-D-356A。
    const vcc = islandAt(3.81, 10.16); // H1-1
    expect(islandAt(13.21664, 13.97)).toBe(vcc); // R1-1
    expect(islandAt(13.26998, 6.35)).toBe(vcc); // C1-1
    const gnd = islandAt(6.35, 10.16); // H1-2
    expect(islandAt(14.67002, 6.35)).toBe(gnd); // C1-2
    expect(islandAt(20.83999, 13.96995)).toBe(gnd); // LED1-2
    expect(islandAt(20.21606, 14.59379)).toBe(gnd); // 过孔
    const led = islandAt(14.72336, 13.97); // R1-2
    expect(islandAt(22.34011, 13.96995)).toBe(led); // LED1-1
    const mh1 = islandAt(31.75, 3.81);
    // GTL 第 31 行 D11 闪光点，连至过孔的走线只出现在 GBL。
    const sl1 = islandAt(31.75, 15.24);
    const anchors = [vcc, gnd, led, mh1, sl1];
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  it('底层覆铜覆盖槽的两侧，与 GKO 整个挖槽无面积交集', () => {
    const bottom = renderLayer(sample('Gerber_BottomLayer.GBL'));
    const board = extractBoardProfile(sample('Gerber_BoardOutlineLayer.GKO'));
    expect(board.holes).toHaveLength(1);
    const slot = { outer: board.holes[0]!.toReversed(), holes: [] };
    expect(contains(bottom, 26, 13)).toBe(true);
    expect(contains(bottom, 29, 13)).toBe(true);
    expect(intersection(bottom, [slot])).toEqual([]);
  });
});
