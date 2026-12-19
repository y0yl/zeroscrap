import type { DrillEvidence, DrillWarning, ExcellonFile } from '../model/excellon.ts';

function layerNumbers(first = '', last = '') {
  // XNC §4.1。层号从 1 起，不能把缺失字段、指数或超出精度的数字当作层号。
  if (!/^\d+$/.test(first) || !/^\d+$/.test(last)) return null;
  const from = Number(first);
  const to = Number(last);
  return from > 0 && from < to && Number.isSafeInteger(to) ? { from, to } : null;
}

function readAttribute(evidence: DrillEvidence[], raw: string, line: number, body: string) {
  // XNC §4.1、§4.2。全部保留，刀具和对象属性不参与文件级判断。
  const item: DrillEvidence = { source: 'x2', raw, line, plated: null, layerPair: null };
  evidence.push(item);
  const [key, plating, first, last, type] = body.split(',', 5).map((part) => part.trim());
  if (key !== 'TF.FileFunction' || (plating !== 'Plated' && plating !== 'NonPlated')) return;
  item.plated = plating === 'Plated';
  item.layerPair = layerNumbers(first, last);
  if (type === 'PTH' || type === 'NPTH') {
    item.span = 'through';
    // 属性自身也可能矛盾，保留两种声明，交给同一套冲突判断。
    if (item.plated !== (type === 'PTH')) evidence.push({ ...item, plated: !item.plated });
  } else if (type === 'Blind') item.span = 'blind';
  else if (type === 'Buried') item.span = 'buried';
}

// 非 XNC。仅在文件名和有标识的注释中认独立标签，避免误读目录、日期、任意说明文字。
function readLabels(evidence: DrillEvidence[], raw: string, line: number | null, text: string) {
  const source = line === null ? 'fileName' : 'comment';
  // 非 XNC：先整体匹配否定词，防止把 NOT_PLATED 的后半段当成金属化。
  const labels =
    /(?<![A-Z0-9])(?:NPTH|(?:NON|NOT|UN)[-_ ]*(?:PLATED|PTH)|PTH|PLATED|THROUGH|BLIND|BURIED|L(\d+) *[-_:,] *L?(\d+))(?![A-Z0-9])/g;
  let item: DrillEvidence | undefined;
  for (const [token, first, last] of text.toUpperCase().matchAll(labels)) {
    const hint: Partial<DrillEvidence> = {};
    if (first !== undefined) {
      hint.layerPair = layerNumbers(first, last);
      if (!hint.layerPair) continue;
    } else if (token === 'THROUGH') {
      hint.layerPair = 'through';
      hint.span = 'through';
    } else if (token === 'BLIND' || token === 'BURIED') {
      hint.span = token === 'BLIND' ? 'blind' : 'buried';
    } else {
      hint.plated = token === 'PTH' || token === 'PLATED';
    }
    // 同一标签出现两次时另记一条，避免后一个值覆盖前一个值。
    if (
      !item ||
      (hint.plated !== undefined && item.plated !== null) ||
      (hint.layerPair && item.layerPair) ||
      (hint.span && item.span)
    ) {
      item = { source, raw, line, plated: null, layerPair: null };
      evidence.push(item);
    }
    Object.assign(item, hint);
  }
}

export function drillEvidence(
  fileName: string,
  comments: readonly { line: number; raw: string }[],
): Pick<ExcellonFile, 'plated' | 'layerPair' | 'evidence' | 'warnings'> {
  const evidence: DrillEvidence[] = [];
  const base = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  readLabels(evidence, base, null, base);
  for (const { line, raw } of comments) {
    // XNC §3.1、§4.1。普通注释中的 TYPE 和 Layer 等键是非 XNC 约定。
    const body = raw.slice(1).trim();
    if (body.startsWith('#@!')) {
      readAttribute(evidence, raw, line, body.slice(3));
      continue;
    }
    const key = /^(TYPE|PLATING|LAYER(?:S|[-_ ]?PAIR)?)\s*[:=]\s*/i.exec(body);
    if (key) {
      let value = body.slice(key[0].length);
      if (/^layer/i.test(key[0]) && /^\d/.test(value)) value = 'L' + value;
      readLabels(evidence, raw, line, value);
    }
  }

  // XNC §4.1。各来源独立，冲突只影响对应结论，不设优先级或多数表决。
  let plated: boolean | null = null;
  let pair: DrillEvidence['layerPair'] = null;
  let span: DrillEvidence['span'];
  let platingConflict: number | undefined;
  let layerConflict: number | undefined;
  for (const item of evidence) {
    const line = item.line ?? 1;
    if (item.plated !== null) {
      if (plated !== null && plated !== item.plated) platingConflict ??= line;
      plated ??= item.plated;
    }
    if (span && item.span && span !== item.span) layerConflict ??= line;
    span ??= item.span;
    const layers = item.layerPair;
    if (layers && layers !== 'through') {
      if (pair && (pair.from !== layers.from || pair.to !== layers.to)) layerConflict ??= line;
      pair ??= layers;
    }
    // 不知道叠层总数时，只能核对起层。底面盲孔也可以从内层起算。
    if (
      pair &&
      ((span === 'through' && pair.from !== 1) || (span === 'buried' && pair.from === 1))
    ) {
      layerConflict ??= line;
    }
  }

  const warnings: DrillWarning[] = [];
  function warn(code: string, reason: string, line = 1) {
    warnings.push({ code, file: fileName, line, reason, count: 1 });
  }
  if (platingConflict) {
    warn('EXCELLON_PLATING_CONFLICT', '金属化证据矛盾，金属化状态未知', platingConflict);
    plated = null;
  } else if (plated === null) {
    warn('EXCELLON_PLATING_UNKNOWN', '缺少金属化证据，金属化状态未知');
  }
  if (layerConflict) {
    warn('EXCELLON_LAYER_PAIR_CONFLICT', '钻孔层对证据矛盾，层对未知', layerConflict);
    pair = null;
  } else if (span === 'through') {
    pair ??= 'through';
  } else if (!pair) {
    warn('EXCELLON_LAYER_PAIR_UNKNOWN', '缺少完整的钻孔层对证据，层对未知');
  }
  return { plated, layerPair: pair, evidence, warnings };
}
