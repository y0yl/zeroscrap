import { describe, expect, it } from 'vitest';

import { createDesign, SIZES, type BoardSpec } from '@zeroscrap/bench';

const specs: BoardSpec[] = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seed) =>
  ([2, 4] as const).flatMap((copperLayers) =>
    (['S', 'M', 'L'] as const).map((size) => ({ seed, copperLayers, size })),
  ),
);

describe('语料板设计', () => {
  it('同一规格每次得到相同的设计，不同种子不同', () => {
    const spec: BoardSpec = { seed: 1, copperLayers: 2, size: 'M' };
    expect(createDesign(spec)).toEqual(createDesign(spec));
    expect(createDesign({ ...spec, seed: 2 }).schematic).not.toEqual(createDesign(spec).schematic);
  });

  it.each(specs)('种子 $seed，$copperLayers 层，$size 档：设计自洽', (spec) => {
    const { name, schematic, layout } = createDesign(spec);
    expect(name).toBe(`ZS-S${spec.seed}-${spec.copperLayers}L-${spec.size}`);
    expect(schematic.parts).toHaveLength(SIZES[spec.size]);
    expect(Object.keys(layout.placements).sort()).toEqual(
      schematic.parts.map((p) => p.designator).sort(),
    );
    // 每个引脚最多属于一个网络，每个网络至少两个引脚。
    const pins = Object.values(schematic.nets).flat();
    expect(new Set(pins).size).toBe(pins.length);
    for (const refs of Object.values(schematic.nets)) expect(refs.length).toBeGreaterThan(1);
    // 内层走信号时器件全在顶层，见 design.ts 的说明。
    if (layout.routedCopperLayers === 4)
      expect(Object.values(layout.placements).every((p) => p.layer === 1)).toBe(true);
    const { x, y, w, h } = layout.outline;
    for (const p of Object.values(layout.placements)) {
      expect(p.x).toBeGreaterThan(x);
      expect(p.x).toBeLessThan(x + w);
      expect(p.y).toBeLessThan(y);
      expect(p.y).toBeGreaterThan(y - h);
    }
  });

  it('种子范围内两种四层板、底层器件和挖槽都会出现', () => {
    const boards = specs.map(createDesign).map((d) => d.layout);
    const four = boards.filter((b) => b.copperLayers === 4);
    expect(new Set(four.map((b) => b.routedCopperLayers))).toEqual(new Set([2, 4]));
    expect(boards.some((b) => Object.values(b.placements).some((p) => p.layer === 2))).toBe(true);
    expect(boards.some((b) => b.cutouts.length)).toBe(true);
  });
});
