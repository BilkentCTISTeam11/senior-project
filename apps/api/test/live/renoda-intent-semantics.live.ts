import { describeLive, liveAi, liveConfig, printTable, recordLiveSpend } from './guard';
import { MemoryBudgetStore } from '../../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../../src/ai/ai-budget-reservations';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import type { AiChatRequest } from '../../src/ai/ai.types';
import { chatSystem } from '../../src/ai/chat/chat.prompt';
import { ChatCommerceTools } from '../../src/ai/chat/commerce-tools';
import { ChatDesignTools } from '../../src/ai/chat/design-tools';
import { ChatTools } from '../../src/ai/chat/tools';
import { newOperationId } from '../../src/ai/propose/stage-runner';
import { existingAliases, existingItemRow, openingAliases, roomSummary, serverZones } from '../../src/ai/propose/room-summary';
import {
  a5MinUsableShare, relationsMessage, relationsParserTolerant, relationsPrefixFor, relationsProvider, type RelationAlias, type RelationsParse, type TolerantSets,
} from '../../src/ai/propose/stages/relations';
import { betweenBriefNote } from '../../src/ai/propose/semantic-contract';
import { targetedBriefNote } from '../../src/ai/propose/targeted-move';
import { MemoryLeaseStore, RecordingUsage } from './live-support';
import { chatKit, chatMessages, chatSystemBlocks, EVAL_USER, observeChat, worldOf } from './renoda-intent-world';
import {
  badRelation, CASES, CHAT_CASES, clausesFromAnswer, goodRelation, HARD_CAP_USD, HELDOUT_CAP_USD, HELDOUT_CASES, HELDOUT_MAX_REQUESTS, heldoutPlanOf, LANGS, latest, MAX_PAID_REQUESTS, NAMES, planOf, PRODUCTS, RELATIONS_CASES,
  SCENE_SPECS, scoreChat, scoreRelations, scriptInput, summaryMarkdown, type ChatCase, type ChatObservation, type EvalCase, type Lang, type PlanItem, type RelationsCase, type RunRecord,
  type SceneKey,
} from './renoda-intent-cases';

/*
 * RenodaIntent semantic evaluation harness. It measures what the MODEL says about a targeted command, independently of whether the
 * layout then succeeds:
 *   chat stage      (1) intent classification (propose_rearrange with a targeted move) and (2) reference resolution: the moveTargets /
 *                   moveReference selectors the model sent are run through the REAL ChatDesignTools.execute (target-resolver) on a
 *                   deterministic design, and the resolved item ids are compared with the expected ones. ONE paid request per case+language:
 *                   the conversation already holds the get_my_design result (from the same real tool), so the model's one reply is the decision.
 *   relations stage (3) operation parameters: the A5 request of the pipeline (same prefix, provider schema, message builder and tolerant
 *                   parser; the server-resolved reference is given as `moveReferenceItemId` would) and the parsed destination clause is scored
 *                   field by field after alias translation: kind, amount, direction, frame, distanceM, referenceId. ONE paid request per case.
 *   (4) per case: every applicable field must match (`exact`); a field score is reported as well.
 * Models: the configured chat balanced tier for chat calls (config.chat.balanced) and AI_MODEL for relations calls; no override.
 * Budget (owner approval required before dry/full): at most 24 paid requests in total and USD 1.00, cumulative across dry + full (ledger.json).
 * Nothing prints a key, prompt or brief; JSONL keeps sanitized parsed answers only (selectors, ids, clause fields, the tool's note).
 *
 *   EVAL_PHASE=check (default; offline, no key, no spend): validates fixtures, expectations, the request builders and the scorers against scripted answers.
 *   EVAL_PHASE=dry   exactly one paid request (the first pending case).
 *   EVAL_PHASE=full  every pending case (24 minus what the ledger already holds), stops at 24 requests or USD 1.00.
 *   EVAL_PHASE=heldout (S1.2.1, paid) the SEPARATE held-out follow-up: 12 requests (5 chat + 7 relations, one language each), at most USD 0.50, own
 *                    ledger / runs / summary files (ledger-heldout.json, runs-heldout.jsonl, summary-heldout.md). Never run without owner approval.
 *                    cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=0.5 EVAL_PHASE=heldout pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts
 *   cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=1 EVAL_PHASE=dry  pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts
 *   cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=1 EVAL_PHASE=full pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts
 * Output: $RENODA_EVAL_OUT (default <tmpdir>/renoda-intent-eval): runs-<phase>.jsonl, ledger.json, summary-<phase>.md.
 */
const PHASE = process.env.EVAL_PHASE ?? 'check';
if (!['check', 'dry', 'full', 'heldout'].includes(PHASE)) throw new Error('EVAL_PHASE must be check, dry, full or heldout');
const HELDOUT = PHASE === 'heldout';
const MAX_REQUESTS = HELDOUT ? HELDOUT_MAX_REQUESTS : MAX_PAID_REQUESTS;
const CAP_USD = HELDOUT ? HELDOUT_CAP_USD : HARD_CAP_USD;
const OUT = process.env.RENODA_EVAL_OUT ?? join(tmpdir(), 'renoda-intent-eval');
const FLAG_KEYS = ['AI_TARGETED_MOVE', 'AI_SEATING_GROUPS', 'AI_RELATIONS_CONTEXT', 'AI_DESIGN_RULES'] as const;

// -- relations request (the pipeline's A5 request for a targeted move) ----------------------------------------------------------------------
interface RelationsBuild {
  request: { systemPrefix: string; schema: Record<string, unknown>; messages: ReturnType<typeof relationsMessage>; parse: (json: unknown) => { raw: unknown; parsed: RelationsParse } };
  idOfAlias: Map<string, string>; aliasOfId: (id: string) => string | undefined; movedAlias: string;
}
function buildRelations(c: RelationsCase, lang: Lang): RelationsBuild {
  const w = worldOf(c.scene);
  const movedAlias = 'a1';
  const moved = w.scene.items.find((i) => i.id === c.moved)!;
  const fixed = existingAliases(w.scene, new Set([c.moved]));
  const openings = openingAliases(w.room);
  const zones = serverZones(w.room);
  const category = w.categoryOf(c.moved);
  const refEntry = c.reference ? fixed.find((f) => f.item.id === c.reference) : undefined;
  const reference = refEntry ? { alias: refEntry.alias, category: w.categoryOf(refEntry.item.id), sameCategory: false } : null;
  // S1.2.1: a between request names both fixed aliases, exactly as the pipeline does.
  const pair = c.references?.map((id) => fixed.find((f) => f.item.id === id)!.alias);
  const d = w.dims.get(moved.productId)!;
  const rows = [{ alias: movedAlias, slot: 'moved', category, anchor: 'FLOOR', allowedAnchors: ['FLOOR'], sizeM: [d.width, d.depth, d.height].map((v) => Math.round(v * 100) / 100) }];
  const sets: TolerantSets = {
    items: new Set([movedAlias]), refs: new Set([movedAlias, ...fixed.map((f) => f.alias)]), openings: new Set(openings.map((o) => o.alias)),
    windowAliases: new Set(openings.filter((o) => o.type === 'WINDOW' && o.wallIndex !== null).map((o) => o.alias)), zones: new Set(zones.map((z) => z.id)),
    wallCount: w.room.floorPolygon.length, anchors: new Map([[movedAlias, ['FLOOR' as const]]]), curtains: new Set(),
  };
  const parser = relationsParserTolerant(sets, { minUsableShare: a5MinUsableShare(1), max: 64 });
  const idOfAlias = new Map<string, string>([[movedAlias, c.moved], ...fixed.map((f) => [f.alias, f.item.id] as const)]);
  const brief = c.brief[lang];
  return {
    movedAlias, idOfAlias, aliasOfId: (id) => fixed.find((f) => f.item.id === id)?.alias,
    request: {
      systemPrefix: relationsPrefixFor(undefined, {}), schema: relationsProvider.schema as Record<string, unknown>,
      messages: relationsMessage({
        style: [], room: roomSummary(w.room, { plan: true, opposite: true }), zones: zones.map((z) => ({ id: z.id, rect: z.polygon })),
        fixed: fixed.map((f) => existingItemRow(f, w.dims as never)), items: rows,
        brief: pair ? `${targetedBriefNote(brief, [movedAlias], null)}\n${betweenBriefNote([movedAlias], pair[0]!, pair[1]!)}` : targetedBriefNote(brief, [movedAlias], reference),
      }),
      parse: (json) => ({ raw: json, parsed: parser(json) }),
    },
  };
}
/** What the pipeline sees of the moved item's relation after the tolerant parse, scored. */
function scoreRelationsAnswer(c: RelationsCase, b: RelationsBuild, json: unknown) {
  const parsed = b.request.parse(json).parsed;
  const { clauses, otherKeys, unknownAliases } = clausesFromAnswer({ relations: parsed.relations as RelationAlias[] }, b.movedAlias, b.idOfAlias);
  return { clauses, otherKeys, unknownAliases, parsedDiagnostics: { dropped: parsed.dropped.map((x) => x.code), trimmed: parsed.trimmed.map((t) => `${t.fields.join('+')}:${t.code}`) }, ...scoreRelations(c.expect, clauses) };
}
const tokensOfText = (s: string) => Math.ceil(s.length / 3.3);

// -- ledger / output ---------------------------------------------------------------------------------------------------------------------------
interface Ledger { calls: number; usd: number }
const ledgerFile = () => join(OUT, HELDOUT ? 'ledger-heldout.json' : 'ledger.json');
const readLedger = (): Ledger => { try { return JSON.parse(readFileSync(ledgerFile(), 'utf8')) as Ledger; } catch { return { calls: 0, usd: 0 }; } };
const readRecords = (): RunRecord[] => {
  const out: RunRecord[] = [];
  for (const p of HELDOUT ? ['heldout'] : ['dry', 'full']) {
    const file = join(OUT, `runs-${p}.jsonl`);
    if (existsSync(file)) for (const line of readFileSync(file, 'utf8').split('\n')) if (line.trim()) out.push(JSON.parse(line) as RunRecord);
  }
  return out;
};
const flagsNow = () => Object.fromEntries(FLAG_KEYS.map((k) => [k, process.env[k]]));

// -- one paid request ----------------------------------------------------------------------------------------------------------------------------
async function runOne(item: PlanItem): Promise<RunRecord> {
  const config = liveConfig();
  const ai = liveAi();
  process.env.AI_TARGETED_MOVE = '1';
  const usage = new RecordingUsage(); // fresh ledger per request: the in-memory monthly-budget guard of liveConfig must not accumulate across requests
  const leases = new AiLeaseService(config, new MemoryLeaseStore());
  const client = new AiClient(config, usage as unknown as AiUsageService, leases, new AiBudgetReservations(new MemoryBudgetStore()));
  const base = { key: item.key, caseId: item.case.id, lang: item.lang, stage: item.case.stage, topic: item.case.topic, paid: true } as const;
  const t0 = performance.now();
  let model: string | null = null, error: string | undefined;
  let detail: Record<string, unknown> = {};
  let scored: { fields: Record<string, 0 | 1>; applicable: number; score: number; exact: boolean; misses: string[] } = { fields: {}, applicable: 0, score: 0, exact: false, misses: [] };
  try {
    if (item.case.stage === 'chat') {
      const c = item.case as ChatCase;
      model = config.chat.balanced;
      const kit = chatKit(worldOf(c.scene));
      const result = await client.streamChat({
        feature: 'chat', model, userId: EVAL_USER, operationId: `intent-${newOperationId().slice(5)}`.slice(0, 100), system: chatSystemBlocks(), stableSystemBlocks: 1,
        messages: await chatMessages(kit, c.brief[item.lang]), tools: kit.definitions, effort: 'medium', maxTokens: 2000,
      });
      const calls = result.message.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, input: b.input }] : []));
      const obs = await observeChat(kit, calls, c.brief[item.lang]);
      const s = scoreChat(c.expect, obs);
      scored = s;
      detail = { toolNames: obs.toolNames, moveTargets: obs.rearrange?.moveTargets ?? null, moveReference: obs.rearrange?.moveReference ?? null, moveReferences: obs.rearrange?.moveReferences ?? null, note: (obs.exec?.note ?? obs.rearrange?.note ?? '').slice(0, 200), resolved: obs.exec ?? null, stopReason: result.message.stop_reason, readFirstOnly: s.readFirst };
    } else {
      const c = item.case as RelationsCase;
      model = ai.model;
      const b = buildRelations(c, item.lang);
      const out = await client.generate({
        feature: 'relations', userId: EVAL_USER, operationId: newOperationId(), systemPrefix: b.request.systemPrefix, schema: b.request.schema, messages: b.request.messages,
        effort: 'low', maxTokens: 4096, parse: b.request.parse,
      });
      const s = scoreRelationsAnswer(c, b, out.data.raw);
      scored = s;
      detail = { clauses: s.clauses, otherKeys: s.otherKeys, unknownAliases: s.unknownAliases, parsed: s.parsedDiagnostics, viewHeadingRad: c.viewHeadingRad ?? null, heading_sent_to_model: false };
    }
  } catch (e) { error = (e as { code?: string }).code ?? (e as Error).name; }
  const latencyMs = Math.round(performance.now() - t0);
  const rows = usage.rows;
  const sum = (k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens') => rows.reduce((n, r) => n + (r.usage?.[k] ?? 0), 0);
  return {
    ...base, model, costUsd: rows.reduce((n, r) => n + Number(r.costMicroUsd ?? 0n), 0) / 1e6, latencyMs, calls: rows.length, models: [...new Set(rows.map((r) => r.model))],
    tokens: { input: sum('inputTokens'), output: sum('outputTokens'), cacheRead: sum('cacheReadTokens'), cacheWrite: sum('cacheWriteTokens') },
    ...scored, ...(error ? { error } : {}), ...detail, at: new Date().toISOString(),
  } as RunRecord;
}

// ================================================ OFFLINE CHECK =============================================================================
describe.skipIf(PHASE !== 'check')('intent semantics: offline check (no key, no spend)', () => {
  it('the plan is 12 topics x TR+EN = 24 requests, split 4 chat topics + 8 relations topics, within the budget', () => {
    const plan = planOf();
    expect(CASES).toHaveLength(12);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(12);
    expect(plan).toHaveLength(24);
    expect(plan.length).toBeLessThanOrEqual(MAX_PAID_REQUESTS);
    expect(CHAT_CASES.length * LANGS.length).toBe(8);
    expect(RELATIONS_CASES.length * LANGS.length).toBe(16);
    expect(new Set(plan.map((p) => p.key)).size).toBe(24);
    for (const c of CASES) for (const l of LANGS) expect(c.brief[l].length, `${c.id}:${l}`).toBeGreaterThan(8);
    expect(HARD_CAP_USD).toBe(1);
  });

  it('every expected id exists in its scene and every topic of the owner list is covered', () => {
    for (const c of CASES) {
      const ids = new Set(SCENE_SPECS[c.scene].items.map((i) => i.id));
      if (c.stage === 'relations') {
        expect(ids.has(c.moved), c.id).toBe(true);
        if (c.reference) expect(ids.has(c.reference), c.id).toBe(true);
        const e = c.expect;
        if (e.mode === 'clause' && e.ref) expect(ids.has(e.ref), c.id).toBe(true);
      } else {
        for (const t of c.expect.targets ?? []) expect(ids.has(t), c.id).toBe(true);
        for (const r of [c.expect.reference].flat()) if (r) expect(ids.has(r), c.id).toBe(true);
      }
    }
    const topics = CASES.map((c) => c.topic).join(' | ').toLowerCase();
    for (const needle of ['closer (unqualified)', 'a little closer', 'very slightly', 'much farther', '1.5 m', '10 cm', 'left', 'north', 'between', 'zone', 'negated', 'explicit near']) expect(topics, needle).toContain(needle);
  });

  it('chat cases: the scripted answer is exact through the real tool + target-resolver, and wrong answers lose the right fields', async () => {
    for (const c of CHAT_CASES) for (const lang of LANGS) {
      const kit = chatKit(worldOf(c.scene));
      const s = c.script[lang];
      const obs = await observeChat(kit, [{ name: 'propose_rearrange', input: scriptInput(s) }], c.brief[lang]);
      const good = scoreChat(c.expect, obs);
      expect(good.misses, `${c.id}:${lang} ${JSON.stringify(obs.exec)}`).toEqual([]);
      expect(good.exact).toBe(true);
      // No tool call at all: classification fails.
      expect(scoreChat(c.expect, { toolNames: ['get_my_design'] }).fields.classification).toBe(0);
      // A wrong note loses the note field when the case checks one.
      if (c.expect.noteMust) {
        const bad = scoreChat(c.expect, await observeChat(kit, [{ name: 'propose_rearrange', input: { ...scriptInput(s), note: 'xyz' } }], c.brief[lang]));
        expect(bad.fields.note).toBe(0);
      }
    }
    // The opposite selector resolves to the other armchair: target score drops.
    const c = CHAT_CASES.find((x) => x.id === 'chat-closer')!;
    const kit = chatKit(worldOf(c.scene));
    const wrong = scoreChat(c.expect, await observeChat(kit, [{ name: 'propose_rearrange', input: { moveTargets: [{ category: 'berjer', selector: 'farthest_tv' }], moveReference: { category: 'kanepe', selector: 'only' }, note: 'yaklaştır' } }]));
    expect(wrong.fields.targets).toBe(0);
    expect(wrong.fields.reference).toBe(1);
    // An ambiguous descriptor ("only" with two armchairs) is a resolver error: nothing resolved, fields 0.
    const amb = scoreChat(c.expect, await observeChat(kit, [{ name: 'propose_rearrange', input: { moveTargets: [{ category: 'berjer', selector: 'only' }], note: 'yaklaştır' } }]));
    expect(amb.fields.targets).toBe(0);
    expect(amb.exact).toBe(false);
  });

  it('S1.4 chat destination: the scripted slots resolve to the expected canonical clauses; a wrong, missing, extra or number-contradicting destination loses the destination field', async () => {
    const scored = (c: ChatCase, lang: Lang, mutate: (input: Record<string, unknown>) => Record<string, unknown>) => (async () => {
      const obs = await observeChat(chatKit(worldOf(c.scene)), [{ name: 'propose_rearrange', input: mutate(scriptInput(c.script[lang])) }], c.brief[lang]);
      return { obs, score: scoreChat(c.expect, obs) };
    })();
    let withDestination = 0;
    for (const c of [...CHAT_CASES, ...HELDOUT_CASES.filter((x): x is ChatCase => x.stage === 'chat')]) for (const lang of LANGS) {
      if (c.expect.destination === undefined) continue;
      const good = await scored(c, lang, (i) => i);
      expect(good.score.fields.destination, `${c.id}:${lang} ${JSON.stringify(good.obs.exec)}`).toBe(1);
      if (c.expect.destination === null) {
        // not expressible as a clause: a model that states one anyway loses the field
        const extra = await scored(c, lang, (i) => ({ ...i, moveReference: { category: 'tv', selector: 'only' }, destination: [{ kind: 'near', ref: 'ref1' }] }));
        expect(extra.score.fields.destination, c.id).toBe(0);
        continue;
      }
      withDestination++;
      // no destination at all (the A5 path) is not the canonical answer
      expect((await scored(c, lang, ({ destination: _d, ...rest }) => rest)).score.fields.destination, `${c.id}:${lang} omitted`).toBe(0);
      // another kind (the user never asked to move farther)
      const wrong = await scored(c, lang, (i) => ({ ...i, destination: [{ kind: 'farther', ref: 'ref1' }] }));
      expect(wrong.score.fields.destination, `${c.id}:${lang} wrong kind`).toBe(0);
    }
    expect(withDestination).toBeGreaterThanOrEqual(14);
    // the model says 1.5 m, the user said 1,5 m: fine; the model says 2 m: the tool refuses (CONTRADICTORY) and the field is 0
    const dist = CHAT_CASES.find((c) => c.id === 'chat-distance-1.5m')!;
    const off = await scored(dist, 'tr', (i) => ({ ...i, destination: [{ kind: 'distance', ref: 'ref1', distanceM: 2 }] }));
    expect(off.obs.exec).toMatchObject({ ok: false, error: 'CONTRADICTORY' }); expect(off.score.fields.destination).toBe(0);
    // the user's number but no metric clause: MISSING_QUANTITY
    const vague = await scored(dist, 'en', (i) => ({ ...i, destination: [{ kind: 'near', ref: 'ref1' }] }));
    expect(vague.obs.exec).toMatchObject({ ok: false, error: 'MISSING_QUANTITY' });
    // the card carries the user's own words
    expect((await scored(dist, 'en', (i) => i)).obs.exec?.userRequest).toBe(dist.brief.en);
  });

  it('chat request: tools include propose_rearrange with the targeted fields, and the pre-filled get_my_design result carries the layout', async () => {
    const kit = chatKit(worldOf('living2'));
    const rearrange = kit.definitions.find((d) => d.name === 'propose_rearrange')!;
    expect(Object.keys((rearrange.input_schema as { properties: object }).properties)).toEqual(expect.arrayContaining(['moveTargets', 'moveReference', 'moveReferences', 'note']));
    const messages = await chatMessages(kit, 'x');
    expect(JSON.stringify(messages)).toContain('nearestDoorM');
    expect(messages.at(-1)?.role).toBe('user');
  });

  it('relations cases: request builds, the scripted answer is exact, wrong and wire-style answers score correctly', () => {
    for (const c of RELATIONS_CASES) for (const lang of LANGS) {
      const b = buildRelations(c, lang);
      expect(b.request.messages.length).toBeGreaterThan(0);
      const rel = goodRelation(c, b.movedAlias, b.aliasOfId);
      const good = scoreRelationsAnswer(c, b, { relations: [rel] });
      expect(good.misses, `${c.id}:${lang} ${JSON.stringify(good.clauses)}`).toEqual([]);
      expect(good.exact).toBe(true);
      // Provider wire shape: every unused slot is an explicit null; the parser strips them and the score is the same.
      const wire = { relations: [{ ...rel, ...(rel.destination ? { destination: rel.destination.map((d) => ({ referenceId: null, direction: null, frame: null, amount: null, distanceM: null, ...d })) } : {}) }] };
      expect(scoreRelationsAnswer(c, b, wire).exact, `${c.id} wire`).toBe(true);
      const bad = scoreRelationsAnswer(c, b, { relations: [badRelation(c, b.movedAlias, b.aliasOfId)] });
      expect(bad.exact, `${c.id} bad`).toBe(false);
      // A bare answer (no destination) never passes a case that expects one, and passes the negated case.
      const bare = scoreRelationsAnswer(c, b, { relations: [{ item: b.movedAlias }] });
      expect(bare.exact, `${c.id} bare`).toBe(c.expect.mode === 'forbid');
    }
  });

  it('relations scorer: per-field behaviour (amount default, frame inferred, distance tolerance, reference, extra clauses, translation)', () => {
    const c = RELATIONS_CASES.find((x) => x.id === 'rel-displace-toward-10cm')!;
    const b = buildRelations(c, 'en');
    const tv = b.aliasOfId('tv-1')!;
    const d = (extra: Record<string, unknown>) => scoreRelationsAnswer(c, b, { relations: [{ item: 'a1', destination: [{ kind: 'displacement', referenceId: tv, direction: 'toward', distanceM: 0.1, ...extra }] }] });
    expect(d({}).exact).toBe(true);
    expect(d({ frame: 'reference' }).exact).toBe(true);
    expect(d({ distanceM: 0.25 }).misses).toEqual(['distanceM']);
    expect(d({ referenceId: b.aliasOfId('sofa-1') }).misses).toEqual(['referenceId']);
    // distance and amount together are inconsistent: the parser drops the clause, so the kind is missing.
    expect(d({ amount: 'little' }).fields.kind).toBe(0);
    // A hallucinated alias is not a reference the server supplied: dropped by the parser.
    expect(d({ referenceId: 'e99' }).exact).toBe(false);
    const left = RELATIONS_CASES.find((x) => x.id === 'rel-displace-left-20cm')!;
    const bl = buildRelations(left, 'tr');
    const s = scoreRelationsAnswer(left, bl, { relations: [{ item: 'a1', destination: [{ kind: 'displacement', direction: 'left', distanceM: 0.2 }] }] });
    expect(s.exact).toBe(true);
    expect(s.clauses[0]).toMatchObject({ frame: 'view' });
    const twice = scoreRelationsAnswer(left, bl, { relations: [{ item: 'a1', destination: [{ kind: 'displacement', direction: 'left', distanceM: 0.2 }, { kind: 'near', referenceId: bl.aliasOfId('tv-1') }] }] });
    expect(twice.fields.noExtraClauses).toBe(0);
  });

  it('estimates the cost of the full plan from the real request payloads (assumptions printed, hard cap respected)', async () => {
    const SONNET = 'claude-sonnet-5-5', HAIKU = 'claude-haiku-5-5';
    const price = (model: string, u: { i: number; o: number; cr?: number; cw?: number }) => Number(aiCostMicroUsd(model, { inputTokens: u.i, outputTokens: u.o, cacheReadTokens: u.cr ?? 0, cacheWriteTokens: u.cw ?? 0 })) / 1e6;
    const rel = RELATIONS_CASES.map((c) => { const b = buildRelations(c, 'tr'); return tokensOfText(JSON.stringify([b.request.systemPrefix, b.request.schema, b.request.messages])); });
    const relIn = Math.round(rel.reduce((a, b) => a + b, 0) / rel.length);
    // Chat: frozen system + all tool definitions + the pre-filled design read. Thinking is adaptive (medium effort): assumed 600 thinking + 250 tool-call tokens.
    const kit = chatKit(worldOf('living2'));
    const chatPrefix = tokensOfText(JSON.stringify([chatSystemBlocks(), kit.definitions]));
    const chatMsgs = tokensOfText(JSON.stringify(await chatMessages(kit, CHAT_CASES[0]!.brief.tr)));
    const chatOut = 850;
    const chatFirst = price(SONNET, { i: chatMsgs, o: chatOut, cw: chatPrefix });
    const chatCached = price(SONNET, { i: chatMsgs, o: chatOut, cr: chatPrefix });
    const relCost = price(HAIKU, { i: relIn, o: 450 });
    const chatWorst = price(SONNET, { i: chatMsgs + chatPrefix, o: chatOut });
    const total = chatFirst + 7 * chatCached + 16 * relCost;
    const totalNoCache = 8 * chatWorst + 16 * relCost;
    printTable('Cost estimate (offline; assumptions: 3.3 chars/token, relations 450 output tokens, chat 850 output incl. thinking, cache hit on the frozen chat prefix inside 5 min)', [
      { item: 'chat call (sonnet, cache write)', inputTok: chatMsgs + chatPrefix, outTok: chatOut, usd: Math.round(chatFirst * 1e5) / 1e5 },
      { item: 'chat call (sonnet, cache read)', inputTok: chatMsgs + chatPrefix, outTok: chatOut, usd: Math.round(chatCached * 1e5) / 1e5 },
      { item: 'relations call (haiku)', inputTok: relIn, outTok: 450, usd: Math.round(relCost * 1e5) / 1e5 },
      { item: 'TOTAL 8 chat + 16 relations', inputTok: '-', outTok: '-', usd: Math.round(total * 1e4) / 1e4 },
      { item: 'TOTAL without any cache hit', inputTok: '-', outTok: '-', usd: Math.round(totalNoCache * 1e4) / 1e4 },
    ]);
    expect(totalNoCache).toBeLessThan(HARD_CAP_USD * 0.5);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'check-estimate.json'), JSON.stringify({ relIn, chatPrefix, chatMsgs, chatFirst, chatCached, relCost, total, totalNoCache }, null, 2));
  });

  it('held-out set (EVAL_PHASE=heldout): 12 requests, USD 0.50 cap, own ledger, unseen briefs, covers the follow-up topics', () => {
    const plan = heldoutPlanOf();
    expect(plan).toHaveLength(12);
    expect(plan.length).toBeLessThanOrEqual(HELDOUT_MAX_REQUESTS);
    expect(HELDOUT_MAX_REQUESTS).toBeLessThanOrEqual(12);
    expect(HELDOUT_CAP_USD).toBeLessThanOrEqual(0.5);
    expect(new Set(plan.map((p) => p.key)).size).toBe(12);
    expect(new Set(HELDOUT_CASES.map((c) => c.id)).size).toBe(HELDOUT_CASES.length);
    expect(plan.filter((p) => p.case.stage === 'chat')).toHaveLength(5);
    expect(plan.filter((p) => p.case.stage === 'relations')).toHaveLength(7);
    // Held out: no brief (either language) of the held-out cases is a brief of the baseline cases.
    const seen = new Set(CASES.flatMap((c) => LANGS.map((l) => c.brief[l].toLowerCase())));
    for (const c of HELDOUT_CASES) for (const l of LANGS) expect(seen.has(c.brief[l].toLowerCase()), `${c.id}:${l}`).toBe(false);
    for (const c of HELDOUT_CASES) {
      const ids = new Set(SCENE_SPECS[c.scene].items.map((i) => i.id));
      if (c.stage === 'relations') {
        expect(ids.has(c.moved), c.id).toBe(true);
        for (const r of [c.reference, ...(c.references ?? [])]) if (r) expect(ids.has(r), c.id).toBe(true);
      } else {
        for (const t of c.expect.targets ?? []) expect(ids.has(t), c.id).toBe(true);
        for (const r of [c.expect.reference, ...(c.expect.references ?? [])].flat()) if (r) expect(ids.has(r), c.id).toBe(true);
      }
    }
    const topics = HELDOUT_CASES.map((c) => c.topic).join(' | ').toLowerCase();
    for (const needle of ['between', 'long negation', 'centimetres', 'decimal comma', 'mm', 'azıcık', 'a lot']) expect(topics, needle).toContain(needle);
  });

  it('held-out chat cases: the scripted answer is exact through the real tool + target-resolver (both languages)', async () => {
    for (const c of HELDOUT_CASES.filter((x): x is ChatCase => x.stage === 'chat')) for (const lang of LANGS) {
      const kit = chatKit(worldOf(c.scene));
      const obs = await observeChat(kit, [{ name: 'propose_rearrange', input: scriptInput(c.script[lang]) }], c.brief[lang]);
      const good = scoreChat(c.expect, obs);
      expect(good.misses, `${c.id}:${lang} ${JSON.stringify(obs.exec)}`).toEqual([]);
      expect(good.exact).toBe(true);
    }
    // The baseline failure: a between request with ONE reference is a question (BETWEEN_NEEDS_TWO_REFERENCES), never a placement, and loses the reference field.
    const between = HELDOUT_CASES.find((x) => x.id === 'ho-chat-between-en') as ChatCase;
    const one = await observeChat(chatKit(worldOf(between.scene)), [{ name: 'propose_rearrange', input: { moveTargets: between.script.en.moveTargets, moveReference: { category: 'kanepe', selector: 'only' }, note: between.script.en.note } }]);
    expect(one.exec).toMatchObject({ ok: false, error: 'BETWEEN_NEEDS_TWO_REFERENCES' });
    expect(scoreChat(between.expect, one).exact).toBe(false);
  });

  it('held-out relations cases: request builds (between names both aliases), good answers exact, wrong and bare answers score correctly', () => {
    for (const c of HELDOUT_CASES.filter((x): x is RelationsCase => x.stage === 'relations')) for (const lang of LANGS) {
      const b = buildRelations(c, lang);
      const text = JSON.stringify(b.request.messages);
      if (c.references) {
        expect(text).toContain('between the two fixed items');
        for (const id of c.references) expect(text, c.id).toContain(b.aliasOfId(id)!);
      }
      const rel = goodRelation(c, b.movedAlias, b.aliasOfId);
      const good = scoreRelationsAnswer(c, b, { relations: [rel] });
      expect(good.misses, `${c.id}:${lang} ${JSON.stringify(good.clauses)}`).toEqual([]);
      expect(scoreRelationsAnswer(c, b, { relations: [badRelation(c, b.movedAlias, b.aliasOfId)] }).exact, `${c.id} bad`).toBe(false);
      expect(scoreRelationsAnswer(c, b, { relations: [{ item: b.movedAlias }] }).exact, `${c.id} bare`).toBe(c.expect.mode === 'forbid');
    }
    // Between is symmetric: either order of the two references is the same answer.
    const c = HELDOUT_CASES.find((x) => x.id === 'ho-rel-between-en') as RelationsCase;
    const b = buildRelations(c, 'en');
    const sofa = b.aliasOfId('sofa-1')!, tv = b.aliasOfId('tv-1')!;
    for (const [a, o] of [[sofa, tv], [tv, sofa]]) expect(scoreRelationsAnswer(c, b, { relations: [{ item: 'a1', destination: [{ kind: 'between', referenceId: a, otherReferenceId: o }] }] }).exact).toBe(true);
    expect(scoreRelationsAnswer(c, b, { relations: [{ item: 'a1', destination: [{ kind: 'between', referenceId: sofa, otherReferenceId: b.aliasOfId('chair-1') ?? 'e9' }] }] }).exact).toBe(false);
  });

  it('held-out cost estimate from the real request payloads stays far below the USD 0.50 cap (no cache hit assumed)', async () => {
    const SONNET = 'claude-sonnet-5-5', HAIKU = 'claude-haiku-5-5';
    const price = (model: string, u: { i: number; o: number; cr?: number; cw?: number }) => Number(aiCostMicroUsd(model, { inputTokens: u.i, outputTokens: u.o, cacheReadTokens: u.cr ?? 0, cacheWriteTokens: u.cw ?? 0 })) / 1e6;
    const plan = heldoutPlanOf();
    const kit = chatKit(worldOf('living2'));
    const chatPrefix = tokensOfText(JSON.stringify([chatSystemBlocks(), kit.definitions]));
    let chatMsgs = 0, relIn = 0;
    const chatItems = plan.filter((p) => p.case.stage === 'chat'), relItems = plan.filter((p) => p.case.stage === 'relations');
    for (const p of chatItems) chatMsgs += tokensOfText(JSON.stringify(await chatMessages(kit, p.case.brief[p.lang])));
    for (const p of relItems) { const b = buildRelations(p.case as RelationsCase, p.lang); relIn += tokensOfText(JSON.stringify([b.request.systemPrefix, b.request.schema, b.request.messages])); }
    const chatOut = 850, relOut = 450;
    const chatWorst = chatItems.length * price(SONNET, { i: Math.round(chatMsgs / chatItems.length) + chatPrefix, o: chatOut });
    const relWorst = relItems.length * price(HAIKU, { i: Math.round(relIn / relItems.length), o: relOut });
    const withCache = price(SONNET, { i: Math.round(chatMsgs / chatItems.length), o: chatOut, cw: chatPrefix }) + (chatItems.length - 1) * price(SONNET, { i: Math.round(chatMsgs / chatItems.length), o: chatOut, cr: chatPrefix }) + relWorst;
    printTable('Held-out cost estimate (offline; 5 chat + 7 relations, assumptions as above)', [
      { item: 'with prompt cache', usd: Math.round(withCache * 1e4) / 1e4 }, { item: 'no cache hit at all (worst)', usd: Math.round((chatWorst + relWorst) * 1e4) / 1e4 }, { item: 'cap', usd: HELDOUT_CAP_USD },
    ]);
    expect(chatWorst + relWorst).toBeLessThan(HELDOUT_CAP_USD * 0.5);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'check-estimate-heldout.json'), JSON.stringify({ requests: plan.length, withCacheUsd: withCache, worstUsd: chatWorst + relWorst, capUsd: HELDOUT_CAP_USD }, null, 2));
  });

  it('summary and JSONL writers work on scripted records', async () => {
    const records: RunRecord[] = [];
    for (const item of planOf()) {
      const c: EvalCase = item.case;
      let scored;
      if (c.stage === 'chat') {
        const s = c.script[item.lang];
        scored = scoreChat(c.expect, await observeChat(chatKit(worldOf(c.scene)), [{ name: 'propose_rearrange', input: scriptInput(s) }], c.brief[item.lang]));
      } else {
        const b = buildRelations(c, item.lang);
        scored = scoreRelationsAnswer(c, b, { relations: [goodRelation(c, b.movedAlias, b.aliasOfId)] });
      }
      records.push({ key: item.key, caseId: c.id, lang: item.lang, stage: c.stage, topic: c.topic, model: 'scripted', costUsd: 0, latencyMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, fields: scored.fields, applicable: scored.applicable, score: scored.score, exact: scored.exact, misses: scored.misses, paid: false });
    }
    const md = summaryMarkdown(records, { phase: 'check', models: ['scripted'], flags: flagsNow() });
    expect(md).toContain('| chat | 8 |');
    expect(md).toContain('| relations | 16 |');
    expect(latest(records).every((r) => r.exact)).toBe(true);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'summary-check.md'), md);
    writeFileSync(join(OUT, 'runs-check.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  });
});

// ================================================ LIVE (paid; dry = 1 request, full = all pending, max 24 / USD 1.00) =======================
(PHASE === 'check' ? describe.skip : describeLive)('intent semantics: live', () => {
  it('runs the pending requests, appends JSONL and writes the summary', async () => {
    liveAi();
    if (PHASE !== 'check') process.env.AI_LIVE_MAX_USD ??= String(CAP_USD);
    if (Number(process.env.AI_LIVE_MAX_USD) > CAP_USD) throw new Error(`AI_LIVE_MAX_USD must be at most ${CAP_USD}`);
    mkdirSync(OUT, { recursive: true });
    const done = new Set(readRecords().filter((r) => r.paid && !r.error).map((r) => r.key));
    const pending = (HELDOUT ? heldoutPlanOf() : planOf()).filter((p) => !done.has(p.key));
    const todo = PHASE === 'dry' ? pending.slice(0, 1) : pending;
    const file = join(OUT, `runs-${PHASE}.jsonl`);
    const ledger = readLedger();
    const summary: Record<string, string | number | null>[] = [];
    for (const item of todo) {
      if (ledger.calls >= MAX_REQUESTS) break;
      if (ledger.usd >= CAP_USD) break;
      const rec = await runOne(item);
      ledger.calls++; ledger.usd += rec.costUsd;
      writeFileSync(ledgerFile(), JSON.stringify(ledger));
      appendFileSync(file, `${JSON.stringify(rec)}\n`);
      summary.push({ case: rec.caseId, lang: rec.lang, stage: rec.stage, exact: rec.exact ? 'yes' : 'NO', score: Math.round(rec.score * 100) / 100, usd: Math.round(rec.costUsd * 1e5) / 1e5, ms: rec.latencyMs, cum: Math.round(ledger.usd * 1e4) / 1e4, error: rec.error ?? null });
      if (rec.error && /^AI_(BUDGET|NOT_CONFIGURED|REQUEST_INVALID|MODEL)/.test(rec.error)) break; // a configuration problem: do not burn the plan on it
    }
    printTable(`RenodaIntent ${PHASE} (cumulative ${ledger.calls} calls, ${ledger.usd.toFixed(4)} USD)`, summary);
    const all = readRecords();
    writeFileSync(join(OUT, `summary-${PHASE}.md`), summaryMarkdown(all, { phase: PHASE, models: [...new Set(all.flatMap((r) => (r.model ? [r.model] : [])))], flags: flagsNow(), cumulative: ledger }));
    expect(summary.length).toBe(todo.length);
    void recordLiveSpend;
  }, 3_600_000);
});
