import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { main } from '@zeroscrap/cli';
import { applyFlags, parseConfig } from '../../../packages/cli/src/config.ts';

describe('核验配置', () => {
  it('保留全部配置，命令行只替换已指定的字段', () => {
    const { options, severityOverrides } = parseConfig(
      `positionToleranceMm: 0
angleToleranceDeg: 1
stencilThicknessMm: 0.1
minAreaRatio: 0.66
minWidthRatio: 1.6
allowedShorts: [[A,B,C]]
dnpRefs: [D1]
throughHoleReflowRefs: [J1]
severityOverrides: { N1: info, S3: error, N2: warn }`,
      'rules.yaml',
    );
    expect(options).toEqual({
      positionToleranceMm: 0,
      angleToleranceDeg: 1,
      stencilThicknessMm: 0.1,
      minAreaRatio: 0.66,
      minWidthRatio: 1.6,
      allowedShorts: [['A', 'B', 'C']],
      dnpRefs: ['D1'],
      throughHoleReflowRefs: ['J1'],
    });
    expect(severityOverrides).toEqual({ N1: 'info', S3: 'error', N2: 'warning' });
    applyFlags(options, {
      'position-tolerance-mm': '0.02',
      'angle-tolerance-deg': '0',
      'stencil-thickness-mm': '0.15',
      'min-area-ratio': '0.8',
      'allow-short': ['A,B', 'C,D'],
    });
    expect(options).toMatchObject({
      positionToleranceMm: 0.02,
      angleToleranceDeg: 0,
      stencilThicknessMm: 0.15,
      minAreaRatio: 0.8,
      minWidthRatio: 1.6,
      allowedShorts: [
        ['A', 'B'],
        ['C', 'D'],
      ],
    });
  });
  it.each([
    ['bad: false', 1, '未知配置键'],
    ['# comment\npositionToleranceMm: "0.01"', 2, '非负数'],
    ['minAreaRatio: .nan', 1, '非负数'],
    ['minWidthRatio: -1', 1, '非负数'],
    ['stencilThicknessMm: 0', 1, '正数'],
    ['dnpRefs:\n  - C1\n  - 5', 3, '非空字符串'],
    ['throughHoleReflowRefs: J1', 1, '列表'],
    ['allowedShorts:\n  - [A,A]', 2, '不同的网络名'],
    ['allowedShorts: [A,B]', 1, '列表'],
    ['severityOverrides:\n  N9: info', 2, '未知检查代码'],
    ['severityOverrides:\n  B2: false', 2, '严重度'],
    ['dnpRefs: []\ndnpRefs: []', 2, 'YAML'],
    ['[a,b]', 1, '映射'],
  ] as const)('错误定位 %s', (raw, line, reason) => {
    expect(() => parseConfig(raw, 'a.yaml')).toThrow(
      new RegExp('a.yaml:' + line + ': .*' + reason),
    );
  });
  it('错误配置、缺参数、无效组合返回 4，不访问编辑器', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zs-config-'));
    const bad = join(dir, 'bad.yaml');
    const get = vi.fn();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      writeFileSync(bad, '# test\nstencilThicknessMm: true');
      for (const args of [
        ['--config', bad],
        ['--config', bad + '.absent'],
        ['--files'],
        ['--ipc356', 'x'],
        ['--files', 'a', '--ipc356', 'b', '--ipc356', 'c'],
        ['--min-width-ratio', 'abc'],
        ['--allow-short', 'A,'],
      ])
        expect(await main(['check', ...args], get)).toBe(4);
      expect(stderr.mock.calls[0]?.[0]).toContain('bad.yaml:2: stencilThicknessMm');
      expect(get).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
