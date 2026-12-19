import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';

import { CORE_VERSION } from '@zeroscrap/core';

import { isString, object, queryFindings } from './reports.ts';
import { parseCall, tools, type Call, type CheckArgs } from './tools.ts';

export { summarizeRun } from './reports.ts';
export type { CheckArgs } from './tools.ts';
export const MCP_VERSION = CORE_VERSION;
const versions = ['2025-06-18', '2025-03-26', '2024-11-05'];
type Id = string | number;
type Doctor = () => Promise<object>;
type Reply = {
  jsonrpc: '2.0';
  id: Id | null;
  result?: object;
  error?: { code: number; message: string };
};
const failure = (id: Id | null, code: number, message: string): Reply => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});
const validId = (id: unknown): id is Id => isString(id) || Number.isSafeInteger(id);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function check(
  workerUrl: URL,
  args: Extract<Call, { name: 'zs_check' }>['args'],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const out = resolve(args.out ?? join('runs', 'check', randomUUID()));
  // 防止已有报告链接把输出重定向到其他文件。
  for (const name of ['report.html', 'findings.json']) {
    const info = await lstat(join(out, name)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (info && (!info.isFile() || info.nlink !== 1))
      throw new Error(name + ':1: 拒绝覆盖链接或特殊文件');
  }
  signal.throwIfAborted();
  return new Promise<object>((accept, reject) => {
    const worker = new Worker(workerUrl, { workerData: 'zs_check', stdout: true });
    worker.stdout.pipe(process.stderr, { end: false });
    worker.once('error', reject);
    let result: object | undefined;
    worker.once('message', (value: object) => {
      result = value;
    });
    worker.once('exit', (code) => {
      if (code !== 0 || !result) reject(new Error('核验线程异常退出，退出码 ' + code));
      else accept(result);
    });
    worker.postMessage({ ...args, out } satisfies CheckArgs);
  });
}

function toolResult(structuredContent: object) {
  return {
    isError: 'error' in structuredContent,
    structuredContent,
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  };
}

export async function serveMcp(doctor: Doctor, workerUrl: URL) {
  let version: string | undefined;
  let ready = false;
  let tail: Promise<void> = Promise.resolve();
  const active = new Map<Id, AbortController>();

  function execute(call: Call, signal: AbortSignal) {
    if (call.name === 'zs_doctor') return doctor();
    if (call.name === 'zs_findings') return queryFindings(call.args);
    // 排队中的取消直接跳过。已开始的核验须完成 EDA 会话清理，取消后丢弃响应。
    const job = tail.then(() => check(workerUrl, call.args, signal));
    tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }

  async function dispatch(request: unknown): Promise<Reply | undefined> {
    if (
      !object(request) ||
      request.jsonrpc !== '2.0' ||
      !isString(request.method) ||
      ('id' in request && !validId(request.id))
    )
      return failure(null, -32600, '无效的 JSON-RPC 请求');
    const { method, id, params = {} } = request;
    if (!validId(id)) {
      if (!object(params)) return;
      if (method === 'notifications/initialized' && version) ready = true;
      if (method === 'notifications/cancelled' && validId(params.requestId))
        active.get(params.requestId)?.abort();
      return;
    }
    const ok = (result: object): Reply => ({ jsonrpc: '2.0', id, result });
    const invalid = (message: string) => failure(id, -32602, message);
    if (active.has(id)) return failure(id, -32600, '请求编号仍在使用');
    if (!object(params) || ('_meta' in params && !object(params._meta)))
      return invalid('params 必须是对象');
    if (method === 'ping') return ok({});
    if (method === 'initialize') {
      const { protocolVersion, capabilities, clientInfo } = params;
      if (version) return failure(id, -32600, '已初始化');
      if (
        !isString(protocolVersion) ||
        !object(capabilities) ||
        !object(clientInfo) ||
        !isString(clientInfo.name) ||
        !isString(clientInfo.version)
      )
        return invalid('需要 protocolVersion、capabilities 和 clientInfo（name、version）');
      version = versions.includes(protocolVersion) ? protocolVersion : versions[0]!;
      return ok({
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ZeroScrap', version: MCP_VERSION },
      });
    }
    if (method !== 'tools/list' && method !== 'tools/call') return failure(id, -32601, '未知方法');
    if (!ready) return failure(id, -32002, '请先完成初始化');
    if (method === 'tools/list')
      return 'cursor' in params ? invalid('无效的分页游标') : ok({ tools });
    let call: Call;
    try {
      call = parseCall(params);
    } catch (error) {
      return invalid(messageOf(error));
    }
    const controller = new AbortController();
    active.set(id, controller);
    try {
      const value = await execute(call, controller.signal);
      if (!controller.signal.aborted) return ok(toolResult(value));
    } catch (error) {
      if (!controller.signal.aborted) return ok(toolResult({ error: messageOf(error) }));
    } finally {
      active.delete(id);
    }
    return undefined;
  }

  async function receive(line: string) {
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      return failure(null, -32700, 'JSON 解析失败');
    }
    // 2025-03-26 支持批量消息，2025-06-18 已移除此能力。
    if (Array.isArray(request) && version === '2025-03-26' && request.length) {
      const replies = (await Promise.all(request.map(dispatch))).filter(Boolean);
      return replies.length ? replies : undefined;
    }
    return dispatch(request);
  }

  const pending = new Set<Promise<void>>();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const work = receive(line)
      .then((reply) => {
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      })
      .finally(() => pending.delete(work));
    pending.add(work);
  }
  await Promise.all(pending);
}
