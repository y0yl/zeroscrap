import { describe, it, expect } from 'vitest';
import { loadPackage, runChecks, renderHtmlReport, type CheckInput } from '@zeroscrap/core';
import { filesOf, referenceOf, sample } from './board.ts';

function fixture(change: (text: string) => string, ext = 'GTL'): CheckInput {
  const design = sample();
  const files = filesOf(design);
  const current = loadPackage(files);
  const file = files.find((f) => f.name.endsWith('.' + ext))!;
  file.bytes = new TextEncoder().encode(change(new TextDecoder().decode(file.bytes)));
  return { reference: referenceOf(design), current, package: loadPackage(files) };
}

describe('必需层和依赖关系', () => {
  it('文件模式按配置层数定位内层，未知叠层时只检查连续性', () => {
    const input = fixture((s) => s);
    input.reference.source = 'ipc356';
    const result = runChecks(input);
    expect(result.checks.find((c) => c.code === 'F1')?.coverage?.note).toContain('未知总层数');
    for (const code of ['F4', 'C3'])
      expect(result.checks.find((c) => c.code === code)?.status).toBe('not_run');
    const configured = runChecks({ ...input, options: { copperLayers: 4 } });
    expect(configured.findings.filter((f) => f.code === 'F1').map((f) => f.layer)).toEqual([
      'IN1',
      'IN2',
    ]);
    expect(configured.checks.find((c) => c.code === 'N1')?.status).toBe('not_run');
  });
  it('多余铜层、缺阻焊和丝印，区分错误和警告，不重复报过期', () => {
    const input = fixture((s) => s);
    input.package = loadPackage(filesOf(sample(4)).filter((f) => !/[.]GT[SO]$/.test(f.name)));
    const { findings } = runChecks(input);
    expect(
      findings.filter((f) => f.code === 'F1').map((f) => [f.kind, f.layer, f.severity]),
    ).toEqual([
      ['extra_layer', 'IN1', 'error'],
      ['extra_layer', 'IN2', 'error'],
      ['missing_layer', 'GTS', 'error'],
      ['missing_layer', 'GTO', 'warning'],
    ]);
    expect(findings.filter((f) => f.code === 'F4')).toEqual([]);
  });
});

describe('坐标与成像差异', () => {
  it.each([
    ['MOMM', 'MOIN', 25.4],
    ['X46Y46', 'X45Y45', 10],
  ] as const)('错误声明 %s', (before, after, scale) => {
    const result = runChecks(fixture((s) => s.replace(before, after)));
    expect(result.findings).toMatchObject([{ code: 'F3', layer: 'TOP', evidence: { scale } }]);
    expect(result.checks.find((c) => c.code === 'N3')).toMatchObject({
      status: 'not_run',
    });
    expect(result.checks.find((c) => c.code === 'N3')?.reason).toContain('GTL');
  });
  it('整层平移给出带符号的偏移量', () => {
    const result = runChecks(
      fixture((s) => s.replace(/X(\d{5,})/g, (_, x: string) => 'X' + (Number(x) - 200000))),
    );
    expect(result.findings).toMatchObject([
      { code: 'F3', kind: 'translation', evidence: { offset: { x_mm: -0.2, y_mm: 0 } } },
    ]);
  });
  it('正确换算英寸、改变精度和成像顺序没有差异', () => {
    for (const input of [
      fixture((s) =>
        s
          .replace('MOMM', 'MOIN')
          .replace(
            /([XY])(\d{5,})/g,
            (_, axis: string, n: string) => axis + Math.round(Number(n) / 25.4),
          )
          .replace(/C,([\d.]+)/g, (_, n: string) => 'C,' + (Number(n) / 25.4).toFixed(9)),
      ),
      fixture((s) => s.replace('X46Y46', 'X45Y45').replace(/([XY]\d{4,})0/g, '$1')),
      fixture((s) => s.replace(/(D10\*\nX\d+Y\d+D03\*\n)(D10\*\nX\d+Y\d+D03\*\n)/, '$2$1')),
    ])
      expect(runChecks(input).findings).toEqual([]);
  });
  it.each([200000, 20000])('局部焊盘位移 %i nm 为 F4，区域可点击', (delta) => {
    const input = fixture((s) =>
      s.replace('X5000000Y10000000D03', 'X' + (5000000 + delta) + 'Y10000000D03'),
    );
    const outcome = runChecks(input);
    expect(outcome.findings.some((f) => f.code === 'F3')).toBe(false);
    const f = outcome.findings.find((f) => f.code === 'F4')!;
    expect(f.layer).toBe('TOP');
    expect(f.region!.area_mm2).toBeGreaterThan(0);
    expect(Math.abs(f.at!.x_mm - 5)).toBeLessThan(1);
    const html = renderHtmlReport({ title: '样本', meta: [], outcome, package: input.package });
    expect(html).toContain('zs-highlights');
    expect(html).toContain('data-id="F4-001"');
  });
  it('焊盘小幅移动时，差异范围不沿相连的斜线延伸', () => {
    const base = fixture((s) => s);
    const moved = (x: number) => {
      const files = filesOf(sample());
      const file = files.find((f) => f.name.endsWith('.GTL'))!;
      const extra =
        '%ADD90R,0.9X0.8*%\n%ADD91C,0.2*%\nG54D90*\nX' +
        (40000000 + x) +
        'Y40000000D03*\nG54D91*\nG01X40000000Y40000000D02*\nX43037110Y42121990D01*\nM02*';
      const text = new TextDecoder().decode(file.bytes);
      file.bytes = new TextEncoder().encode(text.replace('M02*', extra));
      return loadPackage(files);
    };
    const outcome = runChecks({ ...base, current: moved(0), package: moved(127000) });
    const { region } = outcome.findings.find((f) => f.code === 'F4')!;
    expect(region!.min.x_mm).toBeCloseTo(39.55, 2);
    expect(region!.max.x_mm).toBeCloseTo(40.577, 2);
  });
  it('删除走线和改变孔径都定位在改动处', () => {
    const track = runChecks(fixture((s) => s.replace('X25000000Y14000000D01*', '')));
    const point = track.findings.find((f) => f.code === 'F4')!.at!;
    expect(point.x_mm).toBeCloseTo(15, 1);
    expect(point.y_mm).toBeCloseTo(14, 1);
    const drill = runChecks(fixture((s) => s.replace('C0.300', 'C0.320'), 'DRL'));
    expect(drill.findings.find((f) => f.code === 'F4')).toMatchObject({
      layer: 'PTH',
      at: { x_mm: 15, y_mm: 10 },
    });
  });
  it('金属化属性变化有成像差异', () => {
    const input = fixture((s) => s);
    input.package.drills[0]!.plated = false;
    expect(runChecks(input).findings.some((f) => f.code === 'F4' && f.layer === 'NPTH')).toBe(true);
  });
});

describe('开槽和图层覆盖', () => {
  it('设计无槽明确标注，额外非金属化孔报错', () => {
    const input = fixture((s) => s);
    input.reference.cutouts = [];
    const empty = runChecks(input).checks.find((c) => c.code === 'C3');
    expect(empty?.coverage?.note).toContain('设计没有开槽');
    expect(empty?.status).toBe('pass');
    input.package = loadPackage(filesOf({ ...sample(), npth: [{ x: 8, y: 22, hole: 1 }] }));
    expect(runChecks(input).findings.filter((f) => f.code === 'C3')).toMatchObject([
      { kind: 'extra', severity: 'error', at: { x_mm: 8, y_mm: 22 } },
    ]);
  });
  it('丝印和文档图形变化为警告，钻孔图不参与异或', () => {
    const files = filesOf(sample());
    const empty = files.find((f) => f.name.endsWith('GTO'))!;
    files.push({ ...empty, name: 'doc.GDL' }, { ...empty, name: 'drill.GDD' });
    const current = loadPackage(files);
    const made = files.map((f) =>
      /\.(GTO|GDL|GDD)$/.test(f.name) ? { ...f, bytes: files[0]!.bytes } : f,
    );
    const result = runChecks({
      package: loadPackage(made),
      current,
      reference: referenceOf(sample()),
    });
    expect(
      result.findings.filter((f) => f.code === 'F4').map((f) => [f.layer, f.severity]),
    ).toEqual([
      ['GTO', 'warning'],
      ['GDL', 'warning'],
    ]);
  });
  it('钻孔按内容识别，单位错误阻断连通性，不重复报告过期', () => {
    const design = sample();
    design.vias.push({ net: null, x: 16, y: 12, d: 0.6, hole: 0.3 });
    const files = filesOf(design);
    const current = loadPackage(files);
    const drill = files.find((f) => f.name.endsWith('DRL'))!;
    drill.name = 'renamed.DRL';
    drill.bytes = Buffer.from(new TextDecoder().decode(drill.bytes).replace('METRIC', 'INCH'));
    const result = runChecks({
      package: loadPackage(files),
      current,
      reference: referenceOf(design),
    });
    expect(result.findings).toMatchObject([
      { code: 'F3', layer: 'PTH', evidence: { scale: 25.4 } },
    ]);
    expect(result.checks.find((c) => c.code === 'N1')?.status).toBe('not_run');
  });
});
