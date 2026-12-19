import type { Finding, CheckOutcome } from '@zeroscrap/core';
import type { Inputs, Result } from './check.ts';
import { requestTopic, replyTopic, type Request, type Reply } from './messages.ts';
import { errorText, visible, severity, position, noPosition } from './model.ts';

function get<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}

const form = get<HTMLFormElement>('inputs');
const local = get<HTMLInputElement>('local');
const filter = get<HTMLSelectElement>('category');
const title = get('board');
const status = get('status');
const results = get('results');
const report = get<HTMLButtonElement>('report');
let findings: Finding[] = [];
let busy = false;
let timer: number | undefined;
let stage = '';
let connecting: number | undefined;

function lock(value: boolean) {
  busy = value;
  get<HTMLFieldSetElement>('settings').disabled = value;
  report.disabled = value;
  get('activity').hidden = !value;
  if (!value) window.clearInterval(timer);
}
function notice(text: string, error = false) {
  status.textContent = text;
  status.className = error ? 'error' : 'muted';
}
function receive(message: Reply) {
  window.clearTimeout(connecting);
  if (message.type === 'progress') {
    title.textContent = message.board;
    stage = message.stage;
    notice(stage);
    // 第一个动画帧的回调仍在绘制之前，下一帧才通知主线程开始同步计算。
    const ack = () => send({ type: 'painted', id: message.id });
    if (typeof window.requestAnimationFrame === 'function')
      window.requestAnimationFrame(() => window.requestAnimationFrame(ack));
    else window.setTimeout(ack, 50);
    return;
  }
  lock(false);
  if (message.type === 'ready') {
    title.textContent = message.board;
    notice('仅在本机运行。核验期间请勿切换文档。');
  } else if (message.type === 'done') {
    render(message.result);
    notice('展开问题可查看证据并定位到 PCB。');
  } else notice(message.text, message.type === 'error');
}
function send(message: Request) {
  try {
    eda.sys_MessageBus.publish(requestTopic, message);
  } catch (error) {
    lock(false);
    notice(errorText(error) + ' 请关闭并重新打开面板。', true);
  }
}
function detail(f: Finding) {
  const item = node('details', '');
  const summary = node('summary', '');
  summary.append(
    node('strong', severity[f.severity] + ' · ' + f.id, f.severity),
    node('span', f.message),
  );
  summary.title = f.message;
  const at = position(f);
  const location =
    at && f.at
      ? (f.approximate ? '约 ' : '') +
        f.at.x_mm +
        ', ' +
        f.at.y_mm +
        ' mm（' +
        at.x.toFixed(3) +
        ', ' +
        at.y.toFixed(3) +
        ' mil）'
      : noPosition(f);
  item.append(
    summary,
    node('p', f.message),
    node('p', [f.layer, location, ...f.nets, ...f.refs].filter(Boolean).join(' · '), 'muted'),
    node('p', '建议　' + f.hint),
    node('pre', JSON.stringify(f.evidence, null, 2)),
  );
  summary.onclick = (event) => {
    if (item.open) return;
    if (busy) {
      event.preventDefault();
      return;
    }
    lock(true);
    notice('正在定位 ' + f.id);
    send({ type: 'locate', id: f.id });
  };
  return item;
}
function list() {
  const shown = visible(findings, filter.value);
  get('issues').replaceChildren(
    ...(shown.length ? shown.map(detail) : [node('p', '此范围内没有问题。', 'muted')]),
  );
}
filter.onchange = list;

function checklist(outcome: CheckOutcome) {
  const states = { pass: '通过', fail: '失败', not_run: '未执行' };
  get('checks').replaceChildren(
    ...outcome.checks.map((c) => {
      const row = node('div', '', 'check');
      row.append(node('strong', states[c.status], c.status), node('span', c.code + '　' + c.title));
      const note = c.reason || c.coverage?.note;
      if (note) row.append(node('small', note, 'muted'));
      return row;
    }),
  );
}
function render({ board, elapsed, outcome, notes }: Result) {
  title.textContent = board;
  findings = outcome.findings;
  const counts = { error: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const skipped = outcome.checks.filter((c) => c.status === 'not_run').length;
  const verdict = get('verdict');
  verdict.textContent =
    (counts.error
      ? '发现错误，请修正后再导出'
      : counts.warning
        ? '已查项目无错误，请复核警告'
        : '已查项目无错误') + (skipped ? '，' + skipped + ' 项未执行' : '');
  verdict.className = counts.error ? 'error' : '';
  get('counts').replaceChildren(
    ...(['error', 'warning', 'info'] as const).map((k) =>
      node('strong', severity[k] + ' ' + counts[k], k),
    ),
    node('span', (elapsed / 1000).toFixed(2) + ' 秒', 'muted'),
  );
  filter.replaceChildren(new Option('全部问题（' + findings.length + '）', ''));
  for (const c of outcome.checks)
    if (findings.some((f) => f.code === c.code))
      filter.add(new Option(c.code + ' ' + c.title, c.code));
  list();
  checklist(outcome);
  const hints = node('details', '');
  hints.append(
    node('summary', '文件解析提示（' + outcome.warnings.length + '）'),
    ...outcome.warnings.map((t) => node('p', t, 'muted')),
  );
  get('notes').replaceChildren(
    ...notes.map((t) => node('p', t, 'warning')),
    ...(outcome.warnings.length ? [hints] : []),
  );
  results.hidden = false;
}
function file(id: string) {
  return get<HTMLInputElement>(id).files?.[0];
}
async function read(file: File) {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(file.name + ' 无法读取'));
    reader.readAsDataURL(file);
  });
  return {
    name: file.name,
    size: file.size,
    type: file.type,
    base64: url.slice(url.indexOf(',') + 1),
  };
}
async function inputs(): Promise<Inputs> {
  const result: Inputs = {};
  const config = file('config');
  if (config) result.config = { name: config.name, text: await config.text() };
  if (local.checked) {
    const gerber = file('gerber'),
      pnp = file('pnp'),
      bom = file('bom');
    if (!gerber) throw new Error('使用已有生产文件时，请选择 Gerber ZIP。');
    result.production = {
      gerber: await read(gerber),
      pnp: pnp && (await read(pnp)),
      bom: bom && (await read(bom)),
    };
  }
  return result;
}

local.onchange = () => {
  get('files').hidden = !local.checked;
};
form.onchange = () => {
  results.hidden = true;
};
form.onsubmit = (event) => {
  event.preventDefault();
  if (busy) return;
  results.hidden = true;
  lock(true);
  stage = '正在读取本地输入';
  notice(stage);
  const start = Date.now();
  timer = window.setInterval(
    () => notice(stage + ' · ' + Math.floor((Date.now() - start) / 1000) + ' 秒'),
    1000,
  );
  void inputs()
    .then((data) => send({ type: 'check', inputs: data }))
    .catch((error: unknown) => {
      lock(false);
      notice(errorText(error) + ' 请检查文件后重试。', true);
    });
};
report.onclick = () => {
  lock(true);
  notice('正在生成 HTML 报告…');
  send({ type: 'report' });
};
try {
  eda.sys_MessageBus.subscribe(replyTopic, receive);
  notice('正在连接编辑器…');
  connecting = window.setTimeout(
    () => notice('编辑器没有响应，请关闭面板后重新打开。', true),
    5000,
  );
  send({ type: 'ready' });
} catch (error) {
  notice(errorText(error) + ' 无法连接扩展，请检查安装后重新打开面板。', true);
}
