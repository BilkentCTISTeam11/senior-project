import { describe, expect, it } from 'vitest';
import { AI_CONVERSE_MODELS } from '../ai/ai.types';
import { isAiModelUsable } from '../ai/ai-pricing';
import { detailedWorkOf } from './agent-loop';
import { AI_CONVERSE_LIMITS, AI_LEASE_SCOPES } from '../ai/ai.types';
import {
  AGENT_CLASSIFIER_MAX_PHOTOS, AGENT_CLASSIFIER_MAX_TOKENS, AGENT_CLASSIFIER_SCHEMA, AGENT_COMPLEX_LONG_CALL, AGENT_ESCALATED_TIER, AGENT_REVISE_CAPS, AGENT_TIERS, classificationOf, classifierAnswerOf, classifierPhotos,
  buildFailureKind, classifierTimeoutMs, effectiveTier, escalationOf, escalationTrigger, reviewDifferences, reviewerTierOf, shortCallOf, tierFromClassifier, type EscalationInput,
  AGENT_BUILD_PHASE_MODEL, AGENT_ESCALATE_DIFFERENCES_LEAN, buildPhaseTier, leanReviewEscalates, reviewStructural, reviewStructuralSc4f, sc4fLeanReviewerTier, closedReviewerTier,
  AGENT_ESCALATE_BUILD_PHASE_DIFFERENCES, AGENT_LEAN_REREVIEW_DIFFERENCES, AGENT_LEAN_REVIEWER_MODEL, leanAgentTier, leanReviewerTier,
} from './agent-tier';
import { PHOTO_MODEL_ROUND_CALLS_MAX } from './run-state';
import { PHOTO_MODEL_ROW_LEASE_SECONDS } from './run-store';

/** OC-17 part A3: the tier table, the classifier's answer and the escalation rules, as pure functions. */
describe('OC-17 part A3: the tier table (owner, 2026-12-13)', () => {
  it('SIMPLE and MODERATE on Sonnet high, COMPLEX and the escalated MODERATE on Opus high; caps under the row\'s backstop of 64', () => {
    expect(AGENT_TIERS.SIMPLE).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'high', checks: 1 });
    expect(AGENT_TIERS.MODERATE).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'high', checks: 2 });
    expect(AGENT_TIERS.COMPLEX).toMatchObject({ model: 'claude-opus-5-6', effort: 'high', checks: 2 });
    expect(AGENT_ESCALATED_TIER).toMatchObject({ model: 'claude-opus-5-6', effort: 'high' });
    for (const tier of [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]) {
      expect(AI_CONVERSE_MODELS).toContain(tier.model);
      // The agent's and the reviewer's features may run on the tier's model (Sonnet is approved for these two only).
      expect(isAiModelUsable(tier.model, 'capture-build')).toBe(true);
      expect(isAiModelUsable(tier.model, 'capture-review')).toBe(true);
      expect(tier.callCap).toBeLessThanOrEqual(PHOTO_MODEL_ROUND_CALLS_MAX);
      expect(tier.maxTokens).toBeLessThanOrEqual(16_000);
      expect(tier.timeoutMs).toBeLessThanOrEqual(395_000);
    }
  });

  it('budgets with headroom over the measurement, and under the test stack\'s product budget of 6 USD', () => {
    // Measured: Sonnet about 0.2 USD a product; Opus high 0.8-1.5 USD (the armchair needed more than 1.4 USD).
    expect(AGENT_TIERS.SIMPLE.budgetMicroUsd).toBeGreaterThanOrEqual(3n * 200_000n);
    expect(AGENT_TIERS.MODERATE.budgetMicroUsd).toBeGreaterThanOrEqual(5n * 200_000n);
    expect(AGENT_TIERS.COMPLEX.budgetMicroUsd).toBeGreaterThanOrEqual(2n * 1_500_000n);
    expect(AGENT_ESCALATED_TIER.budgetMicroUsd).toBeGreaterThan(AGENT_TIERS.MODERATE.budgetMicroUsd + 1_500_000n);
    for (const tier of [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]) expect(tier.budgetMicroUsd).toBeLessThan(6_000_000n);
    // The escalated tier only widens what MODERATE had.
    expect(AGENT_ESCALATED_TIER.callCap).toBeGreaterThan(AGENT_TIERS.MODERATE.callCap);
    expect(AGENT_ESCALATED_TIER.checks).toBeGreaterThan(AGENT_TIERS.MODERATE.checks);
  });

  it('effectiveTier: none before the classifier, the classified tier, the escalated one after the escalation', () => {
    expect(effectiveTier({ tier: null })).toBeNull();
    expect(effectiveTier({ tier: 'SIMPLE' })).toBe(AGENT_TIERS.SIMPLE);
    expect(effectiveTier({ tier: 'MODERATE', escalation: { from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'CALLS', roundCalls: 24 } })).toBe(AGENT_ESCALATED_TIER);
  });
});

describe('OC-27 D1: room for a COMPLEX call (spec §4.4, owner 2026-12-20)', () => {
  it('only a COMPLEX round recorded with long calls asks 20 000 tokens in 300 s; its other limits, a revision\'s caps and every other row stay', () => {
    expect(effectiveTier({ tier: 'COMPLEX' })).toBe(AGENT_TIERS.COMPLEX);
    expect(effectiveTier({ tier: 'COMPLEX', longCalls: false })).toBe(AGENT_TIERS.COMPLEX);
    expect(effectiveTier({ tier: 'COMPLEX', longCalls: true })).toEqual({ ...AGENT_TIERS.COMPLEX, maxTokens: 20_000, timeoutMs: 300_000 });
    for (const tier of ['SIMPLE', 'MODERATE'] as const) expect(effectiveTier({ tier, longCalls: true })).toBe(AGENT_TIERS[tier]);
    expect(effectiveTier({ tier: 'MODERATE', longCalls: true, escalation: { from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'CALLS', roundCalls: 24 } })).toBe(AGENT_ESCALATED_TIER);
    // A COMPLEX revision: the REVISE caps and the long call; a precision revision runs on the escalated row (spec scope: unchanged).
    expect(effectiveTier({ tier: 'COMPLEX', longCalls: true, revision: {} })).toEqual({ ...AGENT_TIERS.COMPLEX, ...AGENT_REVISE_CAPS, ...AGENT_COMPLEX_LONG_CALL });
    expect(effectiveTier({ tier: 'COMPLEX', longCalls: true, revision: { precision: ['simetrik'] } })).toMatchObject({ maxTokens: 16_000, timeoutMs: 240_000 });
    // The reviewer of a long-call round inherits the row (Opus high, 20 000 / 300 s).
    expect(reviewerTierOf(effectiveTier({ tier: 'COMPLEX', longCalls: true })!)).toMatchObject({ model: 'claude-opus-5-6', effort: 'high', maxTokens: 20_000, timeoutMs: 300_000 });
  });

  it('the long call\'s budgets are the row\'s: the round budget, the finish reserve and the reviewer\'s costs do not move', () => {
    const long = effectiveTier({ tier: 'COMPLEX', longCalls: true })!;
    for (const key of ['callCap', 'checks', 'budgetMicroUsd', 'finishReserveMicroUsd', 'reviewStartMicroUsd', 'reviewCallMicroUsd'] as const) expect(long[key]).toBe(AGENT_TIERS.COMPLEX[key]);
  });

  it('every deadline fits the leases: under the build lease less its 5 s margin, and the build lease under the row lease; every cap within the client\'s', () => {
    const buildLeaseMs = AI_LEASE_SCOPES.build.ttlSeconds * 1000;
    const rows = [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER, effectiveTier({ tier: 'COMPLEX', longCalls: true })!];
    for (const row of rows) {
      expect(row.timeoutMs).toBeLessThanOrEqual(buildLeaseMs - 5_000);
      expect(row.timeoutMs).toBeLessThan(PHOTO_MODEL_ROW_LEASE_SECONDS * 1000);
      expect(row.maxTokens).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxTokens);
      expect(reviewerTierOf(row).timeoutMs).toBe(row.timeoutMs);
    }
    expect(buildLeaseMs).toBeLessThanOrEqual(PHOTO_MODEL_ROW_LEASE_SECONDS * 1000);
    // After a 300 s call, 180 s of the row lease (renewed by the call's note) are left for the ledger, the transcript and the work.
    expect(PHOTO_MODEL_ROW_LEASE_SECONDS * 1000 - AGENT_COMPLEX_LONG_CALL.timeoutMs).toBe(180_000);
  });

  it('shortCallOf: a long-call row falls back to today\'s 16 000 / 240 s; any other row has no fallback (it is today\'s call)', () => {
    expect(shortCallOf(effectiveTier({ tier: 'COMPLEX', longCalls: true })!)).toEqual(AGENT_TIERS.COMPLEX);
    for (const row of [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]) expect(shortCallOf(row)).toBeNull();
  });
});

describe('OC-17 part A3: the classifier', () => {
  it('its schema is closed, has no score key, and its call stays inside the pre-check feature\'s cap', () => {
    const schema = AGENT_CLASSIFIER_SCHEMA as { properties: Record<string, unknown>; additionalProperties: boolean; required: string[] };
    expect(Object.keys(schema.properties).sort()).toEqual(['features', 'reason', 'tier']);
    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(['features', 'reason', 'tier']);
    expect(JSON.stringify(schema)).not.toMatch(/score/i);
    expect(AGENT_CLASSIFIER_MAX_TOKENS).toBe(2048);
    // Haiku, the pre-check's default model, is approved for the pre-check feature: no model gate changes for the classifier.
    expect(isAiModelUsable('claude-haiku-5-5', 'capture-precheck')).toBe(true);
  });

  it('reads an answer leniently (a long reason is cut, features de-duplicated) and refuses anything else', () => {
    expect(classifierAnswerOf({ tier: 'COMPLEX', features: ['upholstery', 'upholstery'], reason: 'x'.repeat(300) })).toEqual({ tier: 'COMPLEX', features: ['upholstery'], reason: 'x'.repeat(120) });
    expect(classifierAnswerOf({ tier: 'HARD', features: [], reason: '' })).toBeUndefined();
    expect(classifierAnswerOf({ tier: 'SIMPLE', features: ['wings'], reason: '' })).toBeUndefined();
    expect(classifierAnswerOf({ tier: 'SIMPLE', features: [], reason: '', score: 3 })).toBeUndefined();
    expect(classifierAnswerOf(null)).toBeUndefined();
  });

  it('the code rules on top', () => {
    expect(tierFromClassifier({ tier: 'SIMPLE', features: [] })).toBe('SIMPLE');
    expect(tierFromClassifier({ tier: 'SIMPLE', features: ['upholstery'] })).toBe('MODERATE');
    expect(tierFromClassifier({ tier: 'SIMPLE', features: ['scallop_or_carving'] })).toBe('MODERATE');
    expect(tierFromClassifier({ tier: 'SIMPLE', features: ['upholstery', 'curved_profile'] })).toBe('COMPLEX');
    expect(tierFromClassifier({ tier: 'COMPLEX', features: [] })).toBe('COMPLEX');
    expect(tierFromClassifier({ tier: 'MODERATE', features: ['curved_profile'] })).toBe('MODERATE');
  });

  it('at most 12 photos, spread over the set; a deadline inside the plain lease', () => {
    expect(classifierPhotos(3)).toEqual([0, 1, 2]);
    const many = classifierPhotos(30);
    expect(many).toHaveLength(AGENT_CLASSIFIER_MAX_PHOTOS);
    expect(many[0]).toBe(0);
    expect(many.at(-1)).toBe(29);
    expect(classifierTimeoutMs(120)).toBe(60_000);
    expect(classifierTimeoutMs(30)).toBe(25_000);
  });

  it('what work keeps of it is closed', () => {
    expect(classificationOf({ by: 'CLASSIFIER', answered: 'SIMPLE', features: ['glass', 'nope'], code: null, reason: 'x' })).toEqual({ by: 'CLASSIFIER', answered: 'SIMPLE', features: ['glass'], code: null });
    expect(classificationOf({ by: 'MODEL' })).toBeNull();
  });
});

describe('OC-17 part A3: escalation', () => {
  const base: EscalationInput = {
    tier: 'MODERATE', escalated: false, current: AGENT_TIERS.MODERATE, builds: [], hasPassingBuild: false, check: null, roundCalls: 5, spentMicroUsd: 0n, toldToFinish: false,
  };

  it('reads the reviewer\'s difference list leniently', () => {
    expect(reviewDifferences('{"differences":[{"part":"a"},{"part":"b"}]}')).toBe(2);
    expect(reviewDifferences('Here: ```json\n{"differences":[]}\n```')).toBe(0);
    expect(reviewDifferences('no json')).toBeNull();
    expect(reviewDifferences('{"differences": "many"}')).toBeNull();
  });

  it('each trigger of a MODERATE round', () => {
    expect(escalationTrigger(base)).toBeNull();
    expect(escalationTrigger({ ...base, check: { j: 1, differences: 3 } })).toBe('REVIEW_DIFFERENCES');
    expect(escalationTrigger({ ...base, check: { j: 1, differences: 2 } })).toBeNull();
    // The last check that still lists two differences (one is not enough).
    expect(escalationTrigger({ ...base, check: { j: 2, differences: 2 } })).toBe('REVIEW_DIFFERENCES');
    expect(escalationTrigger({ ...base, check: { j: 2, differences: 1 } })).toBeNull();
    expect(escalationTrigger({ ...base, check: { j: 1, differences: null } })).toBeNull();
    expect(escalationTrigger({ ...base, builds: ['EVAL_FAILED', 'PYTHON_FAILED'] })).toBe('BUILD_FAILURES');
    expect(escalationTrigger({ ...base, builds: ['EVAL_FAILED', 'BUILT'] })).toBeNull();
    // A timed-out build is the sandbox's timing, not the script's refusal.
    expect(escalationTrigger({ ...base, builds: ['EVAL_FAILED', 'TIMED_OUT'] })).toBeNull();
    expect(escalationTrigger({ ...base, spentMicroUsd: 900_000n })).toBe('BUDGET');
    expect(escalationTrigger({ ...base, spentMicroUsd: 899_999n })).toBeNull();
    expect(escalationTrigger({ ...base, roundCalls: 24 })).toBe('CALLS');
    expect(escalationTrigger({ ...base, roundCalls: 23 })).toBeNull();
    // An unread spend skips only the budget rule.
    expect(escalationTrigger({ ...base, spentMicroUsd: null, roundCalls: 24 })).toBe('CALLS');
  });

  it('OC-29 A2 (sc-4c): two failures escalate only when their kinds differ; only three or more differences escalate (one review a round); BUDGET and CALLS as before', () => {
    const sc4c = { ...base, sc4c: true, current: { ...AGENT_TIERS.MODERATE, checks: 1 } };
    const kinds = (...entries: { status: string; errorClass?: string }[]) => ({ builds: entries.map((entry) => entry.status), kinds: entries.map(buildFailureKind) });
    const strict = { status: 'STRICT_FAILED', errorClass: 'NON_MANIFOLD' };
    // The recorded sehpa (b608402b): two non-manifold cuts in a row; and two Python errors (both class OTHER).
    expect(escalationTrigger({ ...sc4c, ...kinds(strict, strict) })).toBeNull();
    expect(escalationTrigger({ ...sc4c, ...kinds({ status: 'PYTHON_FAILED', errorClass: 'OTHER' }, { status: 'PYTHON_FAILED', errorClass: 'OTHER' }) })).toBeNull();
    expect(escalationTrigger({ ...sc4c, ...kinds(strict, strict, strict, strict) })).toBeNull();
    // Different kinds: the class, or the status with the same class.
    expect(escalationTrigger({ ...sc4c, ...kinds({ status: 'PYTHON_FAILED', errorClass: 'OTHER' }, strict) })).toBe('BUILD_FAILURES');
    expect(escalationTrigger({ ...sc4c, ...kinds({ status: 'EVAL_FAILED', errorClass: 'OTHER' }, { status: 'PYTHON_FAILED', errorClass: 'OTHER' }) })).toBe('BUILD_FAILURES');
    expect(escalationTrigger({ ...sc4c, ...kinds(strict, { status: 'BUILT' }) })).toBeNull();
    // Without the kinds nothing escalates on builds (never guessed).
    expect(escalationTrigger({ ...sc4c, builds: ['EVAL_FAILED', 'PYTHON_FAILED'] })).toBeNull();
    // One review: two differences at it do not escalate, three do (the sehpa's review listed three).
    expect(escalationTrigger({ ...sc4c, check: { j: 1, differences: 2 } })).toBeNull();
    expect(escalationTrigger({ ...sc4c, check: { j: 1, differences: 3 } })).toBe('REVIEW_DIFFERENCES');
    expect(escalationTrigger({ ...sc4c, spentMicroUsd: 900_000n })).toBe('BUDGET');
    expect(escalationTrigger({ ...sc4c, roundCalls: 24 })).toBe('CALLS');
    expect(buildFailureKind({ status: 'BUILT' })).toBeNull();
    expect(buildFailureKind({ status: 'TIMED_OUT' })).toBeNull();
    expect(buildFailureKind({ status: 'PYTHON_FAILED' })).toBe('PYTHON_FAILED:OTHER');
  });

  it('OC-29 (lean): one review escalates at four differences when the answer does not say which are structural; at three with one structural when it does', () => {
    const lean = { ...base, sc4c: true, lean: true, current: { ...AGENT_TIERS.MODERATE, checks: 1 } };
    // The recorded sehpa's one review (b608402b): three differences, no kind per difference: no escalation now; four escalate.
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: 3 } })).toBeNull();
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: 3, structural: null } })).toBeNull();
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: AGENT_ESCALATE_DIFFERENCES_LEAN } })).toBe('REVIEW_DIFFERENCES');
    // An answer that names each difference's aspect: three with one structural escalate; three of colour and texture do not.
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: 3, structural: 1 } })).toBe('REVIEW_DIFFERENCES');
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: 5, structural: 0 } })).toBeNull();
    expect(escalationTrigger({ ...lean, check: { j: 1, differences: 2, structural: 2 } })).toBeNull();
    expect(leanReviewEscalates(4, null)).toBe(true);
    // The build rules are sc-4c's (A2), and without `lean` the standard three still escalate.
    expect(escalationTrigger({ ...lean, builds: ['STRICT_FAILED', 'STRICT_FAILED'], kinds: ['STRICT_FAILED:NON_MANIFOLD', 'STRICT_FAILED:NON_MANIFOLD'] })).toBeNull();
    expect(escalationTrigger({ ...lean, lean: undefined, check: { j: 1, differences: 3 } })).toBe('REVIEW_DIFFERENCES');
    // The reviewer's answer today names no aspect (null); an answer that does is counted, missing and invented parts as structural.
    expect(reviewStructural('{"differences":[{"part":"top","fix":"x"}],"missing":[],"invented":[]}')).toBeNull();
    expect(reviewStructural('{"differences":[{"part":"top","aspect":"Colour"},{"part":"legs","aspect":"texture"}],"missing":["shelf"]}')).toBe(1);
    expect(reviewStructural('{"differences":[{"part":"top","aspect":"shape"},{"part":"legs","aspect":"joint"}]}')).toBe(2);
    expect(reviewStructural('no json')).toBeNull();
  });

  it('OC-29 E (lean): a COMPLEX build phase runs on Sonnet with COMPLEX\'s caps; it escalates as MODERATE does, back to Opus on COMPLEX\'s own row', () => {
    expect(buildPhaseTier(AGENT_TIERS.COMPLEX)).toEqual({ ...AGENT_TIERS.COMPLEX, model: AGENT_BUILD_PHASE_MODEL });
    expect(AGENT_BUILD_PHASE_MODEL).toBe('claude-sonnet-5-6');
    expect(buildPhaseTier(AGENT_TIERS.COMPLEX).reviewerModel).toBe('claude-opus-5-6');
    const phase = { ...base, tier: 'COMPLEX' as const, current: AGENT_TIERS.COMPLEX, sc4c: true, lean: true, buildPhase: true };
    const kinds = (...entries: string[]) => ({ builds: entries.map((entry) => entry.split(':')[0]!), kinds: entries });
    expect(escalationTrigger({ ...phase, ...kinds('STRICT_FAILED:NON_MANIFOLD', 'PYTHON_FAILED:OTHER') })).toBe('BUILD_FAILURES');
    expect(escalationTrigger({ ...phase, ...kinds('STRICT_FAILED:NON_MANIFOLD', 'STRICT_FAILED:NON_MANIFOLD') })).toBeNull();
    expect(escalationTrigger({ ...phase, check: { j: 1, differences: 4 } })).toBe('REVIEW_DIFFERENCES');
    // Architect review C: the build phase goes back to Opus at two differences of its one review (a MODERATE round keeps four).
    expect(AGENT_ESCALATE_BUILD_PHASE_DIFFERENCES).toBe(2);
    expect(escalationTrigger({ ...phase, check: { j: 1, differences: 2 } })).toBe('REVIEW_DIFFERENCES');
    expect(escalationTrigger({ ...phase, check: { j: 1, differences: 1 } })).toBeNull();
    expect(escalationTrigger({ ...phase, tier: 'MODERATE', current: { ...AGENT_TIERS.MODERATE, checks: 1 }, buildPhase: undefined, check: { j: 1, differences: 2 } })).toBeNull();
    expect(escalationTrigger({ ...phase, spentMicroUsd: 2_250_000n })).toBe('BUDGET');
    // Outside the build phase a COMPLEX round never escalates.
    expect(escalationTrigger({ ...phase, buildPhase: undefined, ...kinds('STRICT_FAILED:NON_MANIFOLD', 'PYTHON_FAILED:OTHER') })).toBeNull();
    // Escalated from COMPLEX: COMPLEX's row (Opus high, 3.00 USD, 40 calls, its long calls), not the escalated MODERATE row.
    const escalation = { from: 'COMPLEX' as const, to: 'OPUS_HIGH' as const, trigger: 'BUILD_FAILURES' as const, roundCalls: 6 };
    expect(effectiveTier({ tier: 'COMPLEX', escalation }, { oneReview: true })).toEqual({ ...AGENT_TIERS.COMPLEX, checks: 1 });
    expect(effectiveTier({ tier: 'COMPLEX', escalation, longCalls: true })).toMatchObject({ model: 'claude-opus-5-6', maxTokens: 20_000, budgetMicroUsd: 3_000_000n, callCap: 40 });
    expect(effectiveTier({ tier: 'MODERATE', escalation: { ...escalation, from: 'MODERATE' } })).toBe(AGENT_ESCALATED_TIER);
  });

  it('OC-29 (lean, architect review A, owner decisions 1 and 2): one fixed effort per conversation; Sonnet reviews SIMPLE and MODERATE, Opus COMPLEX', () => {
    const complex = effectiveTier({ tier: 'COMPLEX' }, { oneReview: true })!;
    const moderate = effectiveTier({ tier: 'MODERATE' }, { oneReview: true })!;
    // The agent: a COMPLEX round's Opus seeing and measuring at medium (decision 1), its Sonnet build phase at medium, a MODERATE
    // round's Sonnet conversation at medium; the caps, budget and reviewer of the row unchanged.
    expect(leanAgentTier(complex, {})).toEqual({ ...complex, effort: 'medium' });
    expect(leanAgentTier(complex, { buildPhase: { from: {} } })).toEqual({ ...complex, model: 'claude-sonnet-5-6', effort: 'medium' });
    expect(leanAgentTier(moderate, {})).toEqual({ ...moderate, effort: 'medium' });
    // After an escalation (a model switch, which rebuilds the cache anyway): the escalated row as it is, Opus high.
    const fromComplex = { from: 'COMPLEX' as const, to: 'OPUS_HIGH' as const, trigger: 'REFUSAL' as const, roundCalls: 9 };
    const escalatedComplex = effectiveTier({ tier: 'COMPLEX', escalation: fromComplex }, { oneReview: true })!;
    expect(leanAgentTier(escalatedComplex, { escalation: fromComplex, buildPhase: { from: {} } })).toEqual(escalatedComplex);
    expect(escalatedComplex).toMatchObject({ model: 'claude-opus-5-6', effort: 'high' });
    const fromModerate = { ...fromComplex, from: 'MODERATE' as const, trigger: 'BUILD_FAILURES' as const };
    expect(leanAgentTier(AGENT_ESCALATED_TIER, { escalation: fromModerate })).toBe(AGENT_ESCALATED_TIER);
    // A precision revision keeps the owner's Opus high (OC-22), its reviewer too.
    const precision = { precision: ['simetrik'] };
    const precise = effectiveTier({ tier: 'MODERATE', revision: precision })!;
    expect(leanAgentTier(precise, { revision: precision })).toEqual(precise);
    expect(leanReviewerTier(precise, { tier: 'MODERATE', revision: precision })).toEqual(reviewerTierOf(precise));
    // The reviewer: Sonnet medium for SIMPLE and MODERATE (decision 2), Opus medium for COMPLEX (its build phase too), for an
    // escalated round, and for the Opus review after a Sonnet one.
    expect(AGENT_LEAN_REVIEWER_MODEL).toBe('claude-sonnet-5-6');
    expect(leanReviewerTier(moderate, { tier: 'MODERATE' })).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'medium', callCap: moderate.callCap });
    expect(leanReviewerTier(AGENT_TIERS.SIMPLE, { tier: 'SIMPLE' })).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'medium' });
    expect(leanReviewerTier(moderate, { tier: 'MODERATE' }, true)).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(leanReviewerTier(leanAgentTier(complex, { buildPhase: {} }), { tier: 'COMPLEX' })).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(leanReviewerTier(AGENT_ESCALATED_TIER, { tier: 'MODERATE', escalation: fromModerate })).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(AGENT_LEAN_REREVIEW_DIFFERENCES).toBe(3);
    // REFUSAL is a trigger a stored round reads back (an escalation dropped on reload would send it back to Sonnet).
    expect(escalationOf(fromComplex)).toEqual(fromComplex);
  });

  it('with a passing build the budget and the call rules do not escalate (the agent is told to finish instead)', () => {
    expect(escalationTrigger({ ...base, hasPassingBuild: true, spentMicroUsd: 1_000_000n, roundCalls: 30 })).toBeNull();
    expect(escalationTrigger({ ...base, hasPassingBuild: true, check: { j: 1, differences: 4 } })).toBe('REVIEW_DIFFERENCES');
  });

  it('never after the agent was told to finish now: the cap is not raised then', () => {
    expect(escalationTrigger({ ...base, toldToFinish: true, check: { j: 1, differences: 9 }, builds: ['EVAL_FAILED', 'EVAL_FAILED'], roundCalls: 30 })).toBeNull();
  });

  it('at most once a round, and never from SIMPLE or COMPLEX', () => {
    expect(escalationTrigger({ ...base, escalated: true, current: AGENT_ESCALATED_TIER, check: { j: 3, differences: 9 }, builds: ['EVAL_FAILED', 'EVAL_FAILED'] })).toBeNull();
    for (const tier of ['SIMPLE', 'COMPLEX'] as const) {
      expect(escalationTrigger({ ...base, tier, current: AGENT_TIERS[tier], check: { j: 1, differences: 9 }, builds: ['EVAL_FAILED', 'EVAL_FAILED'], roundCalls: 39, spentMicroUsd: 5_000_000n })).toBeNull();
    }
  });

  it('the escalation survives every step (`detailedWorkOf` keeps it), and a malformed one is not guessed at', () => {
    expect(escalationOf({ from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'BUDGET', roundCalls: 7 })).toEqual({ from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'BUDGET', roundCalls: 7 });
    expect(escalationOf({ from: 'MODERATE', to: 'SONNET', trigger: 'BUDGET', roundCalls: 7 })).toBeNull();
    const work = {
      engine: 'DETAILED', photoPlan: { photos: [0], edge: 1024, shas: ['a'.repeat(64)] }, roundStartedAt: new Date(0).toISOString(), size: { width: 1, depth: 1, height: 1 },
      tier: 'MODERATE', seq: 0, transcriptSha: 'b'.repeat(64), after: { callId: '00000000-0000-4000-8000-000000000000' },
      escalation: { from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'CALLS', roundCalls: 24 }, budgetWarned: true,
      classification: { by: 'DEFAULT', answered: null, features: [], code: 'AI_TIMEOUT' },
    };
    expect(detailedWorkOf(work)).toMatchObject({ tier: 'MODERATE', escalation: work.escalation, budgetWarned: true, classification: work.classification });
    expect(detailedWorkOf({ ...work, escalation: { from: 'MODERATE' } })).toBeNull();
    expect(detailedWorkOf({ ...work, tier: 'HARD' })).toBeNull();
  });

  it('OC-27: the round\'s finish version and long calls survive every step; any other value reads as f1 and off (never guessed up)', () => {
    const work = {
      engine: 'DETAILED', photoPlan: { photos: [0], edge: 1024, shas: ['a'.repeat(64)] }, roundStartedAt: new Date(0).toISOString(), size: { width: 1, depth: 1, height: 1 },
      tier: 'COMPLEX', seq: 0, transcriptSha: 'b'.repeat(64), after: { callId: '00000000-0000-4000-8000-000000000000' },
    };
    expect(detailedWorkOf({ ...work, finishVersion: 'f2', longCalls: true })).toMatchObject({ finishVersion: 'f2', longCalls: true });
    // OC-27 §5.0i: f3 is a stored version too (an older API reads it as f1).
    expect(detailedWorkOf({ ...work, finishVersion: 'f3' })).toMatchObject({ finishVersion: 'f3' });
    // OC-30 step 1: so is f4 (f3 with the library).
    expect(detailedWorkOf({ ...work, finishVersion: 'f4' })).toMatchObject({ finishVersion: 'f4' });
    for (const odd of [{}, { finishVersion: 'f1', longCalls: false }, { finishVersion: 'f5', longCalls: 'yes' }, { finishVersion: 2, longCalls: 1 }]) {
      const read = detailedWorkOf({ ...work, ...odd })!;
      expect(read).not.toHaveProperty('finishVersion');
      expect(read).not.toHaveProperty('longCalls');
      expect(effectiveTier(read)).toBe(AGENT_TIERS.COMPLEX);
    }
    expect(effectiveTier(detailedWorkOf({ ...work, longCalls: true })!)).toMatchObject({ maxTokens: 20_000, timeoutMs: 300_000 });
  });

  it('OC-29 E: the lean flags and the build phase survive every step; a build phase whose Opus conversation does not read is not guessed at', () => {
    const work = {
      engine: 'DETAILED', photoPlan: { photos: [0], edge: 1024, shas: ['a'.repeat(64)] }, roundStartedAt: new Date(0).toISOString(), size: { width: 1, depth: 1, height: 1 },
      tier: 'COMPLEX', seq: 9, transcriptSha: 'b'.repeat(64), after: { callId: '00000000-0000-4000-8000-000000000000' },
    };
    const from = { seq: 8, transcriptSha: 'c'.repeat(64), after: { toolUseId: 'toolu_01', writer: '00000000-0000-4000-8000-000000000001' } };
    expect(detailedWorkOf({ ...work, lean: true, buildPhase: { from } })).toMatchObject({ lean: true, buildPhase: { from } });
    // Architect review D: the Opus conversation's last prompt is kept with it (a value that does not read is left out).
    expect(detailedWorkOf({ ...work, lean: true, buildPhase: { from: { ...from, promptTokens: 61_000 } } })!.buildPhase).toEqual({ from: { ...from, promptTokens: 61_000 } });
    expect(detailedWorkOf({ ...work, lean: true, buildPhase: { from: { ...from, promptTokens: -1 } } })!.buildPhase).toEqual({ from });
    expect(detailedWorkOf({ ...work, lean: true, buildPhaseOff: true })).toMatchObject({ buildPhaseOff: true });
    // The per-message effort's flag of the first lean version is no longer read.
    const plain = detailedWorkOf({ ...work, lean: 'yes', effortsOff: true, buildPhaseOff: 'no' })!;
    for (const key of ['lean', 'effortsOff', 'buildPhase', 'buildPhaseOff']) expect(plain).not.toHaveProperty(key);
    expect(detailedWorkOf({ ...work, buildPhase: { from: { ...from, transcriptSha: 'x' } } })).toBeNull();
    expect(detailedWorkOf({ ...work, buildPhase: {} })).toBeNull();
  });
});

// OC-30 step 0 (S0.3): batch 1's M19 (eight size remarks) and M28 (two details, two missing details on its pedestals) escalated
// to Opus; sc-4f escalates a MODERATE round only on a structural difference.
describe('OC-30 step 0: escalation on a structural difference only (sc-4f)', () => {
  const parts = ['top', 'left_pedestal', 'right_pedestal', 'left_plinth', 'right_plinth'];
  it('reads the structural differences: a marked structure, a missing or invented part of its own; a detail on a part is not one', () => {
    const m28 = JSON.stringify({ differences: [{ part: 'left_pedestal' }, { part: 'right_pedestal' }],
      missing: ['recessed dark vertical slot at the centre of each pedestal\'s rounded end', 'raised arch-and-dots pattern on the long faces of the pedestals'], invented: [] });
    expect(reviewStructuralSc4f(m28, parts)).toBe(0);
    expect(reviewStructuralSc4f(JSON.stringify({ differences: [], missing: ['a lower shelf between the pedestals'] }), parts)).toBe(1);
    expect(reviewStructuralSc4f(JSON.stringify({ differences: [], invented: ['drawer handles'] }), parts)).toBe(1);
    expect(reviewStructuralSc4f(JSON.stringify({ differences: [{ part: 'top', kind: 'structure' }, { part: 'top', kind: 'size' }, { part: 'top', kind: 'detail' }] }), parts)).toBe(1);
    expect(reviewStructuralSc4f('no json', parts)).toBeNull();
  });
  it('escalates on a structural difference, never on a count', () => {
    const input = { tier: 'MODERATE' as const, escalated: false, current: AGENT_TIERS.MODERATE, builds: ['BUILT'], hasPassingBuild: true, roundCalls: 10, spentMicroUsd: 0n, toldToFinish: false, sc4c: true, sc4f: true };
    expect(escalationTrigger({ ...input, check: { j: 1, differences: 8, structural: 0 } })).toBeNull();
    expect(escalationTrigger({ ...input, check: { j: 1, differences: 1, structural: 1 } })).toBe('REVIEW_DIFFERENCES');
    // Without sc4f the count escalates, as before.
    expect(escalationTrigger({ ...input, sc4f: false, check: { j: 1, differences: 8, structural: 0 } })).toBe('REVIEW_DIFFERENCES');
  });
});

describe('OC-30 step 0: the sc-4f lean reviewer (code review)', () => {
  it('moves only a SIMPLE or MODERATE review to Sonnet medium; COMPLEX, escalated and the Opus fallback keep the tier\'s reviewer', () => {
    expect(sc4fLeanReviewerTier(AGENT_TIERS.MODERATE, { tier: 'MODERATE' })).toMatchObject({ model: AGENT_LEAN_REVIEWER_MODEL, effort: 'medium' });
    expect(sc4fLeanReviewerTier(AGENT_TIERS.COMPLEX, { tier: 'COMPLEX' })).toEqual(reviewerTierOf(AGENT_TIERS.COMPLEX));
    expect(sc4fLeanReviewerTier(AGENT_TIERS.COMPLEX, { tier: 'COMPLEX' }).effort).toBe('high');
    expect(sc4fLeanReviewerTier(AGENT_ESCALATED_TIER, { tier: 'MODERATE', escalation: { from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'REVIEW_DIFFERENCES', roundCalls: 9 } })).toEqual(reviewerTierOf(AGENT_ESCALATED_TIER));
    expect(sc4fLeanReviewerTier(AGENT_TIERS.SIMPLE, { tier: 'SIMPLE' }, true)).toEqual(reviewerTierOf(AGENT_TIERS.SIMPLE));
    expect(reviewStructuralSc4f(JSON.stringify({ differences: [], missing: ['a shelf'] }), [])).toBeNull();
  });
});

describe('OC-30 step 5 (sc-5b): the closed review\'s row', () => {
  it('Sonnet medium for SIMPLE and MODERATE, the tier\'s model at medium for COMPLEX and escalated rounds', () => {
    const row = (tier: 'SIMPLE' | 'MODERATE' | 'COMPLEX', escalation: unknown = null) => { const { model, effort } = closedReviewerTier(AGENT_TIERS[tier], { tier, escalation: escalation as never }); return [model, effort]; };
    expect(row('SIMPLE')).toEqual(['claude-sonnet-5-6', 'medium']);
    expect(row('MODERATE')).toEqual(['claude-sonnet-5-6', 'medium']);
    expect(row('COMPLEX')).toEqual([AGENT_TIERS.COMPLEX.reviewerModel, 'medium']);
    expect(row('MODERATE', { trigger: 'BUDGET' })).toEqual([AGENT_TIERS.MODERATE.reviewerModel, 'medium']);
  });
});
