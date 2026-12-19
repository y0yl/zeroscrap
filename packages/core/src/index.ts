export const CORE_VERSION = '0.0.0';

export { ParseError } from './errors.ts';
export type { ParseErrorInit } from './errors.ts';

export { decodeText, sniffDelimiter, sniffTable, splitDelimited } from './parsers/table-sniff.ts';
export type {
  DecodedText,
  Delimiter,
  LineEnding,
  SniffedTable,
  TableRow,
  TextEncoding,
} from './parsers/table-sniff.ts';

export { parseIpcD356 } from './parsers/ipc-d-356.ts';
export type { IpcD356File, IpcPath, IpcPoint, IpcTestPoint } from './parsers/ipc-d-356.ts';

export { readXlsx } from './parsers/xlsx.ts';
export type { XlsxOptions, XlsxTable } from './parsers/xlsx.ts';
export { readTable } from './parsers/table.ts';
export type { InputTable } from './parsers/table.ts';
export { parseBom, parsePickAndPlace } from './parsers/assembly.ts';
export type {
  AssemblyTable,
  BomRecord,
  CoordinateUnit,
  PickAndPlaceOptions,
  PickAndPlaceRecord,
} from './parsers/assembly.ts';

export { parseGerber } from './parsers/gerber.ts';
export type * from './model/gerber.ts';
export type * from './model/gerber-aperture.ts';

export { parseExcellon } from './parsers/excellon.ts';
export { mergeDrillFiles } from './parsers/merge-drill-files.ts';
export type * from './model/excellon.ts';

export type * from './geometry/types.ts';
export {
  area,
  boundsOf,
  distanceToPolygon,
  pointInPolygon,
  pointInRing,
  signedArea,
} from './geometry/measure.ts';
export { flattenSegment } from './geometry/curves.ts';
export { renderLayer } from './geometry/layer.ts';
export { renderDrills } from './geometry/drills.ts';
export { splitIslands } from './geometry/islands.ts';
export { indexIslands } from './geometry/spatial.ts';
export { extractBoardProfile } from './geometry/profile.ts';
export * from './render/svg.ts';

export { difference, intersection, offset, union } from './geometry/boolean.ts';
export * from './check/findings.ts';
export type * from './check/reference.ts';
export { layerName } from './check/reference.ts';
export { referenceFromIpc356 } from './check/ipc-reference.ts';
export { buildPhysicalBoard } from './check/physical.ts';
export type * from './check/physical.ts';
export { checkConnectivity } from './check/connectivity.ts';
export type { ConnectivityOptions, ConnectivityStats } from './check/connectivity.ts';
export { compareNetlists, parseJlcedaNetlist } from './check/netlist.ts';
export type { Netlist } from './check/netlist.ts';
export { classifyFile, loadPackage, unzipPackage } from './check/package.ts';
export type { LayerRole, PackageFile, ProductionPackage } from './check/package.ts';
export { renderHtmlReport } from './report/html.ts';
export type { ReportInput } from './report/html.ts';
export { runChecks } from './check/run.ts';
export type { CheckInput, CheckOutcome } from './check/run.ts';
export type * from './check/clearance.ts';
