/** 故障注入的种类。expected 是核验应报的问题代码（docs/PLAN.md §12.2）。 */
export type FaultKind = 'open' | 'short' | 'missing_hole';

export const expectedCode: Record<FaultKind, string> = {
  open: 'N1',
  short: 'N2',
  missing_hole: 'N1',
};

export interface Fault {
  id: string;
  kind: FaultKind;
  expected: string;
  nets: string[];
  /** EDA 的铜层 ID。钻孔缺失不属于某一层，为 null。 */
  layerId: number | null;
  /** 注入位置，mm，与生产文件同一坐标系。 */
  at: { x_mm: number; y_mm: number };
  description: string;
}

/** 模板 corpus/inject-copper 的走线参数，单位 mil。 */
export interface LineMil {
  layer: number;
  net: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

export interface FaultPlan {
  faults: Fault[];
  /** 在设计副本上执行的改动。 */
  copper: { remove: LineMil[]; add: LineMil[] };
  /** 要从钻孔文件里删掉的孔，mm。 */
  holes: { x_mm: number; y_mm: number }[];
}
