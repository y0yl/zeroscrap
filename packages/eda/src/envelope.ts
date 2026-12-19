/**
 * 嘉立创EDA CLI（lceda-pro / easyeda-pro）的统一响应格式。
 * 实测（4.1.128）：无论成功失败，标准输出都是一个 JSON 信封，前面可能带一个空行（"\r\n"）；
 * 标准错误只有给人看的摘要。退出码：0 成功，1 执行错误，3 会话不存在（见 docs/eda-api-notes.md）。
 */
export interface EdaOk<T> {
  ok: true;
  value: T;
  logs?: unknown[];
  durationMs?: number;
}

export interface EdaErrorInfo {
  code: string;
  message: string;
  cause?: unknown;
}

export interface EdaFail {
  ok: false;
  error: EdaErrorInfo;
}

export type EdaEnvelope<T = unknown> = EdaOk<T> | EdaFail;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 CLI 标准输出里取出 JSON 信封。取不到时返回 `OUTPUT_NOT_JSON` 错误，而不是抛异常。 */
export function parseEnvelope(stdout: string): EdaEnvelope {
  const text = stdout.trim();
  const start = text.indexOf('{');
  if (start < 0) {
    return notJson(text);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    return notJson(text);
  }
  if (!isRecord(parsed) || typeof parsed.ok !== 'boolean') {
    return notJson(text);
  }
  if (parsed.ok) {
    const env: EdaOk<unknown> = { ok: true, value: parsed.value };
    if (Array.isArray(parsed.logs)) env.logs = parsed.logs;
    if (typeof parsed.durationMs === 'number') env.durationMs = parsed.durationMs;
    return env;
  }
  const error = isRecord(parsed.error) ? parsed.error : {};
  const info: EdaErrorInfo = {
    code: typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR',
    message: typeof error.message === 'string' ? error.message : '',
  };
  if (error.cause !== undefined) info.cause = error.cause;
  return { ok: false, error: info };
}

function notJson(text: string): EdaFail {
  const preview = text.length > 200 ? `${text.slice(0, 200)}…` : text;
  return {
    ok: false,
    error: { code: 'OUTPUT_NOT_JSON', message: `CLI 输出不是 JSON 信封：${preview || '（空）'}` },
  };
}
