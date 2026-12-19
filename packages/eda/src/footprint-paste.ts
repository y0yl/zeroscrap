import { union, type Point, type ReferenceComponent } from '@zeroscrap/core';
import { toNm } from './expected-geometry.ts';
import { parsePolygonPath } from './poured.ts';
import { record, str } from './verification.ts';

interface LocalPaste {
  fills: { top: boolean; path: Point[]; location: string }[];
  complete: boolean;
}

// 4.1.128 getDocumentSource：每行是 JSON 头 || JSON 体 |，末行可省略终止符。
function parseSource(source: string, uuid: string, warnings: string[]): LocalPaste {
  const fills: LocalPaste['fills'] = [];
  let complete = true;
  const lines = source.trimEnd().split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const location = `data.json footprints[${uuid}] 源码第 ${i + 1} 行`;
    try {
      const split = line.indexOf('||');
      if (split < 0 || (i < lines.length - 1 && !line.endsWith('|')))
        throw new Error('封装记录分隔符缺失');
      const header = record(JSON.parse(line.slice(0, split)), '头');
      const body = record(JSON.parse(line.slice(split + 2).replace(/\|$/, '')), '体');
      const type = str(header.type, 'type');
      if (type === 'ACTIVE_LAYER') continue;
      if (type === 'FILL' && !Number.isInteger(body.layerId)) throw new Error('FILL 层号无效');
      if (body.layerId !== 7 && body.layerId !== 8) continue;
      if (type !== 'FILL') throw new Error(`不支持的钢网图元 ${type}`);
      // 实测 SOLID 的边界就是 path，无需按 width 外扩。只接受单轮廓的 L 折线。
      if (body.fillStyle !== undefined && body.fillStyle !== 'SOLID')
        throw new Error('不支持的钢网填充样式');
      const paths = body.path;
      if (!Array.isArray(paths) || paths.length !== 1 || !Array.isArray(paths[0]))
        throw new Error('钢网 FILL 需要单轮廓');
      const path: unknown[] = paths[0];
      if (path[2] !== 'L' || path.some((v) => typeof v === 'string' && v !== 'L'))
        throw new Error('不支持的钢网路径，仅支持 L 折线');
      fills.push({ top: body.layerId === 7, path: parsePolygonPath(path, 'FILL.path'), location });
    } catch (e) {
      complete = false;
      warnings.push(`${location}：${String(e)}`);
    }
  }
  return { fills, complete };
}

/** 同一封装只解析一次。局部 mm 坐标先镜像、再旋转，最后平移到板上。 */
export function footprintPaste(footprints: unknown, warnings: string[]) {
  const cache = new Map<string, LocalPaste>();
  return (uuid: unknown, component: ReferenceComponent) => {
    if (typeof uuid !== 'string' || !footprints || typeof footprints !== 'object') return;
    let local = cache.get(uuid);
    if (!local) {
      const entry = (footprints as Record<string, unknown>)[uuid];
      if (!entry || typeof entry !== 'object' || !('source' in entry) || entry.source === null)
        return;
      if (typeof entry.source !== 'string' || !entry.source.trim()) {
        warnings.push(`data.json footprints[${uuid}] 源码第 1 行：封装源码无效`);
        return;
      }
      local = parseSource(entry.source, uuid, warnings);
      cache.set(uuid, local);
    }
    const flipped = component.side === 'B';
    const origin = component.origin!;
    const angle = (component.rotation! * Math.PI) / 180;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const place = ({ x, y }: Point) => {
      if (flipped) y = -y;
      const p = toNm({ x: x * c - y * s, y: x * s + y * c });
      return { x: origin.x + p.x, y: origin.y + p.y };
    };
    const paste: NonNullable<ReferenceComponent['paste']> = {
      top: [],
      bottom: [],
      complete: local.complete,
    };
    for (const { top, path, location } of local.fills) {
      try {
        const polygons = union([{ outer: path.map(place), holes: [] }]);
        if (!polygons.length) throw new Error('钢网轮廓没有面积');
        paste[top !== flipped ? 'top' : 'bottom'].push(...polygons);
      } catch (e) {
        paste.complete = false;
        warnings.push(`${location}（${component.ref}）：${String(e)}`);
      }
    }
    component.paste = paste;
  };
}
