// 合成语料、故障注入、评分器与运行器。packages/core 不得读取 faults/、oracle/ 和故障答案。
export * from './generator/design.ts';
export { planFaults, type FaultCounts } from './faults/plan.ts';
export * from './faults/judge.ts';
export { removeHoles } from './faults/drill.ts';
export type * from './faults/types.ts';
export * from './oracle/score.ts';
export * from './coverage.ts';
export * from './runner.ts';
export * from './assembly.ts';
export * from './faults/assembly.ts';
export * from './faults/production.ts';
export * from './production.ts';
