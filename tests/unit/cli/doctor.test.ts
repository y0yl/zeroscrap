// 本文件的测试全部 mock 了 EDA（假的 lceda-pro 响应），只验证 doctor 的判断逻辑，结果不作为 EDA 实测证据。
import { describe, expect, it, vi } from 'vitest';

import { main } from '@zeroscrap/cli';
import { EDA_CLI_ENV } from '@zeroscrap/eda';
import type { EdaEnvelope, EdaSession } from '@zeroscrap/eda';

import {
  defaultDoctorDeps,
  formatDoctorText,
  runDoctor,
} from '../../../packages/cli/src/commands/doctor.ts';
import type { DoctorClient, DoctorDeps } from '../../../packages/cli/src/commands/doctor.ts';

const EXE = 'C:/Program Files/lceda-pro/lceda-pro.exe';

interface FakeEda {
  version?: string | null;
  connected?: boolean;
  versionMatch?: boolean;
  mode?: 'HALF_OFFLINE' | 'OFFLINE' | 'ONLINE';
  sessions?: EdaSession[];
  projectInfo?: Record<string, unknown>;
}

function ok<T>(value: T): EdaEnvelope<T> {
  return { ok: true, value };
}

function fakeDeps(fake: FakeEda | null, nodeVersion = 'v26.13.0'): DoctorDeps {
  const client: DoctorClient = {
    version: () =>
      Promise.resolve(
        fake?.version === null
          ? null
          : {
              product: 'JLCEDA Pro',
              edition: 'mainland' as const,
              version: fake?.version ?? '4.1.128',
              build: 'eafc08c8',
            },
      ),
    doctor: () =>
      Promise.resolve(
        ok({
          endpoint: 'JLCEDAProtest',
          connected: fake?.connected ?? true,
          bridgeVersion: fake?.connected === false ? null : '4.1.128.eafc08c8',
          versionMatch: fake?.connected === false ? null : (fake?.versionMatch ?? true),
        }),
      ),
    modeQuery: () => Promise.resolve(ok({ mode: fake?.mode ?? 'HALF_OFFLINE' })),
    sessionList: () => Promise.resolve(ok(fake?.sessions ?? [])),
    invokeTemplate: <T>(sessionId: string) =>
      Promise.resolve(ok((fake?.projectInfo?.[sessionId] ?? null) as T)),
  };
  return {
    nodeVersion,
    locate: () =>
      fake === null
        ? { found: null, candidates: [] }
        : {
            found: { executable: EXE, command: 'lceda-pro', source: 'path' },
            candidates: [{ executable: EXE, command: 'lceda-pro', source: 'path' }],
          },
    client: () => client,
  };
}

function statusOf(report: Awaited<ReturnType<typeof runDoctor>>, id: string): string | undefined {
  return report.checks.find((c) => c.id === id)?.status;
}

describe('[mock-eda] zs doctor', () => {
  it('显示无效的指定路径，命令行优先且不改环境变量', async () => {
    vi.stubEnv(EDA_CLI_ENV, 'no-such-dir/env-client.exe');
    const client = vi.spyOn(defaultDoctorDeps, 'client').mockImplementation(() => {
      throw new Error('不应启动客户端');
    });
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      expect(await main(['doctor', '--eda-cli', 'no-such-dir/flag-client.exe'])).toBe(3);
      expect(stdout.mock.calls[0]?.[0]).toContain('不存在或不是文件：no-such-dir/flag-client.exe');
      expect(await main(['doctor', '--json'])).toBe(3);
      const json = JSON.parse(String(stdout.mock.calls[1]?.[0])) as {
        liveMode: { reason: string };
      };
      expect(json.liveMode.reason).toContain('不存在或不是文件：no-such-dir/env-client.exe');
      expect(client).not.toHaveBeenCalled();
    } finally {
      client.mockRestore();
      stdout.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it('没装客户端：安装检查失败，其余跳过，文件模式可用', async () => {
    const report = await runDoctor(fakeDeps(null));
    expect(statusOf(report, 'eda.install')).toBe('fail');
    expect(statusOf(report, 'eda.bridge')).toBe('skip');
    expect(statusOf(report, 'eda.project')).toBe('skip');
    expect(report.liveMode.ready).toBe(false);
    expect(report.fileMode.ready).toBe(true);
  });

  it('客户端版本低于 4.1.70：失败', async () => {
    const report = await runDoctor(fakeDeps({ version: '4.1.60' }));
    expect(statusOf(report, 'eda.install')).toBe('fail');
    expect(report.liveMode.ready).toBe(false);
  });

  it('未验证的客户端版本：提示但不阻断', async () => {
    const report = await runDoctor(
      fakeDeps({
        version: '4.1.130',
        sessions: [{ sessionId: 's1', origin: 'user', path: null, status: 'alive' }],
        projectInfo: { s1: { uuid: 'u1', name: 'board', friendlyName: '测试板' } },
      }),
    );
    expect(statusOf(report, 'eda.install')).toBe('warn');
    expect(report.liveMode.ready).toBe(true);
  });

  it('编辑器没运行：连接失败，工程检查跳过，退出前给出提示', async () => {
    const report = await runDoctor(fakeDeps({ connected: false }));
    expect(statusOf(report, 'eda.install')).toBe('ok');
    expect(statusOf(report, 'eda.mode')).toBe('ok');
    expect(statusOf(report, 'eda.bridge')).toBe('fail');
    expect(statusOf(report, 'eda.project')).toBe('skip');
    expect(report.liveMode).toEqual({ ready: false, reason: '编辑器没有运行' });
  });

  it('CLI 与编辑器版本不一致：失败', async () => {
    const report = await runDoctor(fakeDeps({ versionMatch: false }));
    expect(statusOf(report, 'eda.bridge')).toBe('fail');
    expect(report.liveMode.ready).toBe(false);
  });

  it('已连接但没有打开工程：工程检查失败', async () => {
    const report = await runDoctor(
      fakeDeps({ sessions: [{ sessionId: 's1', origin: 'user', path: null, status: 'alive' }] }),
    );
    expect(statusOf(report, 'eda.project')).toBe('fail');
    expect(report.liveMode).toEqual({ ready: false, reason: '没有打开的工程' });
  });

  it('全部会话已关闭时显示 0 个编辑器窗口', async () => {
    const report = await runDoctor(
      fakeDeps({
        sessions: [
          { sessionId: 's1', path: 'C:/old.eprj3', status: 'closed' },
          { sessionId: 's2', path: null, status: 'closed' },
        ],
      }),
    );
    expect(report.checks.find((c) => c.id === 'eda.project')).toMatchObject({
      status: 'fail',
      detail: '没有打开的工程（0 个编辑器窗口）',
    });
  });

  it('混合会话只计入 alive 和未提供状态的窗口', async () => {
    const report = await runDoctor(
      fakeDeps({
        sessions: [
          { sessionId: 's1', path: null, status: 'alive' },
          { sessionId: 's2', path: null, status: 'closed' },
          { sessionId: 's3', path: null },
        ],
      }),
    );
    expect(report.checks.find((c) => c.id === 'eda.project')).toMatchObject({
      status: 'fail',
      detail: '没有打开的工程（2 个编辑器窗口）',
    });
  });

  it('用户在界面里打开了工程：通过只读查询识别出来', async () => {
    const report = await runDoctor(
      fakeDeps({
        sessions: [{ sessionId: 's1', origin: 'user', path: null, status: 'alive' }],
        projectInfo: {
          s1: { uuid: 'u1', name: 'led', friendlyName: '呼吸灯', documents: { PCB: 1 } },
        },
      }),
    );
    expect(statusOf(report, 'eda.project')).toBe('ok');
    expect(report.projects).toEqual([
      {
        sessionId: 's1',
        origin: 'user',
        path: null,
        uuid: 'u1',
        name: 'led',
        friendlyName: '呼吸灯',
        documents: { PCB: 1 },
      },
    ]);
    expect(report.liveMode.ready).toBe(true);
  });

  it('非半离线模式：提示未验证', async () => {
    const report = await runDoctor(fakeDeps({ mode: 'ONLINE', connected: false }));
    expect(statusOf(report, 'eda.mode')).toBe('warn');
  });

  it('文本输出包含每项检查和两种模式的结论', async () => {
    const report = await runDoctor(fakeDeps({ connected: false }));
    const text = formatDoctorText(report);
    expect(text).toContain('[通过] Node.js');
    expect(text).toContain('[失败] CLI 连接');
    expect(text).toContain('实时模式：未就绪（编辑器没有运行）');
    expect(text).toContain('文件模式：可用');
  });
});
