import type { Inputs, Result } from './check.ts';

export const requestTopic = 'zeroscrap.request';
export const replyTopic = 'zeroscrap.reply';

export type Request =
  | { type: 'ready' }
  | { type: 'painted'; id: number }
  | { type: 'check'; inputs: Inputs }
  | { type: 'locate'; id: string }
  | { type: 'report' };
export type Reply =
  | { type: 'ready'; board: string }
  | { type: 'progress'; board: string; stage: string; id: number }
  | { type: 'done'; result: Result }
  | { type: 'notice' | 'error'; text: string };
