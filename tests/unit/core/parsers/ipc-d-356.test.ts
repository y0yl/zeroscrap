// 手写布局用例，覆盖嘉立创EDA导出样本未覆盖的写法。
import { describe, expect, it } from 'vitest';

import { ParseError, parseIpcD356 } from '@zeroscrap/core';

const file = 'handwritten.356a';
const units = 'P  UNITS  CUST 1';
const net = 'NET 1234567890';
const smd = '327NET 1234567890   R12345-P123M     PA02X-000123Y+004567X0010Y0000R090 S1';
const trace = '378NET 1234567890 L02 X10 X-3Y+4 X1';
const outline = '389BOARD_EDGE         X12Y34 X0Y0 X10';

function parse(...lines: string[]) {
  return parseIpcD356(new TextEncoder().encode(lines.join('\r\n')), file);
}

describe('parseIpcD356 手写记录', () => {
  it('CUST 1 底层贴片，网络、位号、引脚占满各自的字段，保留中间点和零尺寸', () => {
    const result = parse(units, smd.padEnd(80), '999');
    expect(result.units).toBe(1);
    expect(result.angleUnit).toBe('deg');
    expect(result.testPoints).toEqual([
      {
        line: 2,
        record: '327',
        kind: 'smd',
        feature: 'component',
        net,
        ref: 'R12345',
        pin: 'P123',
        isMidpoint: true,
        holeDiameterNm: null,
        plated: true,
        access: 2,
        xNm: -123_000,
        yNm: 4_567_000,
        padXNm: 10_000,
        padYNm: 0,
        rotation: 90,
        solderMask: 1,
      },
    ]);
  });

  it('CUST 2 沿用英制长度，R 字段以弧度标记', () => {
    const result = parse('P  UNITS CUST 2', smd.replace('R090', 'R003'), trace, '999');
    expect(result.units).toBe(2);
    expect(result.angleUnit).toBe('rad');
    expect(result.testPoints[0]).toMatchObject({ xNm: -312_420, padXNm: 25_400, rotation: 3 });
    expect(result.traces[0]?.widthNm).toBe(25_400);
  });

  it('NNAME 别名在测试点和走线中都展开，保留全名中的空格', () => {
    const fullName = '电源输入  3V3 very long network name';
    const alias = 'NNAME001'.padEnd(14);
    const result = parse(
      units,
      `P  NNAME001  ${fullName}`,
      smd.replace(net, alias),
      trace.replace(net, alias),
      '999',
    );
    expect(result.testPoints[0]?.net).toBe(fullName);
    expect(result.traces[0]?.net).toBe(fullName);
  });

  it('区分原始 N/C 无网络标记和经别名还原的同名网络', () => {
    const result = parse(
      units,
      'P  NNAME  NC1  N/C',
      smd.replace(net, 'N/C'.padEnd(14)),
      smd.replace(net, 'NC1'.padEnd(14)),
      '999',
    );
    expect(result.testPoints.map((point) => point.net)).toEqual([null, 'N/C']);
  });

  it('不把未标注的金属化和焊盘尺寸推断成 false 或 0', () => {
    const blank = smd.replace('PA02', ' A02').replace('X0010Y0000', '          ');
    expect(parse(units, blank, '999').testPoints[0]).toMatchObject({
      plated: null,
      padXNm: null,
      padYNm: null,
    });
  });

  it('主记录内和跨多条续行都能省略单轴，新的折线独立起算', () => {
    const result = parse(units, trace, '078 Y-2', '078 X0', outline, '089 Y10 X0 Y0', '999');
    expect(result.traces).toEqual([
      {
        line: 2,
        record: '378',
        net,
        layer: 'L02',
        widthNm: 10_000,
        widthYNm: null,
        points: [
          { line: 2, xNm: -3000, yNm: 4000 },
          { line: 2, xNm: 1000, yNm: 4000 },
          { line: 3, xNm: 1000, yNm: -2000 },
          { line: 4, xNm: 0, yNm: -2000 },
        ],
      },
    ]);
    expect(result.outlines[0]).toMatchObject({
      line: 5,
      record: '389',
      widthNm: 12_000,
      widthYNm: 34_000,
      points: [
        { line: 5, xNm: 0, yNm: 0 },
        { line: 5, xNm: 10_000, yNm: 0 },
        { line: 6, xNm: 10_000, yNm: 10_000 },
        { line: 6, xNm: 0, yNm: 10_000 },
        { line: 6, xNm: 0, yNm: 0 },
      ],
    });
  });

  it('混合换行保留物理行号，缺少 999 的警告和 decodeText 警告并存', () => {
    const bytes = Buffer.from(`C  备注\r${units}\r\n\n${smd}`, 'utf16le');
    const result = parseIpcD356(bytes, file);
    expect(result.comments).toEqual([{ line: 1, text: '备注' }]);
    expect(result.testPoints[0]?.line).toBe(4);
    expect(result.endLine).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.stringContaining('BOM'),
      expect.stringContaining('999'),
    ]);
  });

  it('999 之后的非空内容只警告，不再解析', () => {
    const result = parse(units, '999', ' ', smd, '123');
    expect(result.testPoints).toEqual([]);
    expect(result.endLine).toBe(2);
    expect(result.warnings).toEqual([expect.stringMatching(/第 4 行.*999/)]);
    expect(parse(units, '999   ', '', '  ').warnings).toEqual([]);
    expect(parse(units, '999 extra').warnings).toEqual([expect.stringMatching(/第 2 行.*999/)]);
  });
});

describe('parseIpcD356 格式错误', () => {
  it.each<[string, string[], number, string]>([
    ['头部缺少单位', ['C  comment', smd], 2, 'MISSING_UNITS'],
    ['只有注释', ['C  comment'], 1, 'MISSING_UNITS'],
    ['未知单位', ['P  UNITS  CUST 3'], 1, 'INVALID_UNITS'],
    ['单位包含多余字符', ['P  UNITS  CUST 0x'], 1, 'INVALID_UNITS'],
    ['声明冲突', [units, 'P  UNITS CUST 0'], 2, 'INVALID_UNITS'],
    ['无参数名', [units, 'P  '], 2, 'SHORT_RECORD'],
    ['别名缺少全名', [units, 'P  NNAME1 '], 2, 'INVALID_NNAME'],
    ['独立 NNAME 缺少全名', [units, 'P  NNAME NC1'], 2, 'INVALID_NNAME'],
    ['别名冲突', [units, 'P  NNAME1 a', 'P  NNAME1 b'], 3, 'INVALID_NNAME'],
    ['未知记录', [units, '', '123ABC'], 3, 'UNKNOWN_RECORD'],
    ['测试点少一列', [units, smd.slice(0, -1)], 2, 'SHORT_RECORD'],
    ['网络名溢出', [units, smd.replace('7890 ', '78901')], 2, 'INVALID_FIELD'],
    ['旋转溢出', [units, smd.replace('R090 ', 'R0900')], 2, 'INVALID_FIELD'],
    ['阻焊码溢出', [units, smd + '2'], 2, 'INVALID_FIELD'],
    ['走线过短', [units, '378GND'], 2, 'SHORT_RECORD'],
    ['板框缺坐标', [units, outline.slice(0, 28)], 2, 'SHORT_RECORD'],
    ['孤立走线续行', [units, '078 X1Y2'], 2, 'ORPHAN_CONTINUATION'],
    ['孤立板框续行', [units, '089 Y0'], 2, 'ORPHAN_CONTINUATION'],
    ['续行类型错配', [units, trace, '089 Y0'], 3, 'ORPHAN_CONTINUATION'],
    ['测试点隔断续行', [units, trace, smd, '078 X1'], 4, 'ORPHAN_CONTINUATION'],
    ['空续行', [units, trace, '078 '], 3, 'SHORT_RECORD'],
    ['新折线首点缺轴', [units, trace, outline.replace('X0Y0', 'Y0')], 3, 'MISSING_AXIS'],
    ['层号非法', [units, trace.replace('L02', 'L0B')], 2, 'INVALID_LAYER'],
    ['层号溢出', [units, trace.replace('L02 ', 'L023')], 2, 'INVALID_FIELD'],
    ['走线网络名溢出', [units, trace.replace('7890 ', '78901')], 2, 'INVALID_FIELD'],
    ['线宽非法', [units, trace.replace('X10', 'X1x')], 2, 'INVALID_NUMBER'],
    ['走线坐标超限', [units, trace, '078 X9999999999999999'], 3, 'INVALID_NUMBER'],
    ['续行坐标非法', [units, outline, '089 X1Y2!'], 3, 'INVALID_NUMBER'],
    ['中间点标志非法', [units, smd.replace('M ', '? ')], 2, 'INVALID_FIELD'],
    ['金属化标志非法', [units, smd.replace('PA02', 'ZA02')], 2, 'INVALID_FIELD'],
    ['孔径非法', [units, smd.replace('     P', 'D12x4P')], 2, 'INVALID_NUMBER'],
    ['访问面非法', [units, smd.replace('A02', 'A-1')], 2, 'INVALID_NUMBER'],
    ['坐标空白', [units, smd.replace('-000123', '       ')], 2, 'INVALID_NUMBER'],
    ['坐标含小数点', [units, smd.replace('004567', '004.67')], 2, 'INVALID_NUMBER'],
    ['尺寸含指数', [units, smd.replace('X0010', 'X01e2')], 2, 'INVALID_NUMBER'],
    ['旋转非法', [units, smd.replace('R090', 'R09a')], 2, 'INVALID_NUMBER'],
    ['阻焊码非法', [units, smd.replace('S1', 'S?')], 2, 'INVALID_NUMBER'],
  ])('%s 时报告文件名、物理行号和中文原因', (_, lines, line, code) => {
    try {
      parse(...lines);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      expect(error).toMatchObject({ code, file, line });
      expect(error.reason).toMatch(/[\u4e00-\u9fff]/);
      return;
    }
    expect.fail('期望解析失败');
  });
});
