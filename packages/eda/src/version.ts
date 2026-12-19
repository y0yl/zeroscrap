export type EdaEdition = 'mainland' | 'international';

export interface EdaClientVersion {
  /** 产品名：`JLCEDA Pro`（嘉立创EDA专业版）或 `EasyEDA Pro`。 */
  product: string;
  edition: EdaEdition;
  /** 形如 `4.1.128`。 */
  version: string;
  /** 构建号，形如 `eafc08c8`；帮助头里没有时省略。 */
  build?: string;
}

/** 支持 CLI 的最低客户端版本（easyeda-cli skill）。 */
export const MIN_CLI_VERSION = '4.1.70';
/** 本项目实测验证过的客户端版本。 */
export const VERIFIED_VERSION = '4.1.128';

const HEADER = /^(JLCEDA Pro|EasyEDA Pro)\s+(\d+\.\d+\.\d+)(?:\.([0-9A-Za-z]+))?/m;

/** 解析 `--help` 的第一行，例如 `JLCEDA Pro 4.1.128.eafc08c8`。 */
export function parseHelpHeader(helpText: string): EdaClientVersion | null {
  const match = HEADER.exec(helpText);
  if (!match) return null;
  const [, product = '', version = '', build] = match;
  const result: EdaClientVersion = {
    product,
    edition: product === 'JLCEDA Pro' ? 'mainland' : 'international',
    version,
  };
  if (build !== undefined) result.build = build;
  return result;
}

/** 比较 `a.b.c` 形式的版本号：a < b 返回负数，相等返回 0，a > b 返回正数。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10));
  const pb = b.split('.').map((n) => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
