import { describe, expect, it } from 'vitest';
import { clarificationOf, mechanismOf, recoveryCategoryOf, recoveryCategoryOfFailure, recoveryParentOf, residualKey, scopeIntegrity, type RecoveryScope } from './recovery-turn';
import { SemanticCorrectionTurn, SemanticTurnBudget } from './semantic-correction';
import type { Placement } from './chat.events';
import type { PlanCardAttempt } from '../propose/plan-card-integrity';

type Card = Extract<Placement, { kind: 'rearrange' }>;
const scope: RecoveryScope = { designId: 'room', designVersion: 1, moveIds: ['chair'], keepIds: ['sofa'], modes: { chair: 'move' }, residuals: [residualKey('deferred', 'Paint the wall blue')] };
const plan = (over: { ids?: string[]; keep?: string[]; deferred?: string[]; mode?: 'move' | 'achieve'; version?: number; products?: number } = {}): Card => ({
  kind: 'rearrange', designId: 'room', designVersion: over.version ?? 1, products: Array.from({ length: over.products ?? 0 }, () => ({}) as never),
  planProposal: { designId: 'room', designVersion: over.version ?? 1, userRequest: 'Move the chair and paint the wall blue.',
    actions: (over.ids ?? ['chair']).map((targetId, i) => ({ id: `a${i + 1}`, targetId, mode: over.mode ?? 'move', destination: [{ kind: 'displacement', direction: 'west', distanceM: 0.3 }] })),
    deferred: over.deferred ?? ['Paint the wall blue'], keepItemIds: over.keep ?? ['sofa'] },
} as Card);

describe('S3.3 recovery categories and mechanisms', () => {
  it.each([
    ['EXCHANGE_INVALID', 'tool_contract', 'planner_retry'], ['INVALID_TOOL_INPUT', 'tool_contract', 'planner_retry'], ['UNSUPPORTED_NEEDS_ACTIONS', 'tool_contract', 'planner_retry'],
    ['ACTIONS_EXCLUSIVE', 'tool_contract', 'planner_retry'], ['DESTINATION_SLOT_UNRESOLVED', 'tool_contract', 'planner_retry'],
    ['CONTRADICTORY', 'semantic', 'planner_retry'], ['MISSING_QUANTITY', 'semantic', 'planner_retry'], ['MISSING_DESTINATION', 'ambiguous', 'clarify'],
    ['ITEM_AMBIGUOUS', 'ambiguous', 'clarify'], ['CONTEXT_STALE', 'ambiguous', 'clarify'], ['CONTEXT_MISSING', 'ambiguous', 'clarify'], ['AMBIGUOUS_REFERENCE', 'ambiguous', 'clarify'], ['AMBIGUOUS_INSTRUCTION', 'ambiguous', 'clarify'],
    ['REPLAN_EXHAUSTED', 'search_exhaustion', 'report'], ['NOT_FOUND', 'search_exhaustion', 'report'], ['BUDGET_EXHAUSTED', 'search_exhaustion', 'report'],
    ['INFEASIBLE', 'physical_infeasibility', 'report'], ['UNSAFE_BASELINE', 'physical_infeasibility', 'report'], ['POST_SAVE_GATE', 'physical_infeasibility', 'report'],
    ['COMPOSITION_MEMBER_UNSUPPORTED', 'unsupported', 'report'], ['EXCHANGE_NOOP', 'unsupported', 'report'], ['UNSUPPORTED_OPERATION', 'unsupported', 'report'],
    ['USER_REQUEST_UNBOUND', 'security_revision', 'stop'], ['USER_REQUEST_MISMATCH', 'security_revision', 'stop'], ['STALE_REVISION', 'security_revision', 'stop'], ['PLAN_STALE', 'security_revision', 'stop'],
    ['CORRECTION_AUTHORIZATION_CHANGED', 'security_revision', 'stop'], ['PROHIBITED_BY_USER', 'security_revision', 'stop'], ['VERSION_CONFLICT', 'security_revision', 'stop'],
    ['NEVER_HEARD_OF_IT', 'security_revision', 'stop'],
  ])('%s -> %s (%s)', (code, category, mechanism) => {
    expect(recoveryCategoryOf(code)).toBe(category);
    expect(mechanismOf(recoveryCategoryOf(code))).toBe(mechanism);
  });
  it('plan failure categories map to the same closed list', () => {
    expect(recoveryCategoryOfFailure({ category: 'direction_mismatch', code: 'WRONG_DIRECTION' })).toBe('semantic');
    expect(recoveryCategoryOfFailure({ category: 'physical_infeasibility', code: 'X' })).toBe('physical_infeasibility');
    expect(recoveryCategoryOfFailure({ category: 'revision_conflict', code: 'X' })).toBe('security_revision');
    expect(recoveryCategoryOfFailure({ category: 'search_exhaustion', code: 'REPLAN_EXHAUSTED' })).toBe('search_exhaustion');
  });
});

describe('S3.3 failTool: ONE planner retry per user turn, shared with semantic correction', () => {
  it('a tool_contract error with a scope retries once; the repaired card is checked against the scope; a second failure cannot retry', async () => {
    const turn = new SemanticCorrectionTurn();
    expect(turn.failTool('EXCHANGE_INVALID', scope, 'first')).toEqual({ kind: 'retry', category: 'tool_contract' });
    expect(turn.pending).toBe(true);
    expect(turn.startCorrection()).toBe(true);
    expect(turn.toolScope).toEqual(scope);
    expect(turn.toolAttemptId).toBe('first');
    expect(await turn.inspect(plan(), 'second', async () => ({ verified: true, failures: [], retryable: false }))).toEqual({ kind: 'accept', parentAttemptId: 'first' });
    expect(turn.failTool('EXCHANGE_INVALID', scope, 'third')).toMatchObject({ kind: 'clarify' });
  });
  it('a semantic failure of the repaired card cannot start a second correction', async () => {
    const turn = new SemanticCorrectionTurn();
    turn.failTool('CONTRADICTORY', scope, 'first'); turn.startCorrection();
    const verdict = { verified: false, retryable: true, failures: [{ category: 'direction_mismatch' as const, code: 'WRONG_DIRECTION' }] };
    expect(await turn.inspect(plan(), 'second', async () => verdict)).toMatchObject({ kind: 'clarify' });
  });
  it('without a scope it is a clarification; ambiguous / report / stop never retry and block further cards', () => {
    const none = new SemanticCorrectionTurn();
    expect(none.failTool('EXCHANGE_INVALID', undefined, 'a')).toMatchObject({ kind: 'clarify', category: 'tool_contract' });
    for (const code of ['ITEM_AMBIGUOUS', 'REPLAN_EXHAUSTED', 'INFEASIBLE', 'COMPOSITION_MEMBER_UNSUPPORTED', 'USER_REQUEST_UNBOUND']) {
      const turn = new SemanticCorrectionTurn();
      expect(turn.failTool(code, scope, 'a')).toMatchObject({ kind: 'answer' });
      expect(turn.pending).toBe(false);
      expect(turn.cardsBlocked).toBe(true);
    }
  });
  it('a card-origin retry (S3.2) and a tool-origin retry are the same single attempt', async () => {
    const turn = new SemanticCorrectionTurn();
    const mismatch = { verified: false, retryable: true, failures: [{ category: 'direction_mismatch' as const, code: 'WRONG_DIRECTION' }] };
    expect(await turn.inspect(plan(), 'first', async () => mismatch)).toMatchObject({ kind: 'retry' });
    expect(turn.toolScope).toBeUndefined();
    expect(turn.failTool('EXCHANGE_INVALID', scope, 'x')).toMatchObject({ kind: 'clarify' });
  });
});

describe('S3.3 scopeIntegrity: a repair never widens the first attempt nor drops its residuals', () => {
  const codes = (next: Card) => scopeIntegrity(scope, next).map((f) => f.code);
  it('accepts the same movement with the residual, keep list and mode kept', () => { expect(codes(plan())).toEqual([]); });
  it('refuses an added movement target, a changed mode, a lost keep, a dropped residual, a dropped target, products and a changed design', () => {
    expect(codes(plan({ ids: ['chair', 'lamp'] }))).toContain('CORRECTION_AUTHORIZATION_CHANGED');
    expect(codes(plan({ ids: ['lamp'] }))).toEqual(expect.arrayContaining(['CORRECTION_AUTHORIZATION_CHANGED', 'CORRECTION_TARGET_DROPPED']));
    expect(codes(plan({ mode: 'achieve' }))).toContain('CORRECTION_AUTHORIZATION_CHANGED');
    expect(codes(plan({ keep: [] }))).toContain('CORRECTION_AUTHORIZATION_CHANGED');
    expect(codes(plan({ deferred: [] }))).toContain('CORRECTION_RESIDUAL_DROPPED');
    expect(codes(plan({ products: 1 }))).toContain('CORRECTION_AUTHORIZATION_CHANGED');
    expect(codes(plan({ version: 2 }))).toContain('CORRECTION_REVISION_CHANGED');
  });
  it('a residual moved to another category counts as dropped; extra residuals are fine', () => {
    const moved = plan({ deferred: [] }); moved.planProposal!.unsupported = ['Paint the wall blue'];
    expect(codes(moved)).toContain('CORRECTION_RESIDUAL_DROPPED');
    expect(codes(plan({ deferred: ['Paint the wall blue', 'Hang a picture'] }))).toEqual([]);
  });
});

describe('S3.3 recoveryParentOf: the lineage of a repaired card whose first attempt had no card', () => {
  it('carries the parent attempt id and exactly the first attempt\'s residuals', () => {
    const next = { attemptId: '00000000-0000-4000-8000-000000000004', proposal: { ...plan().planProposal, source: { conversationId: 'c', messageId: 'm' } } } as unknown as PlanCardAttempt;
    const parent = recoveryParentOf({ ...scope, residuals: [residualKey('deferred', 'a'), residualKey('unsupported', 'b'), residualKey('deferred', 'c')] }, '00000000-0000-4000-8000-000000000002', next);
    expect(parent.attemptId).toBe('00000000-0000-4000-8000-000000000002');
    expect(parent.proposal.deferred).toEqual(['a', 'c']);
    expect(parent.proposal.unsupported).toEqual(['b']);
    expect(parent.proposal.actions).toEqual(next.proposal.actions);
  });
});

describe('S3.3 per-turn ledger', () => {
  it('routing joins the same counters and caps as the planner, verifier and correction calls', () => {
    const ledger = new SemanticTurnBudget();
    ledger.routing++; ledger.providerRequest();
    expect([ledger.routing, ledger.http]).toEqual([1, 1]);
    for (let i = 0; i < 28; i++) ledger.providerRequest();
    expect(ledger.begin('planner')).toBe(false); // http 29 + 2 > 30
  });
});

describe('S3.3 review fixes (Opus)', () => {
  it('MISSING_DESTINATION and MISSING_REFERENCE are clarifications (the user did not say it), never a model-filled retry', () => {
    for (const code of ['MISSING_DESTINATION', 'MISSING_REFERENCE']) {
      expect(recoveryCategoryOf(code)).toBe('ambiguous');
      expect(mechanismOf(recoveryCategoryOf(code))).toBe('clarify');
    }
  });
  it('a multi-item first descriptor (both armchairs, mode move) records the mode of EACH item: a split repair that weakens one to maintain/achieve is refused', () => {
    const both: RecoveryScope = { ...scope, moveIds: ['chair', 'chair2'], modes: { chair: 'move', chair2: 'move' } };
    const split = plan({ ids: ['chair', 'chair2'] });
    expect(scopeIntegrity(both, split).map(f => f.code)).toEqual([]);
    split.planProposal!.actions[1]!.mode = 'maintain';
    expect(scopeIntegrity(both, split).map(f => f.code)).toContain('CORRECTION_AUTHORIZATION_CHANGED');
    // two different modes stated for one item: no repair can match it
    const conflict: RecoveryScope = { ...scope, modes: { chair: 'conflict' } };
    expect(scopeIntegrity(conflict, plan()).map(f => f.code)).toContain('CORRECTION_AUTHORIZATION_CHANGED');
  });
});

describe('FIX-01 P2b.2: the final clarification names the missing piece', () => {
  it('maps a typed code to its own question and takes the first code that has one', () => {
    expect(clarificationOf(['ITEM_AMBIGUOUS'])?.tr).toContain('Hangi eşyayı kastettiğinizi');
    expect(clarificationOf(['RECOVERY_SCOPE_UNRESOLVED', 'MISSING_DESTINATION'])?.tr).toContain('nereye taşınmasını');
    // two mapped codes: the newest one (the failure that ended the turn) wins
    expect(clarificationOf(['ITEM_AMBIGUOUS', 'SEMANTIC_DIRECTION_MISMATCH'])?.tr).toContain('Hangi yöne');
    expect(clarificationOf(['DESTINATION_UNSUPPORTED'])?.en).toContain('cannot be checked reliably');
  });
  it('an unmapped or missing code gives nothing (the caller keeps the generic text)', () => {
    expect(clarificationOf(['CORRECTION_LIMIT'])).toBeUndefined();
    expect(clarificationOf([undefined])).toBeUndefined();
    expect(clarificationOf([])).toBeUndefined();
  });
});

it('FIX-01 R9: DESTINATION_INFEASIBLE is a physical infeasibility: reported to the user, never retried', () => {
  expect(recoveryCategoryOf('DESTINATION_INFEASIBLE')).toBe('physical_infeasibility');
  expect(mechanismOf(recoveryCategoryOf('DESTINATION_INFEASIBLE'))).toBe('report');
});
