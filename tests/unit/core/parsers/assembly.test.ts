import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ParseError, parseBom, parsePickAndPlace } from '@zeroscrap/core';

// 故意把文本传给带 xlsx 后缀的显示名，实测坐标文件则没有后缀。
const file = '装配表.xlsx';
const utf8 = (text: string) => new TextEncoder().encode(text);
const samples = new URL('../../../../runs/spike-eda/2026-12-18T06-07-40/files/', import.meta.url);
const sample = (name: string) => readFileSync(new URL(name, samples));

function expectError(run: () => unknown, line: number, code: string): ParseError {
  try {
    run();
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error).toMatchObject({ file, line, code });
    expect(error.reason).toMatch(/\p{Script=Han}/u);
    return error;
  }
  return expect.fail('应抛出 ParseError');
}

// runs/ 不随仓库分发。目录存在时，缺少任意一个样本都应使相应测试失败。
describe.skipIf(!existsSync(samples))('嘉立创EDA 4.1.128 实测导出文件', () => {
  it('坐标的原始单元格和全部解析字段逐行相等', () => {
    const text = parsePickAndPlace(sample('pnpCsv--PickAndPlace'), 'PickAndPlace');
    const xlsx = parsePickAndPlace(sample('pnpXlsx--PickAndPlace'), 'PickAndPlace');
    expect(text.format).toBe('text');
    expect(xlsx.format).toBe('xlsx');
    expect(text.header).toHaveLength(18);
    expect(xlsx.header).toEqual(text.header);
    expect(text.records.map((r) => r.designator)).toEqual(['C1', 'H1', 'LED1', 'R1']);
    expect(xlsx.records.map((r) => ({ ...r, line: undefined }))).toStrictEqual(
      text.records.map((r) => ({ ...r, line: undefined })),
    );
    expect(text.records[0]).toMatchObject({
      line: 2,
      device: 'CC0603KRX7R9BB104',
      footprint: 'C0603',
      midXNm: 13_970_000,
      midYNm: 6_350_000,
      refXNm: 13_970_000,
      refYNm: 6_350_000,
      padXNm: 13_270_000,
      padYNm: 6_350_000,
      pins: 2,
      layer: 'T',
      rotation: 0,
      smd: true,
      value: '100nF',
      type: '',
      supplier: 'LCSC',
      datasheet: 'https://item.szlcsc.com/datasheet/CC0603KRX7R9BB104/15331.html',
    });
    expect(xlsx.records[1]).toMatchObject({ smd: false, value: '' });
    expect(xlsx.records[3]).toMatchObject({ line: 5, comment: '10kΩ', type: '厚膜电阻' });
    expect([...text.warnings, ...xlsx.warnings]).toEqual([]);
  });

  it('BOM 的原始单元格和全部解析字段逐行相等，跳过 xlsx 末尾的空行', () => {
    const text = parseBom(sample('bomCsv--BOM.csv'), 'BOM.csv');
    const xlsx = parseBom(sample('bomXlsx--BOM.xlsx'), 'BOM.xlsx');
    expect(text.format).toBe('text');
    expect(xlsx.format).toBe('xlsx');
    expect(text.header).toHaveLength(10);
    expect(xlsx.header).toEqual(text.header);
    expect(text.records.map((r) => r.designators)).toEqual([['C1'], ['H1'], ['LED1'], ['R1']]);
    expect(xlsx.records.map((r) => ({ ...r, line: undefined }))).toStrictEqual(
      text.records.map((r) => ({ ...r, line: undefined })),
    );
    expect(xlsx.records[3]).toMatchObject({
      line: 5,
      no: '4',
      quantity: 1,
      comment: '10kΩ',
      footprint: 'R0603',
      value: '10kΩ',
      manufacturerPart: '0603WAF1002T5E',
      manufacturer: 'UNI-ROYAL(厚声)',
      supplierPart: 'C25804',
      supplier: 'LCSC',
    });
    expect([...text.warnings, ...xlsx.warnings]).toEqual([]);
  });

  it.each([
    ['pnpXlsx--PickAndPlace', parsePickAndPlace],
    ['bomXlsx--BOM.xlsx', parseBom],
  ] as const)('截断 %s 的文件头、正文或尾部都只抛 ParseError', (name, parse) => {
    const bytes = sample(name);
    const n = bytes.length;
    for (const length of [0, 1, 2, 3, 4, 30, 100, Math.floor(n / 2), n - 22, n - 1]) {
      // 不足 4 字节时还没有完整的 ZIP 文件头。
      const code = length === 0 ? 'EMPTY_FILE' : length < 4 ? 'NO_DELIMITER' : 'XLSX_INVALID_ZIP';
      expectError(() => parse(bytes.subarray(0, length), file), 1, code);
    }
  });
});

const pnpHeader = 'Designator,Mid X,Mid Y,Layer,Rotation';

describe('坐标列与单位', () => {
  it('乱序中文表头与额外列，保留原始单元格及物理行号', () => {
    const header = '层,引脚数,自定义,中点Y,位号,旋转角度,是否贴片,中点X';
    const row = '底层,3,  原文  ,0.125INCH,Q1,-90°,No,-2.5mil';
    const result = parsePickAndPlace(utf8('\r\n' + header + '\r\n\r\n' + row), file);
    expect(result.format).toBe('text');
    expect(result.header).toEqual(header.split(','));
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      line: 4,
      cells: row.split(','),
      designator: 'Q1',
      midXNm: -63_500,
      midYNm: 3_175_000,
      layer: 'B',
      pins: 3,
      smd: false,
      rotation: 270,
    });
  });

  it('忽略英文别名大小写和首尾空白，所有坐标列分别取后缀或回退到指定单位', () => {
    const header = ' RefDes ,CENTER X, center y ,Side,Angle,Package,Ref X,Ref Y,Pad X,Pad Y';
    const row = 'U1,1,1.25mm,Bottom Layer,360,UQFN,2,-0.5in,0.125inch,0.0000009mm';
    const result = parsePickAndPlace(utf8(header + '\n' + row), file, { unit: 'mil' });
    expect(result.records[0]).toMatchObject({
      designator: 'U1',
      midXNm: 25_400,
      midYNm: 1_250_000,
      refXNm: 50_800,
      refYNm: -12_700_000,
      padXNm: 3_175_000,
      padYNm: 1,
      layer: 'B',
      rotation: 0,
      footprint: 'UQFN',
    });
  });

  it.each([
    ['mm', 1_000_000, '顶层', 'T'],
    ['mil', 25_400, 'Top Layer', 'T'],
    ['in', 25_400_000, 'Bottom', 'B'],
    ['inch', 25_400_000, 'B', 'B'],
  ] as const)('指定 %s 单位和层别名', (unit, scale, raw, layer) => {
    const row = 'R1,1,-1,' + raw + ',-720.5';
    const result = parsePickAndPlace(utf8(pnpHeader + '\n' + row), file, { unit });
    expect(result.records[0]).toMatchObject({
      midXNm: scale,
      midYNm: -scale,
      layer,
      rotation: 359.5,
    });
  });

  it('可选列缺失与单元格为空分别表示', () => {
    const text = pnpHeader + ',Comment,Pad X,Pins,SMD\nC1,0mm,0mm,Top,0,,,,';
    const result = parsePickAndPlace(utf8(text), file);
    const row = result.records[0];
    expect(row).toMatchObject({ comment: '', padXNm: null, pins: null, smd: null });
    expect(row?.value).toBeUndefined();
    expect(row?.padYNm).toBeUndefined();
    expect(row?.cells.slice(-4)).toEqual(['', '', '', '']);
  });

  it('按十进制换算半纳米、指数、小数点前的零和安全整数边界', () => {
    const rows = [
      'R1,0.0725mil,-0.0001245mm,Top-Layer,-360,02.00',
      'R2,-1.75e-5in,+.9e-6mm,F.Cu,12.3,20e-1',
      'R3,1e-999mm,9007199254.740991mm,B.Cu,0,0',
    ];
    const { records } = parsePickAndPlace(utf8([pnpHeader + ',Pins', ...rows].join('\n')), file);
    expect(records.map((r) => [r.midXNm, r.midYNm, r.pins, r.rotation])).toEqual([
      [1842, -125, 2, 0],
      [-445, 1, 2, 12.3],
      [0, Number.MAX_SAFE_INTEGER, 0, 0],
    ]);
  });
});

describe('BOM 列、位号与警告', () => {
  it('乱序中文表头，区分可选列缺失和空字符串', () => {
    const header = '立创编号,制造商型号,数量,封装,位号,备注,制造商';
    const row = 'C25804,0603WAF1002T5E,1,R0603,R1,,UNI-ROYAL(厚声)';
    const result = parseBom(utf8(header + '\n' + row), file);
    expect(result.records[0]).toMatchObject({
      line: 2,
      cells: row.split(','),
      supplierPart: 'C25804',
      manufacturerPart: '0603WAF1002T5E',
      quantity: 1,
      footprint: 'R0603',
      designators: ['R1'],
      comment: '',
      manufacturer: 'UNI-ROYAL(厚声)',
    });
    expect(result.records[0]?.value).toBeUndefined();
  });

  it('英文别名及同一格内混合分隔符，保留原始位号文本', () => {
    // 多位号分隔符未在 EDA 实测。
    const refs = ' R1,R2; R3、R4\tR5  R6\nR7 ';
    const text = ' Qty ,rEfDeS,MPN,LCSC Part #\n7,"' + refs + '",ABC,C123';
    const result = parseBom(utf8(text), file);
    expect(result.records[0]).toMatchObject({
      line: 2,
      cells: ['7', refs, 'ABC', 'C123'],
      designators: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'],
      quantity: 7,
      manufacturerPart: 'ABC',
      supplierPart: 'C123',
    });
    expect(result.warnings).toEqual([]);
  });

  it('范围保留原样，数量不符、行内与跨行重复均提示，不丢位号或记录', () => {
    const text = 'Quantity,Designator\n4,R1-R4\n\n2,C1;C1\n1,C1\n3,L1 L2';
    const result = parseBom(utf8(text), file);
    expect(result.records.map((r) => [r.line, r.quantity, r.designators])).toEqual([
      [2, 4, ['R1-R4']],
      [4, 2, ['C1', 'C1']],
      [5, 1, ['C1']],
      [6, 3, ['L1', 'L2']],
    ]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/第 2 行.*范围/),
        expect.stringMatching(/第 4 行.*重复/),
        expect.stringMatching(/第 5 行.*重复/),
        expect.stringMatching(/第 6 行.*数量/),
      ]),
    );
  });

  it('保留文本嗅探的列数提示及额外字段', () => {
    const result = parseBom(utf8('Quantity,Designator\n1,R1,extra'), file);
    expect(result.warnings).toContain('第 2 行有 3 列，表头有 2 列');
    expect(result.records[0]?.cells).toEqual(['1', 'R1', 'extra']);
  });

  it('范围内的空白不拆出额外位号，原始单元格不受影响', () => {
    const result = parseBom(utf8('Designator,Quantity\nR1 - R4 C2,2'), file);
    expect(result.records[0]).toMatchObject({
      cells: ['R1 - R4 C2', '2'],
      designators: ['R1-R4', 'C2'],
    });
    expect(result.warnings).toEqual([expect.stringMatching(/第 2 行.*范围 R1-R4 未展开/)]);
  });
});

describe('解析错误定位', () => {
  it('仅一列也指出实际表头、缺少的列和物理行号，普通无分隔符文本仍报嗅探错误', () => {
    const bom = expectError(() => parseBom(utf8('\n\nQuantity\n1'), file), 3, 'MISSING_COLUMN');
    expect(bom.reason).toMatch(/Designator.*实际表头：Quantity/);
    const pnp = expectError(
      () => parsePickAndPlace(utf8('\r\n"位号"\r\nR1'), file),
      2,
      'MISSING_COLUMN',
    );
    expect(pnp.reason).toMatch(/Mid X.*实际表头：位号/);
    expectError(() => parseBom(utf8('hello'), file), 1, 'NO_DELIMITER');
  });

  it.each([
    [parsePickAndPlace, 'Designator,Mid X,Mid Y,Layer,custom', 'MISSING_COLUMN'],
    [parsePickAndPlace, pnpHeader + ',Center X,custom', 'DUPLICATE_COLUMN'],
    [parseBom, 'Designator,custom', 'MISSING_COLUMN'],
    [parseBom, 'Designator,Quantity,Qty,custom', 'DUPLICATE_COLUMN'],
  ] as const)('表头错误列出实际列名 %s %s', (parse, header, code) => {
    const error = expectError(() => parse(utf8('\n\n' + header), file), 3, code);
    for (const name of header.split(',')) expect(error.reason).toContain(name);
  });

  it.each([
    [',1mm,2mm,T,0,2,Yes,', 'EMPTY_DESIGNATOR'],
    ['R1,1mm,2,T,0,2,Yes,', 'MISSING_UNIT'],
    ['R1,1mm,2mm,T,0,2,Yes,0', 'MISSING_UNIT'],
    ['R1,1cm,2mm,T,0,2,Yes,', 'INVALID_COORDINATE'],
    ['R1,9007199254.740992mm,2mm,T,0,2,Yes,', 'INVALID_COORDINATE'],
    ['R1,1mm,2mm?,T,0,2,Yes,', 'INVALID_COORDINATE'],
    ['R1,1mm,2mm,Inner,0,2,Yes,', 'INVALID_LAYER'],
    ['R1,1mm,2mm,-T,0,2,Yes,', 'INVALID_LAYER'],
    ['R1,1mm,2mm,T,90foo,2,Yes,', 'INVALID_ROTATION'],
    ['R1,1mm,2mm,T,0,2.1,Yes,', 'INVALID_PINS'],
    ['R1,1mm,2mm,T,0,1e-999,Yes,', 'INVALID_PINS'],
    ['R1,1mm,2mm,T,0,2,unknown,', 'INVALID_SMD'],
  ])('坐标错误 %s 报 %s', (row, code) => {
    const bytes = utf8(pnpHeader + ',Pins,SMD,Ref X\n\n' + row);
    expectError(() => parsePickAndPlace(bytes, file), 3, code);
  });

  it.each([
    ['1, ,', 'EMPTY_DESIGNATOR'],
    ['-1,R2,', 'INVALID_QUANTITY'],
    ['1.1,R2,', 'INVALID_QUANTITY'],
    ['1.0000000000000001,R2,', 'INVALID_QUANTITY'],
    ['1x,R2,', 'INVALID_QUANTITY'],
  ])('BOM 跨行字段后 %s 报 %s', (row, code) => {
    const bytes = utf8('Quantity,Designator,Comment\n1,R1,"a\nb"\n' + row);
    expectError(() => parseBom(bytes, file), 4, code);
  });
});
