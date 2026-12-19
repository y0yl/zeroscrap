import { createRandom, type Random } from './random.ts';

/** PLAN §12.1 的规格档位。数值是器件数。 */
export const SIZES = { S: 12, M: 30, L: 80 } as const;
export type BoardSize = keyof typeof SIZES;

export interface BoardSpec {
  seed: number;
  copperLayers: 2 | 4;
  size: BoardSize;
}

/** 立创 C 编号对应的系统库器件。cell 是含布线通道的正方形占位边长（mil）。 */
interface PartType {
  prefix: string;
  lcsc: string;
  pins: string[];
  cell: number;
  /** 贴片小件可以放到底层。 */
  small?: boolean;
}

const numbered = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));
const passive = (prefix: string, lcsc: string): PartType => ({
  prefix,
  lcsc,
  pins: ['1', '2'],
  cell: 170,
  small: true,
});

const PASSIVES: PartType[] = [
  passive('R', 'C25804'),
  passive('R', 'C22775'),
  passive('R', 'C25744'),
  passive('C', 'C14663'),
  passive('C', 'C1525'),
  passive('C', 'C15849'),
  passive('LED', 'C2286'),
];
const TRANSISTORS: PartType[] = [
  { prefix: 'Q', lcsc: 'C8545', pins: numbered(3), cell: 230, small: true },
  { prefix: 'Q', lcsc: 'C2146', pins: numbered(3), cell: 230, small: true },
];
const CHIPS: PartType[] = [
  { prefix: 'U', lcsc: 'C7593', pins: numbered(8), cell: 400 },
  { prefix: 'U', lcsc: 'C7950', pins: numbered(8), cell: 400 },
  { prefix: 'U', lcsc: 'C14267', pins: numbered(16), cell: 560 },
  { prefix: 'U', lcsc: 'C89040', pins: numbered(20), cell: 480 },
];
const FINE_PITCH: PartType[] = [
  { prefix: 'U', lcsc: 'C8734', pins: numbered(48), cell: 680 },
  { prefix: 'U', lcsc: 'C6568', pins: numbered(28), cell: 460 },
];
const HEADERS: PartType[] = [
  { prefix: 'J', lcsc: 'C492401', pins: numbered(2), cell: 300 },
  { prefix: 'J', lcsc: 'C492403', pins: numbered(4), cell: 500 },
  { prefix: 'J', lcsc: 'C492404', pins: numbered(5), cell: 600 },
];

export interface BoardDesign {
  name: string;
  spec: BoardSpec;
  schematic: {
    parts: { designator: string; lcsc: string; x: number; y: number }[];
    nets: Record<string, string[]>;
  };
  layout: {
    copperLayers: 2 | 4;
    /** 自动布线时的层数。 */
    routedCopperLayers: 2 | 4;
    outline: { x: number; y: number; w: number; h: number; r: number };
    placements: Record<string, { x: number; y: number; rotation: number; layer: 1 | 2 }>;
    npth: { number: string; x: number; y: number; d: number }[];
    cutouts: { x: number; y: number; w: number; h: number; r: number }[];
    /** 参与自动布线的铜层及用途，字段与 EDA 的 IPCB_AutoRouteLayerOption 一致。 */
    routeLayers: { id: number; use: 'signal' | 'plane'; net?: string }[];
    pours: { net: string; layer: number }[];
    pourInset: number;
  };
}

export function boardName({ seed, copperLayers, size }: BoardSpec): string {
  return `ZS-S${seed}-${copperLayers}L-${size}`;
}

function choosePartTypes(random: Random, count: number, copperLayers: number): PartType[] {
  const types: PartType[] = [random.pick(HEADERS), random.pick(CHIPS)];
  // 四层板放得下细间距器件的扇出，两层板只用常规封装。
  if (copperLayers > 2) types.push(random.pick(FINE_PITCH));
  while (types.length < count) {
    const r = random.next();
    if (r < 0.05) types.push(random.pick(HEADERS));
    else if (r < 0.12) types.push(random.pick(CHIPS));
    else if (r < 0.25) types.push(random.pick(TRANSISTORS));
    else types.push(random.pick(PASSIVES));
  }
  return types;
}

type Part = PartType & { designator: string };

/** 电源和地各占一部分引脚，其余引脚随机组成 2–4 脚的信号网络，少量留空。 */
function connect(random: Random, parts: Part[]): Record<string, string[]> {
  const nets: Record<string, string[]> = { GND: [], VCC: [] };
  const free: { part: string; ref: string }[] = [];
  for (const part of parts) {
    const pins = random.shuffle(part.pins);
    const power = part.pins.length > 2 || random.next() < 0.35;
    if (power) nets.GND!.push(`${part.designator}.${pins.pop()!}`);
    if (power && (part.pins.length > 2 || random.next() < 0.5))
      nets.VCC!.push(`${part.designator}.${pins.pop()!}`);
    // 多脚芯片只用一部分引脚，其余为空脚，用来覆盖“无网络引脚”。
    const used = part.pins.length > 8 ? Math.ceil(pins.length * 0.45) : pins.length;
    for (const pin of pins.slice(0, used))
      free.push({ part: part.designator, ref: `${part.designator}.${pin}` });
  }
  let pool = random.shuffle(free);
  let index = 1;
  while (pool.length >= 2) {
    const size = Math.min(pool.length, random.int(2, 4));
    const members = [pool[0]!];
    const rest: typeof pool = [];
    for (const item of pool.slice(1)) {
      if (members.length < size && !members.some((m) => m.part === item.part)) members.push(item);
      else rest.push(item);
    }
    if (members.length < 2) break;
    nets[`SIG${index++}`] = members.map((m) => m.ref);
    pool = rest;
  }
  return Object.fromEntries(Object.entries(nets).filter(([, refs]) => refs.length >= 2));
}

/** 按行排布，同一行内底边对齐。坐标取整到 5 mil。 */
function place(random: Random, parts: Part[], bottomShare: number) {
  const total = parts.reduce((sum, p) => sum + p.cell ** 2, 0);
  const width = Math.max(1000, Math.ceil((Math.sqrt(total) * 1.15) / 50) * 50);
  const ordered = random
    .shuffle(parts)
    .sort((a, b) => Math.ceil(b.cell / 200) - Math.ceil(a.cell / 200));
  const spots: { part: Part; x: number; y: number }[] = [];
  let x = 0,
    y = 0,
    row = 0;
  for (const part of ordered) {
    if (x + part.cell > width) {
      x = 0;
      y -= row;
      row = 0;
    }
    spots.push({ part, x: x + part.cell / 2, y: y - part.cell / 2 });
    x += part.cell;
    row = Math.max(row, part.cell);
  }
  const height = row - y;
  const round = (v: number) => Math.round(v / 5) * 5;
  const placements: BoardDesign['layout']['placements'] = {};
  for (const { part, x: cx, y: cy } of spots)
    placements[part.designator] = {
      x: round(cx),
      y: round(cy),
      rotation: random.int(0, 3) * 90,
      layer: part.small && random.next() < bottomShare ? 2 : 1,
    };
  return { placements, width, height: Math.ceil(height / 50) * 50 };
}

/** 只由 spec 决定，同一 spec 在任何机器上得到相同的设计。 */
export function createDesign(spec: BoardSpec): BoardDesign {
  const random = createRandom(`${spec.seed}/${spec.copperLayers}/${spec.size}`);
  const counters = new Map<string, number>();
  const parts: Part[] = choosePartTypes(random, SIZES[spec.size], spec.copperLayers).map((type) => {
    const n = (counters.get(type.prefix) ?? 0) + 1;
    counters.set(type.prefix, n);
    return { ...type, designator: `${type.prefix}${n}` };
  });
  const nets = connect(random, parts);
  // 4.1.128 的极速布线引擎按层 ID 排序认层，会把内层 16 当成底层：内层走线直接接到底层贴片焊盘而不打过孔
  // （EDA 自身的 DRC 也报断路）。因此四层板分两种：内层走信号时器件全放顶层；
  // 两面都放器件时先按两层板布线，布完再加内层，内层只铺电源和地。
  const innerSignal = spec.copperLayers === 4 && random.next() < 0.5;
  const { placements, width, height } = place(random, parts, innerSignal ? 0 : 0.2);
  // 四周留 200 mil，放安装孔和挖槽，不与器件占位重叠。
  const margin = 200;
  const outline = {
    x: -margin,
    y: margin,
    w: width + 2 * margin,
    h: height + 2 * margin,
    r: 40,
  };
  const left = outline.x + 100,
    right = outline.x + outline.w - 100;
  const top = outline.y - 100,
    bottom = outline.y - outline.h + 100;
  const pours = [{ net: 'GND', layer: 2 }];
  if (spec.copperLayers === 4) pours.push({ net: 'GND', layer: 15 }, { net: 'VCC', layer: 16 });
  else if (random.next() < 0.5) pours.push({ net: 'GND', layer: 1 });
  const routeLayers: BoardDesign['layout']['routeLayers'] = [
    { id: 1, use: 'signal' },
    { id: 2, use: 'signal' },
  ];
  if (innerSignal)
    routeLayers.push({ id: 15, use: 'plane', net: 'GND' }, { id: 16, use: 'signal' });
  return {
    name: boardName(spec),
    spec,
    schematic: {
      parts: parts.map((p, i) => ({
        designator: p.designator,
        lcsc: p.lcsc,
        x: 200 + (i % 8) * 400,
        y: 200 + Math.floor(i / 8) * 500,
      })),
      nets,
    },
    layout: {
      copperLayers: spec.copperLayers,
      routedCopperLayers: innerSignal ? 4 : 2,
      outline,
      placements,
      npth: [
        { number: 'MH1', x: left, y: top, d: 125 },
        { number: 'MH2', x: right, y: bottom, d: 125 },
      ],
      cutouts:
        random.next() < 0.5
          ? [{ x: outline.x + outline.w / 2 - 150, y: outline.y - 60, w: 300, h: 60, r: 30 }]
          : [],
      routeLayers,
      pours,
      pourInset: 20,
    },
  };
}
