import { describe, expect, it } from 'vitest';

import { exportFailures, inspectExport, redactHome } from '../../../scripts/spike-eda.ts';

describe('公开运行记录', () => {
  const home = 'C:\\Users\\A.b+(1)';

  it.each([
    ['C:/Users/A.b+(1)/project', '%USERPROFILE%/project'],
    ['c:\\USERS\\a.B+(1)\\file', '%USERPROFILE%\\file'],
    ['C:\\\\Users\\\\A.b+(1)\\\\file', '%USERPROFILE%\\\\file'],
    ['C:\\Users/A.b+(1) 与 c:/users\\a.b+(1)', '%USERPROFILE% 与 %USERPROFILE%'],
    ['C:/Users/Axb+(1)', 'C:/Users/Axb+(1)'],
  ])('脱敏 %s', (input, output) => {
    expect(redactHome(input, home)).toBe(output);
  });

  it('嵌套转义后仍是有效 JSON，保留目录以外的内容', () => {
    const text = JSON.stringify({ error: JSON.stringify(`路径 ${home}\\log`), other: 42 });
    expect(redactHome(text, home)).toBe(
      JSON.stringify({ error: JSON.stringify('路径 %USERPROFILE%\\log'), other: 42 }),
    );
  });

  it.each(['utf8', 'utf16le'] as const)('含主目录的 %s 原始导出会报错且不被改写', (encoding) => {
    const bytes = Buffer.from(`\ufeff目录\t${home}\\foo\r\n`, encoding);
    const original = Buffer.from(bytes);
    expect(() => inspectExport('bomCsv', bytes, home)).toThrow(/bomCsv.*用户主目录/);
    expect(bytes).toEqual(original);
  });
});

describe('spike 导出成功判定', () => {
  const types = ['JLCEDA', 'EasyEDA', 'Allegro', 'PADS', 'Protel2', 'DISA', 'DSNET'];
  const skipped = ['pcbNetlist.EasyEDA', 'pcbNetlist.DSNET'].map((key) => ({
    key,
    reason: '超时',
  }));
  const files = [
    'gerber',
    'pnpCsv',
    'pnpXlsx',
    'bomCsv',
    'bomXlsx',
    'ipcD356a',
    'pcbNetlistFile',
    ...types.map((t) => `schNetlist.${t}`),
    ...['JLCEDA', 'Allegro', 'PADS', 'Protel2', 'DISA'].map((t) => `pcbNetlist.${t}`),
  ].map((key) => ({ key, bytes: 1 }));
  const data = {
    components: [{ pins: [{}] }],
    freePads: [{}],
    stackup: { layers: [{}] },
    polylines: [{ Layer: 11, Polygon: { polygonSource: ['R', 0, 800, 1400, 800, 0, 40] } }],
    fills: [
      {
        Layer: 12,
        FillMode: 0,
        ComplexPolygon: { polygonSource: ['R', 1050, 700, 60, 300, 0, 30] },
      },
    ],
  };

  it('默认跳过两种 PCB 网表时通过，复测时没有对应网表就失败', () => {
    expect(exportFailures(files, data, [], skipped)).toEqual([]);
    expect(exportFailures(files, data, [], [])).toEqual([
      '缺少或为空：pcbNetlist.EasyEDA',
      '缺少或为空：pcbNetlist.DSNET',
    ]);
  });

  it('列出缺少和空文件，不能把 PCB 的跳过项用于原理图', () => {
    const partial = files.filter((f) => f.key !== 'ipcD356a' && f.key !== 'schNetlist.DSNET');
    const emptyGerber = partial.map((f) => (f.key === 'gerber' ? { ...f, bytes: 0 } : f));
    expect(exportFailures(emptyGerber, data, [], skipped)).toEqual([
      '缺少或为空：gerber',
      '缺少或为空：ipcD356a',
      '缺少或为空：schNetlist.DSNET',
    ]);
  });

  it('其他层的折线和填充不能充当板框和挖槽', () => {
    const wrongLayers = {
      ...data,
      polylines: data.polylines.map((p) => ({ ...p, Layer: 3 })),
      fills: data.fills.map((f) => ({ ...f, Layer: 1 })),
    };
    expect(exportFailures(files, wrongLayers, [], skipped)).toEqual([
      expect.stringContaining('板框'),
      expect.stringContaining('挖槽'),
    ]);
  });

  it('产物齐全但出现非预期错误也失败', () => {
    const errors = [{ key: 'pcbPreview', message: '读取失败' }];
    expect(exportFailures(files, data, errors, skipped)).toEqual(['pcbPreview：读取失败']);
  });
});
