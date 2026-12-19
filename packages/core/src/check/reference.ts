import type { Point, Polygon } from '../geometry/types.ts';

/**
 * 设计数据来自 EDA 工程或 IPC-D-356A。
 * 坐标为整数纳米。铜层从 1 起，1 为顶层，最后一层为底层。
 */
export interface DesignReference {
  source: 'eda' | 'ipc356';
  components: ReferenceComponent[];
  /** IPC 不提供叠层，文件模式按生产包的铜层编号。 */
  copperLayers: number;
  /** 工程板框外轮廓或 IPC 板边，槽孔另列。 */
  outline?: Point[];
  /** 板内挖槽和非金属化孔的实际切除形状。缺省表示未取得完整数据。 */
  cutouts?: Polygon[];
  pins: ReferencePin[];
  holes: ReferenceHole[];
  /** 按网络给出的期望铜皮，用来定位桥接区域。没有时短路只能近似定位。 */
  copper: ReferenceCopper[];
  /** 走线中心线，用来定位跨层断开的位置。 */
  tracks: ReferenceTrack[];
  /** 无法换算成几何的图元，不静默丢弃。 */
  warnings: string[];
}

export interface ReferenceComponent {
  ref: string;
  /** IPC 未提供的字段保持未知。 */
  footprint: string | null;
  side: 'T' | 'B' | null;
  origin: Point | null;
  rotation: number | null;
  mounted: boolean | null;
  /** 坐标、外形都在板坐标系中。 */
  pads: ReferencePin[];
  /** 封装自画的钢网图形（板坐标）。缺省表示未取得源码，空数组仅在解析完整时表示无图形。 */
  paste?: { top: Polygon[]; bottom: Polygon[]; complete: boolean };
}

export interface ReferencePin {
  ref: string;
  pin: string;
  /** null 表示设计上没有网络，应当与其他所有引脚绝缘。 */
  net: string | null;
  at: Point;
  layers: number[];
  /** 焊盘外形。IPC 仅提供估算外框，电气核对按中心点落位。 */
  shape?: Polygon;
  hole?: ReferenceHole;
  pasteExpansionNm?: number;
}

export interface ReferenceHole {
  kind: 'via' | 'pad';
  at: Point;
  diameterNm: number;
  plated: boolean;
  net: string | null;
  from: number;
  to: number;
  /** 过孔焊盘直径，用来判断某一层除过孔自身外有没有铜皮相连。 */
  padDiameterNm?: number;
  label: string;
}

export interface ReferenceCopper {
  layer: number;
  net: string | null;
  polygons: Polygon[];
}

export interface ReferenceTrack {
  layer: number;
  net: string | null;
  start: Point;
  end: Point;
}

export function layerName(layer: number, total: number): string {
  if (layer === 1) return 'TOP';
  if (layer === total) return 'BOTTOM';
  return `IN${layer - 1}`;
}
