import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { area, boundsOf, type Polygon } from '@zeroscrap/core';
import { union } from '../../../packages/core/src/geometry/boolean.ts';
import { pouredPolygons } from '../../../packages/eda/src/expected-geometry.ts';
import {
  parsePolygonPath,
  parsePoured,
  withContourWidth,
} from '../../../packages/eda/src/poured.ts';

describe('4.1.128 实测图元的覆铜单位和方向', () => {
  const snapshot = new URL(
    '../../../runs/spike-eda/2026-12-18T06-59-40/data.json',
    import.meta.url,
  );
  const data = JSON.parse(readFileSync(snapshot, 'utf8')) as {
    poured: unknown;
    pours: { PrimitiveId: string; ComplexPolygon: { polygonSource: unknown } }[];
    freePads: { Layer: number; PadNumber: string; X: number; Y: number }[];
  };
  const fills = parsePoured(data.poured);
  const padCenter = (number: string) => {
    const pad = data.freePads.find((p) => p.Layer === 12 && p.PadNumber === number)!;
    return { x: pad.X * 0.0254, y: pad.Y * 0.0254 };
  };

  it('7 条 10 mil 的辐条分别从 H1-2 与 SL1 焊盘中心出发，Y 向上', () => {
    const spokes = fills.filter((f) => !f.fill);
    expect(spokes).toHaveLength(7);
    for (const spoke of spokes) expect(spoke.lineWidth).toBeCloseTo(0.254, 9);
    const starts = spokes.map((s) => s.paths[0]![0]!);
    for (const [number, count] of [
      ['2', 3],
      ['SL1', 4],
    ] as const) {
      const { x, y } = padCenter(number);
      expect(starts.filter((p) => p.x === x && p.y === y)).toHaveLength(count);
    }
  });

  it('外环相对同次 mil 边框四侧各内缩 4 mil，MH1 的正 180° 弧由左经下方到右', () => {
    const region = fills.find((f) => f.fill)!;
    const border = data.pours.find((p) => p.PrimitiveId === region.pourId)!;
    const frame = boundsOf(parsePolygonPath(border.ComplexPolygon.polygonSource, 'pours'));
    const outer = boundsOf(region.paths[0]!);
    for (const inset of [
      outer.minX - frame.minX,
      frame.maxX - outer.maxX,
      outer.minY - frame.minY,
      frame.maxY - outer.maxY,
    ])
      expect(inset).toBeCloseTo(0.1016, 9);

    const hole = region.paths[3]!;
    const { x, y } = padCenter('MH1');
    expect(hole[0]!.x).toBeLessThan(x);
    expect(hole[0]!.y).toBeCloseTo(y, 9);
    expect(hole[1]!.y).toBeLessThan(y);
    expect(hole.at(-2)!.y).toBeGreaterThan(y);
    expect(hole.some((p) => p.x > x && p.y === y)).toBe(true);
  });
});

describe('轮廓描边宽的推断与尺度自检（合成图元，未连接 EDA）', () => {
  // 边框 X 0–100、Y 0–100 mil。填充以 10 mil 为单位。
  const border = (source: unknown[]) => [
    { PrimitiveId: 'outline', ComplexPolygon: { polygonSource: source } },
  ];
  const frame = border(['R', 0, 100, 100, 100, 0, 0]);
  const fill = (left: number, right: number, lineWidth = 0) =>
    parsePoured([
      {
        PrimitiveType: 'Poured',
        PrimitiveId: 'p1',
        PourPrimitiveId: 'outline',
        Layer: 2,
        PourFills: [
          {
            id: 'f1',
            fill: true,
            lineWidth,
            path: {
              polygonSource: [[left, 0.4, 'L', right, 0.4, right, 9.6, left, 9.6, left, 0.4]],
            },
          },
        ],
      },
    ]);

  it('四侧各内缩 4 mil 得到 8 mil 描边，已有线宽时不覆盖', () => {
    const [inferred] = withContourWidth(fill(0.4, 9.6), frame);
    expect(inferred?.lineWidth).toBeCloseTo(0.2032, 9);
    expect(inferred?.inferredWidth).toBe(true);
    const [given] = withContourWidth(fill(0.4, 9.6, 1), frame);
    expect(given?.lineWidth).toBeCloseTo(0.254, 9);
    expect(given?.inferredWidth).toBeUndefined();
  });

  it('一个边框的铜皮分成几块时，按合起来的外框推断，小块用同一线宽', () => {
    const [outer] = fill(0.4, 9.6);
    const [island] = fill(4, 5);
    const result = withContourWidth([outer!, { ...island!, id: 'island' }], frame);
    for (const { lineWidth } of result) expect(lineWidth).toBeCloseTo(0.2032, 9);
  });

  it('内缩不等、超出边框、远小于边框或没有边框时报错，不猜线宽', () => {
    expect(() => withContourWidth(fill(2, 9.6), frame)).toThrow(/内缩不等/);
    expect(() => withContourWidth(fill(0.4, 11), frame)).toThrow(/超出 pours 边框/);
    expect(() => withContourWidth(fill(4, 5), frame)).toThrow(/远小于 pours 边框/);
    expect(() => withContourWidth(fill(0.4, 9.6), [])).toThrow(/找不到对应的 pours 边框/);
  });
});

describe('4.1.128 覆铜填充（合成图元，未连接 EDA）', () => {
  // 合成的 poured 路径和线宽均以 10 mil 为一单位。板框、挖槽的路径仍用 mil。
  const region = {
    id: 'region',
    fill: true,
    lineWidth: 0,
    path: {
      polygonSource: [
        [0, 0, 'L', 10, 0, 10, 10, 0, 10],
        [2, 2, 'L', 2, 4, 4, 4, 4, 2],
      ],
    },
  };
  const spoke = {
    id: 'spoke',
    fill: false,
    lineWidth: 1,
    path: { polygonSource: [[0, 0, 'L', 5, 0]] },
  };
  const poured = {
    PrimitiveType: 'Poured',
    PrimitiveId: 'p1',
    Layer: 2,
    PourPrimitiveId: 'outline',
    PourFills: [region, spoke],
  };

  function image(fills: (typeof region)[]): Polygon[][] {
    return parsePoured([{ ...poured, PourFills: fills }]).map((fill) =>
      union(pouredPolygons(fill, union)),
    );
  }

  function mm2(polygons: Polygon[]) {
    return polygons.reduce((sum, p) => sum + area(p), 0) / 1e12;
  }

  it('同一填充中反向内环挖洞，同向内环保留铜面，连接线无面积', () => {
    const [outer, hole] = region.path.polygonSource;
    const inner = [2, 2, 'L', 4, 2, 4, 4, 2, 4];
    const make = (paths: (number | string)[][]) => ({ ...region, path: { polygonSource: paths } });
    const [opposite, same, cancel] = image([region, make([outer!, inner]), make([hole!, inner])]);
    expect(opposite![0]!.holes).toHaveLength(1);
    expect(mm2(opposite!)).toBeCloseTo(2.54 ** 2 - 0.508 ** 2, 10);
    expect(same![0]!.holes).toHaveLength(0);
    expect(mm2(same!)).toBeCloseTo(2.54 ** 2, 10);
    expect(cancel).toEqual([]);
  });

  it('相离的正向和反向方形分别保留完整描边', () => {
    const paths = [
      [0, 0, 'L', 10, 0, 10, 10, 0, 10, 0, 0],
      [20, 0, 'L', 20, 10, 30, 10, 30, 0], // TPCB_PolygonSourceArray 隐式闭合
    ];
    const [squares] = image([{ ...region, lineWidth: 1, path: { polygonSource: paths } }]);
    expect(squares).toHaveLength(2);
    for (const square of squares!) {
      expect(area(square) / 1e12).toBeCloseTo(
        2.54 ** 2 + 4 * 2.54 * 0.127 + Math.PI * 0.127 ** 2,
        3,
      );
    }
  });

  it('各子区域的辐条按独立线宽绘制圆头，闭合填充的线宽扩展外框', () => {
    const square = ['R', 0, 10, 10, 10, 0, 0];
    const frame = { ...region, lineWidth: 1, path: { polygonSource: [square] } };
    const [thin, thick, solid, outline] = image([
      spoke,
      { ...spoke, id: 'thick', lineWidth: 2 },
      frame,
      { ...frame, id: 'outline', fill: false },
    ]);
    // 两端各一个半圆。方框外侧按圆角偏置，内部空心的描边再减去内方形。
    const capsule = (diameter: number) => 1.27 * diameter + Math.PI * (diameter / 2) ** 2;
    const rounded = 2.54 ** 2 + 4 * 2.54 * 0.127 + Math.PI * 0.127 ** 2;
    expect(mm2(thin!)).toBeCloseTo(capsule(0.254), 3);
    expect(mm2(thick!)).toBeCloseTo(capsule(0.508), 3);
    expect(mm2(solid!)).toBeCloseTo(rounded, 3);
    expect(mm2(outline!)).toBeCloseTo(rounded - (2.54 - 0.254) ** 2, 3);
  });

  it('保留填充内环方向和开放辐条，层与尺寸来自各自的 EDA 图元', () => {
    const fills = parsePoured([
      poured,
      { ...poured, Layer: 15, PrimitiveId: 'p2', PourPrimitiveId: undefined, PourFills: [spoke] },
    ]);
    expect(fills).toHaveLength(3);
    expect(fills[0]).toMatchObject({
      primitiveId: 'p1',
      id: 'region',
      fill: true,
      layer: 2,
      lineWidth: 0,
    });
    expect(fills[0]?.paths).toEqual([
      [
        { x: 0, y: 0 },
        { x: 2.54, y: 0 },
        { x: 2.54, y: 2.54 },
        { x: 0, y: 2.54 },
      ],
      [
        { x: 0.508, y: 0.508 },
        { x: 0.508, y: 1.016 },
        { x: 1.016, y: 1.016 },
        { x: 1.016, y: 0.508 },
      ],
    ]);
    expect(fills[1]).toMatchObject({
      id: 'spoke',
      fill: false,
      lineWidth: 0.254,
      paths: [
        [
          { x: 0, y: 0 },
          { x: 1.27, y: 0 },
        ],
      ],
    });
    expect(fills[2]).toMatchObject({ primitiveId: 'p2', layer: 15 });
    expect(parsePoured([])).toEqual([]);
  });

  it('空值、用边框代填充、未知图层、错误路径结构或线宽不静默通过', () => {
    const bad = [
      { fill: 'true' },
      { lineWidth: -1 },
      { lineWidth: NaN },
      { id: '' },
      { path: {} },
      { path: { polygonSource: [] } },
      { path: { polygonSource: ['R', 0, 0, 10, 10, 0, 0] } },
      { path: { polygonSource: [[0, 0, 'L', 5, 0, 10, 0]] } },
      { path: spoke.path },
    ];
    for (const value of [
      null,
      {},
      [{ ...poured, PrimitiveType: 'Pour' }],
      [{ ...poured, Layer: 12 }],
      ...bad.map((v) => [{ ...poured, PourFills: [{ ...region, ...v }] }]),
    ]) {
      expect(() => parsePoured(value)).toThrow(/data\.json.*poured/);
    }
  });

  it('左上角矩形和圆形闭合，挖槽圆角保留四个极值', () => {
    const rect = parsePolygonPath(['R', 1050, 700, 60, 300, 0, 30], 'slot');
    const circle = parsePolygonPath(['CIRCLE', 0, 0, 50], 'circle');
    for (const points of [rect, circle]) expect(points.at(-1)).toEqual(points[0]);
    expect(Math.min(...rect.map((p) => p.x))).toBeCloseTo(26.67, 8);
    expect(Math.max(...rect.map((p) => p.x))).toBeCloseTo(28.194, 8);
    expect(Math.min(...rect.map((p) => p.y))).toBeCloseTo(10.16, 8);
    expect(Math.max(...rect.map((p) => p.y))).toBeCloseTo(17.78, 8);
    expect(Math.max(...circle.map((p) => p.x))).toBe(1.27);
    expect(Math.min(...circle.map((p) => p.y))).toBe(-1.27);
  });

  it('ARC 负角为顺时针，CARC 正角为逆时针，离散时保留端点', () => {
    const path = parsePolygonPath([0, 0, 'ARC', -180, 100, 0, 'CARC', 180, 200, 0], 'arc');
    expect(Math.max(...path.map((p) => p.y))).toBeCloseTo(1.27, 3);
    expect(Math.min(...path.map((p) => p.y))).toBeCloseTo(-1.27, 3);
    expect(path).toContainEqual({ x: 2.54, y: 0 });
    expect(path.at(-1)).toEqual({ x: 5.08, y: 0 });
    expect(path[1]!.y).toBeGreaterThan(0);
  });

  it('不接受残缺或未实现的多边形命令', () => {
    for (const source of [
      [0, 0, 'L', 0],
      [0, 0, 'L', 0, 0],
      [0, 0, 'C', 0, 1, 1, 1, 1, 0],
      [0, 0, 'ARC', 0, 0, 1],
      ['R', 0, 0, 20, 20, 1, 0],
      ['R', 0, 0, 20, 20, 0, 11],
      ['CIRCLE', 1, 2, -3],
    ]) {
      expect(() => parsePolygonPath(source, 'bad')).toThrow(/bad/);
    }
  });
});
