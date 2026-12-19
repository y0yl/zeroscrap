import { boundsOf } from '../geometry/measure.ts';
import type { Point } from '../geometry/types.ts';
import type { PickAndPlaceRecord } from '../parsers/assembly.ts';
import { normalizedFootprint } from './bom.ts';
import { groupBy, refOf } from './common.ts';
import { toMm, type FindingDraft } from './findings.ts';
import type { ReferenceComponent } from './reference.ts';
import type { CheckInput } from './run.ts';

const wrap = (a: number) => ((a % 360) + 360) % 360;
const delta = (a: number, b: number) => wrap(a - b + 180) - 180;
const diff = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const length = (v: Point) => Math.hypot(v.x, v.y);
const point = (x?: number | null, y?: number | null) =>
  typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
const mid = (r: PickAndPlaceRecord) => ({ x: r.midXNm, y: r.midYNm });

function padCenter(c: ReferenceComponent) {
  if (!c.pads.length) return null;
  const box = boundsOf(c.pads.flatMap((p) => p.shape?.outer ?? [p.at]));
  return { x: Math.round((box.minX + box.maxX) / 2), y: Math.round((box.minY + box.maxY) / 2) };
}

interface Pair {
  c: ReferenceComponent;
  r: PickAndPlaceRecord;
}

// 先消去平移，再反转文件角度，底面最后翻转 y。以编号区分对称封装的两个方向。
function localPattern({ c, r }: Pair) {
  const pads = [...c.pads].sort((a, b) => a.pin.localeCompare(b.pin));
  if (pads.length < 2 || pads.some((p, i) => !p.pin || p.pin === pads[i - 1]?.pin)) return;
  const a = (r.rotation * Math.PI) / 180,
    sign = r.layer === 'B' ? -1 : 1;
  const vectors = pads.slice(1).map((p) => {
    const { x, y } = diff(p.at, pads[0]!.at);
    return { x: x * Math.cos(a) + y * Math.sin(a), y: sign * (y * Math.cos(a) - x * Math.sin(a)) };
  });
  if (!vectors.some((v) => length(v) > 0)) return;
  return { vectors, pins: JSON.stringify(pads.map((p) => p.pin)) };
}

// 用全部对应向量做最小二乘旋转拟合。几何残差超限时不把封装差异解释为旋转。
function fit(a: Point[], b: Point[], tol: number) {
  let dot = 0,
    cross = 0;
  for (const [i, p] of a.entries()) {
    const q = b[i]!;
    dot += p.x * q.x + p.y * q.y;
    cross += p.x * q.y - p.y * q.x;
  }
  if (!dot && !cross) return;
  const angle = Math.atan2(cross, dot),
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  if (
    a.some(
      ({ x, y }, i) => length(diff({ x: x * cos - y * sin, y: x * sin + y * cos }, b[i]!)) > tol,
    )
  )
    return;
  return (angle * 180) / Math.PI;
}

function ipcAngles(pairs: Pair[], position: number, angle: number) {
  const angles = new Map<string, number>();
  for (const [name, group] of groupBy(pairs, (p) => normalizedFootprint(p.r.footprint ?? ''))) {
    if (!name || group.length < 3) continue;
    const patterns = group.map((pair) => ({ pair, pattern: localPattern(pair) }));
    for (const { pattern: base } of patterns) {
      if (!base) continue;
      const votes = patterns.map(({ pattern }) =>
        pattern?.pins === base.pins ? fit(base.vectors, pattern.vectors, position) : undefined,
      );
      if (votes.filter((v) => v !== undefined && Math.abs(v) <= angle).length <= group.length / 2)
        continue;
      for (const [i, v] of votes.entries()) {
        const { r, c } = patterns[i]!.pair;
        if (v !== undefined) angles.set(c.ref, wrap(r.rotation + (r.layer === 'B' ? -v : v)));
      }
      break;
    }
  }
  return angles;
}

export function checkPlacement(
  { reference, pickAndPlace, options }: CheckInput,
  electrical: FindingDraft[],
  out: FindingDraft[],
) {
  const live = reference.source === 'eda';
  const tol = (options?.positionToleranceMm ?? 0.05) * 1e6,
    angle = options?.angleToleranceDeg ?? 0.5;
  if (!Number.isFinite(tol) || tol < 0 || !Number.isFinite(angle) || angle < 0)
    throw new RangeError('装配容差必须为非负有限数');
  const rows = groupBy(pickAndPlace?.records ?? [], (r) => r.designator);
  const pairs: Pair[] = [];
  for (const c of reference.components) {
    const matches = rows.get(c.ref);
    if (matches?.length === 1) pairs.push({ c, r: matches[0]! });
  }
  const angles = live ? new Map<string, number>() : ipcAngles(pairs, tol, angle);
  const missing = new Set(
    electrical.filter((f) => f.code === 'N3' && f.kind === 'missing_pad').flatMap((f) => f.refs),
  );
  const total = new Set([...reference.components.map((c) => c.ref), ...rows.keys()]).size;
  let positions = 0,
    rotations = 0,
    sides = 0;
  const shifts: { finding: FindingDraft; offset: Point }[] = [];
  const copper: FindingDraft[] = [];
  for (const { c, r } of pairs) {
    const center = padCenter(c);
    const at = c.origin ?? center;
    const rotation = c.rotation ?? angles.get(c.ref);
    const first = c.pads.filter((p) => p.pin === '1');
    const one = first.length === 1 ? first[0]!.at : null;
    const pad = point(r.padXNm, r.padYNm),
      origin = point(r.refXNm, r.refYNm);
    const midDelta = at && diff(mid(r), at);
    const originDelta = origin && c.origin && diff(origin, c.origin);
    const pinDelta = one && pad && diff(pad, one);
    const angleDelta = rotation === undefined ? null : delta(r.rotation, rotation);
    const wrongSide = c.side !== null && c.side !== r.layer;
    const wrongAngle = angleDelta !== null && Math.abs(angleDelta) > angle;
    const midBad =
      midDelta &&
      length(midDelta) > tol &&
      !(live && origin && center && length(diff(mid(r), center)) <= tol);
    const offset = midBad
      ? midDelta
      : originDelta && length(originDelta) > tol
        ? originDelta
        : pinDelta && length(pinDelta) > tol
          ? pinDelta
          : null;
    if (at) positions++;
    if (angleDelta !== null) rotations++;
    if (c.side) sides++;
    const absent = live ? c.pads.map(refOf).filter((id) => missing.has(id)) : [];
    if (!wrongSide && !wrongAngle && !offset && !absent.length) continue;
    const code = wrongSide ? 'A3' : wrongAngle ? 'A2' : 'A1';
    const kind = wrongSide
      ? 'side'
      : wrongAngle
        ? 'rotation'
        : offset
          ? 'offset'
          : 'missing_copper';
    const message = {
      side: '面别不符',
      rotation: '旋转角不符',
      offset: '坐标偏移',
      missing_copper: '焊盘落点缺铜',
    }[kind];
    const finding: FindingDraft = {
      code,
      kind,
      severity: 'error',
      message: `${c.ref} ${message}`,
      refs: [c.ref],
      nets: [],
      at: at && toMm(at),
      layer: c.side === 'T' ? 'TOP' : c.side === 'B' ? 'BOTTOM' : null,
      evidence: {
        line: r.line,
        actual: {
          mid: toMm(mid(r)),
          origin: origin && toMm(origin),
          pad1: pad && toMm(pad),
          side: r.layer,
          rotation: r.rotation,
        },
        expected: {
          origin: c.origin && toMm(c.origin),
          center: center && toMm(center),
          pad1: one && toMm(one),
          side: c.side,
          rotation: rotation === undefined ? null : wrap(rotation),
        },
        delta: {
          mid: midDelta && toMm(midDelta),
          origin: originDelta && toMm(originDelta),
          pad1: pinDelta && toMm(pinDelta),
          angleDeg: angleDelta,
          wrongSide,
        },
        missingPads: absent,
      },
      hint: '检查坐标文件的原点、面别、旋转约定及铜层版本。',
    };
    if (code !== 'A1') out.push(finding);
    else if (offset) shifts.push({ finding, offset });
    else copper.push(finding);
  }
  // 全板同向平移只报一次，证据保留各位号的偏差。
  function emit(list: FindingDraft[], merge: boolean) {
    if (merge && list.length > 1 && list.length === total) {
      out.push({
        ...list[0]!,
        kind: 'board_' + list[0]!.kind,
        layer: null,
        refs: list.flatMap((f) => f.refs),
        message: `全板 ${list.length} 个器件${list[0]!.kind === 'offset' ? '坐标整体偏移' : '焊盘落点缺铜'}`,
        evidence: { components: list.map((f) => ({ ref: f.refs[0], ...f.evidence })) },
      });
    } else out.push(...list);
  }
  emit(
    shifts.map((s) => s.finding),
    shifts.every((s) => length(diff(s.offset, shifts[0]!.offset)) <= tol),
  );
  emit(copper, true);
  const coverage = (checked: number, detail: string) => ({
    checked,
    skipped: total - checked,
    note: !pickAndPlace
      ? '缺少坐标文件'
      : !pairs.length
        ? '没有唯一匹配的器件坐标'
        : detail + (pairs.length < total ? ' 未唯一匹配的位号跳过。' : ''),
  });
  return {
    A1: coverage(
      positions,
      live
        ? '按原点、焊盘外框和可用的 1 脚坐标核对。'
        : '按 IPC 焊盘外框中心和可用的 1 脚坐标核对。',
    ),
    A2: coverage(
      rotations,
      live ? '按设计角度核对。' : '同封装不足 3 个、引脚无法对应或没有多数一致角度时跳过。',
    ),
    A3: coverage(sides, live ? '按设计面别核对。' : '通孔或 IPC 焊盘无法确定唯一面别时跳过。'),
  };
}
