import { describe, expect, it } from 'vitest';
import {
  area,
  boundsOf,
  distanceToPolygon,
  indexIslands,
  loadPackage,
  parseGerber,
  pointInPolygon,
  pointInRing,
  renderHtmlReport,
  renderLayer,
  runChecks,
  signedArea,
  splitIslands,
  type Polygon,
} from '@zeroscrap/core';
import { filesOf, referenceOf, sample } from './check/board.ts';

function layer(body: string) {
  return parseGerber(new TextEncoder().encode('%FSLAX36Y36*%%MOMM*%' + body + 'M02*'), 'test.gbr');
}

function region(...paths: [number, number][][]) {
  return renderLayer(
    layer(
      'G01*G36*' +
        paths
          .map((points) =>
            points.map(([x, y], i) => `X${x * 100}Y${y * 100}D0${i ? 1 : 2}*`).join(''),
          )
          .join('') +
        'G37*',
    ),
  );
}

describe('§4.10 区域', () => {
  function pour(extra: number, dx = 0) {
    const x = -14110630 + dx,
      h = -19923940 + dx,
      y = 2317980;
    const path = [
      [x, y],
      [h, y],
      ...(extra ? [[h + extra, y]] : []),
      [h, y - 1e6],
      [h - 1e6, y - 1e6],
      [h - 1e6, y + 1e6],
      [h, y + 1e6],
      [h, y],
      [x, y],
      [x, y + 2e6],
      [x - 10e6, y + 2e6],
      [x - 10e6, y - 2e6],
      [x, y - 2e6],
      [x, y],
    ];
    return 'G01*G36*\n' + path.map(([a, b], i) => `X${a}Y${b}D0${i ? 1 : 2}*`).join('\n') + 'G37*';
  }

  it('切入线端头重叠 90 nm 时保留孔的实际面积，正常切入无警告', () => {
    for (const extra of [0, 90]) {
      const warnings: string[] = [];
      const image = renderLayer(layer(pour(extra)), { fileName: 'inner.G1', warnings });
      expect(image).toHaveLength(1);
      expect(image[0]!.holes).toHaveLength(1);
      expect(area(image[0]!)).toBe(38e12 - (extra * 1e6) / 2);
      if (extra) expect(warnings).toEqual([expect.stringMatching(/^inner\.G1:3 .*非零填充/)]);
      else expect(warnings).toEqual([]);
    }
  });

  it('报告包含内层文件名、轮廓起始行和填充警告', () => {
    const board = sample(4);
    const files = filesOf(board);
    files.find((f) => f.name === 'inner.G1')!.bytes = new TextEncoder().encode(
      '%FSLAX36Y36*%%MOMM*%' + pour(90, 25e6) + 'M02*',
    );
    const pack = loadPackage(files);
    const outcome = runChecks({ package: pack, reference: referenceOf(board) });
    const html = renderHtmlReport({ title: '内层', meta: [], outcome, package: pack });
    expect(html).toMatch(/inner\.G1:3 [^<]*0\.003 mm[^<]*非零填充/);
  });

  it('双绕薄片宽 3000 nm 取非零图像，超过 1 nm 或明显重叠仍报原错', () => {
    function double(w: number) {
      const loop = `X1000000Y0D01*X1000000Y${w}D01*X0Y${w}D01*X0Y0D01*`;
      return layer('G01*G36*X0Y0D02*' + loop + loop + 'G37*');
    }
    const warnings: string[] = [];
    expect(renderLayer(double(3000), { warnings }).map(area)).toEqual([3e9]);
    expect(warnings).toHaveLength(1);
    for (const width of [3001, 500000]) {
      expect(() => renderLayer(double(width), { warnings })).toThrow(/区域轮廓重叠/);
    }
    expect(warnings).toHaveLength(1);
  });

  const box: [number, number][] = [
    [0, 5],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
    [0, 5],
  ];
  it('独立轮廓相交、嵌套按并集成像，不根据方向挖孔', () => {
    const result = region(
      box,
      [
        [1, 1],
        [9, 1],
        [9, 9],
        [1, 9],
        [1, 1],
      ],
      [
        [9, 2],
        [12, 2],
        [12, 4],
        [9, 4],
        [9, 2],
      ],
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.holes).toEqual([]);
    expect(area(result[0]!)).toBe(104 * 100 ** 2);
  });

  it('重合直切线能形成一个孔，也能连接两个不相交的实体', () => {
    const inside = region([...box, [2, 5], [5, 2], [8, 5], [5, 8], [2, 5], [0, 5]]);
    expect(inside).toHaveLength(1);
    expect(inside[0]!.holes).toHaveLength(1);
    expect(area(inside[0]!)).toBe(82 * 100 ** 2);
    const outside = region([...box, [-2, 5], [-5, 2], [-8, 5], [-5, 8], [-2, 5], [0, 5]]);
    expect(outside.map(area).sort((a, b) => a - b)).toEqual([18 * 100 ** 2, 100 * 100 ** 2]);
  });

  it('切入线末端的整圆是孔，AB 旋转区域和切入线时只旋转一次', () => {
    const circle =
      'G75*G01*G36*X0Y3000000D02*Y6000000D01*X6000000D01*Y0D01*X0D01*Y3000000D01*X2000000D01*G03I1000000J0D01*G01X0D01*G37*';
    const img = renderLayer(layer('%ABD10*%' + circle + '%AB*%D10*%LR45*%X0Y0D03*'));
    expect(img[0]!.holes).toHaveLength(1);
    expect(pointInPolygon({ x: 0, y: 4242641 }, img[0]!)).toBe(false);
    expect(pointInPolygon({ x: 0, y: 1000000 }, img[0]!)).toBe(true);
    expect(Math.abs(area(img[0]!) / 1e12 - (36 - Math.PI))).toBeLessThan(0.003);
  });

  it('拒绝交叉、自接触、部分重合、斜切入和孔同向', () => {
    expect(() =>
      region([
        [0, 0],
        [8, 8],
        [0, 8],
        [4, 0],
        [0, 0],
      ]),
    ).toThrow(/自交/);
    expect(() => region([...box, [-3, 3], [-3, 7], [0, 5]])).toThrow(/自接触/);
    expect(() =>
      region([
        [0, 0],
        [6, 0],
        [4, 0],
        [4, 3],
        [0, 3],
        [0, 0],
      ]),
    ).toThrow(/重叠/);
    expect(() => region([...box, [2, 6], [5, 2], [8, 6], [5, 8], [2, 6], [0, 5]])).toThrow(/水平/);
    expect(() => region([...box, [2, 5], [5, 8], [8, 5], [5, 2], [2, 5], [0, 5]])).toThrow(/绕向/);
    expect(() => region([...box, [2, 5], [0, 5]])).toThrow(/接续/);
  });
});

function rect(x: number, y: number, w = 100, h = 100): Polygon {
  return {
    outer: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    holes: [],
  };
}

describe('铜岛和度量', () => {
  const donut = {
    outer: rect(0, 0, 600, 600).outer,
    holes: [rect(100, 100, 400, 400).outer.reverse()],
  };
  it('岛中洞、洞中岛，按几何位置稳定编号，保存净面积、方向与外接框', () => {
    const inputs = [rect(200, 200), donut, rect(-500, 200)];
    const islands = splitIslands(inputs);
    expect(islands).toEqual(splitIslands(inputs.toReversed()));
    expect(islands.map((i) => [i.id, i.areaNm2, i.holes.length])).toEqual([
      [1, 10000, 0],
      [2, 200000, 1],
      [3, 10000, 0],
    ]);
    expect(islands[1]!.bounds).toEqual({ minX: 0, minY: 0, maxX: 600, maxY: 600 });
    expect(signedArea(islands[1]!.outer)).toBeGreaterThan(0);
    expect(signedArea(islands[1]!.holes[0]!)).toBeLessThan(0);
  });
  it('交叠、共享边都合并，仅一点接触时分岛', () => {
    expect(splitIslands([rect(0, 0), rect(50, 0)]).map((i) => i.areaNm2)).toEqual([15000]);
    expect(splitIslands([rect(0, 0), rect(100, 20)]).map((i) => i.areaNm2)).toEqual([20000]);
    expect(splitIslands([rect(0, 0), rect(100, 100)])).toHaveLength(2);
    expect(splitIslands([rect(0, 0), rect(-100, 100)])).toHaveLength(2);
    expect(splitIslands([rect(0, 0), rect(101, 0)])).toHaveLength(2);
    expect(splitIslands([])).toEqual([]);
  });

  it('孔内、外部、内部和边界的点与距离，远离原点的小图形仍能精确计量', () => {
    expect(pointInRing({ x: 0, y: 0 }, donut.outer)).toBe('boundary');
    expect(pointInPolygon({ x: 100, y: 200 }, donut)).toBe(true);
    expect(pointInPolygon({ x: 200, y: 200 }, donut)).toBe(false);
    expect(distanceToPolygon({ x: 300, y: 300 }, donut)).toBe(200);
    expect(distanceToPolygon({ x: 50, y: 50 }, donut)).toBe(0);
    expect(distanceToPolygon({ x: 603, y: 604 }, donut)).toBe(5);
    expect(distanceToPolygon({ x: 250, y: 620 }, donut)).toBe(20);
    const far = rect(1e14, -1e14, 32, 5);
    expect(area(far)).toBe(160);
    expect(boundsOf(far.outer).maxX).toBe(1e14 + 32);
    expect(() => splitIslands([rect(Number.MAX_SAFE_INTEGER, 0)])).toThrow(/整数范围/);
    expect(() => splitIslands([rect(1.25, 0)])).toThrow(/整数范围/);
  });

  it('静态 R 树跨分块查询，包含恰好相接的边界，候选与穷举一致', () => {
    const islands = splitIslands(
      Array.from({ length: 576 }, (_, i) => rect((i % 24) * 200, Math.floor(i / 24) * 200)),
    );
    expect(islands).toHaveLength(576);
    const search = indexIslands(islands);
    for (const i of [0, 13, 23]) {
      const box = { minX: i * 200 + 100, minY: 300, maxX: i * 200 + 600, maxY: 3300 };
      const expected = islands.filter(
        ({ bounds: b }) =>
          b.maxX >= box.minX && b.minX <= box.maxX && b.maxY >= box.minY && b.minY <= box.maxY,
      );
      expect(search(box).sort((a, b) => a.id - b.id)).toEqual(expected);
    }
  });
});

it('一万个圆焊盘和走线对象合成五十条独立铜带', () => {
  const program = Array.from({ length: 5000 }, (_, i) => {
    const x = (i % 100) * 1_000_000,
      y = Math.floor(i / 100) * 1_000_000;
    return `X${x}Y${y}D03*X${x + 750000}D01*`;
  });
  const file = layer('%ADD10C,.4*%D10*G01*' + program.join(''));
  expect(file.objects).toHaveLength(10000);
  const start = performance.now();
  const polygons = renderLayer(file);
  const ms = performance.now() - start;
  console.log(`renderLayer 10000 对象耗时 ${ms.toFixed(2)} ms`);
  expect(polygons).toHaveLength(50);
  expect(ms).toBeLessThan(15000);
}, 20000);
