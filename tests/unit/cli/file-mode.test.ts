import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { zipSync, strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unzipPackage, type CheckOutcome, type CheckResult, type Finding } from '@zeroscrap/core';
import { EdaClient, EdaError, EDA_CLI_ENV, type ProductionExport } from '@zeroscrap/eda';
import { main } from '@zeroscrap/cli';
import { ConnectionError, exportProject, type ExportProject } from '@zeroscrap/cli/check';
import { readProduction } from '../../../packages/cli/src/files.ts';

const sample = fileURLToPath(new URL('../../../examples/file-mode/clean-2L/', import.meta.url));
const bin = fileURLToPath(new URL('../../../packages/cli/bin/zs.js', import.meta.url));
const zip = join(sample, 'gerber.zip'),
  ipc = join(sample, 'board.ipc356'),
  pnp = join(sample, 'pnp.csv'),
  bom = join(sample, 'bom.csv');
const offline = ['--files', sample, '--ipc356', ipc];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zs-files-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
function make(name: string, bytes: Uint8Array | string) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}
function report() {
  const html = readFileSync(join(dir, 'report.html'), 'utf8');
  const data = JSON.parse(readFileSync(join(dir, 'findings.json'), 'utf8')) as {
    mode: string;
    inputs: { name: string; sha256: string }[];
    checks: CheckResult[];
    clearance?: CheckOutcome['clearance'];
    findings: Finding[];
    fallbackReason?: string;
    warnings: string[];
    attachments: { name: string; kind: string }[];
    severityChanges: string[];
  };
  return { html, data, check: (code: string) => data.checks.find((c) => c.code === code) };
}

async function command(args: string[], getProject: ExportProject = vi.fn<ExportProject>()) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    const code = await main(['check', '--out', dir, ...args], getProject);
    return {
      code,
      out: stdout.mock.calls.map((c) => c[0]).join(''),
      err: stderr.mock.calls.map((c) => c[0]).join(''),
    };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

describe('文件模式', () => {
  it('通过的间隙和爬电实测值、路径一并写入两份报告', async () => {
    const config = make(
      'rules.yaml',
      `clearance:
  groups: { a: [VCC], b: [GND] }
  slotWidthMm: 1
  rules:
    - between: [a, b]
      clearanceMm: 0.01
      creepageMm: 0.02`,
    );
    expect((await command([...offline, '--config', config])).code).toBe(0);
    const { data, html, check } = report();
    for (const code of ['C1', 'C2']) expect(check(code)?.status).toBe('pass');
    const measurements = data.clearance!.measurements;
    expect(measurements.map((m) => m.layer)).toEqual(['TOP', 'BOTTOM']);
    const top = measurements[0]!;
    expect(top.clearance!.actualMm).toBeGreaterThan(0.01);
    expect(top.creepage!.actualMm).toBeGreaterThan(0.02);
    expect(top.creepage!.path.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(top.creepage!.actualMm!.toFixed(6));
    expect(html).toContain('<polyline points=');
  });
  it('样本目录不探测 EDA，两份报告均列出模式、输入摘要和未执行原因', async () => {
    const get = vi.fn<ExportProject>();
    const result = await command(offline, get);
    expect(get).not.toHaveBeenCalled();
    expect(result.code).toBe(0);
    expect(result.out).toContain('文件模式：错误 0 个');
    const { html, data, check } = report();
    expect(data.mode).toBe('file');
    expect(data.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(data.inputs).toHaveLength(4);
    for (const name of ['gerber.zip', 'pnp.csv', 'bom.csv', 'board.ipc356']) {
      const sha256 = createHash('sha256')
        .update(readFileSync(join(sample, name)))
        .digest('hex');
      expect(data.inputs).toContainEqual({ name, sha256 });
      expect(html).toContain(sha256);
    }
    expect(html).toContain('文件模式');
    for (const code of ['N1', 'N2', 'N3', 'A1', 'B1', 'B2', 'S1', 'S2', 'S3'])
      expect(check(code)?.status).toBe('pass');
    expect(check('N4')?.status).toBe('not_run');
    for (const c of data.checks.filter((c) => c.status === 'not_run')) {
      expect(c.reason).toBeTruthy();
      expect(html).toContain(c.reason);
    }
  });
  it('目录内散放各层和钻孔，混合改名的表格，缺 BOM 只标为未执行', async () => {
    const layers = join(dir, 'layers');
    mkdirSync(layers);
    for (const f of unzipPackage(readFileSync(zip), zip))
      writeFileSync(join(layers, f.name), f.bytes);
    const path = make('misnamed.DRL', readFileSync(pnp));
    const result = await command(['--files', layers, path, '--ipc356', ipc, '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ mode: 'file' });
    const { check } = report();
    expect(check('A1')?.status).toBe('pass');
    expect(check('B1')).toMatchObject({ status: 'not_run', reason: '缺少BOM' });
  });
  it('zip 与 BOM 交换后缀，缺坐标不算失败', async () => {
    const result = await command([
      '--files',
      make('x.csv', readFileSync(zip)),
      '--files',
      make('x.zip', readFileSync(bom)),
      '--ipc356',
      ipc,
    ]);
    expect(result.code).toBe(0);
    for (const code of ['A1', 'A2', 'A3', 'B1', 'B2'])
      expect(report().check(code)).toMatchObject({ status: 'not_run', reason: '缺少坐标文件' });
  });
  it('用内容识别改名的 xlsx 和 Gerber 压缩包', async () => {
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const path = make(
      'table.zip',
      zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        '_rels/.rels': strToU8(
          `<Relationships><Relationship Id="a" Target="book.xml" Type="${rel}/officeDocument"/></Relationships>`,
        ),
        'book.xml': strToU8(
          `<workbook xmlns:r="${rel}"><sheets><sheet name="BOM" r:id="b"/></sheets></workbook>`,
        ),
        '_rels/book.xml.rels': strToU8(
          `<Relationships><Relationship Id="b" Target="sheet.xml" Type="${rel}/worksheet"/></Relationships>`,
        ),
        'sheet.xml': strToU8(
          '<worksheet><sheetData><row><c t="str"><v>Quantity</v></c><c t="str"><v>Designator</v></c></row></sheetData></worksheet>',
        ),
      }),
    );
    const parsed = await readProduction([zip, path]);
    expect(parsed.bom?.format).toBe('xlsx');
    expect(parsed.layers.length).toBeGreaterThan(3);
  });
  it.each([
    ['cut.GTL', '%FSLAX46Y46*%\n%MOMM*%\nX000', /:3: .*截断/],
    ['macro.GTL', '%FSLAX46Y46*%\n%MOMM*%\n%ADD10UNKNOWN,1*%\nM02*', /:3: .*未定义/],
    ['broken.csv', Buffer.from([255, 254, 0]), /:1: .*UTF-16/],
    ['unknown', 'item,count\npart,2', /:1: .*无法识别/],
    ['bad.zip', Buffer.from([80, 75, 3, 4]), /压缩包/],
    ['coord', 'Designator,Mid X,Mid Y,Layer,Rotation\nR1,abc,0mm,T,5', /:2: .*坐标无效/],
  ] as const)('%s 解析错误返回 2 和详细位置', async (name, bytes, reason) => {
    const result = await command(['--files', make(name, bytes), '--ipc356', ipc]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(name);
    expect(result.err).toMatch(reason);
    expect(result.err).not.toMatch(/\n\s*at /);
  });
  it.each([zip, pnp, bom])('拒绝重复输入 %s', async (path) => {
    const result = await command(['--files', path, path, '--ipc356', ipc]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('重复');
  });
  it('IPC 解析错误保留文件名与行号', async () => {
    const result = await command(['--files', zip, '--ipc356', make('net', 'oops')]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('net:1:');
  });
  it.each([
    ['坏坐标.356a', 'Designator,Mid X,Mid Y,Layer,Rotation\nC1,abc,0mm,T,5\nP  UNITS CUST 0\n999'],
    ['缺测试点.csv', 'C  IPC-D-356A\nP  UNITS CUST 0\n999'],
    ['坏编码.ipc356', Buffer.from([255, 254, 0])],
    ['截断.csv', readFileSync(ipc, 'utf8').replace(/999\s*$/, '')],
    [
      '混入坐标.csv',
      readFileSync(ipc, 'utf8') + '\nDesignator,Mid X,Mid Y,Layer,Rotation\nC1,abc,0mm,T,5',
    ],
  ] as const)('不把 %s 当作附带网表放过', async (name, bytes) => {
    const result = await command(['--files', zip, make(name, bytes), '--ipc356', ipc]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(name);
  });
  it('指定参考网表后，其余网表只作附件', async () => {
    const result = await command([
      '--files',
      sample,
      make('spare.csv', readFileSync(ipc)),
      '--ipc356',
      ipc,
      '--json',
    ]);
    expect(result.code).toBe(0);
    const { data } = report();
    expect(data.attachments.filter((a) => a.kind === 'ipc356')).toEqual([
      { name: 'spare.csv', kind: 'ipc356' },
    ]);
    expect(JSON.parse(result.out)).toMatchObject({ attachments: data.attachments });
  });
  it('缺少板框返回 1，保留报告和独立检查', async () => {
    const files = unzipPackage(readFileSync(zip), zip).filter((f) => !f.name.endsWith('.GKO'));
    const path = make(
      'partial.zip',
      zipSync(Object.fromEntries(files.map((f) => [f.name, f.bytes]))),
    );
    expect((await command(['--files', path, '--ipc356', ipc])).code).toBe(1);
    const { check, html } = report();
    expect(check('F1')?.status).toBe('fail');
    expect(check('N1')?.status).toBe('not_run');
    expect(check('S1')?.status).toBe('pass');
    expect(html).toContain('缺少板框层');
  });
  it('生产包缺层时指出输入文件', async () => {
    const result = await command(['--files', bom, '--ipc356', ipc]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('bom.csv: 缺少顶层铜');
  });
  it('从当前目录读默认配置，显式配置和命令行优先，覆盖 error 时可追溯', async () => {
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, [bin, 'check', ...offline, '--out', dir, ...args], {
        cwd: dir,
      });
    make('zeroscrap.yaml', 'dnpRefs: [C1]\n');
    await expect(run()).rejects.toMatchObject({ code: 1 });
    expect(report().check('B4')?.status).toBe('fail');
    make(
      'override.yaml',
      'dnpRefs: [C1]\nseverityOverrides: {B4: warning}\nminWidthRatio: 999\nallowedShorts: [[A,B]]',
    );
    const { stdout } = await run(
      '--config',
      'override.yaml',
      '--min-width-ratio',
      '1.5',
      '--allow-short',
      'X,Y,Z',
      '--json',
    );
    expect(JSON.parse(stdout)).toMatchObject({
      options: { minWidthRatio: 1.5, allowedShorts: [['X', 'Y', 'Z']] },
    });
    const { data, html, check } = report();
    expect(check('B4')).toMatchObject({ status: 'pass', counts: { error: 0, warning: 1 } });
    expect(data.findings.find((f) => f.code === 'B4')).toMatchObject({
      severity: 'warning',
      evidence: { originalSeverity: 'error' },
    });
    expect(data.severityChanges[0]).toContain('B4 error → warning');
    expect(html).toContain('B4 error → warning');
  }, 15000);
});

// 模拟 EDA 仅用于验证分支，结果只写入测试临时目录。
describe('工程选择与回退（mock EDA）', () => {
  const project = ['--project', 'sample.eprj3'];
  const failed = (error: Error) => vi.fn<ExportProject>().mockRejectedValue(error);
  it('显式指定无效客户端，备用网表可用时转文件模式，否则返回 3', async () => {
    const probe = vi
      .spyOn(EdaClient.prototype, 'doctor')
      .mockRejectedValue(new Error('不应探测编辑器'));
    const bad = join(dir, 'missing.exe');
    vi.stubEnv(EDA_CLI_ENV, 'also-missing.exe');
    const result = await command(['--project', dir, ...offline, '--eda-cli', bad], exportProject);
    expect(result.code).toBe(0);
    expect(result.out).toContain('自动转文件模式');
    expect(result.out).toContain('missing.exe');
    expect(report().data.fallbackReason).toContain('不存在');
    expect(report().html).toContain('missing.exe');
    const noIpc = await command(['--project', dir, '--files', sample], exportProject);
    expect(noIpc.code).toBe(3);
    expect(noIpc.err).toContain('also-missing.exe');
    expect(noIpc.err).toContain('--ipc356');
    expect(noIpc.err).toContain('board.ipc356');
    expect(probe).not.toHaveBeenCalled();
  });
  it('目录里多份网表均不替代工程，并提示未使用', async () => {
    const get = vi.fn<ExportProject>().mockResolvedValue(mockProject());
    const result = await command(
      [...project, '--files', sample, make('other.csv', readFileSync(ipc))],
      get,
    );
    expect(get).toHaveBeenCalledOnce();
    const { data, html, check } = report();
    expect(data.mode).toBe('project');
    expect(check('N4')?.status).toBe('pass');
    for (const name of ['board.ipc356', 'other.csv']) {
      expect(data.attachments).toContainEqual({ name, kind: 'ipc356' });
      const note = data.warnings.find((w) => w.includes(name));
      expect(note).toMatch(/未使用.*IPC-D-356A/);
      expect(html).toContain(note);
      expect(result.out).toContain(note);
    }
  });
  it('没有打开工程时提示手动指定目录中的网表', async () => {
    const result = await command(['--files', sample], failed(new EdaError('没有打开工程')));
    expect(result.code).toBe(3);
    expect(result.err).toContain('没有打开工程');
    expect(result.err).toContain('--ipc356');
    expect(result.err).toContain('board.ipc356');
  });
  it('断连时转文件模式，原因写入终端和两份报告', async () => {
    const result = await command(
      [...project, ...offline],
      failed(new ConnectionError('编辑器断连')),
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('编辑器断连，自动转文件模式');
    const { data, html } = report();
    expect(data).toMatchObject({ mode: 'file', fallbackReason: '编辑器断连' });
    expect(html).toContain('编辑器断连');
  });
  it('断连无 IPC 时返回 3 并给出离线用法', async () => {
    const result = await command(
      [...project, '--files', zip],
      failed(new ConnectionError('未连接')),
    );
    expect(result.code).toBe(3);
    expect(result.err).toMatch(/--ipc356 .*IPC-D-356A/);
  });
  it('打开工程错误不会触发回退', async () => {
    const result = await command([...project, ...offline], failed(new EdaError('工程路径错误')));
    expect(result.code).toBe(3);
    expect(result.err).toContain('工程路径错误');
    expect(result.out).not.toContain('文件模式');
  });
  it.each([[], project, [...project, '--ipc356', ipc]])(
    '用工程核验现有文件 %j',
    async (...args: string[]) => {
      const get = vi.fn<ExportProject>().mockResolvedValue(mockProject());
      await command([...args, '--board', 'B', '--files', zip], get);
      expect(get).toHaveBeenCalledWith(args[1], 'B', undefined);
      const { data, check } = report();
      expect(data.mode).toBe('project');
      expect(check('F4')?.status).toBe('pass');
      expect(check('N4')?.status).toBe('pass');
      expect(check('A1')?.status).toBe('not_run');
      expect(data.inputs.map((f) => f.name)).not.toContain('board.ipc356');
    },
  );
  it('没有 --files 时使用工程导出的文件', async () => {
    const source = mockProject();
    // 实时模式要求导出快照中至少有一个 PCB 图元。
    source.data.lines = [
      { Layer: 1, Net: '', StartX: 100, StartY: 100, EndX: 200, EndY: 100, LineWidth: 10 },
    ];
    const get = vi.fn<ExportProject>().mockResolvedValue(source);
    const result = await command([], get);
    expect(result.err).toBe('');
    expect(get).toHaveBeenCalledWith(undefined, undefined, undefined);
    expect(report().data.mode).toBe('live');
    expect(report().data.inputs.map((f) => f.name)).toContain('pnp.csv');
  });
});

function mockProject(): ProductionExport {
  const file = (name: string, bytes: Buffer) => ({
    name,
    size: bytes.length,
    base64: bytes.toString('base64'),
    type: '',
  });
  const fromSample = (name: string) => file(name, readFileSync(join(sample, name)));
  const net = Buffer.from('{"components":{}}');
  return {
    editorVersion: 'mock',
    project: { uuid: '', name: 'test', friendlyName: 'test' },
    board: { name: 'B', pcbUuid: '', schUuid: '' },
    data: {
      stackup: { layers: [1, 2].map((layerId) => ({ layerId, kind: 'copper', zIndex: layerId })) },
      components: [],
      freePads: [],
      vias: [],
      lines: [],
      pours: [],
      poured: [],
      fills: [],
    },
    files: {
      gerber: fromSample('gerber.zip'),
      pnpCsv: fromSample('pnp.csv'),
      bomCsv: fromSample('bom.csv'),
      pcbNetlistFile: file('pcb', net),
    },
    schNetlists: { JLCEDA: file('sch', net) },
    errors: [],
    timings: {},
  };
}
