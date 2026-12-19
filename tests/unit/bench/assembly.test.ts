import { describe, expect, it } from 'vitest';
import {
  assemblyKinds,
  applyAssemblyFaults,
  planAssemblyFaults,
  editStencil,
  planAssembly,
  type AssemblyFault,
  type AssemblyKind,
} from '@zeroscrap/bench';
import type { ProductionExport } from '@zeroscrap/eda';
import { zipSync } from 'fflate';
import { parseBom, parseGerber, parsePickAndPlace } from '@zeroscrap/core';
import { editBom, editPlacements } from '../../../packages/bench/src/faults/files.ts';

function fault(kind: AssemblyKind, ref = 'R1'): AssemblyFault {
  return {
    kind,
    ref,
    id: kind,
    description: kind,
    nets: [],
    refs: [ref],
    at: { x_mm: 1, y_mm: -1 },
    layerId: 1,
    correct: {},
    expected: '',
  };
}

const utf16 = (text: string) => Buffer.from('\ufeff' + text, 'utf16le');
describe('坐标文件只改目标列（UTF-16LE、BOM、CRLF）', () => {
  const header =
    'Designator\tMid X\tMid Y\tRef X\tRef Y\tPad X\tPad Y\tLayer\tRotation\tComment\r\n';
  const target =
    '"R1"\t"1.000mm"\t"-2mm"\t"1mm"\t"-2mm"\t"-0.700mm"\t"-2mm"\t"B"\t"270"\t"电阻"\r\n';
  const encode = (row: string) =>
    utf16(header + target.replace('R1', 'R10') + row + target.replace('R1', 'R2'));
  it.each([
    ['rotate_90', target.replace('"270"', '"0"')],
    ['rotate_180', target.replace('"270"', '"90"')],
    ['side', target.replace('"B"', '"T"')],
    [
      'offset',
      target.replace('1.000mm', '1.5mm').replace('"1mm"', '"1.5mm"').replace('-0.700mm', '-0.2mm'),
    ],
  ] as const)('%s', (kind, expected) => {
    const before = encode(target);
    const result = editPlacements(before, [fault(kind)]);
    expect(result).toEqual(encode(expected));
    expect(before).toEqual(encode(target));
    expect(parsePickAndPlace(result, 'pnp.csv').records).toHaveLength(3);
  });
});

describe('BOM 维持数量与位号一致（UTF-16LE、BOM、LF）', () => {
  const header = 'No.\tQuantity\tDesignator\tFootprint\tComment\n';
  const first = '1\t1\tR10\tR0402\t电阻\n',
    last = '3\t1\tC1\tC0603\t电容\n';
  const row = '2\t3\tR2,R1,R3\tR0603\t10kΩ\n';
  const before = utf16(header + first + row + last);
  it.each([
    [fault('missing_ref'), '2\t2\tR2,R3\tR0603\t10kΩ\n'],
    [{ ...fault('extra_ref', 'R99'), donor: 'R1' }, '2\t4\tR2,R1,R3,R99\tR0603\t10kΩ\n'],
    [fault('footprint'), '2\t2\tR2,R3\tR0603\t10kΩ\n4\t1\tR1\tR0603_ALT\t10kΩ\n'],
  ] as const)('$kind 只影响目标行', (f, expected) => {
    const result = editBom(before, [f]);
    expect(result).toEqual(utf16(header + first + expected + last));
    for (const r of parseBom(result, 'bom.csv').records)
      expect(r.quantity).toBe(r.designators.length);
  });
  it('单独成行时删整行或原地改封装', () => {
    expect(editBom(before, [fault('missing_ref', 'R10')])).toEqual(utf16(header + row + last));
    expect(editBom(before, [fault('footprint', 'C1')])).toEqual(
      utf16(header + first + row + last.replace('C0603', 'C0603_ALT')),
    );
  });
  it('同一物料行同时删、加、改，只有拆出的位号变更封装', () => {
    const result = editBom(before, [
      fault('missing_ref'),
      fault('footprint', 'R2'),
      { ...fault('extra_ref', 'R99'), donor: 'R3' },
    ]);
    expect(result).toEqual(
      utf16(header + first + '2\t2\tR3,R99\tR0603\t10kΩ\n4\t1\tR2\tR0603_ALT\t10kΩ\n' + last),
    );
  });
});

describe('钢网开口', () => {
  const header = '%FSLAX45Y45*%\r\n%MOMM*%\r\n%ADD10R,0.4X0.5*%\r\nG75*\r\nG54D10*\r\n';
  const next = 'G01X300000Y-100000D03*\r\nM02*\r\n';
  const file = (text: string) => ({ name: 'top.GTP', bytes: Buffer.from(text) });
  it.each([
    ['D03', 'G01X100000Y-100000D03*\r\n'],
    [
      'G36',
      'G36*\r\nG01X80000Y-80000D02*\r\nG01X120000Y-80000D01*\r\nG01X120000Y-120000D01*\r\nG01X80000Y-120000D01*\r\nG01X80000Y-80000D01*\r\nG37*\r\n',
    ],
  ])('删除 %s，后续闪绘仍用同一光圈', (_, target) => {
    const result = editStencil(file(header + target + next), fault('missing_opening'));
    expect(result.bytes).toEqual(Buffer.from(header + next));
    expect(parseGerber(result.bytes, result.name).objects).toMatchObject([
      { kind: 'flash', aperture: { id: 10 }, position: { x: 3000000, y: -1000000 } },
    ]);
  });
  it('只在 M02 前加一个区域，已有开口不变，重复加时报错', () => {
    const result = editStencil(file(header + next), fault('extra_opening'));
    const text = Buffer.from(result.bytes).toString();
    expect(text.replace(/G36\*[\s\S]+G37\*\r\n/, '')).toBe(header + next);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
    expect(parseGerber(result.bytes, result.name).objects.map((o) => o.kind)).toEqual([
      'flash',
      'region',
    ]);
    expect(() => editStencil(result, fault('extra_opening'))).toThrow(/有 1 个开口/);
    expect(() => editStencil(file(header + next), fault('missing_opening'))).toThrow(/有 0 个开口/);
  });
});

describe('装配计划（合成器件）', () => {
  const at = { x: 1e6, y: -1e6 };
  const parts = Array.from({ length: 12 }, (_, i) => ({
    ref: 'P' + i,
    origin: at,
    side: 'T' as const,
    rotation: 270,
    footprint: i === 1 ? 'R0603' : 'other',
    pads: [
      { pin: '1', at, ...(i === 0 && { hole: {} }) },
      { pin: '2', at: { x: -1e6, y: -1e6 } },
    ],
  }));
  it('种子决定器件，单独保留通孔和两脚对称封装，十种故障互不占用器件', () => {
    const plan = planAssembly(parts, '1', assemblyKinds);
    expect(plan).toEqual(planAssembly([...parts].reverse(), '1', assemblyKinds));
    expect(plan).not.toEqual(planAssembly(parts, '2', assemblyKinds));
    expect(plan).toHaveLength(10);
    expect(new Set(plan.map((f) => f.donor ?? f.ref)).size).toBe(10);
    expect(plan.find((f) => f.kind === 'rotate_180')).toMatchObject({
      ref: 'P1',
      expected: 'A2',
      correct: { rotation: 270 },
    });
    expect(plan.find((f) => f.kind === 'extra_opening')).toMatchObject({
      refs: ['P0.1'],
      expected: 'S2',
    });
    expect(plan.find((f) => f.kind === 'dnp')).toMatchObject({
      expected: 'B4',
      correct: { inBom: false },
    });
    expect(() => planAssembly(parts.slice(2), '1', ['rotate_180'])).toThrow(/rotate_180/);
  });
});

describe('不贴件混包（模拟 EDA 导出）', () => {
  function board(mounted: boolean): ProductionExport {
    const file = (name: string, b: Uint8Array) => ({
      name,
      size: b.length,
      type: '',
      base64: Buffer.from(b).toString('base64'),
    });
    const list = mounted ? '1\t2\tR1,R2\tR0603\n' : '1\t1\tR2\tR0603\n';
    return {
      editorVersion: '模拟',
      project: { uuid: 'p', name: 'p', friendlyName: 'p' },
      board: { name: 'ZS-test', pcbUuid: mounted ? 'original' : 'copy', schUuid: 'sch' },
      files: {
        gerber: file('gerber.zip', zipSync({ 'top.GTP': Buffer.from('M02*') })),
        bomCsv: file('bom.csv', utf16('No.\tQuantity\tDesignator\tFootprint\n' + list)),
        pnpCsv: file(
          'pnp.csv',
          utf16('Designator\tMid X\tMid Y\tLayer\tRotation\r\n"R1"\t"1mm"\t"2mm"\t"T"\t"0"\r\n'),
        ),
      },
      data: {
        stackup: {
          layers: [1, 2].map((layerId) => ({ layerId, zIndex: layerId, kind: 'copper' })),
        },
        components: [
          {
            Designator: 'R1',
            Layer: 1,
            AddIntoBom: mounted,
            Footprint: { name: 'R0603' },
            X: 10,
            Y: 20,
            Rotation: 0,
            pins: [],
          },
        ],
        freePads: [],
        vias: [],
        lines: [],
        pours: [],
        poured: [],
        fills: [],
      },
      errors: [],
      timings: {},
      schNetlists: {},
    };
  }
  it('保留副本的图元、坐标和钢网，仅换回原板 BOM，核对副本标记与导出', () => {
    const clean = board(true),
      copy = board(false);
    const plan = planAssemblyFaults(clean, '1', ['dnp']);
    const result = applyAssemblyFaults(clean, plan, copy);
    expect(result.source.data).toBe(copy.data);
    expect(result.source.files.pnpCsv).toBe(copy.files.pnpCsv);
    expect(result.source.files.gerber).toBe(copy.files.gerber);
    expect(result.source.files.bomCsv).toBe(clean.files.bomCsv);
    expect(result.faults).toMatchObject([{ expected: 'B4', valid: true, ref: 'R1', line: 2 }]);
    expect(() => applyAssemblyFaults(clean, plan, { ...copy, data: clean.data })).toThrow(/未排除/);
    expect(() => applyAssemblyFaults(clean, plan, { ...copy, files: clean.files })).toThrow(
      /未排除/,
    );
  });
});
