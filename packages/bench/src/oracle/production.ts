import type { Box, Position, Target } from '../faults/production.ts';
import type { ScoredFinding, ScoredFault } from './score.ts';

type Slot = Extract<Target, { type: 'slot' }>;
type Move = Extract<Target, { type: 'move' }>;
const near = (a: Position | null, b: Position) =>
  !!a && Math.hypot(a.x_mm - b.x_mm, a.y_mm - b.y_mm) <= 0.005;
const inside = (p: Position, b: Box) =>
  p.x_mm >= b.min.x_mm && p.x_mm <= b.max.x_mm && p.y_mm >= b.min.y_mm && p.y_mm <= b.max.y_mm;

function regions(f: ScoredFinding) {
  const boxes = [f.region, ...(f.regions ?? [])] as Box[];
  if (
    f.code !== 'F4' ||
    f.kind !== 'stale_layer' ||
    !boxes.every((b) => b?.min && b.max && inside(b.min, b))
  )
    return [];
  if (f.evidence?.regionCount !== undefined && f.evidence.regionCount !== boxes.length) return [];
  return boxes;
}

// 只接受指定器件同一面的铜、阻焊、钢网。每层都必须覆盖新旧原点，并且所有差异都在小封装附近。
function movedLayer(f: ScoredFinding, t: Move) {
  const layers = t.side === 'T' ? ['TOP', 'GTS', 'GTP'] : ['BOTTOM', 'GBS', 'GBP'];
  if (!f.layer || !layers.includes(f.layer)) return false;
  const boxes = regions(f);
  const local = (p: Position) =>
    Math.min(...[t.from, t.to].map((q) => Math.hypot(p.x_mm - q.x_mm, p.y_mm - q.y_mm))) <= 1.6;
  return (
    [t.from, t.to].every((p) => boxes.some((b) => inside(p, b))) &&
    boxes.every((b) => local(b.min) && local(b.max))
  );
}

export function productionMatch(f: ScoredFinding, fault: ScoredFault, t: Target) {
  if (f.code !== fault.expected) return false;
  if (t.type === 'move') return movedLayer(f, t);
  if (t.type === 'layer') {
    if (fault.expected === 'F1')
      return (
        f.kind === 'missing_layer' &&
        f.evidence?.layer === t.layer &&
        f.layer === (t.layer === 'GTL' ? 'TOP' : t.layer)
      );
    const name = f.evidence?.file;
    return (
      f.kind === 'scale' &&
      f.layer === t.layer &&
      f.evidence?.scale === 25.4 &&
      (name === t.file || name === 'gerber.zip/' + t.file)
    );
  }
  return (
    f.layer === 'GKO' &&
    near(f.at, t.center) &&
    f.kind === (fault.kind === 'missing_slot' ? 'missing' : 'narrowed')
  );
}

function slotDifference(f: ScoredFinding, t: Slot) {
  const boxes = regions(f);
  if (f.layer !== 'GKO' || !boxes.length) return false;
  // GKO 描边在槽线两边各延伸半个光圈。只接受差异总外框与原槽相符的报告。
  const xs = boxes.flatMap((b) => [b.min.x_mm, b.max.x_mm]),
    ys = boxes.flatMap((b) => [b.min.y_mm, b.max.y_mm]);
  const { x_mm: x, y_mm: y } = t.center;
  return (
    Math.abs(Math.min(...xs) - x + t.width / 2) <= 0.03 &&
    Math.abs(Math.max(...xs) - x - t.width / 2) <= 0.03 &&
    Math.abs(Math.min(...ys) - y + t.height / 2) <= 0.03 &&
    Math.abs(Math.max(...ys) - y - t.height / 2) <= 0.03
  );
}

function creepage(f: ScoredFinding, t: Slot) {
  const e = f.evidence;
  if (
    f.code !== 'C2' ||
    f.kind !== 'creepage' ||
    f.layer !== 'TOP' ||
    e?.ruleIndex !== 0 ||
    f.nets.length !== 2 ||
    !f.nets.includes('HV') ||
    !f.nets.includes('LV') ||
    typeof e.actual_mm !== 'number' ||
    !Array.isArray(e.path) ||
    e.path.length < 2
  )
    return false;
  const path = e.path as Position[];
  if (!path.every((p) => p && Number.isFinite(p.x_mm) && Number.isFinite(p.y_mm))) return false;
  const length = path
    .slice(1)
    .reduce((sum, p, i) => sum + Math.hypot(p.x_mm - path[i]!.x_mm, p.y_mm - path[i]!.y_mm), 0);
  const distance = t.creepage!;
  const { x_mm: x, y_mm: y } = t.center;
  const ends = [path[0]!, path.at(-1)!].sort((a, b) => a.x_mm - b.x_mm);
  return (
    Math.abs(e.actual_mm - distance) <= 0.05 &&
    Math.abs(length - distance) <= 0.05 &&
    ends.every(
      (p, i) =>
        Math.abs(p.x_mm - x + ((i ? -1 : 1) * distance) / 2) <= 0.05 &&
        Math.abs(p.y_mm - y) <= t.height / 2,
    )
  );
}

/** 只有主问题已匹配才分配附带问题。每个键最多取一条，重复或无关的 error 留作误报。 */
export function relatedFindings(
  t: Target,
  primary: ScoredFinding,
  errors: ScoredFinding[],
  taken: Set<string>,
) {
  const related = new Map<string, string>();
  for (const f of errors) {
    if (taken.has(f.id)) continue;
    let key: string | undefined;
    if (t.type === 'slot') {
      if (slotDifference(f, t)) key = 'F4-GKO';
      if (t.creepage !== undefined && creepage(f, t)) key = 'C2';
    } else if (t.type === 'move') {
      if (f.layer !== primary.layer && movedLayer(f, t)) key = 'F4-' + f.layer;
      if (
        f.code === 'A1' &&
        f.kind === 'offset' &&
        f.layer === (t.side === 'T' ? 'TOP' : 'BOTTOM') &&
        f.refs?.length === 1 &&
        f.refs[0] === t.ref &&
        near(f.at, t.to)
      ) {
        const delta = f.evidence?.delta as { origin?: Position } | undefined;
        if (
          near(delta?.origin ?? null, {
            x_mm: t.from.x_mm - t.to.x_mm,
            y_mm: t.from.y_mm - t.to.y_mm,
          })
        )
          key = 'A1';
      }
    }
    if (!key || related.has(key)) continue;
    related.set(key, f.id);
    taken.add(f.id);
  }
  return {
    related: [...related.values()],
    complete: t.type !== 'slot' || t.creepage === undefined || related.has('C2'),
  };
}
