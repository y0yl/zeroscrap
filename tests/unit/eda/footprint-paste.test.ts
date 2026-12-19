import { describe, expect, it } from 'vitest';
import {
  area,
  difference,
  loadPackage,
  parseGerber,
  renderLayer,
  runChecks,
} from '@zeroscrap/core';
import { buildReference } from '@zeroscrap/eda';
import { filesOf, sample } from '../core/check/board.ts';

// 4.1.128 实测裁剪：底面 R0603 的 1 脚、封装局部轮廓和对应的 GBP 区域。
const fill =
  '{"type":"FILL","id":"e6"}||{"layerId":7,"width":0.2,"fillStyle":"SOLID","path":[[-47.048,-17.716,"L",-15.552,-17.716,-13.583,-15.747,-13.583,-6.772,-28.15,-6.772,-28.15,6.22,-13.583,6.22,-13.583,15.749,-15.552,17.717,-47.048,17.717,-49.016,15.749,-49.016,-15.747,-47.048,-17.716]]}';
const pad = '{"type":"PAD"}||{"layerId":1}|';
const region = `G36*
G01X260899Y-3144398D02*
G01X260899Y-3224398D01*
G01X255897Y-3229399D01*
G01X233101Y-3229399D01*
G01X233101Y-3192399D01*
G01X200101Y-3192399D01*
G01X200101Y-3229399D01*
G01X175898Y-3229399D01*
G01X170899Y-3224398D01*
G01X170899Y-3144398D01*
G01X175898Y-3139399D01*
G01X255897Y-3139399D01*
G01X260899Y-3144398D01*
G37*`;

function fixture(source?: string, body = region) {
  const reference = buildReference({
    stackup: { layers: [1, 2].map((layerId) => ({ layerId, kind: 'copper', zIndex: layerId })) },
    components: [
      {
        Designator: 'R2',
        Layer: 2,
        X: 85,
        Y: -1285,
        Rotation: 270,
        AddIntoBom: true,
        Footprint: { uuid: 'fp', name: 'R0603' },
        pins: [{ PrimitiveId: 'p1' }],
      },
    ],
    freePads: [
      {
        PrimitiveId: 'p1',
        PadNumber: '1',
        Layer: 2,
        X: 85,
        Y: -1255.3,
        Rotation: -90,
        Pad: ['RECT', 31.8, 34, 0],
        Hole: null,
        SolderMaskAndPasteMaskExpansion: { bottomPasteMask: -3937 },
      },
    ],
    vias: [],
    lines: [],
    pours: [],
    poured: [],
    fills: [],
    ...(source !== undefined && { footprints: { fp: { name: 'R0603', source } } }),
  });
  const pack = loadPackage(filesOf(sample()));
  const gerber = parseGerber(
    new TextEncoder().encode(`%FSLAX45Y45*%\n%MOMM*%\nG75*\n${body}\nM02*\n`),
    'bottom.GBP',
  );
  pack.paste.bottom = { fileName: 'bottom.GBP', gerber };
  const result = runChecks({ package: pack, reference });
  return {
    reference,
    gerber,
    s1: result.checks.find((c) => c.code === 'S1'),
    stencil: result.findings.filter((f) => f.code === 'S1' || f.code === 'S2'),
  };
}

describe('封装自画的钢网开口', () => {
  it('底层先镜像再旋转，非矩形开口与原始 GBP 对齐，删除后定位到焊盘', () => {
    const { reference, gerber, s1, stencil } = fixture(pad + '\n' + fill);
    expect(reference.warnings).toEqual([]);
    const paste = reference.components[0]!.paste!;
    expect(paste.top).toEqual([]);
    expect(paste.bottom).toHaveLength(1);
    const actual = renderLayer(gerber);
    const xor = [...difference(paste.bottom, actual), ...difference(actual, paste.bottom)];
    expect(xor.reduce((n, p) => n + area(p), 0) / area(actual[0]!)).toBeLessThanOrEqual(0.01);
    expect(s1).toMatchObject({ status: 'pass', coverage: { checked: 1, skipped: 0 } });
    expect(stencil).toEqual([]);
    expect(fixture(fill, '').stencil).toMatchObject([
      { code: 'S1', kind: 'missing_opening', severity: 'error', layer: 'BOTTOM', refs: ['R2.1'] },
    ]);
  });

  it('局部底层图形翻到板顶，不补板底开口', () => {
    const { reference, stencil } = fixture(fill.replace('"layerId":7', '"layerId":8'));
    expect(reference.components[0]!.paste?.top).toHaveLength(1);
    expect(stencil).toMatchObject([
      { code: 'S2', kind: 'unexpected_opening', severity: 'warning' },
    ]);
  });

  it('旧快照没有源码，自带开口关闭时不能判通过或认定多开', () => {
    const { s1, stencil } = fixture();
    expect(s1).toMatchObject({
      status: 'not_run',
      coverage: { checked: 0, skipped: 1 },
    });
    expect(s1?.coverage?.note).toContain('封装源码缺失');
    expect(stencil).toEqual([]);
  });

  it.each(['bad', fill.replace('FILL', 'POLY'), fill.replace('"L"', '"C"')])(
    '损坏或未知记录注明行号，跳过无法判断的焊盘',
    (bad) => {
      const { reference, s1, stencil } = fixture(pad + '\n' + bad);
      expect(reference.warnings[0]).toMatch(/data.json.*fp.*第 2 行/);
      expect(s1).toMatchObject({ status: 'not_run', coverage: { checked: 0, skipped: 1 } });
      expect(stencil).toEqual([]);
    },
  );

  it('源码可用且设计上无开口，只在文件出现开口时警告', () => {
    const { s1, stencil } = fixture(pad);
    expect(s1?.coverage?.note).toContain('设计上无开口，跳过 1 个焊盘');
    expect(stencil).toMatchObject([
      { code: 'S2', kind: 'unexpected_opening', severity: 'warning', refs: ['R2.1'] },
    ]);
    expect(fixture(pad, '').stencil).toEqual([]);
  });
});
