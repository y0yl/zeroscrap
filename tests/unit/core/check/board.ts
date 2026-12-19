import type { DesignReference, PackageFile, Point, Polygon } from '@zeroscrap/core';

/** 单元测试用的小板（合成数据，单位 mm）。同一份描述既能写成生产文件，也能换算成标准答案。 */
export interface MiniBoard {
  layers: number;
  pads: {
    ref: string;
    pin: string;
    net: string | null;
    x: number;
    y: number;
    layer: number;
    d: number;
  }[];
  tracks: {
    net: string | null;
    layer: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    w: number;
  }[];
  vias: { net: string | null; x: number; y: number; d: number; hole: number }[];
  npth?: { x: number; y: number; hole: number }[];
}

const size = 30;
const nm = (v: number) => Math.round(v * 1e6);
const point = (x: number, y: number): Point => ({ x: nm(x), y: nm(y) });

function disc(x: number, y: number, d: number): Polygon {
  const outer = Array.from({ length: 64 }, (_, i) => {
    const t = (i / 64) * 2 * Math.PI;
    return point(x + (d / 2) * Math.cos(t), y + (d / 2) * Math.sin(t));
  });
  return { outer, holes: [] };
}

function strip(t: MiniBoard['tracks'][number]): Polygon {
  const a = Math.atan2(t.y2 - t.y1, t.x2 - t.x1);
  const at = (x: number, y: number, side: number) =>
    point(x - (Math.sin(a) * side * t.w) / 2, y + (Math.cos(a) * side * t.w) / 2);
  return {
    outer: [at(t.x1, t.y1, -1), at(t.x2, t.y2, -1), at(t.x2, t.y2, 1), at(t.x1, t.y1, 1)],
    holes: [],
  };
}

export function referenceOf(b: MiniBoard): DesignReference {
  const every = Array.from({ length: b.layers }, (_, i) => i + 1);
  return {
    source: 'eda',
    components: [],
    copperLayers: b.layers,
    pins: b.pads.map((p) => ({
      ref: p.ref,
      pin: p.pin,
      net: p.net,
      at: point(p.x, p.y),
      layers: [p.layer],
      shape: disc(p.x, p.y, p.d),
    })),
    holes: b.vias.map((v) => ({
      kind: 'via',
      at: point(v.x, v.y),
      diameterNm: nm(v.hole),
      plated: true,
      net: v.net,
      from: 1,
      to: b.layers,
      padDiameterNm: nm(v.d),
      label: '过孔',
    })),
    copper: [
      ...b.pads.map((p) => ({ layer: p.layer, net: p.net, polygons: [disc(p.x, p.y, p.d)] })),
      ...b.tracks.map((t) => ({ layer: t.layer, net: t.net, polygons: [strip(t)] })),
      ...b.vias.flatMap((v) =>
        every.map((layer) => ({ layer, net: v.net, polygons: [disc(v.x, v.y, v.d)] })),
      ),
    ],
    tracks: b.tracks.map((t) => ({
      layer: t.layer,
      net: t.net,
      start: point(t.x1, t.y1),
      end: point(t.x2, t.y2),
    })),
    warnings: [],
  };
}

const header = '%FSLAX46Y46*%\n%MOMM*%\nG01*\n%LPD*%\n';
const xy = (x: number, y: number) => `X${nm(x)}Y${nm(y)}`;

function copperText(b: MiniBoard, layer: number): string {
  const codes = new Map<number, number>();
  const code = (d: number) => {
    if (!codes.has(d)) codes.set(d, 10 + codes.size);
    return codes.get(d)!;
  };
  const body = [
    ...b.pads.filter((p) => p.layer === layer).map((p) => `D${code(p.d)}*\n${xy(p.x, p.y)}D03*`),
    ...b.vias.map((v) => `D${code(v.d)}*\n${xy(v.x, v.y)}D03*`),
    ...b.tracks
      .filter((t) => t.layer === layer)
      .map((t) => `D${code(t.w)}*\n${xy(t.x1, t.y1)}D02*\n${xy(t.x2, t.y2)}D01*`),
  ];
  const apertures = [...codes].map(([d, n]) => `%ADD${n}C,${d}*%`);
  return `${header}${apertures.join('\n')}\n${body.join('\n')}\nM02*\n`;
}

function drillText(holes: { x: number; y: number; hole: number }[], type: string): string {
  const tools = [...new Set(holes.map((h) => h.hole))];
  const lines = tools.flatMap((d, i) => [
    `T0${i + 1}`,
    ...holes.filter((h) => h.hole === d).map((h) => `X${h.x.toFixed(3)}Y${h.y.toFixed(3)}`),
  ]);
  return `;TYPE=${type}\nM48\nMETRIC,LZ,0000.00000\n${tools.map((d, i) => `T0${i + 1}C${d.toFixed(3)}`).join('\n')}\n%\nG05\nG90\n${lines.join('\n')}\nM30\n`;
}

export function filesOf(b: MiniBoard): PackageFile[] {
  const file = (name: string, text: string) => ({ name, bytes: new TextEncoder().encode(text) });
  const outline = `${header}%ADD10C,0.1*%\nD10*\nX0Y0D02*\n${xy(size, 0)}D01*\n${xy(size, size)}D01*\n${xy(0, size)}D01*\nX0Y0D01*\nM02*\n`;
  const copper = Array.from({ length: b.layers }, (_, i) => {
    const name = i === 0 ? 'top.GTL' : i === b.layers - 1 ? 'bottom.GBL' : `inner.G${i}`;
    return file(name, copperText(b, i + 1));
  });
  const files = [...copper, file('outline.GKO', outline)];
  for (const ext of ['GTS', 'GBS', 'GTO', 'GBO'])
    files.push(file('surface.' + ext, header + 'M02*\n'));
  files.push(file('pth.DRL', drillText(b.vias, 'PLATED')));
  if (b.npth) files.push(file('npth.DRL', drillText(b.npth, 'NON_PLATED')));
  return files;
}

/**
 * 两个网络的两层板：
 * A 从 U1.1 顶层走线到过孔，再从底层到 U2.1（底层）；B 在顶层从 U1.2 直接到 U2.2。
 */
export function sample(layers = 2): MiniBoard {
  return {
    layers,
    pads: [
      { ref: 'U1', pin: '1', net: 'A', x: 5, y: 10, layer: 1, d: 1 },
      { ref: 'U2', pin: '1', net: 'A', x: 25, y: 10, layer: layers, d: 1 },
      { ref: 'U1', pin: '2', net: 'B', x: 5, y: 14, layer: 1, d: 1 },
      { ref: 'U2', pin: '2', net: 'B', x: 25, y: 14, layer: 1, d: 1 },
    ],
    tracks: [
      { net: 'A', layer: 1, x1: 5, y1: 10, x2: 15, y2: 10, w: 0.25 },
      { net: 'A', layer: layers, x1: 15, y1: 10, x2: 25, y2: 10, w: 0.25 },
      { net: 'B', layer: 1, x1: 5, y1: 14, x2: 25, y2: 14, w: 0.25 },
    ],
    vias: [{ net: 'A', x: 15, y: 10, d: 0.6, hole: 0.3 }],
  };
}
