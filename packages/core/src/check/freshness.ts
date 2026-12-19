import { difference, offset } from '../geometry/boolean.ts';
import { renderLayer } from '../geometry/layer.ts';
import { renderDrills } from '../geometry/drills.ts';
import { area, boundsOf } from '../geometry/measure.ts';
import { spatialIndex } from '../geometry/spatial.ts';
import type { Bounds, Polygon } from '../geometry/types.ts';
import { mergeDrillFiles } from '../parsers/merge-drill-files.ts';
import { groupBy } from './common.ts';
import { regionOf, type FindingDraft } from './findings.ts';
import { plating } from './layers.ts';
import { layerFiles, displayLayer, type ProductionPackage } from './package.ts';
import { UnionFind } from './union-find.ts';

// 两次渲染各有 1 μm 弦高误差，另留 1 μm 给坐标舍入。
// 先内缩再外扩，去掉薄片。布尔运算的取整细丝可能连在真实差异上，不去掉会把范围拉到几毫米外。
const toleranceNm = 3000;
function regions(a: Polygon[], b: Polygon[]) {
  const pieces = [...difference(a, b), ...difference(b, a)]
    .flatMap((p) => offset(offset([p], -toleranceNm / 2), toleranceNm / 2))
    .map((p, i) => ({ i, bounds: boundsOf(p.outer), area: area(p) }));
  const groups = new UnionFind(pieces.length);
  const search = spatialIndex(pieces);
  // 合并相距一毫米内的差异，避免一个开口的两侧各报一次。
  const gap = 1000000;
  for (const { i, bounds: d } of pieces) {
    for (const item of search({
      minX: d.minX - gap,
      minY: d.minY - gap,
      maxX: d.maxX + gap,
      maxY: d.maxY + gap,
    }))
      if (item.i < i) groups.join(i, item.i);
  }
  return [...groupBy(pieces, (p) => groups.find(p.i)).values()]
    .map((group) => {
      const box: Bounds = { ...group[0]!.bounds };
      let total = 0;
      for (const { area, bounds: b } of group) {
        box.minX = Math.min(box.minX, b.minX);
        box.minY = Math.min(box.minY, b.minY);
        box.maxX = Math.max(box.maxX, b.maxX);
        box.maxY = Math.max(box.maxY, b.maxY);
        total += area;
      }
      return { ...regionOf(box), area_mm2: total / 1e12 };
    })
    .sort((l, r) => r.area_mm2 - l.area_mm2);
}

export function checkFreshness(
  pack: ProductionPackage,
  current: ProductionPackage,
  blocked: Set<string>,
  out: FindingDraft[],
  warnings?: string[],
) {
  let checked = 0;
  const skipped: string[] = [];
  function compare(key: string, a: Polygon[], b: Polygon[]) {
    const changed = regions(a, b);
    const region = changed[0];
    if (!region) return;
    const total = changed.reduce((n, r) => n + r.area_mm2, 0);
    const layer = displayLayer(key);
    const largest = changed.slice(0, 5);
    const at = {
      x_mm: (region.min.x_mm + region.max.x_mm) / 2,
      y_mm: (region.min.y_mm + region.max.y_mm) / 2,
    };
    out.push({
      code: 'F4',
      severity: ['GTO', 'GBO', 'GDL'].includes(key) ? 'warning' : 'error',
      kind: 'stale_layer',
      layer,
      at,
      region,
      regions: largest.slice(1),
      nets: [],
      refs: [],
      message: `文件可能过期，${layer} 有 ${changed.length} 处差异，共 ${Number(total.toPrecision(5))} mm²`,
      evidence: {
        regionCount: changed.length,
        totalArea_mm2: total,
        largest,
        tolerance_mm: toleranceNm / 1e6,
      },
      hint: '坐标为最大差异区域中心。核对图中标出的区域，重新导出整套生产文件。',
    });
  }
  const actual = layerFiles(pack),
    expected = layerFiles(current);
  for (const key of new Set([...actual.keys(), ...expected.keys()])) {
    if (key === 'GDD') continue;
    if (blocked.has(key)) {
      skipped.push(key);
      continue;
    }
    checked++;
    const a = actual.get(key),
      b = expected.get(key);
    // 已展开的成像命令（含光圈和极性）完全相同时，异或必为空。
    if (a && b && JSON.stringify(a.gerber.objects) === JSON.stringify(b.gerber.objects)) continue;
    compare(
      key,
      a ? renderLayer(a.gerber, { fileName: a.fileName, warnings }) : [],
      b ? renderLayer(b.gerber, { fileName: b.fileName, warnings }) : [],
    );
  }
  // 按金属化属性及跨层范围合并重复钻孔，允许同一批孔拆成多份文件。
  const group = (p: ProductionPackage) =>
    groupBy(p.drills, (f) => {
      const pair = f.layerPair;
      return plating(f) + (pair && pair !== 'through' ? `-${pair.from}-${pair.to}` : '');
    });
  const left = group(pack),
    right = group(current);
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    if (blocked.has('DRILL') || blocked.has(key.split('-')[0]!)) {
      skipped.push(key);
      continue;
    }
    checked++;
    compare(
      key,
      renderDrills(mergeDrillFiles(left.get(key) ?? [])),
      renderDrills(mergeDrillFiles(right.get(key) ?? [])),
    );
  }
  return {
    checked,
    skipped: skipped.length,
    note:
      '逐层成像异或，忽略厚度不足 0.003 mm 的离散与舍入薄片，间隔 ≤1 mm 合并，每层标出最大的五处。钻孔按金属化与层对合并，不比 GDD。' +
      (skipped.length ? '因 F1 或 F3 跳过 ' + skipped.join('、') : ''),
  };
}
