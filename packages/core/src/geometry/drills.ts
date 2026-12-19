import { ParseError } from '../errors.ts';
import type { DrillPoint, ExcellonFile } from '../model/excellon.ts';
import { Painter } from './boolean.ts';
import { annulus, capsule, stroke, tolerance } from './curves.ts';
import type { GeometryOptions, Point, Polygon } from './types.ts';

function point(p: DrillPoint): Point {
  return { x: p.xNm, y: p.yNm };
}

/** XNC §3.10–14 及 G85。输入可以是单文件或 mergeDrillFiles 的去重结果。 */
export function renderDrills(
  file: Pick<ExcellonFile, 'holes' | 'slots' | 'routes'> & { fileName?: string },
  options: GeometryOptions = {},
): Polygon[] {
  const nm = tolerance(options);
  const painter = new Painter();
  let line: number | undefined;
  try {
    for (const hole of file.holes) {
      line = hole.line;
      painter.paint(true, [annulus(point(hole), hole.diameterNm / 2, 0, nm)]);
    }
    for (const slot of file.slots) {
      line = slot.line;
      painter.paint(true, [capsule(point(slot.start), point(slot.end), slot.diameterNm / 2, nm)]);
    }
    for (const route of file.routes) {
      line = route.line;
      if (!route.segments.length)
        painter.paint(true, [annulus(point(route.start), route.diameterNm / 2, 0, nm)]);
      for (const s of route.segments) {
        line = s.line;
        const start = point(s.start),
          end = point(s.end);
        if (s.kind === 'line') painter.paint(true, [capsule(start, end, s.diameterNm / 2, nm)]);
        else {
          const arc = {
            kind: 'arc' as const,
            start,
            end,
            center: point(s.center),
            clockwise: s.clockwise,
            fullCircle: false,
            line,
          };
          painter.paint(true, stroke(arc, s.diameterNm / 2, nm));
        }
      }
    }
    return painter.finish();
  } catch (error) {
    throw new ParseError({
      code: 'DRILL_GEOMETRY',
      file: options.fileName ?? file.fileName ?? 'Excellon',
      line,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
