import { readFile } from 'node:fs/promises';

import {
  checkTitles,
  numberFindings,
  summarizeCheck,
  type CheckCode,
  type CheckInput,
  type CheckOutcome,
  type Severity,
} from '@zeroscrap/core';
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Node } from 'yaml';

export type CheckOptions = NonNullable<CheckInput['options']>;
type Overrides = Partial<Record<CheckCode, Severity>>;
export interface Config {
  options: CheckOptions;
  severityOverrides: Overrides;
}

export const numericFlags = {
  'position-tolerance-mm': 'positionToleranceMm',
  'angle-tolerance-deg': 'angleToleranceDeg',
  'stencil-thickness-mm': 'stencilThicknessMm',
  'min-area-ratio': 'minAreaRatio',
  'min-width-ratio': 'minWidthRatio',
} as const;

function numeric(key: string, value: unknown, fail: (reason: string) => never) {
  const positive = key === 'stencilThicknessMm';
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && !value))
    return fail(key + (positive ? ' 必须是正数' : ' 必须是非负数'));
  return value;
}

export function parseConfig(text: string, file: string): Config {
  const lines = new LineCounter();
  const doc = parseDocument<Node>(text, { lineCounter: lines, prettyErrors: false });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem)
    throw new Error(
      `${file}:${lines.linePos(problem.pos[0]).line}: YAML 格式错误，${problem.message}`,
    );
  const options: CheckOptions = {};
  const severityOverrides: Overrides = {};
  type Item = Node | null;
  function fail(item: Item, reason: string): never {
    throw new Error(`${file}:${lines.linePos(item?.range?.[0] ?? 0).line}: ${reason}`);
  }
  function entries(item: Item, name: string) {
    if (!isMap<Node, Node | null>(item)) return fail(item, name + ' 必须是映射');
    return item.items.map(({ key, value }) => {
      if (!isScalar(key) || typeof key.value !== 'string')
        return fail(key, name + ' 的键必须是字符串');
      return { key, name: key.value, value };
    });
  }
  function list(item: Item, name: string) {
    if (!isSeq<Node>(item)) return fail(item, name + ' 必须是列表');
    return item.items;
  }
  function strings(item: Item, name: string) {
    return list(item, name).map((v) => {
      if (!isScalar(v) || typeof v.value !== 'string' || !v.value.trim())
        return fail(v, name + ' 需要非空字符串');
      return v.value.trim();
    });
  }
  for (const { key, name, value } of entries(doc.contents, '配置')) {
    const where = value ?? key;
    switch (name) {
      case 'positionToleranceMm':
      case 'angleToleranceDeg':
      case 'stencilThicknessMm':
      case 'minAreaRatio':
      case 'minWidthRatio':
        options[name] = numeric(name, isScalar(value) ? value.value : null, (reason) =>
          fail(where, reason),
        );
        break;
      case 'dnpRefs':
      case 'throughHoleReflowRefs':
        options[name] = strings(where, name);
        break;
      case 'allowedShorts':
        options.allowedShorts = list(where, name).map((group) => {
          const nets = strings(group, name);
          if (new Set(nets).size < 2) fail(group, '短接组至少需要两个不同的网络名');
          return nets;
        });
        break;
      case 'severityOverrides':
        for (const rule of entries(where, name)) {
          if (!Object.hasOwn(checkTitles, rule.name)) fail(rule.key, '未知检查代码 ' + rule.name);
          const level = isScalar(rule.value) ? rule.value.value : null;
          if (level !== 'error' && level !== 'warning' && level !== 'info' && level !== 'warn')
            fail(rule.value ?? rule.key, '严重度应为 error、warning 或 info');
          severityOverrides[rule.name as CheckCode] = level === 'warn' ? 'warning' : level;
        }
        break;
      default:
        fail(key, '未知配置键 ' + name);
    }
  }
  return { options, severityOverrides };
}

export async function loadConfig(file?: string): Promise<Config> {
  const path = file ?? 'zeroscrap.yaml';
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (file === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return { options: {}, severityOverrides: {} };
    throw new Error(`${path}:1: 无法读取配置，${(error as Error).message}`, { cause: error });
  }
  return parseConfig(text, path);
}

export function applyFlags(
  options: CheckOptions,
  flags: Partial<Record<keyof typeof numericFlags, string>> & { 'allow-short'?: string[] },
) {
  for (const [flag, key] of Object.entries(numericFlags)) {
    const raw = flags[flag as keyof typeof numericFlags];
    if (raw !== undefined)
      options[key] = numeric(key, raw.trim() ? Number(raw) : NaN, (reason) => {
        throw new Error('--' + flag + ' ' + reason);
      });
  }
  if (flags['allow-short'])
    options.allowedShorts = flags['allow-short'].map((text) => {
      const nets = text.split(',').map((s) => s.trim());
      if (nets.includes('') || new Set(nets).size < 2)
        throw new Error(`--allow-short 需要至少两个不同的网络名，例如 AGND,GND：${text}`);
      return nets;
    });
}

/** 保留原级别，同步更新编号、各项计数和结论。 */
export function applySeverity(outcome: CheckOutcome, overrides: Overrides): string[] {
  const notes: string[] = [];
  for (const [code, level] of Object.entries(overrides)) {
    const affected = outcome.findings.filter((f) => f.code === code && f.severity !== level);
    const from = [...new Set(affected.map((f) => f.severity))].join('/');
    notes.push(`${code} ${from ? from + ' → ' : ''}${level}（变更 ${affected.length} 条）`);
    for (const f of affected) {
      f.evidence = { ...f.evidence, originalSeverity: f.severity };
      f.severity = level;
    }
  }
  if (notes.length) {
    outcome.findings = numberFindings(
      outcome.findings.map((f) => {
        const { id, ...draft } = f;
        void id;
        return draft;
      }),
    );
    for (const c of outcome.checks)
      if (c.status !== 'not_run') Object.assign(c, summarizeCheck(c.code, outcome.findings));
  }
  return notes;
}
