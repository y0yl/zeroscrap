/**
 * M0 EDA spike：一条命令跑通（npm run spike:eda）。需要已启动的嘉立创EDA专业版客户端。
 *
 * 1. doctor 确认 CLI 已连上编辑器；
 * 2. 打开专用草稿工程 ZeroScrap-Scratch（不存在时在 projects 下新建）；
 * 3. 建好或补齐 spike 板：原理图 4 个器件、3 个网络；PCB 板框、挖槽（MULTI 层填充）、非金属化孔、
 *    金属化槽孔、自动布线、底层 GND 覆铜（模板可重复运行，已有的不重复建）；
 * 4. 只读导出：Gerber、坐标、BOM、IPC-D-356A、PCB 与原理图网表，读器件、焊盘、挖槽、叠层；
 * 5. 实测 invoke 返回值边界及 20 MiB Blob 跨调用分块传输；
 * 6. 产物写到 runs/spike-eda/<时间戳>/，summary.json 记录大小、sha256、耗时；
 * 7. 关闭本脚本打开的会话（--destroy），不碰用户自己打开的窗口。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

import { BlobNotRetainedError, EdaClient, locateEdaCli, readBlobChunks } from '@zeroscrap/eda';
import type { EdaEnvelope, TemplateName } from '@zeroscrap/eda';

const SCRATCH = 'ZeroScrap-Scratch';

/** 原理图：器件按立创 C 编号取系统库；网络用引脚上的短导线命名。 */
const DESIGN = {
  parts: [
    { designator: 'H1', lcsc: 'C492401', x: 200, y: 300 },
    { designator: 'R1', lcsc: 'C25804', x: 400, y: 300 },
    { designator: 'LED1', lcsc: 'C2286', x: 600, y: 300 },
    { designator: 'C1', lcsc: 'C14663', x: 800, y: 300 },
  ],
  nets: {
    VCC: ['H1.1', 'R1.1', 'C1.1'],
    LED_A: ['R1.2', 'LED1.1'],
    GND: ['H1.2', 'LED1.2', 'C1.2'],
  },
};

/** PCB 版图，单位 mil，Y 向上。 */
const LAYOUT = {
  outline: { x: 0, y: 800, w: 1400, h: 800, r: 40 },
  placements: {
    H1: { x: 200, y: 400, rotation: 0 },
    R1: { x: 550, y: 550, rotation: 0 },
    LED1: { x: 850, y: 550, rotation: 0 },
    C1: { x: 550, y: 250, rotation: 0 },
  },
  slot: { x: 1050, y: 700, w: 60, h: 300, r: 30 },
  npth: { number: 'MH1', x: 1250, y: 150, d: 125 },
  platedSlot: {
    number: 'SL1',
    x: 1250,
    y: 600,
    padW: 80,
    padL: 160,
    holeW: 40,
    holeL: 120,
    net: 'GND',
  },
  pour: { net: 'GND', layer: 2, inset: 20 },
  routeTimeoutMs: 300_000,
};

/** ESYS_NetlistType 的取值（4.1.128 doc api）。 */
const NETLIST_TYPES = ['JLCEDA', 'EasyEDA', 'Allegro', 'PADS', 'Protel2', 'DISA', 'DSNET'];
const MIB = 1024 * 1024;

interface ExportedFile {
  name: string;
  type: string;
  size: number;
  base64: string;
}
interface ExportResult {
  editorVersion: string;
  project: { uuid: string; name: string; friendlyName: string };
  board: Record<string, unknown>;
  files: Record<string, ExportedFile | null>;
  pcbNetlists: Record<string, string | null>;
  schNetlists: Record<string, ExportedFile | null>;
  data: SpikeData;
  timings: Record<string, number>;
  errors: { key: string; message: string }[];
  skipped: { key: string; reason: string }[];
}
interface WrittenFile {
  key: string;
  path: string;
  originalName?: string;
  type?: string;
  bytes: number;
  sha256: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const safeName = (name: string): string =>
  redactHome(name)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '_') || '_';
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** 同时匹配普通路径、混合分隔符和嵌在 JSON 字符串中的转义路径。 */
export function redactHome(text: string, home = homedir()): string {
  const pattern = home
    .replace(/[\\/]+$/, '')
    .split(/[\\/]+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\\\/]+');
  return pattern ? text.replace(new RegExp(pattern, 'gi'), '%USERPROFILE%') : text;
}

function timestamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function unwrap<T>(env: EdaEnvelope<T>, what: string): T {
  if (!env.ok) throw new Error(`${what} 失败：${env.error.code} ${env.error.message}`);
  return env.value;
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  data: Buffer;
}

/** 读 zip 中央目录并解压各项（只支持 stored/deflate，够看 EDA 导出的 Gerber 包）。 */
function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是 zip：找不到中央目录结尾');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`zip 中央目录第 ${n + 1} 项损坏`);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressedSize);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`zip 项 ${name} 用了不支持的压缩方法 ${method}`);
    if (data.length !== size) throw new Error(`zip 项 ${name} 解压后长度不符`);
    entries.push({ name, method, compressedSize, size, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 原始文件只检查，不替换。Gerber 和 XLSX 还要在写入压缩包前检查内部文件。 */
export function inspectExport(key: string, buf: Buffer, home = homedir()): ZipEntry[] {
  function check(text: string): void {
    if (redactHome(text, home) !== text) {
      throw new Error(`${key} 原始导出含用户主目录，拒绝写入，请检查源文件`);
    }
  }
  function checkBytes(bytes: Buffer): void {
    check(bytes.toString('utf8'));
    // 坐标及 BOM 的 CSV 是 UTF-16LE。
    check(bytes.toString('utf16le'));
  }
  checkBytes(buf);
  if (key !== 'gerber' && !key.endsWith('Xlsx')) return [];
  const entries = readZip(buf);
  if (!entries.some((entry) => entry.size > 0)) throw new Error(`${key} 压缩包为空`);
  for (const entry of entries) {
    check(entry.name);
    checkBytes(entry.data);
  }
  return entries;
}

interface SpikeData {
  components?: { pins?: unknown[] }[] | null;
  freePads?: unknown[] | null;
  stackup?: { layers?: unknown[] } | null;
  polylines?: { Layer: number; Polygon?: { polygonSource?: unknown[] } }[] | null;
  fills?:
    { Layer: number; FillMode: number; ComplexPolygon?: { polygonSource?: unknown[] } }[] | null;
}

/** 以真正落盘的非空文件为准。图元按草稿板上的层和几何检查，其他层有图元也不能顶替。 */
export function exportFailures(
  files: Pick<WrittenFile, 'key' | 'bytes'>[],
  data: SpikeData,
  errors: ExportResult['errors'],
  skipped: ExportResult['skipped'],
): string[] {
  const failures = errors.map(({ key, message }) => `${key}：${message}`);
  const present = new Set(files.filter((f) => f.bytes > 0).map((f) => f.key));
  for (const key of [
    'gerber',
    'pnpCsv',
    'pnpXlsx',
    'bomCsv',
    'bomXlsx',
    'ipcD356a',
    'pcbNetlistFile',
  ]) {
    if (!present.has(key)) failures.push(`缺少或为空：${key}`);
  }
  for (const type of NETLIST_TYPES) {
    const pcb = `pcbNetlist.${type}`;
    const sch = `schNetlist.${type}`;
    if (!present.has(pcb) && !skipped.some((s) => s.key === pcb))
      failures.push(`缺少或为空：${pcb}`);
    if (!present.has(sch)) failures.push(`缺少或为空：${sch}`);
  }
  if (!data.components?.length) failures.push('缺少器件');
  if (!data.freePads?.length || !data.components?.every((c) => c.pins?.length)) {
    failures.push('缺少焊盘（自由焊盘或器件引脚）');
  }
  if (!data.stackup?.layers?.length) failures.push('缺少叠层');
  if (!data.polylines?.some((p) => p.Layer === 11 && p.Polygon?.polygonSource?.length)) {
    failures.push('缺少板框（第 11 层折线）');
  }
  if (
    !data.fills?.some(
      (f) => f.Layer === 12 && f.FillMode === 0 && f.ComplexPolygon?.polygonSource?.length,
    )
  ) {
    failures.push('缺少挖槽（第 12 层实心填充）');
  }
  return failures;
}

interface SizeRequest {
  length: number;
  chinese: number;
  quote: boolean;
}

/** 样本是固定的“中”前缀和“a”后缀。一个汉字可能变成多个 U+FFFD，
 * 所以通过剩余的“中”反推损坏的原始汉字数，不能把错位的后缀也算成损坏。 */
function checkChinese(value: string, { length, chinese }: SizeRequest) {
  let intactChinese = 0;
  let replacementCharacters = 0;
  let firstMismatchIndex0: number | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '中') intactChinese++;
    if (ch === '\uFFFD') replacementCharacters++;
    if (firstMismatchIndex0 === null && (i >= length || ch !== (i < chinese ? '中' : 'a'))) {
      firstMismatchIndex0 = i;
    }
  }
  if (firstMismatchIndex0 === null && value.length < length) firstMismatchIndex0 = value.length;
  return {
    corrupted: firstMismatchIndex0 !== null,
    damagedChinese: Math.max(0, chinese - intactChinese),
    replacementCharacters,
    firstMismatchIndex0,
  };
}

/** 原始通道仅以 RESULT_TOO_LARGE 判定超限。CLI 可能在分段输出时损坏汉字，另记内容统计。 */
export async function probeSize(
  invoke: (request: SizeRequest) => Promise<EdaEnvelope<string>>,
  hint = 8 * MIB,
) {
  const attempts: Record<string, unknown>[] = [];
  let ascii: { maxSuccessLength: number; minFailureLength: number } | undefined;
  let lastChineseSample: ReturnType<typeof checkChinese> | undefined;
  const test = async (length: number, chinese = 0, quote = false): Promise<boolean> => {
    const request = { length, chinese, quote };
    const utf8Bytes = length + 2 * chinese;
    const jsonUtf8Bytes = utf8Bytes + 2 + Number(quote);
    const start = Date.now();
    const env = await invoke(request);
    const value = env.ok && typeof env.value === 'string' ? env.value : undefined;
    const corruption = chinese && value !== undefined ? checkChinese(value, request) : undefined;
    attempts.push({
      ...request,
      utf8Bytes,
      jsonUtf8Bytes,
      ms: Date.now() - start,
      ok: env.ok,
      returnedLength: value?.length,
      corruption,
      error: env.ok ? undefined : env.error,
    });
    if (!env.ok && env.error.code === 'RESULT_TOO_LARGE') return false;
    unwrap(env, `size-probe(${length})`);
    if (value === undefined) throw new Error(`size-probe(${length}) 未返回字符串`);
    if (corruption) lastChineseSample = corruption;
    else if (value !== (quote ? '"' + 'a'.repeat(length - 1) : 'a'.repeat(length))) {
      throw new Error(`size-probe(${length}) 返回内容不符`);
    }
    return true;
  };

  try {
    // 从已知上限附近向两侧扩展，再二分。两端必须都实测，不能把错误消息里的数字当作成功长度。
    let low = 0;
    let high = Infinity;
    let n = hint;
    let step = 1;
    while (high - low > 1) {
      if (n < 1 || n > 16 * MIB) throw new Error('未在探针范围内找到返回值边界');
      if (await test(n)) low = n;
      else high = n;
      if (low && Number.isFinite(high)) n = Math.floor((low + high) / 2);
      else {
        n += low ? step : -step;
        step *= 2;
      }
    }
    if (!low) throw new Error('没有成功的 ASCII 样本');
    ascii = { maxSuccessLength: low, minFailureLength: high };
    // 同样的字符数和 UTF-8 字节数，多一个 JSON 转义字节。
    const countsJsonEscapes = !(await test(low, 0, true));
    // 固定中文前缀，只追加一个 ASCII 字节。先验证按字节计的边界，再验证按字符计的边界。
    const chinese = Math.floor(low / 3);
    const byBytes = low - 2 * chinese;
    if (!(await test(byBytes, chinese)))
      throw new Error('非 ASCII 样本在等字节数时已超限，计量方式未确定');
    const countChars = await test(byBytes + 1, chinese);
    if (countChars && (!(await test(low, chinese)) || (await test(high, chinese)))) {
      throw new Error('非 ASCII 样本与字节和字符边界均不符，计量方式未确定');
    }
    const max = countChars ? low : byBytes;
    const nonAscii = {
      chinese,
      maxSuccessLength: max,
      minFailureLength: max + 1,
      maxSuccessUtf8Bytes: max + 2 * chinese,
      minFailureUtf8Bytes: max + 2 * chinese + 1,
      corruption: lastChineseSample,
    };
    return {
      ok: true as const,
      ascii,
      nonAscii,
      unit: countChars ? 'characters' : 'utf8-bytes',
      countsJsonEscapes,
      attempts,
    };
  } catch (error) {
    return { ok: false as const, error: message(error), ascii, attempts };
  }
}

/** 正常模板通道必须逐字还原百万个汉字。只记录统计，不把样本写入 summary。 */
export async function probeWrappedChinese(
  invoke: (request: SizeRequest) => Promise<EdaEnvelope<string>>,
) {
  const request = { length: 1_000_000, chinese: 1_000_000, quote: false };
  const start = Date.now();
  try {
    const value = unwrap(await invoke(request), 'size-probe');
    if (typeof value !== 'string') throw new Error('size-probe 未返回字符串');
    const corruption = checkChinese(value, request);
    return {
      ...request,
      ms: Date.now() - start,
      returnedLength: value.length,
      corruption,
      ok: !corruption.corrupted,
      error: corruption.corrupted
        ? `内容不符，首处差异的零基下标为 ${corruption.firstMismatchIndex0}`
        : undefined,
    };
  } catch (error) {
    return { ...request, ms: Date.now() - start, ok: false, error: message(error) };
  }
}

/** Node 独立生成 xorshift32 序列，期望长度、种子和摘要均不取自编辑器。 */
export async function probeChunks(read: () => Promise<Buffer>) {
  const expectedBytes = 20 * MIB;
  const reference = Buffer.alloc(expectedBytes);
  let x = 0x12345678;
  for (let i = 0; i < expectedBytes; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    reference[i] = x & 0xff;
  }
  const expectedSha256 = sha256(reference);
  const expected = { expectedBytes, expectedSha256 };
  try {
    const actual = await read();
    const actualSha256 = sha256(actual);
    const ok = actual.length === expectedBytes && actualSha256 === expectedSha256;
    return {
      ...expected,
      retained: true,
      actualBytes: actual.length,
      actualSha256,
      ok,
      error: ok ? undefined : '20 MiB 分块传输长度或 sha256 不符',
    };
  } catch (error) {
    return {
      ...expected,
      ok: false,
      retained: error instanceof BlobNotRetainedError ? false : null,
      error: message(error),
    };
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { 'retry-pcb-netlists': { type: 'boolean' } } });
  const { found } = locateEdaCli();
  if (!found) throw new Error('找不到 lceda-pro / easyeda-pro');
  const client = new EdaClient(found.executable);
  const outDir = join('runs', 'spike-eda', timestamp());
  const written: WrittenFile[] = [];
  const failures: string[] = [];
  const save = async (
    key: string,
    rel: string,
    data: Buffer | string,
    meta: Pick<WrittenFile, 'originalName' | 'type'> = {},
  ): Promise<void> => {
    const path = join(outDir, rel);
    // 只有脚本生成的记录以字符串传入。所有导出物（包括 PCB 网表）均保留原始字节。
    if (typeof data === 'string') data = redactHome(data);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
    written.push({
      key,
      path: path.replace(/\\/g, '/'),
      bytes: Buffer.byteLength(data),
      sha256: sha256(data),
      ...meta,
    });
  };
  const summary: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    cli: found.executable,
  };
  const t0 = Date.now();
  const log = (msg: string): void =>
    console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${redactHome(msg)}`);

  // 1. 连接
  const doctor = unwrap(await client.doctor(), 'doctor');
  if (!doctor.connected) throw new Error('编辑器未运行（doctor.connected = false）');
  summary.doctor = doctor;
  log(`已连接编辑器 ${doctor.bridgeVersion ?? '?'}`);
  if (!(await mkdir(outDir, { recursive: true }))) throw new Error(`运行目录已存在：${outDir}`);

  const opened: string[] = [];
  const closedSessions: string[] = [];
  const invoke = async <T>(
    sessionId: string,
    template: TemplateName,
    args?: Record<string, unknown>,
    timeoutMs = 120_000,
  ): Promise<T> =>
    unwrap(await client.invokeTemplate<T>(sessionId, template, args, timeoutMs), template);

  try {
    summary.mode = unwrap(await client.modeQuery(), 'mode query');
    // 2. 草稿工程：先开一个空窗口查工程根目录，工程不存在时就在这个窗口里新建
    const bare = unwrap(await client.open(undefined, true), 'open（空窗口）');
    opened.push(bare.sessionId);
    const env = await invoke<{ projectsPaths: string[]; editorVersion: string }>(
      bare.sessionId,
      'spike/projects-paths',
    );
    const root = env.projectsPaths[0];
    if (!root) throw new Error('客户端没有工程根目录');
    const scratchPath = `${root.replace(/\\/g, '/')}/${SCRATCH}/${SCRATCH}.eprj3`;
    let session: string;
    if (existsSync(scratchPath)) {
      unwrap(await client.sessionClose(bare.sessionId), 'session close');
      closedSessions.push(bare.sessionId);
      opened.splice(opened.indexOf(bare.sessionId), 1);
      const s = unwrap(await client.open(scratchPath, true), `open ${scratchPath}`);
      opened.push(s.sessionId);
      session = s.sessionId;
      summary.scratch = { path: scratchPath, created: false };
    } else {
      summary.scratch = {
        path: scratchPath,
        created: true,
        result: await invoke(bare.sessionId, 'spike/create-scratch-project'),
      };
      session = bare.sessionId;
    }
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      const info = await invoke<{ friendlyName?: string } | null>(session, 'project-info');
      ready = info?.friendlyName === SCRATCH;
      if (!ready) await sleep(1000);
    }
    if (!ready) throw new Error('60 秒内没有在会话里打开草稿工程');
    log(`草稿工程已打开：${scratchPath}`);

    // 3. 建板（只写草稿工程；模板内也会核对工程名）
    const buildSch = await invoke<{ persisted: EdaEnvelope<unknown> }>(
      session,
      'spike/build-schematic',
      DESIGN,
      180_000,
    );
    const buildPcb = await invoke<{
      steps: {
        step: string;
        id?: string;
        saved?: boolean;
        status?: { state?: string; timedOut?: boolean };
      }[];
    }>(session, 'spike/build-pcb', LAYOUT, 420_000);
    await save('build', 'build.json', JSON.stringify({ buildSch, buildPcb }, null, 2));
    unwrap(buildSch.persisted, '原理图持久化');
    for (const step of buildPcb.steps) {
      if (['outline', 'slotFill', 'npth', 'platedSlot', 'pour'].includes(step.step) && !step.id) {
        failures.push(`PCB ${step.step} 未返回图元 ID`);
      }
      if (step.step === 'save' && !step.saved) failures.push('PCB 保存失败');
      if (
        step.step === 'autoRouting' &&
        (step.status?.timedOut || step.status?.state !== 'completed')
      ) {
        failures.push(
          `自动布线未完成：${step.status?.timedOut ? '超时' : (step.status?.state ?? '无状态')}`,
        );
      }
    }
    log('spike 板已建好或已补齐');

    // 工程开着时跑一次 zs doctor，留证据
    const zs = await promisify(execFile)(
      process.execPath,
      ['packages/cli/bin/zs.js', 'doctor', '--json'],
      {
        windowsHide: true,
      },
    ).catch((e: { stdout?: string; code?: number }) => ({
      stdout: e.stdout ?? '',
      code: e.code ?? 1,
    }));
    const zsDoctorExitCode = 'code' in zs ? zs.code : 0;
    summary.zsDoctorExitCode = zsDoctorExitCode;
    if (zsDoctorExitCode !== 0) failures.push(`zs doctor 退出码：${zsDoctorExitCode}`);
    if (zs.stdout.trim()) await save('zsDoctor', 'zs-doctor.json', zs.stdout);
    else failures.push('zs doctor 未返回 JSON');

    // 4. 只读导出
    const tExport = Date.now();
    const exp = await invoke<ExportResult>(
      session,
      'export-production',
      {
        netlistTypes: NETLIST_TYPES,
        retryPcbNetlists: values['retry-pcb-netlists'] ?? false,
        withPreview: true,
        stepTimeoutMs: 30_000,
      },
      600_000,
    );
    summary.exportWallMs = Date.now() - tExport;
    summary.export = {
      editorVersion: exp.editorVersion,
      project: exp.project,
      board: exp.board,
      timings: exp.timings,
      skipped: exp.skipped,
      errors: exp.errors,
    };
    for (const skip of exp.skipped) log(`跳过 ${skip.key}：${skip.reason}`);

    const saveExport = async (key: string, rel: string, file: ExportedFile | string) => {
      try {
        const buf =
          typeof file === 'string' ? Buffer.from(file) : Buffer.from(file.base64, 'base64');
        if (typeof file !== 'string' && buf.length !== file.size) throw new Error('导出长度不符');
        const entries = inspectExport(key, buf);
        const meta = typeof file === 'string' ? {} : { originalName: file.name, type: file.type };
        await save(key, rel, buf, meta);
        if (key === 'gerber') {
          summary.gerberEntries = entries.map(({ name, size, method }) => ({ name, size, method }));
          for (const e of entries) {
            await save(`gerber:${e.name}`, `files/gerber/${safeName(e.name)}`, e.data, {
              originalName: e.name,
            });
          }
        }
      } catch (error) {
        failures.push(`${key}：${message(error)}`);
      }
    };
    for (const [key, f] of Object.entries(exp.files)) {
      if (!f) continue;
      let name = safeName(f.name || key);
      if (key === 'gerber' && !name.endsWith('.zip')) name += '.zip';
      await saveExport(key, `files/${key}--${name}`, f);
    }
    for (const [type, text] of Object.entries(exp.pcbNetlists)) {
      if (text !== null) await saveExport(`pcbNetlist.${type}`, `netlists/pcb-${type}.txt`, text);
    }
    for (const [type, f] of Object.entries(exp.schNetlists)) {
      if (f)
        await saveExport(
          `schNetlist.${type}`,
          `netlists/sch-${type}--${safeName(f.name || type)}`,
          f,
        );
    }
    failures.push(...exportFailures(written, exp.data, exp.errors, exp.skipped));
    await save('data', 'data.json', JSON.stringify(exp.data, null, 2));
    log(`导出完成：${written.length} 个文件，模板报告 ${exp.errors.length} 个错误`);

    // 5. 原始通道测上限，正常通道验证汉字和跨 invoke 暂存。各探针独立记录结果。
    const size = await probeSize((request) =>
      client.invokeRawSizeProbe(session, { ...request }, 300_000),
    );
    summary.sizeProbe = size;
    if (size.ok) {
      log(
        `ASCII 最大成功 ${size.ascii.maxSuccessLength}，最小失败 ${size.ascii.minFailureLength}，计量 ${size.unit}，计入 JSON 转义 ${size.countsJsonEscapes}`,
      );
      const stats = size.nonAscii.corruption;
      if (stats?.corrupted) {
        log(
          `原始通道最大成功样本损坏 ${stats.damagedChinese} 个汉字，首处差异的零基下标为 ${stats.firstMismatchIndex0}`,
        );
      }
    } else failures.push(`返回值探针：${size.error}`);

    const wrapped = await probeWrappedChinese((request) =>
      client.invokeTemplate<string>(session, 'spike/size-probe', { ...request }, 300_000),
    );
    summary.wrappedProbe = wrapped;
    if (wrapped.ok) log('正常模板通道返回的 1,000,000 个汉字逐字一致');
    else failures.push(`正常模板通道汉字探针：${wrapped.error}`);

    const chunkBytes = 4 * MIB;
    const chunks = await probeChunks(() =>
      readBlobChunks(
        client,
        session,
        (key) => invoke<number>(session, 'spike/blob-probe', { key }),
        chunkBytes,
      ),
    );
    summary.chunkProbe = { chunkBytes, ...chunks };
    if (chunks.ok) log('20 MiB 分块传输长度和 sha256 一致，暂存已释放');
    else failures.push(`分块探针：${chunks.error}`);
  } catch (error) {
    failures.push(message(error));
  } finally {
    // 只关自己打开的会话。关闭失败也要写进 summary，不能覆盖先前的失败原因。
    for (const id of opened) {
      try {
        unwrap(await client.sessionClose(id), 'session close');
        closedSessions.push(id);
        log(`已关闭会话 ${id}`);
      } catch (error) {
        failures.push(`关闭会话 ${id}：${message(error)}`);
      }
    }
  }

  const ok = failures.length === 0;
  summary.ok = ok;
  summary.failures = failures;
  summary.closedSessions = closedSessions;
  summary.finishedAt = new Date().toISOString();
  summary.files = written;
  summary.excludedFromGit = written.filter((f) => f.path.endsWith('.zip')).map((f) => f.path);
  for (const reason of failures) console.error(redactHome(`失败：${reason}`));
  await writeFile(join(outDir, 'summary.json'), redactHome(JSON.stringify(summary, null, 2)), {
    flag: 'wx',
  });
  log(`ok=${ok}，产物：${outDir.replace(/\\/g, '/')}`);
  return ok ? 0 : 1;
}

if (import.meta.main) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(redactHome(message(error)));
      process.exitCode = 1;
    },
  );
}
