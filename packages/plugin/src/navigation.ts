import type { Finding } from '@zeroscrap/core';
import { errorText, position, noPosition } from './model.ts';
import type { Run } from './check.ts';

export async function restore(tab?: string) {
  if (tab && !(await eda.dmt_EditorControl.activateDocument(tab)))
    throw new Error('返回原文档失败，请手动切回原标签页。');
}

export interface Step {
  action: string;
  value?: boolean | string;
  error?: string;
}

export function navigation({ pcbUuid, components }: Pick<Run, 'pcbUuid' | 'components'>) {
  const active = new Set<string>();
  let selected = false;
  async function move(f?: Finding) {
    const steps: Step[] = [];
    const notes: string[] = [];
    async function step(action: string, work: () => Promise<boolean | string | undefined>) {
      try {
        const value = await work();
        steps.push({ action, value });
        if (value) return value;
        notes.push(action + '失败');
      } catch (error) {
        steps.push({ action, error: String(error) });
        notes.push(action + '失败，' + errorText(error));
      }
      return false;
    }
    const tab = await step('打开 PCB', () => eda.dmt_EditorControl.openDocument(pcbUuid));
    if (
      typeof tab !== 'string' ||
      !(await step('等待 PCB 就绪', () =>
        eda.dmt_EditorControl.waitForDocumentReady(tab, 60000),
      )) ||
      !(await step('激活 PCB', () => eda.dmt_EditorControl.activateDocument(tab)))
    )
      return { steps, notes };
    for (const net of active) {
      if (await step('清除高亮 ' + net, () => eda.pcb_Net.unhighlightNet(net))) active.delete(net);
    }
    if (selected && (await step('清除选择', () => eda.pcb_SelectControl.clearSelected())))
      selected = false;
    if (!f || notes.length) return { steps, notes };
    const at = position(f);
    if (at) await step('跳转坐标', () => eda.pcb_Document.navigateToCoordinates(at.x, at.y));
    else notes.push(noPosition(f));
    for (const net of new Set(f.nets.filter(Boolean))) {
      if (await step('高亮 ' + net, () => eda.pcb_Net.highlightNet(net))) active.add(net);
    }
    const ids = new Set<string>();
    for (const ref of f.refs) {
      // 网表和连通性问题可能指向位号下的某个引脚。
      const id = components.get(ref) ?? components.get(ref.split('.')[0]!);
      if (id) ids.add(id);
      else notes.push('未找到器件 ' + ref);
    }
    if (ids.size)
      selected = !!(await step('选中器件', () =>
        eda.pcb_SelectControl.doSelectPrimitives([...ids]),
      ));
    return { steps, notes };
  }
  async function clear() {
    if (!selected && !active.size) return;
    const original = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    try {
      const { notes } = await move();
      if (notes.length) throw new Error(notes.join('；'));
    } finally {
      if (original?.uuid !== pcbUuid) await restore(original?.tabId);
    }
  }
  return { move, clear };
}
