import { describe, expect, it } from 'vitest';
import { behaviourEnv } from '../../../test/live/eval/config-hash';
import { evalChunkMaxItems } from '../../../test/live/eval/run-cell';
import { cellRelations } from '../../../test/live/eval/score';

const rows = (list: [string, string][]) => list.map(([feature, outcome]) => ({ feature, outcome, costUsd: 0, durationMs: 0 }));
const base = { a5Items: 50, dropped: 0, trimmed: 1, forgotten: 0, nullItemDrops: 0, bare: 3, belowFloor: 0 };

describe('AI-17b eval: chunked relations cells', () => {
  it('k relations rows of k chunks are no retry; a chunk retry is counted per chunk; the wall time is the slowest chunk', () => {
    const chunks = [
      { items: 17, others: 33, outcome: 'ok' as const, ms: 21_000, maxTokens: 4096 },
      { items: 17, others: 33, outcome: 'retried' as const, ms: 34_000, maxTokens: 6144, retryReason: 'AI_MAX_TOKENS' },
      { items: 16, others: 34, outcome: 'failed' as const, ms: 9_000, maxTokens: 4096, failReason: 'AI_TIMEOUT' },
    ];
    const ledger = rows([['brief', 'success'], ['selection', 'success'], ['relations', 'success'], ['relations', 'truncated'], ['relations', 'success'], ['relations', 'provider_error']]);
    expect(cellRelations({ ...base, chunks, foreign: 2, splitClosures: 0, cycleBreaks: 1 }, ledger)).toEqual({
      ...base, truncated: true, retried: false, chunks, failedChunks: 1, retriedChunks: 1, maxChunkMs: 34_000, foreign: 2, splitClosures: 0, cycleBreaks: 1,
    });
    // One more relations row than chunks + chunk retries is the proposal's retry (only possible through another feature today).
    expect(cellRelations({ ...base, chunks }, [...ledger, ...rows([['relations', 'success']])]).retried).toBe(true);
    expect(cellRelations({ ...base, chunks }, [...ledger, ...rows([['layout-repair', 'invalid_output'], ['layout-repair', 'success']])]).retried).toBe(true);
  });

  it('an unchunked cell reads as before (no chunk keys)', () => {
    const out = cellRelations(base, rows([['relations', 'truncated'], ['relations', 'success']]));
    expect(out).toEqual({ ...base, truncated: true, retried: true });
  });

  it('AI_EVAL_CHUNK_MAX_ITEMS: unset is production; a whole number 1..64 overrides; it enters the config only when set', () => {
    expect(evalChunkMaxItems(undefined)).toBeUndefined();
    expect(evalChunkMaxItems(' ')).toBeUndefined();
    expect(evalChunkMaxItems('12')).toBe(12);
    for (const bad of ['0', '65', '2.5', 'x']) expect(() => evalChunkMaxItems(bad)).toThrow();
    expect(behaviourEnv({})).not.toHaveProperty('AI_EVAL_CHUNK_MAX_ITEMS');
    expect(behaviourEnv({ AI_EVAL_CHUNK_MAX_ITEMS: '12' })).toMatchObject({ AI_EVAL_CHUNK_MAX_ITEMS: '12' });
  });
});
