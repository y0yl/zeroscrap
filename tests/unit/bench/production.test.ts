import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { zipSync } from 'fflate';
import {
  createDesign,
  injectFile,
  layerKinds,
  slotKinds,
  analyticCreepage,
  hvConfig,
  score,
  productionFault,
  type ScoredFinding,
} from '@zeroscrap/bench';
import { loadPackage, unzipPackage, runChecks, type DesignReference } from '@zeroscrap/core';
import type { ProductionExport } from '@zeroscrap/eda';

const archive = (bytes: Uint8Array): ProductionExport => ({
  editorVersion: 'mock',
  project: { uuid: 'mock-project', name: 'sample', friendlyName: 'sample' },
  board: { name: 'sample', pcbUuid: 'mock-pcb', schUuid: 'mock-sch' },
  data: {},
  timings: {},
  errors: [],
  schNetlists: {},
  files: {
    gerber: {
      name: 'gerber.zip',
      type: 'application/zip',
      size: bytes.length,
      base64: Buffer.from(bytes).toString('base64'),
    },
  },
});
const design = createDesign({ seed: 1, size: 'M', copperLayers: 2 });
const zip = readFileSync('examples/file-mode/clean-2L/gerber.zip');

describe('独立的文件故障', () => {
  it.each([...layerKinds, ...slotKinds])('%s 只更改一个文件，压缩包和内存内容一致', (kind) => {
    const clean = archive(zip);
    const { files, source, fault } = injectFile(clean, design, kind);
    const changed = unzipPackage(Buffer.from(source.files.gerber.base64, 'base64'), 'gerber.zip');
    const original = unzipPackage(zip, 'gerber.zip');
    expect(
      files.every(
        (f, i) => changed[i]?.name === f.name && Buffer.compare(f.bytes, changed[i].bytes) === 0,
      ),
    ).toBe(true);
    const diff = original.filter(
      (a) => !changed.some((b) => a.name === b.name && Buffer.compare(a.bytes, b.bytes) === 0),
    );
    expect(diff).toHaveLength(1);
    expect(clean.files.gerber!.base64).toBe(zip.toString('base64'));
    expect(changed.length).toBe(original.length - Number(fault.expected === 'F1'));
    if (kind === 'unit') {
      const before = Buffer.from(diff[0]!.bytes).toString('latin1');
      expect(
        Buffer.from(changed.find((f) => f.name === diff[0]!.name)!.bytes).toString('latin1'),
      ).toBe(before.replace('%MOMM*%', '%MOIN*%'));
    }
    if (fault.expected === 'C3')
      expect(loadPackage(changed).profile.holes).toHaveLength(kind === 'missing_slot' ? 0 : 1);
  });
  it('无槽或位置不符就拒绝注入', () => {
    const other = createDesign({ size: 'M', seed: 1, copperLayers: 4 });
    expect(() => injectFile(archive(zip), other, 'missing_slot')).toThrow(/槽/);
    expect(() => injectFile(archive(zip), hv, 'narrow_slot')).toThrow(/尺寸或中心/);
  });
});

const hv = createDesign({ size: 'HV', seed: 1, copperLayers: 2 });
describe('高压板几何', () => {
  it('种子 1 的槽宽 2 mm，宽度、长度、中心和铜间距都随种子变化', () => {
    const slot = hv.layout.cutouts[0]!;
    expect(slot.w * 0.0254).toBeCloseTo(2, 9);
    expect(analyticCreepage(hv, true)).toBeCloseTo(2 + 2 * Math.hypot(1.1, (13.3 - 4.318) / 2), 9);
    expect(analyticCreepage(hv, false)).toBeCloseTo(4.2, 9);
    const variants = Array.from({ length: 10 }, (_, i) =>
      createDesign({ ...hv.spec, seed: i + 1 }),
    );
    for (const key of ['w', 'h', 'x', 'y'] as const)
      expect(new Set(variants.map((v) => v.layout.cutouts[0]![key])).size).toBeGreaterThan(1);
    expect(
      new Set(variants.map((v) => analyticCreepage(v, false).toFixed(2))).size,
    ).toBeGreaterThan(1);
    for (const v of variants) {
      expect(analyticCreepage(v, true)).toBeGreaterThan(6);
      expect(analyticCreepage(v, false)).toBeLessThan(6);
      for (const b of v.layout.blocks!) {
        const pins = v.schematic.nets[b.net]!;
        expect(pins).toHaveLength(2);
        for (const id of pins) {
          const [ref, pin] = id.split('.');
          const p = v.layout.placements[ref!]!;
          expect(Math.abs(p.x + (pin === '1' ? -29.7 : 29.7) - b.x - b.w / 2) + 15.9).toBeLessThan(
            b.w / 2,
          );
          expect(Math.abs(p.y - b.y + b.h / 2) + 17).toBeLessThan(b.h / 2);
        }
      }
    }
  });

  // 合成 Gerber + 模拟工程图元，独立于编辑器导出。
  const { outline, cutouts, blocks } = hv.layout;
  const gerber = (body: string) =>
    Buffer.from('%FSLAX45Y45*%\n%MOMM*%\n%ADD10C,0.0254*%\nG75*\nG54D10*\n' + body + 'M02*\n');
  function rect({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
    return [
      [x, y],
      [x + w, y],
      [x + w, y - h],
      [x, y - h],
      [x, y],
    ]
      .map(
        ([a, b], i) =>
          'G01X' + Math.round(a! * 2540) + 'Y' + Math.round(b! * 2540) + (i ? 'D01*\n' : 'D02*\n'),
      )
      .join('');
  }
  const bytes = zipSync({
    'profile.GKO': gerber(rect(outline) + rect(cutouts[0]!)),
    'top.GTL': gerber(blocks!.map((b) => 'G36*\n' + rect(b) + 'G37*\n').join('')),
    'bottom.GBL': gerber(''),
    'top.GTS': gerber(''),
    'bottom.GBS': gerber(''),
  });
  const current = loadPackage(unzipPackage(bytes, 'sample.zip'));
  const reference: DesignReference = {
    source: 'eda',
    components: [],
    holes: [],
    warnings: [],
    tracks: [],
    copper: [],
    copperLayers: 2,
    cutouts: current.profile.holes.map((outer) => ({ outer, holes: [] })),
    outline: current.profile.outer,
    pins: blocks!.map((b, i) => ({
      ref: 'R' + i,
      pin: '1',
      net: b.net,
      layers: [1],
      at: { x: Math.round((b.x + b.w / 2) * 25400), y: Math.round((b.y - b.h / 2) * 25400) },
    })),
  };
  it.each(['clean', ...slotKinds] as const)('%s 路径、解析解和附带问题', (kind) => {
    const change = kind === 'clean' ? null : injectFile(archive(bytes), hv, kind);
    const pack = change ? loadPackage(change.files) : current;
    const outcome = runChecks({
      reference,
      package: pack,
      current,
      options: { clearance: hvConfig },
    });
    const reading = outcome.clearance!.measurements[0]!.creepage!;
    expect(reading.status).toBe(change ? 'fail' : 'pass');
    expect(reading.path.length).toBeGreaterThanOrEqual(change ? 2 : 4);
    expect(Math.abs(reading.actualMm! - analyticCreepage(hv, !change))).toBeLessThanOrEqual(0.05);
    const errors = outcome.findings.filter((f) => f.severity === 'error');
    if (!change) {
      expect(errors).toEqual([]);
      return;
    }
    const faults = [change.fault];
    expect(errors.map((f) => f.code).sort()).toEqual(['C2', 'C3', 'F4']);
    const result = score(errors, faults);
    expect(result.falsePositives).toEqual([]);
    expect(result.byKind[kind]?.detected).toBe(1);
    for (const code of ['C2', 'C3'])
      expect(
        score(
          errors.filter((f) => f.code !== code),
          faults,
        ).byKind[kind]?.detected,
      ).toBe(0);
    const extra = errors.map((f) => ({ ...f, id: f.id + '-duplicate' }));
    const badPath = errors.map((f) =>
      f.code === 'C2'
        ? {
            ...f,
            evidence: {
              ...f.evidence,
              path: [reading.path[0], { x_mm: 100, y_mm: 100 }, reading.path.at(-1)],
            },
          }
        : f,
    );
    const badScore = score(badPath, faults);
    expect(badScore.byKind[kind]?.detected).toBe(0);
    expect(badScore.falsePositives).toEqual([errors.find((f) => f.code === 'C2')!.id]);
    const wrong = errors.map((f) => ({ ...f, id: f.id + '-wrong', layer: 'BOTTOM' }));
    expect(score([...errors, ...extra, ...wrong], faults).falsePositives).toEqual(
      [...extra, ...wrong].map((f) => f.id),
    );
  });
});

describe('生产包判分边界', () => {
  const at = (x_mm: number) => ({ x_mm, y_mm: 0 });
  const finding: ScoredFinding = {
    id: 'a',
    code: 'F4',
    kind: 'stale_layer',
    severity: 'error',
    layer: 'TOP',
    at: at(0),
    nets: [],
    region: { min: at(-0.1), max: at(0.1) },
  };
  it('过期差异必须覆盖两处，可分属两个区域，错面、重复和远处差异算误报', () => {
    const move = productionFault(
      'stale',
      { type: 'move', from: at(0), to: at(0.127), side: 'T', ref: 'R1' },
      '',
    );
    expect(score([finding], [move]).byKind.stale?.detected).toBe(0);
    const hit = { ...finding, regions: [{ min: at(0.12), max: at(0.3) }] };
    const related = { ...hit, id: 'mask', layer: 'GTS' };
    const position = {
      ...finding,
      id: 'offset',
      code: 'A1',
      kind: 'offset',
      at: at(0.127),
      refs: ['R1'],
      evidence: { delta: { origin: at(-0.127) } },
    };
    const result = score(
      [
        hit,
        related,
        position,
        { ...position, id: 'wrong', refs: ['R2'] },
        { ...position, id: 'wrong-side', layer: 'BOTTOM' },
        { ...related, id: 'dup' },
        { ...hit, id: 'back', layer: 'GBL' },
        { ...hit, id: 'far', layer: 'GTP', region: { min: at(-8), max: at(8) } },
      ],
      [move],
    );
    expect(result.faults[0]).toMatchObject({ detected: true, related: ['mask', 'offset'] });
    expect(result.falsePositives).toEqual(['wrong', 'wrong-side', 'dup', 'back', 'far']);
  });
  it('错层、错误比例和纯提示不能检出', () => {
    const target = { type: 'layer', file: 'x.GTP', layer: 'GTP' } as const;
    const missing = productionFault('missing_paste', target, '');
    const unit = productionFault('unit', target, '');
    const a = {
      ...finding,
      code: 'F1',
      kind: 'missing_layer',
      layer: 'GTP',
      evidence: { layer: 'GTS' },
    };
    const b = {
      ...finding,
      id: 'b',
      code: 'F3',
      kind: 'scale',
      layer: 'GTP',
      evidence: { file: 'x.GTP', scale: 10 },
    };
    const result = score(
      [a, b, { ...b, id: 'c', severity: 'info', evidence: { file: 'x.GTP', scale: 25.4 } }],
      [missing, unit],
    );
    expect(result.faults.every((f) => !f.detected)).toBe(true);
    expect(result.falsePositives).toEqual(['a', 'b']);
  });
  it('旧版铜和装配故障保留原判分结果，不吸收同位置的附带 error', () => {
    const f = { id: 'o', kind: 'open', valid: true, nets: ['N'], at: at(0), expected: 'N1' };
    const p = {
      ...f,
      id: 'p',
      kind: 'offset',
      nets: [],
      refs: ['R1'],
      expected: 'A1',
      correct: { offset: at(0.5) },
    };
    const result = score(
      [
        { ...finding, id: 'n', code: 'N1', nets: ['N'] },
        { ...finding, id: 'p', code: 'A1', refs: ['R1'], evidence: { delta: { origin: at(0.5) } } },
        finding,
      ],
      [f, p],
    );
    const stats = { total: 1, valid: 1, detected: 1, within: 1, maxErrorMm: 0 };
    const hit = { valid: true, detected: true, errorMm: 0, hasRegion: true };
    expect(result).toEqual({
      byKind: { open: stats, offset: stats },
      faults: [
        { ...hit, id: 'o', kind: 'open', finding: 'n' },
        { ...hit, id: 'p', kind: 'offset', finding: 'p' },
      ],
      falsePositives: ['a'],
    });
  });
});
