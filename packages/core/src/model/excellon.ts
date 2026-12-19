/** XNC §3.3，非 XNC 的定点参数仅在文件未指定时作为后备值。 */
export interface ExcellonOptions {
  /** 例如 0000.00000，零的个数表示整数和小数位宽。 */
  format?: string;
  /** Excellon 的 LZ 保留前导零，TZ 保留尾随零。 */
  zeroSuppression?: 'LZ' | 'TZ';
}

export interface DrillPoint {
  xNm: number;
  yNm: number;
}

/** XNC §2.3、§3.4。刀具表中 line 为声明行，对象中为加工命令行。 */
export interface DrillTool {
  tool: number;
  diameterNm: number;
  line: number;
}

export type DrillHole = DrillTool & DrillPoint;

export interface DrillSlot extends DrillTool {
  /** 非 XNC，G85 两端的圆心。 */
  start: DrillPoint;
  end: DrillPoint;
}

/** XNC §2.5、§3.12–3.14。保留走刀方向，圆心取整到纳米。 */
export type DrillSegment = DrillTool & {
  start: DrillPoint;
  end: DrillPoint;
} & ({ kind: 'line' } | { kind: 'arc'; center: DrillPoint; clockwise: boolean; radiusNm: number });

export interface DrillRoute extends DrillTool {
  /** XNC §3.10–3.11。line 和 endLine 分别为 M15 和 M16 的行号。 */
  endLine: number;
  start: DrillPoint;
  segments: DrillSegment[];
}

/** 未知总层数时不把通孔擅自解释成 1–2 层。 */
export type DrillLayerPair = 'through' | { from: number; to: number };

/** XNC §4.1。文件标签都只是待核实的证据，null 代表无法得出该项结论。 */
export interface DrillEvidence {
  source: 'fileName' | 'comment' | 'x2';
  raw: string;
  line: number | null;
  plated: boolean | null;
  layerPair: DrillLayerPair | null;
  span?: 'through' | 'blind' | 'buried';
}

export interface DrillWarning {
  code: string;
  file: string;
  /** 同类警告的首次出现行号。 */
  line: number;
  reason: string;
  count: number;
}

export interface ExcellonFile {
  fileName: string;
  unit: 'METRIC' | 'INCH';
  format: string | null;
  zeroSuppression: 'LZ' | 'TZ' | null;
  tools: DrillTool[];
  holes: DrillHole[];
  slots: DrillSlot[];
  routes: DrillRoute[];
  plated: boolean | null;
  layerPair: DrillLayerPair | null;
  evidence: DrillEvidence[];
  warnings: DrillWarning[];
}

export interface DrillSource extends DrillTool {
  /** 输入数组的下标，即使同名也能找到对应文件的证据和原始走刀路径。 */
  fileIndex: number;
  fileName: string;
}

/** 几何、刀具和行号取首个来源，sources 保留每次加工的原始孔径。 */
export type MergedDrill<T> = T & {
  sources: DrillSource[];
  plated: boolean | null;
  layerPair: DrillLayerPair | null;
};

export interface MergedDrills {
  holes: MergedDrill<DrillHole>[];
  slots: MergedDrill<DrillSlot>[];
  routes: MergedDrill<DrillRoute>[];
  /** 包含各文件本身的警告。 */
  warnings: DrillWarning[];
}
