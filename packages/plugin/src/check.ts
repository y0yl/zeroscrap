import { restore } from './navigation.ts';
import {
  loadPackage,
  runChecks,
  unzipPackage,
  parseBom,
  parsePickAndPlace,
  renderHtmlReport,
  type CheckOutcome,
} from '@zeroscrap/core';
import {
  liveInput,
  fileBytes,
  validateExport,
  type ProductionExport,
  type ExportedFile,
} from '@zeroscrap/eda/production';
import { parseConfig, applySeverity } from '@zeroscrap/eda/config';
import { exportProduction } from './template.js';

export interface Inputs {
  config?: { name: string; text: string };
  production?: { gerber: ExportedFile; pnp?: ExportedFile; bom?: ExportedFile };
}

export interface Result {
  board: string;
  elapsed: number;
  outcome: CheckOutcome;
  notes: string[];
}

// 工程里有一块板没有 PCB 时，编辑器的 getCurrentBoardInfo 会抛出异常，因此从板列表里匹配。
export async function currentBoard() {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  const boards = (await eda.dmt_Board.getAllBoardsInfo()) ?? [];
  const board = boards.find((b) => b.pcb && b.pcb.uuid === doc?.uuid);
  if (doc && board) return { name: board.name, pcbUuid: doc.uuid };
  const names = boards.filter((b) => b.pcb).map((b) => b.name + ' 的 ' + b.pcb.name);
  throw new Error(
    names.length
      ? '当前文档不是要核验的 PCB。请在工程树中打开 ' + names.join('、') + '，再点核验。'
      : '工程里没有关联到板子的 PCB，无法核验。',
  );
}

async function readBoard(board: string, pcbUuid: string | undefined, local: boolean) {
  const original = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (pcbUuid && original?.uuid !== pcbUuid) throw new Error('当前文档已改变，请重新核验。');
  if (!board.trim()) throw new Error('请指定板名。');
  try {
    const source = await exportProduction({
      args: {
        board,
        pcbUuid,
        strictFocus: true,
        only: [
          'gerber',
          ...(!local ? ['pnpCsv', 'bomCsv'] : []),
          'pcbNetlistFile',
          'components',
          'footprints',
          'freePads',
          'fills',
          'polylines',
          'vias',
          'lines',
          'arcs',
          'pours',
          'poured',
          'stackup',
          'schConsistent',
          'schNetlist',
        ],
      },
    });
    return validateExport(source, board);
  } finally {
    await restore(original?.tabId);
  }
}

export async function verify(
  target: { name: string; pcbUuid?: string },
  inputs: Inputs = {},
  progress?: (stage: string) => Promise<void>,
) {
  const started = Date.now();
  const { config, production } = inputs;
  const settings = config
    ? parseConfig(config.text, config.name)
    : { options: {}, severityOverrides: {} };
  await progress?.('1 / 4　导出生产文件，读取 PCB 图元与两份网表');
  const source = await readBoard(target.name, target.pcbUuid, !!production);
  await progress?.('2 / 4　换算工程坐标与焊盘几何');
  const input = liveInput(source);
  await progress?.('3 / 4　解析 Gerber、钻孔与装配表');
  const current = loadPackage(input.files);
  const pack = production
    ? loadPackage(
        unzipPackage(fileBytes(production.gerber, 'Gerber 压缩包'), production.gerber.name),
      )
    : current;
  const pickAndPlace = production?.pnp
    ? parsePickAndPlace(fileBytes(production.pnp, '坐标文件'), production.pnp.name)
    : input.pickAndPlace;
  const bom = production?.bom
    ? parseBom(fileBytes(production.bom, 'BOM'), production.bom.name)
    : input.bom;
  await progress?.('4 / 4　核验连通性、装配与生产数据，大板可能需要较长时间');
  const outcome = runChecks({
    package: pack,
    current: production ? current : undefined,
    reference: input.reference,
    netlists: input.netlists,
    pickAndPlace,
    bom,
    options: settings.options,
  });
  const notes = applySeverity(outcome, settings.severityOverrides);
  const elapsed = Date.now() - started;
  const result: Result = { board: source.board.name, elapsed, outcome, notes };
  const checkedAt = new Date().toLocaleString('zh-CN');
  const meta: [string, string][] = [
    ['工程', source.project.friendlyName],
    ['客户端', source.editorVersion],
    ['核验时间', checkedAt],
    [
      '生产文件',
      production
        ? [production.gerber.name, production.pnp?.name, production.bom?.name]
            .filter(Boolean)
            .join('、')
        : '当前 PCB 实时导出',
    ],
    ['配置', config?.name ?? '默认'],
    ['耗时', elapsed + ' ms'],
  ];
  for (const note of notes) meta.push(['严重度覆盖', note]);
  return {
    result,
    pcbUuid: source.board.pcbUuid,
    components: componentIds(source),
    report: () => renderHtmlReport({ title: result.board, package: pack, meta, outcome }),
  };
}

function componentIds(source: ProductionExport) {
  const ids = new Map<string, string>();
  for (const c of source.data.components as { Designator: string; PrimitiveId: string }[])
    ids.set(c.Designator, c.PrimitiveId);
  return ids;
}

export type Run = Awaited<ReturnType<typeof verify>>;
