import { annulus, snap } from '../geometry/curves.ts';
import type { Point, Polygon } from '../geometry/types.ts';
import type { IpcD356File, IpcTestPoint } from '../parsers/ipc-d-356.ts';
import { groupBy } from './common.ts';
import type { ProductionPackage } from './package.ts';
import type { DesignReference, ReferenceHole, ReferencePin } from './reference.ts';

// IPC 只有尺寸和角度，按圆或矩形估算外框。电气落位仍只用测试点。
function padShape(p: IpcTestPoint, at: Point, unit: IpcD356File['angleUnit']): Polygon | undefined {
  if (!p.padXNm) return;
  if (!p.padYNm) return annulus(at, p.padXNm / 2, 0, 1000);
  const a = (p.rotation ?? 0) * (unit === 'deg' ? Math.PI / 180 : 1);
  const dx = p.padXNm / 2,
    dy = p.padYNm / 2;
  const place = (x: number, y: number) =>
    snap(at.x + x * Math.cos(a) - y * Math.sin(a), at.y + x * Math.sin(a) + y * Math.cos(a));
  return { outer: [place(-dx, -dy), place(dx, -dy), place(dx, dy), place(-dx, dy)], holes: [] };
}

/** docs/formats.md §5。层数取配置或生产包，IPC 不提供覆铜、器件原点和贴装属性。 */
export function referenceFromIpc356(
  ipc: IpcD356File,
  pack: ProductionPackage,
  configured?: number,
): DesignReference {
  // 缺层时不把内层压缩成底层，也不按未验证的层数分配任意大小的数组。
  const inner = pack.copper.map((c) => Number(/\.G(\d+)$/i.exec(c.fileName)?.[1] ?? 0));
  const inferred = inner.reduce((n, i) => (i <= 1024 ? Math.max(n, i + 2) : n), 2);
  const copperLayers = configured && configured <= 1024 ? configured : inferred;
  const every = Array.from({ length: copperLayers }, (_, i) => i + 1);
  const warnings = [...ipc.warnings];
  const pins: ReferencePin[] = [];
  const holes: ReferenceHole[] = [];
  for (const p of ipc.testPoints) {
    const at = { x: p.xNm, y: p.yNm };
    const net = p.net === 'N/C' ? null : p.net;
    const via = p.feature === 'via';
    const ref = p.ref ?? '',
      pin = p.pin ?? '';
    let hole: ReferenceHole | undefined;
    if (p.kind !== 'smd') {
      if (!p.holeDiameterNm) warnings.push(`IPC 第 ${p.line} 行没有孔径`);
      hole = {
        kind: via ? 'via' : 'pad',
        at,
        net,
        diameterNm: p.holeDiameterNm ?? 0,
        plated: p.plated ?? p.kind === 'throughHole',
        from: 1,
        to: copperLayers,
        ...(via && p.padXNm ? { padDiameterNm: p.padXNm } : {}),
        label: via ? `过孔（IPC 第 ${p.line} 行）` : `${ref || '（自由焊盘）'}.${pin}`,
      };
      holes.push(hole);
    }
    if (via || p.kind === 'nonPlatedHole') continue;
    const layers = hole ? every : p.access >= 1 && p.access <= copperLayers ? [p.access] : [];
    if (!layers.length)
      warnings.push(`IPC 第 ${p.line} 行访问码 ${p.access} 无法对应铜层，跳过落位`);
    pins.push({ at, ref, pin, net, layers, hole, shape: padShape(p, at, ipc.angleUnit) });
  }
  const components: DesignReference['components'] = [];
  for (const [ref, pads] of groupBy(pins, (p) => p.ref)) {
    if (!ref) continue;
    const sides = new Set(pads.filter((p) => !p.hole).flatMap((p) => p.layers));
    const side =
      sides.size !== 1 ? null : sides.has(1) ? 'T' : sides.has(copperLayers) ? 'B' : null;
    components.push({
      ref,
      pads,
      side,
      origin: null,
      rotation: null,
      footprint: null,
      mounted: null,
    });
  }
  return {
    source: 'ipc356',
    outline: ipc.outlines.flatMap((path) => path.points.map((p) => ({ x: p.xNm, y: p.yNm }))),
    copperLayers,
    pins,
    holes,
    components,
    warnings,
    copper: [],
    tracks: [],
  };
}
