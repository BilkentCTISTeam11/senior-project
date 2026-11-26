import { describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai.errors';
import { FakeAi, FakeUsage, World, uuid } from '../propose/__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline } from '../propose/pipeline';
import { AiProposalFailedException } from '../propose/propose.errors';
import { OFF_TOPIC_BRIEF } from '../propose/stages/brief';
import { MAX_BRIEF_SLOTS } from '../propose/slots';
import { DEFAULT_OPTIONS, newOperationId } from '../propose/stage-runner';
import { emptyScene } from '@keyif/scene-schema';
import { briefCacheKey, EvalStop, MemoryBriefCache, ReplayAi } from '../../../test/live/eval/replay-ai';
import { describeError, evalMaxNewItems, MAX_NEW_ITEMS, runCell } from '../../../test/live/eval/run-cell';
import { CandidateRecorder } from '../../../test/live/eval/recorder';
import { happy, lease, testBrief, unitRig, briefOut } from './support';
import { CATEGORY_SLUGS, SURFACE_CATEGORIES } from '../propose/vocabulary';

const spec = (over = {}) => ({ brief: testBrief(over), templateKey: 'living-room' as const, repeat: 1 });

describe('replay AI port (MODE=candidates)', () => {
  it('over the World the pipeline records the same candidate calls as a normal run, and the selection call throws EvalStop through StageRunner', async () => {
    const run = async (mode: 'normal' | 'replay') => {
      const world = new World();
      const usage = new FakeUsage();
      const real = new FakeAi(usage, happy());
      const recorder = new CandidateRecorder(world.candidates);
      const keyParts = { briefId: 'b99', templateKey: 'living-room', repeat: 1, styles: ['modern'], model: usage.model, priceBand: { min: 30_000, max: 90_000 }, maxNewItems: 15 };
      const ai = mode === 'normal' ? real : new ReplayAi({ real, cache: new MemoryBriefCache(), keyParts, replayBrief: true, stopAtSelection: true });
      const pipeline = new ProposalPipeline({ ai, usage, candidates: recorder, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog });
      const input = {
        roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 1, operationId: newOperationId(), lease, startedAt: Date.now(), mode: 'FULL_ROOM' as const,
        brief: 'x', priceBand: keyParts.priceBand, allowMoveManual: false, pinned: [], room: world.room, working: emptyScene(uuid(1)), stored: emptyScene(uuid(1)), maxNewItems: 15, styles: ['modern'],
      };
      const outcome = await pipeline.run(input).then(() => 'completed', (e: unknown) => e);
      return { outcome, recorder, real };
    };
    const normal = await run('normal');
    const replay = await run('replay');
    expect(normal.outcome).toBe('completed');
    expect(replay.outcome).toBeInstanceOf(EvalStop);
    expect(replay.real.calls.map((c) => c.feature)).toEqual(['brief']);
    const shape = (calls: { slot: unknown; ctx: unknown }[]) => calls.map((c) => JSON.stringify([c.slot, c.ctx])).sort();
    expect(shape(replay.recorder.calls)).toEqual(shape(normal.recorder.calls));
    expect(replay.recorder.calls.length).toBeGreaterThan(4);
  });

  it('AI-12 F4: an off-topic live brief is not cached and stops the pipeline with OFF_TOPIC', async () => {
    const world = new World();
    const usage = new FakeUsage();
    const real = new FakeAi(usage, { ...happy(), brief: () => OFF_TOPIC_BRIEF });
    const cache = new MemoryBriefCache();
    const keyParts = { briefId: 'b98', templateKey: 'living-room', repeat: 1, styles: ['modern'], model: usage.model, priceBand: { min: 30_000, max: 90_000 }, maxNewItems: 15 };
    const ai = new ReplayAi({ real, cache, keyParts, replayBrief: true, stopAtSelection: true });
    const pipeline = new ProposalPipeline({ ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog });
    const error = await pipeline.run({
      roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 1, operationId: newOperationId(), lease, startedAt: Date.now(), mode: 'FULL_ROOM' as const,
      brief: 'x', priceBand: keyParts.priceBand, allowMoveManual: false, pinned: [], room: world.room, working: emptyScene(uuid(1)), stored: emptyScene(uuid(1)), maxNewItems: 15, styles: ['modern'],
    }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(AiProposalFailedException);
    expect((error as AiProposalFailedException).reason).toBe('OFF_TOPIC');
    expect(cache.entries.size).toBe(0);
    expect(ai.brief).toBeNull();
  });

  it('runCell in candidates mode: EvalStop propagates through StageRunner as STOPPED_AT_SELECTION and the recording equals a normal run', async () => {
    const r = unitRig(happy(), { mode: 'candidates' });
    const out = await runCell(r.ctx, spec());
    expect(out.cell.outcome).toBe('STOPPED_AT_SELECTION');
    expect(out.cell.failure).toBe(false);
    expect(out.cell.excluded).toBe(false);
    expect(r.ai.calls.map((c) => c.feature)).toEqual(['brief']);
    // The same World, a normal run: identical candidate calls (slot windows, contexts, order by slot id).
    const normal = unitRig(happy());
    await runCell(normal.ctx, spec());
    const shape = (calls: { slot: unknown; ctx: { limit?: number; openingId?: string } }[]) => calls.map((c) => JSON.stringify([c.slot, c.ctx.limit, c.ctx.openingId])).sort();
    expect(shape(r.world.candidateCalls)).toEqual(shape(normal.world.candidateCalls));
    expect(r.world.candidateCalls.length).toBeGreaterThan(0);
    expect(out.cell.coverage.slotCoverage).toBeGreaterThan(0);
    expect(out.cell.score).toBeGreaterThan(0);
  });

  it('answers the brief from the cache (parse still runs) and a code-only change does not invalidate it', async () => {
    const first = unitRig(happy(), { mode: 'candidates', configHash: 'config-A' });
    const a = await runCell(first.ctx, spec());
    expect(a.cell.briefSource).toBe('live');
    expect(first.ai.calls).toHaveLength(1);

    // Same cache, a different config.hash (a window lever edited): the brief is replayed, no provider call, a different cellKey.
    const second = unitRig(happy(), { mode: 'candidates', configHash: 'config-B', cache: first.cache });
    const b = await runCell(second.ctx, spec());
    expect(b.cell.briefSource).toBe('cache');
    expect(second.ai.calls).toHaveLength(0);
    expect(b.cell.cellKey).not.toBe(a.cell.cellKey);
    expect(b.cell.costUsd).toBe(0);

    // A different brief text (a different brief input) misses.
    const third = unitRig(happy(), { mode: 'candidates', cache: first.cache });
    const c = await runCell(third.ctx, spec({ text: 'Başka bir salon' }));
    expect(c.cell.briefSource).toBe('live');
    expect(third.ai.calls).toHaveLength(1);
  });

  it('briefCacheKey: stable across config.hash, changes with the prompt, the schema, the model, the effort and the brief inputs', () => {
    const request = { systemPrefix: 'prefix', schema: { a: 1 }, messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'm' }] }], effort: 'low' as const, maxTokens: 2048 };
    const parts = { briefId: 'b01', templateKey: 'studio', repeat: 1, styles: ['modern'], model: 'claude-haiku-5-5', priceBand: { min: 1, max: 4 }, maxNewItems: 15 };
    const key = briefCacheKey(parts, request);
    expect(briefCacheKey({ ...parts }, { ...request })).toBe(key);
    expect(briefCacheKey(parts, { ...request, systemPrefix: 'prefix2' })).not.toBe(key);
    expect(briefCacheKey(parts, { ...request, schema: { a: 2 } })).not.toBe(key);
    expect(briefCacheKey(parts, { ...request, effort: 'medium' })).not.toBe(key);
    expect(briefCacheKey(parts, { ...request, maxTokens: 3072 })).not.toBe(key);
    expect(briefCacheKey({ ...parts, model: 'other' }, request)).not.toBe(key);
    expect(briefCacheKey({ ...parts, templateKey: 'living-room' }, request)).not.toBe(key);
    expect(briefCacheKey({ ...parts, repeat: 2 }, request)).not.toBe(key);
    expect(briefCacheKey({ ...parts, priceBand: { min: 1, max: 5 } }, request)).not.toBe(key);
  });

  it('a corrupt cache entry is a miss, not a crash', async () => {
    const r = unitRig(happy(), { mode: 'candidates' });
    const first = await runCell(r.ctx, spec());
    expect(first.cell.briefSource).toBe('live');
    for (const key of r.cache.entries.keys()) r.cache.set(key, { not: 'a brief' });
    const again = unitRig(happy(), { mode: 'candidates', cache: r.cache });
    expect((await runCell(again.ctx, spec())).cell.briefSource).toBe('live');
  });
});

describe('runCell in propose mode over the World', () => {
  it('AI-07 E8 (review R1): a brief two slots over the cap (AI-17: 32 slots): the rebuilt plan matches the pipeline (ids, cut slots) and the cut is recorded', async () => {
    const base = briefOut().slots as { category: string }[];
    const used = new Set(base.map((x) => x.category));
    const extra = CATEGORY_SLUGS.filter((c) => !(c in SURFACE_CATEGORIES) && !['kapi', 'pencere', 'perde'].includes(c) && !used.has(c))
      .slice(0, MAX_BRIEF_SLOTS + 2 - base.length).map((category) => ({ category, surfaceTarget: 'NONE', count: 1, priority: 1, mustHave: false, colours: [] }));
    const slots = [...base, ...extra];
    expect(slots).toHaveLength(MAX_BRIEF_SLOTS + 2);
    const r = unitRig(happy({ slots, style: ['modern', 'modern'] }));
    const out = await runCell(r.ctx, spec());
    expect(out.core).not.toBeNull();
    const core = out.core!;
    const coreIds = core.slots.map((x) => [x.slotId, x.category]).sort();
    const planIds = [...out.plan.slots, ...out.plan.dropped].map((x) => [x.slotId, x.category]).sort();
    expect(planIds).toEqual(coreIds);
    const tooMany = (reason: string) => reason === 'TOO_MANY_SLOTS';
    expect(out.plan.dropped.filter((d) => tooMany(d.reason)).map((d) => d.slotId).sort())
      .toEqual(core.unplaced.filter((u) => tooMany(u.reason)).map((u) => u.slotId).sort());
    expect(out.plan.dropped.filter((d) => tooMany(d.reason))).toHaveLength(2);
    expect(out.cell.briefTrim).toEqual({ slots: 2, style: 1, accents: 0, openings: 0 });
  });

  it('produces a scored, gated, costed cell with a deterministic cellKey', async () => {
    const r = unitRig(happy());
    const out = await runCell(r.ctx, { ...spec(), repeat: 1 });
    const c = out.cell;
    expect(c.outcome).toBe('OK');
    expect(c.gates?.all).toBe(true);
    expect(c.hardGateViolation).toBe(false);
    expect(c.scored).toBe(true);
    expect(c.score).toBeGreaterThan(0.3);
    expect(c.score).toBeLessThanOrEqual(1);
    expect(c.coverage.essentialCoverage).toBeGreaterThan(0);
    expect(c.proposalTotal).toBeLessThanOrEqual(90_000);
    expect(c.calls).toBe(4);
    expect(c.costUsd).toBeGreaterThan(0);
    expect(c.tokenCostUsd).toBeGreaterThan(0);
    expect(c.latencyMs).toBeGreaterThanOrEqual(0);
    // AI-15: the designer notes are the fourth call; the cell records their count and kinds (codes only, never the text).
    expect(c.stageCosts.map((s) => s.feature)).toEqual(['brief', 'selection', 'relations', 'notes']);
    expect(c.notes).toEqual({ count: 3, kinds: { COLOR_LIGHT: 1, IDEA: 1, LAYOUT: 1 } });
    expect(c.expectMet).toBeNull();
    expect(out.seen.brief).toEqual({ effort: 'low', maxTokens: 4096 });
    expect(out.seen.selection!.maxTokens).toBe(4096);
    // cellKey: same inputs -> same key; a different repeat, template, config or catalogue -> a different key.
    const again = await runCell(unitRig(happy()).ctx, spec());
    expect(again.cell.cellKey).toBe(c.cellKey);
    expect((await runCell(unitRig(happy(), { configHash: 'other' }).ctx, spec())).cell.cellKey).not.toBe(c.cellKey);
    expect((await runCell(unitRig(happy(), { catalogueHash: 'other' }).ctx, spec())).cell.cellKey).not.toBe(c.cellKey);
    expect((await runCell(unitRig(happy()).ctx, { ...spec(), repeat: 2 })).cell.cellKey).not.toBe(c.cellKey);
  });

  it('AI-07 E6a: a hard-probe cell is never scored and carries the relation, unmet, wish and resize fields', async () => {
    const r = unitRig(happy());
    const out = await runCell(r.ctx, { brief: { ...testBrief(), id: 'h1', split: 'hard', room: 'h1-acik-plan' }, templateKey: 'living-room', repeat: 1 });
    expect(out.cell.outcome).toBe('OK');
    expect(out.cell.split).toBe('hard');
    expect(out.cell.scored).toBe(false);
    expect(out.cell.scoreAdj).toBeNull();
    expect(out.cell.relations).toMatchObject({ truncated: false, retried: false });
    expect(out.cell).toMatchObject({ unmetCount: 0, surfaceWish: { wished: 0, matched: 0 }, resizeSuggestions: 0 });
    expect(out.cell.unplacedCauseHistogram).toBeDefined();
    // AI-07 E6d: the candidate phase timing from the pipeline's observer.
    expect(out.cell.candidatePhase).toMatchObject({ unfinished: 0 });
    expect(out.cell.candidatePhase!.queries).toBeGreaterThan(0);
    expect(out.cell.candidatePhase!.maxSlotQueries).toBeGreaterThanOrEqual(1);
  });

  it('renders the proposal for the judge only on request and never with ids', async () => {
    const r = unitRig(happy(), { wantRender: () => true });
    const out = await runCell(r.ctx, spec({ split: 'validation' }));
    expect(out.render).toBeDefined();
    expect(out.render!.length).toBeLessThanOrEqual(2500);
    expect(out.render).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|@/);
    expect((await runCell(unitRig(happy()).ctx, spec())).render).toBeUndefined();
  });

  it('a BUDGET_TOO_LOW brief is not scored and its failure meets the expectation (must-haves fit one by one, not together)', async () => {
    const r = unitRig(happy(), {});
    const out = await runCell(r.ctx, spec({ expect: 'BUDGET_TOO_LOW', band: { min: 1_000, max: 70_000 } }));
    expect(out.cell.outcome).toBe('BUDGET_TOO_LOW');
    expect(out.cell.expectMet).toBe(true);
    expect(out.cell.failure).toBe(false);
    expect(out.cell.scored).toBe(false);
    expect(out.cell.score).toBeNull();
  });

  it('a failed PLACED cell scores 0 and counts as a failure', async () => {
    const r = unitRig(happy(), {});
    const out = await runCell(r.ctx, spec({ band: { min: 1_000, max: 70_000 } }));
    expect(out.cell.outcome).toBe('BUDGET_TOO_LOW');
    expect(out.cell.failure).toBe(true);
    expect(out.cell.score).toBe(0);
    expect(out.cell.scored).toBe(true);
  });

  it('finishes-only: a band that funds only finishes is an OK proposal without objects (owner decision 1)', async () => {
    const r = unitRig({ ...happy(), brief: () => briefOut({ slots: [{ category: 'parke', surfaceTarget: 'FLOOR', count: 1, priority: 5, mustHave: true }, { category: 'kanepe', surfaceTarget: 'NONE', count: 1, priority: 1, mustHave: false }] }) });
    const out = await runCell(r.ctx, spec({ band: { min: 1_000, max: 8_000 }, essentials: ['kanepe', 'hali'] }));
    expect(out.cell.outcome).toBe('OK');
    expect(out.cell.finishesOnly).toBe(true);
    expect(out.cell.coverage.essentialCoverage).toBe(0);
    expect(out.cell.gates?.all).toBe(true);
    expect(out.cell.score).toBeGreaterThan(0);
  });

  it('a cell with a PHASE_TIMEOUT slot is invalid: excluded, not a failure, never scored', async () => {
    const world = new World();
    const hanging = { candidatesFor: (slot: Parameters<World['candidates']['candidatesFor']>[0], ctx: Parameters<World['candidates']['candidatesFor']>[1]) =>
      (slot.category === 'hali' ? new Promise<never>(() => undefined) : world.candidates.candidatesFor(slot, ctx)) };
    const r = unitRig(happy(), { candidates: hanging, options: { ...DEFAULT_OPTIONS, candidatePhaseMs: 40 }, mode: 'candidates' });
    const out = await runCell(r.ctx, spec());
    expect(out.cell.excluded).toBe(true);
    expect(out.cell.excludedReason).toBe('PHASE_TIMEOUT');
    expect(out.cell.failure).toBe(false);
    expect(out.cell.scored).toBe(false);
    expect(out.cell.noMatch.causeHistogram.PHASE_TIMEOUT).toBeGreaterThanOrEqual(1);
  });

  it('maps errors: spend stop, budget refusal and the cost cap are invalid; other failures keep their code', () => {
    expect(describeError(new EvalStop())).toEqual({ outcome: 'STOPPED_AT_SELECTION' });
    expect(describeError(new Error('live AI test: spend stop reached (limit 0.5 USD)'))).toEqual({ outcome: 'ABORTED', invalid: 'SPEND_CAP' });
    expect(describeError(new AiError('AI_BUDGET_EXCEEDED'))).toEqual({ outcome: 'ABORTED', invalid: 'SPEND_CAP' });
    expect(describeError(new AiProposalFailedException('COST_CAP'))).toEqual({ outcome: 'COST_CAP', invalid: 'COST_CAP' });
    expect(describeError(new AiProposalFailedException('SAVE_RULES', { stage: 'VALIDATION' }))).toEqual({ outcome: 'SAVE_RULES:VALIDATION' });
    expect(describeError(new AiProposalFailedException('NO_CANDIDATES'))).toEqual({ outcome: 'NO_CANDIDATES' });
    expect(describeError(new AiError('AI_REFUSAL'))).toEqual({ outcome: 'AI_REFUSAL' });
    expect(describeError(new Error('boom'))).toEqual({ outcome: 'ERROR' });
  });
});

describe('AI-17: AI_EVAL_MAX_NEW_ITEMS', () => {
  it('defaults to the production ceiling 50; 15 replays the pre-AI-17 captures; anything else is refused', () => {
    expect(evalMaxNewItems(undefined)).toBe(50);
    expect(evalMaxNewItems('')).toBe(50);
    expect(evalMaxNewItems('15')).toBe(15);
    expect(evalMaxNewItems('50')).toBe(50);
    for (const bad of ['0', '51', '15.5', 'abc', '-1']) expect(() => evalMaxNewItems(bad)).toThrow(/AI_EVAL_MAX_NEW_ITEMS/);
    expect(MAX_NEW_ITEMS).toBe(evalMaxNewItems(process.env.AI_EVAL_MAX_NEW_ITEMS));
  });
});


describe('AI-24 eval privacy', () => {
  it('bypasses every brief cache operation and never serializes/hashes photo messages', async () => {
    const usage = new FakeUsage();
    const real = new FakeAi(usage, happy());
    const cache = { get: vi.fn(), set: vi.fn() };
    const keyParts = { briefId: 'photo', templateKey: 'living-room', repeat: 1, styles: ['modern'], model: usage.model, priceBand: { min: 30_000, max: 90_000 }, maxNewItems: 15 };
    const ai = new ReplayAi({ real, cache, keyParts, replayBrief: true, stopAtSelection: false });
    const image = { type: 'image' as const, source: { type: 'base64' as const, mediaType: 'image/jpeg', data: 'private' } };
    Object.defineProperty(image.source, 'data', { get: () => { throw new Error('Photo data must not be read by the eval hash/cache'); } });
    const request = {
      feature: 'brief' as const, userId: 'u1', operationId: 'photo-request', lease, signal: new AbortController().signal,
      systemPrefix: 'prefix', schema: {}, messages: [{ role: 'user' as const, content: [image] }], effort: 'low' as const, maxTokens: 4096,
      parse: (value: unknown) => value,
    };
    expect(() => briefCacheKey(keyParts, request)).toThrow('Photo briefs cannot be cached');
    await expect(ai.generate(request)).resolves.toHaveProperty('data');
    expect(cache.get).not.toHaveBeenCalled(); expect(cache.set).not.toHaveBeenCalled();
    expect(ai.briefSource).toBe('live');
    expect(real.calls).toHaveLength(1);
  });
});
