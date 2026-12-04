// Scratch config (not part of the repo suites): runs only the replay spec in this folder, with the placement-bench resolution.
// Bare imports of the spec (outside apps/api) are aliased to apps/api's node_modules.
import { resolve } from 'node:path';
import base from '../../../../apps/api/vitest.config';
const API = resolve(__dirname, '../../../../apps/api');
const nm = (p: string) => resolve(API, 'node_modules', p);
export default {
  ...base,
  resolve: { alias: [
    { find: '@keyif/scene-engine', replacement: resolve(API, '../../packages/scene-engine/src/index.ts') },
    { find: /^@keyif\/scene-schema$/, replacement: nm('@keyif/scene-schema') },
    { find: /^vitest$/, replacement: nm('vitest') },
  ] },
  test: { ...base.test, root: API, include: ['../../docs/evals/live-semantic-baseline-2026-12-04/replay/*.spec.ts'], testTimeout: 60000 },
};
