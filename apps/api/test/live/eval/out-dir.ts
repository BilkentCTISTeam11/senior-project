import { resolve } from 'node:path';

/** `apps/api/test/live/eval/out` (git-ignored); `AI_EVAL_OUT` overrides. */
export const outRoot = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.AI_EVAL_OUT || resolve(__dirname, 'out'));
export const runDir = (runId: string, env: NodeJS.ProcessEnv = process.env): string => resolve(outRoot(env), runId);
