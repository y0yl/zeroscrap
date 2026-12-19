import { describe, expect, it } from 'vitest';

import { ParseError, parseExcellon, type ExcellonOptions } from '@zeroscrap/core';

const fileName = 'board-PTH_Through.drl';
function parse(text: string, options?: ExcellonOptions) {
  return parseExcellon(new TextEncoder().encode(text), fileName, options);
}

function program(unit: string, body: string) {
  return ['M48', unit, 'T01C0.125', '%', 'G05', 'T1', body, 'M30'].join('\n');
}

describe('Excellon 定点、单位与数值', () => {
  it.each([
    ['METRIC,LZ,00.0000', 12_300_000, -450_000, 125_000],
    ['METRIC,TZ,00.0000', 12_300, -4_500, 125_000],
    ['INCH,LZ,00.0000', 312_420_000, -11_430_000, 3_175_000],
    ['INCH,TZ,00.0000', 312_420, -114_300, 3_175_000],
  ] as const)('%s 依零保留方式补齐无小数点的轴', (unit, xNm, yNm, diameterNm) => {
    const file = parse(program(unit, 'X+123Y-0045'));
    expect(file.holes).toEqual([{ tool: 1, line: 7, xNm, yNm, diameterNm }]);
    expect(file.format).toBe('00.0000');
    expect(file.warnings).toMatchObject([
      { code: 'EXCELLON_FORMAT', line: 2, count: 1 },
      { code: 'EXCELLON_FIXED_POINT', line: 7, count: 2 },
    ]);
  });

  it.each([
    ['METRIC,LZ,00.0000', 1_230_000, -450_000],
    ['METRIC,TZ,00.0000', 1_230_000, -450_000],
    ['INCH,LZ,00.0000', 31_242_000, -11_430_000],
    ['INCH,TZ,00.0000', 31_242_000, -11_430_000],
  ] as const)('%s 有小数点时不进行补零', (unit, xNm, yNm) => {
    const file = parse(program(unit, 'X+001.23Y-.45'));
    expect(file.holes).toMatchObject([{ xNm, yNm }]);
    expect(file.warnings).toMatchObject([{ code: 'EXCELLON_FORMAT' }]);
  });

  it('显式配置只补充文件中缺失的设置，允许单轴混用小数与定点', () => {
    const options = { format: '00.000', zeroSuppression: 'TZ' } as const;
    const file = parse(program('INCH', 'X100Y.05'), options);
    expect(file.holes).toMatchObject([{ xNm: 2_540_000, yNm: 1_270_000 }]);
    expect(parse(program('METRIC,LZ', 'X01Y0'), options).holes).toMatchObject([
      { xNm: 1_000_000, yNm: 0 },
    ]);
    expect(parse(program('METRIC,000.00', 'X123Y00012'), options).holes).toMatchObject([
      { xNm: 1_230_000, yNm: 120_000 },
    ]);
    expect(parse(program('METRIC', 'X00120Y00000'), { format: '00.000' }).holes).toMatchObject([
      { xNm: 120_000, yNm: 0 },
    ]);
  });

  it('换算只舍入一次，保留正负半纳米边界与最大安全整数', () => {
    const file = parse(program('METRIC', 'X-.0000005Y+.0000005\nX9007199254.740991Y-0.00000049'));
    expect(file.holes).toMatchObject([
      { xNm: -1, yNm: 1 },
      { xNm: Number.MAX_SAFE_INTEGER, yNm: 0 },
    ]);
    expect(parse(program('INCH', 'X0.0000025Y-0.0000025')).holes).toMatchObject([
      { xNm: 64, yNm: -64 },
    ]);
  });

  it('定点适用于定位、G85 两端和圆弧端点及半径', () => {
    const file = parse(
      program('METRIC,TZ,00.000', 'X1000Y2000G85X2000\nG00X0Y0\nM15\nG02X2000Y0A1000\nM16'),
    );
    expect(file.slots).toMatchObject([
      { start: { xNm: 1_000_000, yNm: 2_000_000 }, end: { xNm: 2_000_000, yNm: 2_000_000 } },
    ]);
    expect(file.routes[0]?.segments).toMatchObject([
      { kind: 'arc', center: { xNm: 1_000_000, yNm: 0 }, radiusNm: 1_000_000 },
    ]);
  });
});

describe('XNC §2.2、§3.1 字符与换行兼容', () => {
  it('文件头 UTF-8 BOM 与含中文的注释分别警告，按行合计并保留属性原文', () => {
    const attr = '; #@! TF.ProjectId,零废板,主控板';
    const file = parse('\uFEFF;中文工程名\r\nM48\r\n' + attr + '\r\nMETRIC\r\n%\r\nM30');
    expect(file.evidence.at(-1)).toMatchObject({ source: 'x2', line: 3, raw: attr });
    expect(file.warnings).toMatchObject([
      { code: 'EXCELLON_UTF8_BOM', line: 1, count: 1 },
      { code: 'EXCELLON_UTF8_COMMENT', line: 1, count: 2 },
    ]);
    for (const warning of file.warnings) expect(warning.reason).toContain('非 XNC');
  });

  it('注释中的非法 UTF-8 使用替换字符，后续钻孔与行号不受影响', () => {
    const bytes = new TextEncoder().encode('; #@! TF.ProjectId,??\n' + program('METRIC', 'X1.Y2.'));
    bytes.fill(0xff, bytes.indexOf(63), bytes.indexOf(63) + 2);
    const file = parseExcellon(bytes, fileName);
    expect(file.evidence.at(-1)?.raw).toBe('; #@! TF.ProjectId,\uFFFD\uFFFD');
    expect(file.holes).toMatchObject([{ line: 8, xNm: 1_000_000, yNm: 2_000_000 }]);
    expect(file.warnings).toMatchObject([{ code: 'EXCELLON_UTF8_COMMENT', line: 1, count: 1 }]);
  });

  it('只移除命令行末的空格与制表符，注释尾部空格保留，按命令行合计', () => {
    const attr = '; #@! TF.ProjectId,Board  ';
    const file = parse(
      [
        '\uFEFFM48  ',
        attr,
        'METRIC\t',
        'T01C0.5 \t ',
        '%',
        'G05',
        'T01 ',
        'X1.Y2.\t  ',
        'M30\t',
      ].join('\r\n'),
    );
    expect(file.evidence.at(-1)?.raw).toBe(attr);
    expect(file.holes).toEqual([
      { tool: 1, line: 8, diameterNm: 500_000, xNm: 1_000_000, yNm: 2_000_000 },
    ]);
    expect(file.warnings).toMatchObject([
      { code: 'EXCELLON_UTF8_BOM', line: 1, count: 1 },
      { code: 'EXCELLON_TRAILING_WHITESPACE', line: 1, count: 6 },
    ]);
    expect(file.warnings[1]?.reason).toContain('非 XNC');
  });

  it.each([
    'METR中IC',
    'METRIC\u00a0',
    '\uFEFFMETRIC',
    'ME\tTRIC',
    '\tMETRIC',
    'METRIC\x0b',
    ';中文\x00',
    ';中文\x7f',
    ';中文\u0085',
    ';中文\t',
  ])('命令中的非 ASCII、非行尾制表符或控制字符仍然报错 %s', (line) =>
    rejects('M48\n' + line + '\n%\nM30', 'INVALID_CHARACTER', 2),
  );
});

describe('Excellon 方言与状态', () => {
  it('M71 与格式行顺序不影响相同单位，正文 M72 也可补足头部缺失的单位', () => {
    const file = parse(program('M71\nMETRIC,LZ,00.000', 'X012Y02'));
    expect(file.holes).toMatchObject([{ xNm: 1_200_000, yNm: 2_000_000 }]);
    const inch = parse('M48\nT01C.125\n%\nM72\nG05\nT01\nX1.Y.5\nM30');
    expect(inch.tools).toEqual([{ tool: 1, line: 2, diameterNm: 3_175_000 }]);
    expect(inch.holes).toMatchObject([{ diameterNm: 3_175_000, xNm: 25_400_000, yNm: 12_700_000 }]);
    expect(inch.warnings).toMatchObject([{ code: 'EXCELLON_UNIT_COMMAND', line: 4, count: 1 }]);
  });

  it('等到首次定位前声明的 M71，按刀具声明顺序换算并保留未用刀具', () => {
    const file = parse('M48\nT02C.5\nT01C.125\n%\nG05\nT01\nM71\nX1.Y2.\nM30');
    expect(file.tools).toEqual([
      { tool: 2, diameterNm: 500_000, line: 2 },
      { tool: 1, diameterNm: 125_000, line: 3 },
    ]);
    expect(file.holes).toMatchObject([{ tool: 1, line: 8, diameterNm: 125_000 }]);
  });

  it('§2.10 无刀具且无加工的文件合法，允许注释先于头部和不同换行', () => {
    const file = parse(';note\rM48\r\nMETRIC\n%\rM30');
    expect(file).toMatchObject({
      unit: 'METRIC',
      tools: [],
      holes: [],
      slots: [],
      routes: [],
      warnings: [],
    });
  });

  it.each([
    ['M71', 'METRIC', 500_000],
    ['M72', 'INCH', 12_700_000],
  ] as const)(
    '在头部和正文处理 %s、G05、FMAT,2 和 G90，警告按类合计',
    (command, unit, diameterNm) => {
      const file = parse(
        [
          'M48',
          'FMAT,2',
          command,
          'G90',
          'G05',
          'T1C.5',
          'T2C1',
          '%',
          command,
          'G05',
          'G90',
          'FMAT,2',
          'T01',
          'X.5Y.5',
          'T2',
          'M30',
        ].join('\n'),
      );
      expect(file.unit).toBe(unit);
      expect(file.tools).toEqual([
        { tool: 1, line: 6, diameterNm },
        { tool: 2, line: 7, diameterNm: diameterNm * 2 },
      ]);
      expect(file.holes).toEqual([
        { tool: 1, line: 14, diameterNm, xNm: diameterNm, yNm: diameterNm },
      ]);
      expect(file.warnings.map((w) => [w.code, w.line, w.count])).toEqual([
        ['EXCELLON_FMAT', 2, 2],
        ['EXCELLON_UNIT_COMMAND', 3, 2],
        ['EXCELLON_G90', 4, 2],
        ['EXCELLON_HEADER_G05', 5, 1],
        ['EXCELLON_SHORT_TOOL', 6, 2],
      ]);
    },
  );

  it('G85 省略轴时依次继承起点、终点，后续钻孔继承最后位置', () => {
    const file = parse(
      [
        ';note;extra',
        'M48',
        'METRIC',
        'T01C1.',
        '%',
        'T1',
        'X1.Y2.',
        'Y3.G85X4.',
        'G85Y5.',
        'X6.',
        'Y7.',
        'M30',
      ].join('\n'),
    );
    expect(file.slots).toEqual([
      {
        line: 8,
        tool: 1,
        diameterNm: 1_000_000,
        start: { xNm: 1_000_000, yNm: 3_000_000 },
        end: { xNm: 4_000_000, yNm: 3_000_000 },
      },
      {
        line: 9,
        tool: 1,
        diameterNm: 1_000_000,
        start: { xNm: 4_000_000, yNm: 3_000_000 },
        end: { xNm: 4_000_000, yNm: 5_000_000 },
      },
    ]);
    expect(file.holes.map((h) => [h.xNm, h.yNm])).toEqual([
      [1_000_000, 2_000_000],
      [6_000_000, 5_000_000],
      [6_000_000, 7_000_000],
    ]);
    expect(file.warnings.map((w) => [w.code, w.line, w.count])).toEqual([
      ['EXCELLON_COMMENT', 1, 1],
      ['EXCELLON_IMPLICIT_DRILL', 7, 1],
      ['EXCELLON_G85', 8, 2],
      ['EXCELLON_MODAL', 8, 5],
    ]);
  });
});

function rejects(text: string, code: string, line: number, options?: ExcellonOptions) {
  try {
    parse(text, options);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error).toMatchObject({
      file: fileName,
      line,
      code: 'EXCELLON_' + code,
    });
    expect(error.reason).toMatch(/[\u4e00-\u9fff]/);
    return;
  }
  expect.fail('应拒绝 ' + code);
}

describe('Excellon 严格失败，附文件、行号和中文原因', () => {
  it.each([
    ['', 'MISSING_M48', 1],
    [';note\r\nMETRIC\n%\nM30', 'MISSING_M48', 2],
    ['M48\nM48', 'DUPLICATE_M48', 2],
    ['M48\nMETRIC\nM30', 'UNTERMINATED_HEADER', 3],
    ['M48\nMETRIC\n', 'UNTERMINATED_HEADER', 2],
    ['M48\nMETRIC\n%\n', 'MISSING_M30', 3],
    ['M48\nMETRIC\n%\nM30\n;extra', 'AFTER_M30', 5],
    ['M48\n%\nM30', 'MISSING_UNIT', 3],
    ['M48\nT01C1.\n%\nM30', 'MISSING_UNIT', 2],
    ['M48\nT01C1.\nMETRIC\n%\nM30', 'MISSING_UNIT', 2],
    ['M48\nT01C1.\n%\nT01\nX1.Y2.\nM71\nM30', 'MISSING_UNIT', 2],
    ['M48\nT01C.1\nT1C.3\n%\nM71\nM30', 'DUPLICATE_TOOL', 3],
    ['M48\nMETRIC\nINCH', 'DUPLICATE_UNIT', 3],
    ['M48\nM71\nINCH', 'UNIT_CONFLICT', 3],
    ['M48\nT01C0\n%\nM72\nM30', 'INVALID_DIAMETER', 2],
    ['M48\nMETRIC\n%\nM72', 'UNIT_CONFLICT', 4],
    ['M48\nMETRIC,TZ,00.00a0', 'INVALID_FORMAT', 2],
    ['M48\nINCH,XX', 'INVALID_FORMAT', 2],
    ['M48\nMETRIC\nT01C.5\nT1C.7', 'DUPLICATE_TOOL', 4],
    ['M48\nMETRIC\nT00C.1', 'INVALID_TOOL', 3],
    ['M48\nMETRIC\nT100C.1', 'INVALID_TOOL', 3],
    ['M48\nMETRIC\nT01C0', 'INVALID_DIAMETER', 3],
    ['M48\nMETRIC\nT01C-0.5', 'INVALID_DIAMETER', 3],
    ['M48\nMETRIC\nT01C1e-3', 'INVALID_DIAMETER', 3],
    ['M48\nMETRIC\nT01C.', 'INVALID_DIAMETER', 3],
    ['M48\nMETRIC\nXYZ', 'HEADER_COMMAND', 3],
    ['M48\nMETRIC\n%\nG05\nX1.Y0.', 'NO_TOOL', 5],
    ['M48\nMETRIC\n%\nG00X1.Y0.\nM15', 'NO_TOOL', 5],
    ['M48\nMETRIC\n%\nT01', 'UNDEFINED_TOOL', 4],
    ['M48\nMETRIC\n%\nT01C.5', 'INVALID_TOOL', 4],
    ['M48\n;\x00', 'INVALID_CHARACTER', 2],
    ['M48\n;中文', 'UNTERMINATED_HEADER', 2],
    ['M48\n;' + '1'.repeat(4096), 'LINE_TOO_LONG', 2],
  ] as const)('%s → %s', (text, code, line) => rejects(text, code, line));

  it.each([
    ['G91', 'INCREMENTAL'],
    ['ICI,ON', 'INCREMENTAL'],
    ['R3X01Y03', 'REPEAT'],
    ['M25', 'REPEAT'],
    ['G99', 'UNKNOWN_COMMAND'],
    ['M3', 'UNKNOWN_COMMAND'],
    ['X0Y0', 'MISSING_FORMAT'],
    ['Y1.2', 'MISSING_AXIS'],
    ['G85X1.Y1.', 'MISSING_AXIS'],
    ['X0.Y0.G85', 'INVALID_NUMBER'],
    ['X0.Y', 'INVALID_NUMBER'],
    ['X1..2Y0.', 'INVALID_NUMBER'],
    ['X+Y-', 'INVALID_NUMBER'],
    ['X1.0e-3Y1.2', 'INVALID_NUMBER'],
    ['X1.Y2.Y3.', 'INVALID_NUMBER'],
    ['X1.Y1.G91', 'INVALID_NUMBER'],
    ['X9007199254.740992Y0.', 'INVALID_NUMBER'],
    ['X1.' + '0'.repeat(100) + 'Y2.', 'INVALID_NUMBER'],
    ['M15', 'TOOL_STATE'],
    ['M16', 'TOOL_STATE'],
    ['G01X1.Y2.', 'TOOL_STATE'],
    ['G02X1.Y2.A1.', 'TOOL_STATE'],
  ] as const)('正文 %s → %s', (body, code) => rejects(program('METRIC', body), code, 7));

  it('定点格式缺失、截断或超宽不猜测', () => {
    rejects(program('METRIC,TZ', 'X1Y0'), 'MISSING_FORMAT', 7);
    rejects(program('METRIC,00.00', 'X12Y0001'), 'MISSING_ZERO_MODE', 7);
    rejects(program('METRIC,TZ,00.00', 'X12345Y0'), 'INVALID_NUMBER', 7);
    rejects(program('METRIC', 'X1Y2'), 'INVALID_FORMAT', 1, { format: '2:4' });
    rejects(program('METRIC', 'X1Y2'), 'INVALID_FORMAT', 1, { format: '00.' + '0'.repeat(61) });
    // JS 调用方可能绕过 TypeScript 字面量约束。
    rejects(program('METRIC', 'X1Y2'), 'INVALID_FORMAT', 1, {
      format: '00.00',
      zeroSuppression: 'lz' as 'LZ',
    });
  });

  const down = 'G00X0.Y0.\nM15\n';
  it.each(['M15', 'G05', 'G00X1.Y1.', 'T01', 'M30', 'X1.Y0.'])('落刀时禁止 %s', (command) => {
    rejects(program('METRIC', down + command), 'TOOL_STATE', 9);
  });

  it('截断不丢弃未抬刀的路径，抬刀后还需 G05 才能钻孔', () => {
    rejects(program('METRIC', down + 'G01X1.Y0.').slice(0, -4), 'TOOL_STATE', 9);
    rejects(program('METRIC', down + 'M16\nX1.Y0.'), 'TOOL_STATE', 10);
    rejects(program('METRIC', down + 'M16\nM16'), 'TOOL_STATE', 10);
  });

  it.each([
    'G02X1.Y1.',
    'G03X1.Y1.I0.J1.',
    'G02X0.Y0.A2.',
    'G03X3.Y0.A1.',
    'G02X1.Y0.A-1.',
    'G02X1.Y0.A0.',
  ])('拒绝无法确定的圆弧 %s', (command) =>
    rejects(program('METRIC', down + command), 'INVALID_ARC', 9),
  );
});
