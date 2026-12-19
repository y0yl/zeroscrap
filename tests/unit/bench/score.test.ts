import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { score, type ScoredFault, type ScoredFinding } from '@zeroscrap/bench';

const at = (x_mm: number, y_mm = 0) => ({ x_mm, y_mm });
const finding = (id: string, code: string, nets: string[], x: number | null): ScoredFinding => ({
  id,
  code,
  nets,
  severity: 'error',
  at: x === null ? null : at(x),
});
const fault = (
  id: string,
  expected: string,
  nets: string[],
  x: number,
  valid = true,
): ScoredFault => ({
  id,
  kind: expected,
  expected,
  nets,
  at: at(x),
  valid,
});

describe('评分器', () => {
  it('代码和网络都相符才算检出，多出来的 error 算误报', () => {
    const result = score(
      [finding('1', 'N1', ['A'], 0.2), finding('2', 'N1', ['B'], 5), finding('3', 'N2', ['C'], 9)],
      [fault('a', 'N1', ['A'], 0), fault('c', 'N1', ['C'], 9)],
    );
    expect(result.faults.map((f) => f.detected)).toEqual([true, false]);
    expect(result.faults[0]!.errorMm).toBeCloseTo(0.2, 9);
    expect(result.falsePositives).toEqual(['2', '3']);
  });

  it('一条问题只对应一个故障，按距离就近配对', () => {
    const result = score(
      [finding('1', 'N1', ['A'], 10)],
      [fault('a', 'N1', ['A'], 0), fault('b', 'N1', ['A'], 10)],
    );
    expect(result.faults.map((f) => f.finding)).toEqual([null, '1']);
  });

  it('短路必须包含两个网络；没有位置的问题算检出但定位不达标', () => {
    const faults = [fault('s', 'N2', ['A', 'B'], 0)];
    expect(score([finding('1', 'N2', ['A'], 0)], faults).byKind.N2!.detected).toBe(0);
    const k = score([finding('1', 'N2', ['A', 'B', 'C'], null)], faults).byKind.N2!;
    expect(k).toMatchObject({ detected: 1, within: 0, maxErrorMm: null });
  });

  it('警告和提示不参与；无效故障不计漏报，对应的问题也不算误报', () => {
    const info = { ...finding('1', 'N5', [], 0), severity: 'info' };
    const result = score([info, finding('2', 'N1', ['A'], 0)], [fault('a', 'N1', ['A'], 0, false)]);
    expect(result.falsePositives).toEqual([]);
    expect(result.byKind.N1).toMatchObject({ total: 1, valid: 0, detected: 0 });
  });
});

describe('评分回归', () => {
  it('断路、短路、钻孔缺失沿用网络匹配、误差边界和桥接区域判据', () => {
    const scored = score(
      [
        { ...finding('1', 'N2', ['A', 'B', 'C'], 1), refs: ['U1'], region: {} },
        finding('2', 'N1', ['D'], 3),
        finding('3', 'N1', ['E'], 5),
        finding('4', 'N2', ['A'], 0),
      ],
      [
        { ...fault('s', 'N2', ['A', 'B'], 0), kind: 'short' },
        { ...fault('o', 'N1', ['D'], 1), kind: 'open' },
        { ...fault('h', 'N1', ['E'], 5), kind: 'missing_hole' },
      ],
    );
    expect(scored).toEqual({
      faults: [
        {
          id: 's',
          kind: 'short',
          valid: true,
          detected: true,
          finding: '1',
          errorMm: 1,
          hasRegion: true,
        },
        {
          id: 'o',
          kind: 'open',
          valid: true,
          detected: true,
          finding: '2',
          errorMm: 2,
          hasRegion: false,
        },
        {
          id: 'h',
          kind: 'missing_hole',
          valid: true,
          detected: true,
          finding: '3',
          errorMm: 0,
          hasRegion: false,
        },
      ],
      byKind: {
        short: { total: 1, valid: 1, detected: 1, within: 1, maxErrorMm: 1 },
        open: { total: 1, valid: 1, detected: 1, within: 0, maxErrorMm: 2 },
        missing_hole: { total: 1, valid: 1, detected: 1, within: 1, maxErrorMm: 0 },
      },
      falsePositives: ['4'],
    });
  });
  it('位号必须全部完整匹配，警告、部分匹配、错码和重复报告均不能多得分', () => {
    const f = { ...fault('s', 'S1', [], 0), refs: ['R1.1', 'R2.1'] };
    const item = { ...finding('a', 'S1', [], 1), refs: f.refs };
    const result = score(
      [
        item,
        { ...item, id: 'b', severity: 'warning' },
        { ...item, id: 'c', refs: ['R1.1', 'R2.10'] },
        { ...item, id: 'd', refs: undefined },
        { ...item, id: 'e', code: 'S2' },
        { ...item, id: 'f', at: at(0) },
      ],
      [f],
    );
    expect(result.faults[0]?.finding).toBe('f');
    expect(result.falsePositives).toEqual(['a', 'c', 'd', 'e']);
  });
  it('没有板坐标的多余位号只按代码和位号匹配', () => {
    const result = score(
      [{ ...finding('1', 'B1', [], null), refs: ['R99'] }],
      [{ ...fault('b', 'B1', [], 0), at: null, refs: ['R99'] }],
    );
    expect(result.faults[0]).toMatchObject({ detected: true, errorMm: null });
  });
  it('要求正确角度和带方向的偏移量，缺少证据也不匹配', () => {
    const rotation = { ...fault('r', 'A2', [], 0), refs: ['R1'], correct: { rotation: 270 } };
    const offset = { ...fault('p', 'A1', [], 0), refs: ['Q2'], correct: { offset: at(0.5) } };
    const r = { ...finding('1', 'A2', [], 0), refs: rotation.refs };
    const p = { ...finding('2', 'A1', [], 0), refs: offset.refs };
    const result = score(
      [
        r,
        p,
        { ...r, id: '3', evidence: { expected: { rotation: 90 } } },
        { ...p, id: '4', evidence: { delta: { origin: at(-0.5) } } },
        { ...r, id: '5', evidence: { expected: { rotation: 270 } } },
        { ...p, id: '6', evidence: { delta: { origin: at(0.5) } } },
      ],
      [rotation, offset],
    );
    expect(result.faults.map((f) => f.finding)).toEqual(['5', '6']);
    expect(result.falsePositives).toEqual(['1', '2', '3', '4']);
  });
});

describe('核验与答案隔离', () => {
  const sources = (dir: string) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.ts'))
      .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'));
  const imports = (text: string) => [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);

  it('packages/core 不引用 bench，评分器和故障规划不引用 core', () => {
    for (const text of sources('packages/core/src'))
      for (const name of imports(text)) expect(name).not.toMatch(/bench|oracle|faults|node:/);
    for (const dir of ['oracle', 'faults'])
      for (const text of sources(`packages/bench/src/${dir}`))
        for (const name of imports(text)) expect(name).not.toMatch(/@zeroscrap/);
  });
});
