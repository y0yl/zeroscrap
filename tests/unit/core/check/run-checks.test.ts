import { describe, expect, it } from 'vitest';

import { loadPackage, runChecks, type CheckInput, type Finding } from '@zeroscrap/core';

import { filesOf, referenceOf, sample, type MiniBoard } from './board.ts';

/** design 是设计意图，made 是生产文件里实际的样子。 */
function check(design: MiniBoard, made: MiniBoard = design, options?: CheckInput['options']) {
  return runChecks({
    package: loadPackage(filesOf(made)),
    reference: referenceOf(design),
    ...(options && { options }),
  });
}

const errors = (findings: Finding[]) => findings.filter((f) => f.severity === 'error');
const distance = (f: Finding, x: number, y: number) => Math.hypot(f.at!.x_mm - x, f.at!.y_mm - y);

describe('连通性核验：干净样本', () => {
  it.each([2, 4])('%i 层板没有问题，金属化孔连通顶层和底层', (layers) => {
    const { findings, checks, stats } = check(sample(layers));
    expect(findings).toEqual([]);
    expect(stats).toMatchObject({ pins: 4, platedHoles: 1 });
    expect(stats.islands).toHaveLength(layers);
    for (const code of ['F1', 'F2', 'N1', 'N2', 'N3', 'N5'])
      expect(checks.find((c) => c.code === code)?.status).toBe('pass');
  });

  it('没有实现的检查和缺少输入的检查都标为未执行，并写明原因', () => {
    const { checks } = check(sample());
    const pending = checks.filter((c) => c.status === 'not_run');
    expect(pending.map((c) => c.code)).toEqual(
      expect.arrayContaining(['F4', 'A1', 'B1', 'S1', 'C2', 'M1', 'N4']),
    );
    for (const c of pending) expect(c.reason).toBeTruthy();
    expect(new Set(checks.map((c) => c.code)).size).toBe(24);
  });
});

describe('N1 断路', () => {
  it('走线中间的缺口定位到缺口中心和所在图层', () => {
    const made = sample();
    const [a, b, c] = made.tracks;
    made.tracks = [a!, b!, { ...c!, x2: 11.8 }, { ...c!, x1: 12.2 }];
    const found = errors(check(sample(), made).findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: 'N1', nets: ['B'], layer: 'TOP' });
    expect(distance(found[0]!, 12, 14)).toBeLessThan(0.01);
    expect(found[0]!.refs).toEqual(expect.arrayContaining(['U1.2', 'U2.2']));
  });

  it.each([2, 4])('%i 层板缺过孔，定位到孔心', (layers) => {
    const made = sample(layers);
    // 仍保留另一处过孔，区分单孔缺失与整类钻孔数据缺失。
    made.vias.push({ net: 'A', x: 10, y: 10, d: 0.6, hole: 0.3 });
    const files = filesOf(made);
    const drill = files.find((f) => f.name === 'pth.DRL')!;
    const text = new TextDecoder().decode(drill.bytes).replace('X15.000Y10.000\n', '');
    drill.bytes = new TextEncoder().encode(text);
    const { findings } = runChecks({ package: loadPackage(files), reference: referenceOf(made) });
    const found = errors(findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: 'N1', kind: 'missing_hole', nets: ['A'] });
    expect(distance(found[0]!, 15, 10)).toBeLessThan(0.01);
  });

  it('非金属化孔切断走线也算断路', () => {
    const made = { ...sample(), npth: [{ x: 18, y: 14, hole: 1 }] };
    const found = errors(check(sample(), made).findings);
    expect(found).toMatchObject([{ code: 'N1', nets: ['B'] }]);
    expect(distance(found[0]!, 18, 14)).toBeLessThan(0.2);
  });
});

describe('N2 短路', () => {
  const shorted = () => {
    const made = sample();
    made.tracks.push({ net: null, layer: 1, x1: 9, y1: 10, x2: 9, y2: 14, w: 0.3 });
    return made;
  };

  it('多余的铜给出桥接区域，位置在桥上', () => {
    const found = errors(check(sample(), shorted()).findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: 'N2', nets: ['A', 'B'], layer: 'TOP' });
    expect(distance(found[0]!, 9, 12)).toBeLessThan(0.05);
    const { min, max, area_mm2 } = found[0]!.region!;
    expect(min.x_mm).toBeCloseTo(8.85, 1);
    expect(max.x_mm).toBeCloseTo(9.15, 1);
    expect(area_mm2).toBeGreaterThan(1);
  });

  it('白名单里的网络组允许短接，其他网络组不受影响', () => {
    const allowed = check(sample(), shorted(), { allowedShorts: [['A', 'B']] });
    expect(errors(allowed.findings)).toEqual([]);
    const other = check(sample(), shorted(), { allowedShorts: [['A', 'C']] });
    expect(errors(other.findings)).toHaveLength(1);
  });

  it('网络短接器件两侧的网络允许短接', () => {
    const design = sample();
    const made = shorted();
    for (const b of [design, made])
      b.pads.push(
        { ref: 'NT1', pin: '1', net: 'A', x: 9, y: 10, layer: 1, d: 0.5 },
        { ref: 'NT1', pin: '2', net: 'B', x: 9, y: 14, layer: 1, d: 0.5 },
      );
    expect(errors(check(design, made).findings)).toHaveLength(1);
    expect(errors(check(design, made, { netTieRefs: ['NT1'] }).findings)).toEqual([]);
  });
});

describe('N3 与 N5', () => {
  it('文件里少一个焊盘报 N3', () => {
    const made = sample();
    made.pads = made.pads.filter((p) => !(p.ref === 'U2' && p.pin === '2'));
    made.tracks[2] = { ...made.tracks[2]!, x2: 23 };
    const found = errors(check(sample(), made).findings);
    expect(found.some((f) => f.code === 'N3' && f.refs.includes('U2.2'))).toBe(true);
  });

  it('孤铜是提示，不算错误', () => {
    const made = sample();
    made.tracks.push({ net: null, layer: 1, x1: 5, y1: 25, x2: 12, y2: 25, w: 1 });
    const { findings, checks } = check(sample(), made);
    expect(findings).toMatchObject([{ code: 'N5', kind: 'floating_copper', severity: 'info' }]);
    expect(checks.find((c) => c.code === 'N5')?.status).toBe('pass');
  });

  it('只在一层有铜的过孔报悬空过孔', () => {
    const board = sample();
    board.vias.push({ net: 'B', x: 20, y: 14, d: 0.6, hole: 0.3 });
    const { findings } = check(board);
    expect(findings).toMatchObject([{ code: 'N5', kind: 'dangling_via', severity: 'info' }]);
    expect(distance(findings[0]!, 20, 14)).toBeLessThan(0.01);
  });
});
