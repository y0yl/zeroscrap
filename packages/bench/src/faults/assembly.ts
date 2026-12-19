import { createRandom } from '../generator/random.ts';

export const placementKinds = ['rotate_90', 'rotate_180', 'offset', 'side'] as const;
export const bomStencilKinds = [
  'missing_ref',
  'extra_ref',
  'footprint',
  'dnp',
  'missing_opening',
  'extra_opening',
] as const;
export const assemblyKinds = [...placementKinds, ...bomStencilKinds] as const;
export type AssemblyKind = (typeof assemblyKinds)[number];

const rules = {
  rotate_90: ['A2', '旋转 +90°'],
  rotate_180: ['A2', '两脚对称封装旋转 180°'],
  offset: ['A1', '沿 X 正方向偏移 0.5 mm'],
  side: ['A3', '面别反转'],
  missing_ref: ['B1', 'BOM 删除位号'],
  extra_ref: ['B1', 'BOM 增加不存在的位号'],
  footprint: ['B2', 'BOM 改封装'],
  dnp: ['B4', '不贴件仍列在原板 BOM'],
  missing_opening: ['S1', '删除贴片钢网开口'],
  extra_opening: ['S2', '通孔焊盘增加钢网开口'],
} as const;

type Point = { x: number; y: number };
type Position = { x_mm: number; y_mm: number };
interface Candidate {
  ref: string;
  origin: Point;
  side: 'T' | 'B';
  rotation: number;
  footprint: string;
  pads: { pin: string; at: Point; hole?: unknown }[];
}

export interface AssemblyFault {
  id: string;
  kind: AssemblyKind;
  expected: string;
  description: string;
  nets: string[];
  refs: string[];
  ref: string;
  at: Position | null;
  layerId: number | null;
  correct: {
    rotation?: number;
    offset?: Position;
    origin?: Position;
    side?: string;
    footprint?: string;
    inBom?: boolean;
    opening?: boolean;
  };
  /** 多余位号没有实际板坐标，记录它所在的 BOM 行。 */
  line?: number;
  donor?: string;
}

const mm = ({ x, y }: Point) => ({ x_mm: x / 1e6, y_mm: y / 1e6 });

/** 只在原板同时列入 BOM 和坐标表的器件里选。先分配通孔、对称封装等稀缺位置。 */
export function planAssembly(
  parts: Candidate[],
  seed: string,
  kinds: readonly AssemblyKind[],
): AssemblyFault[] {
  const random = createRandom('assembly/' + seed);
  const pool = random.shuffle(
    [...parts].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)),
  );
  const order: AssemblyKind[] = [
    'extra_opening',
    'rotate_180',
    'missing_opening',
    'offset',
    'side',
    'rotate_90',
    'dnp',
    'missing_ref',
    'footprint',
    'extra_ref',
  ];
  return order
    .filter((k) => kinds.includes(k))
    .map((kind) => {
      const index = pool.findIndex((c) => {
        if (kind === 'extra_opening') return c.pads.some((p) => p.hole);
        if (['missing_ref', 'extra_ref', 'footprint', 'dnp'].includes(kind)) return true;
        if (!c.pads.length || c.pads.some((p) => p.hole)) return false;
        // 语料中的 0402 和 0603 阻容为两脚对称封装，180° 后焊盘外形重合。
        if (kind === 'rotate_180')
          return c.pads.length === 2 && /^[RC](0402|0603)$/.test(c.footprint);
        return true;
      });
      if (index < 0) throw new Error(`种子 ${seed} 没有独立器件可注入 ${kind}`);
      const c = pool.splice(index, 1)[0]!;
      // 副本导出的图元顺序可能不同，按引脚编号确定开口。
      const pads = [...c.pads].sort((a, b) => (a.pin < b.pin ? -1 : a.pin > b.pin ? 1 : 0));
      const pad =
        kind === 'extra_opening'
          ? pads.find((p) => p.hole)
          : kind === 'missing_opening'
            ? pads[0]
            : undefined;
      const [expected, description] = rules[kind];
      const ref = kind === 'extra_ref' ? 'ZS' + c.ref : c.ref;
      if (kind === 'extra_ref' && parts.some((p) => p.ref === ref))
        throw new Error(`位号 ${ref} 已存在`);
      const correct: AssemblyFault['correct'] = {};
      switch (kind) {
        case 'rotate_90':
        case 'rotate_180':
          correct.rotation = ((c.rotation % 360) + 360) % 360;
          break;
        case 'offset':
          correct.offset = { x_mm: 0.5, y_mm: 0 };
          correct.origin = mm(c.origin);
          break;
        case 'side':
          correct.side = c.side;
          break;
        case 'footprint':
          correct.footprint = c.footprint;
          break;
        case 'missing_opening':
        case 'extra_opening':
          correct.opening = kind === 'missing_opening';
          break;
        default:
          correct.inBom = kind === 'missing_ref';
      }
      return {
        id: kind + '-1',
        kind,
        expected,
        description,
        nets: [],
        ref,
        refs: [pad ? ref + '.' + pad.pin : ref],
        at: kind === 'extra_ref' ? null : mm(pad?.at ?? c.origin),
        layerId: expected.startsWith('B')
          ? null
          : kind === 'extra_opening' || c.side === 'T'
            ? 1
            : 2,
        correct,
        ...(kind === 'extra_ref' && { donor: c.ref }),
      };
    });
}
