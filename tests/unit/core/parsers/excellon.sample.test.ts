import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { mergeDrillFiles, ParseError, parseExcellon } from '@zeroscrap/core';

// 嘉立创 EDA 专业版 4.1.128 导出。解压后的样本已入库；目录存在时缺少任一文件都应失败。
const directory = new URL(
  '../../../../runs/spike-eda/2026-12-18T06-07-40/files/gerber/',
  import.meta.url,
);
const npth = 'Drill_NPTH_Through.DRL';
const pth = 'Drill_PTH_Through.DRL';
const via = 'Drill_PTH_Through_Via.DRL';
const names = [npth, pth, via];

function load(name: string) {
  return readFileSync(new URL(name, directory));
}

function parse(name: string) {
  return parseExcellon(load(name), name);
}

function checkInput(bytes: Uint8Array, name: string) {
  try {
    parseExcellon(bytes, name);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error.file).toBe(name);
    expect(error.line).toBeGreaterThanOrEqual(1);
    expect(error.code).toBeTruthy();
    expect(error.reason).toMatch(/[\u4e00-\u9fff]/);
  }
}

describe.skipIf(!existsSync(directory))('Excellon（ZeroScrap-Scratch 实际导出）', () => {
  const viaHole = { tool: 1, diameterNm: 305_050, xNm: 20_216_060, yNm: 14_593_790 };
  const slot = {
    tool: 2,
    diameterNm: 1_016_000,
    line: 19,
    start: { xNm: 32_766_000, yNm: 15_240_000 },
    end: { xNm: 30_734_000, yNm: 15_240_000 },
  };

  it('NPTH 通孔按显式小数点读取，孔径为 3.175 mm', () => {
    expect(parse(npth)).toMatchObject({
      fileName: npth,
      plated: false,
      layerPair: 'through',
      tools: [{ tool: 1, diameterNm: 3_175_000, line: 8 }],
      holes: [{ tool: 1, diameterNm: 3_175_000, line: 13, xNm: 31_750_000, yNm: 3_810_000 }],
      slots: [],
      routes: [],
    });
  });

  it('PTH 包含一个过孔、一个 G85 槽和两个器件孔，过孔文件另列同一过孔', () => {
    expect(parse(pth)).toMatchObject({
      fileName: pth,
      plated: true,
      layerPair: 'through',
      tools: [
        { tool: 1, diameterNm: 305_050, line: 8 },
        { tool: 2, diameterNm: 1_016_000, line: 10 },
        { tool: 3, diameterNm: 1_200_000, line: 12 },
      ],
      holes: [
        { ...viaHole, line: 17 },
        { tool: 3, diameterNm: 1_200_000, line: 21, xNm: 3_810_000, yNm: 10_160_000 },
        { tool: 3, diameterNm: 1_200_000, line: 22, xNm: 6_350_000, yNm: 10_160_000 },
      ],
      slots: [slot],
      routes: [],
    });
    expect(parse(via)).toMatchObject({
      fileName: via,
      plated: true,
      layerPair: 'through',
      tools: [{ tool: 1, diameterNm: 305_050, line: 8 }],
      holes: [{ ...viaHole, line: 13 }],
      slots: [],
      routes: [],
    });
  });

  it('合并保留四个圆孔、一个槽孔及过孔的两个来源', () => {
    const merged = mergeDrillFiles(names.map(parse));
    expect(merged.holes).toHaveLength(4);
    expect(merged.slots).toMatchObject([slot]);
    expect(merged.routes).toHaveLength(0);
    const hole = merged.holes.find((item) => item.xNm === viaHole.xNm && item.yNm === viaHole.yNm);
    expect(hole).toMatchObject({ ...viaHole, plated: true, layerPair: 'through' });
    expect(hole?.sources).toHaveLength(2);
    expect(hole?.sources.find((source) => source.fileName === pth)).toMatchObject({
      tool: 1,
      diameterNm: 305_050,
      line: 17,
    });
    expect(hole?.sources.find((source) => source.fileName === via)).toMatchObject({
      tool: 1,
      diameterNm: 305_050,
      line: 13,
    });
  });

  it.each(names)('%s 在每个字节前截断，只能成功或抛 ParseError', (name) => {
    const bytes = load(name);
    for (let end = 0; end < bytes.length; end++) checkInput(bytes.subarray(0, end), name);
  });

  it('固定种子逐字节替换四轮，每次恰好改动一个字节', () => {
    let seed = 0x5a45524f;
    let count = 0;
    for (const name of names) {
      const original = load(name);
      for (let round = 0; round < 4; round++) {
        for (const [offset, byte] of original.entries()) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const bytes = Uint8Array.from(original);
          bytes[offset] = byte ^ (1 + (seed % 255));
          checkInput(bytes, name);
          count++;
        }
      }
    }
    expect(count).toBeGreaterThanOrEqual(2000);
  });
});
