import { describe, expect, it } from 'vitest';
import { renderHtmlReport, runChecks } from '@zeroscrap/core';
import {
  checkClearance,
  type ClearanceConfig,
} from '../../../../packages/core/src/check/clearance.ts';
import {
  buildPhysicalBoard,
  type PhysicalBoard,
  type PhysicalIsland,
} from '../../../../packages/core/src/check/physical.ts';
import { loadPackage } from '../../../../packages/core/src/check/package.ts';
import { UnionFind } from '../../../../packages/core/src/check/union-find.ts';
import { area, boundsOf } from '../../../../packages/core/src/geometry/measure.ts';
import { spatialIndex } from '../../../../packages/core/src/geometry/spatial.ts';
import type { Polygon } from '../../../../packages/core/src/geometry/types.ts';
import { mergeDrillFiles } from '../../../../packages/core/src/parsers/merge-drill-files.ts';
import { filesOf, referenceOf, type MiniBoard } from './board.ts';

function rule(limit = 8): ClearanceConfig {
  return {
    groups: { first: ['A'], second: ['B'] },
    slotWidthMm: 1,
    rules: [{ between: ['first', 'second'], clearanceMm: limit, creepageMm: limit }],
  };
}

function fixture() {
  const mini: MiniBoard = { layers: 2, pads: [], tracks: [], vias: [] };
  for (const layer of [1, 2]) {
    mini.pads.push(
      { layer, ref: 'U' + layer, pin: '1', net: 'A', x: 5, y: 12, d: 2 },
      { layer, ref: 'U' + layer, pin: '2', net: 'B', x: layer === 1 ? 15 : 14, y: 12, d: 2 },
    );
  }
  return mini;
}

describe('C1、C2 核验与报告', () => {
  function inspect(clearance?: ClearanceConfig, made = filesOf(fixture())) {
    const pack = loadPackage(made);
    const outcome = runChecks({
      package: pack,
      reference: referenceOf(fixture()),
      options: { clearance },
    });
    const checks = outcome.checks.filter((c) => c.code === 'C1' || c.code === 'C2');
    return { pack, outcome, checks, status: checks.map((c) => c.status) };
  }
  it('未配置或规则列表为空时明确未执行', () => {
    for (const config of [undefined, { ...rule(), rules: [] }]) {
      const { checks, status } = inspect(config);
      expect(status).toEqual(['not_run', 'not_run']);
      for (const c of checks) expect(c.reason).toBe('未配置爬电规则');
    }
  });
  it.each([
    [7, 7, 'pass', 'pass'],
    [8, 7, 'fail', 'pass'],
    [7, 8, 'pass', 'fail'],
  ] as const)('间隙 %i mm、爬电 %i mm 分别判定', (clearanceMm, creepageMm, c1, c2) => {
    const config = rule(clearanceMm);
    config.rules[0]!.creepageMm = creepageMm;
    const { checks, status, outcome } = inspect(config);
    expect(status).toEqual([c1, c2]);
    for (const c of checks) {
      expect(c.coverage).toMatchObject({ checked: 2, skipped: 0 });
      expect(c.coverage?.note).toMatch(/1.*条规则.*2 个板面/);
    }
    expect(outcome.clearance?.measurements).toMatchObject([
      { layer: 'TOP', clearance: { actualMm: 8 }, creepage: { actualMm: 8 } },
      { layer: 'BOTTOM', clearance: { actualMm: 7 }, creepage: { actualMm: 7 } },
    ]);
  });
  it('网络拼写错误不会因另一条规则通过而漏报', () => {
    const config = rule(7);
    config.groups.typo = ['misspelled'];
    config.rules.push({ ...config.rules[0]!, between: ['first', 'typo'] });
    const { checks, status, outcome } = inspect(config);
    expect(status).toEqual(['not_run', 'not_run']);
    for (const c of checks) {
      expect(c.reason).toContain('misspelled');
      expect(c.coverage).toMatchObject({ checked: 2, skipped: 2 });
    }
    expect(outcome.clearance?.measurements.map((m) => m.status)).toEqual([
      'pass',
      'pass',
      'not_run',
      'not_run',
    ]);
  });
  it.each(['GTL', 'GBL', 'GKO'])('缺少 %s 时不量距离', (ext) => {
    const { checks, status } = inspect(
      rule(),
      filesOf(fixture()).filter((f) => !f.name.endsWith(ext)),
    );
    expect(status).toEqual(['not_run', 'not_run']);
    for (const c of checks) expect(c.reason).toContain(ext);
  });
  it('F3 判定阻焊层偏移，即使铜层齐全也不测量', () => {
    const moved = fixture();
    for (const p of moved.pads) p.y += 3;
    const files = filesOf(fixture());
    files.find((f) => f.name.endsWith('GTS'))!.bytes = filesOf(moved)[0]!.bytes;
    const { outcome, status } = inspect(rule(), files);
    expect(outcome.checks.find((c) => c.code === 'F3')?.status).toBe('fail');
    expect(status).toEqual(['not_run', 'not_run']);
  });
  it('图层与路径共用板坐标，分组名在表格与 SVG 中均转义', () => {
    const config = rule(7);
    config.groups['<组>'] = ['A'];
    config.rules[0]!.between[0] = '<组>';
    const { pack, outcome } = inspect(config);
    const html = renderHtmlReport({ title: '板', meta: [], package: pack, outcome });
    expect(html).not.toContain('<组>');
    expect(html).toContain('#1 &lt;组&gt; 与 second');
    expect(html).toContain('实测爬电');
    expect(html).toContain('8.000000');
    expect(html).toContain('7.000000');
    const layers = html.split('<div class="board"');
    expect(layers[1]).toContain('<polyline points="6,12 14,12"');
    expect(layers[2]).toContain('<polyline points="6,12 13,12"');
    expect(html).toContain('<tr data-id="creepage-0-BOTTOM">');
    expect(layers[2]).toContain('class="pin route" data-id="creepage-0-BOTTOM"');
  });
});

function setup(mini = fixture()) {
  const pack = loadPackage(filesOf(mini));
  const board = buildPhysicalBoard(pack.copper, mergeDrillFiles(pack.drills), pack.profile);
  const reference = referenceOf(mini);
  return {
    board,
    reference,
    run: (config = rule()) => checkClearance(board, reference, pack.profile, config),
  };
}

describe('外层绝缘检查', () => {
  it('仅配置间隙或仅配置爬电时分别给出对应结果', () => {
    const config = rule();
    config.rules = [
      { between: ['first', 'second'], clearanceMm: 8 },
      { between: ['first', 'second'], creepageMm: 7 },
    ];
    const { run } = setup();
    const { measurements, findings } = run(config);
    expect(measurements).toHaveLength(4);
    expect(measurements[0]!.creepage).toBeUndefined();
    expect(measurements[2]!.clearance).toBeUndefined();
    expect(findings.map((f) => f.code)).toEqual(['C1']);
  });
  it('EDA 使用焊盘外形，IPC 忽略估算外形只按中心落位', () => {
    const { reference, run } = setup();
    reference.pins[0]!.at = { x: 1e6, y: 1e6 };
    expect(run().measurements[0]!.clearance!.actualMm).toBe(8);
    reference.source = 'ipc356';
    expect(run().measurements[0]!.status).toBe('not_run');
  });
  it('分层钻孔只阻挡所覆盖板面，窄孔直接跨越', () => {
    const mini = fixture();
    mini.npth = [{ x: 10, y: 12, hole: 4 }];
    const { board, run } = setup(mini);
    board.holes[0]!.to = 1;
    expect(run().measurements[1]!.creepage!.actualMm).toBe(7);
    expect(run({ ...rule(), slotWidthMm: 4.000001 }).measurements[0]!.creepage!.actualMm).toBe(8);
  });
  it('顶层刚好达标，只有底层报告两项错误，保留两面的实测值和半程位置', () => {
    const { run } = setup();
    const { findings, measurements, configurationErrors } = run();
    expect(configurationErrors).toEqual([]);
    expect(measurements).toMatchObject([
      { layer: 'TOP', status: 'pass', clearance: { actualMm: 8 }, creepage: { actualMm: 8 } },
      { layer: 'BOTTOM', status: 'fail', clearance: { actualMm: 7 }, creepage: { actualMm: 7 } },
    ]);
    expect(findings.map((f) => f.code)).toEqual(['C1', 'C2']);
    expect(measurements[1]!.creepage).toMatchObject({
      start: { x_mm: 6, y_mm: 12 },
      end: { x_mm: 13, y_mm: 12 },
    });
    for (const f of findings)
      expect(f).toMatchObject({
        severity: 'error',
        layer: 'BOTTOM',
        at: { x_mm: 9.5, y_mm: 12 },
        evidence: {
          required_mm: 8,
          actual_mm: 7,
          layer: 'BOTTOM',
          path: [
            { x_mm: 6, y_mm: 12 },
            { x_mm: 13, y_mm: 12 },
          ],
        },
      });
    expect(run(rule(7 + Number.EPSILON * 8)).findings).toEqual([]);
    expect(run(rule(7.000001)).findings).toHaveLength(2);
  });
  it('浮铜给出提示，不替代实测路径；有第三个网络引脚时不报浮铜', () => {
    const mini = fixture();
    mini.pads.push({ layer: 1, ref: 'U3', pin: '1', net: 'C', x: 10, y: 12, d: 1 });
    const { run, reference } = setup(mini);
    expect(run(rule(7)).findings).toEqual([]);
    reference.pins.pop();
    const result = run(rule(7));
    expect(result.findings).toMatchObject([
      { layer: 'TOP', severity: 'warning', kind: 'floating_between' },
    ]);
    expect(result.measurements[0]!.creepage?.actualMm).toBe(8);
  });
  it('引脚在另一层时，金属化孔环及无孔环的孔壁仍属于该网络', () => {
    const mini = fixture();
    mini.pads = mini.pads.filter((p) => p.layer === 1 || p.net === 'B');
    mini.vias.push({ net: null, x: 5, y: 12, d: 2, hole: 1 });
    const { reference, run } = setup(mini);
    expect(run().measurements[1]!.clearance?.actualMm).toBe(7);
    const pack = loadPackage(filesOf(mini));
    const bare = loadPackage(filesOf({ ...mini, vias: [] }));
    pack.copper[1] = bare.copper[1]!;
    const board = buildPhysicalBoard(pack.copper, mergeDrillFiles(pack.drills), pack.profile);
    expect(board.holes[0]!.contacts.map((c) => c.layer)).toEqual([1]);
    const result = checkClearance(board, reference, pack.profile, rule());
    expect(result.measurements[1]!.clearance?.actualMm).toBeCloseTo(7.5, 6);
  });
  it('真实连通的两组即使名称不同也按零距离处理', () => {
    const { board, run } = setup();
    const [a, b] = board.layers[0]!;
    board.nets.join(a!.node, b!.node);
    expect(run().measurements[0]).toMatchObject({
      status: 'fail',
      clearance: { actualMm: 0 },
      creepage: { actualMm: 0 },
    });
  });
  it('钻孔只影响爬电，绕行证据的半程位置在孔边上', () => {
    const mini = fixture();
    mini.npth = [{ x: 10, y: 12, hole: 4 }];
    const { run } = setup(mini);
    const result = run(rule(12));
    const top = result.measurements[0]!;
    expect(top.clearance?.actualMm).toBe(8);
    const expected = 2 * (Math.sqrt(25 - 4) - 1) + 4 * Math.asin(2 / 5);
    const actual = top.creepage!.actualMm!;
    expect(Math.abs(actual - expected)).toBeLessThan(0.05);
    console.info('圆孔绕行绝对误差 (mm)', Math.abs(actual - expected));
    const f = result.findings.find((f) => f.code === 'C2' && f.layer === 'TOP')!;
    expect(f.at!.x_mm).toBeCloseTo(10, 4);
    expect(Math.abs(f.at!.y_mm - 12)).toBeCloseTo(2, 3);
  });
  it('隔断只表示本面没有路径，不序列化无穷大', () => {
    const mini = fixture();
    mini.npth = [{ x: 10, y: 12, hole: 2 }];
    const { board, run } = setup(mini);
    Object.assign(board.holes[0]!, { round: false, polygon: rect(9, 0, 11, 30) });
    expect(run().measurements[0]).toMatchObject({
      status: 'pass',
      creepage: { actualMm: null, path: [], status: 'no_path' },
    });
  });
  it('网络或分组配置错误逐规则说明，有效规则独立运行', () => {
    const { run } = setup();
    const config = rule();
    config.groups.wrong = ['B', 'missing'];
    config.groups.overlap = ['A', 'B'];
    for (const name of ['wrong', 'unknown', 'overlap'])
      config.rules.push({ between: ['first', name], creepageMm: 1 });
    const { measurements, configurationErrors } = run(config);
    expect(measurements[0]!.status).toBe('pass');
    expect(configurationErrors).toHaveLength(3);
    expect(measurements.slice(2).every((m) => m.status === 'not_run')).toBe(true);
    expect(measurements[2]!.reason).toContain('missing');
    expect(measurements[4]!.reason).toContain('unknown');
    expect(measurements[6]!.reason).toContain('相同网络');
    expect(run({ ...config, slotWidthMm: NaN }).measurements[0]!.status).toBe('not_run');
  });
  it('只有顶面落位时，底面明确返回未执行', () => {
    const { run, reference } = setup();
    reference.pins = reference.pins.filter((p) => p.layers[0] === 1);
    const { measurements } = run();
    expect(measurements.map((m) => m.status)).toEqual(['pass', 'not_run']);
    expect(measurements[1]!.reason).toContain('没有铜');
  });
});

const pt = (x: number, y: number) => ({ x: Math.round(x * 1e6), y: Math.round(y * 1e6) });
function rect(x: number, y: number, X: number, Y: number): Polygon {
  return { outer: [pt(x, y), pt(X, y), pt(X, Y), pt(x, Y)], holes: [] };
}

it('四层合成板，300 个器件、带避让孔的覆铜及中间槽，单条规则在 5 秒内完成', () => {
  const mini: MiniBoard = { layers: 4, pads: [], tracks: [], vias: [] };
  const pours = [rect(1, 1, 51, 81), rect(59, 1, 109, 81)];
  for (let i = 0; i < 300; i++) {
    const side = i % 2;
    const x = 2 + side * 58 + 5 * (Math.floor(i / 2) % 10),
      y = 2 + 5 * Math.floor(i / 20);
    mini.pads.push({ ref: 'R' + i, pin: '1', net: side ? 'B' : 'A', layer: 1, x, y, d: 1 });
    pours[side]!.holes.push(
      Array.from({ length: 80 }, (_, k) =>
        pt(x + 2 + Math.cos((k * Math.PI) / 40), y + 2 - Math.sin((k * Math.PI) / 40)),
      ),
    );
  }
  const reference = referenceOf(mini);
  reference.components = reference.pins.map((p) => ({
    ref: p.ref,
    footprint: null,
    side: 'T',
    origin: p.at,
    rotation: 0,
    mounted: true,
    pads: [p],
  }));
  const nets = new UnionFind();
  const layers = Array.from({ length: 4 }, (_, i) =>
    pours.map((p, j): PhysicalIsland => ({
      ...p,
      id: j + 1,
      bounds: boundsOf(p.outer),
      areaNm2: area(p),
      node: nets.add(),
      layer: i + 1,
    })),
  );
  for (const row of layers.slice(1)) row.forEach((c, j) => nets.join(c.node, layers[0]![j]!.node));
  const indexes = layers.map((list) => spatialIndex(list));
  const board: PhysicalBoard = {
    layers,
    copperLayers: 4,
    holes: [],
    nets,
    warnings: [],
    search: (l, b) => indexes[l - 1]!(b),
  };
  const profile = rect(0, 0, 110, 82);
  profile.holes.push(rect(54, 0.5, 56, 81.5).outer);
  const start = performance.now();
  const result = checkClearance(board, reference, profile, rule());
  const elapsed = performance.now() - start;
  console.info('四层板单条规则耗时 (ms)', elapsed);
  expect(result.measurements).toHaveLength(2);
  for (const m of result.measurements) {
    expect(m.clearance?.actualMm).toBe(8);
    expect(m.creepage?.actualMm).toBeCloseTo(2 + 2 * Math.hypot(3, 0.5), 6);
  }
  expect(elapsed).toBeLessThan(5000);
});
