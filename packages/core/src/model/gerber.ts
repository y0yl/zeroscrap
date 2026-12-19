import type { GerberShape } from './gerber-aperture.ts';

/** §4.2 右手坐标系，X 向右、Y 向上。对象和轮廓上的点均为整数纳米。 */
export interface GerberPoint {
  x: number;
  y: number;
}

export interface GerberDraw {
  kind: 'draw';
  line: number;
  start: GerberPoint;
  end: GerberPoint;
}

export interface GerberArc {
  kind: 'arc';
  line: number;
  start: GerberPoint;
  end: GerberPoint;
  center: GerberPoint;
  clockwise: boolean;
  /** G75 同端点为整圆，G74 同端点为零度弧。 */
  fullCircle: boolean;
}

export type GerberSegment = GerberDraw | GerberArc;

export interface GerberTransform {
  /** §4.9 先按指定坐标分量取反，再逆时针旋转（度），等比缩放。 */
  mirror: 'N' | 'X' | 'Y' | 'XY';
  rotation: number;
  scale: number;
}

/** §5 仅供追溯，绝不能作为几何、层别或电气连接的判定依据。 */
export interface GerberAttribute {
  trusted: false;
  line: number;
  command: 'TF' | 'TA' | 'TO' | 'TD';
  /** 空名仅用于 TD 删除所有 TA 和 TO。 */
  name: string;
  fields: string[];
  fromComment: boolean;
}

export type GerberAperture = (GerberShape | { kind: 'block'; objects: GerberObject[] }) & {
  id: number;
  line: number;
  /** 定义时的 TA 快照。 */
  attributes: readonly GerberAttribute[];
};

interface GerberObjectInfo {
  polarity: 'dark' | 'clear';
  /** 只作用于光圈形状，不能再作用于轨迹或区域。AB 外层变换已合成。 */
  transform: GerberTransform;
  /** 对象自身的 TO 快照。光圈属性见 aperture.attributes 或区域的 apertureAttributes。 */
  attributes: readonly GerberAttribute[];
  /** AB 展开后 line 仍指向原始图形命令，blockFlash 记录最外层调用。 */
  blockFlash?: { id: number; line: number; attributes: readonly GerberAttribute[] };
}

export type GerberObject = GerberObjectInfo &
  (
    | ((GerberSegment | { kind: 'flash'; position: GerberPoint; line: number }) & {
        aperture: GerberAperture;
      })
    | {
        kind: 'region';
        line: number;
        aperture: null;
        apertureAttributes: readonly GerberAttribute[];
        /** §4.10 每个轮廓独立填充后取并集。孔由同一轮廓内的切入线表示。 */
        contours: GerberSegment[][];
      }
  );

export interface GerberFormat {
  integer: number;
  decimal: number;
  zeroOmission: 'leading' | 'trailing';
}

export interface GerberWarning {
  code: string;
  /** 首次出现的命令行号，从 1 开始。 */
  line: number;
  reason: string;
  count: number;
}

export interface GerberFile {
  unit: 'mm' | 'in';
  format: GerberFormat;
  apertures: ReadonlyMap<number, GerberAperture>;
  /** §4.11–12 SR 和 AB 已展开。按数组顺序 dark 加、clear 减。 */
  objects: GerberObject[];
  /** 全部原始属性命令（含 TD 和标准注释属性），不可信。 */
  attributes: GerberAttribute[];
  comments: { line: number; text: string }[];
  warnings: GerberWarning[];
}

export interface GerberOptions {
  /** 全文件对象数，计入 AB 定义及每次展开，SR 首份只计一次。 */
  maxObjects?: number;
  /** 区域内各段单独计数，含展开产生的段。 */
  maxSegments?: number;
  /** 单条 SR 的 X × Y。 */
  maxRepeats?: number;
  /** AB 定义嵌套及块引用链的最大深度。 */
  maxBlockDepth?: number;
  maxMacroDepth?: number;
  /** 全文件宏定义与实例化的累计工作量。 */
  maxMacroTokens?: number;
  /** 含注释的命令数及单条命令字节数。 */
  maxCommands?: number;
  maxCommandBytes?: number;
  /** TA、TO 快照保存的属性引用总数。 */
  maxAttributeEntries?: number;
}
