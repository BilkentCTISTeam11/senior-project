/** Stands in for `src/model-child.ts` in tests of its callers: the same steps in this process, so that their mocks and spies work. */
import type { inModelChild as real } from '../../src/model-child.js';
import { runModelSteps } from '../../src/model-steps.js';

export const inModelChild: typeof real = (job) => runModelSteps(job);
