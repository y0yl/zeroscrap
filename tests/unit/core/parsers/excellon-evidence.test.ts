import { describe, expect, it } from 'vitest';

import { parseExcellon } from '@zeroscrap/core';

function parse(name: string, ...comments: string[]) {
  const text = ['M48', ...comments, 'METRIC', '%', 'M30', ''].join('\n');
  return parseExcellon(new TextEncoder().encode(text), name);
}

describe('Excellon 金属化与层对证据', () => {
  it.each(['NOT_PLATED', 'NOT PLATED', 'NON-PTH', 'UNPLATED', 'NON_PLATED'])(
    '否定标签 %s 不能误当作金属化证据',
    (label) => {
      expect(parse('Through.drl', ';TYPE=' + label).plated).toBe(false);
      expect(parse('board_' + label + '_Through.drl').plated).toBe(false);
    },
  );

  it('文件名、注释和 XNC §4.1 属性均保留出处，通孔与具体层对相容', () => {
    const name = 'board-NPTH_Through.drl';
    const type = ';TYPE=NON_PLATED';
    const layer = ';Layer: NPTH_Through';
    const attr = '; #@! TF.FileFunction,NonPlated,1,6,NPTH,Drill';
    const file = parse('PTH\\' + name, type, layer, attr);
    expect(file.plated).toBe(false);
    expect(file.layerPair).toEqual({ from: 1, to: 6 });
    expect(file.evidence).toMatchObject([
      { source: 'fileName', raw: name, line: null, plated: false, layerPair: 'through' },
      { source: 'comment', raw: type, line: 2, plated: false, layerPair: null },
      { source: 'comment', raw: layer, line: 3, plated: false, layerPair: 'through' },
      {
        source: 'x2',
        raw: attr,
        line: 4,
        plated: false,
        layerPair: { from: 1, to: 6 },
        span: 'through',
      },
    ]);
    expect(file.warnings).toEqual([]);
  });

  it('不采信目录、单词片段、普通说明文字或刀具属性', () => {
    const name = 'NPTH_Through/depth2026-12-18.xnc';
    const attr = '; #@! TA.AperFunction,ViaDrill';
    const file = parse(name, '; exported from PTH_Through', attr);
    expect(file.evidence).toEqual([
      { source: 'x2', raw: attr, line: 3, plated: null, layerPair: null },
    ]);
    expect(file.plated).toBeNull();
    expect(file.layerPair).toBeNull();
    expect(file.warnings).toMatchObject([
      { code: 'EXCELLON_PLATING_UNKNOWN', file: name, line: 1, count: 1 },
      { code: 'EXCELLON_LAYER_PAIR_UNKNOWN', file: name, line: 1, count: 1 },
    ]);
  });

  it('冲突按维度判断，不按多数投票或最后出现的值覆盖', () => {
    const file = parse(
      'a-pth-L01-L04.drl',
      ';TYPE=NON-PLATED',
      '; #@! TF.FileFunction,Plated,1,4,PTH',
      ';TYPE=PLATED',
    );
    expect(file.plated).toBeNull();
    expect(file.layerPair).toEqual({ from: 1, to: 4 });
    expect(file.evidence.map((item) => item.plated)).toEqual([true, false, true, true]);
    expect(file.warnings).toMatchObject([{ code: 'EXCELLON_PLATING_CONFLICT', line: 2, count: 1 }]);
  });

  it('同一来源内部出现相反的金属化标签时也警告', () => {
    for (const file of [
      parse('PTH_NPTH_Through.drl'),
      parse('board.xnc', '; #@! TF.FileFunction,NonPlated,1,4,PTH'),
    ]) {
      expect(file.plated).toBeNull();
      expect(file.warnings).toMatchObject([{ code: 'EXCELLON_PLATING_CONFLICT' }]);
    }
  });

  it('非金属化标识里的分隔空格不会把 NON 和 PLATED 拆开', () => {
    const file = parse('board.drl', ';TYPE = Non  Plated');
    expect(file.plated).toBe(false);
    expect(file.layerPair).toBeNull();
    expect(file.warnings).toMatchObject([{ code: 'EXCELLON_LAYER_PAIR_UNKNOWN' }]);
  });

  it.each([
    ['L1-L2.drl', 'Plated,1,4,PTH'],
    ['Through.drl', 'Plated,1,2,Blind'],
    ['Through.drl', 'Plated,2,3'],
    ['board.drl', 'Plated,2,3,PTH'],
    ['board.drl', 'Plated,1,3,Buried'],
  ])('层对或孔跨层范围矛盾 %s 与 %s', (name, value) => {
    const file = parse(name, ';TYPE=PLATED', '; #@! TF.FileFunction,' + value);
    expect(file.layerPair).toBeNull();
    expect(file.plated).toBe(true);
    expect(file.warnings).toMatchObject([
      { code: 'EXCELLON_LAYER_PAIR_CONFLICT', line: 3, count: 1 },
    ]);
  });

  it('埋孔、底面盲孔以明确的层号为准', () => {
    const buried = parse(
      'PTH_L2_L3.drl',
      ';LAYER_PAIR=2,3',
      '; #@! TF.FileFunction,Plated,2,3,Buried',
    );
    expect(buried.layerPair).toEqual({ from: 2, to: 3 });
    expect(buried.evidence.map((item) => item.layerPair)).toEqual(
      Array(3).fill({ from: 2, to: 3 }),
    );
    expect(buried.warnings).toEqual([]);
    const blind = parse('blind.drl', '; #@! TF.FileFunction,Plated,3,4,Blind');
    expect(blind.layerPair).toEqual({ from: 3, to: 4 });
    expect(blind.warnings).toEqual([]);
  });

  it.each(['0,3', '1,1', '3,2', '1,2.0', '1,9007199254740992'])(
    '仅知盲孔，无法从 %s 推断有效层号',
    (layers) => {
      const file = parse('Blind.drl', '; #@! TF.FileFunction,Plated,' + layers + ',Blind');
      expect(file.evidence[0]?.span).toBe('blind');
      expect(file.layerPair).toBeNull();
      expect(file.warnings).toMatchObject([{ code: 'EXCELLON_LAYER_PAIR_UNKNOWN' }]);
    },
  );
});
