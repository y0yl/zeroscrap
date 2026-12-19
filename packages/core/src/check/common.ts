import type { Bounds, Point } from '../geometry/types.ts';
import type { PhysicalBoard, PhysicalHole } from './physical.ts';
import { layerName, type ReferenceHole, type ReferencePin } from './reference.ts';

/** 孔位比对容差，与几何核对的中心容差一致（PLAN §7）。 */
export const holeToleranceNm = 10_000;

const noNetPrefix = '\0';
const pinLabel = ({ ref, pin }: ReferencePin) => `${ref || '（自由焊盘）'}.${pin}`;

/** 无网络的引脚各自成为一个内部网络，彼此和其他网络都应绝缘。 */
export function netKey(pin: ReferencePin): string {
  return pin.net ?? `${noNetPrefix}${pinLabel(pin)}@${pin.at.x},${pin.at.y}`;
}

export function netLabel(key: string): string {
  return key.startsWith(noNetPrefix) ? `（无网络）${key.slice(1, key.lastIndexOf('@'))}` : key;
}

export const refOf = pinLabel;

export function around({ x, y }: Point, r = 0): Bounds {
  return { minX: x - r, maxX: x + r, minY: y - r, maxY: y + r };
}

export const uniqueSorted = (items: Iterable<string>) => [...new Set(items)].sort();

export function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

export const boardLayerName = (board: PhysicalBoard, layer: number | null) =>
  layer === null ? null : layerName(layer, board.copperLayers);

export function findHole(
  holes: readonly PhysicalHole[],
  wanted: ReferenceHole,
): PhysicalHole | undefined {
  return holes.find(
    (h) =>
      h.plated &&
      h.from <= wanted.from &&
      h.to >= wanted.to &&
      Math.hypot(h.at.x - wanted.at.x, h.at.y - wanted.at.y) <= holeToleranceNm,
  );
}

/** 一个引脚在一层上的落点。 */
export interface Landing {
  net: string;
  ref: string;
  layer: number;
  at: Point;
  node: number;
}
