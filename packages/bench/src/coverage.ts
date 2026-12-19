import {
  boundsOf,
  classifyFile,
  parseBom,
  parseExcellon,
  parseGerber,
  parseIpcD356,
  parsePickAndPlace,
  unzipPackage,
  type DesignReference,
  type GerberFile,
  type Point,
  renderLayer,
  layerName,
} from '@zeroscrap/core';
import { fileBytes, type ProductionExport } from '@zeroscrap/eda';

export interface FileParse {
  name: string;
  parser: 'gerber' | 'excellon' | 'ipc-d-356' | 'pnp' | 'bom' | 'none';
  /** 解析失败的原因。parser 为 none 的文件没有对应的解析器，不计入解析率。 */
  error?: string;
}

/** 一块板的全部导出文件逐个解析，一个失败不影响其余。 */
export function parseEveryFile(source: ProductionExport): FileParse[] {
  const results: FileParse[] = [];
  const attempt = (name: string, parser: FileParse['parser'], parse: () => unknown) => {
    try {
      parse();
      results.push({ name, parser });
    } catch (error) {
      results.push({ name, parser, error: error instanceof Error ? error.message : String(error) });
    }
  };
  const bytes = (key: string) => fileBytes(source.files[key], key);
  for (const { name, bytes: content } of unzipPackage(bytes('gerber'), 'gerber.zip')) {
    const role = classifyFile(name);
    if (role.kind === 'ignored') results.push({ name, parser: 'none' });
    else if (role.kind === 'drill') attempt(name, 'excellon', () => parseExcellon(content, name));
    else attempt(name, 'gerber', () => parseGerber(content, name));
  }
  attempt('board.ipc356', 'ipc-d-356', () => parseIpcD356(bytes('ipcD356a'), 'board.ipc356'));
  for (const [key, name] of [
    ['pnpCsv', 'pnp.csv'],
    ['pnpXlsx', 'pnp.xlsx'],
  ] as const)
    attempt(name, 'pnp', () => parsePickAndPlace(bytes(key), name));
  for (const [key, name] of [
    ['bomCsv', 'bom.csv'],
    ['bomXlsx', 'bom.xlsx'],
  ] as const)
    attempt(name, 'bom', () => parseBom(bytes(key), name));
  return results;
}

export interface PadAccuracy {
  compared: number;
  maxErrorMm: number;
  /** 没有在对应铜层找到焊盘图形的引脚。 */
  missing: string[];
}

/**
 * 焊盘中心误差：每个引脚到对应铜层最近的焊盘闪绘中心的距离。
 * 自定义外形的焊盘以填充区域写出，用区域外框的中心比较（期望一侧同样取外框中心）。
 */
export function padAccuracy(
  source: ProductionExport,
  reference: DesignReference,
  searchMm = 0.1,
): PadAccuracy {
  const layers = new Map<number, { flashes: Point[]; regions: Point[] }>();
  const middle = (b: ReturnType<typeof boundsOf>): Point => ({
    x: (b.minX + b.maxX) / 2,
    y: (b.minY + b.maxY) / 2,
  });
  for (const { name, bytes } of unzipPackage(
    fileBytes(source.files.gerber, 'gerber'),
    'gerber.zip',
  )) {
    const role = classifyFile(name);
    if (role.kind !== 'copper') continue;
    const layer =
      role.side === 'inner' ? role.index + 1 : role.side === 'top' ? 1 : reference.copperLayers;
    const gerber: GerberFile = parseGerber(bytes, name);
    const flashes: Point[] = [];
    const regions: Point[] = [];
    for (const o of gerber.objects) {
      if (o.kind === 'flash') flashes.push(o.position);
      else if (o.kind === 'region')
        for (const p of renderLayer({ ...gerber, objects: [o] }))
          regions.push(middle(boundsOf(p.outer)));
    }
    layers.set(layer, { flashes, regions });
  }
  const result: PadAccuracy = { compared: 0, maxErrorMm: 0, missing: [] };
  const nearest = (p: Point, list: Point[]) =>
    list.reduce((min, q) => Math.min(min, Math.hypot(p.x - q.x, p.y - q.y)), Infinity) / 1e6;
  for (const pin of reference.pins)
    for (const layer of pin.layers) {
      const drawn = layers.get(layer);
      if (!drawn) continue;
      let error = nearest(pin.at, drawn.flashes);
      if (error > searchMm && pin.shape)
        error = nearest(middle(boundsOf(pin.shape.outer)), drawn.regions);
      if (error > searchMm) {
        result.missing.push(`${pin.ref}.${pin.pin} ${layerName(layer, reference.copperLayers)}`);
        continue;
      }
      result.compared++;
      result.maxErrorMm = Math.max(result.maxErrorMm, error);
    }
  return result;
}

/** 语料覆盖到的格式特征，写进 docs/formats.md 的依据。 */
export function formatTraits(source: ProductionExport): Record<string, unknown> {
  const names = unzipPackage(fileBytes(source.files.gerber, 'gerber'), 'gerber.zip').map(
    (f) => f.name,
  );
  const pnp = parsePickAndPlace(fileBytes(source.files.pnpCsv, 'pnpCsv'), 'pnp.csv').records;
  const bom = parseBom(fileBytes(source.files.bomCsv, 'bomCsv'), 'bom.csv').records;
  const cells = bom
    .filter((r) => r.designators.length > 1)
    .map((r) => r.cells.find((cell) => r.designators.every((d) => cell.includes(d))) ?? '');
  return {
    innerLayers: names.filter((n) => /\.G\d+$/i.test(n)),
    bottomPaste: names.some((n) => /\.GBP$/i.test(n)),
    topParts: pnp.filter((r) => r.layer === 'T').length,
    bottomParts: pnp.filter((r) => r.layer === 'B').length,
    multiDesignatorRows: cells.length,
    designatorSeparators: [
      ...new Set(cells.flatMap((c) => c.replace(/[A-Za-z0-9_]+/g, '\0').split('\0'))),
    ].filter(Boolean),
  };
}
