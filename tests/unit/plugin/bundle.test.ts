import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { Linter } from 'eslint';
import { expect, it, beforeAll, describe } from 'vitest';
import { unzipSync } from 'fflate';
import globals from 'globals';
import type * as Plugin from '../../../packages/plugin/src/index.ts';
import type { Request, Reply } from '../../../packages/plugin/src/messages.ts';
import project from '../../../package.json' with { type: 'json' };
import { liveInput, type ProductionExport } from '@zeroscrap/eda';
import { liveInput as browserInput } from '@zeroscrap/eda/production';
import { checkExport } from '@zeroscrap/cli/check';
import manifest from '../../../packages/plugin/package.json' with { type: 'json' };
import { mockEditor, fixture } from './mock.ts';

const folder = 'packages/plugin/build/';
function build() {
  execFileSync(process.execPath, ['packages/plugin/build.mjs']);
  return readFileSync(folder + 'zeroscrap_v' + manifest.version + '.eext');
}
let archive: Buffer;
let main: string;
let probe: string;
beforeAll(() => {
  archive = build();
  main = new TextDecoder().decode(unzipSync(archive)['dist/index.js']);
  probe = readFileSync(folder + 'verify-board.js', 'utf8');
});
it('扩展可复现，页面资源完整，打包脚本没有工程写入、下单或外部请求', () => {
  expect(archive.equals(build())).toBe(true);
  const entries = unzipSync(archive);
  const read = (name: string) => new TextDecoder().decode(entries[name]);
  const metadata: unknown = JSON.parse(read('extension.json'));
  expect(metadata).not.toHaveProperty('icon');
  expect(metadata).toMatchObject({
    entry: './dist/index',
    categories: 'PCB',
    engines: { eda: '^4.1.128' },
    images: { logo: './images/logo.png' },
    repository: project.repository.url,
    homepage: project.repository.url.replace(/\.git$/, ''),
    bugs: project.repository.url.replace(/\.git$/, '/issues'),
    activationEvents: {},
    dependentExtensions: {},
    version: manifest.version,
    headerMenus: {
      pcb: [{ title: '零废板', menuItems: [{ registerFn: 'openPanel' }, { registerFn: 'about' }] }],
    },
  });
  expect(Buffer.from(entries['images/logo.png']!).readUInt32BE(16)).toBe(512);
  const html = read('iframe/index.html');
  // 编辑器用 blob 地址加载页面，只替换以 / 开头、从扩展根目录算起的引用。
  const links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
  expect(links).toEqual(['/iframe/panel.css', '/iframe/panel.js']);
  for (const link of links) expect(entries).toHaveProperty([link.slice(1)]);
  for (const code of [
    probe,
    ...Object.keys(entries)
      .filter((name) => /\.(js|html|css)$/.test(name))
      .map(read),
  ]) {
    expect(
      code.match(
        /\b(?:place\w*Order|setCanvasOrigin|\w*Payment|saveFileToFileSystem|fetch|XMLHttpRequest|WebSocket)\b/gi,
      ),
    ).toBeNull();
    expect(
      code.match(
        /\b(?:eda\.\w+|md)\s*\.\s*(?:create|modify|delete|save(?!File\b)|update|remove|importChanges)\w*\s*\(/g,
      ),
    ).toBeNull();
  }
  expect(main).toContain('eda.sys_FileSystem.saveFile(');
  expect(main).toContain('edaEsbuildExportName');
});
it('两个入口都在 IIFE 内缓存内建对象，核验代码不再访问同名全局变量', () => {
  expect(probe.startsWith(main)).toBe(true);
  const aliases =
    /^var edaEsbuildExportName = \(\(\) => \{\n {2}const \{ ([\w, ]+) \} = globalThis;/
      .exec(main)?.[1]
      ?.split(', ') ?? [];
  expect(aliases).toEqual(
    expect.arrayContaining([
      'Math',
      'Map',
      'Set',
      'Array',
      'Object',
      'Uint8Array',
      'JSON',
      'Number',
    ]),
  );
  expect(aliases.filter((name) => !Object.hasOwn(globals.builtin, name))).toEqual([]);
  expect(main.match(/\bglobalThis\b/g)).toHaveLength(1);
  const builtins = Object.keys(globals.builtin).filter((name) => name !== 'globalThis');
  const messages = new Linter().verify(
    main,
    {
      rules: { 'no-restricted-globals': ['error', ...builtins] },
    },
    { allowInlineConfig: false },
  );
  expect(messages).toEqual([]);
});
function entry(editor: ReturnType<typeof mockEditor>) {
  return editor.execute(main + '\nedaEsbuildExportName') as typeof Plugin;
}
describe('打包产物（node:vm，mock EDA，无 Node 全局变量、Worker 和 crypto）', () => {
  it('面板更新进度后跨过一次绘制机会才继续，核验线程等待每个阶段的回执（模拟动画帧）', async () => {
    const frames: (() => void)[] = [];
    const status = { textContent: '' };
    let receive: (reply: Reply) => void;
    let acknowledge: (message: Request) => void;
    const editor = mockEditor(fixture(), (message, handle) => {
      acknowledge = handle;
      receive(message);
    });
    const panel = new TextDecoder().decode(unzipSync(archive)['iframe/panel.js']);
    runInNewContext(panel, {
      window: {
        requestAnimationFrame: (callback: () => void) => frames.push(callback),
        setTimeout: () => 0,
        clearTimeout: () => undefined,
      },
      document: { getElementById: (id: string) => (id === 'status' ? status : {}) },
      eda: {
        sys_MessageBus: {
          subscribe: (_topic: string, listener: typeof receive) => {
            receive = listener;
          },
          publish: (_topic: string, message: Request) => {
            if (message.type === 'painted') acknowledge(message);
          },
        },
      },
    });
    await entry(editor).openPanel();
    const done = editor.send({ type: 'check', inputs: {} });
    for (let step = 1; step <= 4; step++) {
      await setImmediate();
      expect(status.textContent).toContain(step + ' / 4');
      frames.shift()!();
      await setImmediate();
      expect(editor.progress).toHaveLength(step);
      if (step === 1) expect(editor.eda.dmt_EditorControl.openDocument).not.toHaveBeenCalled();
      frames.shift()!();
    }
    expect((await done).type).toBe('done');
    await editor.close();
  });
  it('无头脚本执行生产模板、定位首条有坐标的问题并返回每步结果', async () => {
    const editor = mockEditor();
    const result = (await editor.execute('(async()=>{' + probe + '})()')) as Awaited<
      ReturnType<typeof Plugin.probe>
    >;
    expect(result.board).toBe('B');
    expect(result.steps).toContainEqual({ action: '跳转坐标', value: true });
    expect(editor.eda.pcb_Document.navigateToCoordinates).toHaveBeenCalledOnce();
  });
  it('核验当前非首板，中途失败仍恢复文档，允许重试，已有文件核验不混入导出表', async () => {
    const source = fixture();
    const editor = mockEditor(source);
    const { eda, send } = editor;
    await entry(editor).openPanel();
    expect(await send({ type: 'ready' })).toEqual({ type: 'ready', board: 'B' });
    eda.sch_Document.waitForAllDocsConsistent.mockReturnValueOnce({ ok: false, timeout: true });
    const failure = await send({ type: 'check', inputs: {} });
    expect(failure.type).toBe('error');
    if (failure.type === 'error') expect(failure.text).toContain('原理图一致超时');
    expect(eda.dmt_EditorControl.activateDocument).toHaveBeenLastCalledWith('original');
    expect(eda.dmt_EditorControl.openDocument).toHaveBeenCalledWith('pcb');
    expect(eda.dmt_EditorControl.openDocument).not.toHaveBeenCalledWith('wrong');
    expect(await send({ type: 'report' })).toMatchObject({ type: 'error' });
    const response = await send({
      type: 'check',
      inputs: {
        production: { gerber: source.files.gerber! },
        config: { name: 'zeroscrap.yaml', text: 'severityOverrides: {F4: info}' },
      },
    });
    if (response.type !== 'done') throw new Error(JSON.stringify(response));
    expect(response.result.notes[0]).toContain('F4');
    expect(response.result.outcome.checks.find((c) => c.code === 'F4')?.status).toBe('pass');
    expect(response.result.outcome.checks.find((c) => c.code === 'B1')).toMatchObject({
      status: 'not_run',
      reason: '缺少BOM、坐标文件',
    });
    expect(eda.pcb_ManufactureData.getBomFile).toHaveBeenCalledTimes(1);
    expect(eda.pcb_ManufactureData.getPickAndPlaceFile).toHaveBeenCalledTimes(1);
    expect(editor.progress.slice(-4).map((s) => s[0])).toEqual(['1', '2', '3', '4']);
    expect(await send({ type: 'report' })).toMatchObject({ type: 'notice' });
    expect(await eda.sys_FileSystem.saveFile.mock.calls[0]![0].text()).toContain('未执行');
    await editor.close();
  });
  it('当前文档不是 PCB 时说明该打开哪块，空 PCB 说明无需核验', async () => {
    const source = fixture();
    const editor = mockEditor(source);
    await entry(editor).openPanel();
    const { getCurrentDocumentInfo } = editor.eda.dmt_SelectControl;
    editor.eda.dmt_SelectControl.getCurrentDocumentInfo = () => ({ uuid: 'page', tabId: 'sch' });
    const wrong = await editor.send({ type: 'ready' });
    expect(wrong).toMatchObject({ type: 'error' });
    expect(wrong).toHaveProperty(
      'text',
      expect.stringMatching(/^当前文档不是.*Other 的 PCB2、B 的 PCB1/),
    );
    editor.eda.dmt_SelectControl.getCurrentDocumentInfo = getCurrentDocumentInfo;
    for (const key of [
      'components',
      'freePads',
      'lines',
      'arcs',
      'vias',
      'pours',
      'poured',
      'fills',
    ])
      source.data[key] = [];
    const empty = await editor.send({ type: 'check', inputs: {} });
    expect(empty).toHaveProperty('text', expect.stringContaining('PCB 是空的'));
    await editor.close();
  });
  it('内置样本转换和 CLI 逐字段一致', () => {
    const data = fixture();
    expect(browserInput(data)).toStrictEqual(liveInput(data));
  });
  const sample = 'tmp/m3/clean-2L.json';
  it.skipIf(!existsSync(sample))(
    'clean-2L 的浏览器输入和核验结果与 CLI 一致，打包入口零错误',
    async () => {
      const data = JSON.parse(readFileSync(sample, 'utf8')) as ProductionExport;
      expect(browserInput(data)).toStrictEqual(liveInput(data));
      const cli = checkExport(data);
      const editor = mockEditor(data);
      const run = await entry(editor).checkBoard(data.board.name);
      expect(structuredClone(run.outcome)).toEqual(cli.outcome);
      expect(run.outcome.findings.filter((f) => f.severity === 'error')).toEqual([]);
      expect(editor.eda.dmt_EditorControl.activateDocument).toHaveBeenLastCalledWith('original');
    },
  );
});
