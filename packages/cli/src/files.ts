import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';

import {
  classifyFile,
  decodeText,
  loadPackage,
  parseBom,
  parseIpcD356,
  parsePickAndPlace,
  ParseError,
  unzipPackage,
  type CheckInput,
  type PackageFile,
} from '@zeroscrap/core';

export function fingerprint({ name, bytes }: PackageFile) {
  return { name, sha256: createHash('sha256').update(bytes).digest('hex') };
}
export type InputHash = ReturnType<typeof fingerprint>;
export interface Attachment {
  name: string;
  kind: 'ipc356' | 'extra';
}

export function attachmentNote({ name, kind }: Attachment) {
  return kind === 'ipc356'
    ? '未使用附带的 IPC-D-356A 网表：' + name
    : '未核验附带说明或飞针数据：' + name;
}

export interface ProductionFiles extends Pick<CheckInput, 'pickAndPlace' | 'bom'> {
  layers: PackageFile[];
  inputs: InputHash[];
  attachments: Attachment[];
}

/** 缺层错误属于整包，用实际输入名定位。 */
export function parseLayers(production: ProductionFiles) {
  try {
    return loadPackage(production.layers);
  } catch (error) {
    if (error instanceof ParseError && error.code === 'MISSING_LAYER')
      return reject(production.inputs.map((f) => f.name).join('、'), error.reason);
    throw error;
  }
}

function reject(file: string, reason: string, line?: number): never {
  throw new ParseError({ file, line, code: 'INVALID_INPUT', reason });
}

async function read<T>(path: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    return reject(basename(path), '无法读取输入，' + (error as NodeJS.ErrnoException).code);
  }
}

export async function readInput(path: string): Promise<PackageFile> {
  return { name: basename(path), bytes: await read(path, () => readFile(path)) };
}

async function* expand(path: string, ipc?: string): AsyncGenerator<PackageFile> {
  const info = await read(path, () => stat(path));
  if (info.isFile()) {
    yield await readInput(path);
    return;
  }
  if (!info.isDirectory()) return reject(path, '需要文件或目录');
  const children = await read(path, () => readdir(path, { withFileTypes: true }));
  for (const child of children) {
    const full = join(path, child.name);
    if (ipc && relative(ipc, full) === '') continue;
    if (child.isSymbolicLink()) reject(child.name, '输入目录中不支持符号链接');
    yield* expand(full, ipc);
  }
}

function attempt<T>(parse: () => T) {
  try {
    return parse();
  } catch (error) {
    if (error instanceof ParseError) return error;
    throw error;
  }
}

// IPC-D-356A 的 UNITS 和定长测试点须通过完整解析。自动识别还要求 999 独占末行。
function isIpcAttachment({ bytes, name }: PackageFile) {
  const ipc = attempt(() => parseIpcD356(bytes, name));
  if (ipc instanceof ParseError || !ipc.testPoints.length || !ipc.endLine) return false;
  // 核心解析器对 999 之后的数据仅给出警告，不能据此跳过混有表格的文件。
  if (!ipc.warnings.length) return true;
  const lines = decodeText(bytes, name)
    .text.trimEnd()
    .split(/\r\n?|\n/);
  return lines.length === ipc.endLine && lines.at(-1) === '999';
}

// 复用两套表头别名，保留已识别表格的行级错误。
function assembly({ name, bytes }: PackageFile) {
  const pnp = attempt(() => parsePickAndPlace(bytes, name));
  const bom = attempt(() => parseBom(bytes, name));
  if (!(pnp instanceof ParseError)) {
    if (!(bom instanceof ParseError))
      return reject(name, '表头同时符合坐标和 BOM，无法确定文件类型', 1);
    return { pickAndPlace: pnp };
  }
  if (!(bom instanceof ParseError)) return { bom };
  if (pnp.code !== 'MISSING_COLUMN') throw pnp;
  if (bom.code !== 'MISSING_COLUMN') throw bom;
  return reject(
    name,
    '无法识别坐标或 BOM，坐标' + pnp.reason + '，BOM ' + bom.reason.split('，')[0],
    pnp.line,
  );
}

// Gerber 命令或 XNC 文件头不含表头。其余输入先检查表格特征，即使扩展名与层名相同。
function tableHeader(bytes: Uint8Array) {
  const first = new TextDecoder()
    .decode(bytes.subarray(0, 4096))
    .trimStart()
    .split(/[\r\n]/, 1)[0]!;
  return !/^(?:%|G0?4|M48|;)/i.test(first) && /[\t,;|]/.test(first);
}

export async function readProduction(
  paths: readonly string[],
  ipc?: string,
): Promise<ProductionFiles> {
  const result: ProductionFiles = { layers: [], inputs: [], attachments: [] };
  const seen = new Map<string, string>();
  function unique(key: string, name: string, label: string) {
    const first = seen.get(key);
    if (first) reject(name, label + '重复，另一份是 ' + first);
    seen.set(key, name);
  }
  function add(file: PackageFile, member = false) {
    const { name, bytes } = file;
    // PKWARE APPNOTE，工作簿直接交给带大小限制和校验的表格解析器。
    const zip =
      bytes[0] === 80 &&
      bytes[1] === 75 &&
      ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));
    if (
      zip &&
      !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes('[Content_Types].xml')
    ) {
      if (member) reject(name, '不支持嵌套生产包');
      unique('archive', name, 'Gerber 压缩包');
      const files = unzipPackage(bytes, name);
      if (!files.some((f) => classifyFile(f.name).kind !== 'ignored'))
        reject(name, '压缩包中未识别到 Gerber 或钻孔文件');
      for (const f of files) add({ ...f, name: name + '/' + f.name }, true);
      return;
    }
    const role = classifyFile(name);
    const prefix = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart();
    if (!zip && (role.kind === 'ignored' || /^[CP]\s/.test(prefix)) && isIpcAttachment(file)) {
      result.attachments.push({ name, kind: 'ipc356' });
      return;
    }
    if (!zip && role.kind !== 'ignored' && !tableHeader(bytes)) {
      if (role.kind === 'drill') {
        unique('drill:' + basename(name).toLowerCase(), name, '钻孔文件');
        unique('bytes:' + fingerprint(file).sha256, name, '钻孔文件内容');
      }
      if (role.kind === 'other')
        unique('layer:' + extname(name).toUpperCase(), name, 'Gerber 图层');
      result.layers.push(file);
      return;
    }
    // 嘉立创EDA 随包附带两份说明数据，改名的装配表仍按内容识别。
    if (
      (basename(name) === 'FlyingProbeTesting.json' && /^\{\s*"lengthUnit"\s*:/.test(prefix)) ||
      (basename(name) === 'PCB下单必读.txt' && prefix.startsWith('如何进行PCB下单'))
    ) {
      result.attachments.push({ name, kind: 'extra' });
      return;
    }
    const table = assembly(file);
    if (table.bom) unique('bom', name, 'BOM');
    else unique('pnp', name, '坐标文件');
    Object.assign(result, table);
  }
  for (const path of paths) {
    if (ipc && relative(ipc, path) === '') continue;
    let count = 0;
    for await (const file of expand(path, ipc)) {
      count++;
      result.inputs.push(fingerprint(file));
      add(file);
    }
    if (!count) reject(path, '目录里没有生产文件');
  }
  return result;
}
