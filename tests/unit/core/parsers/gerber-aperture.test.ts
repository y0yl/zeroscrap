import { describe, expect, it } from 'vitest';

import { ParseError, parseGerber, type GerberOptions } from '@zeroscrap/core';

const file = 'aperture.gbr';
function parse(body: string, options?: GerberOptions, unit = 'MM') {
  const data = '%FSLAX26Y26*%\n%MO' + unit + '*%\n' + body + '\nM02*';
  return parseGerber(new TextEncoder().encode(data), file, options);
}

describe('Gerber §4.3–4.4 标准光圈', () => {
  it('按 MO 换算未取整的尺寸，保留零径圆、旋转角及各模板的透明孔', () => {
    const result = parse(
      '%ADD10C,0*%%ADD11C,1.X.25*%%ADD12R,4X2X.5*%%ADD13O,2X4X1*%' +
        '%ADD14P,2X12X-45X.75*%%ADD15P,2X3*%%ADD16C,.000000125*%',
    );
    expect([...result.apertures.values()]).toMatchObject([
      { kind: 'C', diameter: 0 },
      { kind: 'C', diameter: 1_000_000, hole: { kind: 'circle', diameter: 250_000 } },
      {
        kind: 'R',
        width: 4_000_000,
        height: 2_000_000,
        hole: { kind: 'circle', diameter: 500_000 },
      },
      {
        kind: 'O',
        width: 2_000_000,
        height: 4_000_000,
        hole: { kind: 'circle', diameter: 1_000_000 },
      },
      {
        kind: 'P',
        diameter: 2_000_000,
        vertices: 12,
        rotation: -45,
        hole: { kind: 'circle', diameter: 750_000 },
      },
      { kind: 'P', diameter: 2_000_000, vertices: 3, rotation: 0 },
      { kind: 'C', diameter: 0.125 },
    ]);
    expect(result.objects).toHaveLength(0);
    expect(parse('%ADD10C,+.5*%', {}, 'IN').apertures.get(10)).toMatchObject({
      diameter: 12_700_000,
    });
  });

  it('§8.2.2 兼容矩形孔文法和例子的两种分隔符，检查旋转多边形及长圆内的角点', () => {
    const result = parse(
      '%ADD10C,4X2X1*%%ADD11R,2X4X1Y2*%%ADD12O,2X4X1X3*%%ADD13P,4X4X45X2.5X2.5*%',
    );
    expect(result.apertures.get(11)).toMatchObject({
      hole: { kind: 'rectangle', width: 1_000_000, height: 2_000_000 },
    });
    expect(result.apertures.get(13)).toMatchObject({
      rotation: 45,
      hole: { kind: 'rectangle', width: 2_500_000, height: 2_500_000 },
    });
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'GERBER_RECTANGULAR_HOLE', count: 4 }),
    );
  });

  it.each([
    'C',
    'C,',
    'C,1e-3',
    'C,1X',
    'C,-1',
    'C,1X0',
    'C,2X2',
    'C,4X3X3',
    'C,2X.1X.1X.1',
    'C,4Y1',
    'R,0X2',
    'R,1',
    'R,3X1X1',
    'R,3X1X1Y.5Y.1',
    'O,2X-1',
    'O,2X4X1.8X3.8',
    'P,2',
    'P,0X4',
    'P,2X2',
    'P,2X13',
    'P,2X3.5',
    'P,2X3X0X1.5',
    'P,2X3X0X1',
    'P,4X4X0X2.5X2.5',
    'Missing',
  ])('拒绝非法模板和参数 %s', (call) => {
    expect(() => parse('%ADD10' + call + '*%')).toThrow(ParseError);
  });
});

describe('Gerber §4.5 AM 与 AD', () => {
  it('§4.5.4 按优先级、左结合及括号求值，参数和局部变量在每次调用时独立', () => {
    const { apertures } = parse(
      '%AM_Math1*\n0 $1, $2 任意注释*\n$3=8-6/2x2+($1+1)x2*\n$4=-(-$3+2)/2*\n' +
        '1,1,$4,+$1,-($2+1),-15*\n1,0,$3/8,$99,1/4*%\n%ADD10_Math1,2X3*%\n%ADD11_Math1*%',
    );
    expect(apertures.get(10)).toMatchObject({
      kind: 'macro',
      name: '_Math1',
      primitives: [
        {
          kind: 'circle',
          exposure: true,
          diameter: 3_000_000,
          center: { x: 2_000_000, y: -4_000_000 },
          rotation: -15,
        },
        {
          kind: 'circle',
          exposure: false,
          diameter: 1_000_000,
          center: { x: 0, y: 250_000 },
          rotation: 0,
        },
      ],
    });
    expect(apertures.get(11)).toMatchObject({
      primitives: [
        { diameter: 1_000_000, center: { x: 0, y: -1_000_000 } },
        { diameter: 500_000, center: { x: 0, y: 250_000 } },
      ],
    });
  });

  it('§4.5.1.4–8 图元按原顺序保留曝光、局部点和绕宏原点的旋转角', () => {
    const result = parse(
      '%AMShapes*20,1,.25,1,-2,-1,2,90*21,0,2,4,3,-1,45*' +
        '4,1,3,0,0,1,0,0,1,0,0,-30*5,0,3,1,2,4,15*7,-2,1,3,0,.5,30*%' +
        '%ADD10Shapes*%',
    );
    expect(result.apertures.get(10)).toMatchObject({
      primitives: [
        {
          kind: 'vector',
          exposure: true,
          width: 250_000,
          start: { x: 1_000_000, y: -2_000_000 },
          end: { x: -1_000_000, y: 2_000_000 },
          rotation: 90,
        },
        {
          kind: 'center',
          exposure: false,
          width: 2_000_000,
          height: 4_000_000,
          center: { x: 3_000_000, y: -1_000_000 },
          rotation: 45,
        },
        {
          kind: 'outline',
          exposure: true,
          points: [
            { x: 0, y: 0 },
            { x: 1_000_000, y: 0 },
            { x: 0, y: 1_000_000 },
            { x: 0, y: 0 },
          ],
          rotation: -30,
        },
        {
          kind: 'polygon',
          exposure: false,
          vertices: 3,
          center: { x: 1_000_000, y: 2_000_000 },
          diameter: 4_000_000,
          rotation: 15,
        },
        {
          kind: 'thermal',
          exposure: true,
          center: { x: -2_000_000, y: 1_000_000 },
          outerDiameter: 3_000_000,
          innerDiameter: 0,
          gap: 500_000,
          rotation: 30,
        },
      ],
    });
  });

  it('宏轮廓的相同端点允许十进制计算产生的浮点尾差', () => {
    const result = parse('%AMA*4,1,3,.3,0,1,1,.1,2,.1+.2,0,0*%%ADD10A*%');
    const aperture = result.apertures.get(10);
    if (aperture?.kind !== 'macro') return expect.fail('缺少宏光圈');
    const outline = aperture.primitives[0];
    if (outline?.kind !== 'outline') return expect.fail('缺少宏轮廓');
    expect(outline.points.at(-1)).toEqual(outline.points[0]);
  });

  it('§4.5.4 在文件单位下求表达式，最后按图元参数含义做长度换算', () => {
    const result = parse('%AMInch*5,1,$1x2,$1/4,0,$1/2,$1x10*%%ADD10Inch,2*%', {}, 'IN');
    expect(result.apertures.get(10)).toMatchObject({
      primitives: [
        {
          kind: 'polygon',
          vertices: 4,
          center: { x: 12_700_000, y: 0 },
          diameter: 25_400_000,
          rotation: 20,
        },
      ],
    });
  });

  it('§8.2.4–6 旧式 2、22 与 6 在定义处告警，左下角按原始坐标转中心', () => {
    const result = parse(
      '%AMLegacy*2,1,1,2,3,4,5,6*22,0,4,2,-1,-1,90*6,1,2,8,.5,.25,3,.125,10,45*%' +
        '%ADD10Legacy*%%ADD11Legacy*%',
    );
    expect(result.apertures.get(10)).toMatchObject({
      primitives: [
        {
          kind: 'vector',
          exposure: true,
          width: 1_000_000,
          start: { x: 2_000_000, y: 3_000_000 },
          end: { x: 4_000_000, y: 5_000_000 },
          rotation: 6,
        },
        {
          kind: 'center',
          exposure: false,
          width: 4_000_000,
          height: 2_000_000,
          center: { x: 1_000_000, y: 0 },
          rotation: 90,
        },
        {
          kind: 'moire',
          exposure: true,
          center: { x: 1_000_000, y: 2_000_000 },
          outerDiameter: 8_000_000,
          ringThickness: 500_000,
          gap: 250_000,
          maxRings: 3,
          crosshairThickness: 125_000,
          crosshairLength: 10_000_000,
          rotation: 45,
        },
      ],
    });
    expect(result.warnings).toMatchObject(
      ['2', '22', '6'].map((code) => ({ code: 'GERBER_MACRO_LEGACY_' + code, line: 3, count: 1 })),
    );
  });

  it.each([
    '%AMBad.Name*0 text*%',
    '%AMC*1,1,1,0,0*%',
    '%AMA*0 a*%%AMA*0 b*%',
    '%AMA*%',
    '%AMA*88,1*%',
    '%AMA*1,1,2,3*%',
    '%AMA*4,1,2,0,0,1,0,0,0,0*%',
    '%AMA*$0=1*%',
    '%AMA*$1=1*$1=1*%',
    '%AMA*$1=1*%%ADD10A,2*%',
    '%AMA*$1+1*%',
    '%AMA*$1=$2147483648*%',
    '%AMA*1,1,.,0,0*%',
    '%AMA*$1=1/0*%%ADD10A*%',
    '%AMA*$1=1+*%',
    '%AMA*$1=()*%',
    '%AMA*$1=(2*%',
    '%AMA*$1=2)*%',
    '%AMA*$1=2X3*%',
    '%AMA*$1=1$2*%',
    '%AMA*$1=1/2/0*%%ADD10A*%',
    '%AMA*1,2,1,0,0*%%ADD10A*%',
    '%AMA*1,1,-1,0,0*%%ADD10A*%',
    '%AMA*4,1,4,0,0,1,0,0,1,0,0,0*%%ADD10A*%',
    '%AMA*4,1,3,0,0,1,0,0,1,0,2,0*%%ADD10A*%',
    '%AMA*4,1,3,0,0,1,0,0,0,0,0,0*%%ADD10A*%',
    '%AMA*4,1,3,0,0,1,0,2,0,0,0,0*%%ADD10A*%',
    '%AMA*4,1,3,0,0,.1+.2,.6,.3,.6,0,0,0*%%ADD10A*%',
    '%AMA*5,1,2,0,0,1,0*%%ADD10A*%',
    '%AMA*7,0,0,1,1,.1,0*%%ADD10A*%',
    '%AMA*7,0,0,1,0,.5,0*%%ADD10A*%',
    '%AMA*6,0,0,1,.1,.1,2.5,1,1,0*%%ADD10A*%',
  ])('拒绝非法宏 %s', (body) => {
    expect(() => parse(body)).toThrow(ParseError);
  });

  it('区分定义阶段的语法错误与 AD 才能确定的求值错误，定位至命令起始行', () => {
    for (const [expr, code, line] of [
      ['(1+', 'MACRO_EXPRESSION', 3],
      ['1/$1', 'MACRO_DIVISION', 6],
    ] as const) {
      expect(() => parse('%AMBad*\n1,1,' + expr + ',0,0*\n%\n%ADD10Bad,0*%')).toThrow(
        expect.objectContaining({
          code: 'GERBER_' + code,
          file,
          line,
        }),
      );
    }
  });

  it('嵌套上限和累计求值上限可配置，深嵌套和长表达式均不依赖递归', () => {
    const wrap = (expression: string) => '%AMCalc*1,1,' + expression + ',0,0*%%ADD10Calc*%';
    expect(() => parse(wrap('((1))'), { maxMacroDepth: 1 })).toThrow(ParseError);
    expect(parse(wrap('((1))'), { maxMacroDepth: 2 }).apertures.size).toBe(1);
    expect(() => parse(wrap('('.repeat(25000) + '1' + ')'.repeat(25000)))).toThrow(ParseError);
    expect(parse(wrap('1+'.repeat(25000) + '1')).apertures.get(10)).toMatchObject({
      primitives: [{ diameter: 25_001_000_000 }],
    });
    expect(() => parse(wrap('1') + '%ADD11Calc*%', { maxMacroTokens: 12 })).toThrow(ParseError);
  });
});
