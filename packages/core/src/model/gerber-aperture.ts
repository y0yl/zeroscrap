/** §4.4.6、§8.2.2 孔居中、透明。旧式矩形孔不随 P 的顶点旋转角旋转。 */
export type GerberHole =
  { kind: 'circle'; diameter: number } | { kind: 'rectangle'; width: number; height: number };

/** §4.4–4.5 光圈本地坐标和尺寸为纳米，保留小数；角度为逆时针度数。 */
export type GerberShape =
  | { kind: 'C'; diameter: number; hole?: GerberHole }
  | { kind: 'R' | 'O'; width: number; height: number; hole?: GerberHole }
  | { kind: 'P'; diameter: number; vertices: number; rotation: number; hole?: GerberHole }
  | { kind: 'macro'; name: string; primitives: GerberPrimitive[] };

interface MacroPoint {
  x: number;
  y: number;
}

/**
 * §4.5.1–3 先绕宏原点 (0, 0) 旋转各图元，再依次曝光。关闭曝光仅擦除本宏内的图形。
 * vector 的端面为直角，outline 首尾点重合，polygon 默认首顶点在中心正右方。
 * §8.2.4–6 旧式 2、22 分别归一化为 vector、center；保留 6 的同心圆及十字线参数。
 */
export type GerberPrimitive = { exposure: boolean; rotation: number } & (
  | { kind: 'circle'; center: MacroPoint; diameter: number }
  | { kind: 'vector'; width: number; start: MacroPoint; end: MacroPoint }
  | { kind: 'center'; width: number; height: number; center: MacroPoint }
  | { kind: 'outline'; points: MacroPoint[] }
  | { kind: 'polygon'; center: MacroPoint; diameter: number; vertices: number }
  | {
      kind: 'thermal';
      center: MacroPoint;
      outerDiameter: number;
      innerDiameter: number;
      gap: number;
    }
  | {
      kind: 'moire';
      center: MacroPoint;
      outerDiameter: number;
      ringThickness: number;
      gap: number;
      maxRings: number;
      crosshairThickness: number;
      crosshairLength: number;
    }
);
