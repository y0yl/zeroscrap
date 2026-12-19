import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

import {
  area,
  extractBoardProfile,
  mergeDrillFiles,
  parseExcellon,
  parseGerber,
  renderDrills,
  renderLayer,
  renderSvg,
  splitIslands,
  type ExcellonFile,
  type Polygon,
  type SvgLayer,
} from '@zeroscrap/core';

// 开发预览只按扩展名配色。叠加顺序为铜、阻焊开窗、钢网、丝印。
const sides = [
  { name: 'top', title: '顶面', extensions: ['GTL', 'GTS', 'GTP', 'GTO'] },
  { name: 'bottom', title: '底面', extensions: ['GBL', 'GBS', 'GBP', 'GBO'] },
];

function layerKind(ext: string): SvgLayer['kind'] {
  if (/^G(?:[TB]L|P?\d+)$/.test(ext)) return 'copper';
  if (/^G[TB]S$/.test(ext)) return 'mask';
  if (/^G[TB]P$/.test(ext)) return 'paste';
  if (/^G[TB]O$/.test(ext)) return 'silk';
  if (ext === 'GKO') return 'outline';
  if (/^(DRL|XLN|XNC)$/.test(ext)) return 'drill';
  if (/^G(DD|DL|BR|BX|M\d+)$/.test(ext)) return 'other';
  return undefined;
}

async function renderPackage(input: string, output: string) {
  const files = (await readdir(input, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const layers = new Map<string, SvgLayer[]>();
  const drillFiles: ExcellonFile[] = [];
  let profile: Polygon | undefined;
  await mkdir(output, { recursive: true });
  console.log('文件\t对象数\t铜岛数\t面积 (mm²)\t耗时 (ms)');
  for (const fileName of files) {
    const ext = extname(fileName).slice(1).toUpperCase();
    const kind = layerKind(ext);
    if (!kind) continue;
    const start = performance.now();
    const bytes = await readFile(join(input, fileName));
    let count: number;
    let polygons: Polygon[];
    if (kind === 'drill') {
      const drill = parseExcellon(bytes, fileName);
      drillFiles.push(drill);
      count = drill.holes.length + drill.slots.length + drill.routes.length;
      polygons = renderDrills(drill, { fileName });
    } else {
      const file = parseGerber(bytes, fileName);
      count = file.objects.length;
      polygons = renderLayer(file, { fileName });
      if (kind === 'outline') {
        if (profile) throw new Error('目录中存在多个 GKO 文件，无法确定叠加图板框');
        profile = extractBoardProfile(file, { fileName });
      }
    }
    const islands = kind === 'copper' ? splitIslands(polygons).length : '—';
    const areaMm2 = polygons.reduce((sum, polygon) => sum + area(polygon), 0) / 1e12;
    const layer = { id: fileName, kind, polygons };
    layers.set(ext, [...(layers.get(ext) ?? []), layer]);
    // 单层图通常在白色画布上查看，叠加到深色板材时才用白色丝印。
    const standalone = kind === 'silk' ? { ...layer, color: '#345265' } : layer;
    await writeFile(join(output, fileName + '.svg'), renderSvg([standalone], { title: fileName }));
    const elapsedMs = performance.now() - start;
    console.log([fileName, count, islands, areaMm2.toFixed(6), elapsedMs.toFixed(2)].join('\t'));
  }
  if (layers.size === 0) throw new Error('输入目录中没有可识别的 Gerber 或钻孔文件');

  // 同一过孔可能同时出现在通孔和 Via 文件，预览时合并来源。
  const drills = renderDrills(mergeDrillFiles(drillFiles));
  for (const { name, title, extensions } of sides) {
    const stack = extensions.flatMap((ext) => layers.get(ext) ?? []);
    const svg = renderSvg(stack, { title, profile, drills, mirror: name === 'bottom' });
    await writeFile(join(output, name + '.svg'), svg);
  }
}

const [, , input, output] = process.argv;
try {
  if (!input || !output || process.argv.length !== 4)
    throw new Error('用法：npm run render -- <生产包目录> <输出目录>');
  await renderPackage(input, output);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
