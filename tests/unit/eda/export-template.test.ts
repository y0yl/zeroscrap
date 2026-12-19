import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

import { EdaClient, exportProduction, templatePath } from '@zeroscrap/eda';
import { option, output, runSource } from './mock-invoke.ts';

const types = ['JLCEDA', 'EasyEDA', 'Allegro', 'PADS', 'Protel2', 'DISA', 'DSNET'];
const source = readFileSync(templatePath('export-production'), 'utf8');
const runTemplate = compileFunction(`return (async () => {\n${source}\n})();`, [
  '__CLI__',
  'eda',
  'FileReader',
]) as (
  cli: object,
  eda: object,
  reader: unknown,
) => Promise<{
  data: { poured: unknown; footprints: unknown };
  errors: { key: string; message: string }[];
  skipped: { key: string; reason: string }[];
  schNetlists: Record<string, unknown>;
}>;

class MockReader {
  result = 'data:text/plain;base64,eA==';
  onload?: () => void;
  readAsDataURL() {
    this.onload?.();
  }
}

function mockExport(retryPcbNetlists?: boolean) {
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: () => ({ uuid: 'project' }),
      waitForReady: () => true,
    },
    dmt_Board: {
      getAllBoardsInfo: () => [{ pcb: { uuid: 'pcb' }, schematic: { page: [{ uuid: 'page' }] } }],
    },
    dmt_EditorControl: {
      openDocument: () => true,
      waitForDocumentReady: () => true,
      activateDocument: () => true,
    },
    pcb_Net: { getNetlist: vi.fn((t: string) => t) },
    sch_Document: { waitForAllDocsConsistent: () => ({ ok: true, timeout: false }) },
    sch_ManufactureData: { getNetlistFile: vi.fn(() => ({ size: 1 })) },
    sys_Environment: { getEditorCurrentVersion: () => 'mock' },
  };
  const args = {
    only: ['pcbNetlist', 'schConsistent', 'schNetlist'],
    netlistTypes: types,
    retryPcbNetlists,
  };
  return { eda, run: () => runTemplate({ args }, eda, MockReader) };
}

describe('生产数据传输（mock EDA）', () => {
  const large = '内层铺铜'.repeat(750000) + '🔧';
  function transfer(text: string, fault?: 'interrupt' | 'truncate' | 'size') {
    const page = {};
    const calls: string[] = [];
    const eda = mockExport().eda;
    eda.dmt_Project.getCurrentProjectInfo = () => ({ uuid: 'project', friendlyName: text });
    const client = new EdaClient('mock', async (_, argv) => {
      const args = JSON.parse(option(argv, '--args')) as Record<string, unknown>;
      if (args.blobKey) {
        calls.push('export');
        args.only = ['pcbNetlist'];
      } else if (args.release) calls.push('release');
      else {
        calls.push('read');
        if (args.offset === 4194304) {
          if (fault === 'interrupt') throw new Error('读取中断');
          if (fault === 'truncate') args.length = 1;
          if (fault === 'size') args.size = 1;
        }
      }
      const value = await runSource(readFileSync(option(argv, '--code-file'), 'utf8'), {
        __CLI__: { args },
        eda,
        globalThis: page,
      });
      expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(8388608);
      return output(value);
    });
    return { page, calls, run: () => exportProduction(client, 'mock') };
  }

  it('超过 8 MiB 的中文跨分块逐字一致，最后释放暂存', async () => {
    expect(Buffer.byteLength(large)).toBeGreaterThan(8388608);
    const { run, page, calls } = transfer(large);
    expect((await run()).project.friendlyName).toBe(large);
    expect(calls).toEqual(['export', 'read', 'read', 'read', 'release']);
    expect(page).toEqual({});
  });

  it.each([
    ['interrupt', /读取中断/],
    ['truncate', /偏移 4194304 分块长度不符/],
    ['size', /Blob 长度不符/],
  ] as const)('分块失败 %s 时说明原因并释放暂存', async (fault, reason) => {
    const { run, page, calls } = transfer(large, fault);
    await expect(run()).rejects.toThrow(reason);
    expect(calls).toEqual(['export', 'read', 'read', 'release']);
    expect(page).toEqual({});
  });

  it('小板直接返回对象，只调用一次', async () => {
    const { run, page, calls } = transfer('小板');
    expect((await run()).project.friendlyName).toBe('小板');
    expect(calls).toEqual(['export']);
    expect(page).toEqual({});
  });
});

describe('export-production（mock EDA）', () => {
  it('按封装去重，单个源码超时、缺失或读取失败时保留其他结果', async () => {
    class Component {
      uuid: string;
      constructor(uuid: string) {
        this.uuid = uuid;
      }
      getState_PrimitiveId() {
        return this.uuid;
      }
      getState_Footprint() {
        return { uuid: this.uuid, libraryUuid: 'lib', name: 'R0603' };
      }
    }
    const getDocumentSource = vi.fn((uuid: string) => {
      if (uuid === 'slow') return new Promise(() => {});
      if (uuid === 'error') throw new Error('读取失败');
      return uuid === 'empty' ? '' : 'source';
    });
    const value = await runTemplate(
      { args: { only: ['footprints'], stepTimeoutMs: 20 } },
      {
        ...mockExport().eda,
        pcb_PrimitiveComponent: {
          getAll: () => ['slow', 'error', 'empty', 'ok', 'ok'].map((id) => new Component(id)),
          getAllPinsByPrimitiveId: () => [],
        },
        lib_Footprint: { getDocumentSource },
      },
      MockReader,
    );
    expect(getDocumentSource.mock.calls).toEqual(
      ['slow', 'error', 'empty', 'ok'].map((id) => [id, 'lib']),
    );
    expect(value.data.footprints).toMatchObject({ ok: { name: 'R0603', source: 'source' } });
    expect(value.errors.map((e) => e.key).sort()).toEqual([
      'footprints.empty',
      'footprints.error',
      'footprints.slow',
    ]);
    const client = {
      invokeTemplate: () => Promise.resolve({ ok: true, value }),
    } as unknown as EdaClient;
    await expect(exportProduction(client, 'mock')).resolves.toBe(value);
    value.errors.push({ key: 'freePads', message: '读取失败' });
    await expect(exportProduction(client, 'mock')).rejects.toThrow(/freePads/);
  });

  const paths = [
    ['R', 20, 30, 40, 50, 0, 0],
    ['CIRCLE', 25, 25, 2],
  ];
  const getSourceStrictComplex = vi.fn(() => paths);
  const fill = { id: 'f1', fill: true, lineWidth: 0.2, path: { getSourceStrictComplex } };
  const readPoured = (getAll: () => unknown) =>
    runTemplate(
      { args: { only: ['poured'] } },
      { ...mockExport().eda, pcb_PrimitivePoured: { getAll } },
      MockReader,
    );
  const poured = {
    getState_PrimitiveType: () => 'Poured',
    getState_PrimitiveId: () => 'p1',
    getState_PourPrimitiveId: () => 'outline',
    getState_Layer: () => 2,
    getState_PourFills: () => [fill],
  };

  it('从实际填充读取所有子路径，序列化后保留轮廓方向及线宽', async () => {
    getSourceStrictComplex.mockClear();
    const getAll = vi.fn().mockResolvedValue([poured]);
    const result = await readPoured(getAll);
    expect(getAll).toHaveBeenCalledExactlyOnceWith();
    expect(getSourceStrictComplex).toHaveBeenCalledExactlyOnceWith();
    expect(JSON.parse(JSON.stringify(result.data.poured))).toEqual([
      {
        PrimitiveType: 'Poured',
        PrimitiveId: 'p1',
        PourPrimitiveId: 'outline',
        Layer: 2,
        PourFills: [{ id: 'f1', lineWidth: 0.2, fill: true, path: { polygonSource: paths } }],
      },
    ]);
    expect(result.errors).toEqual([]);
  });

  it('空的覆铜列表和接口报错可区分，路径取值失败也会记录原因', async () => {
    const empty = await readPoured(() => []);
    expect(empty.data.poured).toEqual([]);
    expect(empty.errors).toEqual([]);
    const fail = () => {
      throw new Error('无法查询');
    };
    for (const getAll of [fail, () => [poured]]) {
      if (getAll !== fail) getSourceStrictComplex.mockImplementationOnce(fail);
      const result = await readPoured(getAll);
      expect(result.data.poured).toBeNull();
      expect(result.errors).toEqual([{ key: 'poured', message: '无法查询' }]);
    }
  });

  it('默认仅跳过 PCB 的两个已知超时格式，原理图仍导出全部七种', async () => {
    const { eda, run } = mockExport();
    const result = await run();
    expect(eda.pcb_Net.getNetlist.mock.calls.flat()).toEqual([
      'JLCEDA',
      'Allegro',
      'PADS',
      'Protel2',
      'DISA',
    ]);
    expect(result.skipped.map((s) => s.key)).toEqual(['pcbNetlist.EasyEDA', 'pcbNetlist.DSNET']);
    for (const skip of result.skipped) expect(skip.reason).toMatch(/4\.1\.128.*30 秒/);
    expect(eda.sch_ManufactureData.getNetlistFile.mock.calls).toEqual(
      types.map((t) => ['SCH_Netlist', t]),
    );
    expect(Object.keys(result.schNetlists)).toEqual(types);
    expect(result.errors).toEqual([]);
  });

  it('显式复测请求七种 PCB 网表，失败会记录并继续', async () => {
    const { eda, run } = mockExport(true);
    eda.pcb_Net.getNetlist.mockImplementation((t) => {
      if (t === 'EasyEDA') throw new Error('boom');
      return t;
    });
    const result = await run();
    expect(eda.pcb_Net.getNetlist.mock.calls.flat()).toEqual(types);
    expect(result.skipped).toEqual([]);
    expect(result.errors).toEqual([{ key: 'pcbNetlist.EasyEDA', message: 'boom' }]);
    expect(Object.keys(result.schNetlists)).toEqual(types);
  });

  it('画布一致性检查超时会记录错误并停止导出原理图网表', async () => {
    const { eda, run } = mockExport();
    eda.sch_Document.waitForAllDocsConsistent = () => ({ ok: false, timeout: true });
    const result = await run();
    expect(result.errors).toEqual([{ key: 'schConsistent', message: '等待原理图一致超时' }]);
    expect(eda.sch_ManufactureData.getNetlistFile).not.toHaveBeenCalled();
  });
});
