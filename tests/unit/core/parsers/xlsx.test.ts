import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { ParseError, parseBom, parsePickAndPlace, readTable, readXlsx } from '@zeroscrap/core';

const file = '没有依赖扩展名.csv';
const workbook = 'dir/book.xml';
const bookRels = 'dir/_rels/book.xml.rels';
const worksheet = 'data/parts.xml';
const strings = 'dir/text.xml';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const packageNs = 'http://schemas.openxmlformats.org/package/2006';

function sheetData(rows: string) {
  return '<worksheet xmlns="' + main + '"><sheetData>' + rows + '</sheetData></worksheet>';
}

function fixture(rows: string, shared?: string): Record<string, string> {
  // 故意不用默认路径；关系中包含绝对和相对路径、非 r 前缀。
  return {
    '[Content_Types].xml':
      '<Types xmlns="' +
      packageNs +
      '/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      packageNs +
      '/relationships"><Relationship Id="root" Type="' +
      rel +
      '/officeDocument" Target="/dir/book.xml"/></Relationships>',
    [workbook]:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="' +
      main +
      '" xmlns:q="' +
      rel +
      '"><sheets><sheet name="主表&amp;一" sheetId="9" q:id="data"/></sheets></workbook>',
    [bookRels]:
      '<Relationships xmlns="' +
      packageNs +
      '/relationships"><Relationship Id="data" Type="' +
      rel +
      '/worksheet" Target="../data/parts.xml"/>' +
      (shared === undefined
        ? ''
        : '<Relationship Id="s" Type="' + rel + '/sharedStrings" Target="text.xml"/>') +
      '</Relationships>',
    [worksheet]: sheetData(rows),
    ...(shared === undefined
      ? {}
      : { [strings]: '<sst xmlns="' + main + '">' + shared + '</sst>' }),
  };
}

function pack(parts: Record<string, string>) {
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])),
  );
}

function expectError(run: () => unknown, code: string, line = 1) {
  try {
    run();
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    expect(error).toMatchObject({ code, file, line });
    expect(error.reason).toMatch(/\p{Script=Han}/u);
    return;
  }
  expect.fail('应抛出 ' + code);
}

const singleRow = '<row><c><v>123</v></c></row>';
const partsHeader =
  '<row r="4"><c t="inlineStr"><is><t>Quantity</t></is></c><c r="C4" t="inlineStr"><is><t>Designator</t></is></c></row>';

describe('工作簿与单元格取值', () => {
  it('按行列地址保留空缺，忽略拼音，拼合富文本并解码实体、CDATA 和 Xstring', () => {
    const sst =
      '<si><r><rPr><b/></rPr><t xml:space="preserve"> 10</t></r><r><t>k&#x3A9;</t></r><rPh sb="0" eb="1"><t>音</t></rPh></si><si><t/></si>';
    const parts = fixture(
      '<row r="3"><c r="B3" t="s"><v>0</v></c><c r="D3" t="inlineStr"><is><r><t><![CDATA[<a>]]></t></r><r><t>&amp;lt;&#33;_x000D_</t></r></is></c></row>' +
        '<row/><row r="100"><c t="s"><v>1</v></c></row>' +
        '<row><c r="AA301" t="inlineStr"><is><t>&lt;&gt;&quot;&apos;&amp;_x005F_x0041_</t></is></c></row>' +
        '<row><c t="str"><v>下一行</v></c></row>',
      sst,
    );
    expect(readTable(pack(parts), file)).toEqual({
      format: 'xlsx',
      sheetName: '主表&一',
      warnings: [],
      rows: [
        { line: 3, cells: ['', ' 10kΩ', '', '<a>&lt;!\r'] },
        { line: 301, cells: [...Array<string>(26).fill(''), '<>"\'&_x0041_'] },
        { line: 302, cells: ['下一行'] },
      ],
    });
  });

  it('保留数字原文，仅取公式缓存，区分布尔和空单元格，并支持带前缀的 XML', () => {
    const parts = fixture(singleRow);
    parts[worksheet] =
      '<!--前言--><x:worksheet xmlns:x="' +
      main +
      '"><x:sheetData><x:row r="7">' +
      '<x:c><x:v>-1.23E+02</x:v></x:c><x:c t="b"><x:v>0</x:v></x:c><x:c/>' +
      '<x:c t="n"><x:f>1+1</x:f><x:v>3</x:v></x:c><x:c t="str"><x:f/><x:v> 汽&amp;电 </x:v></x:c>' +
      '<x:c t="b"><x:f>1=0</x:f><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>';
    expect(readXlsx(pack(parts), file).rows).toEqual([
      { line: 7, cells: ['-1.23E+02', 'FALSE', '', '3', ' 汽&电 ', 'TRUE'] },
    ]);
  });

  it('按工作簿顺序跳过隐藏表，选择第一张可见表，警告随 BOM 返回', () => {
    const parts = fixture(
      partsHeader + '<row r="90"><c><v>1</v></c><c r="C90" t="str"><v>R5</v></c></row>',
    );
    parts[workbook] = parts[workbook]!.replace(
      '<sheets>',
      '<sheets><sheet name="隐藏" sheetId="1" state="hidden" q:id="h"/>',
    ).replace('</sheets>', '<sheet name="备份" sheetId="2" state="visible" q:id="b"/></sheets>');
    parts[bookRels] = parts[bookRels]!.replace(
      '</Relationships>',
      '<Relationship Id="h" Type="' +
        rel +
        '/worksheet" Target="h.xml"/><Relationship Id="b" Type="' +
        rel +
        '/worksheet" Target="b.xml"/></Relationships>',
    );
    parts['dir/h.xml'] = parts['dir/b.xml'] = sheetData(singleRow);
    const result = parseBom(pack(parts), file);
    expect(result).toMatchObject({
      format: 'xlsx',
      sheetName: '主表&一',
      header: ['Quantity', '', 'Designator'],
      records: [{ line: 90, quantity: 1, designators: ['R5'] }],
    });
    expect(result.warnings).toEqual([expect.stringMatching(/3 张工作表.*主表&一/)]);
  });

  it('xlsx 表头与值出错时定位工作表行号', () => {
    expectError(() => parsePickAndPlace(pack(fixture(partsHeader)), file), 'MISSING_COLUMN', 4);
    const body = '<row r="1000"><c><v>-1</v></c><c r="C1000" t="str"><v>R5</v></c></row>';
    expectError(() => parseBom(pack(fixture(partsHeader + body)), file), 'INVALID_QUANTITY', 1000);
  });

  it('无后缀数字坐标仍需显式单位，角度和 SMD 可取自公式缓存与布尔值', () => {
    const header = ['Ref.', 'PosX', 'PosY', 'Side', 'Rot', 'SMD']
      .map((name) => '<c t="inlineStr"><is><t>' + name + '</t></is></c>')
      .join('');
    const rows =
      '<row>' +
      header +
      '</row><row r="6"><c t="str"><v>D3</v></c>' +
      '<c><v>.25</v></c><c><v>-3E-1</v></c><c t="str"><v>B.Cu</v></c>' +
      '<c><f>-45*2</f><v>-90</v></c><c t="b"><v>0</v></c></row>';
    const bytes = pack(fixture(rows));
    expectError(() => parsePickAndPlace(bytes, file), 'MISSING_UNIT', 6);
    expect(parsePickAndPlace(bytes, file, { unit: 'in' }).records).toMatchObject([
      {
        line: 6,
        designator: 'D3',
        midXNm: 6350000,
        midYNm: -7620000,
        layer: 'B',
        rotation: 270,
        smd: false,
      },
    ]);
  });
});

describe('工作簿中的错误均带文件名和行号', () => {
  it('拒绝 OLE、加密 ZIP、损坏的 ZIP 和超过解压上限的工作簿', () => {
    const ole = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    expectError(() => readTable(ole, file), 'UNSUPPORTED_WORKBOOK');
    const bytes = pack(fixture(singleRow));
    expectError(() => parseBom(bytes, file, { maxUncompressedBytes: 1 }), 'XLSX_TOO_LARGE');
    expectError(() => readTable(bytes.subarray(0, -2), file), 'XLSX_INVALID_ZIP');
    bytes[6] = 1;
    expectError(() => readTable(bytes, file), 'XLSX_ENCRYPTED');
  });

  it.each(['[Content_Types].xml', '_rels/.rels', workbook, bookRels, worksheet, strings])(
    '缺少部件 %s',
    (path) => {
      const parts = fixture(singleRow, '<si><t>X</t></si>');
      delete parts[path];
      expectError(() => readTable(pack(parts), file), 'XLSX_MISSING_PART');
    },
  );

  it.each(['../../escape', '/../../escape', 'https://example.invalid/x', '//external'])(
    '拒绝越界或外部关系 %s',
    (path) => {
      const parts = fixture(singleRow);
      parts[bookRels] = parts[bookRels]!.replace('../data/parts.xml', path);
      expectError(() => readTable(pack(parts), file), 'XLSX_INVALID_RELATIONSHIP');
    },
  );

  it('隐藏表、不可识别的可见状态和空工作表', () => {
    const parts = fixture('<row/>');
    expectError(() => readXlsx(pack(parts), file), 'EMPTY_TABLE');
    parts[workbook] = parts[workbook]!.replace('<sheet name', '<sheet state="veryHidden" name');
    expectError(() => readXlsx(pack(parts), file), 'XLSX_NO_VISIBLE_SHEET');
    parts[workbook] = parts[workbook].replace('veryHidden', 'other');
    expectError(() => readXlsx(pack(parts), file), 'XLSX_INVALID_SHEET');
  });

  it.each([
    ['<c t="s"><v>1</v></c>', 'XLSX_STRING_INDEX'],
    ['<c t="s"><v>-1</v></c>', 'XLSX_STRING_INDEX'],
    ['<c t="s"><v>0.2</v></c>', 'XLSX_STRING_INDEX'],
    ['<c t="b"><v>2</v></c>', 'XLSX_INVALID_CELL'],
    ['<c><v>2a</v></c>', 'XLSX_INVALID_CELL'],
    ['<c><f>1+2</f></c>', 'XLSX_NO_CACHED_VALUE'],
    ['<c><f>1+2</f><f>2+1</f><v>3</v></c>', 'XLSX_INVALID_CELL'],
    ['<c>123</c>', 'XLSX_INVALID_CELL'],
    ['<c t="e"><v>#N/A</v></c>', 'XLSX_INVALID_CELL'],
    ['<c t="unknown"/>', 'XLSX_INVALID_CELL'],
    ['<c r="XFE8"/>', 'XLSX_INVALID_CELL'],
    ['<c r="A9"/>', 'XLSX_INVALID_CELL'],
    ['<c r="A8"/><c r="A8"/>', 'XLSX_INVALID_CELL'],
    ['<c t="inlineStr"><is><r/></is></c>', 'XLSX_INVALID_XML'],
    ['<c t="inlineStr"><is><r><t>A</t><t>B</t></r></is></c>', 'XLSX_INVALID_XML'],
    ['<c><v>1</v></d>', 'XLSX_INVALID_XML'],
    ['<c t="str"><v>&invalid;</v></c>', 'XLSX_INVALID_XML'],
    ['<c t="str"><v>&#xD800;</v></c>', 'XLSX_INVALID_XML'],
    ['<c t="str" t="n"/>', 'XLSX_INVALID_XML'],
    ['<c t="str"><v>raw &</v></c>', 'XLSX_INVALID_XML'],
  ])('第 8 行 %s', (cell, code) => {
    const parts = fixture('<row r="8">' + cell + '</row>', '<si><t>A</t></si>');
    expectError(() => readTable(pack(parts), file), code, 8);
  });

  it('未声明共享字符串表时，定位到首次引用它的行', () => {
    const parts = fixture('<row r="12"><c t="s"><v>0</v></c></row>');
    expectError(() => readTable(pack(parts), file), 'XLSX_MISSING_PART', 12);
  });

  it('拒绝重复或越界行号', () => {
    expectError(
      () => readTable(pack(fixture('<row r="7"/><row r="7"/>')), file),
      'XLSX_INVALID_ROW',
      7,
    );
    expectError(
      () => readTable(pack(fixture('<row r="1048577"/>')), file),
      'XLSX_INVALID_ROW',
      1048577,
    );
  });

  it.each(['<!DOCTYPE workbook>', '<worksheet/>', '<!--未闭合', '<!ENTITY x "x">'])(
    '拒绝非法 XML 或声明 %s',
    (prefix) => {
      const parts = fixture(singleRow);
      parts[worksheet] = prefix + parts[worksheet]!;
      expectError(() => readTable(pack(parts), file), 'XLSX_INVALID_XML');
    },
  );
});
