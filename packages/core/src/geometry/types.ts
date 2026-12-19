import type { GerberPoint } from '../model/gerber.ts';

/** 右手坐标系，单位为整数纳米。环隐式闭合，不重复首点。 */
export type Point = GerberPoint;
export type Ring = Point[];

/** 成像输出的外环逆时针，洞顺时针。洞中岛作为独立 Polygon 返回。 */
export interface Polygon {
  outer: Ring;
  holes: Ring[];
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Island extends Polygon {
  /** 在单层内从 1 开始。 */
  id: number;
  bounds: Bounds;
  areaNm2: number;
}

export interface GeometryOptions {
  /** 最大弦高，默认 1000 nm。取整到纳米网格需预留 1 nm。 */
  toleranceNm?: number;
  /** 用于定位成像错误。 */
  fileName?: string;
}
