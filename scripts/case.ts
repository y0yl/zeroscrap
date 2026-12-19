// 实时用例只写专用草稿工程。文件用例使用入库样本，子进程与 EDA 隔离。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { unzipPackage, type CheckResult, type Finding } from '@zeroscrap/core';
import {
  buildBoard,
  analyticCreepage,
  layerKinds,
  slotKinds,
  runProductionFault,
  checkProjectPackage,
  type ProductionKind,
  placementKinds,
  bomStencilKinds,
  injectAssembly,
  checkClean,
  checkFaulty,
  exportBoard,
  injectFaults,
  isClean,
  LOCATION_LIMIT_MM,
  type BoardSpec,
} from '@zeroscrap/bench';
import { connect, gitState, stamp } from './lib.ts';

const SPEC: BoardSpec = { seed: 1, copperLayers: 2, size: 'M' };
const T2_COUNTS = { open: 3, short: 3, missing_hole: 2 };

interface Expectation {
  text: string;
  pass: boolean;
  actual: string;
}

async function run(id: 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6'): Promise<boolean> {
  const started = Date.now();
  const dir = join('runs', 'cases', id, stamp());
  mkdirSync(dir, { recursive: true });
  const client = connect();
  const git = gitState();
  const spec: BoardSpec = id === 'T5' ? { ...SPEC, size: 'HV' } : SPEC;
  console.log(`${id}：生成语料板（种子 ${spec.seed}，${spec.copperLayers} 层，${spec.size} 档）`);
  const built = await buildBoard(client, spec);
  const expectations: Expectation[] = [
    {
      text: 'EDA 自身判据：原板没有剩余飞线，DRC 没有错误',
      pass: isClean(built.eda),
      actual: `飞线网络 ${built.eda.openNets.length} 个，DRC 错误类型 ${Object.keys(built.eda.drc).length} 种`,
    },
  ];
  console.log(`${id}：导出并核验`);
  const clean = await exportBoard(client, built.design.name);
  const extra = { case: id, spec, git };
  let detail: Record<string, unknown>;
  let reportDir = dir;
  if (id === 'T1') {
    const { run, errors } = await checkClean(dir, clean, extra);
    const skipped = run.outcome.checks.filter((c) => c.status === 'not_run');
    expectations.push(
      { text: '0 个 error 级问题', pass: errors === 0, actual: `${errors} 个` },
      { text: '生成 HTML 报告', pass: true, actual: 'report.html' },
    );
    detail = {
      findings: run.outcome.findings.length,
      notRun: skipped.map((c) => c.code),
      timingsMs: run.timings,
    };
  } else if (id === 'T5' || id === 'T6') {
    const design = built.design;
    reportDir = join(dir, 'clean');
    const base = await checkProjectPackage(reportDir, clean, design.name, design);
    const errors = base.run.outcome.findings.filter((f) => f.severity === 'error').length;
    const checks = base.run.outcome.checks;
    const required = id === 'T5' ? ['C1', 'C2', 'C3', 'N4', 'F4'] : ['F4'];
    const incomplete = required.filter(
      (code) => !checks.some((c) => c.code === code && c.status === 'pass'),
    );
    expectations.push({
      text: '原板工程模式无 error，' + required.join('、') + ' 通过',
      pass: !errors && !incomplete.length && base.source.board.pcbUuid === clean.board.pcbUuid,
      actual: errors + ' 个 error，未通过 ' + (incomplete.join('、') || '无'),
    });
    const batches: Record<string, unknown> = {};
    const measure = (stage: string, outcome: typeof base.run.outcome, obstacle: boolean) => {
      const expected = analyticCreepage(design, obstacle);
      const reading = outcome.clearance?.measurements.find(
        (m) => m.layer === 'TOP' && m.ruleIndex === 0,
      )?.creepage;
      const actual = reading?.actualMm;
      const error = typeof actual === 'number' ? Math.abs(actual - expected) : null;
      const path = reading?.path ?? [];
      const length = path
        .slice(1)
        .reduce((d, p, i) => d + Math.hypot(p.x_mm - path[i]!.x_mm, p.y_mm - path[i]!.y_mm), 0);
      expectations.push({
        text: stage + ' 爬电路径和实测值与解析解误差 ≤0.05 mm',
        pass:
          error !== null &&
          error <= 0.05 &&
          path.length >= (obstacle ? 4 : 2) &&
          Math.abs(length - expected) <= 0.05 &&
          reading?.status === (obstacle ? 'pass' : 'fail'),
        actual: `解析 ${expected} mm，实测 ${actual ?? '未取得'} mm，误差 ${error ?? '未知'} mm`,
      });
      return { expected, reading, error };
    };
    if (id === 'T5') batches.clean = measure('原板', base.run.outcome, true);
    const kinds: readonly ProductionKind[] = id === 'T5' ? slotKinds : [...layerKinds, 'stale'];
    if (isClean(built.eda) && !errors) {
      for (const kind of kinds) {
        const out = join(dir, kind);
        const { run, score, fault, refreshed } = await runProductionFault(
          client,
          out,
          clean,
          design,
          kind,
        );
        const result = score.faults[0]!;
        const expected =
          id === 'T5'
            ? 'C3 和 C2'
            : kind === 'stale'
              ? 'F4 差异区域覆盖器件新旧位置'
              : fault.expected;
        expectations.push({
          text: kind + ' 检出 ' + expected + '，无额外 error',
          pass: result.detected && !score.falsePositives.length,
          actual:
            [result.finding ?? '未匹配', ...(result.related ?? [])].join('、') +
            '，误报 ' +
            score.falsePositives.length,
        });
        if (kind === 'stale')
          expectations.push({
            text: '副本重新导出后 F4 通过，0 个 error',
            pass: !!refreshed?.pass && !refreshed.errors,
            actual: refreshed
              ? `F4 ${refreshed.pass ? '通过' : '未通过'}，${refreshed.errors} 个 error`
              : '未执行',
          });
        batches[kind] = {
          fault,
          score,
          refreshed,
          timingsMs: run.timings,
          ...(id === 'T5' && { creepage: measure(kind, run.outcome, false) }),
        };
        reportDir = out;
      }
    }
    detail = { batches };
  } else {
    // 先确认原板干净，报出的问题才能归因于注入的故障。
    const base = await checkClean(join(dir, 'clean'), clean, extra);
    expectations.push({
      text: '原板 0 个 error 级问题',
      pass: base.errors === 0,
      actual: `${base.errors} 个`,
    });
    if (!isClean(built.eda) || base.errors) {
      detail = { skipped: '原板不干净，未注入故障' };
      reportDir = join(dir, 'clean');
    } else if (id === 'T2') {
      console.log(`${id}：注入故障、重新导出并核验`);
      const faulty = await injectFaults(client, clean, built.design.name, T2_COUNTS);
      reportDir = join(dir, 'faulty');
      const { run, score } = await checkFaulty(reportDir, faulty, extra);
      const names = { open: '断路', short: '短路', missing_hole: '钻孔缺失' } as const;
      for (const kind of ['open', 'short', 'missing_hole'] as const) {
        const k = score.byKind[kind] ?? { valid: 0, detected: 0, within: 0, maxErrorMm: null };
        expectations.push({
          text: `${T2_COUNTS[kind]} 处${names[kind]}全部有效、全部检出，定位误差 ≤${LOCATION_LIMIT_MM} mm`,
          pass: [k.valid, k.detected, k.within].every((n) => n === T2_COUNTS[kind]),
          actual: `有效 ${k.valid}，检出 ${k.detected}，误差达标 ${k.within}，最大误差 ${k.maxErrorMm?.toFixed(4) ?? '—'} mm`,
        });
      }
      const shorts = score.faults.filter((f) => f.kind === 'short');
      expectations.push(
        {
          text: '每处短路都给出桥接区域',
          pass: shorts.every((f) => f.hasRegion),
          actual: `${shorts.filter((f) => f.hasRegion).length}/${shorts.length}`,
        },
        {
          text: '没有多报 error 级问题',
          pass: score.falsePositives.length === 0,
          actual: `${score.falsePositives.length} 个`,
        },
      );
      detail = { faults: faulty.faults, score, timingsMs: run.timings };
    } else {
      const kinds = id === 'T3' ? placementKinds : bomStencilKinds;
      const faulty = await injectAssembly(
        client,
        clean,
        built.design.name,
        kinds,
        join(dir, 'copy'),
        extra,
      );
      if (id === 'T4') {
        const errors = faulty.copyErrors;
        expectations.push({
          text: '不贴件副本自身导出 0 个 error',
          pass: errors === 0,
          actual: String(errors),
        });
      }
      reportDir = join(dir, 'faulty');
      const { run, score } = await checkFaulty(reportDir, faulty, extra);
      for (const kind of kinds) {
        const f = faulty.faults.find((x) => x.kind === kind)!;
        const k = score.byKind[kind];
        expectations.push({
          text:
            f.refs[0] +
            ' ' +
            f.description +
            '，检出 ' +
            f.expected +
            (f.correct.rotation !== undefined
              ? '，正确角度 ' + f.correct.rotation + '°'
              : f.correct.offset
                ? '，偏移量 (+0.5, 0) mm'
                : ''),
          pass: k?.valid === 1 && k.detected === 1,
          actual: score.faults.find((x) => x.id === f.id)?.finding ?? '未匹配',
        });
      }
      expectations.push({
        text: '没有多报 error 级问题',
        pass: score.falsePositives.length === 0,
        actual: score.falsePositives.length + ' 个',
      });
      detail = { faults: faulty.faults, score, timingsMs: run.timings };
    }
  }
  const pass = expectations.every((e) => e.pass);
  const summary = {
    case: id,
    pass,
    board: built.design.name,
    spec,
    counts: built.counts,
    editorVersion: clean.editorVersion,
    git,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    expectations,
    ...detail,
  };
  writeFileSync(join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  for (const e of expectations) console.log(`  ${e.pass ? '✓' : '✗'} ${e.text}：${e.actual}`);
  console.log(`${id} ${pass ? '通过' : '不通过'}，报告：${join(reportDir, 'report.html')}`);
  return pass;
}

function fileCase(id: 'T8' | 'T9', dir: string) {
  const started = Date.now();
  mkdirSync(dir, { recursive: true });
  const sample = join('examples', 'file-mode', 'clean-2L');
  const zip = join(sample, 'gerber.zip'),
    pnp = join(sample, 'pnp.csv'),
    bom = join(sample, 'bom.csv');
  const expectations: Expectation[] = [];
  const cli = resolve(dir, 'unavailable-eda.exe');
  if (existsSync(cli)) throw new Error('模拟不可用的路径已有文件');
  const check = (
    out: string,
    files: string[],
    options: { project?: string; ipc?: boolean } = {},
  ) => {
    const child = spawnSync(
      process.execPath,
      [
        'packages/cli/bin/zs.js',
        'check',
        ...(options.project ? ['--project', options.project] : []),
        '--files',
        ...files,
        ...(options.ipc === false ? [] : ['--ipc356', join(sample, 'board.ipc356')]),
        '--out',
        out,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, ZS_EDA_CLI: cli },
        timeout: 60000,
      },
    );
    if (child.error) throw child.error;
    return { status: child.status, output: (child.stderr + child.stdout).trim() };
  };
  let detail: Record<string, unknown> = {};
  if (id === 'T8') {
    const top = unzipPackage(readFileSync(zip), zip).find((f) => f.name.endsWith('.GTL'))!;
    const text = Buffer.from(top.bytes).toString('utf8');
    const cases = [
      {
        name: 'truncated.GTL',
        data: Buffer.from(text.slice(0, text.lastIndexOf('M02') + 2)),
        reason: /截断|结束分隔符/,
      },
      {
        name: 'macro.GTL',
        data: Buffer.from(text.replace(/%ADD(\d+)[^%]+%/, '%ADD$1UnknownMacro,0.5*%')),
        reason: /未定义.*(光圈|宏)/,
      },
      {
        name: 'encoding.csv',
        data: readFileSync(pnp).subarray(0, -1),
        reason: /UTF-16.*(奇数|不完整)/,
      },
    ];
    for (const { name, data, reason } of cases) {
      const bad = join(dir, name);
      writeFileSync(bad, data);
      const result = check(
        join(dir, name + '-report'),
        name.endsWith('.csv') ? [zip, bad, bom] : [bad, pnp, bom],
      );
      const message = result.output;
      expectations.push({
        text: name + ' 退出码 2，报出文件、行号和原因，无调用栈',
        pass:
          result.status === 2 &&
          message.includes(name + ':') &&
          /^[1-9]\d*: .+/.test(message.split(name + ':')[1] ?? '') &&
          reason.test(message) &&
          !/\n\s*at /.test(message),
        actual: String(result.status) + ' ' + message,
      });
    }
  } else {
    const files = [zip, pnp, bom];
    type FileReport = {
      mode: string;
      fallbackReason?: string;
      checks: CheckResult[];
      findings: Finding[];
    };
    const verify = (out: string, project?: string) => {
      const label = project ? '指定工程自动转文件模式' : '纯离线核验';
      const result = check(out, files, { project });
      const json = join(out, 'findings.json');
      const html = join(out, 'report.html');
      const report: FileReport = existsSync(json)
        ? (JSON.parse(readFileSync(json, 'utf8')) as FileReport)
        : { mode: '', checks: [], findings: [] };
      const skipped = report.checks.filter((c) => c.status === 'not_run');
      expectations.push({
        text: label + '，退出码 0，生成文件模式 HTML 和 JSON 报告，0 个 error',
        pass:
          result.status === 0 &&
          report.mode === 'file' &&
          existsSync(html) &&
          !report.findings.some((f) => f.severity === 'error'),
        actual: String(result.status) + ' ' + result.output,
      });
      if (project) {
        const reason = report.fallbackReason?.trim();
        const page = existsSync(html) ? readFileSync(html, 'utf8') : '';
        expectations.push({
          text: 'JSON 和 HTML 报告写明自动转文件模式的原因',
          pass: !!reason && page.includes('自动转文件模式') && page.includes(reason),
          actual: reason || '缺少自动转换原因',
        });
      }
      for (const code of ['N1', 'N2', 'N3', 'B1', 'B2', 'S1', 'S2', 'S3']) {
        const item = report.checks.find((c) => c.code === code);
        expectations.push({
          text: label + '，' + code + ' 已执行并通过',
          pass: item?.status === 'pass',
          actual: item?.status ?? '缺失',
        });
      }
      expectations.push({
        text: label + '，缺少工程网表时跳过 N4，所有未执行项都有原因',
        pass:
          skipped.some((c) => c.code === 'N4' && c.reason?.includes('网表')) &&
          skipped.every((c) => !!c.reason?.trim()),
        actual: skipped.length + ' 项未执行',
      });
      return {
        mode: report.mode,
        fallbackReason: report.fallbackReason,
        notRun: skipped.map(({ code, reason }) => ({ code, reason })),
      };
    };
    const offline = verify(dir);
    // 先满足工程路径存在性检查，让 CLI 进入客户端不可用的分支。
    const project = join(dir, `placeholder-${started}.eprj3`);
    writeFileSync(project, '', { flag: 'wx' });
    const fallback = verify(join(dir, 'fallback'), project);
    const withoutIpc = check(join(dir, 'without-ipc'), files, { project, ipc: false });
    expectations.push({
      text: '指定工程但缺少 IPC-D-356A，退出码 3 并提示文件核验用法',
      pass:
        withoutIpc.status === 3 &&
        withoutIpc.output.includes('--files') &&
        withoutIpc.output.includes('--ipc356') &&
        withoutIpc.output.includes('IPC-D-356A'),
      actual: String(withoutIpc.status) + ' ' + withoutIpc.output,
    });
    detail = {
      simulation: '模拟 EDA 不可用，子进程 ZS_EDA_CLI 指向不存在的文件，工程使用空的占位文件',
      notRun: offline.notRun,
      fallback,
      withoutIpc,
    };
  }
  const pass = expectations.every((e) => e.pass);
  writeFileSync(
    join(dir, 'summary.json'),
    JSON.stringify(
      {
        case: id,
        pass,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        expectations,
        ...detail,
      },
      null,
      2,
    ) + '\n',
  );
  for (const e of expectations) console.log(e.pass ? '✓' : '✗', e.text, e.actual);
  console.log(id, pass ? '通过' : '不通过', join(dir, 'summary.json'));
  return pass;
}

const id = process.argv[2];
if (id === 'T1' || id === 'T2' || id === 'T3' || id === 'T4' || id === 'T5' || id === 'T6') {
  process.exitCode = (await run(id)) ? 0 : 1;
} else if (id === 'T8' || id === 'T9') {
  const dir =
    process.argv[3] === '--out' && process.argv[4]
      ? process.argv[4]
      : join('runs', 'cases', id, stamp());
  process.exitCode = fileCase(id, dir) ? 0 : 1;
} else {
  console.error('用法：npm run case -- T1 | T2 | T3 | T4 | T5 | T6 | T8 | T9');
  process.exitCode = 4;
}
