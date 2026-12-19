import { describe, expect, it } from 'vitest';

import type { BomRecord, IpcTestPoint, PickAndPlaceRecord } from '@zeroscrap/core';
import { checkAssembly } from '../../../packages/eda/src/assembly-check.ts';

// 人工构造的图元快照和解析记录。器件引脚的坐标只从 freePads 读取。
const component = {
  Designator: 'U1',
  Layer: 2,
  X: 100,
  Y: 0,
  Rotation: -90,
  SupplierId: 'C101',
  AddIntoBom: true,
  pins: [{ PrimitiveId: 'p1' }],
};
const data = {
  components: [component],
  freePads: [{ PrimitiveId: 'p1', X: 90, Y: 0, Net: 'GND', PadNumber: '1' }],
  vias: [],
};
const placement: PickAndPlaceRecord = {
  line: 2,
  cells: [],
  designator: 'U1',
  layer: 'B',
  rotation: 270,
  midXNm: 2_540_000,
  midYNm: 0,
  refXNm: 2_540_000,
  refYNm: 0,
  padXNm: 2_286_000,
  padYNm: 0,
};
const bom: BomRecord = {
  line: 2,
  cells: [],
  designators: ['U1'],
  quantity: 1,
  supplierPart: 'C101',
};
const point: IpcTestPoint = {
  line: 5,
  record: '327',
  kind: 'smd',
  feature: 'component',
  ref: 'U1',
  pin: '1',
  net: 'GND',
  xNm: 2_286_000,
  yNm: 0,
  isMidpoint: false,
  holeDiameterNm: null,
  plated: true,
  access: 2,
  padXNm: null,
  padYNm: null,
  rotation: null,
  solderMask: null,
};
const files = {
  ipc: [point],
  pnpCsv: [placement],
  pnpXlsx: [placement],
  bomCsv: [bom],
  bomXlsx: [bom],
};

describe('EDA 与 IPC、坐标、BOM 双向核对', () => {
  it('一个器件引脚只产生一个测试点，负角度与正角度等价，容差包含边界', () => {
    const checks = checkAssembly(data, { ...files, ipc: [{ ...point, xNm: point.xNm + 10_000 }] });
    expect(checks.ipc).toMatchObject([{ status: '通过', metrics: { positionMm: 0.01 } }]);
    expect(checks.pnp).toHaveLength(2);
    expect(
      Object.values(checks)
        .flat()
        .every((row) => row.status === '通过'),
    ).toBe(true);
  });

  it('网络、坐标、引脚号分别核对，错误引脚保留缺项和多项', () => {
    const ipc = [{ ...point, net: 'VCC', xNm: point.xNm + 10_001 }];
    expect(checkAssembly(data, { ...files, ipc }).ipc).toMatchObject([
      {
        status: '不达标',
        reason: '测试点偏移超限、网络名不同',
        metrics: { positionMm: 0.010001 },
      },
    ]);
    expect(checkAssembly(data, { ...files, ipc: [{ ...point, pin: '2' }] }).ipc).toMatchObject([
      { status: '不达标', expected: { pin: '1' } },
      { status: '不达标', actual: { pin: '2' } },
    ]);
  });

  it('自由焊盘和过孔只按各自类别配对，无网络为 null', () => {
    const snapshot = {
      ...data,
      components: [],
      freePads: [{ ...data.freePads[0], Net: '' }],
      vias: [{ PrimitiveId: 'v1', X: 100, Y: 0, Net: 'GND' }],
    };
    const ipc: IpcTestPoint[] = [
      { ...point, feature: 'via', xNm: 2_540_000, pin: null, ref: null },
      { ...point, feature: 'freePad', net: null, ref: null },
    ];
    expect(checkAssembly(snapshot, { ipc }).ipc).toMatchObject([
      { status: '通过', expected: { id: 'p1', net: null } },
      { status: '通过', expected: { id: 'v1' } },
    ]);
  });

  it('过孔先在容差内求最大匹配，不能占用相邻过孔唯一可用的测试点', () => {
    const vias = [
      { PrimitiveId: 'a', X: 0, Y: 0, Net: 'GND' },
      { PrimitiveId: 'b', X: 0.4, Y: 0, Net: 'GND' },
    ];
    const ipc = [4_000, -8_000].map((xNm): IpcTestPoint => ({
      ...point,
      feature: 'via',
      ref: null,
      pin: null,
      xNm,
    }));
    const checks = checkAssembly({ components: [], freePads: [], vias }, { ipc });
    expect(checks.ipc).toMatchObject([
      { status: '通过', metrics: { positionMm: 0.008 } },
      { status: '通过', metrics: { positionMm: 0.00616 } },
    ]);
  });

  it('即使双格式相同，也独立核对中点、角度、面别、参考点与 1 脚', () => {
    const pnp = [
      {
        ...placement,
        layer: 'T' as const,
        rotation: 0,
        midYNm: 20_000,
        refYNm: null,
        padYNm: -20_000,
      },
    ];
    const checks = checkAssembly(data, { ...files, pnpCsv: pnp, pnpXlsx: pnp });
    expect(checks.pnpConsistency).toMatchObject([{ status: '通过' }]);
    for (const row of checks.pnp!) {
      expect(row.status).toBe('不达标');
      expect(row.reason).toMatch(/中点.*角度.*面别.*参考点.*1 脚/);
      expect(row.metrics).toMatchObject({ angleDeg: 90, pin1Mm: 0.02 });
    }
  });

  it('BOM 展开多位号，不吞重复项；排除不加入 BOM 的器件时说明依据', () => {
    const snapshot = {
      ...data,
      components: [component, { ...component, Designator: 'U2', pins: [], AddIntoBom: false }],
    };
    const checks = checkAssembly(snapshot, {
      ...files,
      bomCsv: [{ ...bom, designators: ['U1', 'U1'], supplierPart: 'C202' }],
    });
    expect(checks.bom).toMatchObject([
      { status: '不达标', reason: '数量与位号数不同、立创编号不同' },
      { status: '不达标', reason: '多出记录' },
      { status: '已说明的差异', reason: '器件设置 AddIntoBom=false，不应出现在 BOM 中' },
      { status: '通过' },
      { status: '已说明的差异' },
    ]);
  });

  it('双格式检查表头、原始单元格、其余解析字段，忽略行号', () => {
    const checks = checkAssembly(data, {
      ...files,
      headers: { bomCsv: ['Quantity'], bomXlsx: ['Qty'] },
      bomXlsx: [{ ...bom, cells: ['1'] }],
      pnpXlsx: [{ ...placement, line: 10, device: 'changed' }],
    });
    expect(checks.bomConsistency).toMatchObject([{ reason: '表头不同' }, { reason: 'cells 不同' }]);
    expect(checks.pnpConsistency).toMatchObject([{ reason: 'device 不同' }]);
  });

  it('有期望时缺表判失败，两侧都无记录时未核对', () => {
    const missing = checkAssembly(data, {});
    expect(missing.bom).toMatchObject([{ status: '不达标' }, { status: '不达标' }]);
    expect(missing.pnp).toMatchObject([{ status: '不达标' }, { status: '不达标' }]);
    const empty = checkAssembly({ components: [], freePads: [], vias: [] }, {});
    expect(
      Object.values(empty)
        .flat()
        .every((row) => row.status === '未核对'),
    ).toBe(true);
  });
});
