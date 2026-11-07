import { describe, expect, it, vi } from 'vitest';
import { AI_TOKEN_CAPS, type AiRequest } from '../ai.types';
import { livingRoom } from './__fixtures__/world';
import { selectionTokens } from './pipeline';
import type { ProposalCore } from './propose.types';
import { DEFAULT_OPTIONS, PROPOSE_COST_CAP_MICRO_USD, StageRunner, type Clock } from './stage-runner';
import { NOTES_MAX_ITEMS, notesMessage, notesTypicalInputTokens } from './stages/notes';

/** AI-17 (rev 2 items 4-6): selection tokens, notes slice, cost cap and deadline for proposals of up to 50 items. */
describe('AI-17 limits', () => {
  it('selection tokens scale with the slots and equal the old request up to 18 slots (typical input up to 11)', () => {
    for (const n of [1, 5, 11]) expect(selectionTokens(n)).toEqual({ firstMaxTokens: 4096, retryMaxTokens: 8192, typicalInputTokens: 5600 });
    expect(selectionTokens(18).firstMaxTokens).toBe(4096);
    expect(selectionTokens(19).firstMaxTokens).toBe(4254);
    expect(selectionTokens(20)).toEqual({ firstMaxTokens: 4424, retryMaxTokens: 8192, typicalInputTokens: 9000 });
    expect(selectionTokens(30)).toEqual({ firstMaxTokens: 6124, retryMaxTokens: 8192, typicalInputTokens: 13_000 });
    expect(selectionTokens(60)).toEqual({ firstMaxTokens: 6144, retryMaxTokens: 8192, typicalInputTokens: 13_000 });
    expect(AI_TOKEN_CAPS.selection).toBe(8192);
    for (const n of [1, 20, 30, 60]) expect(selectionTokens(n).retryMaxTokens).toBeGreaterThan(selectionTokens(n).firstMaxTokens);
  });

  it('notes see up to 64 scene items and their typical input grows with them', () => {
    expect(NOTES_MAX_ITEMS).toBe(64);
    expect(notesTypicalInputTokens(0)).toBe(2000);
    expect(notesTypicalInputTokens(20)).toBe(2000);
    expect(notesTypicalInputTokens(50)).toBe(3200);
    expect(notesTypicalInputTokens(64)).toBe(3760);
    expect(notesTypicalInputTokens(500)).toBe(3760);
    const items = Array.from({ length: 70 }, (_, i) => ({ id: `i${i}`, productId: 'p', position: { x: 1, y: 0, z: 1 } }));
    const core = { scene: { items, lighting: { preset: 'DAYLIGHT' } }, aiItemIds: [], slots: [], unplaced: [] } as unknown as ProposalCore;
    const message = notesMessage({
      mode: 'FULL_ROOM', locale: 'tr', room: livingRoom(), core, brief: null, dims: new Map(), finishColours: { floor: [], wall: [] }, catalogueCategories: [],
    });
    expect(JSON.parse((message[0]!.content[0] as { text: string }).text).items).toHaveLength(64);
  });

  it('deadline 80 s and cost cap $0.03 (the monthly reservation and the eval reserve follow it)', () => {
    expect(DEFAULT_OPTIONS.deadlineMs).toBe(80_000);
    expect(DEFAULT_OPTIONS.costCapMicroUsd).toBe(30_000);
    expect(PROPOSE_COST_CAP_MICRO_USD).toBe(30_000);
    // 80 s + 2 s grace, the solve reserve kept inside the deadline: below the ~100 s Cloudflare origin timeout.
    expect(DEFAULT_OPTIONS.deadlineMs + 2_000).toBeLessThan(100_000);
  });

  it('a late 50-item retry fits the $0.03 cap where the old $0.02 refused it (COST_CAP)', async () => {
    // Spent so far: a cold brief, a 30-slot selection and three relations chunks, about 0.017 USD. The retry's worst case is a
    // 30-slot selection retry: 13,000 x 1.5 input + 8,192 output = 1,950 + 4,096 micro-USD.
    const spent = 17_000n;
    const run = async (costCapMicroUsd: number) => {
      const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
      const clock: Clock = { now: () => 0, signal: () => new AbortController().signal };
      const generate = vi.fn(async (_request: AiRequest<unknown>) => ({ data: { ok: true }, callId: 'c', model: 'claude-haiku-5-5', durationMs: 1 }));
      const runner = new StageRunner(
        { ai: { generate } as never, usage: { operationUsage: async () => ({ costMicroUsd: spent }) as never }, model: 'claude-haiku-5-5' },
        { userId: 'u1', operationId: 'prop-1', lease, startedAt: 0 }, { ...DEFAULT_OPTIONS, costCapMicroUsd }, clock,
      );
      const sel = selectionTokens(30);
      return runner.run({
        feature: 'selection', effort: 'low', firstMaxTokens: sel.retryMaxTokens, retryMaxTokens: sel.retryMaxTokens, typicalInputTokens: sel.typicalInputTokens,
        systemPrefix: 'p', schema: { type: 'object' }, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], parse: (json) => json,
      }).then(() => 'ran', (e: { reason?: string }) => e.reason);
    };
    await expect(run(DEFAULT_OPTIONS.costCapMicroUsd)).resolves.toBe('ran');
    await expect(run(20_000)).resolves.toBe('COST_CAP');
  });
});
