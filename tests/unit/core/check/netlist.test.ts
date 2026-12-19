import { describe, expect, it } from 'vitest';

import { compareNetlists, parseJlcedaNetlist } from '@zeroscrap/core';

type Parts = Record<string, [designator: string, pins: Record<string, string>]>;
const netlist = (parts: Parts) =>
  parseJlcedaNetlist(
    JSON.stringify({
      components: Object.fromEntries(
        Object.entries(parts).map(([id, [Designator, pins]]) => [
          id,
          {
            props: { Designator },
            pinInfoMap: Object.fromEntries(
              Object.entries(pins).map(([n, net]) => [n, { name: n, number: n, net }]),
            ),
          },
        ]),
      ),
    }),
    'test.enet',
  );

const base: Parts = { a: ['R1', { 1: 'VCC', 2: 'OUT' }], b: ['C1', { 1: 'OUT', 2: 'GND' }] };

describe('N4 原理图与 PCB 网表', () => {
  it('相同的网表没有问题，网络改名但连接不变也不算错误', () => {
    expect(compareNetlists(netlist(base), netlist(base))).toEqual([]);
    const renamed = netlist({ a: ['R1', { 1: 'VCC', 2: 'N1' }], b: ['C1', { 1: 'N1', 2: 'GND' }] });
    const found = compareNetlists(netlist(base), renamed);
    expect(found.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('引脚接到别的网络、少一个器件都报错', () => {
    const moved = netlist({ ...base, a: ['R1', { 1: 'VCC', 2: 'GND' }] });
    const found = compareNetlists(netlist(base), moved);
    expect(found.some((f) => f.severity === 'error' && f.code === 'N4')).toBe(true);
    expect(found.flatMap((f) => f.refs)).toContain('R1.2');
    const missing = compareNetlists(netlist(base), netlist({ a: base.a! }));
    expect(missing.some((f) => f.severity === 'error' && f.message.includes('C1'))).toBe(true);
  });

  it('格式不对时报出文件名', () => {
    expect(() => parseJlcedaNetlist('{', 'x.enet')).toThrow(/x\.enet/);
    expect(() => parseJlcedaNetlist('{}', 'x.enet')).toThrow(/components/);
  });
});
