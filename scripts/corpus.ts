/**
 * 多种子语料验证：npm run corpus -- --seeds 1-6 --layers 2,4 --size S [--faults <类型列表>]
 * 逐块生成、导出、解析全部文件并核验。默认注入全部故障，类型用逗号分隔，none 只跑原板。
 * 汇总写到 runs/corpus/<时间>/，每块板的报告和导出文件在 large/ 下，不入库。
 * 某块板生成或核验失败时记下原因继续，失败也写进汇总。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  assemblyKinds,
  injectAssembly,
  buildBoard,
  checkClean,
  checkFaulty,
  createDesign,
  exportBoard,
  formatTraits,
  injectFaults,
  isClean,
  padAccuracy,
  parseEveryFile,
  type BoardSize,
  type BoardSpec,
  type BuiltBoard,
  type FileParse,
  type PadAccuracy,
  type Score,
} from '@zeroscrap/bench';
import { liveInput } from '@zeroscrap/eda';

import { connect, gitState, stamp } from './lib.ts';

const copperKinds = ['open', 'short', 'missing_hole'] as const;
const allKinds = [...copperKinds, ...assemblyKinds];
interface Batch {
  valid: number;
  score: Score;
  timingsMs: Record<string, number>;
  copyErrors?: number;
}

interface Row {
  board: string;
  spec: BoardSpec;
  ms: number;
  /** 生成、导出或核验中途报错的原因。 */
  failed?: string;
  built?: Omit<BuiltBoard, 'design'>;
  files?: FileParse[];
  pads?: PadAccuracy;
  traits?: Record<string, unknown>;
  clean?: { errors: number; warnings: number; infos: number; timingsMs: Record<string, number> };
  faulty?: Batch;
  assembly?: Batch;
  assemblyFailed?: string;
  faultyFailed?: string;
}

// 兼容不带值的 --faults。
const args = process.argv.slice(2);
const { values } = parseArgs({
  args: args.map((arg, i) =>
    arg === '--faults' && (!args[i + 1] || args[i + 1]!.startsWith('--')) ? '--faults=all' : arg,
  ),
  options: {
    seeds: { type: 'string', default: '1-6' },
    layers: { type: 'string', default: '2,4' },
    size: { type: 'string', default: 'S' },
    faults: { type: 'string', default: 'all' },
  },
});
const selected = new Set<string>(
  values.faults === 'all' ? allKinds : values.faults === 'none' ? [] : values.faults.split(','),
);
for (const kind of selected)
  if (!allKinds.some((k) => k === kind))
    throw new Error('未知故障 ' + kind + '，可选 ' + allKinds.join(','));
const copperCounts = {
  open: selected.has('open') ? 2 : 0,
  short: selected.has('short') ? 2 : 0,
  missing_hole: selected.has('missing_hole') ? 1 : 0,
};
const assembly = assemblyKinds.filter((k) => selected.has(k));
const seeds = values.seeds.split(',').flatMap((part) => {
  const [a, b = a] = part.split('-').map(Number);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a! < 1 || b! < a!)
    throw new Error(`种子范围无效：${part}`);
  return Array.from({ length: b! - a! + 1 }, (_, i) => a! + i);
});
const layers = values.layers.split(',').map((n) => {
  if (n !== '2' && n !== '4') throw new Error(`层数只支持 2 和 4：${n}`);
  return Number(n) as 2 | 4;
});
if (!['S', 'M', 'L'].includes(values.size)) throw new Error(`规格只支持 S、M、L：${values.size}`);
const size = values.size as BoardSize;

const client = connect();
const git = gitState();
const dir = join('runs', 'corpus', stamp());
mkdirSync(dir, { recursive: true });
const rows: Row[] = [];
let editorVersion = '';
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

for (const seed of seeds)
  for (const copperLayers of layers) {
    const spec: BoardSpec = { seed, copperLayers, size };
    const board = createDesign(spec).name;
    const started = Date.now();
    const row: Row = { board, spec, ms: 0 };
    rows.push(row);
    try {
      const { counts, eda } = await buildBoard(client, spec);
      row.built = { counts, eda };
      const source = await exportBoard(client, board);
      editorVersion = source.editorVersion;
      row.files = parseEveryFile(source);
      row.pads = padAccuracy(source, liveInput(source).reference);
      row.traits = formatTraits(source);
      const large = join(dir, 'large', board);
      const { run, errors } = await checkClean(large, source, { spec, git });
      const count = (s: string) => run.outcome.findings.filter((f) => f.severity === s).length;
      row.clean = {
        errors,
        warnings: count('warning'),
        infos: count('info'),
        timingsMs: run.timings,
      };
      if (!errors && isClean(eda) && copperKinds.some((k) => selected.has(k)))
        try {
          const faulty = await injectFaults(client, source, board, copperCounts);
          const result = await checkFaulty(join(large, 'faulty'), faulty, { spec, git });
          row.faulty = {
            valid: faulty.faults.filter((f) => f.valid).length,
            score: result.score,
            timingsMs: result.run.timings,
          };
        } catch (error) {
          row.faultyFailed = reason(error);
        }
      // 设计副本分开核验，避免铜层故障污染不贴件副本的干净基线。
      if (!errors && isClean(eda) && assembly.length)
        try {
          const faulty = await injectAssembly(
            client,
            source,
            board,
            assembly,
            join(large, 'copy'),
            { spec, git },
          );
          const result = await checkFaulty(join(large, 'assembly'), faulty, { spec, git });
          row.assembly = {
            valid: faulty.faults.filter((f) => f.valid).length,
            score: result.score,
            timingsMs: result.run.timings,
            copyErrors: faulty.copyErrors,
          };
        } catch (error) {
          row.assemblyFailed = reason(error);
        }
    } catch (error) {
      row.failed = reason(error);
    }
    row.ms = Date.now() - started;
    const batches = [row.faulty, row.assembly].filter((b): b is Batch => !!b);
    console.log(
      `${board}：${row.failed ? `失败，${row.failed}` : `EDA ${isClean(row.built!.eda) ? '干净' : `不干净 ${JSON.stringify(row.built!.eda)}`}，解析失败 ${row.files!.filter((x) => x.error).length}，error ${row.clean!.errors}`}` +
        batches
          .map(
            (f) =>
              `，故障 ${f.score.faults.filter((x) => x.valid && x.detected).length}/${f.valid}，误报 ${f.score.falsePositives.length}`,
          )
          .join('') +
        [row.faultyFailed, row.assemblyFailed]
          .filter(Boolean)
          .map((e) => '，注入失败：' + e)
          .join(''),
    );
    save();
  }

function save() {
  const done = rows.filter((r) => r.clean);
  const clean = done.filter((r) => isClean(r.built!.eda));
  const files = done.flatMap((r) => r.files!).filter((f) => f.parser !== 'none');
  const batches = rows.flatMap((r) => [r.faulty, r.assembly]).filter((b): b is Batch => !!b);
  const faults = batches.flatMap((b) => b.score.faults).filter((f) => f.valid);
  const total = {
    boards: rows.length,
    failed: rows.filter((r) => r.failed).length,
    edaClean: clean.length,
    /** EDA 判为干净、核验却报 error 的板子。 */
    cleanWithErrors: clean.filter((r) => r.clean!.errors).length,
    files: files.length,
    filesParsed: files.filter((f) => !f.error).length,
    padsCompared: done.reduce((n, r) => n + r.pads!.compared, 0),
    padsMissing: done.reduce((n, r) => n + r.pads!.missing.length, 0),
    maxPadErrorMm: Math.max(0, ...done.map((r) => r.pads!.maxErrorMm)),
    validFaults: faults.length,
    detected: faults.filter((f) => f.detected).length,
    within1mm: faults.filter((f) => f.errorMm !== null && f.errorMm <= 1).length,
    maxLocationErrorMm: Math.max(0, ...faults.map((f) => f.errorMm ?? 0)),
    injectionFailures: rows.filter((r) => r.faultyFailed || r.assemblyFailed).length,
    falsePositives: batches.reduce((n, b) => n + b.score.falsePositives.length, 0),
  };
  writeFileSync(
    join(dir, 'summary.json'),
    `${JSON.stringify({ editorVersion, git, seeds, layers, size, counts: selected.size ? { ...copperCounts, ...Object.fromEntries(assembly.map((k) => [k, 1])) } : null, total, boards: rows }, null, 2)}\n`,
  );
  return total;
}

const total = save();
console.log(JSON.stringify(total, null, 2));
console.log(`汇总：${join(dir, 'summary.json')}`);
process.exitCode =
  total.failed ||
  total.injectionFailures ||
  total.cleanWithErrors ||
  total.filesParsed < total.files
    ? 1
    : 0;
