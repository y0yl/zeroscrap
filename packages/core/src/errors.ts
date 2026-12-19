/**
 * 解析错误：必须带文件名、行号和原因。
 * CLI 遇到 ParseError 以退出码 2 结束（docs/PLAN.md §4）。
 */
export interface ParseErrorInit {
  /** 机器可读的错误代码，例如 `INVALID_UTF8`。 */
  code: string;
  /** 出错的文件名（调用方传入的显示名，不要求是磁盘路径）。 */
  file: string;
  /** 从 1 开始的行号；无法定位到行时省略。 */
  line?: number;
  /** 给人看的原因（中文）。 */
  reason: string;
}

export class ParseError extends Error {
  readonly code: string;
  readonly file: string;
  readonly line: number | undefined;
  readonly reason: string;

  constructor(init: ParseErrorInit) {
    const where = init.line === undefined ? init.file : `${init.file}:${init.line}`;
    super(`${where}: ${init.reason}`);
    this.name = 'ParseError';
    this.code = init.code;
    this.file = init.file;
    this.line = init.line;
    this.reason = init.reason;
  }
}
