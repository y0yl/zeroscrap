import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { main } from '@zeroscrap/cli';
import { applyFlags, loadConfig, parseConfig } from '../../../packages/cli/src/config.ts';

describe('核验配置', () => {
  it('示例配置包含可用的网络分组、槽宽和双项要求', async () => {
    const config = await loadConfig('zeroscrap.example.yaml');
    expect(config.options.clearance).toEqual({
      groups: { HV: ['L', 'N'], SELV: ['GND', '3V3'] },
      slotWidthMm: 1,
      rules: [{ between: ['HV', 'SELV'], clearanceMm: 2, creepageMm: 3 }],
    });
  });
  const prefix = 'clearance:\n  groups: { a: [A], b: [B] }\n  slotWidthMm: 0\n  rules:\n';
  it('允许单项要求，零值保留', () => {
    const config = parseConfig(prefix + '    - between: [a, b]\n      creepageMm: 0', 'a.yaml');
    expect(config.options.clearance?.rules).toEqual([{ between: ['a', 'b'], creepageMm: 0 }]);
  });
  it('保留全部配置，命令行只替换已指定的字段', () => {
    const { options, severityOverrides } = parseConfig(
      `copperLayers: 4
positionToleranceMm: 0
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
      copperLayers: 4,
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
    ['clearance:\n  groups: {a: []}', 2, '分组不能为空'],
    ['clearance:\n  groups: {a: [1]}', 2, '非空字符串'],
    ['clearance:\n  groups: {}\n  rules: []', 2, 'slotWidthMm'],
    ['clearance:\n  groups: {}\n  slotWidthMm: -1', 3, '非负数'],
    ['clearance:\n  slots: 1', 2, '未知配置键'],
    [prefix + '    - between: [a]', 5, '两个不同'],
    [prefix + '    - between: [a, c]', 5, '分组不存在'],
    [prefix + '    - between: [a, b]', 5, 'clearanceMm'],
    [prefix + '    - clearanceMm: 1', 5, 'between'],
    [prefix + '    - between: [a, b]\n      creepageMm: .inf', 6, '非负数'],
    [prefix + '    - between: [a, b]\n      clearanceMm: "2"', 6, '非负数'],
    [prefix + '    - between: [a, b]\n      typo: 1', 6, '未知配置键'],
    ['copperLayers: 0', 1, '正整数'],
    ['copperLayers: 2.5', 1, '正整数'],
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
