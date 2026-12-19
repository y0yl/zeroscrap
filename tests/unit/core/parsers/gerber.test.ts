import { describe, expect, it } from 'vitest';

import { ParseError, parseGerber, type GerberOptions } from '@zeroscrap/core';

const file = '任意输入.bin';
const header = '%FSLAX26Y26*%%MOMM*%';
const circle = '%ADD10C,.1*%D10*';
const encoder = new TextEncoder();

function parse(text: string, options?: GerberOptions) {
  return parseGerber(encoder.encode(text), file, options);
}

function failure(text: string | Uint8Array, code: string, line: number, options?: GerberOptions) {
  try {
    parseGerber(typeof text === 'string' ? encoder.encode(text) : text, file, options);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error).toMatchObject({ file, line, code: 'GERBER_' + code });
    expect(error.reason).toMatch(/\p{Script=Han}/u);
    return;
  }
  expect.fail('应当抛出解析错误 ' + code);
}

describe('Gerber §3、§4.1、§5 字符、注释和属性', () => {
  it('按 UTF-8 保留中文注释，支持 BOM、混合换行和 Unicode 转义，不从注释或文件名推断图像', () => {
    const text =
      '\uFEFFG04 顶层铜，中文说明 \\u0025\\u002A\\U0001F600*\r\n' +
      'G04中文不带前导空格*\rG041234 不是命令*\n' +
      header +
      circle +
      '\nX12Y-34D03*M02*\r\n';
    const result = parse(text);
    expect(result.comments).toEqual([
      { line: 1, text: ' 顶层铜，中文说明 %*😀' },
      { line: 2, text: '中文不带前导空格' },
      { line: 3, text: '1234 不是命令' },
    ]);
    expect(result.objects).toMatchObject([{ kind: 'flash', line: 5, position: { x: 12, y: -34 } }]);
    const other = parseGerber(encoder.encode(text.replace('顶层铜', '底层阻焊')), '另一层.GBL');
    expect(other.objects).toEqual(result.objects);
    expect(result.warnings).toEqual([]);
  });

  it('G04 #@! 和扩展命令共用不可信属性字典，按字段解码，按作用域保存快照', () => {
    const result = parse(
      [
        header + '%TF.FilePolarity,Negative*%',
        'G04 #@! TF.FileFunction,Copper,L1,Top*',
        'G04 #@! TA.AperFunction,ViaPad*' + circle,
        '%TO.N,网\\u002C一*%X1Y2D03*',
        'G04 #@! TO.N,二*%TOref,甲,,乙*%D03*',
        '%TD.N*%%TA.AperFunction,Conductor*%',
        'G36*X0Y0D02*G01*X10D01*Y10D01*X0Y0D01*G37*',
        'G04 #@! TD*%ADD11C,.2*%D11*D03*M02*',
      ].join('\n'),
    );
    expect(result.comments.map((c) => c.line)).toEqual([2, 3, 5, 8]);
    expect(result.attributes.map((a) => a.command)).toEqual([
      'TF',
      'TF',
      'TA',
      'TO',
      'TO',
      'TO',
      'TD',
      'TA',
      'TD',
    ]);
    expect(result.attributes.every((a) => !a.trusted)).toBe(true);
    expect(result.attributes[1]).toMatchObject({
      fromComment: true,
      name: '.FileFunction',
      fields: ['Copper', 'L1', 'Top'],
    });
    expect(result.apertures.get(10)?.attributes).toMatchObject([
      { name: '.AperFunction', fields: ['ViaPad'] },
    ]);
    expect(result.apertures.get(11)?.attributes).toEqual([]);
    expect(result.objects).toMatchObject([
      { polarity: 'dark', attributes: [{ fields: ['网,一'] }] },
      { attributes: [{ fields: ['二'] }, { name: 'ref', fields: ['甲', '', '乙'] }] },
      {
        kind: 'region',
        line: 7,
        aperture: null,
        apertureAttributes: [{ fields: ['Conductor'] }],
        attributes: [{ name: 'ref' }],
      },
      { attributes: [] },
    ]);
  });

  it('普通注释容忍 Windows 路径、非法转义和裸百分号，按问题类型逐条累计', () => {
    const comments = [' C:\\Users\\板子', ' \\u002A\\u00', ' \\U00110000', '100% 完成', ' %LPD%'];
    const result = parse(
      header +
        circle +
        '%LPC*%\r\n' +
        comments.map((text) => 'G04' + text + '*').join('\r\n') +
        'X12Y34D03*M02*',
    );
    expect(result.comments).toEqual(comments.map((text, index) => ({ line: index + 2, text })));
    expect(result.warnings).toMatchObject([
      { code: 'GERBER_COMMENT_ESCAPE', line: 2, count: 3 },
      { code: 'GERBER_COMMENT_PERCENT', line: 5, count: 2 },
    ]);
    expect(result.objects).toMatchObject([
      { line: 6, kind: 'flash', position: { x: 12, y: 34 }, polarity: 'clear' },
    ]);
  });

  it('仅对 G04 替换非法 UTF-8，合法 U+FFFD 不算解码错误', () => {
    const bytes = Uint8Array.from([
      ...encoder.encode(header + circle + '\nG04 板\ufffd*\nG04 '),
      0xb0,
      0xe5, // GBK “板”
      ...encoder.encode('*\rg04 '),
      0xff,
      ...encoder.encode('*\r\nG04 正常中文*X0Y0D03*M02*'),
    ]);
    const result = parseGerber(bytes, file);
    expect(result.comments.map((c) => c.text)).toEqual([
      ' 板\ufffd',
      ' \ufffd\ufffd',
      ' \ufffd',
      ' 正常中文',
    ]);
    expect(result.warnings.find((w) => w.code === 'GERBER_COMMENT_UTF8')).toMatchObject({
      line: 3,
      count: 2,
    });
    expect(result.objects).toMatchObject([{ line: 5, kind: 'flash' }]);
    failure(Uint8Array.from([...encoder.encode(header + '\nG01'), 0xff, 42]), 'UTF8', 2);
  });

  it('百分号只在 G04 正文中容错，星号后的扩展命令仍可改变极性', () => {
    const result = parse(header + circle + 'G004 50%*G4 90%*G04100%*%LPC*%X1Y2D03*M02*');
    expect(result.comments.map((c) => c.text)).toEqual([' 50%', ' 90%', '100%']);
    expect(result.objects).toMatchObject([{ polarity: 'clear', position: { x: 1, y: 2 } }]);
    failure(header + '\nG40%*M02*', 'DELIMITER', 2);
  });

  it('非法 #@! 原样保留，不进入日志、不覆盖或删除属性，也不改变图像', () => {
    const bad = [
      ' TO.bad.name,\\u002C',
      ' TXx',
      '',
      ' TO.N,\\bad',
      ' TO.N,100%',
      ' TF.Part,Other',
      ' TA.N,Conflict',
      ' TD.N,1',
      ' TD.Part',
    ];
    const result = parse(
      header +
        circle +
        '%TF.Part,Single*%G04 #@! TO.N,原值*X1Y2D03*\n' +
        bad.map((s) => 'G04 #@!' + s + '*').join('\n') +
        '\nD03*G04 #@! TO.N,新\\u002C值*D03*M02*',
    );
    expect(result.comments.slice(1, -1).map((c) => c.text)).toEqual(bad.map((s) => ' #@!' + s));
    expect(result.attributes).toMatchObject([
      { name: '.Part', trusted: false },
      { name: '.N', fields: ['原值'], trusted: false },
      { name: '.N', fields: ['新,值'], trusted: false },
    ]);
    expect(result.objects.map((o) => o.attributes[0]?.fields)).toEqual([
      ['原值'],
      ['原值'],
      ['新,值'],
    ]);
    expect(result.warnings).toMatchObject([
      { code: 'GERBER_COMMENT_ATTRIBUTE', line: 2, count: bad.length },
    ]);
  });

  it('非法 UTF-8 的 #@! 不能以替换后的内容参与属性赋值', () => {
    const result = parseGerber(
      Uint8Array.from([
        ...encoder.encode(header + circle + '\nG04 #@! TO.N,旧'),
        0xff,
        ...encoder.encode('*X1Y2D03*G04 #@! TO.N,新\ufffd\\u0025*D03*M02*'),
      ]),
      file,
    );
    expect(result.comments[0]).toEqual({ line: 2, text: ' #@! TO.N,旧\ufffd' });
    expect(result.attributes).toMatchObject([{ fields: ['新\ufffd%'], trusted: false }]);
    expect(result.objects[0]?.attributes).toEqual([]);
    expect(result.warnings).toMatchObject([
      { code: 'GERBER_COMMENT_ATTRIBUTE', line: 2, count: 1 },
    ]);
  });

  it('§8.4 合并同类警告，保留原始属性值', () => {
    const values = ['Drawing', 'CutOut', 'Slot', 'Cavity'];
    const result = parse(
      header + values.map((v) => '%TA.AperFunction,' + v + '*%').join('') + 'M02*',
    );
    expect(result.attributes.map((a) => a.fields[0])).toEqual(values);
    expect(result.warnings).toMatchObject([{ code: 'GERBER_OLD_ATTRIBUTE', count: 4 }]);
  });

  it('命令可在逗号、星号和百分号后换行，报错仍定位到命令起始行', () => {
    const text = header + '\r\n%\rADD10C,\n.125*\r\n%\r\nD10*\nX0Y0D03*M02*';
    const result = parse(text);
    expect(result.apertures.get(10)).toMatchObject({ line: 2, diameter: 125000 });
    expect(result.objects[0]?.line).toBe(7);
    failure(text.replace('.125', '1e-2'), 'DECIMAL', 2);
    const invalid = encoder.encode(header + '\n%TOname,\r\n文字*%M02*');
    invalid[invalid.length - 7] = 0xff;
    failure(invalid, 'UTF8', 2);
  });

  it.each([
    ['%TFa*%%TFa*%', 'ATTRIBUTE'],
    ['%TFa*%%TDa*%', 'ATTRIBUTE'],
    ['%TAa*%%TOa*%', 'ATTRIBUTE'],
    ['%TOa*%%TFa*%', 'ATTRIBUTE'],
    ['%TDx,1*%', 'ATTRIBUTE'],
    ['%TA1bad*%', 'ATTRIBUTE'],
    ['%TO*%', 'ATTRIBUTE'],
    ['%TO.bad.name*%', 'ATTRIBUTE'],
    ['%TOname,\\U00110000*%', 'ESCAPE'],
    ['%TOname,\\u00*%', 'ESCAPE'],
  ])('拒绝 %s', (body, code) => failure(header + '\n' + body + 'M02*', code, 2));
});

describe('Gerber §4.2、§4.6–10、§8 图形状态', () => {
  it('英寸的微小坐标舍入为整数纳米，单轴省略沿用当前点，零长 D01 仍是 draw', () => {
    const result = parse(
      '%MOIN*%%FSLAX66Y66*%' + circle + 'X-2Y+3D03*G01*D01*X999999999999D01*D02*Y-1D03*M02*',
    );
    expect(result.unit).toBe('in');
    const first = { x: -51, y: 76 };
    expect(result.objects).toMatchObject([
      { kind: 'flash', position: first },
      { kind: 'draw', start: first, end: first },
      { kind: 'draw', start: first, end: { x: 25_399_999_999_975, y: 76 } },
      { kind: 'flash', position: { x: 25_399_999_999_975, y: -25 } },
    ]);
  });

  it('尾零省略先补位再换算，G71、G90、G54、G55、M01、M00 均留警告', () => {
    const result = parse(
      '%FSTAX23Y23*%G71*G90*%ADD10C,.1*%\nG54D10*G55X-15Y+005D03*M01*\nG54D10*G55D03*M00*',
    );
    expect(result.format).toEqual({ integer: 2, decimal: 3, zeroOmission: 'trailing' });
    expect(result.unit).toBe('mm');
    expect(result.objects).toMatchObject(
      Array.from({ length: 2 }, () => ({ position: { x: -15_000_000, y: 500_000 } })),
    );
    expect(result.warnings.map((w) => w.code)).toEqual(
      [
        'TRAILING',
        'LOW_RESOLUTION',
        'OLD_G71',
        'OLD_G90',
        'OLD_G54',
        'OLD_G55',
        'OLD_M01',
        'OLD_M00',
      ].map((code) => 'GERBER_' + code),
    );
    expect(result.warnings.slice(4, 6)).toMatchObject([
      { line: 2, count: 2 },
      { line: 2, count: 2 },
    ]);
  });

  it('§8.3 同块 G 代码先更新模式，D01 可连续省略，警告按类别合并', () => {
    const result = parse(
      '%FSLAX26Y26*%G70*' +
        circle +
        'G75*\nG1X0Y0d2*G001X10D1*Y10*X20*\ng03X10Y20I-10J0D01*I0J-10*G02I0J-10D01*G01D03*m2*',
    );
    expect(result.objects).toMatchObject([
      { kind: 'draw', end: { x: 254, y: 0 } },
      { kind: 'draw', end: { x: 254, y: 254 } },
      { kind: 'draw', end: { x: 508, y: 254 } },
      { kind: 'arc', clockwise: false, fullCircle: false, center: { x: 254, y: 254 } },
      { kind: 'arc', clockwise: false, fullCircle: true },
      { kind: 'arc', clockwise: true, fullCircle: true },
      { kind: 'flash', position: { x: 254, y: 508 } },
    ]);
    expect(result.warnings).toMatchObject([
      { code: 'GERBER_OLD_G70' },
      { code: 'GERBER_OLD_STYLE', count: 6 },
      { code: 'GERBER_COMBINED', line: 2, count: 5 },
      { code: 'GERBER_MODAL', line: 2, count: 3 },
    ]);
  });

  it('§3.5、§8.1.1 光圈编号允许前导零，G55 紧邻 D03', () => {
    const result = parse(header + '%ADD0010C,1*%D010*X12Y34G55D03*M02*');
    expect(result.objects).toMatchObject([
      { kind: 'flash', aperture: { id: 10 }, position: { x: 12, y: 34 } },
    ]);
    expect(result.warnings).toMatchObject([{ code: 'GERBER_OLD_G55', count: 1 }]);
  });

  it('§4.9 各次变换独立覆盖，轨迹坐标和区域坐标保持原值', () => {
    const { objects, apertures } = parse(
      header +
        circle +
        'X1Y2D03*%LPC*%%LMXY*%%LR45*%%LS2*%G01*X30D01*' +
        '%LMY*%%LR-10.5*%%LS.5*%G36*D02*X50D01*Y20D01*X30Y2D01*G37*' +
        '%LPD*%%LMN*%%LR0*%%LS1*%D03*M02*',
    );
    const normal = { mirror: 'N', rotation: 0, scale: 1 };
    expect(objects).toMatchObject([
      { kind: 'flash', polarity: 'dark', transform: normal },
      {
        kind: 'draw',
        polarity: 'clear',
        transform: { mirror: 'XY', rotation: 45, scale: 2 },
        end: { x: 30, y: 2 },
      },
      {
        kind: 'region',
        polarity: 'clear',
        transform: { mirror: 'Y', rotation: -10.5, scale: 0.5 },
      },
      { kind: 'flash', polarity: 'dark', transform: normal, position: { x: 30, y: 2 } },
    ]);
    if (objects[2]?.kind !== 'region') return expect.fail('缺少区域');
    expect(objects[2].contours[0]?.[0]?.end).toEqual({ x: 50, y: 2 });
    expect(apertures.get(10)).toMatchObject({ diameter: 100_000 });
  });

  it('§4.10 无当前光圈也可创建区域，移除重复顶点和 G74 零度弧并计数', () => {
    const result = parse(
      header + 'G74*G36*G01X0Y0D02*D01*X10D01*G02*I1J0D01*G01*Y10D01*X0Y0D01*G37*M02*',
    );
    const region = result.objects[0];
    if (region?.kind !== 'region') return expect.fail('缺少区域');
    expect(region.contours[0]).toHaveLength(3);
    expect(result.warnings.find((w) => w.code === 'GERBER_ZERO_SEGMENT')?.count).toBe(2);
  });

  it('§8.1.2–9 默认图像参数与旧式命名仅发警告', () => {
    const legacy = ['ASAXBY', 'IN中文', 'IPPOS', 'IR0', 'LN层', 'MIA0B0', 'OFA-0.0B+0', 'SFA1.0B1'];
    const result = parse(
      header + legacy.map((command) => '%' + command + '*%').join('') + circle + 'X1Y2D03*M02*',
    );
    expect(result.warnings.map((w) => w.code)).toEqual(
      legacy.map((v) => 'GERBER_OLD_' + v.slice(0, 2)),
    );
    expect(result.objects).toEqual(parse(header + circle + 'X1Y2D03*M02*').objects);
  });

  it('§8.2.3 实心矩形描线和圆弧保留光圈与方向', () => {
    const result = parse(header + '%ADD10R,.1X.2*%D10*X0Y0D02*G01*X20D01*G75*G03*I10J0D01*M02*');
    expect(result.objects).toMatchObject([
      { kind: 'draw', aperture: { kind: 'R' } },
      { kind: 'arc', aperture: { kind: 'R' } },
    ]);
    expect(result.warnings).toMatchObject([{ code: 'GERBER_RECTANGLE_PLOT', count: 2 }]);
  });
});

describe('Gerber 非法命令、截断和资源上限', () => {
  it.each([
    ['%MOMM*%X0Y0D02*', 'MISSING_FS'],
    ['%FSLAX26Y26*%X0Y0D02*', 'MISSING_MO'],
    ['%MOMM*%M02*', 'MISSING_FS'],
    ['%FSLAX26Y26*%M02*', 'MISSING_MO'],
    ['%ADD10C,1*%', 'MISSING_MO'],
    ['%FSLAX26Y36*%', 'FORMAT'],
    ['%FSLAX76Y76*%', 'FORMAT'],
    ['%FSLAX27Y27*%', 'FORMAT'],
    ['%FSLIX26Y26*%', 'INCREMENTAL'],
    ['%FSTIX26Y26*%', 'INCREMENTAL'],
    ['%MOCM*%', 'UNIT'],
    ['G70*%MOMM*%', 'UNIT'],
    ['%MOMM*%%MOMM*%', 'UNIT'],
    ['%FSLAX26Y26*%%FSLAX26Y26*%', 'FORMAT'],
  ])('拒绝文件头 %s', (text, code) => failure('\r\n' + text, code, 2));

  it.each([
    ['G91*', 'INCREMENTAL'],
    ['%ASAYBX*%', 'IMAGE_TRANSFORM'],
    ['%IPNEG*%', 'IMAGE_TRANSFORM'],
    ['%IR90*%', 'IMAGE_TRANSFORM'],
    ['%MIB1*%', 'IMAGE_TRANSFORM'],
    ['%OFA0B-.1*%', 'IMAGE_TRANSFORM'],
    ['%SFA1B2*%', 'IMAGE_TRANSFORM'],
    ['%SFA1.00000000000000001*%', 'IMAGE_TRANSFORM'],
    ['%LPX*%', 'POLARITY'],
    ['%LMYX*%', 'MIRROR'],
    ['%LR1e2*%', 'DECIMAL'],
    ['%LS0*%', 'SCALE'],
    ['%LS-1*%', 'SCALE'],
    ['%ADD10*%', 'AD'],
    ['%ADD9C,1*%', 'APERTURE_ID'],
    ['%ADD2147483648C,1*%', 'APERTURE_ID'],
    [circle + '%ADD010R,1X1*%', 'DUPLICATE'],
    ['D10*', 'UNDEFINED'],
    ['D00*', 'OPERATION'],
    ['X1Y2D03*', 'APERTURE'],
    ['G01*X0Y0D02*X10D01*', 'APERTURE'],
    [circle + 'G01*X10Y0D01*', 'PLOT'],
    [circle + 'X0Y0D02*X1D01*', 'PLOT'],
    [circle + 'X1D03*', 'POINT'],
    ['X-100000000Y0D02*', 'COORDINATE'],
    ['G75*G02*X0Y0D02*I123456789J0D01*', 'COORDINATE'],
    ['G03*X0Y0D02*I1J0D01*', 'ARC'],
    ['G75*G03*X0Y0D02*I1D01*', 'ARC'],
    ['G74*G02*X0Y0D02*J1D01*', 'ARC'],
    ['G01*X0Y0D02*I0J0D01*', 'OFFSET'],
    ['X0Y0I0J0D02*', 'OFFSET'],
    [circle + 'X0Y0I1D03*', 'OFFSET'],
    [circle + 'G01*X0Y0D02*X1*', 'MODAL'],
    [circle + 'G01*X0Y0D03*X1*', 'MODAL'],
    [circle + 'G01*X0Y0D02*X1D01*D10*X2*', 'MODAL'],
    ['G54D03*', 'OPERATION'],
    ['G55D01*', 'OPERATION'],
    ['G01D10*', 'SELECT'],
    ['%ADD10O,1X2*%D10*G01*X0Y0D02*X1D01*', 'STROKE'],
    ['%ADD10C,1X.1*%D10*G01*X0Y0D02*X1D01*', 'STROKE'],
    ['G99*', 'UNKNOWN'],
    ['G75X0*', 'G_CODE'],
    ['M99*', 'END'],
    ['%ZZ*%', 'UNKNOWN'],
    ['Y2X1D02*', 'UNKNOWN'],
    ['X1.0Y0D02*', 'UNKNOWN'],
    ['X0D02%LPD*%', 'DELIMITER'],
    ['G01\nX1D02*', 'NEWLINE'],
    ['G04\u0000*', 'CHARACTER'],
    ['%LPD*LPC*%', 'WORD'],
    ['*', 'WORD'],
    ['M02*G04 额外命令*', 'AFTER_END'],
    ['M00*M02*', 'AFTER_END'],
  ])('定位命令 %s', (body, code) => failure(header + '\nG04 测试*\r' + body + 'M02*', code, 3));

  it.each([
    'G04 区域注释*',
    '%LPD*%',
    '%TO.N,GND*%',
    'D10*',
    'D03*',
    'G75*',
    'G74*',
    'G36*',
    'M02*',
    'M01*',
  ])('拒绝区域内的 %s', (command) => {
    // 确保去掉非法命令后本身是合法闭合区域。
    const prefix = header + circle + 'G01*G36*X0Y0D02*X10D01*\n';
    const suffix = 'Y10D01*X0Y0D01*G37*M02*';
    expect(parse(prefix + suffix).objects).toHaveLength(1);
    expect(() => parse(prefix + command + suffix)).toThrow(
      expect.objectContaining({ file, line: 2 }),
    );
  });

  it.each(['G37*', 'G36*G37*', 'G36*G01*', 'G01*X0Y0D02*G36*X1D01*'])(
    '拒绝区域结构错误 %s',
    (body) => failure(header + '\n' + body + 'M02*', 'REGION', 2),
  );

  it('§4.13 截断命令、缺失结束符和单独 M01 都不能终止文件', () => {
    failure('', 'MISSING_END', 1);
    failure(header + '\nM01*', 'MISSING_END', 2);
    failure(header + '\nM02', 'TRUNCATED', 2);
    failure(header + '\n%AMa*\n1,1,1,0,0*\n', 'TRUNCATED', 2);
    failure(header + '\n%LPD%', 'TRUNCATED', 2);
    failure(header + '\nG04 中文', 'TRUNCATED', 2);
    failure(header + '\nG04 %M02%', 'TRUNCATED', 2);
    failure(header + '\nG04 100% M02*', 'MISSING_END', 2);
    failure(Uint8Array.from([...encoder.encode(header + '\nG04 #@! TO.N,'), 0xff]), 'TRUNCATED', 2);
  });

  it('限制命令、单条命令长度、对象及属性快照，拒绝无效上限', () => {
    failure(header + '\nM02*', 'LIMIT', 2, { maxCommands: 2 });
    failure(header + '\nG04 ' + '验'.repeat(10) + '*M02*', 'LIMIT', 2, { maxCommandBytes: 20 });
    failure(header + circle + '\nX0Y0D03*M02*', 'LIMIT', 2, { maxObjects: 0 });
    failure(header + circle + '%TOa,1*%X0Y0D03*\n%TOa,2*%D03*M02*', 'LIMIT', 2, {
      maxAttributeEntries: 1,
    });
    failure(header + 'M02*', 'LIMIT', 1, { maxSegments: -1 });
    failure(header + 'M02*', 'LIMIT', 1, { maxObjects: Infinity });
  });
});
