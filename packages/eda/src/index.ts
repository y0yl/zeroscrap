export const EDA_ADAPTER_VERSION = '0.0.0';

export { parseEnvelope } from './envelope.ts';
export type { EdaEnvelope, EdaErrorInfo, EdaFail, EdaOk } from './envelope.ts';
export { compareVersions, MIN_CLI_VERSION, parseHelpHeader, VERIFIED_VERSION } from './version.ts';
export type { EdaClientVersion, EdaEdition } from './version.ts';
export { EDA_CLI_ENV, locateEdaCli } from './locate.ts';
export type { LocateDeps, LocatedCli } from './locate.ts';
export { EdaClient, nodeExec, templatePath } from './client.ts';
export { buildReference } from './reference.ts';
export * from './live.ts';
export { BlobNotRetainedError, readBlobChunks } from './blob-chunks.ts';
export type {
  EdaDoctorValue,
  EdaOpenValue,
  EdaRunMode,
  EdaSession,
  Exec,
  ExecResult,
  TemplateName,
} from './client.ts';

export { checkAssembly, type AssemblyFiles } from './assembly-check.ts';
export { parsePoured, parsePolygonPath, withContourWidth, type PouredFill } from './poured.ts';
export { limits, matchPairs, milToMm, record, rows, type Detail } from './verification.ts';
export {
  expectedHoles,
  expectedOpenings,
  expectedProfile,
  expectedTracks,
  linePolygon,
  pouredPolygons,
  toNm,
  type LayerKind,
  type HoleMm,
  type LineMm,
} from './expected-geometry.ts';
export {
  checkHole,
  checkOpening,
  compareCenters,
  distance,
  matchStrokes,
  matchTracks,
  outcome,
  type MeasuredOpening,
  type StrokeMm,
} from './geometry-check.ts';
