import { ParseError } from '../errors.ts';
import type { GerberFile, GerberSegment } from '../model/gerber.ts';
import { flattenSegment, snap } from './curves.ts';
import { forEachIntersection } from './intersections.ts';
import { boundsOf, pointInRing, signedArea } from './measure.ts';
import { spatialIndex } from './spatial.ts';
import type { GeometryOptions, Point, Polygon, Ring } from './types.ts';

type Fail = (code: string, line: number | undefined, reason: string) => never;

function same(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
}

function around({ x, y }: Point, r = 0) {
  return { minX: x - r, maxX: x + r, minY: y - r, maxY: y + r };
}

// T 形分叉的第三段接在另一段中间，端点表中只会出现悬空点。
function checkBranches(segments: GerberSegment[], options: GeometryOptions, fail: Fail) {
  forEachIntersection(
    segments.map((s) => flattenSegment(s, options)),
    (a, b, kind) => {
      if (kind !== 'touch') return;
      const first = segments[a.ringIndex]!;
      const second = segments[b.ringIndex]!;
      const p = [a.start, a.end].find((p) => same(p, b.start) || same(p, b.end));
      if (
        p &&
        (same(p, first.start) || same(p, first.end)) &&
        (same(p, second.start) || same(p, second.end))
      )
        return;
      fail('BRANCH', first.line, `板框出现 T 形分叉，另一段在第 ${second.line} 行`);
    },
    false,
  );
}

// 第 2i、2i+1 个端点分别为段 i 的起点和终点。mate 只连接端点，不按文件顺序猜走向。
function pairEndpoints(
  segments: GerberSegment[],
  tolerance: number,
  options: GeometryOptions,
  fail: Fail,
) {
  const points = segments.flatMap(({ start, end }) => [start, end]);
  const line = (i: number) => segments[Math.floor(i / 2)]!.line;
  const mate: number[] = [];
  const exact = new Map<string, number>();
  const join = (i: number, j: number) => {
    if (mate[i] !== undefined || mate[j] !== undefined) {
      fail('BRANCH', line(i), '板框分叉或端点容差内有多个接续候选');
    }
    mate[i] = j;
    mate[j] = i;
  };
  for (const [i, { x, y }] of points.entries()) {
    const key = `${x},${y}`;
    const j = exact.get(key);
    if (j === undefined) exact.set(key, i);
    else join(i, j);
  }

  // 仅对精确匹配后落单的端点尝试容差连接。不提前移除已配对的候选，防止链式吸附。
  const single = [...exact.values()].filter((i) => mate[i] === undefined);
  const search = spatialIndex(single.map((i) => ({ i, bounds: around(points[i]!) })));
  for (const i of single) {
    const a = points[i]!;
    for (const { i: j } of search(around(a, tolerance))) {
      if (j <= i) continue;
      if ((i ^ 1) === j && segments[Math.floor(i / 2)]!.kind === 'draw') continue;
      const b = points[j]!;
      if (Math.hypot(a.x - b.x, a.y - b.y) <= tolerance) join(i, j);
    }
  }
  for (const i of single) {
    const a = points[i]!;
    const j = mate[i];
    if (j === undefined) {
      checkBranches(segments, options, fail);
      return fail('OPEN', line(i), `板框未闭合，端点 (${a.x}, ${a.y}) nm 无接续段`);
    }
    if (i > j) continue;
    const b = points[j]!;
    points[i] = points[j] = snap((a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  return { points, mate };
}

/** 仅使用 §4.8 的 draw/arc 中心线。每个端点恰有一个接续方向才可沿边走出闭环。 */
export function extractBoardProfile(file: GerberFile, options: GeometryOptions = {}): Polygon {
  const fail: Fail = (code, line, reason) => {
    throw new ParseError({
      file: options.fileName ?? 'GKO',
      code: 'PROFILE_' + code,
      line,
      reason,
    });
  };
  const segments: GerberSegment[] = [];
  for (const obj of file.objects) {
    if (obj.kind !== 'arc' && obj.kind !== 'draw') continue;
    if (!same(obj.start, obj.end) || (obj.kind === 'arc' && obj.fullCircle)) {
      segments.push(obj);
    }
  }
  if (!segments.length)
    return fail('NO_OUTER', file.objects[0]?.line, '板框没有可构成外轮廓的中心线');

  // §4.2 两个端点各有半格量化误差，容许相距一格（英寸换算向上取整到 nm）。
  // 低精度 FS 最多容许 1 µm，不用光圈宽度填平实际开口。
  const grid = (file.unit === 'mm' ? 1_000_000 : 25_400_000) / 10 ** file.format.decimal;
  const { points, mate } = pairEndpoints(segments, Math.min(1000, Math.ceil(grid)), options, fail);
  const rings: Ring[] = [];
  const sourceLines: number[][] = [];
  const used = new Set<number>();
  for (let first = 0; first < segments.length; first++) {
    if (used.has(first)) continue;
    const ring: Ring = [];
    const lines: number[] = [];
    let i = first * 2;
    do {
      const index = Math.floor(i / 2);
      used.add(index);
      const segment = segments[index]!;
      const path = flattenSegment(segment, options);
      if (i % 2) path.reverse();
      // 每段末点由下一段起点给出。容差连接时以两端点的中点作为公共顶点。
      for (let j = 0; j < path.length - 1; j++) {
        const p = j === 0 ? points[i]! : path[j]!;
        const prev = ring.at(-1);
        if (prev && same(prev, p)) continue;
        ring.push(p);
        lines.push(segment.line);
      }
      i = mate[i ^ 1]!;
    } while (i !== first * 2);
    if (ring.length > 1 && same(ring[0]!, ring.at(-1)!)) {
      ring.pop();
      lines.pop();
    }
    if (ring.length < 2) return fail('DEGENERATE', segments[first]!.line, '板框轮廓退化为点');
    rings.push(ring);
    sourceLines.push(lines);
  }

  forEachIntersection(rings, (a, b) => {
    const line = sourceLines[a.ringIndex]![a.index]!;
    const other = sourceLines[b.ringIndex]![b.index]!;
    fail('INTERSECTION', line, `板框自交或轮廓接触、重叠，另一段在第 ${other} 行`);
  });
  // 已排除相交与相切，只需用一个顶点判定包含。深度 2 及以上意味着槽中又有独立板材。
  const search = spatialIndex(rings.map((ring) => ({ ring, bounds: boundsOf(ring) })));
  let outer: Ring | undefined;
  const holes: Ring[] = [];
  for (const [i, ring] of rings.entries()) {
    const line = sourceLines[i]![0];
    const p = ring[0]!;
    const depth = search(around(p)).filter(
      ({ ring: other }) => other !== ring && pointInRing(p, other) === 'inside',
    ).length;
    const winding = signedArea(ring);
    if (!winding) return fail('DEGENERATE', line, '板框轮廓面积为零');
    if (depth > 1) return fail('NESTED', line, '板框挖槽内还有轮廓，无法作为单板处理');
    if (depth === 1) holes.push(winding < 0 ? ring : ring.reverse());
    else {
      if (outer) return fail('MULTIPLE_OUTERS', line, '板框有多个互不包含的外轮廓');
      outer = winding > 0 ? ring : ring.reverse();
    }
  }
  if (!outer) return fail('NO_OUTER', segments[0]!.line, '板框没有外轮廓');
  return { outer, holes };
}
