import { ParseError } from '../errors.ts';

export interface XmlElement {
  /** 元素按本地名读取，属性保留前缀（例如 r:id）。 */
  name: string;
  attrs: Map<string, string>;
  children: XmlElement[];
  text: string;
}

// XML 1.0「Character and Entity References」「Predefined Entities」。一次替换，
// 禁止二次展开（&amp;lt; 表示字面量 &lt;），不解析 DTD 或外部实体。
const entities = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function unescapeXml(text: string, fail: (reason: string) => never): string {
  return text.replace(/&(?:(#x[\da-fA-F]+|#\d+|[a-z]+);)?/g, (_, key: string | undefined) => {
    if (!key) return fail('实体引用不完整');
    if (!key.startsWith('#')) return entities.get(key) ?? fail('未知的实体引用');
    const n = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    // XML 1.0「Characters」的 Char 产生式。
    if (
      n === 9 ||
      n === 10 ||
      n === 13 ||
      (n >= 32 && n <= 0xd7ff) ||
      (n >= 0xe000 && n <= 0xfffd) ||
      (n >= 0x10000 && n <= 0x10ffff)
    ) {
      return String.fromCodePoint(n);
    }
    return fail('字符引用越界');
  });
}

/**
 * 仅实现 SpreadsheetML / OPC 所需的 XML 1.0 子集。不依赖 DOM。
 * 到达指定父元素时逐个交付其直接子树，尤其不在内存中保留整张工作表的 XML 树。
 */
export function readXmlChildren(
  bytes: Uint8Array,
  file: string,
  part: string,
  parentPath: string,
  visit: (child: XmlElement, line: number) => void,
): void {
  let line = 1;
  function fail(reason: string): never {
    throw new ParseError({ code: 'XLSX_INVALID_XML', file, line, reason: part + '：' + reason });
  }

  // XML 1.0「Character Encoding in Entities」「End-of-Line Handling」。
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    return fail('XML 不是有效的 UTF-8');
  }
  let pos = 0;
  function take(pattern: RegExp): string | undefined {
    pattern.lastIndex = pos;
    const result = pattern.exec(xml);
    if (!result) return undefined;
    pos = pattern.lastIndex;
    return result[0];
  }
  function space() {
    return take(/[ \t\n]+/y);
  }
  function name() {
    return take(/(?:[A-Za-z_][\w.-]*:)?[A-Za-z_][\w.-]*/y) ?? fail('元素名或属性名无效');
  }
  function checkChars(value: string): string {
    if (/[^\t\n\u0020-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)) fail('含非法 XML 字符');
    return value;
  }
  // XML 1.0「Comments」。不接受注释内部的双连字符。
  function comment(): boolean {
    if (!xml.startsWith('<!--', pos)) return false;
    const end = xml.indexOf('--', pos + 4);
    if (end < 0 || xml[end + 2] !== '>') fail('注释格式错误');
    checkChars(xml.slice(pos + 4, end));
    pos = end + 3;
    return true;
  }

  let found = false;
  let previousRow = 0;
  let inferRow = false;
  let retained = 0;
  // XML 1.0「Start-Tags, End-Tags, and Empty-Element Tags」「Element Content」。
  function element(path: string, depth: number, collect: boolean): XmlElement {
    if (depth > 64) fail('XML 嵌套过深');
    if (collect && ++retained > 200_000) {
      throw new ParseError({
        code: 'XLSX_TOO_LARGE',
        file,
        line,
        reason: part + '：单个 XML 子树超过 20 万个元素',
      });
    }
    if (xml[pos++] !== '<') fail('缺少元素起始标记');
    const tag = name();
    const local = tag.slice(tag.indexOf(':') + 1);
    const current = path ? path + '/' + local : local;
    const attrs = new Map<string, string>();
    while (space() && xml[pos] !== '/' && xml[pos] !== '>') {
      const key = name();
      if (attrs.has(key)) fail('属性重复');
      if (!take(/[ \n\t]*=[ \n\t]*/y)) fail('属性缺少等号');
      const raw = take(/"[^"<]*"|'[^'<]*'/y) ?? fail('属性值格式错误');
      attrs.set(key, unescapeXml(checkChars(raw.slice(1, -1)).replace(/[\n\t]/g, ' '), fail));
    }
    // ECMA-376 Part 1「row (Row)」「c (Cell)」：缺 r 时用首格地址，仍缺才按顺序递增。
    if (current === 'worksheet/sheetData/row') {
      const row = attrs.get('r');
      inferRow = row === undefined;
      const index = row === undefined ? previousRow + 1 : Number(row);
      line = Number.isSafeInteger(index) && index > 0 ? index : previousRow + 1;
      previousRow = line;
    } else if (inferRow && current === 'worksheet/sheetData/row/c') {
      inferRow = false;
      const index = Number(/^[A-Z]{1,3}([1-9]\d*)$/.exec(attrs.get('r') ?? '')?.[1]);
      if (Number.isSafeInteger(index)) previousRow = line = index;
    }
    const deliver = current === parentPath;
    if (deliver) {
      if (found) fail('重复的 ' + parentPath);
      found = true;
    }
    const node: XmlElement = { name: local, attrs, children: [], text: '' };
    if (take(/\/>/y)) return node;
    if (xml[pos++] !== '>') fail('开始标记未闭合');
    while (pos < xml.length) {
      if (xml.startsWith('</', pos)) {
        pos += 2;
        if (name() !== tag) fail('结束标记与 ' + tag + ' 不匹配');
        space();
        if (xml[pos++] !== '>') fail('结束标记未闭合');
        if (deliver && node.text.trim()) fail(parentPath + ' 中含意外的文本');
        return node;
      }
      if (comment()) continue;
      // XML 1.0「CDATA Sections」「Character Data and Markup」。
      if (xml.startsWith('<![CDATA[', pos)) {
        const end = xml.indexOf(']]>', pos + 9);
        if (end < 0) fail('CDATA 未闭合');
        node.text += checkChars(xml.slice(pos + 9, end));
        pos = end + 3;
      } else if (xml[pos] === '<') {
        // 仅构造即将交付的子树；样式、扩展信息等非目标分支只校验 XML 结构。
        if (deliver) retained = 0;
        const child = element(current, depth + 1, deliver || collect);
        if (deliver) visit(child, line);
        else if (collect) node.children.push(child);
      } else {
        const data = take(/[^<]+/y) ?? fail('字符数据无效');
        if (data.includes(']]>')) fail('字符数据含非法 CDATA 结束标记');
        node.text += unescapeXml(checkChars(data), fail);
      }
    }
    return fail(tag + ' 未闭合');
  }

  // XML 1.0「Prolog and Document Type Declaration」「Well-Formed XML Documents」。
  if (
    xml.startsWith('<?xml') &&
    !take(
      /<\?xml\s+version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])utf-8\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*\?>/iy,
    )
  ) {
    fail('不支持的 XML 声明');
  }
  do {
    space();
  } while (comment());
  if (xml.startsWith('<!', pos)) fail('不支持 DTD 或实体声明');
  element('', 0, false);
  do {
    space();
  } while (comment());
  if (pos !== xml.length) fail('根元素后还有内容');
  if (!found) fail('缺少 ' + parentPath);
}
