import { describe, expect, it } from 'vitest';

import { bridgedNets, isClean, planFaults, removeHoles, verdictOf } from '@zeroscrap/bench';

/** 合成的图元快照（单位 mil），字段与 export-production 一致，未连接 EDA。 */
function snapshot() {
  const line = (Net: string, Layer: number, [StartX, StartY, EndX, EndY]: number[]) => ({
    Net,
    Layer,
    StartX,
    StartY,
    EndX,
    EndY,
    LineWidth: 10,
  });
  const pad = (Net: string, X: number, Y: number) => ({
    Net,
    X,
    Y,
    Layer: 1,
    Pad: ['RECT', 40, 40, 0],
  });
  const rows = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map((net, i) => ({ net, y: -100 * i }));
  return {
    stackup: {
      layers: [
        { kind: 'copper', layerId: 1 },
        { kind: 'copper', layerId: 2 },
      ],
    },
    arcs: [],
    pours: [{ Net: 'GND' }],
    // 每个网络：左焊盘 → 顶层走线 → 过孔 → 底层 → 过孔 → 右焊盘；S6 另有一条并联的回路。
    freePads: rows.flatMap(({ net, y }) => [pad(net, 0, y), pad(net, 1000, y)]),
    vias: rows.flatMap(({ net, y }) =>
      [400, 600].map((X) => ({ Net: net, X, Y: y, Diameter: 24 })),
    ),
    lines: [
      ...rows.flatMap(({ net, y }) => [
        line(net, 1, [0, y, 400, y]),
        line(net, 2, [400, y, 600, y]),
        line(net, 1, [600, y, 1000, y]),
      ]),
      line('S6', 1, [0, -500, 0, -550]),
      line('S6', 1, [0, -550, 1000, -550]),
      line('S6', 1, [1000, -550, 1000, -500]),
      line('GND', 1, [0, 100, 1000, 100]),
    ],
  };
}

describe('故障规划（合成图元）', () => {
  const none = { open: 0, short: 0, missing_hole: 0 };

  it('同一种子结果相同，每个故障用不同的网络，避开覆铜网络', () => {
    const counts = { open: 1, short: 1, missing_hole: 1 };
    // 相邻两行相距 100 mil，净距超过 1 mm。另加两条靠近的走线供短路使用。
    const data = snapshot();
    for (const [Net, y] of [
      ['P', 200],
      ['Q', 230],
    ] as const)
      data.lines.push({ ...data.lines[0]!, Net, StartY: y, EndY: y });
    const plan = planFaults(data, 'x', counts);
    expect(planFaults(data, 'x', counts)).toEqual(plan);
    const nets = plan.faults.flatMap((f) => f.nets);
    expect(new Set(nets).size).toBe(nets.length);
    expect(nets).not.toContain('GND');
    expect(plan.faults.map((f) => [f.kind, f.expected])).toEqual([
      ['missing_hole', 'N1'],
      ['open', 'N1'],
      ['short', 'N2'],
    ]);
  });

  it('断路留出 0.4 mm 净距，位置在缺口中心', () => {
    const { faults, copper } = planFaults(snapshot(), 'x', { ...none, open: 1 });
    const [removed] = copper.remove;
    const [a, b] = copper.add;
    const gap = Math.hypot(b!.x1 - a!.x2, b!.y1 - a!.y2) - removed!.width;
    expect(gap * 0.0254).toBeCloseTo(0.4, 9);
    expect(faults[0]!.at.x_mm).toBeCloseTo(((a!.x2 + b!.x1) / 2) * 0.0254, 9);
  });

  it('有并联回路的网络不会被选作断路或钻孔缺失，数量不够时报错而不是凑数', () => {
    for (const seed of ['a', 'b', 'c']) {
      const plan = planFaults(snapshot(), seed, { ...none, open: 3, missing_hole: 2 });
      expect(plan.faults.flatMap((f) => f.nets)).not.toContain('S6');
    }
    expect(() => planFaults(snapshot(), 'x', { ...none, open: 6 })).toThrow(/只找到 5 处/);
    expect(() => planFaults(snapshot(), 'x', { ...none, short: 1 })).toThrow(/只找到 0 处/);
  });
});

describe('钻孔文件改写', () => {
  const text = 'METRIC,LZ\nT01C0.3\n%\nT01\nX1.0Y2.0\nX3.0\nY4.0\nM30\n';

  it('删掉指定的孔，其余孔的省略坐标写全，位置不变', () => {
    const result = removeHoles(text, [{ x_mm: 3, y_mm: 2 }]);
    expect(result.removed).toEqual([1]);
    expect(result.text).toBe('METRIC,LZ\nT01C0.3\n%\nT01\nX1Y2\nX3Y4\nM30\n');
  });

  it('找不到的孔计数为 0，英制文件报错', () => {
    expect(removeHoles(text, [{ x_mm: 9, y_mm: 9 }]).removed).toEqual([0]);
    expect(() => removeHoles('INCH,LZ\n', [])).toThrow(/公制/);
  });
});

describe('EDA 判据', () => {
  const row = (obj1: string, obj2: string, id: string, minDistance = 0) => ({
    errorType: 'Clearance Error',
    obj1: { suffix: obj1 },
    obj2: { suffix: obj2 },
    explanation: { errData: { obj1: 'x', obj2: id, minDistance } },
  });

  it('同一段无网络铜与两个网络净距都为 0 才算桥接', () => {
    const check = {
      ratlines: [],
      drc: [
        {
          list: [
            row('(A): e1', ': e9', 'bridge'),
            row('(B): U1_2', ': e9', 'bridge'),
            row('(C): e3', ': e8', 'other'),
            row('(D): e4', ': e8', 'other', 0.2),
          ],
        },
      ],
    };
    expect(bridgedNets(check)).toEqual([new Set(['A', 'B'])]);
    expect(verdictOf(check).drc).toEqual({ 'Clearance Error': 4 });
    expect(isClean(verdictOf(check))).toBe(false);
  });

  it('有飞线就不算干净板', () => {
    const verdict = verdictOf({ ratlines: [{ net: 'A', length: 1 }], drc: [] });
    expect(verdict.openNets).toEqual(['A']);
    expect(isClean(verdict)).toBe(false);
    expect(isClean(verdictOf({ ratlines: [], drc: [] }))).toBe(true);
  });
});
