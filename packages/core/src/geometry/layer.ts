import { ParseError } from '../errors.ts';
import type { GerberAperture, GerberFile } from '../model/gerber.ts';
import { apertureImage, rectangleSweep, translate } from './aperture.ts';
import { Painter } from './boolean.ts';
import { checkBlockCuts, regionContour } from './contour.ts';
import { stroke, tolerance } from './curves.ts';
import type { GeometryOptions, Polygon } from './types.ts';

/** §4.9–12。解析器已依次展开 AB/SR、合成变换并翻转极性，不能再次变换轨迹。 */
export function renderLayer(
  file: GerberFile,
  options: GeometryOptions & { warnings?: string[] } = {},
): Polygon[] {
  const nm = tolerance(options);
  const painter = new Painter();
  const cache = new Map<GerberAperture, { key: string; image: Polygon[] }>();
  const verifiedBlocks = new Set<number>();
  let line: number | undefined;
  const warn = (reason: string) =>
    options.warnings?.push(`${options.fileName ?? 'Gerber'}:${line} ${reason}`);
  function checkBlock(id: number) {
    if (verifiedBlocks.has(id)) return;
    const block = file.apertures.get(id);
    if (block?.kind !== 'block') throw new Error('缺少 AB 光圈块定义');
    verifiedBlocks.add(id);
    for (const source of block.objects) {
      if (source.kind !== 'region') continue;
      if (source.blockFlash) {
        checkBlock(source.blockFlash.id);
        continue;
      }
      for (const contour of source.contours) {
        line = contour[0]?.line ?? source.line;
        checkBlockCuts(contour);
      }
    }
  }
  try {
    for (const obj of file.objects) {
      line = obj.line;
      const add = obj.polarity === 'dark';
      if (obj.kind === 'region') {
        if (obj.blockFlash) checkBlock(obj.blockFlash.id);
        // §4.10.1 每个轮廓独立填充，轮廓间取并集。
        for (const contour of obj.contours) {
          line = contour[0]?.line ?? obj.line;
          painter.paint(add, regionContour(contour, nm, !!obj.blockFlash, warn));
        }
        continue;
      }
      const { aperture, transform: t } = obj;
      if (aperture.kind === 'block') throw new Error('AB 光圈块未展开');
      if (obj.kind !== 'flash') {
        if (aperture.kind === 'C' && !aperture.hole) {
          painter.paint(add, stroke(obj, (aperture.diameter * t.scale) / 2, nm));
          continue;
        }
        if (aperture.kind !== 'R' || aperture.hole || obj.kind === 'arc')
          throw new Error('仅支持实心圆光圈绘制直线或圆弧、旧式实心矩形光圈绘制直线');
      }
      const key = `${t.mirror}/${t.rotation}/${t.scale}`;
      let entry = cache.get(aperture);
      if (entry?.key !== key) {
        entry = { key, image: apertureImage(aperture, t, nm) };
        cache.set(aperture, entry);
      }
      painter.paint(
        add,
        obj.kind === 'flash'
          ? translate(entry.image, obj.position)
          : [rectangleSweep(entry.image[0]!, obj.start, obj.end)],
      );
    }
    return painter.finish();
  } catch (error) {
    throw new ParseError({
      code: 'GERBER_GEOMETRY',
      file: options.fileName ?? 'Gerber',
      line,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
