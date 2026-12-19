import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { templatePath } from '@zeroscrap/eda';

// 只执行仓库内固定模板，用模拟接口检查写入边界，不连接编辑器。
const template = new Script(
  '(async()=>{\n' + readFileSync(templatePath('corpus/set-bom-flag'), 'utf8') + '\n})()',
);
function fixture() {
  const board = 'ZS-S1-2L-M';
  const args = { board, ref: 'R7' };
  const original = { name: board, pcb: { uuid: 'original' }, schematic: { uuid: 'sch' } };
  const copy = { name: board + '_1', pcb: { uuid: 'copy' }, schematic: { uuid: 'sch-copy' } };
  const component = {
    getState_Designator: () => 'R7',
    getState_PrimitiveId: () => 'id7',
    getState_AddIntoBom: () => true,
  };
  const state = { project: 'ZeroScrap-Scratch', active: 'copy', readBack: false };
  const save = vi.fn(() => true);
  const copyBoard = vi.fn(() => copy.name);
  const modify = vi.fn(() => ({ ...component, getState_AddIntoBom: () => false }));
  const get = vi.fn(() => ({ ...component, getState_AddIntoBom: () => state.readBack }));
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: () => ({ uuid: 'scratch', friendlyName: state.project }),
      waitForReady: () => true,
    },
    dmt_Board: { getAllBoardsInfo: () => [original, copy], copyBoard },
    dmt_EditorControl: {
      openDocument: () => 'tab',
      waitForDocumentReady: () => true,
      activateDocument: () => true,
    },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: state.active, tabId: 'tab' }) },
    pcb_PrimitiveComponent: { getAll: () => [component], modify, get },
    pcb_Document: { save },
  };
  const run = () => template.runInNewContext({ eda, __CLI__: { args } }) as Promise<unknown>;
  return { run, copy, copyBoard, modify, get, save, state, args };
}

describe('不贴件模板（模拟 EDA）', () => {
  it('非草稿工程、非语料板禁止复制', async () => {
    const f = fixture();
    f.state.project = 'other';
    await expect(f.run()).rejects.toThrow(/拒绝写入/);
    f.state.project = 'ZeroScrap-Scratch';
    f.args.board = 'other';
    await expect(f.run()).rejects.toThrow(/语料板/);
    expect(f.copyBoard).not.toHaveBeenCalled();
  });
  it('PCB 未分离或当前焦点还在原板时禁止修改', async () => {
    const f = fixture();
    f.copy.pcb.uuid = 'original';
    await expect(f.run()).rejects.toThrow(/同一份 PCB/);
    f.copy.pcb.uuid = 'copy';
    f.state.active = 'original';
    await expect(f.run()).rejects.toThrow(/当前文档/);
    expect(f.modify).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });
  it('修改只传 addIntoBom，重新读取并确认后才保存', async () => {
    const f = fixture();
    await expect(f.run()).resolves.toMatchObject({
      board: 'ZS-S1-2L-M_1',
      ref: 'R7',
      addIntoBom: false,
    });
    expect(f.modify).toHaveBeenCalledExactlyOnceWith('id7', { addIntoBom: false });
    expect(f.get).toHaveBeenCalledExactlyOnceWith('id7');
    expect(f.get).toHaveBeenCalledAfter(f.modify);
    expect(f.save).toHaveBeenCalledAfter(f.get);
  });
  it('即使 modify 返回 false 标记，回读仍在 BOM 时也不能保存', async () => {
    const f = fixture();
    f.state.readBack = true;
    await expect(f.run()).rejects.toThrow(/回读失败/);
    expect(f.save).not.toHaveBeenCalled();
  });
});
