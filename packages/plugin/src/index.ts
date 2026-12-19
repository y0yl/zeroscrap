import { currentBoard, verify, type Run } from './check.ts';
import { errorText } from './model.ts';
import { navigation } from './navigation.ts';
import { requestTopic, replyTopic, type Request, type Reply } from './messages.ts';
import manifest from '../package.json' with { type: 'json' };

const { version } = manifest;
export const PLUGIN_VERSION = version;

export function about() {
  eda.sys_Dialog.showInformationMessage(
    '零废板 ZeroScrap ' +
      version +
      '\n在本机对照工程核验生产文件。核验只读，未执行的检查仍需人工复核。',
    '关于零废板',
  );
}

export async function checkBoard(board: string) {
  const { result } = await verify({ name: board });
  return result;
}

// 控制 CLI 返回值大小，详细证据由扩展入口 checkBoard 返回。
export async function probe(board: string) {
  const run = await verify({ name: board });
  const { findings, checks } = run.result.outcome;
  const finding = findings.find((f) => f.at);
  const nav = navigation(run);
  const location = finding ? await nav.move(finding) : { steps: [], notes: ['没有带坐标的问题'] };
  return {
    board: run.result.board,
    elapsed: run.result.elapsed,
    count: findings.length,
    checks: Object.fromEntries(checks.map((c) => [c.code, c.status])),
    finding: finding
      ? { id: finding.id, at: finding.at, nets: finding.nets, refs: finding.refs }
      : null,
    ...location,
  };
}

let opened = false;

export async function openPanel() {
  if (opened) {
    eda.sys_Dialog.showInformationMessage('核验面板已打开，请展开面板。', '零废板');
    return;
  }
  opened = true;
  let run: Run | undefined;
  let nav: ReturnType<typeof navigation> | undefined;
  let pending = Promise.resolve();
  const reply = (message: Reply) => eda.sys_MessageBus.publish(replyTopic, message);
  let sequence = 0;
  let painted: (() => void) | undefined;
  let closed = false;
  async function progress(board: string, stage: string) {
    if (closed) throw new Error('核验面板已关闭');
    const id = ++sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        painted = resolve;
        timer = setTimeout(() => reject(new Error('面板未响应，请展开面板后重试。')), 10000);
        reply({ type: 'progress', board, stage, id });
      });
    } finally {
      clearTimeout(timer);
      painted = undefined;
    }
    if (closed) throw new Error('核验面板已关闭');
  }
  async function handle(message: Exclude<Request, { type: 'painted' }>) {
    switch (message.type) {
      case 'ready':
        reply({ type: 'ready', board: (await currentBoard()).name });
        return;
      case 'check': {
        await nav?.clear();
        run = undefined;
        nav = undefined;
        const target = await currentBoard();
        run = await verify(target, message.inputs, (stage) => progress(target.name, stage));
        nav = navigation(run);
        reply({ type: 'done', result: run.result });
        return;
      }
      case 'locate': {
        const f = run?.result.outcome.findings.find((f) => f.id === message.id);
        if (!nav || !f) throw new Error('问题已失效，请重新核验。');
        const { notes } = await nav.move(f);
        reply({
          type: notes.length ? 'error' : 'notice',
          text: notes.join('；') || '已在 PCB 定位 ' + f.id,
        });
        return;
      }
      case 'report': {
        if (!run) throw new Error('请先核验。');
        const html = run.report();
        await eda.sys_FileSystem.saveFile(
          new Blob([html], { type: 'text/html;charset=utf-8' }),
          'zeroscrap-report.html',
        );
        reply({ type: 'notice', text: '已调用保存对话框，请在所选目录确认报告。' });
      }
    }
  }
  const task = eda.sys_MessageBus.subscribe(requestTopic, (message: Request) => {
    // 绘制回执不能在等待它的核验任务后面排队。
    if (message.type === 'painted') {
      if (message.id === sequence) painted?.();
      return;
    }
    pending = pending
      .then(() => handle(message))
      .catch((error: unknown) => {
        if (!closed)
          reply({
            type: 'error',
            text: errorText(error),
          });
      });
  });
  async function close() {
    closed = true;
    painted?.();
    task.cancel();
    try {
      await pending;
      await nav?.clear();
    } catch (error) {
      eda.sys_Dialog.showInformationMessage(errorText(error) + ' 请手动清除高亮和选择。', '零废板');
    } finally {
      opened = false;
    }
    return true;
  }
  try {
    const ok = await eda.sys_IFrame.openIFrame('/iframe/index.html', 520, 700, 'zeroscrap-panel', {
      title: '零废板 · 生产包核验',
      maximizeButton: true,
      minimizeButton: true,
      grayscaleMask: false,
      onBeforeCloseCallFn: close,
    });
    if (!ok) throw new Error('未能打开核验面板');
  } catch (error) {
    await close();
    eda.sys_Dialog.showInformationMessage(
      errorText(error) + ' 请检查扩展安装并重新打开。',
      '零废板',
    );
  }
}
