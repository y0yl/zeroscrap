import { describe, expect, it } from 'vitest';

import { mergeDrillFiles, parseExcellon } from '@zeroscrap/core';

const hit = 'X1.0Y2.0';
function drill(name: string, body = hit, diameter = '0.30505', ...comments: string[]) {
  const text = [
    'M48',
    ...comments,
    'METRIC',
    'T01C' + diameter,
    '%',
    'G05',
    'T01',
    body,
    'M30',
  ].join('\n');
  return parseExcellon(new TextEncoder().encode(text), name);
}

describe('mergeDrillFiles', () => {
  it('允许空数组和不含加工对象的文件', () => {
    expect(mergeDrillFiles([])).toEqual({ holes: [], slots: [], routes: [], warnings: [] });
    expect(mergeDrillFiles([drill('PTH_Through.drl', '')])).toEqual(mergeDrillFiles([]));
  });

  it('位置精确到纳米，孔径允许相差 500 nm，保留每条来源与原始孔径', () => {
    const files = [
      drill('a-PTH_Through.drl'),
      drill('b-PTH_Through.drl', hit, '0.3048'),
      drill('c-PTH_Through.drl', hit, '0.3053'),
      drill('d-PTH_Through.drl', 'X1.000001Y2.0'),
    ];
    const merged = mergeDrillFiles(files);
    expect(merged.holes).toHaveLength(2);
    expect(merged.holes[0]).toMatchObject({
      xNm: 1_000_000,
      yNm: 2_000_000,
      diameterNm: 305_050,
      plated: true,
      layerPair: 'through',
      sources: [
        { fileIndex: 0, fileName: 'a-PTH_Through.drl', tool: 1, line: 7, diameterNm: 305_050 },
        { fileIndex: 1, fileName: 'b-PTH_Through.drl', tool: 1, line: 7, diameterNm: 304_800 },
        { fileIndex: 2, fileName: 'c-PTH_Through.drl', tool: 1, line: 7, diameterNm: 305_300 },
      ],
    });
    expect(merged.holes[1]?.xNm).toBe(1_000_001);
    expect(merged.warnings).toEqual([]);
    expect(files[0]?.holes[0]).not.toHaveProperty('sources');
  });

  it('整组极差超过 500 nm 时不通过中间直径连锁合并', () => {
    const merged = mergeDrillFiles([
      drill('a_PTH_Through.drl', hit, '0.305'),
      drill('b_PTH_Through.drl', hit, '0.3045'),
      drill('c_PTH_Through.drl', hit, '0.305001'),
    ]);
    expect(merged.holes.map((h) => h.sources.length)).toEqual([2, 1]);
    expect(merged.warnings).toMatchObject([
      { code: 'EXCELLON_DIAMETER_MISMATCH', file: 'c_PTH_Through.drl', line: 7 },
    ]);
  });

  it('同文件重复给警告，同名的不同来源按文件下标区分，换刀后仍可去重', () => {
    const name = 'PTH_Through.drl';
    const text = [
      'M48',
      'METRIC',
      'T01C0.30505',
      'T02C0.30505',
      '%',
      'G05',
      'T01',
      hit,
      'T02',
      hit,
      'M30',
    ].join('\n');
    const file = parseExcellon(new TextEncoder().encode(text), name);
    const merged = mergeDrillFiles([drill(name), file]);
    expect(merged.holes).toHaveLength(1);
    expect(merged.holes[0]?.sources.map((s) => [s.fileIndex, s.tool, s.line])).toEqual([
      [0, 1, 7],
      [1, 1, 8],
      [1, 2, 10],
    ]);
    expect(merged.warnings).toMatchObject([
      { code: 'EXCELLON_DUPLICATE_HIT', file: name, line: 10 },
    ]);
    expect(mergeDrillFiles([file]).warnings).toEqual(merged.warnings);
  });

  it('同一文件内的重复警告不受其他文件已分组孔径的影响', () => {
    function twoTools(name: string, d1: string, d2: string) {
      const text = [
        'M48',
        'METRIC',
        'T01C' + d1,
        'T02C' + d2,
        '%',
        'G05',
        'T01',
        hit,
        'T02',
        hit,
        'M30',
      ].join('\n');
      return parseExcellon(new TextEncoder().encode(text), name);
    }
    const a = twoTools('a_PTH_Through.drl', '1.0000', '1.0009');
    const b = twoTools('b_PTH_Through.drl', '1.0004', '1.0008');
    const merged = mergeDrillFiles([a, b]);
    expect(merged.holes.map((h) => h.sources.length)).toEqual([2, 2]);
    expect(merged.warnings).toMatchObject([
      { code: 'EXCELLON_DIAMETER_MISMATCH', file: a.fileName, line: 10 },
      { code: 'EXCELLON_DUPLICATE_HIT', file: b.fileName, line: 10 },
    ]);
  });

  it('多次重复时每个重复行只警告一次，保留完整行号且不改变原文件', () => {
    const file = drill('PTH_Through.drl', [hit, hit, 'X3.Y4.', hit, hit].join('\n'));
    const merged = mergeDrillFiles([file]);
    expect(merged.holes[0]?.sources.map((s) => s.line)).toEqual([7, 8, 10, 11]);
    expect(merged.warnings).toMatchObject(
      [8, 10, 11].map((line) => ({
        code: 'EXCELLON_DUPLICATE_HIT',
        file: file.fileName,
        line,
        count: 1,
      })),
    );
    expect(file.holes).toHaveLength(5);
    expect(file.warnings).toEqual([]);
  });

  it('相同位置的金属化孔、非金属化孔和金属化未知的孔分别保留', () => {
    const merged = mergeDrillFiles([
      drill('PTH_Through.drl'),
      drill('NPTH_Through.drl'),
      drill('Through.drl'),
    ]);
    expect(merged.holes.map((h) => h.plated)).toEqual([true, false, null]);
    expect(merged.warnings.map((w) => w.code)).toEqual([
      'EXCELLON_PLATING_UNKNOWN',
      'EXCELLON_PLATING_MISMATCH',
      'EXCELLON_PLATING_MISMATCH',
    ]);
  });

  it.each([
    ['PTH_L1-L2.drl', 'PTH_L1-L4.drl'],
    ['PTH_Through.drl', 'PTH_Blind_L1-L2.drl'],
    ['PTH_Through.drl', 'PTH_L2-L3.drl'],
    ['PTH_Through.drl', 'PTH.drl'],
    ['PTH_Buried_L2-L3.drl', 'PTH_Blind_L2-L3.drl'],
  ])('分别保留不同层对和不同跨层范围 %s 与 %s', (a, b) => {
    const merged = mergeDrillFiles([drill(a), drill(b)]);
    expect(merged.holes).toHaveLength(2);
    expect(merged.warnings.at(-1)).toMatchObject({
      code: 'EXCELLON_LAYER_PAIR_MISMATCH',
      file: b,
      line: 7,
    });
  });

  it('从相容来源保留具体通孔层号，双向合并均不改变输入', () => {
    const through = drill('PTH_Through.drl');
    const numbered = drill('a.xnc', hit, '0.30505', '; #@! TF.FileFunction,Plated,1,4,PTH');
    for (const files of [
      [through, numbered],
      [numbered, through],
    ]) {
      const merged = mergeDrillFiles(files);
      expect(merged.warnings).toEqual([]);
      expect(merged.holes).toMatchObject([{ plated: true, layerPair: { from: 1, to: 4 } }]);
      expect(merged.holes[0]?.sources).toHaveLength(2);
    }
    expect(through.layerPair).toBe('through');
  });

  it('证据矛盾的未知不能与单纯缺失的未知混为一组', () => {
    const files = [
      drill('PTH_Through.drl', hit, '0.30505', ';TYPE=NON_PLATED'),
      drill('Through.drl'),
      drill('other_Through.drl'),
    ];
    const merged = mergeDrillFiles(files);
    expect(merged.holes.map((h) => [h.plated, h.sources.length])).toEqual([
      [null, 1],
      [null, 2],
    ]);
    expect(merged.warnings.map((w) => w.code)).toEqual([
      'EXCELLON_PLATING_CONFLICT',
      'EXCELLON_PLATING_UNKNOWN',
      'EXCELLON_PLATING_UNKNOWN',
      'EXCELLON_EVIDENCE_CONFLICT',
    ]);
  });

  it('G85 首尾互换仍为同一槽，任一端不同则另计', () => {
    const merged = mergeDrillFiles([
      drill('a_PTH_Through.drl', 'X1.Y2.G85X3.Y2.'),
      drill('b_PTH_Through.drl', 'X3.Y2.G85X1.Y2.\nX3.Y2.G85X1.Y3.'),
    ]);
    expect(merged.slots.map((s) => s.sources.length)).toEqual([2, 1]);
    expect(merged.holes).toEqual([]);
    expect(merged.warnings.map((w) => w.code)).toEqual(['EXCELLON_G85', 'EXCELLON_G85']);
  });

  it('铣削路径可整体反向，反向时圆弧也必须换向，不能按端点合并不同路径', () => {
    const forward = 'G00X0.Y0.\nM15\nG01X2.Y0.\nG02X4.Y0.A1.\nM16';
    const reverse = 'G00X4.Y0.\nM15\nG03X2.Y0.A1.\nG01X0.Y0.\nM16';
    const merged = mergeDrillFiles([
      drill('a_PTH_Through.xnc', forward),
      drill('b_PTH_Through.xnc', reverse),
      drill('c_PTH_Through.xnc', reverse.replace('G03', 'G02')),
      drill('d_PTH_Through.xnc', forward.replace('A1.', 'A2.')),
    ]);
    expect(merged.routes.map((r) => r.sources.length)).toEqual([2, 1, 1]);
    expect(merged.routes[0]?.segments[1]).toMatchObject({ kind: 'arc', clockwise: true });
    expect(merged.warnings).toEqual([]);
  });
});
