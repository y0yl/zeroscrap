/// <reference types="@jlceda/pro-api-types" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Finding } from '@zeroscrap/core';
import { visible, position } from '../../../packages/plugin/src/model.ts';
import { navigation } from '../../../packages/plugin/src/navigation.ts';

const sample: Finding = {
  id: 'N1-001',
  code: 'N1',
  kind: 'gap',
  severity: 'error',
  message: '断路',
  layer: 'TOP',
  at: { x_mm: 2.54, y_mm: -5.08 },
  refs: ['R1.1', 'R1'],
  nets: ['A', 'B'],
  evidence: {},
  hint: '检查走线',
};

it('按严重度排序，按类别过滤，保留 mm 坐标的 Y 方向', () => {
  const items: Finding[] = [
    { ...sample, severity: 'info' },
    { ...sample, severity: 'warning', code: 'N2' },
    sample,
  ];
  expect(visible(items).map((f) => f.severity)).toEqual(['error', 'warning', 'info']);
  expect(visible(items, 'N1')).toEqual([sample, items[0]]);
  expect(position(sample)).toEqual({ x: 100, y: -200 });
});

function mockCanvas() {
  const calls: unknown[][] = [];
  const record = (name: string, value: boolean | string = true) =>
    vi.fn((...args: unknown[]) => {
      calls.push([name, ...args]);
      return Promise.resolve(value);
    });
  const api = {
    dmt_EditorControl: {
      openDocument: record('open', 'tab'),
      waitForDocumentReady: record('ready'),
      activateDocument: record('focus'),
    },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: 'other', tabId: 'original' }) },
    pcb_Document: { navigateToCoordinates: record('go') },
    pcb_Net: { highlightNet: record('highlight'), unhighlightNet: record('clear') },
    pcb_SelectControl: { doSelectPrimitives: record('select'), clearSelected: record('deselect') },
  };
  vi.stubGlobal('eda', api);
  return { calls, api, nav: navigation({ pcbUuid: 'pcb', components: new Map([['R1', 'part']]) }) };
}
describe('画布定位（mock EDA）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('切板、跳转、高亮、选择，下一条先清上次标记，关闭后恢复用户所在标签', async () => {
    const { calls, nav } = mockCanvas();
    const focus = [
      ['open', 'pcb'],
      ['ready', 'tab', 60000],
      ['focus', 'tab'],
    ];
    expect((await nav.move(sample)).notes).toEqual([]);
    expect(calls.splice(0)).toEqual([
      ...focus,
      ['go', 100, -200],
      ['highlight', 'A'],
      ['highlight', 'B'],
      ['select', ['part']],
    ]);
    const next = await nav.move({ ...sample, code: 'N4', at: null, nets: ['C'] });
    expect(next.notes.join()).toMatch(/网表差异/);
    expect(calls.splice(0)).toEqual([
      ...focus,
      ['clear', 'A'],
      ['clear', 'B'],
      ['deselect'],
      ['highlight', 'C'],
      ['select', ['part']],
    ]);
    await nav.clear();
    expect(calls).toEqual([...focus, ['clear', 'C'], ['deselect'], ['focus', 'original']]);
  });
  it('激活失败不碰别的板，跳转、选择和高亮的失败逐项返回', async () => {
    const { calls, api, nav } = mockCanvas();
    api.dmt_EditorControl.activateDocument.mockResolvedValueOnce(false);
    expect((await nav.move(sample)).notes).toEqual(['激活 PCB失败']);
    expect(calls).toHaveLength(2);
    api.pcb_Document.navigateToCoordinates.mockResolvedValueOnce(false);
    api.pcb_Net.highlightNet.mockRejectedValueOnce(new Error('未知网络'));
    api.pcb_SelectControl.doSelectPrimitives.mockResolvedValueOnce(false);
    const result = await nav.move(sample);
    expect(result.notes.join()).toMatch(/跳转坐标失败.*未知网络.*选中器件失败/);
    expect(result.steps.filter((s) => s.value === false)).toHaveLength(2);
    api.pcb_Net.unhighlightNet.mockResolvedValueOnce(false);
    expect((await nav.move(sample)).notes).toEqual(['清除高亮 B失败']);
    expect(api.pcb_Document.navigateToCoordinates).toHaveBeenCalledTimes(1);
  });
});
