import { describe, expect, it } from 'vitest';

import { ParseError, parseGerber, type GerberOptions } from '@zeroscrap/core';

const file = 'blocks.gbr';
const flash = 'X10Y20D03*';
const block = '%ABD20*%' + flash + '%AB*%';
const repeat = '%SRX2Y1I1J0*%';
const neutral = '%SRX1Y1I0J0*%';
const triangle = 'G36*X0Y0D02*G01*X100D01*X0Y100D01*Y0D01*G37*';

function parse(body: string, options?: GerberOptions, unit = 'MM') {
  const header = '%MO' + unit + '*%%FSLAX36Y36*%%ADD10C,.1*%D10*';
  return parseGerber(new TextEncoder().encode(header + '\n' + body + 'M02*'), file, options);
}

describe('Gerber §4.11 光圈块', () => {
  it('嵌套块两次翻转极性，外层镜像使内部旋转反向，子块可在块外选用', () => {
    const { objects, apertures } = parse(
      [
        '%ABD20*%%ABD21*%%LMY*%%LR30*%%LS.5*%',
        'X10Y5D03*%LPC*%X-10D03*%AB*%',
        // D21 继承 LPC。先镜像 X 再旋转 90°、放大 2 倍，局部位移为 (-2y,-2x)。
        'D21*%LMX*%%LR90*%%LS2*%X100Y200D03*%AB*%',
        'D20*%LMN*%%LR0*%%LS1*%X1000Y2000D03*',
        // 块闪光后当前点是调用位置，内部图形的终点不会泄漏到外部。
        '%LPD*%D21*X0D03*',
      ].join('\n'),
    );
    expect(apertures.get(20)).toMatchObject({
      kind: 'block',
      line: 2,
      objects: [{ polarity: 'clear' }, { polarity: 'dark' }],
    });
    const nested = {
      kind: 'flash',
      aperture: { id: 10 },
      line: 3,
      blockFlash: { id: 20, line: 5 },
      transform: { mirror: 'XY', rotation: 60, scale: 1 },
    };
    expect(objects).toMatchObject([
      { ...nested, polarity: 'dark', position: { x: 1090, y: 2180 } },
      { ...nested, polarity: 'clear', position: { x: 1090, y: 2220 } },
      { polarity: 'dark', position: { x: 10, y: 2005 } },
      { polarity: 'clear', position: { x: -10, y: 2005 } },
    ]);
  });

  it('镜像改变弧方向，块平移与缩放同时作用于圆心、线段和区域', () => {
    const { objects } = parse(
      '%ABD20*%G75*G03*X100Y0D02*X0Y100I-100J0D01*G01*X100Y0D01*' +
        triangle +
        '%AB*%D20*%LMX*%%LS2*%X1000Y500D03*',
    );
    const origin = { x: 1000, y: 500 },
      left = { x: 800, y: 500 },
      top = { x: 1000, y: 700 };
    expect(objects).toMatchObject([
      { kind: 'arc', start: left, end: top, center: origin, clockwise: true, fullCircle: false },
      { kind: 'draw', start: top, end: left },
      {
        kind: 'region',
        contours: [
          [
            { start: origin, end: left },
            { start: left, end: top },
            { start: top, end: origin },
          ],
        ],
      },
    ]);
  });

  it('AB 结束保留绘制模式、光圈及变换', () => {
    const { objects } = parse('%ABD20*%%ADD11C,.2*%D11*G01*%LS2*%%AB*%X0Y0D02*X1D01*');
    expect(objects).toMatchObject([
      { kind: 'draw', aperture: { id: 11 }, transform: { scale: 2 } },
    ]);
  });

  it('嵌套 AB 不会放大中间步骤的纳米舍入误差', () => {
    const { objects } = parse(
      '%ABD11*%X1Y2D03*%AB*%%ABD12*%D11*%LS.4*%X0Y0D03*%AB*%D12*%LS2.5*%X0Y0D03*',
    );
    expect(objects[0]).toMatchObject({ position: { x: 1, y: 2 }, transform: { scale: 1 } });
  });

  it('英寸块的局部点加上闪光位置后才换算整数纳米', () => {
    const { objects } = parse('%ABD11*%X1Y1D03*%AB*%D11*X1Y1D03*', undefined, 'IN');
    expect(objects[0]).toMatchObject({ position: { x: 51, y: 51 } });
  });

  it('块变换后圆弧或区域在纳米网格上退化时报错', () => {
    for (const shape of [triangle, 'G75*G02*X0Y0D02*I10J0D01*']) {
      expect(() => parse('%ABD20*%' + shape + '%AB*%D20*%LS.001*%X0Y0D03*')).toThrow(ParseError);
    }
  });
});

describe('Gerber §4.12、§8.3.4 步进重复', () => {
  it('按 Y 再 X 复制整个块，保持混合极性顺序、来源、结束状态及 SR 内的块定义', () => {
    const { objects, warnings } = parse(
      '%SRX2Y2I.01J.02*%' + block + '\nD20*X0Y0D03*%LPC*%Y1D03*%SR*%\nX9Y9D03*',
    );
    expect(warnings).toEqual([]);
    const positions = [
      [0, 0],
      [0, 20000],
      [10000, 0],
      [10000, 20000],
    ];
    expect(objects).toMatchObject([
      ...positions.flatMap(([x = 0, y = 0]) => [
        {
          position: { x: x + 10, y: y + 20 },
          polarity: 'dark',
          line: 2,
          blockFlash: { id: 20, line: 3 },
        },
        {
          position: { x: x + 10, y: y + 21 },
          polarity: 'clear',
          line: 2,
          blockFlash: { id: 20, line: 3 },
        },
      ]),
      { position: { x: 19, y: 29 }, polarity: 'clear' },
    ]);
  });

  it('英寸步距使用十进制值，乘以索引后才取整至纳米', () => {
    const { objects } = parse('%SRX3Y1I.000001J0*%X0Y0D03*X1D03*%SR*%', undefined, 'IN');
    expect(objects).toMatchObject([0, 25, 25, 51, 51, 76].map((x) => ({ position: { x, y: 0 } })));
  });

  it('旧式 SR 连续开启、1×1 结束与文件尾隐式结束均按顺序输出', () => {
    const { objects, warnings } = parse(
      repeat + 'X1Y0D03*%SRX1Y2I0J1*%X2Y0D03*' + neutral + 'X3Y0D03*' + repeat + 'X4Y0D03*',
    );
    expect(objects).toMatchObject(
      [
        [1, 0],
        [1000001, 0],
        [2, 0],
        [2, 1000000],
        [3, 0],
        [4, 0],
        [1000004, 0],
      ].map(([x, y]) => ({ position: { x, y } })),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.count).toBeGreaterThanOrEqual(3);
  });

  it('旧式文件头 1×1 默认值不影响后续 SR 开始处的当前点', () => {
    const { objects, warnings } = parse(neutral + 'X10Y20D02*' + repeat + 'X30D03*%SR*%');
    expect(objects).toMatchObject([
      { position: { x: 30, y: 20 } },
      { position: { x: 1000030, y: 20 } },
    ]);
    expect(warnings).toHaveLength(1);
  });

  it('兼容 MO 前的旧式默认值，明确闭合的 1×1 仍是合法 SR', () => {
    const text = neutral + '\n%MOMM*%%FSLAX36Y36*%M02*';
    expect(parseGerber(new TextEncoder().encode(text), file).warnings).toMatchObject([
      { code: 'GERBER_OLD_SR', count: 1, line: 1 },
    ]);
    expect(parse(neutral + flash + '%SR*%').warnings).toEqual([]);
  });
});

describe('Gerber 块语法及资源限制', () => {
  it.each([
    '%AB*%',
    '%ABD20*%',
    '%AB20*%',
    '%ABD9*%',
    '%ABD20*%D20*%AB*%',
    '%ABD20*%%ADD20C,1*%%AB*%',
    '%ABD20*%%ABD20*%%AB*%%AB*%',
    '%ABD20*%' + repeat + '%SR*%%AB*%',
    '%ABD20*%G71*%AB*%',
    repeat + 'G71*%SR*%',
    repeat + '%FSLAX36Y36*%%SR*%',
    block + 'Y2D03*',
    repeat + flash + '%SR*%Y2D03*',
    '%SR*%',
    '%SRX0Y1I0J0*%',
    '%SRX1Y1I-1J0*%',
    '%SRX1Y1I1*%',
    '%SRX2Y1I1J0*%X0Y0D03*%SR*%%SR*%',
    '%SRX2Y1I999999999999J0*%' + flash + '%SR*%',
  ])('拒绝 %s', (body) => {
    expect(() => parse(body)).toThrow(ParseError);
  });

  const repeatedRegion = repeat + triangle + '%SR*%';
  const blockRegion = '%ABD20*%' + triangle + '%AB*%D20*' + flash;
  it.each([
    ['重复数', '%SRX3Y4I0J0*%%SR*%', { maxRepeats: 11 }],
    ['定义嵌套', '%ABD20*%%ABD21*%%AB*%%AB*%', { maxBlockDepth: 1 }],
    ['引用链', block + '%ABD21*%D20*' + flash + '%AB*%', { maxBlockDepth: 1 }],
    ['AB 展开对象', block + 'D20*' + flash + 'D03*', { maxObjects: 2 }],
    ['SR 展开对象', repeat + flash + 'D03*%SR*%', { maxObjects: 3 }],
    ['AB 展开轮廓', blockRegion, { maxSegments: 5 }],
    ['SR 展开轮廓', repeatedRegion, { maxSegments: 5 }],
  ] as const)('%s 超限返回带行号的解析错误', (_, body, options) => {
    expect(() => parse(body, options)).toThrow(
      expect.objectContaining({ file, line: 2, code: 'GERBER_LIMIT' }),
    );
  });

  it('SR 原件仅计一次，AB 定义和展开各计一次', () => {
    const limits = { maxObjects: 2, maxSegments: 6, maxRepeats: 2, maxBlockDepth: 1 };
    expect(parse(repeatedRegion, limits).objects).toHaveLength(2);
    expect(parse(blockRegion, limits).objects).toHaveLength(1);
  });
});
