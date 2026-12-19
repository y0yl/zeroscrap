import { displayLayer, layerFiles } from '../check/package.ts';
import { plating, isCopper } from '../check/layers.ts';
import type { CheckOutcome } from '../check/run.ts';
import type { ClearanceMeasurement, DistanceReading } from '../check/clearance.ts';
import type { CheckStatus, Finding, Severity } from '../check/findings.ts';
import type { ProductionPackage } from '../check/package.ts';
import { renderDrills } from '../geometry/drills.ts';
import { renderLayer } from '../geometry/layer.ts';
import { mergeDrillFiles } from '../parsers/merge-drill-files.ts';
import { renderSvg } from '../render/svg.ts';

export interface ReportInput {
  /** 工程和板子的名字。 */
  title: string;
  /** 报告开头的说明项，例如工程、客户端版本、核验时间。 */
  meta: readonly (readonly [label: string, value: string])[];
  outcome: CheckOutcome;
  package: ProductionPackage;
}

const severityText: Record<Severity, string> = { error: '错误', warning: '警告', info: '提示' };
const statusText: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '不通过',
  not_run: '未执行',
};

function esc(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** 图只供查看，弦高放宽到 5 µm 以减小体积，核验用的几何不受影响。 */
const view = { toleranceNm: 5000 };

interface LayerView {
  name: string;
  file: string;
  svg: string;
  /** 板上坐标（mm）换算成图上百分比。 */
  place: (x: number, y: number) => { left: number; top: number };
}

function ruleLabel(m: ClearanceMeasurement) {
  return `#${m.ruleIndex + 1} ${m.between.join(' 与 ')}`;
}

function pathId(m: ClearanceMeasurement) {
  return `creepage-${m.ruleIndex}-${m.layer}`;
}

function pathMarks(layer: LayerView, result: CheckOutcome['clearance']) {
  if (!result) return '';
  return result.measurements
    .map((m) => {
      const start = m.creepage?.start;
      if (m.layer !== layer.name || !start) return '';
      const { left, top } = layer.place(start.x_mm, start.y_mm);
      return `<button class="pin route" data-id="${esc(pathId(m))}" title="${esc(ruleLabel(m))} 爬电路径起点" style="left:${left}%;top:${top}%"></button>`;
    })
    .join('');
}

function distanceTable(result: CheckOutcome['clearance']) {
  if (!result) return '';
  function cells(limit?: number, reading?: DistanceReading) {
    const actual = !reading
      ? '—'
      : reading.actualMm === null
        ? '无同面路径'
        : reading.actualMm.toFixed(6);
    return `<td>${limit ?? '—'}</td><td class="${reading?.status === 'fail' ? 'fail' : ''}">${actual}</td>`;
  }
  const rows = result.measurements.map((m) => {
    const rule = result.rules[m.ruleIndex]!;
    const link = m.creepage?.start ? ` data-id="${esc(pathId(m))}"` : '';
    return `<tr${link}><td>${esc(ruleLabel(m))}</td><td>${esc(m.layer)}</td>${cells(rule.clearanceMm, m.clearance)}${cells(rule.creepageMm, m.creepage)}<td class="${m.status}">${statusText[m.status]}${m.reason ? '，' + esc(m.reason) : ''}</td></tr>`;
  });
  return `<h2>电气间隙与爬电距离（mm）</h2>
<div class="scroll"><table><thead><tr><th>规则</th><th>板面</th><th>间隙要求</th><th>实测间隙</th><th>爬电要求</th><th>实测爬电</th><th>结论</th></tr></thead><tbody>
${rows.join('\n')}
</tbody></table></div>
<p class="hint">点击有爬电实测值的行可定位到对应板面。青色折线表示爬电路径，青色圆圈标出起点。横线表示未配置或未测量。</p>`;
}

function layerViews(pack: ProductionPackage, { findings, clearance }: CheckOutcome): LayerView[] {
  const invalid = new Set(
    findings.filter((f) => f.code === 'F3' && f.kind !== 'declaration').map((f) => f.layer),
  );
  const drills = renderDrills(
    mergeDrillFiles(pack.drills.filter((d) => !invalid.has(plating(d)))),
    view,
  );
  const files = layerFiles(pack);
  const names = new Set([...files.keys()].filter(isCopper).map(displayLayer));
  for (const f of findings)
    if (f.at && f.layer && (f.code === 'F4' || f.code === 'C3')) names.add(f.layer);
  const byLayer = new Map([...files].map(([ext, file]) => [displayLayer(ext), file]));
  return [...names]
    .filter((name) => !invalid.has(name))
    .map((name) => {
      const file = byLayer.get(name);
      const polygons = file ? renderLayer(file.gerber, { ...view, fileName: file.fileName }) : [];
      const highlights = findings
        .filter((f) => f.layer === name && f.code === 'F4')
        .flatMap((f) => [f.region, ...(f.regions ?? [])])
        .flatMap((r) =>
          r
            ? [
                {
                  minX: r.min.x_mm * 1e6,
                  minY: r.min.y_mm * 1e6,
                  maxX: r.max.x_mm * 1e6,
                  maxY: r.max.y_mm * 1e6,
                },
              ]
            : [],
        );
      const svg = renderSvg([{ id: 'layer-' + name, kind: 'copper', polygons }], {
        profile: pack.outlineFile && !invalid.has('GKO') ? pack.profile : undefined,
        drills,
        highlights,
        polylines: clearance?.measurements
          .filter((m) => m.layer === name && m.creepage?.path.length)
          .map((m) => ({
            title: ruleLabel(m) + ' 爬电路径',
            points: m.creepage!.path.map((p) => ({ x: p.x_mm * 1e6, y: p.y_mm * 1e6 })),
          })),
        decimals: 3,
      })
        .replaceAll('zs-drill-mask', `zs-drill-mask-${name}`)
        .replace(/width="[^"]*mm" height="[^"]*mm"/, '');
      const box = /viewBox="0 0 (\S+) (\S+)"/.exec(svg);
      const move = /translate\((\S+) (\S+)\)/.exec(svg);
      if (!box || !move) throw new Error('SVG 缺少视图范围');
      const [w, h] = [Number(box[1]), Number(box[2])];
      const [dx, dy] = [Number(move[1]), Number(move[2])];
      return {
        name,
        file: file?.fileName ?? (name.startsWith('G') ? '文件缺失' : '钻孔'),
        svg,
        place: (x, y) => ({ left: ((x + dx) / w) * 100, top: ((dy - y) / h) * 100 }),
      };
    });
}

function marks(layer: LayerView, findings: readonly Finding[]): string {
  return findings
    .filter((f) => f.at && (f.layer === null || f.layer === layer.name))
    .map((f) => {
      const { left, top } = layer.place(f.at!.x_mm, f.at!.y_mm);
      const pin = `<button class="pin ${f.severity}" data-id="${f.id}" title="${esc(`${f.id} ${f.message}`)}" style="left:${left.toFixed(3)}%;top:${top.toFixed(3)}%"></button>`;
      if (!f.region) return pin;
      const a = layer.place(f.region.min.x_mm, f.region.max.y_mm);
      const b = layer.place(f.region.max.x_mm, f.region.min.y_mm);
      return `<span class="region ${f.severity}" data-id="${f.id}" style="left:${a.left.toFixed(3)}%;top:${a.top.toFixed(3)}%;width:${(b.left - a.left).toFixed(3)}%;height:${(b.top - a.top).toFixed(3)}%"></span>${pin}`;
    })
    .join('');
}

const position = (f: Finding) =>
  f.at ? `${f.at.x_mm.toFixed(3)}, ${f.at.y_mm.toFixed(3)}${f.approximate ? '（近似）' : ''}` : '—';

const style = `
:root{--ink:#1d2823;--soft:#5d6b65;--line:#d9dfdb;--paper:#fbfcfa;--panel:#fff;--error:#c22f3d;--warning:#a86a00;--info:#33658f;--pass:#1d7a4f}
@media(prefers-color-scheme:dark){:root{--ink:#e4ebe7;--soft:#9aa8a1;--line:#33403a;--paper:#151b18;--panel:#1c2420;--error:#ff7a85;--warning:#e9ad4a;--info:#86b8e4;--pass:#62c796}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:26px;margin:0 0 4px;line-height:1.3}
h2{font-size:18px;margin:36px 0 12px}
.verdict{font-size:18px;font-weight:600;margin:0 0 16px}
.verdict.fail,.fail{color:var(--error)}.verdict.pass,.pass{color:var(--pass)}.not_run{color:var(--soft)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 20px;margin:0}
dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;background:var(--panel);font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--soft);white-space:nowrap}
td.n{white-space:nowrap}td.m{min-width:17em}
tr[data-id]{cursor:pointer}tr[data-id]:hover,tr.on{background:color-mix(in srgb,var(--info) 12%,transparent)}
.error{color:var(--error)}.warning{color:var(--warning)}.info{color:var(--info)}
.hint{color:var(--soft);font-size:13px}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.tabs button{font:inherit;padding:4px 14px;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:6px;cursor:pointer}
.tabs button[aria-pressed=true]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.board{position:relative;border:1px solid var(--line);background:#eef1ee;max-width:900px;margin:0 auto}
.board[hidden]{display:none}.board svg{display:block;width:100%;height:auto}
.pin{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:3px solid currentColor;background:transparent;padding:0;cursor:pointer;box-shadow:0 0 0 1.5px #fff}
.pin.error{color:#e0192d}.pin.warning{color:#ffb020}.pin.info{color:#2f8de0;width:12px;height:12px;margin:-6px 0 0 -6px;border-width:2px}
.pin.on{outline:4px solid #ffe14d}
.pin.route{width:14px;height:14px;margin:-7px 0 0 -7px;border:2px solid #00efff;box-shadow:0 0 0 1px #123}
.region{position:absolute;border:1.5px dashed #e0192d;pointer-events:none}
ul{padding-left:20px}
`;

const script = `
const all=(s)=>[...document.querySelectorAll(s)];
const show=(n)=>{all('.board').forEach(b=>b.hidden=b.dataset.layer!==n);all('.tabs button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.layer===n))};
const pick=(id,scroll)=>{all('.on').forEach(e=>e.classList.remove('on'));const row=document.querySelector('tr[data-id="'+id+'"]');
if(row){row.classList.add('on');if(scroll==='row')row.scrollIntoView({block:'center'})}
const pins=all('.pin[data-id="'+id+'"]');if(!pins.length)return;pins.forEach(p=>p.classList.add('on'));
if(!pins.some(p=>!p.closest('.board').hidden))show(pins[0].closest('.board').dataset.layer);
if(scroll==='pin')pins.find(p=>!p.closest('.board').hidden).scrollIntoView({block:'center'})};
all('.tabs button').forEach(b=>b.onclick=()=>show(b.dataset.layer));
all('tr[data-id]').forEach(r=>r.onclick=()=>pick(r.dataset.id,'pin'));
all('.pin').forEach(p=>p.onclick=()=>pick(p.dataset.id,'row'));
`;

/** 单个 HTML 文件，不引用任何外部资源。未执行的检查单独列出，不计入通过。 */
export function renderHtmlReport({ title, meta, outcome, package: pack }: ReportInput): string {
  const { checks, findings, warnings } = outcome;
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const ran = checks.filter((c) => c.status !== 'not_run').length;
  const errors = count('error');
  const summary = errors ? `发现 ${errors} 个错误` : `已执行的 ${ran} 项检查没有发现错误`;
  const layers = layerViews(pack, outcome);
  const first =
    findings.find((f) => f.at && layers.some((l) => l.name === f.layer))?.layer ?? layers[0]?.name;
  const rows = findings
    .map(
      (f) =>
        `<tr data-id="${f.id}"><td class="n">${f.id}</td><td class="n ${f.severity}">${severityText[f.severity]}</td><td class="n">${esc(f.layer ?? '—')}</td><td class="n">${position(f)}</td><td class="m">${esc(f.message)}<div class="hint">${esc(f.hint)}</div></td><td>${esc(f.nets.join('、'))}</td><td>${esc(f.refs.join('、'))}</td></tr>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} 核验报告</title>
<style>${style}</style>
</head>
<body>
<main>
<h1>${esc(title)} 核验报告</h1>
<p class="verdict ${errors ? 'fail' : 'pass'}">${summary}，警告 ${count('warning')} 个，提示 ${count('info')} 个，另有 ${checks.length - ran} 项检查未执行</p>
<dl>${meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
<h2>问题</h2>
${
  findings.length
    ? `<div class="scroll"><table><thead><tr><th>编号</th><th>级别</th><th>图层</th><th>位置 x, y（mm）</th><th>说明</th><th>网络</th><th>引脚</th></tr></thead><tbody>
${rows}
</tbody></table></div>`
    : '<p>没有发现问题。</p>'
}
${distanceTable(outcome.clearance)}
<h2>铜层与差异区域</h2>
<div class="tabs">${layers.map((l) => `<button data-layer="${l.name}" aria-pressed="${l.name === first}">${l.name}</button>`).join('')}</div>
${layers.map((l) => `<div class="board" data-layer="${l.name}"${l.name === first ? '' : ' hidden'}>${l.svg}${pathMarks(l, outcome.clearance)}${marks(l, findings)}</div>`).join('\n')}
<p class="hint">各层都从顶面方向看。红框标识差异区域，坐标异常的图层不绘制。图形由生产文件重建：${esc(layers.map((l) => `${l.name} ${l.file}`).join('，'))}。</p>
<h2>检查项</h2>
<div class="scroll"><table><thead><tr><th>代码</th><th>检查</th><th>结论</th><th>错误</th><th>警告</th><th>提示</th><th>备注</th></tr></thead><tbody>
${checks
  .map((c) => {
    const n = (v: number) => (c.status === 'not_run' ? '—' : String(v));
    const detail = c.coverage;
    const note = detail
      ? `已查 ${detail.checked}，跳过 ${detail.skipped}。${detail.note}`
      : (c.reason ?? '');
    const status = detail?.skipped && c.status === 'pass' ? '部分覆盖' : statusText[c.status];
    return `<tr><td>${c.code}</td><td>${esc(c.title)}</td><td class="n ${c.status}">${status}</td><td>${n(c.counts.error)}</td><td>${n(c.counts.warning)}</td><td>${n(c.counts.info)}</td><td>${esc(note)}</td></tr>`;
  })
  .join('\n')}
</tbody></table></div>
${warnings.length ? `<h2>解析说明</h2><details><summary>${warnings.length} 条</summary><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
</main>
<script>${script}</script>
</body>
</html>
`;
}
