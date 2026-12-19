import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { templatePath } from '@zeroscrap/eda';
import { describe, expect, it, vi } from 'vitest';

// 只执行固定模板，模拟编辑器的工程、文档焦点与回读结果。
const script = new Script(
  '(async()=>{\n' + readFileSync(templatePath('corpus/move-component'), 'utf8') + '\n})()',
);

function fixture() {
  const args = { board: 'ZS-S1-2L-M', ref: 'R2', x: 120, y: -100, dx: 5, dy: 0 };
  const original = { name: args.board, pcb: { uuid: 'pcb' }, schematic: { uuid: 'sch' } };
  const copy = { name: args.board + '_1', pcb: { uuid: 'copy' }, schematic: { uuid: 'copy-sch' } };
  const state = { project: 'ZeroScrap-Scratch', active: 'copy', readX: 125 };
  const component = {
    getState_Designator: () => 'R2',
    getState_PrimitiveId: () => 'part',
    getState_X: () => 120,
    getState_Y: () => -100,
  };
  const copyBoard = vi.fn(() => copy.name);
  const modify = vi.fn();
  const get = vi.fn(() => ({ ...component, getState_X: () => state.readX }));
  const rebuild = vi.fn();
  const save = vi.fn(() => true);
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: () => ({ friendlyName: state.project, uuid: 'scratch' }),
      waitForReady: () => true,
    },
    dmt_Board: { getAllBoardsInfo: () => [original, copy], copyBoard },
    dmt_EditorControl: {
      openDocument: () => 'tab',
      activateDocument: () => true,
      waitForDocumentReady: () => true,
    },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: state.active, tabId: 'tab' }) },
    pcb_PrimitiveComponent: { getAll: () => [component], modify, get },
    pcb_PrimitivePour: { rebuildAllCopperRegions: rebuild },
    pcb_Document: { save },
  };
  const run = () => script.runInNewContext({ eda, __CLI__: { args } }) as Promise<unknown>;
  return { args, copy, state, run, copyBoard, modify, get, rebuild, save };
}

describe('移动器件模板（模拟 EDA）', () => {
  it('限定草稿工程、语料板和单轴位移', async () => {
    const f = fixture();
    f.state.project = 'other';
    await expect(f.run()).rejects.toThrow(/拒绝写入/);
    f.state.project = 'ZeroScrap-Scratch';
    f.args.dy = 1;
    await expect(f.run()).rejects.toThrow(/移动参数/);
    f.args.board = 'other';
    await expect(f.run()).rejects.toThrow(/语料板/);
    expect(f.copyBoard).not.toHaveBeenCalled();
  });
  it('副本不独立、焦点错位或旧坐标不符都禁止修改', async () => {
    const f = fixture();
    f.copy.pcb.uuid = 'pcb';
    await expect(f.run()).rejects.toThrow(/同一份 PCB/);
    f.copy.pcb.uuid = 'copy';
    f.state.active = 'pcb';
    await expect(f.run()).rejects.toThrow(/当前文档/);
    f.state.active = 'copy';
    f.args.x++;
    await expect(f.run()).rejects.toThrow(/移动前坐标/);
    expect(f.modify).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });
  it('修改后回读，重铺后确认仍在副本才保存', async () => {
    const f = fixture();
    await expect(f.run()).resolves.toMatchObject({
      board: f.copy.name,
      pcbUuid: 'copy',
      ref: 'R2',
    });
    expect(f.modify).toHaveBeenCalledExactlyOnceWith('part', { x: 125, y: -100 });
    expect(f.get).toHaveBeenCalledAfter(f.modify);
    expect(f.rebuild).toHaveBeenCalledAfter(f.get);
    expect(f.save).toHaveBeenCalledAfter(f.rebuild);
  });
  it('回读失败或重铺后切换文档时不保存', async () => {
    const f = fixture();
    f.state.readX = 120;
    await expect(f.run()).rejects.toThrow(/回读失败/);
    expect(f.rebuild).not.toHaveBeenCalled();
    f.state.readX = 125;
    f.rebuild.mockImplementation(() => {
      f.state.active = 'pcb';
    });
    await expect(f.run()).rejects.toThrow(/当前文档/);
    expect(f.save).not.toHaveBeenCalled();
  });
});
