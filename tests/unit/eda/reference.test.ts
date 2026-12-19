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

  it('删掉一份钻孔坐标后报断路，说明结论确实取决于文件', () => {
    const made = files().map((f) =>
      /PTH_Through/.test(f.name) && !/NPTH/.test(f.name)
        ? {
            name: f.name,
            bytes: new TextEncoder().encode(
              new TextDecoder().decode(f.bytes).replace(/^X.*\r?\n/gm, ''),
            ),
          }
        : f,
    );
    const { findings } = runChecks({
      package: loadPackage(made),
      reference: buildReference(load()),
    });
    expect(findings.some((f) => f.severity === 'error' && f.code === 'N1')).toBe(true);
  });

  it('叠层次序异常时报错', () => {
    const data = load();
    data.stackup.layers.reverse().forEach((layer, i) => (layer.zIndex = i));
    expect(() => buildReference(data)).toThrow(/铜层次序异常/);
  });
});
