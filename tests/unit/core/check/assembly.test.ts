import { describe, expect, it } from 'vitest';
import {
  loadPackage,
  parseBom,
  parseGerber,
  parseIpcD356,
  parsePickAndPlace,
  referenceFromIpc356,
  renderLayer,
  renderHtmlReport,
  runChecks,
  type CheckInput,
  type IpcD356File,
} from '@zeroscrap/core';
import { filesOf, referenceOf, sample, type MiniBoard } from './board.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const paste = (body: string) => ({
  fileName: 'top.GTP',
  gerber: parseGerber(
    bytes(`%FSLAX46Y46*%
%MOMM*%
%ADD10C,1*%
%ADD11R,0.4X0.8*%
%ADD12C,0.1*%
%ADD13R,0.2X0.4*%
%LPD*%
D10*
${body}
M02*
`),
    'top.GTP',
  ),
});
const flash = (x: number, y = 10) => `X${Math.round(x * 1e6)}Y${y * 1e6}D03*`;
const top = [4, 6, 14, 16].map((x) => flash(x));
const bottom = [flash(25, 9), flash(25, 11)];
const layout: MiniBoard = {
  layers: 2,
  vias: sample().vias,
  tracks: [],
  pads: [
    ...[4, 6, 14, 16].map((x, i) => ({
      ref: x < 10 ? 'R1' : 'R2',
      pin: String(1 + (i % 2)),
      net: null,
      x,
      y: 10,
      layer: 1,
      d: 1,
    })),
    ...[9, 11].map((y, i) => ({
      ref: 'R3',
      pin: String(i + 1),
      net: null,
      x: 25,
      y,
      layer: 2,
      d: 1,
    })),
  ],
};

function fixture() {
  const pack = loadPackage(filesOf(layout));
  pack.paste.top = paste(top.join('\n'));
  pack.paste.bottom = paste(bottom.join('\n'));
  const reference = referenceOf(layout);
  reference.components = ['R1', 'R2', 'R3'].map((ref, i) => ({
    ref,
    footprint: 'R0603',
    side: i === 2 ? 'B' : 'T',
    mounted: true,
    origin: { x: (5 + i * 10) * 1e6, y: 10e6 },
    rotation: i === 2 ? 90 : 0,
    pads: reference.pins.filter((p) => p.ref === ref),
  }));
  const pickAndPlace = parsePickAndPlace(
    bytes(`Designator,Footprint,Mid X,Mid Y,Ref X,Ref Y,Pad X,Pad Y,Layer,Rotation
R1,R0603,5,10,5,10,4,10,T,0
R2,R0603,15,10,15,10,14,10,T,0
R3,R0603,25,10,25,10,25,9,B,90`),
    'pnp.csv',
    { unit: 'mm' },
  );
  const bom = parseBom(bytes('Designator,Quantity,Footprint\n"R1,R2,R3",3,R0603'), 'bom.csv');
  return { package: pack, reference, bom, pickAndPlace };
}

function fileInput() {
  const input = fixture();
  const ipc: IpcD356File = {
    units: 1,
    angleUnit: 'deg',
    comments: [],
    parameters: [],
    traces: [],
    outlines: [],
    warnings: [],
    testPoints: layout.pads.map((p, i) => ({
      line: i + 2,
      record: '327',
      kind: 'smd',
      feature: 'component',
      ref: p.ref,
      pin: p.pin,
      net: null,
      access: p.layer,
      xNm: p.x * 1e6,
      yNm: p.y * 1e6,
      padXNm: 1e6,
      padYNm: null,
      rotation: null,
      isMidpoint: false,
      holeDiameterNm: null,
      plated: null,
      solderMask: null,
    })),
  };
  input.reference = referenceFromIpc356(ipc, input.package);
  return input;
}

const findings = (input: CheckInput, code: string) =>
  runChecks(input).findings.filter((f) => f.code.startsWith(code));

describe('装配位姿', () => {
  it.each([fixture, fileInput])('顶底面、180° 对称封装与主因优先级 %#', (make) => {
    const input = make(),
      r = input.pickAndPlace.records[0]!;
    expect(findings(input, 'A')).toEqual([]);
    r.midXNm += 500000;
    expect(findings(input, 'A')).toMatchObject([
      { code: 'A1', at: { x_mm: 5, y_mm: 10 }, evidence: { delta: { mid: { x_mm: 0.5 } } } },
    ]);
    r.rotation = 90;
    expect(findings(input, 'A')).toMatchObject([
      { code: 'A2', evidence: { delta: { angleDeg: 90 } } },
    ]);
    r.rotation = 180;
    expect(findings(input, 'A')).toMatchObject([{ code: 'A2' }]);
    r.layer = 'B';
    r.padXNm = 6e6;
    expect(findings(input, 'A')).toMatchObject([
      {
        code: 'A3',
        evidence: {
          actual: { side: 'B' },
          expected: { side: 'T' },
          delta: { wrongSide: true, pad1: { x_mm: 2 } },
        },
      },
    ]);
  });
  it('底面先镜像 y 再转 90°，同封装多数能还原错误的底面角度', () => {
    const input = fileInput();
    // 第三脚相对原点 (0,1)，底面翻转再转 90° 后应落在 (1,0)。
    for (const [i, c] of input.reference.components.entries()) {
      const at = i === 2 ? { x: 26e6, y: 10e6 } : { x: (5 + 10 * i) * 1e6, y: 11e6 };
      c.pads.push({ ...c.pads[0]!, pin: '3', at, shape: undefined });
    }
    const r = input.pickAndPlace.records[2]!;
    expect(findings(input, 'A2')).toEqual([]);
    r.rotation = 180;
    expect(findings(input, 'A2')).toMatchObject([
      { refs: ['R3'], evidence: { expected: { rotation: 90 }, delta: { angleDeg: 90 } } },
    ]);
  });
  it('面别单独出错，位置容差可调整', () => {
    const input = fixture(),
      r = input.pickAndPlace.records[2]!;
    r.layer = 'T';
    expect(findings(input, 'A')).toMatchObject([{ code: 'A3', layer: 'BOTTOM' }]);
    r.layer = 'B';
    r.midYNm += 60000;
    expect(findings(input, 'A')).toMatchObject([{ code: 'A1' }]);
    expect(findings({ ...input, options: { positionToleranceMm: 0.06 } }, 'A')).toEqual([]);
  });
  it('负角度、360° 环绕与可调容差', () => {
    const input = fixture(),
      r = input.pickAndPlace.records[2]!;
    input.reference.components[2]!.rotation = -90.00000000000001;
    r.rotation = 270;
    input.pickAndPlace.records[0]!.rotation = 359.6;
    expect(findings(input, 'A')).toEqual([]);
    expect(findings({ ...input, options: { angleToleranceDeg: 0.3 } }, 'A2')).toHaveLength(1);
  });
  it('Ref 与原点一致时，Mid 可以取焊盘外框中心', () => {
    const input = fixture(),
      r = input.pickAndPlace.records[0]!;
    input.reference.components[0]!.origin!.x = 4e6;
    r.refXNm = 4e6;
    expect(findings(input, 'A')).toEqual([]);
    r.refXNm = 5e6;
    expect(findings(input, 'A1')).toHaveLength(1);
  });
  it('仅 1 脚位置错误也能检出', () => {
    const input = fileInput();
    input.pickAndPlace.records[0]!.padXNm = 6e6;
    expect(findings(input, 'A')).toMatchObject([{ code: 'A1' }]);
  });
  it('缺铜与整板坐标平移', () => {
    const input = fixture();
    input.package.copper = loadPackage(filesOf({ ...layout, pads: layout.pads.slice(1) })).copper;
    expect(findings(input, 'A')).toMatchObject([{ kind: 'missing_copper', refs: ['R1'] }]);
    for (const r of input.pickAndPlace.records) r.midXNm += 500000;
    expect(findings(input, 'A')).toMatchObject([
      { kind: 'board_offset', refs: ['R1', 'R2', 'R3'] },
    ]);
  });
  it('同封装不足三个或没有多数时，跳过角度检查', () => {
    const input = fileInput();
    input.pickAndPlace.records[0]!.rotation = 90;
    input.pickAndPlace.records[1]!.rotation = 180;
    const angle = () => runChecks(input).checks.find((c) => c.code === 'A2');
    expect(angle()).toMatchObject({ status: 'not_run', coverage: { checked: 0, skipped: 3 } });
    input.pickAndPlace.records.pop();
    expect(angle()?.reason).toContain('不足 3 个');
  });
  it('部分覆盖在报告中显示数量与原因', () => {
    const input = fileInput();
    input.pickAndPlace.records.push({ ...input.pickAndPlace.records[0]!, designator: 'X1' });
    const outcome = runChecks(input);
    expect(outcome.checks.find((c) => c.code === 'A2')?.coverage).toMatchObject({
      checked: 3,
      skipped: 1,
    });
    const html = renderHtmlReport({ title: '覆盖', meta: [], outcome, package: input.package });
    expect(html).toContain('部分覆盖');
    expect(html).toContain('已查 3，跳过 1');
    expect(html).toContain('文件模式仅比对 BOM 和坐标文件');
  });
});

describe('位号、封装和不贴件', () => {
  it('缺 BOM 或坐标文件的检查明确未执行', () => {
    const input = fixture();
    for (const check of runChecks({ ...input, pickAndPlace: undefined }).checks.filter((c) =>
      /^A[123]|^B[12]/.test(c.code),
    )) {
      expect(check.status).toBe('not_run');
      expect(check.reason).toContain('坐标文件');
    }
    expect(
      runChecks({ ...input, bom: undefined }).checks.find((c) => c.code === 'B1')?.reason,
    ).toContain('BOM');
  });
  it('位号缺、多、重复和数量不符', () => {
    const input = fixture(),
      b = input.bom.records[0]!;
    expect(findings(input, 'B')).toEqual([]);
    b.designators = ['R1', 'R1', 'R4', 'R2'];
    expect(findings(input, 'B1')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'duplicate', refs: ['R1'] }),
        expect.objectContaining({ kind: 'membership', refs: ['R3'] }),
        expect.objectContaining({ kind: 'membership', refs: ['R4'] }),
        expect.objectContaining({ kind: 'quantity' }),
      ]),
    );
    b.designators = ['R1', 'R2', 'R3'];
    input.pickAndPlace.records.splice(1, 1, input.pickAndPlace.records[0]!);
    expect(
      findings(input, 'B1')
        .map((f) => f.kind)
        .sort(),
    ).toEqual(['duplicate', 'membership']);
  });
  it.each([fixture, fileInput])('只忽略封装名的大小写和空白 %#', (make) => {
    const input = make();
    input.bom.records[0]!.footprint = ' r 0603 ';
    expect(findings(input, 'B2')).toEqual([]);
    input.bom.records[0]!.footprint = '0603';
    expect(findings(input, 'B2')).toHaveLength(3);
  });
  it('工程封装与两份文件不同', () => {
    const input = fixture();
    input.reference.components[0]!.footprint = 'R0402';
    expect(findings(input, 'B2')).toMatchObject([{ refs: ['R1'] }]);
  });
  it('不贴件只报 B4 和 S2，坐标与开口保留为提示', () => {
    const input = fixture();
    input.reference.components[0]!.mounted = false;
    expect(findings(input, 'B')).toMatchObject([{ code: 'B4', severity: 'error' }]);
    input.bom.records[0]!.designators.shift();
    input.bom.records[0]!.quantity--;
    expect(findings(input, 'B')).toMatchObject([{ code: 'B4', severity: 'info' }]);
    expect(findings(input, 'S')).toMatchObject([
      { code: 'S2', severity: 'info' },
      { code: 'S2', severity: 'info' },
    ]);
  });
  it('缺 BOM 时不贴件核对未执行', () => {
    const input = fixture();
    input.reference.components[0]!.mounted = false;
    expect(
      runChecks({ ...input, bom: undefined }).checks.find((c) => c.code === 'B4'),
    ).toMatchObject({ status: 'not_run', reason: '缺少BOM' });
  });
  it('不贴件只保留钢网开口时写入 B4 证据', () => {
    const input = fixture();
    input.reference.components[0]!.mounted = false;
    input.pickAndPlace.records.shift();
    input.bom.records[0]!.designators.shift();
    input.bom.records[0]!.quantity--;
    expect(findings(input, 'B')).toMatchObject([
      {
        code: 'B4',
        kind: 'dnp_paste',
        severity: 'info',
        evidence: { padsWithPaste: ['R1.1', 'R1.2'] },
      },
    ]);
  });
  it('文件模式提示声明不贴件', () => {
    const input = fileInput();
    input.bom.records[0]!.designators.shift();
    input.bom.records[0]!.quantity--;
    expect(findings(input, 'B1')[0]?.hint).toContain('dnpRefs');
    expect(findings({ ...input, options: { dnpRefs: ['R1'] } }, 'B')).toMatchObject([
      { code: 'B4', severity: 'info' },
    ]);
  });
});

describe('钢网开口', () => {
  it('自画缩孔分格以设计开口为分母，独立图形不报游离开口', () => {
    const input = fixture();
    const split = ['D13*', flash(3.8), flash(4.2), flash(10)];
    input.reference.pins[0]!.pasteExpansionNm = -1e6;
    input.reference.components[0]!.paste = {
      complete: true,
      top: renderLayer(paste(split.join('\n')).gerber),
      bottom: [],
    };
    input.package.paste.top = paste([...top.slice(1), ...split].join('\n'));
    expect(findings(input, 'S1')).toEqual([]);
    expect(findings(input, 'S2')).toEqual([]);
    input.package.paste.top = paste([...top.slice(1), 'D12*', flash(3.8)].join('\n'));
    expect(findings(input, 'S1')).toMatchObject([
      { kind: 'small_opening', evidence: { expectedMm2: 0.16 } },
    ]);
  });
  it('自带和自画开口重叠部分只计一次，保留超出焊盘的部分', () => {
    const input = fixture();
    const rect = (left: number, right: number) => ({
      outer: [
        [left, 9.5],
        [right, 9.5],
        [right, 10.5],
        [left, 10.5],
      ].map(([x, y]) => ({ x: x! * 1e6, y: y! * 1e6 })),
      holes: [],
    });
    input.reference.pins[0]!.shape = rect(3.5, 4.5);
    input.reference.components[0]!.paste = {
      complete: true,
      top: [rect(4, 5)],
      bottom: [],
    };
    input.package.paste.top = paste([...top.slice(1), 'D13*', flash(4.75)].join('\n'));
    expect(findings(input, 'S1')).toMatchObject([
      { kind: 'small_opening', evidence: { expectedMm2: 1.5, coveredMm2: 0.08 } },
    ]);
    expect(findings(input, 'S2')).toEqual([]);
  });
  it('部分焊盘缺源码时不能判通过，其他焊盘缺开口仍判失败', () => {
    const input = fixture();
    input.reference.pins[0]!.pasteExpansionNm = -1e6;
    const result = () => runChecks(input).checks.find((c) => c.code === 'S1');
    expect(result()).toMatchObject({ status: 'not_run', coverage: { checked: 5, skipped: 1 } });
    input.package.paste.top = paste(top.slice(2).join('\n'));
    expect(result()).toMatchObject({ status: 'fail', counts: { error: 1 } });
  });
  it('缺开口、空层和整层文件缺失', () => {
    const input = fixture();
    expect(findings(input, 'S')).toEqual([]);
    input.package.paste.top = paste(top.slice(1).join('\n'));
    expect(findings(input, 'S1')).toMatchObject([
      { kind: 'missing_opening', severity: 'error', refs: ['R1.1'] },
    ]);
    input.reference.pins[0]!.pasteExpansionNm = -1e6;
    expect(findings(input, 'S1')).toEqual([]);
    input.package.paste.top = paste('');
    expect(findings(input, 'S1')).toHaveLength(3);
    delete input.package.paste.top;
    expect(findings(input, 'F1')).toMatchObject([{ kind: 'missing_layer', layer: 'GTP' }]);
    expect(runChecks(input).checks.find((c) => c.code === 'S1')?.status).toBe('not_run');
  });
  it('同一焊盘分格开口合计覆盖，缩孔过多提示', () => {
    const input = fixture();
    input.package.paste.top = paste([...top.slice(1), 'D11*', flash(3.75), flash(4.25)].join('\n'));
    expect(findings(input, 'S1')).toEqual([]);
    input.package.paste.top = paste([...top.slice(1), 'D12*', flash(4)].join('\n'));
    expect(findings(input, 'S1')).toMatchObject([{ kind: 'small_opening', severity: 'warning' }]);
  });
  it('通孔回流按位号放行，游离开口独立提示', () => {
    const input = fixture(),
      pad = input.reference.pins[0]!;
    pad.hole = {
      kind: 'pad',
      plated: true,
      diameterNm: 500000,
      net: null,
      from: 1,
      to: 2,
      at: pad.at,
      label: 'R1.1',
    };
    input.package.paste.top = paste([...top, flash(10)].join('\n'));
    expect(findings(input, 'S2')).toMatchObject([
      { kind: 'through_hole', severity: 'error' },
      { kind: 'orphan_opening', severity: 'warning' },
    ]);
    expect(findings({ ...input, options: { throughHoleReflowRefs: ['R1'] } }, 'S2')).toMatchObject([
      { kind: 'orphan_opening' },
    ]);
  });
  it('矩形与圆的面积比、宽厚比及阈值', () => {
    const input = fixture();
    input.package.paste.top = paste(['D13*', flash(4), 'D12*', flash(6)].join('\n'));
    const [rect, circle] = findings(input, 'S3');
    expect(rect?.evidence.areaRatio).toBeCloseTo(0.08 / (1.2 * 0.12), 6);
    expect(rect?.evidence.widthRatio).toBeCloseTo(0.2 / 0.12, 6);
    expect(circle?.evidence.areaRatio).toBeCloseTo(0.1 / (4 * 0.12), 3);
    expect(circle?.evidence.widthRatio).toBeCloseTo(0.1 / 0.12, 3);
    expect(findings({ ...input, options: { minAreaRatio: 0.1 } }, 'S3')).toMatchObject([
      { severity: 'warning', refs: ['R1.2'] },
    ]);
    expect(
      findings({ ...input, options: { minAreaRatio: 0.1, minWidthRatio: 0.8 } }, 'S3'),
    ).toEqual([]);
    expect(findings({ ...input, options: { stencilThicknessMm: 0.03 } }, 'S3')).toEqual([]);
  });
});

describe('IPC 标准答案', () => {
  it('层数来自生产包，机械孔和过孔不算器件，自由焊盘保留编号', () => {
    const ipc = parseIpcD356(
      bytes(`P  UNITS  CUST 0
367N/C                    -MH1  D1250UA00X-001000Y 001000X1250Y         S0
317GND              VIA   -     D0120PA00X 002704Y-009718X0240Y         S3
317N/C                    -SL1  D0400PA00X 005600Y-007100X0787Y         S0
999`),
      'test.ipc',
    );
    const ref = referenceFromIpc356(ipc, loadPackage(filesOf(sample(4))));
    expect(ref.copperLayers).toBe(4);
    expect(ref.components).toEqual([]);
    expect(ref.copper).toEqual([]);
    expect(ref.holes.map((h) => h.kind)).toEqual(['pad', 'via', 'pad']);
    expect(ref.pins).toMatchObject([{ ref: '', pin: 'SL1', net: null, layers: [1, 2, 3, 4] }]);
  });
  it('无法用期望铜皮定位短路时标明近似', () => {
    const input = fileInput();
    input.package.copper = loadPackage(
      filesOf({
        ...layout,
        tracks: [{ net: null, layer: 1, x1: 4, y1: 10, x2: 6, y2: 10, w: 0.2 }],
      }),
    ).copper;
    expect(findings(input, 'N2')).toMatchObject([{ approximate: true }]);
  });
});
