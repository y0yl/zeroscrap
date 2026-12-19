import { lstat, open, realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import {
  checkTitles,
  type CheckCode,
  type CheckInput,
  type CheckOutcome,
  type Finding,
  type Severity,
} from '@zeroscrap/core';

export const critical: CheckCode[] = [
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
];

type Context = {
  mode: 'live' | 'project' | 'file';
  options?: CheckInput['options'];
  fallbackReason?: string;
  severityChanges: string[];
};

export function summarizeRun(
  {
    checks,
    findings,
    warnings,
    clearance,
  }: Pick<CheckOutcome, 'checks' | 'findings' | 'warnings' | 'clearance'>,
  context: Context,
  out: string,
  limit: number,
) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const downgraded = findings.filter(
    (f) => f.severity !== 'error' && f.evidence.originalSeverity === 'error',
  );
  const required = [...critical];
  if (context.mode !== 'file') required.push('C3');
  if (context.mode === 'project') required.push('F4');
  const rules = context.options?.clearance?.rules ?? clearance?.rules ?? [];
  if (rules.some((r) => r.clearanceMm !== undefined)) required.push('C1');
  if (rules.some((r) => r.creepageMm !== undefined)) required.push('C2');
  const blocked = required.filter(
    (code) =>
      !checks.some(
        (c) =>
          c.code === code &&
          (c.status === 'pass' || (c.status === 'not_run' && c.coverage?.noTargets)),
      ),
  );
  const canOrder = counts.error === 0 && !downgraded.length && blocked.length === 0;
  const unchecked = checks
    .filter((c) => c.status === 'not_run' && !c.coverage?.noTargets && !blocked.includes(c.code))
    .map((c) => `${c.code} ${c.title}`);
  const summary =
    (canOrder ? '可以下单' : '暂缓下单') +
    `，错误 ${counts.error} 条，警告 ${counts.warning} 条，提示 ${counts.info} 条` +
    (downgraded.length
      ? `，另有 ${downgraded.length} 条原级别为 error 的问题被 severityOverrides 降级，仍阻止放行`
      : '') +
    (blocked.length ? '，关键检查未通过或未执行（' + blocked.join('、') + '）' : '') +
    '。' +
    (unchecked.length ? `以下各项没有执行，请人工确认：${unchecked.join('、')}。` : '');
  // runChecks 和严重度覆盖都经 numberFindings 按严重度、代码和位置排序。
  return {
    summary,
    canOrder,
    counts,
    blocked,
    checks,
    mode: context.mode,
    fallbackReason: context.fallbackReason,
    severityChanges: context.severityChanges,
    warnings,
    findings: findings.slice(0, limit),
    findingsPath: join(out, 'findings.json'),
    reportPath: join(out, 'report.html'),
  };
}

export interface Query {
  path: string;
  code?: string;
  severity?: Severity;
  ref?: string;
  net?: string;
  offset: number;
  limit: number;
}

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const severities = ['error', 'warning', 'info'] as const;
export const isString = (v: unknown): v is string => typeof v === 'string';
function isFinding(f: unknown): f is Finding {
  return (
    object(f) &&
    isString(f.id) &&
    isString(f.code) &&
    Object.hasOwn(checkTitles, f.code) &&
    severities.some((s) => s === f.severity) &&
    isString(f.kind) &&
    isString(f.message) &&
    (f.layer === null || isString(f.layer)) &&
    (f.at === null || (object(f.at) && Number.isFinite(f.at.x_mm) && Number.isFinite(f.at.y_mm))) &&
    Array.isArray(f.nets) &&
    f.nets.every(isString) &&
    Array.isArray(f.refs) &&
    f.refs.every(isString) &&
    object(f.evidence) &&
    isString(f.hint)
  );
}

async function readReport(path: string) {
  const file = resolve(path);
  if (basename(file) !== 'findings.json') throw new Error('只允许读取 findings.json');
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || basename(await realpath(file)) !== 'findings.json')
    throw new Error('需要非链接的普通文件 findings.json');
  const handle = await open(file, 'r');
  try {
    const current = await handle.stat({ bigint: true });
    if (current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1n)
      throw new Error('打开时文件已改变');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

export async function queryFindings({ path, code, severity, ref, net, offset, limit }: Query) {
  let text: string;
  try {
    text = await readReport(path);
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    throw new Error(`${path}:1: ${e.code ? '读取报告失败，' + e.code : e.message}`, {
      cause: error,
    });
  }
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch (error) {
    // JSON.parse 的诊断可能包含原文，不能把内容片段回传给调用方。
    const message = (error as Error).message;
    const line =
      /\(line (\d+) column \d+\)$/.exec(message)?.[1] ??
      (message.includes('end of JSON') ? text.split('\n').length : 1);
    throw new Error(`${path}:${line}: JSON 格式错误`, { cause: error });
  }
  if (
    !object(report) ||
    !object(report.tool) ||
    report.tool.name !== 'ZeroScrap' ||
    !Array.isArray(report.checks) ||
    !Array.isArray(report.findings) ||
    !report.findings.every(isFinding)
  )
    throw new Error(`${path}:1: 不是有效的 ZeroScrap 核验报告`);
  const matches = report.findings.filter(
    (f) =>
      (!code || f.code === code) &&
      (!severity || f.severity === severity) &&
      (!ref || f.refs.includes(ref)) &&
      (!net || f.nets.includes(net)),
  );
  return { total: matches.length, offset, limit, findings: matches.slice(offset, offset + limit) };
}
