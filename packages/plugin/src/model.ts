import type { Finding, Severity } from '@zeroscrap/core';

export const severity = { error: '错误', warning: '警告', info: '提示' };
const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export function visible(items: Finding[], code = '') {
  return items
    .filter((f) => !code || f.code === code)
    .sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function position(f: Finding) {
  if (!f.at) return null;
  return { x: f.at.x_mm / 0.0254, y: f.at.y_mm / 0.0254 };
}

export function noPosition(f: Finding) {
  return f.code === 'N4'
    ? '网表差异没有唯一的板上坐标。'
    : '这条检查未给出可定位的几何点，无法跳转。';
}
