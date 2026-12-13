import { LIVE_ENABLED } from '../guard'; // FIRST: existing CI rejection and opt-in boundary.
import { describe, expect, it } from 'vitest';

/** Never part of unit/e2e. No automatic creation, migration, seeding, server or Redis startup. */
describe.skipIf(!LIVE_ENABLED || process.env.RUN_AI_CHAT_EVAL !== '1')('AI-25 P5 guarded chat eval', () => {
  it('runs real ChatService turns against the existing fixture database within the per-call spend cap', async () => {
    const { runLiveChatEval } = await import('./runtime');
    const result = await runLiveChatEval();
    expect(result.records.length).toBeGreaterThan(0);
    // Exhaustion stops the run and is reported as incomplete, rather than claiming all 30 scenarios passed.
    if (!result.stopped) expect(result.records.every((record) => record.failures.length === 0)).toBe(true);
  }, 600_000);
});
