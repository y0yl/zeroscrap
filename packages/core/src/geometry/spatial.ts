import type { Bounds, Island } from './types.ts';

interface Bounded {
  bounds: Bounds;
}
interface Branch<T> extends Bounded {
  children: (T | Branch<T>)[];
}

function intersects(a: Bounds, b: Bounds) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

// 静态 R 树，按 STR（Sort-Tile-Recursive）自底向上装填。边界相接也是候选。
export function spatialIndex<T extends Bounded>(items: readonly T[]) {
  const capacity = 16;
  let level: (T | Branch<T>)[] = [...items];
  while (level.length > capacity) {
    const next: Branch<T>[] = [];
    const width = capacity * Math.ceil(Math.sqrt(level.length / capacity));
    level.sort(({ bounds: a }, { bounds: b }) => a.minX + a.maxX - (b.minX + b.maxX));
    for (let offset = 0; offset < level.length; offset += width) {
      const strip = level
        .slice(offset, offset + width)
        .sort(({ bounds: a }, { bounds: b }) => a.minY + a.maxY - (b.minY + b.maxY));
      for (let i = 0; i < strip.length; i += capacity) {
        const children = strip.slice(i, i + capacity);
        const bounds = { ...children[0]!.bounds };
        for (const { bounds: b } of children) {
          bounds.minX = Math.min(bounds.minX, b.minX);
          bounds.minY = Math.min(bounds.minY, b.minY);
          bounds.maxX = Math.max(bounds.maxX, b.maxX);
          bounds.maxY = Math.max(bounds.maxY, b.maxY);
        }
        next.push({ bounds, children });
      }
    }
    level = next;
  }
  return function search(box: Bounds): T[] {
    const found: T[] = [];
    function visit(nodes: (T | Branch<T>)[]) {
      for (const node of nodes) {
        if (!intersects(box, node.bounds)) continue;
        if ('children' in node) visit(node.children);
        else found.push(node);
      }
    }
    visit(level);
    return found;
  };
}

/** 返回按外接框查询候选铜岛的函数，精确覆盖仍由调用方做点/多边形判定。 */
export function indexIslands(islands: readonly Island[]): (box: Bounds) => Island[] {
  return spatialIndex(islands);
}
