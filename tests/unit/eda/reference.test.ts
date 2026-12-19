import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { loadPackage, runChecks, type PackageFile } from '@zeroscrap/core';
import { buildReference } from '@zeroscrap/eda';

// 入库的 4.1.128 真实导出样本（2 层，4 个器件，1 个金属化槽孔、1 个非金属化孔、1 个挖槽）。
const root = new URL('../../../runs/spike-eda/2026-12-18T06-59-40/', import.meta.url);
const load = () =>
  JSON.parse(readFileSync(new URL('data.json', root), 'utf8')) as Record<string, unknown> & {
    stackup: { layers: { kind: string; zIndex: number }[] };
  };
const gerber = new URL('files/gerber/', root);
const files = (): PackageFile[] =>
  readdirSync(gerber).map((name) => ({ name, bytes: readFileSync(new URL(name, gerber)) }));

describe('标准答案换算（真实导出样本）', () => {
  it('引脚、孔、铜皮来自图元，层号从顶到底为 1、2', () => {
    const reference = buildReference(load());
    expect(reference.source).toBe('eda');
    expect(reference.components).toHaveLength(4);
    const led = reference.components.find((c) => c.ref === 'LED1')!;
    expect(led.side).toBe('T');
    expect(led.footprint).toBeTruthy();
    expect(led.pads.find((p) => p.pin === '1')?.shape).toBeDefined();
    expect(reference.components.find((c) => c.ref === 'H1')?.pads[0]?.hole?.plated).toBe(true);
    expect(reference.copperLayers).toBe(2);
    expect(reference.warnings).toEqual([]);
    const pin = reference.pins.find((p) => p.ref === 'LED1' && p.pin === '1')!;
    expect(pin.net).toBe('LED_A');
    expect(pin.layers).toEqual([1]);
    expect(reference.pins.find((p) => p.ref === 'H1' && p.pin === '1')!.layers).toEqual([1, 2]);
    expect(reference.holes.filter((h) => !h.plated)).toHaveLength(1);
    expect(new Set(reference.copper.map((c) => c.layer))).toEqual(new Set([1, 2]));
  });

  it('与同次导出的生产文件比对，0 个 error', () => {
    const { findings, stats } = runChecks({
      package: loadPackage(files()),
      reference: buildReference(load()),
    });
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(stats.nets).toBe(3);
  });

  it.each([
    ['清空金属化孔', /^X.*\r?\n/gm, 'F1'],
    ['只删 H1.1 通孔', /^X3\.81Y10\.16\r?\n/gm, 'N1'],
  ] as const)('%s 时区分整类缺失和单孔断路', (_, pattern, code) => {
    const made = files().map((f) =>
      /PTH_Through/.test(f.name) && !/NPTH/.test(f.name)
        ? {
            name: f.name,
            bytes: new TextEncoder().encode(new TextDecoder().decode(f.bytes).replace(pattern, '')),
          }
        : f,
    );
    const { findings } = runChecks({
      package: loadPackage(made),
      reference: buildReference(load()),
    });
    expect(findings.some((f) => f.severity === 'error' && f.code === code)).toBe(true);
  });

  it.each([
    ['missing', (s: string) => s.replace(/G54D11\*[\s\S]*?G04 Rect End/, 'G04 Rect End')],
    [
      'narrowed',
      (s: string) =>
        s
          .replaceAll('2667000', '2677000')
          .replaceAll('2819400', '2809400')
          .replaceAll('76200', '66200')
          .replaceAll('1778000', '1768000')
          .replaceAll('1016000', '1026000'),
    ],
    [
      'shortened',
      (s: string) => s.replaceAll('1701800', '1681800').replaceAll('1778000', '1758000'),
    ],
    [
      'moved',
      (s: string) =>
        s
          .replaceAll('2667000', '2687000')
          .replaceAll('2819400', '2839400')
          .replaceAll('2743200', '2763200'),
    ],
  ] as const)('板内挖槽 %s', (kind, edit) => {
    const made = files().map((f) =>
      f.name.endsWith('.GKO')
        ? { name: f.name, bytes: Buffer.from(edit(new TextDecoder().decode(f.bytes))) }
        : f,
    );
    const reference = buildReference(load());
    expect(reference.cutouts).toHaveLength(2);
    const { findings } = runChecks({ package: loadPackage(made), reference });
    const slots = findings.filter((f) => f.code === 'C3');
    expect(slots).toMatchObject([{ kind, severity: 'error', at: { x_mm: 27.432, y_mm: 13.97 } }]);
    expect(slots[0]!.evidence.designWidth_mm).toBeCloseTo(1.524, 3);
    if (kind === 'narrowed') expect(slots[0]!.evidence.actualWidth_mm).toBeCloseTo(1.324, 3);
  });
  it('非金属化槽孔按刀具宽度、总长与旋转生成轮廓', () => {
    const data = load();
    const hole = (data.freePads as Record<string, unknown>[]).find((p) => p.PadNumber === 'MH1')!;
    hole.Hole = ['SLOT', 125, 175];
    hole.HoleRotation = 90;
    const reference = buildReference(data);
    expect(reference.cutouts).toHaveLength(2);
    const test = (end: string) => {
      const made = files().map((f) =>
        f.name.includes('NPTH')
          ? {
              name: f.name,
              bytes: Buffer.from(
                new TextDecoder()
                  .decode(f.bytes)
                  .replace('X31.75Y3.81', 'X31.75Y3.175G85X31.75Y' + end),
              ),
            }
          : f,
      );
      return runChecks({ package: loadPackage(made), reference }).findings.filter(
        (f) => f.code === 'C3',
      );
    };
    expect(test('4.445')).toEqual([]);
    expect(test('4.245')).toMatchObject([{ kind: 'shortened' }]);
  });
  it('轮廓无法换算时给警告，不能把开槽核对计为通过', () => {
    const data = load();
    data.fills = [
      { PrimitiveId: 'slot', Layer: 12, Net: null, ComplexPolygon: { polygonSource: ['unknown'] } },
    ];
    const reference = buildReference(data);
    expect(reference.warnings.join(' ')).toContain('slot');
    const result = runChecks({ reference, package: loadPackage(files()) });
    expect(result.checks.find((c) => c.code === 'C3')?.status).toBe('not_run');
  });
  it('叠层次序异常时报错', () => {
    const data = load();
    data.stackup.layers.reverse().forEach((layer, i) => (layer.zIndex = i));
    expect(() => buildReference(data)).toThrow(/铜层次序异常/);
  });
});
