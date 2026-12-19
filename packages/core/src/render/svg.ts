import { boundsOf } from '../geometry/measure.ts';
import type { Bounds, Polygon, Ring } from '../geometry/types.ts';

const colors = {
  copper: '#c57b32',
  mask: '#f0bf57', // Gerber 阻焊图形表示开窗
  paste: '#b3c4d3',
  silk: '#fafaf3',
  outline: '#227365',
  drill: '#293648',
  other: '#3371a9',
};

export interface SvgLayer {
  id: string;
  polygons: readonly Polygon[];
  kind?: keyof typeof colors;
  title?: string;
  /** 自定义颜色只接受 #RGB 或 #RRGGBB，禁止外部资源引用。 */
  color?: string;
}

export interface SvgHighlight extends Bounds {
  title?: string;
}

export interface SvgOptions {
  title?: string;
  /** 板材底色，按中心线轮廓及内槽填充。 */
  profile?: Polygon;
  /** 叠加图中穿透板材和图层的孔。单独展示孔形时用 kind: 'drill' 的图层。 */
  drills?: readonly Polygon[];
  /** 从底面观察时左右翻转。 */
  mirror?: boolean;
  highlights?: readonly SvgHighlight[];
  /** 在孔和铜层上方绘制的折线，坐标为纳米。 */
  polylines?: readonly { points: Ring; title: string }[];
  /** 默认四周各留 0.5 mm，其余几何数据均用纳米。 */
  marginMm?: number;
  /** 路径坐标保留的小数位（mm）。默认 6 位，即纳米，不取舍。 */
  decimals?: number;
}

function escapeXml(text: string): string {
  return text
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function title(text?: string): string {
  return text === undefined ? '' : `<title>${escapeXml(text)}</title>`;
}

const mm = (nm: number) => nm / 1_000_000;

function path(ring: Ring, unit: number): string {
  const at = (nm: number) => mm(Math.round(nm / unit) * unit);
  return 'M' + ring.map(({ x, y }) => `${at(x)} ${at(y)}`).join('L') + 'Z';
}

// 每个外框和它的洞共用一个路径。分开绘制不同多边形，重叠时不互相抵消。
function paths(polygons: readonly Polygon[], unit: number): string {
  return polygons
    .map(
      ({ outer, holes }) =>
        `<path d="${[outer, ...holes].map((ring) => path(ring, unit)).join('')}"/>`,
    )
    .join('\n');
}

function rect({ minX, minY, maxX, maxY }: Bounds): string {
  return `x="${mm(minX)}" y="${mm(minY)}" width="${mm(maxX - minX)}" height="${mm(maxY - minY)}"`;
}

function frame(layers: readonly SvgLayer[], options: SvgOptions): Bounds {
  const margin = Math.round((options.marginMm ?? 0.5) * 1_000_000);
  if (!Number.isSafeInteger(margin) || margin < 0) throw new RangeError('SVG 留白必须为非负有限值');
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  function include(box: Bounds) {
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
  }
  if (options.profile) include(boundsOf(options.profile.outer));
  for (const layer of layers)
    for (const polygon of layer.polygons) include(boundsOf(polygon.outer));
  for (const drill of options.drills ?? []) include(boundsOf(drill.outer));
  for (const box of options.highlights ?? []) include(box);
  for (const line of options.polylines ?? [])
    if (line.points.length) include(boundsOf(line.points));
  // 空层也应是能单独打开的 SVG。
  if (minX === Infinity) return { minX: 0, minY: 0, maxX: 1_000_000, maxY: 1_000_000 };
  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin };
}

/** 按输入顺序由下至上绘制，一个 SVG 用户单位对应 1 mm。 */
export function renderSvg(layers: readonly SvgLayer[], options: SvgOptions = {}): string {
  const box = frame(layers, options);
  const decimals = options.decimals ?? 6;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6)
    throw new RangeError('SVG 小数位必须是 0 到 6 的整数');
  const unit = 10 ** (6 - decimals);
  const width = mm(box.maxX - box.minX);
  const height = mm(box.maxY - box.minY);
  const x = mm(options.mirror ? box.maxX : -box.minX);
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}" fill-rule="evenodd">`,
    title(options.title),
    `<g transform="translate(${x} ${mm(box.maxY)}) scale(${options.mirror ? -1 : 1} -1)">`,
  ];
  if (options.drills?.length) {
    // 用亮度遮罩挖空，避免用背景色盖住孔。遮罩与图形使用相同的局部坐标。
    svg.push(
      `<defs><mask id="zs-drill-mask" maskUnits="userSpaceOnUse" ${rect(box)}>`,
      `<rect ${rect(box)} fill="#fff"/>`,
      `<g id="zs-drills" fill="#000">${paths(options.drills, unit)}</g>`,
      '</mask></defs>',
      '<g mask="url(#zs-drill-mask)">',
    );
  }
  if (options.profile) {
    svg.push(`<g id="zs-profile" fill="#104b40">${paths([options.profile], unit)}</g>`);
  }
  const ids = new Set(['zs-drill-mask', 'zs-drills', 'zs-profile', 'zs-highlights']);
  for (const layer of layers) {
    const color = layer.color ?? colors[layer.kind ?? 'other'];
    if (!/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(color)) throw new RangeError('SVG 颜色格式错误');
    const base = escapeXml(layer.id).replace(/\s/g, '_') || 'layer';
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    svg.push(
      `<g id="${id}" fill="${color}">${title(layer.title)}${paths(layer.polygons, unit)}</g>`,
    );
  }
  if (options.drills?.length) svg.push('</g>');
  if (options.highlights?.length) {
    svg.push('<g id="zs-highlights" fill="none" stroke="#ff344b" stroke-width="0.15">');
    for (const highlight of options.highlights) {
      svg.push(`<rect ${rect(highlight)}>${title(highlight.title)}</rect>`);
    }
    svg.push('</g>');
  }
  for (const line of options.polylines ?? []) {
    if (!line.points.length) continue;
    const points = line.points.map((p) => `${mm(p.x)},${mm(p.y)}`).join(' ');
    svg.push(
      `<polyline points="${points}" fill="none" stroke="#00efff" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round">${title(line.title)}</polyline>`,
    );
  }
  svg.push('</g>', '</svg>');
  return svg.join('\n');
}
