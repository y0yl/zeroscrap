import { difference, intersection, offset, union } from './boolean.ts';
import { snap } from './curves.ts';
import { boundsOf, orientation, pointInPolygon } from './measure.ts';
import { spatialIndex } from './spatial.ts';
import type { Bounds, Point, Polygon } from './types.ts';

export interface SurfacePath {
  /** nm，首尾即两组铜上的起点和终点。垂足保留小数，避免把它移到障碍内部。 */
  points: Point[];
  lengthNm: number;
}

export interface SurfaceCut {
  polygon: Polygon;
  /** 钻孔或等径刀具扫掠的直径。板框内轮廓没有这个信息。 */
  diameterNm?: number;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.x - a.x) + (b.y - a.y) * (p.y - a.y);
const cross = (a: Point, b: Point, p: Point) =>
  (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

interface Edge {
  a: Point;
  b: Point;
  bounds: Bounds;
}

function edges(polygons: readonly Polygon[]) {
  const result: Edge[] = [];
  for (const { outer, holes } of polygons)
    for (const ring of [outer, ...holes]) {
      let a = ring.at(-1)!;
      for (const b of ring) {
        if (a.x !== b.x || a.y !== b.y) result.push({ a, b, bounds: boundsOf([a, b]) });
        a = b;
      }
    }
  return result;
}

// 沿槽轴切片，两相邻顶点站位之间，每一对槽壁的间距都是一次函数。
// 在宽度等于 X 的截面精确截断，保留宽段原有直角及宽窄交界的台阶。
function narrowSlices(lines: Edge[], axis: Point, width: number): Polygon[] {
  const origin = lines[0]!.a;
  const u = (p: Point) => axis.x * (p.x - origin.x) + axis.y * (p.y - origin.y);
  const v = (p: Point) => axis.x * (p.y - origin.y) - axis.y * (p.x - origin.x);
  const point = (x: number, y: number) =>
    snap(origin.x + x * axis.x - y * axis.y, origin.y + y * axis.x + x * axis.y);
  // 旋转后两个端点各有至多 sqrt(0.5) nm 的量化误差。轴对齐时按整数精确比较。
  const tol = axis.x === 0 || axis.y === 0 ? 0 : 1.5;
  const stations: number[] = [];
  for (const s of lines.map((e) => u(e.a)).sort((a, b) => a - b))
    if (!stations.length || s - stations.at(-1)! > tol) stations.push(s);
  const cuts: Polygon[] = [];
  for (let i = 1; i < stations.length; i++) {
    const mid = (stations[i - 1]! + stations[i]!) / 2;
    const hits = lines
      .filter(({ a, b }) => u(a) < mid !== u(b) < mid)
      .map(
        ({ a, b }) =>
          (x: number) =>
            v(a) + ((v(b) - v(a)) * (x - u(a))) / (u(b) - u(a)),
      )
      .sort((a, b) => a(mid) - b(mid));
    for (let j = 1; j < hits.length; j += 2) {
      let lo = stations[i - 1]!,
        hi = stations[i]!;
      const bottom = hits[j - 1]!,
        top = hits[j]!;
      const w0 = top(lo) - bottom(lo),
        w1 = top(hi) - bottom(hi);
      if (Math.min(w0, w1) + tol >= width) continue;
      if (Math.max(w0, w1) >= width) {
        const split = lo + ((hi - lo) * (width - w0)) / (w1 - w0);
        if (w0 < width) hi = split;
        else lo = split;
      }
      cuts.push({
        outer: [
          point(lo, bottom(lo) - 2),
          point(hi, bottom(hi) - 2),
          point(hi, top(hi) + 2),
          point(lo, top(lo) + 2),
        ],
        holes: [],
      });
    }
  }
  return cuts;
}

// 两端平切且平行的变宽槽，截面应与端面平行，不能取倾斜的长边为槽轴。
function taperAxis(lines: Edge[]) {
  for (const { a, b } of lines) {
    const d = distance(a, b);
    const axis = { x: (a.y - b.y) / d, y: (b.x - a.x) / d };
    const station = (p: Point) => (p.x - a.x) * axis.x + (p.y - a.y) * axis.y;
    const stations = lines.map((e) => station(e.a));
    const min = Math.min(...stations),
      max = Math.max(...stations);
    if (min < -2 && max > 2) continue;
    const far = max > 2 ? max : min;
    if (Math.abs(far) < d) continue;
    if (
      lines.some(
        (e) =>
          Math.abs(station(e.a) - far) <= 2 &&
          Math.abs(station(e.b) - far) <= 2 &&
          distance(e.a, e.b) <= Math.abs(far),
      )
    )
      return axis;
  }
  return undefined;
}

function wideParts({ polygon, diameterNm }: SurfaceCut, width: number): Polygon[] {
  // 钻孔为内接弦，默认弦高 <= 1000 nm，含坐标舍入。凸孔离散后
  // 绕行偏短（单段弧长损失 r*(theta-2*sin(theta/2))），凹弧反向。
  // 已知刀径时，等宽圆孔及长圆孔在阈值上不受内接弦影响。
  if (width === 0) return [polygon];
  const lines = edges([polygon]);
  const longest = lines.reduce((best, e) =>
    distance(e.a, e.b) > distance(best.a, best.b) ? e : best,
  );
  const { a, b } = longest,
    d = distance(a, b);
  const axis = { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
  const normal = { x: -axis.y, y: axis.x };
  const orthogonal = lines.every(({ a, b }) => {
    const x = b.x - a.x,
      y = b.y - a.y;
    return Math.min(Math.abs(axis.x * x + axis.y * y), Math.abs(normal.x * x + normal.y * y)) <= 3;
  });
  // 圆形和长圆形轮廓不能逐片判宽，否则会削掉两个半圆端帽。
  if (!polygon.holes.length && lines.length >= 12) {
    const box = boundsOf(polygon.outer);
    const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    const r = distance(center, a);
    if (lines.every((e) => Math.abs(distance(center, e.a) - r) <= 2))
      return (diameterNm ?? 2 * r + 1.5) >= width ? [polygon] : [];
    // 长圆的两条直边关于中心对称，轮廓顶点到中心线段等距。
    const dx = (b.x - a.x) / 2,
      dy = (b.y - a.y) / 2;
    const start = { x: center.x - dx, y: center.y - dy },
      end = { x: center.x + dx, y: center.y + dy };
    const radius = distance(start, a);
    if (
      lines.every(
        ({ a: p }) => Math.abs(distance(p, projection(p, { a: start, b: end })) - radius) <= 3,
      )
    )
      return (diameterNm ?? 2 * radius + 1.5) >= width ? [polygon] : [];
  }
  // 正交折槽的两条轴都可能有窄分支。锥形槽只沿槽轴量宽，
  // 否则横切会误删梯形的两个宽端角。
  const taper = !orthogonal && lines.length <= 64 ? taperAxis(lines) : undefined;
  if (orthogonal || taper) {
    const cuts = taper
      ? narrowSlices(lines, taper, width)
      : [...narrowSlices(lines, axis, width), ...narrowSlices(lines, normal, width)];
    return cuts.length ? difference([polygon], cuts) : [polygon];
  }
  if (diameterNm !== undefined && diameterNm >= width) return [polygon];
  // 无平行端面的不规则曲槽按可容纳直径 X 圆盘的区域近似。
  const radius = Math.max(0, width / 2 - 2);
  const core = offset([polygon], -radius);
  return core.length ? intersection([polygon], offset(core, radius)) : [];
}

// 多刀相邻或重叠时先合并再判宽；孤立钻孔保留刀径信息。
function obstaclesOf(cuts: SurfaceCut[], width: number) {
  const items = cuts.map((c) => ({ ...c, bounds: boundsOf(c.polygon.outer) }));
  const search = spatialIndex(items);
  const merged: Polygon[] = [],
    result: Polygon[] = [];
  for (const item of items) {
    if (search(item.bounds).length > 1) merged.push(item.polygon);
    else result.push(...wideParts(item, width));
  }
  for (const polygon of union(merged)) result.push(...wideParts({ polygon }, width));
  return result;
}

function projection(p: Point, { a, b }: Pick<Edge, 'a' | 'b'>): Point {
  const t = dot(a, b, p) / dot(a, b, b);
  return t <= 0 ? a : t >= 1 ? b : { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

function boxDistance(p: Point, b: Bounds) {
  const dx = Math.max(0, b.minX - p.x, p.x - b.maxX),
    dy = Math.max(0, b.minY - p.y, p.y - b.maxY);
  return Math.sqrt(dx * dx + dy * dy);
}

type Tree = { bounds: Bounds } & ({ leaf: Edge[] } | { left: Tree; right: Tree });

// 对铜边建包围盒树。先走距离近的子树，找到可行解就能缩小后续搜索半径。
function tree(lines: Edge[]): Tree {
  const bounds = boundsOf(lines.flatMap((e) => [e.a, e.b]));
  if (lines.length <= 8) return { bounds, leaf: lines };
  const axis = bounds.maxX - bounds.minX > bounds.maxY - bounds.minY ? 'x' : 'y';
  lines.sort((a, b) => a.a[axis] + a.b[axis] - b.a[axis] - b.b[axis]);
  const half = lines.length >>> 1;
  return { bounds, left: tree(lines.slice(0, half)), right: tree(lines.slice(half)) };
}

type Visible = (a: Point, b: Point) => boolean;
function nearest(p: Point, root: Tree, limit: number, visible?: Visible) {
  let point: Point | undefined;
  function visit(node: Tree) {
    if (boxDistance(p, node.bounds) >= limit) return;
    if ('leaf' in node) {
      for (const line of node.leaf) {
        const q = projection(p, line),
          d = distance(p, q);
        if (d < limit && (!visible || visible(p, q))) {
          limit = d;
          point = q;
        }
      }
    } else {
      const { left, right } = node;
      const first = boxDistance(p, left.bounds) <= boxDistance(p, right.bounds);
      visit(first ? left : right);
      visit(first ? right : left);
    }
  }
  visit(root);
  return { point, length: limit };
}

function copper(polygons: readonly Polygon[]) {
  const lines = edges(polygons);
  if (!lines.length) throw new Error('测距需要非空铜皮');
  return tree(lines);
}

// 无折点的极短线段必含铜顶点和它在对边的投影（含端点）。平行边的
// 等长解可沿边平移直到碰到铜顶点或障碍顶点，后者由折点图覆盖。
function straight(a: Tree, b: Tree, limit: number, visible?: Visible) {
  let result: SurfacePath | undefined;
  function scan(from: Tree, to: Tree, flip: boolean) {
    // 反向扫描也先裁掉距离超过上界的整片铜，尤其是覆铜中的避让孔。
    const f = from.bounds,
      t = to.bounds;
    if (
      f.minX >= t.maxX + limit ||
      f.maxX <= t.minX - limit ||
      f.minY >= t.maxY + limit ||
      f.maxY <= t.minY - limit
    )
      return;
    if (!('leaf' in from)) {
      scan(from.left, to, flip);
      scan(from.right, to, flip);
      return;
    }
    for (const { a: p } of from.leaf) {
      const { point: q, length } = nearest(p, to, limit, visible);
      if (q) {
        limit = length;
        result = { points: flip ? [q, p] : [p, q], lengthNm: length };
      }
    }
  }
  scan(a, b, false);
  scan(b, a, true);
  return result;
}

/** 重复测量同一组铜和若干独立铜岛的直线距离。上界以外无需返回具体值。 */
export function copperDistanceIndex(group: readonly Polygon[]) {
  const fixed = copper(group);
  return (other: readonly Polygon[], limitNm = Infinity) => straight(fixed, copper(other), limitNm);
}

// 端点可能是垂足。用相对误差判共线，不把非整数坐标传给整数方向谓词。
function side(a: Point, b: Point, p: Point) {
  const z = cross(a, b, p);
  return Math.abs(z) <= 1e-6 * distance(a, b) ? 0 : Math.sign(z);
}

function visibility(surface: Polygon) {
  const search = spatialIndex(edges([surface]));
  function contains(p: Point) {
    let inside = false;
    for (const { a, b, bounds } of search({
      minX: p.x - 1e-6,
      maxX: Infinity,
      minY: p.y - 1e-6,
      maxY: p.y + 1e-6,
    })) {
      const s = side(a, b, p);
      if (!s && p.x >= bounds.minX - 1e-6) return true;
      if (a.y > p.y !== b.y > p.y && (b.y > a.y ? s > 0 : s < 0)) inside = !inside;
    }
    return inside;
  }
  return (p: Point, q: Point) => {
    const len2 = dot(p, q, q);
    if (!len2) return true;
    const cuts = [0, 1];
    for (const { a, b } of search(boundsOf([p, q]))) {
      const x = side(p, q, a),
        y = side(p, q, b);
      if (x * y < 0 && side(a, b, p) * side(a, b, q) < 0) return false;
      if (!x) {
        const t = dot(p, q, a) / len2;
        if (t > 0 && t < 1) cuts.push(t);
      }
      if (!y) {
        const t = dot(p, q, b) / len2;
        if (t > 0 && t < 1) cuts.push(t);
      }
    }
    // 已排除横穿边。剩下只可能经顶点进出或与边共线，逐段判定；
    // 单看整条线的中点会漏掉从一个槽角进、另一个槽角出的情形。
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const lo = cuts[i - 1]!,
        hi = cuts[i]!;
      if (hi === lo) continue;
      const t = (lo + hi) / 2;
      if (!contains({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) })) return false;
    }
    return true;
  };
}

interface Corner {
  p: Point;
  prev: Point;
  next: Point;
  from: number;
  to: number;
  cost: number;
  parent?: Corner;
  start?: Point;
  done: boolean;
}

// 布尔输出的可行域在有向边左侧。两条边的右半平面交集是凹角的禁入区。
function enters(c: Corner, q: Point) {
  return side(c.prev, c.p, q) < 0 && side(c.p, c.next, q) < 0;
}

function detour(surface: Polygon, a: Tree, b: Tree, lower: number, visible: Visible) {
  const corners: Corner[] = [];
  let perimeter = 0;
  for (const ring of [surface.outer, ...surface.holes]) {
    for (const [i, p] of ring.entries()) {
      const prev = ring.at(i - 1)!,
        next = ring[(i + 1) % ring.length]!;
      perimeter += distance(prev, p);
      if (orientation(prev, p, next) >= 0) continue;
      corners.push({ p, prev, next, from: Infinity, to: Infinity, cost: Infinity, done: false });
    }
  }
  // 路径上任一点到两组铜的直线距离之和 <= 路径长度。按这个下界
  // 逐轮扩大半径，直到找到半径以内的可行解。被排除的折点不可能
  // 改进该解；可见性始终使用整个板面，不在裁剪线处制造新的边。
  // 最坏可把直线穿过板外或洞的各段换成沿边绕行，总增量不超过周长。
  const max = lower + perimeter + 1;
  let radius = Math.min(max, Math.max(1, lower * 1.5));
  for (;;) {
    const nodes: Corner[] = [];
    for (const c of corners) {
      if (boxDistance(c.p, a.bounds) + boxDistance(c.p, b.bounds) >= radius) continue;
      c.from = nearest(c.p, a, Infinity).length;
      c.to = nearest(c.p, b, Infinity).length;
      if (c.from + c.to >= radius) continue;
      const hit = nearest(c.p, a, radius - c.to, (p, q) => !enters(c, q) && visible(p, q));
      c.start = hit.point;
      c.cost = hit.point ? hit.length : Infinity;
      c.parent = undefined;
      c.done = false;
      nodes.push(c);
    }
    let best: SurfacePath | undefined;
    let limit = radius;
    // 最短路的内折点只能是可行域凹角，否则可在局部拉直。两端
    // 固定第一个折点后只需检查铜边垂足及端点；受遮挡而恰好相切
    // 的端点解经过另一个凹角。以到目标铜的欧氏距离作一致启发式。
    for (;;) {
      let u: Corner | undefined;
      let score = limit;
      for (const c of nodes)
        if (!c.done && c.cost + c.to < score) {
          score = c.cost + c.to;
          u = c;
        }
      if (!u) break;
      u.done = true;
      const end = nearest(u.p, b, limit - u.cost, (p, q) => !enters(u, q) && visible(p, q));
      if (end.point) {
        const points = [end.point];
        let v = u;
        while (v.parent) {
          points.push(v.p);
          v = v.parent;
        }
        points.push(v.p, v.start!);
        limit = u.cost + end.length;
        best = { points: points.reverse(), lengthNm: limit };
      }
      for (const v of nodes) {
        if (v.done) continue;
        const cost = u.cost + distance(u.p, v.p);
        if (cost >= v.cost || cost + v.to >= limit || enters(u, v.p) || enters(v, u.p)) continue;
        if (visible(u.p, v.p)) {
          v.cost = cost;
          v.parent = u;
        }
      }
    }
    const path = straight(a, b, limit, visible) ?? best;
    if (path) return path;
    if (radius === max) throw new Error('同一连通板面未求得可行路径');
    radius = Math.min(max, radius * 2);
  }
}

/** 两组非空的物理铜，已按实际板框及孔槽切除。铜岛可共用，互异的岛内部不相交。 */
export function measureSurfacePaths(
  left: readonly Polygon[],
  right: readonly Polygon[],
  profile: Polygon,
  holes: readonly SurfaceCut[],
  slotWidthNm: number,
): { clearance: SurfacePath; creepage: SurfacePath | null } {
  if (!left.length || !right.length) throw new Error('测距需要两组非空铜皮');
  if (!Number.isFinite(slotWidthNm) || slotWidthNm < 0) throw new Error('槽宽阈值必须为非负有限数');
  const a = copper(left),
    b = copper(right);
  const clearance = straight(a, b, Infinity)!;
  if (clearance.lengthNm === 0) return { clearance, creepage: clearance };
  const cuts: SurfaceCut[] = [
    ...profile.holes.map((outer) => ({ polygon: { outer, holes: [] } })),
    ...holes,
  ];
  const surfaces = difference(
    [{ outer: profile.outer, holes: [] }],
    obstaclesOf(cuts, slotWidthNm),
  );
  let creepage: SurfacePath | null = null;
  for (const surface of surfaces) {
    // 同一槽切到两侧板边时，两块板面分别求解，不能顺被切掉的板边走过去。
    const select = (group: readonly Polygon[]) =>
      group.filter((p) => pointInPolygon(p.outer[0]!, surface));
    const x = surfaces.length === 1 ? left : select(left),
      y = surfaces.length === 1 ? right : select(right);
    if (!x.length || !y.length) continue;
    const start = x === left ? a : copper(x),
      end = y === right ? b : copper(y);
    const direct = x === left && y === right ? clearance : straight(start, end, Infinity)!;
    if (creepage && direct.lengthNm >= creepage.lengthNm) continue;
    const visible = visibility(surface);
    const path = visible(direct.points[0]!, direct.points[1]!)
      ? direct
      : detour(surface, start, end, direct.lengthNm, visible);
    if (path && (!creepage || path.lengthNm < creepage.lengthNm)) creepage = path;
  }
  return { clearance, creepage };
}
