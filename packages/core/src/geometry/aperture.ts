import type { GerberPrimitive, GerberShape } from '../model/gerber-aperture.ts';
import type { GerberTransform } from '../model/gerber.ts';
import { difference, Painter } from './boolean.ts';
import { contourImage } from './contour.ts';
import { annulus, capsule, regular, snap } from './curves.ts';
import { orientation } from './measure.ts';
import type { Point, Polygon, Ring } from './types.ts';

const origin = { x: 0, y: 0 };
type Project = (p: Point) => Point;

// §4.5.3、§4.9。图元先绕宏原点旋转，再执行 LM、LR、LS。
// 单轴反射改变角度正负；在全部变换完成后才取整。
function projection(t: GerberTransform, degrees = 0): Project {
  const x = t.mirror.includes('X') ? -t.scale : t.scale;
  const y = t.mirror.includes('Y') ? -t.scale : t.scale;
  const angle = ((t.rotation % 360) + (x === y ? 1 : -1) * (degrees % 360)) % 360;
  const rad = (angle * Math.PI) / 180;
  const cos = angle % 90 ? Math.cos(rad) : Math.round(Math.cos(rad));
  const sin = angle % 90 ? Math.sin(rad) : Math.round(Math.sin(rad));
  return (p) => ({ x: p.x * x * cos - p.y * y * sin, y: p.x * x * sin + p.y * y * cos });
}

function solid(points: Ring, project: Project): Polygon {
  const outer = points.map((p) => {
    const q = project(p);
    return snap(q.x, q.y);
  });
  return { outer, holes: [] };
}

function rectangle(center: Point, w: number, h: number, project: Project): Polygon {
  const x0 = center.x - w / 2,
    x1 = center.x + w / 2;
  const y0 = center.y - h / 2,
    y1 = center.y + h / 2;
  return solid(
    [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    project,
  );
}

function polygon(
  center: Point,
  diameter: number,
  count: number,
  t: GerberTransform,
  rotation: number,
): Polygon {
  const project = projection(t, rotation);
  const p = project(center);
  const first = project({ x: 1, y: 0 });
  return {
    outer: regular(p, (diameter * t.scale) / 2, count, Math.atan2(first.y, first.x)),
    holes: [],
  };
}

function primitive(p: GerberPrimitive, t: GerberTransform, nm: number): Polygon[] {
  const project = projection(t, p.rotation);
  const scale = t.scale;
  switch (p.kind) {
    case 'circle': // §4.5.1.3
      return p.diameter ? [annulus(project(p.center), (p.diameter * scale) / 2, 0, nm)] : [];
    case 'vector': {
      // §4.5.1.4 端面垂直于线段，不加圆帽。
      const { start: a, end: b } = p;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        len = Math.hypot(dx, dy);
      if (!len || !p.width) return [];
      const x = ((-dy / len) * p.width) / 2,
        y = ((dx / len) * p.width) / 2;
      return [
        solid(
          [
            { x: a.x - x, y: a.y - y },
            { x: b.x - x, y: b.y - y },
            { x: b.x + x, y: b.y + y },
            { x: a.x + x, y: a.y + y },
          ],
          project,
        ),
      ];
    }
    case 'center': // §4.5.1.5
      return p.width && p.height ? [rectangle(p.center, p.width, p.height, project)] : [];
    case 'outline': {
      // §4.5.1.6
      const points = p.points.slice(0, -1);
      const edges = new Map<number, [Point, Point]>();
      points.forEach((start, i) => edges.set(i, [start, p.points[i + 1]!]));
      return contourImage(solid(points, project).outer, edges);
    }
    case 'polygon': // §4.5.1.7
      return p.diameter ? [polygon(p.center, p.diameter, p.vertices, t, p.rotation)] : [];
    case 'thermal': {
      // §4.5.1.8 正交间隙与图元一起旋转，只切本图元。
      const ring = annulus(
        project(p.center),
        (p.outerDiameter * scale) / 2,
        (p.innerDiameter * scale) / 2,
        nm,
      );
      if (!p.gap) return [ring];
      return difference(
        [ring],
        [
          rectangle(p.center, p.outerDiameter, p.gap, project),
          rectangle(p.center, p.gap, p.outerDiameter, project),
        ],
      );
    }
    case 'moire': {
      // §8.2.6 旧式同心圆，最内一圈无空间时为实心。
      const shapes: Polygon[] = [];
      const radius = p.outerDiameter / 2;
      // 零间隙的各环等价于一个厚环。分开采样会在相邻边界间留下细缝。
      const thickness = p.gap ? p.ringThickness : p.ringThickness * p.maxRings;
      const step = thickness + p.gap;
      const count = thickness ? Math.min(p.gap ? p.maxRings : 1, Math.ceil(radius / step)) : 0;
      let vertices = 0;
      for (let i = 0; i < count; i++) {
        const r = radius - i * step;
        const ring = annulus(project(p.center), r * scale, (r - thickness) * scale, nm);
        vertices += ring.outer.length;
        if (vertices > 1_000_000) throw new RangeError('摩尔纹离散顶点超过上限');
        shapes.push(ring);
      }
      if (p.crosshairThickness && p.crosshairLength)
        shapes.push(
          rectangle(p.center, p.crosshairThickness, p.crosshairLength, project),
          rectangle(p.center, p.crosshairLength, p.crosshairThickness, project),
        );
      return shapes;
    }
  }
}

/** §4.4–5 原点处的闪光图形。透明部分永不作为独立 clear 写入图层。 */
export function apertureImage(shape: GerberShape, t: GerberTransform, nm: number): Polygon[] {
  if (shape.kind === 'macro') {
    const local = new Painter();
    for (const p of shape.primitives) local.paint(p.exposure, primitive(p, t, nm));
    return local.finish();
  }
  const project = projection(t);
  const { hole } = shape;
  let image: Polygon;
  switch (shape.kind) {
    case 'C':
      if (!shape.diameter) return [];
      image = annulus(
        origin,
        (shape.diameter * t.scale) / 2,
        hole?.kind === 'circle' ? (hole.diameter * t.scale) / 2 : 0,
        nm,
      );
      break;
    case 'R':
      image = rectangle(origin, shape.width, shape.height, project);
      break;
    case 'O': {
      const r = Math.min(shape.width, shape.height) / 2;
      const x = shape.width / 2 - r,
        y = shape.height / 2 - r;
      image = capsule(project({ x: -x, y: -y }), project({ x, y }), r * t.scale, nm);
      break;
    }
    case 'P':
      image = polygon(origin, shape.diameter, shape.vertices, t, shape.rotation);
      break;
  }
  if (hole && !image.holes.length) {
    // §8.2.2 旧矩形孔不跟随 P 的顶点角度，仅跟随对象变换。
    const cut =
      hole.kind === 'circle'
        ? annulus(origin, (hole.diameter * t.scale) / 2, 0, nm)
        : rectangle(origin, hole.width, hole.height, project);
    return difference([image], [cut]);
  }
  return [image];
}

export function translate(polygons: Polygon[], position: Point): Polygon[] {
  const move = (ring: Ring) => ring.map((p) => ({ x: p.x + position.x, y: p.y + position.y }));
  return polygons.map((p) => ({ outer: move(p.outer), holes: p.holes.map(move) }));
}

/** §8.2.3 旧式实心矩形光圈直线：两端光圈的凸包，矩形不会自动对齐走线。 */
export function rectangleSweep(shape: Polygon, start: Point, end: Point): Polygon {
  const points = [start, end]
    .flatMap((p) => translate([shape], p)[0]!.outer)
    .sort((a, b) => a.x - b.x || a.y - b.y);
  function half(sorted: Ring) {
    const hull: Ring = [];
    for (const p of sorted) {
      while (hull.length >= 2 && orientation(hull.at(-2)!, hull.at(-1)!, p) <= 0) hull.pop();
      hull.push(p);
    }
    hull.pop();
    return hull;
  }
  return { outer: half(points).concat(half(points.reverse())), holes: [] };
}
