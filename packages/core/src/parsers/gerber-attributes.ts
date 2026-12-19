import { ParseError } from '../errors.ts';
import type { GerberAttribute, GerberFile } from '../model/gerber.ts';
import type { GerberContext } from './gerber-common.ts';

// §3.4.3–4 先拆分字段再解码，转义后的逗号、星号、百分号只是数据。
function unescapeString(ctx: GerberContext, text: string): string {
  return text.replace(/\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})?/g, (escape) => {
    const point = parseInt(escape.slice(2), 16);
    if (!Number.isInteger(point) || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
      ctx.fail('ESCAPE', '字符串中有非法 Unicode 转义');
    return String.fromCodePoint(point);
  });
}

// §5.1 快照只在字典变化后按需复制。同类对象共享快照，TD 不会改变已有对象。
class Domain {
  readonly entries = new Map<string, GerberAttribute>();
  cached?: GerberAttribute[];

  snapshot(ctx: GerberContext): readonly GerberAttribute[] {
    if (!this.cached) {
      ctx.consume('maxAttributeEntries', this.entries.size);
      this.cached = Array.from(this.entries.values());
    }
    return this.cached;
  }

  delete(name: string): void {
    if (!name) this.entries.clear();
    else this.entries.delete(name);
    this.cached = undefined;
  }
}

export class GerberAttributes {
  readonly log: GerberAttribute[] = [];
  readonly comments: GerberFile['comments'] = [];
  private readonly files = new Set<string>();
  readonly aperture = new Domain();
  readonly object = new Domain();

  // §4.1、§5.1.1 先保留原文。标准注释只有通过完整的属性校验才可进入字典。
  comment(ctx: GerberContext, text: string, invalidUtf8: boolean): void {
    const record = { line: ctx.line, text };
    this.comments.push(record);
    const attribute = /^ *#@! *(.*)$/s.exec(text)?.[1];
    const percent = text.includes('%');
    const invalidAttribute = '标准属性注释格式错误，已保留原文并忽略该属性';
    if (attribute !== undefined) {
      if (invalidUtf8 || percent || !/^T[FADO]/.test(attribute))
        return ctx.warn('COMMENT_ATTRIBUTE', invalidAttribute);
    } else {
      if (invalidUtf8) ctx.warn('COMMENT_UTF8', '注释中的非法 UTF-8 字节已用替换字符代替');
      if (percent) ctx.warn('COMMENT_PERCENT', '注释中含未转义的百分号，已按正文保留');
    }
    try {
      const decoded = unescapeString(ctx, text);
      if (attribute !== undefined) this.read(ctx, attribute, true);
      record.text = decoded;
    } catch (error) {
      // 只容忍注释正文的语法错误，不吞掉资源上限或其他解析错误。
      if (
        !(error instanceof ParseError) ||
        (error.code !== 'GERBER_ESCAPE' && error.code !== 'GERBER_ATTRIBUTE')
      )
        throw error;
      if (attribute !== undefined) ctx.warn('COMMENT_ATTRIBUTE', invalidAttribute);
      else ctx.warn('COMMENT_ESCAPE', '注释中含无效的反斜杠转义，已保留原文');
    }
  }

  read(ctx: GerberContext, body: string, fromComment = false): void {
    const command = body.slice(0, 2) as GerberAttribute['command'];
    const [name = '', ...values] = body.slice(2).split(',');
    // §3.4.5、§5.2–5.5 接受用户属性与以点开头的标准属性，不用属性值推断图像。
    if ((command !== 'TD' || name) && !/^\.?[_a-zA-Z$][_a-zA-Z0-9]*$/.test(name))
      ctx.fail('ATTRIBUTE', '属性名不符合命名规则');
    const fields = values.map((v) => unescapeString(ctx, v));
    const entry: GerberAttribute = {
      trusted: false,
      line: ctx.line,
      command,
      name,
      fields,
      fromComment,
    };
    if (this.files.has(name)) ctx.fail('ATTRIBUTE', '不能覆盖或删除文件属性');
    if (command === 'TD' && fields.length) ctx.fail('ATTRIBUTE', 'TD 不能指定属性值');
    if (
      command !== 'TD' &&
      ((command !== 'TA' && this.aperture.entries.has(name)) ||
        (command !== 'TO' && this.object.entries.has(name)))
    )
      ctx.fail('ATTRIBUTE', '同一属性名不能同时用于多个属性域');
    this.log.push(entry);
    if (command === 'TD') {
      // §5.5 无参数仅清除 TA、TO。
      this.aperture.delete(name);
      this.object.delete(name);
      return;
    }
    if (command === 'TF') {
      // §5.2
      this.files.add(name);
      return;
    }
    // §5.3–4、§8.4
    if (
      command === 'TA' &&
      name === '.AperFunction' &&
      ['Drawing', 'CutOut', 'Slot', 'Cavity'].includes(fields[0] ?? '')
    )
      ctx.warn('OLD_ATTRIBUTE', '使用了已弃用的 .AperFunction 属性值');
    const domain = command === 'TA' ? this.aperture : this.object;
    domain.entries.set(name, entry);
    domain.cached = undefined;
  }
}
