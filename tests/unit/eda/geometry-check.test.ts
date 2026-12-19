import { describe, expect, it } from 'vitest';
import { area } from '@zeroscrap/core';
import {
  checkHole,
  checkOpening,
  expectedHoles,
  expectedOpenings,
  expectedTracks,
  linePolygon,
  matchPairs,
  matchTracks,
  milToMm,
  toNm,
  type MeasuredOpening,
} from '@zeroscrap/eda';

// 人工构造快照，用独立的尺寸和解析面积检查换算与图元几何。
describe('EDA 单位换算和独立期望几何', () => {
  it('1 mil 为 25400 nm，保留负坐标和亚 mil 精度，拒绝非有限数', () => {
    expect(milToMm(1000)).toBe(25.4);
    expect(toNm({ x: milToMm(-1), y: milToMm(0.1) })).toEqual({ x: -25400, y: 2540 });
    expect(toNm({ x: milToMm(795.908), y: milToMm(574.5585) })).toEqual({
      x: 20216063,
      y: 14593786,
    });
    expect(() => milToMm(NaN)).toThrow();
  });

  const pad = {
    PrimitiveId: 'p1',
    Layer: 12,
    X: 0,
    Y: 100,
    Rotation: 90,
    Pad: ['RECT', 100, 200, 50],
    Hole: ['SLOT', 40, 120],
    HoleOffsetX: 10,
    HoleOffsetY: 0,
    HoleRotation: 90,
    Metallization: true,
    SolderMaskAndPasteMaskExpansion: { topSolderMask: 2, bottomSolderMask: 3 },
  };
  const data = { freePads: [pad], vias: [], components: [{ pins: [pad] }] };
  it('多层焊盘每面一次。按原短边换算圆角半径，旋转后交换外框宽高，阻焊扩展两边', () => {
    for (const layer of [1, 2]) {
      const actual = expectedOpenings(data, layer, 'pads');
      expect(actual).toHaveLength(1);
      expect(actual[0]!.width).toBeCloseTo(5.08);
      expect(actual[0]!.height).toBeCloseTo(2.54);
      expect(actual[0]!.areaMm2).toBeCloseTo(5.08 * 2.54 - (4 - Math.PI) * 0.635 ** 2, 9);
      expect(expectedOpenings(data, layer, 'paste')).toEqual([]);
      expect(expectedOpenings(data, layer, 'solder')[0]!.height).toBeCloseTo(
        layer === 1 ? 2.6416 : 2.6924,
        7,
      );
    }
  });
  it('槽孔相对偏移与方向随焊盘旋转，反向走刀等价，金属化或角度错误会失败', () => {
    const expected = expectedHoles(data)[0]!;
    const hole = { x: 0, y: 2.794, angle: 0, plated: true, diameter: 1.016, slotLength: 3.048 };
    expect(checkHole('槽', expected, hole).status).toBe('通过');
    for (const patch of [
      { plated: null },
      { plated: false },
      { angle: 90 },
      { slotLength: 3 },
      { x: 0.02 },
    ])
      expect(checkHole('槽', expected, { ...hole, ...patch }).status).toBe('不达标');
  });
  it('斜线按实际长度乘线宽，加两端半圆', () => {
    const lines = [
      { Layer: 1, PrimitiveId: 'a', StartX: 0, StartY: 0, EndX: 300, EndY: 400, LineWidth: 20 },
    ];
    const line = expectedTracks({ lines }, 1)[0]!;
    expect(expectedTracks({ lines }, 2)).toEqual([]);
    expect(area(linePolygon(line)) / 1e12).toBeCloseTo(12.7 * 0.508 + Math.PI * 0.254 ** 2, 3);
  });
});

describe('双向一对一匹配', () => {
  it('按下标保留重项，缺失和多余不能互抵', () => {
    const equal = (e: number, a: number) => (e === a ? 0 : Infinity);
    expect(matchPairs([1, 2, 2], [2, 1, 1], equal)).toEqual({
      pairs: [
        [1, 1],
        [2, 2],
      ],
      missing: [2],
      extra: [1],
    });
  });
  it('重排已匹配项可让第三项取得唯一候选', () => {
    const edges = [[0, 1], [1, 2], [0]];
    const result = matchPairs([0, 1, 2], [0, 1, 2], (i, j) =>
      edges[i]!.includes(j) ? j : Infinity,
    );
    expect(result.pairs).toEqual([
      [0, 1],
      [1, 2],
      [2, 0],
    ]);
  });
  it('线段可反向，同端点不同宽、同宽不同端点都留在剩余对象中', () => {
    const start = { x: 0, y: 1 },
      end = { x: 2, y: 3 };
    const line = { start, end, width: 0.2 };
    const result = matchTracks(
      'GTL',
      [line],
      [
        { ...line, index: 0, width: 0.204 },
        { ...line, index: 1, end: { x: 2, y: 3.1 } },
        { ...line, index: 2, start: end, end: start },
      ],
    );
    expect([...result.matched]).toEqual([2]);
    expect(result.extra.map((o) => o.index)).toEqual([0, 1]);
  });
  it('焊盘中心采用欧氏距离，含 0.01 mm 边界，单独核对面积与闪光点', () => {
    const expected = { x: 1, y: 2, width: 1, height: 1, areaMm2: 1 };
    const actual: MeasuredOpening = { ...expected, x: 1.006, y: 2.008, line: 1, kind: 'flash' };
    expect(checkOpening('GTL', 'pads', expected, actual, true).status).toBe('通过');
    for (const patch of [{ y: 2.008001 }, { areaMm2: 0.99 }, { flash: { x: 1.02, y: 2 } }]) {
      expect(checkOpening('GTL', 'pads', expected, { ...actual, ...patch }, true).status).toBe(
        '不达标',
      );
    }
  });
});
