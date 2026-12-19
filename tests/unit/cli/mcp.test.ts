import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loadPackage,
  notRun,
  runChecks,
  summarizeCheck,
  type CheckCode,
  type CheckInput,
  type CheckOutcome,
  type CheckResult,
  type Finding,
} from '@zeroscrap/core';
import { summarizeRun } from '@zeroscrap/mcp';
import { applySeverity } from '../../../packages/cli/src/config.ts';
import { filesOf, referenceOf, sample as miniBoard } from '../core/check/board.ts';

const bin = fileURLToPath(new URL('../../../packages/cli/bin/zs.js', import.meta.url));
const sample = fileURLToPath(new URL('../../../examples/file-mode/clean-2L/', import.meta.url));
const ipc356 = join(sample, 'board.ipc356');
const offline = { files: [sample], ipc356 };
const rpc = (method: string, id?: number | string, params?: unknown) =>
  JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n';
const initialize = (protocolVersion = '2025-06-18') =>
  rpc('initialize', 0, {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: '核验客户端', version: '1' },
  });
const ready = rpc('notifications/initialized');
const call = (id: number, name: string, args?: unknown) =>
  rpc('tools/call', id, { name, arguments: args });
const finding: Finding = {
  id: 'N1-001',
  code: 'N1',
  kind: 'gap',
  severity: 'error',
  at: { x_mm: 1, y_mm: 2 },
  layer: 'TOP',
  nets: ['地线', 'GND'],
  refs: ['R1', 'R2'],
  message: '断路',
  hint: '检查铜层',
  evidence: {},
};

describe('下单判定', () => {
  const codes: CheckCode[] = [
    'F1',
    'F2',
    'F3',
    'N1',
    'N2',
    'N3',
    'N4',
    'A1',
    'A2',
    'A3',
    'B1',
    'B2',
    'S1',
    'S2',
    'S3',
    'C3',
  ];
  const passed = codes.map((c) => summarizeCheck(c, []));
  const result = (
    checks: CheckResult[],
    findings: Finding[] = [],
    mode: 'live' | 'project' | 'file' = 'live',
    clearance?: CheckOutcome['clearance'],
  ) =>
    summarizeRun(
      { checks, findings, clearance, warnings: [] },
      { mode, severityChanges: [] },
      '.',
      1,
    );
  it('实时与工程模式要求 C3，工程比对另需 F4，文件模式不要求 C3', () => {
    expect(
      result([...passed, notRun('B4', '没有不贴件')], [{ ...finding, severity: 'warning' }])
        .canOrder,
    ).toBe(true);
    expect(result(passed, [{ ...finding, code: 'B4' }]).canOrder).toBe(false);
    for (const code of codes) {
      const rest = passed.filter((c) => c.code !== code);
      expect(result(rest).canOrder).toBe(false);
      expect(result([...rest, notRun(code, '缺少输入')])).toMatchObject({
        canOrder: false,
        blocked: [code],
      });
    }
    expect(result(passed, [], 'project').canOrder).toBe(false);
    expect(result([...passed, summarizeCheck('F4', [])], [], 'project').canOrder).toBe(true);
    const noSlots = passed.filter((c) => c.code !== 'C3');
    expect(result(noSlots, [], 'file').blocked).not.toContain('C3');
    expect(result([...noSlots, summarizeCheck('F4', [])], [], 'project').blocked).toEqual(['C3']);
  });

  it.each(['warning', 'info'] as const)('被降为 %s 的原始错误即使不在返回页也阻止放行', (level) => {
    const outcome = runChecks({
      package: loadPackage(filesOf(miniBoard())),
      reference: referenceOf(miniBoard()),
    });
    outcome.checks = passed.map((c) => ({ ...c }));
    outcome.findings = [
      { ...finding, code: 'A1', severity: 'warning' },
      { ...finding, code: 'B4' },
    ];
    const severityChanges = applySeverity(outcome, { B4: level });
    const summary = summarizeRun(outcome, { mode: 'live', severityChanges }, '.', 1);
    expect(summary).toMatchObject({
      canOrder: false,
      counts: { error: 0 },
      blocked: [],
      findings: [{ code: 'A1' }],
    });
    expect(summary.summary).toMatch(/原级别为 error.*降级.*阻止放行/);
  });

  it('配置爬电后两项均为关键项，网络名错误不能放行', () => {
    const run = (net: string) =>
      runChecks({
        package: loadPackage(filesOf(miniBoard())),
        reference: referenceOf(miniBoard()),
        options: {
          clearance: {
            groups: { a: ['A'], b: [net] },
            slotWidthMm: 1,
            rules: [{ between: ['a', 'b'], clearanceMm: 1, creepageMm: 1 }],
          },
        },
      });
    for (const net of ['B', 'typo']) {
      const outcome = run(net);
      const checks = outcome.checks.filter((c) => c.code === 'C1' || c.code === 'C2');
      const summary = result([...passed, ...checks], [], 'live', outcome.clearance);
      expect(summary.canOrder).toBe(net === 'B');
      expect(summary.blocked).toEqual(net === 'B' ? [] : ['C1', 'C2']);
      expect(result(passed, [], 'live', outcome.clearance).blocked).toEqual(['C1', 'C2']);
    }
  });
  it('已配置但缺少距离结果时阻止放行，降级另一条规则的错误也不会掩盖无效规则', () => {
    const options: CheckInput['options'] = {
      clearance: {
        groups: { a: ['A'], b: ['B'], unknown: ['missing'] },
        slotWidthMm: 1,
        rules: [
          { between: ['a', 'b'], clearanceMm: 10, creepageMm: 10 },
          { between: ['a', 'unknown'], clearanceMm: 1, creepageMm: 1 },
        ],
      },
    };
    const context = { mode: 'live' as const, options, severityChanges: [] };
    expect(
      summarizeRun({ checks: passed, findings: [], warnings: [] }, context, '.', 1).blocked,
    ).toEqual(['C1', 'C2']);
    const onlyClearance = {
      ...context,
      options: {
        clearance: { ...options.clearance!, rules: [{ between: ['a', 'b'], clearanceMm: 1 }] },
      } as CheckInput['options'],
    };
    expect(
      summarizeRun({ checks: passed, findings: [], warnings: [] }, onlyClearance, '.', 1).blocked,
    ).toEqual(['C1']);
    const outcome = runChecks({
      package: loadPackage(filesOf(miniBoard())),
      reference: referenceOf(miniBoard()),
      options,
    });
    const checks = outcome.checks.filter((c) => c.code === 'C1' || c.code === 'C2');
    expect(checks.map((c) => c.status)).toEqual(['fail', 'fail']);
    applySeverity(outcome, { C1: 'info', C2: 'warning' });
    for (const c of checks) {
      expect(c.status).toBe('not_run');
      expect(c.reason).toContain('missing');
    }
  });
  it('工程明确无槽且只有通孔焊盘时免查钢网，缺开槽数据或缺必需钢网时阻止放行', () => {
    const board = miniBoard();
    const reference = referenceOf(board);
    reference.cutouts = [];
    for (const p of reference.pins) {
      p.hole = {
        kind: 'pad',
        at: p.at,
        net: p.net,
        plated: true,
        diameterNm: 300000,
        from: 1,
        to: 2,
        label: p.ref,
      };
    }
    reference.components = ['U1', 'U2'].map((ref) => ({
      ref,
      footprint: 'DIP',
      mounted: true,
      origin: null,
      rotation: 0,
      side: 'T',
      pads: reference.pins.filter((p) => p.ref === ref),
    }));
    const inspect = () => {
      const { checks } = runChecks({ package: loadPackage(filesOf(board)), reference });
      const relevant = checks.filter((c) => ['S1', 'S2', 'S3', 'C3'].includes(c.code));
      return result([
        ...passed.filter((c) => !relevant.some((r) => r.code === c.code)),
        ...relevant,
      ]);
    };
    expect(inspect().canOrder).toBe(true);
    delete reference.cutouts;
    expect(inspect().blocked).toEqual(['C3']);
    delete reference.pins[0]!.hole;
    expect(inspect().blocked).toEqual(['S1', 'S2', 'S3', 'C3']);
  });
});

interface Response {
  jsonrpc: string;
  id: number | string | null;
  error?: { code: number };
  result?: {
    protocolVersion?: string;
    tools?: { name: string }[];
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
  };
}
type Report = { checks: CheckResult[]; findings: Finding[] };
const report = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Report;

describe('zs mcp 标准输入输出', () => {
  let child: ChildProcessWithoutNullStreams;
  let lines: AsyncIterator<string>;
  let dir: string;
  let closed: Promise<unknown[]>;
  let diagnostics: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zs-mcp-'));
    // 指定不存在的客户端，确保环境检查及连接失败用例都不会调用编辑器。
    child = spawn(process.execPath, [bin, 'mcp'], {
      cwd: dir,
      env: { ...process.env, ZS_EDA_CLI: join(dir, '无客户端.exe') },
    });
    diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      diagnostics += s;
    });
    closed = once(child, 'close');
    lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  });
  afterEach(async () => {
    if (child.exitCode === null) child.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });
  async function next() {
    const line = await lines.next();
    if (line.done) throw new Error('标准输出提前关闭 ' + diagnostics);
    return JSON.parse(line.value) as Response;
  }
  async function read(id: Response['id']) {
    const reply = await next();
    expect(reply).toMatchObject({ id, jsonrpc: '2.0' });
    return reply;
  }
  async function result(id: number, isError = false) {
    const reply = await read(id);
    expect(reply.result, JSON.stringify(reply)).toMatchObject({ isError });
    const value = reply.result!.structuredContent!;
    expect(reply.result!.content).toEqual([{ type: 'text', text: JSON.stringify(value) }]);
    return value;
  }
  async function start() {
    child.stdin.write(initialize() + ready);
    expect((await read(0)).result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'ZeroScrap' },
    });
  }
  async function finish() {
    child.stdin.end();
    expect(await closed, diagnostics).toEqual([0, null]);
    expect((await lines.next()).done).toBe(true);
  }

  it.each(['2024-11-05', '2025-03-26', '未知版本'])(
    '协商 %s，兼容分块、长行与多行',
    async (version) => {
      const id = '长'.repeat(50000) + '尾';
      const data = Buffer.from(initialize(version) + ready + rpc('ping', id));
      const split = data.indexOf('长') + 1;
      child.stdin.write(data.subarray(0, split));
      expect((await read(0)).result?.protocolVersion).toBe(
        version === '未知版本' ? '2025-06-18' : version,
      );
      child.stdin.write(data.subarray(split, split + 70000));
      await wait(10);
      child.stdin.write(data.subarray(split + 70000));
      expect((await read(id)).result).toEqual({});
      if (version === '2025-03-26') {
        child.stdin.write('[' + rpc('ping', 2).trim() + ',' + rpc('ping', 3).trim() + ']\n');
        expect(await next()).toMatchObject([
          { id: 2, result: {} },
          { id: 3, result: {} },
        ]);
      }
      await finish();
    },
  );

  it('列出只读工具，核验干净样本，对照 CLI 报告，排队时能响应 ping 并取消等待中的请求', async () => {
    await start();
    child.stdin.write(rpc('tools/list', 1));
    const tools = (await read(1)).result!.tools!;
    expect(tools.map((t) => t.name)).toEqual(['zs_doctor', 'zs_check', 'zs_findings']);
    for (const t of tools)
      expect(t).toMatchObject({
        annotations: { readOnlyHint: true },
        inputSchema: { type: 'object' },
        outputSchema: { type: 'object' },
      });
    child.stdin.write(call(2, 'zs_doctor'));
    expect(await result(2)).toMatchObject({
      liveMode: { ready: false },
      fileMode: { ready: true },
    });
    const out = join(dir, '中文 & 报告');
    const cancelled = join(dir, '已取消');
    const bad = join(dir, '坏文件.GTL');
    writeFileSync(bad, '%FSLAX46Y46*%\n%MOMM*%\nX000');
    child.stdin.write(
      call(3, 'zs_check', { ...offline, out }) +
        call(4, 'zs_check', { ...offline, out: cancelled }) +
        call(5, 'zs_check', { files: [bad], ipc356 }) +
        rpc('notifications/cancelled', undefined, { requestId: 4, reason: '取消' }),
    );
    await wait(60);
    child.stdin.write(rpc('ping', 6));
    expect((await read(6)).result).toEqual({});
    const check = await result(3);
    expect((await result(5, true)).error).toMatch(/坏文件\.GTL:3: .*截断/);
    expect(existsSync(cancelled)).toBe(false);
    const cli = join(dir, 'cli');
    await promisify(execFile)(
      process.execPath,
      [bin, 'check', '--files', sample, '--ipc356', ipc356, '--out', cli],
      { cwd: dir },
    );
    const expected = report(join(cli, 'findings.json'));
    const path = join(out, 'findings.json');
    expect(report(path).findings).toEqual(expected.findings);
    expect(check).toMatchObject({
      canOrder: false,
      counts: { error: 0 },
      checks: expected.checks,
      findings: expected.findings,
      reportPath: join(out, 'report.html'),
      findingsPath: path,
    });
    expect(check.blocked).toContain('N4');
    expect(existsSync(join(out, 'report.html'))).toBe(true);
    for (const c of expected.checks) if (c.status === 'not_run') expect(c.reason).toBeTruthy();
    child.stdin.write(call(7, 'zs_findings', { path, severity: 'error' }));
    expect(await result(7)).toMatchObject({ total: 0, findings: [] });
    await finish();
  });

  it('按 YAML 生成非空问题，核对严重度、报告、分页，在 EOF 后排空响应', async () => {
    await start();
    const config = join(dir, '配置.yaml');
    writeFileSync(config, 'minAreaRatio: 99\ndnpRefs: [C1]\n');
    const out = join(dir, 'output');
    child.stdin.write(call(1, 'zs_check', { ...offline, out, config, limit: 2 }));
    const check = await result(1);
    const path = join(out, 'findings.json');
    const { findings } = report(path);
    expect(findings[0]?.severity).toBe('error');
    expect(check).toMatchObject({
      canOrder: false,
      counts: {
        error: findings.filter((f) => f.severity === 'error').length,
        warning: findings.filter((f) => f.severity === 'warning').length,
        info: findings.filter((f) => f.severity === 'info').length,
      },
      findings: findings.slice(0, 2),
    });
    const cli = join(dir, 'cli');
    await expect(
      promisify(execFile)(
        process.execPath,
        [bin, 'check', '--files', sample, '--ipc356', ipc356, '--config', config, '--out', cli],
        { cwd: dir },
      ),
    ).rejects.toMatchObject({ code: 1 });
    expect(findings).toEqual(report(join(cli, 'findings.json')).findings);
    const ratios = findings.filter((f) => f.code === 'S3' && f.severity === 'warning');
    expect(ratios.length).toBeGreaterThan(3);
    child.stdin.end(
      call(2, 'zs_findings', { path, code: 'S3', severity: 'warning', offset: 1, limit: 2 }),
    );
    expect(await result(2)).toEqual({
      total: ratios.length,
      offset: 1,
      limit: 2,
      findings: ratios.slice(1, 3),
    });
    expect(await closed, diagnostics).toEqual([0, null]);
  });

  it('精确匹配位号与网络，拒绝非报告、链接及损坏的 JSON，不泄露原文', async () => {
    await start();
    const path = join(dir, 'findings.json');
    const secret = join(dir, 'secret.txt');
    const query = async (id: number, file: string, isError: boolean) => {
      child.stdin.write(call(id, 'zs_findings', { path: file, ref: 'R2', net: '地线' }));
      return result(id, isError);
    };
    writeFileSync(secret, 'secret data');
    expect((await query(1, secret, true)).error).toContain('findings.json');
    linkSync(secret, path);
    expect((await query(2, path, true)).error).toContain('链接');
    child.stdin.write(call(6, 'zs_check', { ...offline, out: dir }));
    expect((await result(6, true)).error).toContain('拒绝覆盖');
    expect(readFileSync(secret, 'utf8')).toBe('secret data');
    rmSync(path);
    writeFileSync(path, '{\nsecret data}');
    const broken = await query(3, path, true);
    expect(broken.error).toMatch(/findings\.json:2: JSON/);
    expect(broken.error).not.toContain('secret data');
    writeFileSync(path, JSON.stringify({ findings: [finding] }));
    expect((await query(4, path, true)).error).toContain('报告');
    writeFileSync(
      path,
      JSON.stringify({
        tool: { name: 'ZeroScrap' },
        checks: [],
        findings: [finding, { ...finding, refs: ['R20'] }, { ...finding, nets: ['地线2'] }],
      }),
    );
    expect(await query(5, path, false)).toMatchObject({ total: 1, findings: [finding] });
    await finish();
  });

  it('协议错误与工具失败分开，连接失败后仍可用', async () => {
    child.stdin.write('{\nnull\n' + rpc('tools/list', 1) + rpc('initialize', 2, {}));
    for (const [id, code] of [
      [null, -32700],
      [null, -32600],
      [1, -32002],
      [2, -32602],
    ] as const)
      expect((await read(id)).error?.code).toBe(code);
    await start();
    child.stdin.write(
      rpc('unknown', 3) +
        rpc('notifications/unknown') +
        call(4, 'unknown') +
        call(5, 'zs_check', { files: '错误类型' }) +
        call(6, 'zs_check', { ipc356 }) +
        call(7, 'zs_findings', { path: 'a', offset: -1 }) +
        call(8, 'zs_check', { edaCli: 'unsafe' }) +
        call(9, 'zs_check'),
    );
    expect((await read(3)).error?.code).toBe(-32601);
    for (let id = 4; id <= 8; id++) expect((await read(id)).error?.code).toBe(-32602);
    expect((await result(9, true)).error).toContain('无客户端.exe');
    child.stdin.write(rpc('ping', 10));
    expect((await read(10)).result).toEqual({});
    await finish();
  });
});
