import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { classifyFile, runChecks, loadPackage, ParseError, unzipPackage } from '@zeroscrap/core';

import { filesOf, referenceOf, sample } from './board.ts';

const load = (edit: (files: ReturnType<typeof filesOf>) => ReturnType<typeof filesOf>) => () =>
  loadPackage(edit(filesOf(sample(4))));

describe('生产包分派', () => {
  it.each([
    ['dir/Gerber_TopLayer.GTL', { kind: 'copper', side: 'top' }],
    ['Gerber_BottomLayer.gbl', { kind: 'copper', side: 'bottom' }],
    ['Gerber_InnerLayer2.G2', { kind: 'copper', side: 'inner', index: 2 }],
    ['Gerber_BoardOutlineLayer.GKO', { kind: 'outline' }],
    ['Drill_PTH_Through.DRL', { kind: 'drill' }],
    ['Gerber_BottomPasteMaskLayer.GBP', { kind: 'paste', side: 'bottom' }],
    ['top.gtp', { kind: 'paste', side: 'top' }],
    ['PCB下单必读.txt', { kind: 'ignored' }],
    ['FlyingProbeTesting.json', { kind: 'ignored' }],
  ])('%s', (name, role) => expect(classifyFile(name)).toEqual(role));

  it('铜层从顶到底排列，与文件次序无关', () => {
    const pack = loadPackage(filesOf(sample(4)).reverse());
    expect(pack.copper.map((c) => c.fileName)).toEqual([
      'top.GTL',
      'inner.G1',
      'inner.G2',
      'bottom.GBL',
    ]);
  });

  it.each([
    ['缺底层', load((f) => f.filter((x) => x.name !== 'bottom.GBL')), /缺少底层铜/],
    ['内层不连续', load((f) => f.filter((x) => x.name !== 'inner.G1')), /缺少第 1 个内层/],
    ['缺板框', load((f) => f.filter((x) => x.name !== 'outline.GKO')), /缺少板框层/],
    ['缺钻孔', load((f) => f.filter((x) => x.name !== 'pth.DRL')), /缺少金属化钻孔数据/],
  ])('%s时报告 F1 并跳过连通性', (_, load, reason) => {
    const result = runChecks({ package: load(), reference: referenceOf(sample(4)) });
    expect(result.findings.filter((f) => f.code === 'F1')).toMatchObject([{ severity: 'error' }]);
    expect(result.findings.find((f) => f.code === 'F1')?.message).toMatch(reason);
    for (const code of ['N1', 'N2', 'N3', 'N5'])
      expect(result.checks.find((c) => c.code === code)?.status).toBe('not_run');
  });
  it.each([
    ['无生产文件', load(() => []), /未识别/],
    ['铜层重复', load((f) => [...f, { ...f[0]!, name: 'copy.GTL' }]), /铜层重复/],
  ])('%s时报错，不带着残缺的包继续', (_, run, reason) => {
    expect(run).toThrow(ParseError);
    expect(run).toThrow(reason);
  });

  it('压缩包能展开，损坏时报出文件名', () => {
    const zip = zipSync({ 'a/': new Uint8Array(), 'a/top.GTL': new Uint8Array([1, 2]) });
    expect(unzipPackage(zip, 'x.zip').map((f) => f.name)).toEqual(['a/top.GTL']);
    expect(() => unzipPackage(new Uint8Array([1, 2, 3]), 'bad.zip')).toThrow(/bad\.zip/);
  });

  it('同名条目不得静默覆盖前一层', () => {
    const zip = Buffer.from(
      zipSync({ 'a.GTL': new Uint8Array([1]), 'b.GTL': new Uint8Array([2]) }),
    );
    // 同时改本地文件头和中央目录，构造两个同名文件。
    for (let i = zip.indexOf('b.GTL'); i !== -1; i = zip.indexOf('b.GTL')) zip[i] = 97;
    expect(() => unzipPackage(zip, 'x.zip')).toThrow(/x\.zip.*重复.*a\.GTL/);
  });
});
