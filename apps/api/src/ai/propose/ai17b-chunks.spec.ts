import { emptyScene } from '@keyif/scene-schema';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiError, AiInvalidOutputError, AiRefusalError, AiTruncatedError } from '../ai.errors';
import type { AiRequest, AiResult } from '../ai.types';
import { FakeAi, FakeUsage, World, uuid, type Responder } from './__fixtures__/world';
import { inlineLayoutRunner, ProposalPipeline, type PipelineInput, type RelationStats } from './pipeline';
import { AiProposalFailedException } from './propose.errors';
import { DEFAULT_OPTIONS, StageRunner, type Clock, type PipelineOptions, type StageSpec } from './stage-runner';
import { PART_RULE, relationsMessage, relationsParserTolerant, relationsPrefix, type TolerantSets } from './stages/relations';

const reasonOf = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as { reason?: string; code?: string }).reason ?? (e as { code?: string }).code ?? String(e));

describe('AI-17b relations message and parser', () => {
  const base = { style: ['modern'], room: { walls: 4 }, zones: [], fixed: [], items: [{ alias: 'a1', slot: 's1', category: 'kanepe', anchor: 'FLOOR', allowedAnchors: ['FLOOR'], sizeM: [2, 1, 0.8] }], brief: 'salon' };
  const trusted = (m: ReturnType<typeof relationsMessage>) => JSON.parse((m[0]!.content[0] as { text: string }).text) as Record<string, unknown>;

  it('the prefix is unchanged by AI-17b (hash pin, shared by chunked and unchunked requests; AI-19 D added the living/dining rule)', () => {
    expect(createHash('sha256').update(relationsPrefix).digest('hex')).toBe('5bdb0832f836087457a55cb1c74bc3932155983d0a68271b87bd099896ebf487');
  });

  it('an unchunked request is byte-identical to the pre-AI-17b one (no part key)', () => {
    const m = relationsMessage(base);
    expect((m[0]!.content[0] as { text: string }).text).toBe(JSON.stringify({ task: 'arrange', style: base.style, room: base.room, zones: base.zones, fixed: base.fixed, items: base.items }));
  });

  it('a chunk request carries the constant part rule and the other chunks\' rows (with anchor) in the trusted block', () => {
    const others = [{ alias: 'a2', category: 'tv-unitesi', anchor: 'FLOOR', sizeM: [1.6, 0.4, 0.5] }];
    const t = trusted(relationsMessage({ ...base, part: { others } }));
    expect(t.task).toBe('arrange');
    expect(t.part).toEqual({ rule: PART_RULE, others });
    expect(t.items).toEqual(base.items);
  });

  it('a relation for another chunk\'s item is counted as foreign, not dropped, and never costs usability; cross-chunk references stay', () => {
    const sets: TolerantSets = {
      items: new Set(['a1', 'a2']), refs: new Set(['a1', 'a2', 'a3', 'a4']), openings: new Set(), zones: new Set(), wallCount: 4,
      anchors: new Map([['a1', ['FLOOR']], ['a2', ['FLOOR']]]), curtains: new Set(), foreign: new Set(['a3', 'a4']),
    };
    const out = relationsParserTolerant(sets, { minUsableShare: 0.5, max: 64 })({
      relations: [{ item: 'a1', facing: 'a3' }, { item: 'a3', against: { wallIndex: 0 } }, { item: 'a2', beside: { itemId: 'a4', side: 'left' } }, { item: 'a9' }],
    });
    expect(out.foreign).toBe(1);
    expect(out.dropped).toEqual([{ item: null, code: 'UNKNOWN_ITEM' }]);
    expect(out.relations).toEqual([{ item: 'a1', facing: 'a3' }, { item: 'a2', beside: { itemId: 'a4', side: 'left' } }]);
    // Without a foreign set the parser is unchanged (no `foreign` key).
    const plain = relationsParserTolerant({ ...sets, foreign: undefined }, { minUsableShare: 0.5, max: 64 })({ relations: [{ item: 'a1' }, { item: 'a2' }] });
    expect('foreign' in plain).toBe(false);
  });
});

/** A manual clock: time moves only when a test says so; every signal can be aborted by hand. */
function manualClock(start = 1_000_000) {
  let t = start;
  const signals: { ms: number; controller: AbortController }[] = [];
  const clock: Clock = { now: () => t, signal: (ms) => { const controller = new AbortController(); signals.push({ ms, controller }); return controller.signal; } };
  return { clock, signals, advance: (ms: number) => { t += ms; }, start };
}

interface Pending { request: AiRequest<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }

/** A scripted provider: each call waits until the test settles it; the ledger row is written on settle (as the real client does). */
function scriptedPorts(model = 'claude-haiku-5-5') {
  const usage = new FakeUsage(model);
  const pending: Pending[] = [];
  const ai = {
    generate: <T>(request: AiRequest<T>): Promise<AiResult<T>> => new Promise((resolve, reject) => {
      const onAbort = () => { usage.add(request.feature, 'provider_error', null); reject(new AiError('AI_ABORTED')); };
      request.signal?.addEventListener('abort', onAbort, { once: true });
      pending.push({
        request: request as AiRequest<unknown>,
        resolve: (json) => {
          request.signal?.removeEventListener('abort', onAbort);
          try { const data = request.parse(json); usage.add(request.feature, 'success', { input: 3000, output: 800 }); resolve({ data, callId: 'c', model, durationMs: 5 }); }
          catch { usage.add(request.feature, 'invalid_output', { input: 3000, output: 800 }); reject(new AiInvalidOutputError()); }
        },
        reject: (e) => {
          request.signal?.removeEventListener('abort', onAbort);
          usage.add(request.feature, e instanceof AiTruncatedError ? 'truncated' : 'provider_error', { input: 3000, output: e instanceof AiTruncatedError ? request.maxTokens : 0 });
          reject(e);
        },
      });
    }),
  };
  return { ports: { ai, usage, model }, usage, pending };
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
const chunkSpec = (i: number, over: Partial<StageSpec<{ i: number }>> = {}): StageSpec<{ i: number }> => ({
  feature: 'relations', effort: 'low', firstMaxTokens: 4096, retryMaxTokens: 6144, retryEffort: 'low', typicalInputTokens: 3200, reserveMs: 8_000,
  systemPrefix: 'p', schema: { type: 'object' }, messages: [{ role: 'user', content: [{ type: 'text', text: `chunk ${i}` }] }],
  parse: (json) => z.object({ i: z.number() }).parse(json), ...over,
});

describe('AI-17b StageRunner.runGroup', () => {
  const make = (options: Partial<PipelineOptions> = {}) => {
    const m = manualClock();
    const s = scriptedPorts();
    const runner = new StageRunner(s.ports, { userId: 'u1', operationId: 'op', lease, startedAt: m.start }, { ...DEFAULT_OPTIONS, ...options }, m.clock);
    return { ...m, ...s, runner };
  };

  it('starts every chunk in parallel with left - reserve, counts ONE call against maxCalls and returns in order', async () => {
    const r = make();
    const run = r.runner.runGroup([0, 1, 2].map((i) => chunkSpec(i)), { reserveMs: 8_000 });
    await flush();
    expect(r.pending).toHaveLength(3);
    for (const p of r.pending) expect(p.request.timeoutMs).toBe(DEFAULT_OPTIONS.deadlineMs - 8_000);
    r.pending[2]!.resolve({ i: 2 }); r.pending[0]!.resolve({ i: 0 }); r.pending[1]!.resolve({ i: 1 });
    const out = await run;
    expect(out.results).toEqual([{ i: 0 }, { i: 1 }, { i: 2 }]);
    expect(out.calls.map((c) => c.outcome)).toEqual(['ok', 'ok', 'ok']);
    expect(r.runner.callCount).toBe(1);
    expect(r.runner.providerCallCount).toBe(3);
  });

  it('one up-front reservation: COST_CAP when the chunks do not fit together, and nothing starts', async () => {
    const r = make({ costCapMicroUsd: 7_000 }); // one chunk's worst case (~2.5k) fits, three do not
    await expect(reasonOf(r.runner.runGroup([0, 1, 2].map((i) => chunkSpec(i)), { reserveMs: 8_000 }))).resolves.toBe('COST_CAP');
    expect(r.pending).toHaveLength(0);
    expect(r.runner.callCount).toBe(0);
  });

  it('refuses up front with too little time (WALL_TIME), no stage call left or a provider ceiling the chunks would cross (RETRIES_EXHAUSTED)', async () => {
    const late = make();
    late.advance(DEFAULT_OPTIONS.deadlineMs - DEFAULT_OPTIONS.stageMinMs - 8_000 + 1);
    await expect(reasonOf(late.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 }))).resolves.toBe('WALL_TIME');
    const calls = make({ maxCalls: 0 });
    await expect(reasonOf(calls.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 }))).resolves.toBe('RETRIES_EXHAUSTED');
    const ceiling = make({ maxProviderCalls: 2 });
    await expect(reasonOf(ceiling.runner.runGroup([0, 1, 2].map((i) => chunkSpec(i)), { reserveMs: 8_000 }))).resolves.toBe('RETRIES_EXHAUSTED');
    expect(late.pending.length + calls.pending.length + ceiling.pending.length).toBe(0);
  });

  it('a truncated chunk retries once with retryMaxTokens and effort low, outside the proposal retry and maxCalls', async () => {
    const r = make();
    const run = r.runner.runGroup([chunkSpec(0, { effort: 'medium' }), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    r.pending[0]!.reject(new AiTruncatedError());
    r.pending[1]!.resolve({ i: 1 });
    await flush();
    expect(r.pending).toHaveLength(3);
    expect(r.pending[2]!.request).toMatchObject({ maxTokens: 6144, effort: 'low' });
    r.pending[2]!.resolve({ i: 0 });
    const out = await run;
    expect(out.results).toEqual([{ i: 0 }, { i: 1 }]);
    expect(out.calls[0]).toMatchObject({ outcome: 'retried', retryReason: 'AI_MAX_TOKENS', maxTokens: 6144 });
    expect(r.runner.retried).toBe(false);
    expect(r.runner.callCount).toBe(1);
  });

  it('a second invalid answer, a retry refused for cost, time or the call ceiling, its own timer or AI_TIMEOUT fail only that chunk', async () => {
    const twice = make();
    const a = twice.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    twice.pending[0]!.resolve({ nope: 1 });
    twice.pending[1]!.resolve({ i: 1 });
    await flush();
    twice.pending[2]!.resolve({ nope: 2 });
    const outA = await a;
    expect(outA.results).toEqual([null, { i: 1 }]);
    expect(outA.calls[0]).toMatchObject({ outcome: 'failed', failReason: 'AI_INVALID_OUTPUT', retryReason: 'AI_INVALID_OUTPUT' });

    // Cap: two first calls fit, a retry with 6144 tokens on top of the ledger does not.
    const cost = make({ costCapMicroUsd: 8_000 });
    const b = cost.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    cost.pending[1]!.reject(new AiTruncatedError());
    await flush();
    cost.pending[0]!.resolve({ i: 0 });
    const outB = await b;
    expect(outB.results).toEqual([{ i: 0 }, null]);
    expect(outB.calls[1]).toMatchObject({ outcome: 'failed', failReason: 'COST' });
    expect(cost.pending).toHaveLength(2);

    const time = make();
    const c = time.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    time.advance(DEFAULT_OPTIONS.deadlineMs - 8_000 - DEFAULT_OPTIONS.stageMinMs + 1);
    time.pending[0]!.resolve({ bad: true });
    time.pending[1]!.reject(new AiError('AI_TIMEOUT'));
    const outC = await c;
    expect(outC.calls.map((x) => x.failReason)).toEqual(['TIME', 'AI_TIMEOUT']);

    const ceiling = make({ maxProviderCalls: 2 });
    const d = ceiling.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    ceiling.pending[0]!.reject(new AiTruncatedError());
    ceiling.signals.at(-1)!.controller.abort(); // chunk 1's own timer
    const outD = await d;
    expect(outD.calls.map((x) => x.failReason)).toEqual(['CALLS', 'AI_ABORTED']);
  });

  it('review fix 1: two parallel retries with one provider slot left: only one retries, the other fails CALLS', async () => {
    const r = make({ maxProviderCalls: 3 });
    const run = r.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    r.pending[0]!.reject(new AiTruncatedError());
    r.pending[1]!.reject(new AiTruncatedError());
    await flush();
    expect(r.pending).toHaveLength(3);
    expect(r.runner.providerCallCount).toBe(3);
    r.pending[2]!.resolve({ i: 0 });
    const out = await run;
    expect(out.calls.map((c) => c.failReason ?? c.outcome)).toEqual(['retried', 'CALLS']);
  });

  it('a refusal in one chunk aborts the others and surfaces after all have settled', async () => {
    const r = make();
    const run = reasonOf(r.runner.runGroup([0, 1, 2].map((i) => chunkSpec(i)), { reserveMs: 8_000 }));
    await flush();
    r.pending[1]!.reject(new AiRefusalError());
    await expect(run).resolves.toBe('AI_REFUSAL');
    expect(r.pending[0]!.request.signal!.aborted).toBe(true);
    expect(r.pending[2]!.request.signal!.aborted).toBe(true);
  });

  it('cancel (hard deadline) aborts the group: WALL_TIME; an answer past deadline + grace is WALL_TIME', async () => {
    const r = make();
    const run = reasonOf(r.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 }));
    await flush();
    r.runner.cancel();
    await expect(run).resolves.toBe('WALL_TIME');
    expect(r.pending.every((p) => p.request.signal!.aborted)).toBe(true);

    const late = make();
    const run2 = reasonOf(late.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 }));
    await flush();
    late.advance(DEFAULT_OPTIONS.deadlineMs + 3_000);
    late.pending[0]!.resolve({ i: 0 });
    late.pending[1]!.resolve({ i: 1 });
    await expect(run2).resolves.toBe('WALL_TIME');
  });

  it('calls in flight count against the cap: a repair cannot pass on a stale ledger while the chunks run, and can after they settle', async () => {
    const r = make({ costCapMicroUsd: 6_000 });
    const run = r.runner.runGroup([chunkSpec(0), chunkSpec(1)], { reserveMs: 8_000 });
    await flush();
    const repair = { firstMaxTokens: 2048, typicalInputTokens: 3400, reserveMs: 8_000 };
    await expect(r.runner.canRepair(repair)).resolves.toBe(false);
    r.pending[0]!.resolve({ i: 0 }); r.pending[1]!.resolve({ i: 1 });
    await run;
    await expect(r.runner.canRepair(repair)).resolves.toBe(true);
  });

  it('the repair keeps the solve reserve: canRepair needs repairMinMs + reserve', async () => {
    const r = make();
    r.advance(DEFAULT_OPTIONS.deadlineMs - DEFAULT_OPTIONS.repairMinMs - 8_000 + 1);
    await expect(r.runner.canRepair({ firstMaxTokens: 2048, typicalInputTokens: 3400, reserveMs: 8_000 })).resolves.toBe(false);
    await expect(r.runner.canRepair({ firstMaxTokens: 2048, typicalInputTokens: 3400 })).resolves.toBe(true);
  });
});

// ── pipeline ─────────────────────────────────────────────────────────────────────────────────────────────────────

const briefOut = () => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.05, ceiling: 0.02, openings: 0.08, lighting: 0.1, furniture: 0.55, appliance: 0, textile: 0.1 },
  slots: ['kanepe', 'tv-unitesi', 'hali', 'sehpa', 'avize-sarkit', 'lambader'].map((category, i) => ({
    category, surfaceTarget: 'NONE', count: 1, priority: 5 - Math.min(i, 4), mustHave: i < 2, colours: [], named: false,
  })),
  summary: 'Sakin bir salon.', unmet: [],
});

const selection: Responder = (request) => {
  const block2 = (request.messages[0]!.content[1] as { text: string }).text;
  const data = JSON.parse(block2.split('\n')[1]!) as { candidates: Record<string, { c: string; priceTry: number }[]> };
  return { picks: Object.entries(data.candidates).map(([slotId, rows]) => ({ slotId, choice: [...rows].sort((a, b) => a.priceTry - b.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '' })) };
};

type Trusted = { items: { alias: string; category: string }[]; part?: { rule: string; others: { alias: string; category: string; anchor: string }[] } };
const trustedOf = (request: AiRequest<unknown>) => JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as Trusted;

/** Relations by category over this request's items, referencing the other chunks' items by alias. */
const relations = (extra: (t: Trusted) => Record<string, unknown>[] = () => []): Responder => (request) => {
  const t = trustedOf(request);
  const all = [...t.items, ...(t.part?.others ?? [])];
  const alias = (cat: string) => all.find((i) => i.category === cat)?.alias;
  const out = t.items.map((item) => {
    switch (item.category) {
      case 'kanepe': return { item: item.alias, against: { wallIndex: 1 }, facing: alias('tv-unitesi') };
      case 'tv-unitesi': return { item: item.alias, against: { wallIndex: 3 }, facing: alias('kanepe') };
      case 'hali': return { item: item.alias, under: [alias('kanepe')] };
      case 'sehpa': return { item: item.alias, facing: alias('kanepe') };
      case 'avize-sarkit': return { item: item.alias, above: alias('sehpa') };
      case 'lambader': return { item: item.alias, beside: { itemId: alias('kanepe'), side: 'left' } };
      default: return { item: item.alias };
    }
  });
  return { relations: [...out, ...extra(t)] };
};

function pipelineRig(relationsResponder: Responder, options: Partial<PipelineOptions> = {}) {
  const world = new World();
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { brief: () => briefOut(), selection, relations: relationsResponder });
  const stats: RelationStats[] = [];
  const pipeline = new ProposalPipeline({
    ai, usage, candidates: world.candidates, products: world.productsPort as never, layout: inlineLayoutRunner, model: usage.model, catalog: world.catalog,
    observe: { relations: (st) => stats.push(st) },
  }, { ...DEFAULT_OPTIONS, notes: false, relationsChunkMaxItems: 4, ...options });
  const scene = emptyScene(uuid(1));
  const input: PipelineInput = {
    roomId: uuid(1), userId: 'u1', designId: uuid(2), baseVersion: 3, operationId: 'prop-0123456789ab', lease, startedAt: Date.now(),
    mode: 'FULL_ROOM', brief: 'Sakin bir salon', priceBand: null, allowMoveManual: false, pinned: [], room: world.room, working: scene, stored: scene,
    maxNewItems: 50, styles: ['modern'], finalChecks: async () => undefined,
  };
  return { ai, stats, pipeline, input };
}

describe('AI-17b pipeline: relations in chunks', () => {
  it('above the threshold: parallel chunk requests with disjoint items and the shared prefix, merged and solved once', async () => {
    const r = pipelineRig(relations());
    const out = await r.pipeline.run(r.input);
    const calls = r.ai.calls.filter((c) => c.feature === 'relations');
    expect(calls).toHaveLength(2);
    const items = calls.map((c) => trustedOf(c.request).items.map((i) => i.category));
    expect(items).toEqual([['kanepe', 'tv-unitesi', 'hali', 'sehpa'], ['avize-sarkit', 'lambader']]);
    for (const c of calls) {
      expect(c.request.systemPrefix).toBe(relationsPrefix);
      expect(trustedOf(c.request).part!.rule).toBe(PART_RULE);
      expect(c.request.maxTokens).toBe(4096);
    }
    expect(r.stats[0]).toMatchObject({ a5Items: 6, forgotten: 0, foreign: 0, splitClosures: 0, cycleBreaks: 0 });
    expect(r.stats[0]!.chunks!.map((c) => [c.items, c.others, c.outcome])).toEqual([[4, 2, 'ok'], [2, 4, 'ok']]);
    expect(out.aiItemIds.length).toBeGreaterThanOrEqual(5);
    expect(r.ai.calls.map((c) => c.feature)).toEqual(['brief', 'selection', 'relations', 'relations']);
  });

  it('at or below the threshold: one request without a part block (unchanged)', async () => {
    const r = pipelineRig(relations(), { relationsChunkMaxItems: undefined });
    await r.pipeline.run(r.input);
    const calls = r.ai.calls.filter((c) => c.feature === 'relations');
    expect(calls).toHaveLength(1);
    expect('part' in trustedOf(calls[0]!.request)).toBe(false);
    expect(r.stats[0]!.chunks).toBeUndefined();
  });

  it('a relation for another chunk\'s item is counted as foreign and ignored', async () => {
    const r = pipelineRig(relations((t) => (t.part ? [{ item: t.part.others[0]!.alias, against: { wallIndex: 0 } }] : [])));
    await r.pipeline.run(r.input);
    expect(r.stats[0]).toMatchObject({ foreign: 2, dropped: 0, forgotten: 0 });
  });

  it('a failed chunk leaves its items forgotten and placed bare while the usable share over all items holds', async () => {
    const base = relations();
    const r = pipelineRig((request, index) => (trustedOf(request).items.some((i) => i.category === 'lambader') ? { relations: 'broken' } : base(request, index)));
    const out = await r.pipeline.run(r.input);
    expect(r.ai.calls.filter((c) => c.feature === 'relations')).toHaveLength(3);
    expect(r.stats[0]!.chunks!.map((c) => c.outcome)).toEqual(['ok', 'failed']);
    expect(r.stats[0]!.forgotten).toBe(2);
    expect(out.aiItemIds.length).toBeGreaterThanOrEqual(3);
  });

  it('below the floor over all items (a failed chunk and a thin one): RETRIES_EXHAUSTED', async () => {
    const r = pipelineRig((request) => {
      const t = trustedOf(request);
      if (t.items.some((i) => i.category === 'lambader')) return { relations: 'broken' };
      // Two of four usable: this chunk's own floor passes, the proposal's (3 of 6) does not.
      return { relations: t.items.slice(0, 2).map((i) => ({ item: i.alias, against: { wallIndex: 1 } })) };
    });
    const error = await r.pipeline.run(r.input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProposalFailedException);
    expect((error as AiProposalFailedException).reason).toBe('RETRIES_EXHAUSTED');
    // Review fix 3: the observer still sees the chunks of the failed group.
    expect(r.stats[0]).toMatchObject({ a5Items: 6, belowFloor: 1, forgotten: 2 });
    expect(r.stats[0]!.chunks!.map((c) => c.outcome)).toEqual(['ok', 'failed']);
  });

  it('a beside cycle between two chunks is broken before the solve (one CONFLICT trim, no DEPENDENCY_CYCLE)', async () => {
    const r = pipelineRig((request) => {
      const t = trustedOf(request);
      const all = [...t.items, ...(t.part?.others ?? [])];
      const alias = (cat: string) => all.find((i) => i.category === cat)!.alias;
      return {
        relations: t.items.map((i) => (i.category === 'kanepe' ? { item: i.alias, beside: { itemId: alias('lambader'), side: 'left' } }
          : i.category === 'lambader' ? { item: i.alias, beside: { itemId: alias('kanepe'), side: 'right' } } : { item: i.alias, against: { wallIndex: 0 } })),
      };
    });
    const out = await r.pipeline.run(r.input);
    expect(r.stats[0]).toMatchObject({ cycleBreaks: 1 });
    expect(out.unplaced.filter((u) => u.reason.startsWith('DEPENDENCY_'))).toEqual([]);
    expect(out.warnings.find((w) => w.code === 'RELATION_TRIMMED')?.itemIds.length).toBeGreaterThanOrEqual(1);
  });
});
