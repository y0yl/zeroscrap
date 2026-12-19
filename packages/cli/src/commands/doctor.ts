import {
  compareVersions,
  EDA_CLI_ENV,
  EdaClient,
  locateEdaCli,
  MIN_CLI_VERSION,
  VERIFIED_VERSION,
} from '@zeroscrap/eda';
import type {
  EdaClientVersion,
  EdaDoctorValue,
  EdaEnvelope,
  EdaRunMode,
  EdaSession,
} from '@zeroscrap/eda';

import { displayWidth } from '../text.ts';

/** 只读：doctor 不打开、不关闭、不修改任何窗口和工程。 */
export interface DoctorClient {
  version(): Promise<EdaClientVersion | null>;
  doctor(): Promise<EdaEnvelope<EdaDoctorValue>>;
  modeQuery(): Promise<EdaEnvelope<{ mode: EdaRunMode }>>;
  sessionList(): Promise<EdaEnvelope<EdaSession[]>>;
  invokeTemplate<T>(
    sessionId: string,
    template: 'project-info',
    args?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<EdaEnvelope<T>>;
}

export interface DoctorDeps {
  nodeVersion: string;
  locate: () => ReturnType<typeof locateEdaCli>;
  client: (executable: string) => DoctorClient;
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  id: 'node' | 'eda.install' | 'eda.bridge' | 'eda.mode' | 'eda.project';
  title: string;
  status: CheckStatus;
  detail: string;
  hint?: string;
}

export interface OpenProject {
  sessionId: string;
  origin: string;
  path: string | null;
  uuid?: string;
  name?: string;
  friendlyName?: string;
  documents?: Record<string, number>;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  eda: {
    executable: string | null;
    version: EdaClientVersion | null;
    mode: EdaRunMode | null;
    connected: boolean;
  };
  projects: OpenProject[];
  liveMode: { ready: boolean; reason: string };
  fileMode: { ready: true };
}

interface ProjectInfoValue {
  uuid?: string;
  name?: string;
  friendlyName?: string;
  documents?: Record<string, number>;
}

const MIN_NODE = '22.18.0';

const MODE_TEXT: Record<EdaRunMode, string> = {
  HALF_OFFLINE: '半离线（HALF_OFFLINE）：工程是本地 .eprj3 文件夹',
  OFFLINE: '全离线（OFFLINE）',
  ONLINE: '在线（ONLINE）：工程保存在云端',
};

export const defaultDoctorDeps: DoctorDeps = {
  nodeVersion: process.version,
  locate: () => locateEdaCli(),
  client: (executable) => new EdaClient(executable),
};

export async function runDoctor(deps: DoctorDeps = defaultDoctorDeps): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const report: DoctorReport = {
    checks,
    eda: { executable: null, version: null, mode: null, connected: false },
    projects: [],
    liveMode: { ready: false, reason: '' },
    fileMode: { ready: true },
  };

  const nodeVersion = deps.nodeVersion.replace(/^v/, '');
  const nodeOk = compareVersions(nodeVersion, MIN_NODE) >= 0;
  checks.push({
    id: 'node',
    title: 'Node.js',
    status: nodeOk ? 'ok' : 'fail',
    detail: `v${nodeVersion}`,
    ...(nodeOk ? {} : { hint: `需要 Node.js ${MIN_NODE} 或更高版本` }),
  });

  const skipRest = (reason: string, from: DoctorCheck['id'][]): void => {
    const titles: Record<string, string> = {
      'eda.bridge': 'CLI 连接',
      'eda.mode': '运行模式',
      'eda.project': '当前打开的工程',
    };
    for (const id of from) {
      checks.push({ id, title: titles[id] ?? id, status: 'skip', detail: reason });
    }
  };

  // 1. 客户端安装与版本
  const { found, candidates, invalidPath } = deps.locate();
  if (!found) {
    const invalid =
      invalidPath !== undefined
        ? '指定的客户端路径不存在或不是文件：' + (invalidPath || '（空路径）')
        : undefined;
    checks.push({
      id: 'eda.install',
      title: '嘉立创EDA客户端',
      status: 'fail',
      detail: invalid ?? '没有找到嘉立创EDA专业版的命令行客户端（lceda-pro / easyeda-pro）',
      hint: invalid
        ? `检查 --eda-cli 或环境变量 ${EDA_CLI_ENV} 指定的路径`
        : `安装嘉立创EDA专业版桌面客户端（${MIN_CLI_VERSION} 或更高），或用环境变量 ${EDA_CLI_ENV} 指定可执行文件`,
    });
    skipRest('未找到客户端', ['eda.bridge', 'eda.mode', 'eda.project']);
    report.liveMode = { ready: false, reason: invalid ?? '没有找到嘉立创EDA客户端' };
    return report;
  }
  report.eda.executable = found.executable;
  const client = deps.client(found.executable);
  const version = await client.version();
  report.eda.version = version;
  const others = candidates.filter((c) => c.executable !== found.executable);
  const alsoFound =
    others.length > 0 ? `；另外找到：${others.map((c) => c.executable).join('、')}` : '';
  if (!version) {
    checks.push({
      id: 'eda.install',
      title: '嘉立创EDA客户端',
      status: 'warn',
      detail: `${found.executable}（无法从 --help 读出版本）${alsoFound}`,
    });
  } else if (compareVersions(version.version, MIN_CLI_VERSION) < 0) {
    checks.push({
      id: 'eda.install',
      title: '嘉立创EDA客户端',
      status: 'fail',
      detail: `${found.executable}（${version.product} ${version.version}）`,
      hint: `${MIN_CLI_VERSION} 以下的版本不支持命令行，请升级客户端`,
    });
    skipRest('客户端版本过低', ['eda.bridge', 'eda.mode', 'eda.project']);
    report.liveMode = { ready: false, reason: '客户端版本过低' };
    return report;
  } else {
    const full = version.build ? `${version.version}.${version.build}` : version.version;
    const verified = version.version === VERIFIED_VERSION;
    checks.push({
      id: 'eda.install',
      title: '嘉立创EDA客户端',
      status: verified ? 'ok' : 'warn',
      detail: `${found.executable}（${version.product} ${full}）${alsoFound}`,
      ...(verified
        ? {}
        : { hint: `本工具在 ${VERIFIED_VERSION} 上验证，其他版本的导出格式可能不同` }),
    });
  }

  // 2. 运行模式（不需要编辑器在运行）
  const mode = await client.modeQuery();
  if (mode.ok) {
    report.eda.mode = mode.value.mode;
    const verified = mode.value.mode === 'HALF_OFFLINE';
    checks.push({
      id: 'eda.mode',
      title: '运行模式',
      status: verified ? 'ok' : 'warn',
      detail: MODE_TEXT[mode.value.mode] ?? String(mode.value.mode),
      ...(verified ? {} : { hint: '本工具在半离线模式下验证，其他模式未验证' }),
    });
  } else {
    checks.push({
      id: 'eda.mode',
      title: '运行模式',
      status: 'warn',
      detail: `查询失败：${mode.error.code} ${mode.error.message}`,
    });
  }

  // 3. CLI 与编辑器的连接
  const bridge = await client.doctor();
  if (!bridge.ok) {
    checks.push({
      id: 'eda.bridge',
      title: 'CLI 连接',
      status: 'fail',
      detail: `探测失败：${bridge.error.code} ${bridge.error.message}`,
    });
    skipRest('CLI 连接失败', ['eda.project']);
    report.liveMode = { ready: false, reason: 'CLI 连接失败' };
    return finish(report);
  }
  const { connected, bridgeVersion, versionMatch } = bridge.value;
  report.eda.connected = connected;
  if (!connected) {
    checks.push({
      id: 'eda.bridge',
      title: 'CLI 连接',
      status: 'fail',
      detail: '编辑器没有运行',
      hint: '打开嘉立创EDA客户端和要核验的工程后重试',
    });
    skipRest('编辑器没有运行', ['eda.project']);
    report.liveMode = { ready: false, reason: '编辑器没有运行' };
    return finish(report);
  }
  if (versionMatch === false) {
    checks.push({
      id: 'eda.bridge',
      title: 'CLI 连接',
      status: 'fail',
      detail: `已连接，但 CLI 与编辑器版本不一致（编辑器 ${bridgeVersion ?? '未知'}）`,
      hint: '重启嘉立创EDA客户端；仍不一致时升级客户端',
    });
    skipRest('版本不一致', ['eda.project']);
    report.liveMode = { ready: false, reason: 'CLI 与编辑器版本不一致' };
    return finish(report);
  }
  checks.push({
    id: 'eda.bridge',
    title: 'CLI 连接',
    status: 'ok',
    detail: `已连接（编辑器 ${bridgeVersion ?? '未知版本'}）`,
  });

  // 4. 当前打开的工程（只读查询）
  const sessions = await client.sessionList();
  if (!sessions.ok) {
    checks.push({
      id: 'eda.project',
      title: '当前打开的工程',
      status: 'fail',
      detail: `列出会话失败：${sessions.error.code} ${sessions.error.message}`,
    });
    report.liveMode = { ready: false, reason: '无法列出编辑器窗口' };
    return finish(report);
  }
  const openSessions = sessions.value.filter(
    (session) => session.status === undefined || session.status === 'alive',
  );
  const problems: string[] = [];
  for (const session of openSessions) {
    const info = await client.invokeTemplate<ProjectInfoValue | null>(
      session.sessionId,
      'project-info',
      undefined,
      15_000,
    );
    if (!info.ok) {
      problems.push(`窗口 ${session.sessionId} 查询失败：${info.error.code}`);
      if (session.path) report.projects.push(baseProject(session));
      continue;
    }
    if (info.value) report.projects.push({ ...baseProject(session), ...pickProject(info.value) });
    else if (session.path) report.projects.push(baseProject(session));
  }
  if (report.projects.length === 0) {
    checks.push({
      id: 'eda.project',
      title: '当前打开的工程',
      status: 'fail',
      detail: `没有打开的工程（${openSessions.length} 个编辑器窗口）${problems.length ? `；${problems.join('；')}` : ''}`,
      hint: '在嘉立创EDA里打开要核验的工程（.eprj3 / .eprj2）后重试',
    });
    report.liveMode = { ready: false, reason: '没有打开的工程' };
    return finish(report);
  }
  checks.push({
    id: 'eda.project',
    title: '当前打开的工程',
    status: 'ok',
    detail: report.projects.map(describeProject).join('；'),
  });
  report.liveMode = {
    ready: true,
    reason:
      report.projects.length > 1 ? `打开了 ${report.projects.length} 个工程，核验时需指定` : '就绪',
  };
  return finish(report);
}

function finish(report: DoctorReport): DoctorReport {
  const order: DoctorCheck['id'][] = [
    'node',
    'eda.install',
    'eda.bridge',
    'eda.mode',
    'eda.project',
  ];
  report.checks.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return report;
}

function baseProject(session: EdaSession): OpenProject {
  return { sessionId: session.sessionId, origin: session.origin ?? 'unknown', path: session.path };
}

function pickProject(value: ProjectInfoValue): Partial<OpenProject> {
  const out: Partial<OpenProject> = {};
  if (typeof value.uuid === 'string') out.uuid = value.uuid;
  if (typeof value.name === 'string') out.name = value.name;
  if (typeof value.friendlyName === 'string') out.friendlyName = value.friendlyName;
  if (value.documents && typeof value.documents === 'object') out.documents = value.documents;
  return out;
}

function describeProject(project: OpenProject): string {
  const name = project.friendlyName ?? project.name ?? '（未命名）';
  const where = project.path ? `，${project.path.replace(/\\/g, '/')}` : '';
  const who = project.origin === 'cli' ? '命令行打开' : '用户打开';
  return `${name}（${who}${where}）`;
}

const STATUS_LABEL: Record<CheckStatus, string> = {
  ok: '[通过]',
  warn: '[提示]',
  fail: '[失败]',
  skip: '[跳过]',
};

export function formatDoctorText(report: DoctorReport): string {
  const titleWidth = Math.max(...report.checks.map((c) => displayWidth(c.title)));
  const lines = ['零废板 zs doctor', ''];
  for (const check of report.checks) {
    const pad = ' '.repeat(titleWidth - displayWidth(check.title));
    lines.push(`  ${STATUS_LABEL[check.status]} ${check.title}${pad}  ${check.detail}`);
    if (check.hint) lines.push(`         ${' '.repeat(titleWidth)}  → ${check.hint}`);
  }
  lines.push('');
  lines.push(
    report.liveMode.ready
      ? `实时模式：就绪（${report.liveMode.reason}）`
      : `实时模式：未就绪（${report.liveMode.reason}）`,
  );
  lines.push('文件模式：可用（不需要 EDA）');
  return `${lines.join('\n')}\n`;
}
