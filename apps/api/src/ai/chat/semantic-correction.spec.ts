import { describe, expect, it, vi } from 'vitest';
import { correctionIntegrity, semanticCorrectionEnabled, SemanticCorrectionTurn } from './semantic-correction';
import type { Placement } from './chat.events';

type Card = Extract<Placement, { kind: 'rearrange' }>;
const plan = (ids = ['chair'], deferred = ['Paint the wall blue']): Card => ({
  kind: 'rearrange', designId: 'room', designVersion: 1, products: [],
  planProposal: { designId: 'room', designVersion: 1, userRequest: 'Move the chair and paint the wall.',
    actions: ids.map((targetId, i) => ({ id: 'a' + i, targetId, mode: 'move', destination: [{ kind: 'displacement', direction: 'west', distanceM: 0.3 }] })), deferred },
});
const mismatch = { verified: false, retryable: true, failures: [{ category: 'direction_mismatch' as const, code: 'WRONG_DIRECTION' }] };
const good = { verified: true, retryable: false, failures: [] };

describe('bounded S3.2 correction', () => {
  it('is opt-in and unavailable in production', () => {
    expect(semanticCorrectionEnabled({})).toBe(false);
    expect(semanticCorrectionEnabled({ NODE_ENV: 'production', AI_SEMANTIC_CORRECTION: 'on' })).toBe(false);
    expect(semanticCorrectionEnabled({ NODE_ENV: 'development', AI_SEMANTIC_CORRECTION: 'on' })).toBe(true);
  });

  it('allows one retry, verifies the replacement and retains lineage and the residual', async () => {
    const state = new SemanticCorrectionTurn();
    expect(await state.inspect(plan(), 'first', async () => mismatch)).toMatchObject({ kind: 'retry' });
    expect(state.startCorrection()).toBe(true);
    expect(state.startCorrection()).toBe(false);
    const corrected = plan();
    const verify = vi.fn(async () => good);
    expect(await state.inspect(corrected, 'second', verify)).toEqual({ kind: 'accept', parentAttemptId: 'first' });
    expect(corrected.planProposal?.deferred).toEqual(['Paint the wall blue']);
    expect(verify).toHaveBeenCalledOnce();
    expect(await state.inspect(plan(), 'third', verify)).toMatchObject({ kind: 'clarify' });
    expect(verify).toHaveBeenCalledOnce();
  });

  it('rejects expanded movement or dropped residual before the second verifier call', async () => {
    for (const next of [plan(['chair', 'lamp']), plan(['chair'], [])]) {
      const state = new SemanticCorrectionTurn();
      await state.inspect(plan(), 'first', async () => mismatch);
      state.startCorrection();
      const verify = vi.fn(async () => good);
      expect(await state.inspect(next, 'second', verify)).toMatchObject({ kind: 'clarify' });
      expect(verify).not.toHaveBeenCalled();
    }
  });

  it('never retries an unsupported capability, stale proposal, or other non-semantic failure', async () => {
    for (const category of ['unsupported', 'revision_conflict', 'physical_infeasibility', 'integration_conflict', 'search_exhaustion'] as const) {
      const state = new SemanticCorrectionTurn();
      expect(await state.inspect(plan(), 'first', async () => ({ verified: false, retryable: true, failures: [{ category, code: 'ERROR' }] })))
        .toMatchObject({ kind: 'clarify' });
      expect(state.startCorrection()).toBe(false);
    }
  });

  it('a valid initial card needs no correction; an empty unverified ledger never authorizes one', async () => {
    expect(await new SemanticCorrectionTurn().inspect(plan(), 'first', async () => good)).toEqual({ kind: 'accept' });
    expect(await new SemanticCorrectionTurn().inspect(plan(), 'first', async () => ({ ...good, verified: false }))).toMatchObject({ kind: 'clarify' });
    expect(correctionIntegrity({ ...plan(), designVersion: 2 }, plan())).toMatchObject([{ category: 'revision_conflict' }]);
  });
});
