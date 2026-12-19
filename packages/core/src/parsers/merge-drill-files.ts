import type {
  DrillEvidence,
  DrillHole,
  DrillPoint,
  DrillRoute,
  DrillSlot,
  DrillTool,
  DrillWarning,
  ExcellonFile,
  MergedDrill,
  MergedDrills,
} from '../model/excellon.ts';

// docs/formats.md §1：12 mil 过孔导出与精确换算相差 250 nm。
// 取孔径按 0.001 mm 舍入的半步 500 nm，位置仍按整数纳米精确比较。
const diameterToleranceNm = 500;

function pointKey(point: DrillPoint): string {
  return point.xNm + ',' + point.yNm;
}

function undirected(forward: string, reverse: string): string {
  return forward < reverse ? forward : reverse;
}

function slotKey({ start, end }: DrillSlot): string {
  const a = pointKey(start);
  const b = pointKey(end);
  return undirected(a + ':' + b, b + ':' + a);
}

// XNC §2.5、§3.12–3.14。只合并整条路径，反向走刀需同时反转段序和弧向。
// 起止点相同、弧线不同的两条路径不能仅凭端点去重。
function routeKey(route: DrillRoute): string {
  const forward = [pointKey(route.start)];
  const reverse: string[] = [];
  for (const segment of route.segments) {
    let f = 'L',
      r = 'L';
    if (segment.kind === 'arc') {
      const arc = pointKey(segment.center) + ',' + segment.radiusNm + ',';
      f = arc + (segment.clockwise ? 'CW' : 'CCW');
      r = arc + (segment.clockwise ? 'CCW' : 'CW');
    }
    forward.push(f + ':' + pointKey(segment.end));
    reverse.push(r + ':' + pointKey(segment.start));
  }
  reverse.push(pointKey(route.segments.at(-1)?.end ?? route.start));
  return undirected(forward.join(':'), reverse.reverse().join(':'));
}

interface Group<T> {
  object: MergedDrill<T>;
  min: number;
  max: number;
  span: DrillEvidence['span'];
  conflict: boolean;
}

// 同一数字层对还要核对盲、埋、通孔限定。未知和已知不互相覆盖，
// 仅在双方都缺少同一项证据时保留该项未知。文件内有冲突时禁止跨文件推断。
function compatibleLayers<T>(group: Group<T>, file: ExcellonFile, span: DrillEvidence['span']) {
  if (group.span && span && group.span !== span) return false;
  const a = group.object.layerPair;
  const b = file.layerPair;
  if (a === b) return true;
  if (!a || !b) return false;
  if (a === 'through') return b !== 'through' && b.from === 1;
  if (b === 'through') return a.from === 1;
  return a.from === b.from && a.to === b.to;
}

function mergeObjects<T extends DrillTool>(
  files: readonly ExcellonFile[],
  objects: (file: ExcellonFile) => readonly T[],
  key: (item: T) => string,
  warnings: DrillWarning[],
): MergedDrill<T>[] {
  const merged: MergedDrill<T>[] = [];
  const positions = new Map<string, Group<T>[]>();
  for (const [fileIndex, file] of files.entries()) {
    // 文件内的两次加工可能落在不同的跨文件分组。单独按位置记录本文件
    // 出现过的不同孔径（XNC §3.4 至多 99 把刀），无需反复遍历全部来源。
    const seen = new Map<string, number[]>();
    const span = file.evidence.find((item) => item.span)?.span;
    const conflict = file.warnings.some(
      (w) => w.code === 'EXCELLON_PLATING_CONFLICT' || w.code === 'EXCELLON_LAYER_PAIR_CONFLICT',
    );
    for (const item of objects(file)) {
      const { tool, line, diameterNm } = item;
      const source = { fileIndex, fileName: file.fileName, tool, line, diameterNm };
      const location = key(item);
      const groups = positions.get(location) ?? [];
      function warn(code: string, reason: string) {
        warnings.push({ file: file.fileName, line, code: 'EXCELLON_' + code, reason, count: 1 });
      }
      const diameters = seen.get(location);
      if (diameters) {
        if (diameters.some((d) => Math.abs(d - diameterNm) <= diameterToleranceNm))
          warn('DUPLICATE_HIT', '同一文件重复钻孔或铣削，已保留全部来源');
        if (!diameters.includes(diameterNm)) diameters.push(diameterNm);
      } else {
        seen.set(location, [diameterNm]);
      }
      // 容差不具传递性，必须满足整组极差，而非只比较第一个来源。
      const near = groups.filter(
        (g) =>
          diameterNm - g.min <= diameterToleranceNm && g.max - diameterNm <= diameterToleranceNm,
      );
      const match = near.find((group) => {
        if (group.object.sources[0]?.fileIndex === fileIndex) return true;
        return (
          !conflict &&
          !group.conflict &&
          file.plated === group.object.plated &&
          compatibleLayers(group, file, span)
        );
      });
      if (!match) {
        if (groups.length) {
          if (!near.length)
            warn(
              'DIAMETER_MISMATCH',
              '同一位置的孔径差超过 ' + diameterToleranceNm + ' 纳米，分别保留',
            );
          else if (near.every((g) => g.object.plated !== file.plated))
            warn('PLATING_MISMATCH', '同一位置的金属化状态不同，分别保留');
          else if (conflict || near.some((g) => g.conflict))
            warn('EVIDENCE_CONFLICT', '同一位置有来源的证据矛盾，分别保留');
          else warn('LAYER_PAIR_MISMATCH', '同一位置的层对或跨层范围不同，分别保留');
        }
        const object = {
          ...item,
          plated: file.plated,
          layerPair: file.layerPair,
          sources: [source],
        };
        merged.push(object);
        groups.push({ object, min: diameterNm, max: diameterNm, span, conflict });
        positions.set(location, groups);
        continue;
      }
      const object = match.object;
      object.sources.push(source);
      match.min = Math.min(match.min, diameterNm);
      match.max = Math.max(match.max, diameterNm);
      match.span ??= span;
      if (object.layerPair === 'through') object.layerPair = file.layerPair;
    }
  }
  return merged;
}

export function mergeDrillFiles(files: readonly ExcellonFile[]): MergedDrills {
  const warnings = files.flatMap((file) => file.warnings);
  const holes = mergeObjects<DrillHole>(files, (file) => file.holes, pointKey, warnings);
  const slots = mergeObjects(files, (file) => file.slots, slotKey, warnings);
  const routes = mergeObjects(files, (file) => file.routes, routeKey, warnings);
  return { holes, slots, routes, warnings };
}
