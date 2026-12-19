import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';
import type { ProductionExport, ExportedFile } from '@zeroscrap/eda';
import type { Reply, Request } from '../../../packages/plugin/src/messages.ts';

export function fixture(): ProductionExport {
  function file(name: string, bytes = readFileSync('examples/file-mode/clean-2L/' + name)) {
    return { name, size: bytes.length, type: '', base64: bytes.toString('base64') };
  }
  const net = file('net', Buffer.from('{"components":{}}'));
  return {
    editorVersion: 'mock',
    project: { uuid: 'p', friendlyName: '测试', name: 'test' },
    board: { name: 'B', pcbUuid: 'pcb', schUuid: 'sch' },
    data: {
      stackup: { layers: [1, 2].map((layerId) => ({ layerId, kind: 'copper', zIndex: layerId })) },
      components: [
        {
          Designator: 'C1',
          PrimitiveId: 'part',
          Layer: 2,
          Rotation: 0,
          X: 100,
          Y: -200,
          AddIntoBom: true,
          Footprint: { name: 'C0603' },
          pins: [],
        },
      ],
      freePads: [],
      fills: [],
      lines: [],
      polylines: [],
      arcs: [],
      pours: [],
      poured: [],
      vias: [],
    },
    files: {
      gerber: file('gerber.zip'),
      pnpCsv: file('pnp.csv'),
      bomCsv: file('bom.csv'),
      pcbNetlistFile: net,
    },
    schNetlists: { JLCEDA: net },
    timings: {},
    errors: [],
  };
}

type Row = Record<string, unknown>;
// 从图元快照模拟原型上的 getState_*，实际导出、解析和核验均运行扩展代码。
function primitive(row: Row) {
  const prototype: Row = {};
  for (const [key, value] of Object.entries(row)) {
    prototype['getState_' + key] = () => {
      if (key === 'PourFills')
        return (value as { path: { polygonSource: unknown } }[]).map((fill) => ({
          ...fill,
          path: { getSourceStrictComplex: () => fill.path.polygonSource },
        }));
      return value;
    };
  }
  return Object.create(prototype) as Row;
}
class Reader {
  result = '';
  onload?: () => void;
  readAsDataURL(file: ExportedFile) {
    this.result = 'data:;base64,' + file.base64;
    this.onload?.();
  }
}
export function mockEditor(
  source = fixture(),
  onProgress?: (reply: Reply, handle: (message: Request) => void) => void,
) {
  const { files, data, board } = source;
  const target = {
    name: board.name,
    pcb: { uuid: board.pcbUuid, name: 'PCB1' },
    schematic: { uuid: board.schUuid, page: [{ uuid: 'page' }] },
  };
  const doc = { uuid: board.pcbUuid, tabId: 'original' };
  const all = (key: string) => ({ getAll: () => (data[key] as Row[]).map(primitive) });
  const progress: string[] = [];
  let handle: (message: Request) => void;
  let receive: (reply: Reply) => void;
  let close: () => Promise<boolean>;
  const eda = {
    sys_Environment: { getEditorCurrentVersion: () => source.editorVersion },
    dmt_Project: { getCurrentProjectInfo: () => source.project, waitForReady: () => true },
    dmt_SelectControl: { getCurrentDocumentInfo: () => doc },
    dmt_Board: {
      getAllBoardsInfo: () => [
        { name: 'NoPcb', schematic: { uuid: 'sch-only' } },
        { name: 'Other', pcb: { uuid: 'wrong', name: 'PCB2' } },
        target,
      ],
    },
    dmt_EditorControl: {
      openDocument: vi.fn((uuid: string) => 'tab-' + uuid),
      waitForDocumentReady: () => true,
      activateDocument: vi.fn<(tab: string) => boolean>().mockReturnValue(true),
    },
    pcb_ManufactureData: {
      getGerberFile: () => files.gerber,
      getPickAndPlaceFile: vi.fn(() => files.pnpCsv),
      getBomFile: vi.fn(() => files.bomCsv),
      getNetlistFile: () => files.pcbNetlistFile,
    },
    pcb_PrimitiveComponent: {
      ...all('components'),
      getAllPinsByPrimitiveId: (id: string) => {
        const c = (data.components as Row[]).find((c) => c.PrimitiveId === id)!;
        return (c.pins as Row[]).map(primitive);
      },
    },
    pcb_PrimitivePad: all('freePads'),
    pcb_PrimitiveFill: all('fills'),
    pcb_PrimitivePolyline: all('polylines'),
    pcb_PrimitiveVia: all('vias'),
    pcb_PrimitiveLine: all('lines'),
    pcb_PrimitiveArc: all('arcs'),
    pcb_PrimitivePour: all('pours'),
    pcb_PrimitivePoured: all('poured'),
    lib_Footprint: {
      getDocumentSource: (id: string) =>
        (data.footprints as Record<string, { source: string }> | undefined)?.[id]?.source,
    },
    pcb_Layer: { getStackup: () => data.stackup },
    sch_Document: { waitForAllDocsConsistent: vi.fn(() => ({ ok: true, timeout: false })) },
    sch_ManufactureData: { getNetlistFile: () => source.schNetlists.JLCEDA },
    pcb_Document: { navigateToCoordinates: vi.fn(() => true) },
    pcb_Net: { highlightNet: vi.fn(() => true), unhighlightNet: vi.fn(() => true) },
    pcb_SelectControl: { doSelectPrimitives: vi.fn(() => true), clearSelected: vi.fn(() => true) },
    sys_MessageBus: {
      subscribe: (_topic: string, listener: typeof handle) => {
        handle = listener;
        return { cancel: vi.fn() };
      },
      publish: (_topic: string, reply: Reply) => {
        if (reply.type === 'progress') {
          progress.push(reply.stage);
          if (onProgress) onProgress(reply, handle);
          else handle({ type: 'painted', id: reply.id });
        } else receive(reply);
      },
    },
    sys_IFrame: {
      openIFrame: (
        _url: string,
        _w: number,
        _h: number,
        _id: string,
        props: { onBeforeCloseCallFn: typeof close },
      ) => {
        close = props.onBeforeCloseCallFn;
        return true;
      },
    },
    sys_FileSystem: {
      saveFile: vi.fn<(blob: Blob, name: string) => Promise<void>>().mockResolvedValue(undefined),
    },
  };
  function execute(code: string) {
    return runInNewContext(
      code,
      {
        eda,
        FileReader: Reader,
        Blob,
        TextDecoder,
        setTimeout,
        clearTimeout,
        __CLI__: { args: { board: board.name } },
      },
      { contextCodeGeneration: { strings: false, wasm: false } },
    ) as unknown;
  }
  function send(message: Request) {
    return new Promise<Reply>((resolve) => {
      receive = resolve;
      handle(message);
    });
  }
  return { eda, execute, send, progress, close: () => close() };
}
