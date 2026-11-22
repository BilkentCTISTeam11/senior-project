import { LIVE_ENABLED, liveAi, liveConfig, liveMaxUsd, printTable } from '../guard';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyScene } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { AiClient } from '../../../src/ai/ai.client';
import { AiLeaseService } from '../../../src/ai/ai-lease.service';
import type { AiRequest, AiResult } from '../../../src/ai/ai.types';
import { inlineLayoutRunner, ProposalPipeline } from '../../../src/ai/propose/pipeline';
import { planSlots } from '../../../src/ai/propose/slots';
import { newOperationId, DEFAULT_OPTIONS } from '../../../src/ai/propose/stage-runner';
import { briefPrefix, trimBrief, type Brief } from '../../../src/ai/propose/stages/brief';
import { DEFAULT_STYLE_VOCABULARY, isOpeningCategory } from '../../../src/ai/propose/vocabulary';
import { World } from '../../../src/ai/propose/__fixtures__/world';
import { MemoryLeaseStore, RecordingUsage, memoryBudgets } from '../live-support';
import { EvalStop } from './replay-ai';
import { MAX_NEW_ITEMS } from './run-cell';
import { roomIdOf, templateRooms } from './seed-catalogue';

/**
 * AI-07 E10e-w §5.3, review F2: the opening recall probe (opt-in, paid, never in CI). The current-prompt arm ran on prefix
 * f02aa39e… (validation §6), the w2 arm on 04041b19… (§7); this is the w3 arm (prefix pinned below): the original §5.3 texts, a
 * HELD-OUT set (h*) written after the w2 sentence, and a RENOVATION set (r*: general renovation wording, which is not a door or
 * window request, plus two renovation briefs that do name doors/windows). Run this file alone, from apps/api:
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_AI_OPENING_PROBE=1 AI_LIVE_MAX_USD=0.15 AI_PROBE_OUT=<new dir> \
 *     pnpm exec vitest run --config vitest.ai-live.config.ts test/live/eval/opening-probe.live.ts
 *
 * Runs the real `ProposalPipeline` with the eval's fixed inputs (FULL_ROOM, empty scene, MAX_NEW_ITEMS, curated styles) on a
 * template room with a door and a window, but only the A1 brief call reaches the provider: every other provider call throws
 * `EvalStop`, and the candidate port answers empty, so the proposal ends at NO_CANDIDATES without A4/A5. It records, per call,
 * the opening slots of the parsed brief (category, named, mustHave) and the cost. No key, prompt or model text is printed;
 * the out file holds slot fields only. Kept out of judge-*, aggregate.ts and layout-replay.ts. Every billed call also goes into
 * the guard's shared per-run stop: `RecordingUsage.record` calls `recordLiveSpend` (so it is not called a second time here).
 * The gate (validation §7/§8) is computed here, written to meta.json and asserted.
 */
const ENABLED = LIVE_ENABLED && process.env.RUN_AI_OPENING_PROBE === '1' && !!process.env.AI_PROBE_OUT;
const REPEATS = 3;
/**
 * Worst case of one brief call incl. its retry, checked before each call: 2 attempts x (~7.5k prompt tokens, the ~7k prefix
 * billed at the cache-write rate 0.125 µUSD/token, + 3072 then 4096 output at 0.5 µUSD/token) ≈ 0.0055 USD; 0.008 leaves room
 * for prefix growth. The stage runner's per-proposal cap still applies.
 */
const WORST_CALL_USD = 0.008;
/** w3 prefix (stages.spec.ts pins the same hash). */
const W3_PREFIX_SHA = 'aebd2352283e3d9a21a767f62475ed6a1c5e22e713389f8d6759129110490907';
/** Gate (validation §8): every positive group and all positives together at least this share named; negatives 0 named. */
const POSITIVE_MIN = 0.9;
/** b07 (validation): the plain furnishing brief and its band, used for every text. */
const BAND = { min: 37500, max: 150000 };

type Polarity = 'positive' | 'negative';
type ProbeSet = 'original' | 'heldout' | 'renovation';
const TEXTS: { id: string; set: ProbeSet; polarity: Polarity; room: 'living-room' | 'bedroom-large'; text: string }[] = [
  { id: 'p1', set: 'original', polarity: 'positive', room: 'living-room', text: 'salonun kapısını değiştir, modern bir kapı olsun' },
  { id: 'p2', set: 'original', polarity: 'positive', room: 'living-room', text: 'pencereleri yenile' },
  { id: 'p3', set: 'original', polarity: 'positive', room: 'bedroom-large', text: 'yatak odasına yeni kapı ve pencere' },
  { id: 'p4', set: 'original', polarity: 'positive', room: 'living-room', text: 'replace the door' },
  { id: 'n1', set: 'original', polarity: 'negative', room: 'living-room', text: 'pencerenin önüne çalışma masası' },
  { id: 'n2', set: 'original', polarity: 'negative', room: 'living-room', text: 'kapının yanına portmanto' },
  { id: 'n3', set: 'original', polarity: 'negative', room: 'living-room', text: 'perde ve stor istiyorum' },
  {
    id: 'n4', set: 'original', polarity: 'negative', room: 'living-room',
    text: 'Geniş ve ferah bir salon istiyorum; İskandinav tarzı, açık renkler, ahşap detaylar. Kanepe, sehpa, halı, TV ünitesi ve bir lambader olsun.',
  },
  { id: 'h1', set: 'heldout', polarity: 'positive', room: 'living-room', text: 'banyo kapısı eskidi, yenisiyle değiştirelim' },
  { id: 'h2', set: 'heldout', polarity: 'positive', room: 'living-room', text: 'eski pencereleri PVC pencerelerle değiştir' },
  { id: 'h3', set: 'heldout', polarity: 'positive', room: 'living-room', text: 'swap the old windows for new ones' },
  { id: 'h4', set: 'heldout', polarity: 'positive', room: 'living-room', text: 'giriş kapısını daha geniş bir kapıyla değiştir' },
  { id: 'hn1', set: 'heldout', polarity: 'negative', room: 'living-room', text: 'kapının arkasına ayakkabılık koy' },
  { id: 'hn2', set: 'heldout', polarity: 'negative', room: 'living-room', text: 'near the window a reading chair' },
  { id: 'rn1', set: 'renovation', polarity: 'negative', room: 'living-room', text: 'salonu komple yenilemek istiyorum, modern olsun' },
  { id: 'rn2', set: 'renovation', polarity: 'negative', room: 'bedroom-large', text: 'yatak odasını baştan tadilat ediyoruz' },
  { id: 'rn3', set: 'renovation', polarity: 'negative', room: 'living-room', text: 'her şeyi yenileyelim, bütçe 80 bin' },
  { id: 'rn4', set: 'renovation', polarity: 'negative', room: 'living-room', text: 'full makeover of the living room' },
  { id: 'rn5', set: 'renovation', polarity: 'negative', room: 'living-room', text: 'odayı baştan aşağı yenile, her şey değişsin' },
  { id: 'rp1', set: 'renovation', polarity: 'positive', room: 'living-room', text: 'komple yenileme, kapı ve pencereler dahil' },
  { id: 'rp2', set: 'renovation', polarity: 'positive', room: 'living-room', text: 'tadilat yapıyoruz, pencereleri de değiştir' },
];

interface GateRow { group: string; calls: number; named: number; anyOpening: number; share: number; pass: boolean }
/** Positives per set and overall: named share >= POSITIVE_MIN; negatives per set and overall: 0 named opening slots. */
function gateOf(records: { set: ProbeSet; polarity: Polarity; namedOpening: boolean; openingCount: number }[]): GateRow[] {
  const row = (group: string, polarity: Polarity, rs: typeof records): GateRow => {
    const named = rs.filter((r) => r.namedOpening).length;
    const share = rs.length === 0 ? 0 : named / rs.length;
    return {
      group: `${polarity}:${group}`, calls: rs.length, named, anyOpening: rs.filter((r) => r.openingCount > 0).length,
      share: Number(share.toFixed(3)), pass: rs.length > 0 && (polarity === 'positive' ? share >= POSITIVE_MIN : named === 0),
    };
  };
  const out: GateRow[] = [];
  for (const polarity of ['positive', 'negative'] as const) {
    const ofPolarity = records.filter((r) => r.polarity === polarity);
    for (const set of ['original', 'heldout', 'renovation'] as const) out.push(row(set, polarity, ofPolarity.filter((r) => r.set === set)));
    out.push(row('all', polarity, ofPolarity));
  }
  return out;
}

describe.skipIf(!ENABLED)('AI-07 E10e-w3: opening recall probe, w3 prompt', () => {
  it(`records named/mustHave on the opening slots of ${TEXTS.length} texts x ${REPEATS} repeats (brief stage only)`, { timeout: 900_000 }, async () => {
    const ai = liveAi();
    expect(ai.model).toBe('claude-haiku-5-5');
    const prefixSha = createHash('sha256').update(briefPrefix()).digest('hex');
    expect(prefixSha).toBe(W3_PREFIX_SHA);
    const cap = liveMaxUsd();
    expect(cap).toBeLessThanOrEqual(0.15);
    const dir = resolve(process.env.AI_PROBE_OUT!);
    if (existsSync(dir)) throw new Error('probe: the out directory already exists');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'calls.jsonl');

    const config = liveConfig();
    const leases = new AiLeaseService(config, new MemoryLeaseStore());
    const rooms = new Map(templateRooms().map((r) => [r.key, r.document]));
    let spentUsd = 0;
    let aborted: string | null = null;
    const rows: Record<string, string | number | boolean>[] = [];
    const tallies: { set: ProbeSet; polarity: Polarity; namedOpening: boolean; openingCount: number }[] = [];

    for (const t of TEXTS) {
      const room = rooms.get(t.room)!;
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        if (spentUsd + WORST_CALL_USD > cap) { aborted = 'SPEND_CAP'; break; }
        const usage = new RecordingUsage();
        const client = new AiClient(config, usage as never, leases, memoryBudgets());
        let brief: Brief | null = null;
        let nonBrief = 0;
        const port = {
          async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
            if (request.feature !== 'brief') { nonBrief += 1; throw new EvalStop(); }
            const result = await client.generate(request);
            brief = result.data as unknown as Brief;
            return result;
          },
        };
        const world = new World(room);
        const pipeline = new ProposalPipeline({
          ai: port, usage, model: ai.model, products: world.productsPort as never, layout: inlineLayoutRunner, catalog: world.catalog,
          candidates: { candidatesFor: async (slot) => ({ slotId: slot.slotId, candidates: [], scanned: 0, truncated: false, emptyReason: 'NO_MATCH', emptyCause: 'CATEGORY_EMPTY' }) },
        }, DEFAULT_OPTIONS);
        const roomId = roomIdOf(t.room);
        const userId = `probe-${t.id}-${repeat}`;
        const operationId = newOperationId();
        const lease = await leases.acquire(`user:${userId}`);
        const scene = emptyScene(roomId);
        let outcome = 'OK';
        try {
          await pipeline.run({
            roomId, userId, designId: `probe-${t.id}-${repeat}`, baseVersion: 1, operationId, lease, startedAt: Date.now(), mode: 'FULL_ROOM',
            brief: t.text, priceBand: BAND, allowMoveManual: false, pinned: [], room, working: scene, stored: scene, maxNewItems: MAX_NEW_ITEMS,
            styles: DEFAULT_STYLE_VOCABULARY,
          });
        } catch (error) {
          const e = error as { reason?: string; code?: string; name?: string };
          outcome = e.reason ?? e.code ?? e.name ?? 'error';
        } finally { await lease.release(); }
        const ledger = await usage.operationUsage(operationId);
        const costUsd = Number(ledger.costMicroUsd) / 1_000_000;
        spentUsd += costUsd;
        const parsed = brief as Brief | null;
        const openings = (parsed?.slots ?? []).filter((s) => isOpeningCategory(s.category))
          .map((s) => ({ category: s.category, named: s.named, mustHave: s.mustHave, count: s.count, priority: s.priority }));
        const plan = parsed ? planSlots({ brief: trimBrief(parsed).brief, room, pinnedCategories: new Set(), maxNewItems: MAX_NEW_ITEMS }) : null;
        const record = {
          id: t.id, set: t.set, polarity: t.polarity, room: t.room, repeat, outcome, nonBriefCalls: nonBrief, briefParsed: parsed !== null,
          openings, namedOpening: openings.some((o) => o.named),
          slots: (parsed?.slots ?? []).map((s) => ({ category: s.category, named: s.named, mustHave: s.mustHave })),
          keptOpeningSlots: plan ? plan.slots.filter((s) => isOpeningCategory(s.category)).length : 0, omittedOpenings: plan?.omittedOpenings ?? 0,
          calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens, cacheReadTokens: ledger.cacheReadTokens,
          cacheWriteTokens: ledger.cacheWriteTokens, costMicroUsd: Number(ledger.costMicroUsd),
        };
        appendFileSync(file, `${JSON.stringify(record)}\n`);
        tallies.push({ set: t.set, polarity: t.polarity, namedOpening: record.namedOpening, openingCount: openings.length });
        rows.push({ id: t.id, set: t.set, rep: repeat, outcome, openings: openings.map((o) => `${o.category}:${o.named ? 'N' : '-'}${o.mustHave ? 'M' : '-'}`).join(' ') || '-', named: record.namedOpening, calls: ledger.calls, costUsd: costUsd.toFixed(5) });
      }
      if (aborted) break;
    }
    const gate = gateOf(tallies);
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ model: ai.model, prefixSha, cap, band: BAND, maxNewItems: MAX_NEW_ITEMS, repeats: REPEATS, texts: TEXTS, spentUsd, aborted, positiveMin: POSITIVE_MIN, gate }, null, 2));
    printTable('opening probe (w3 prompt)', rows);
    printTable('gate', gate as unknown as Record<string, string | number | boolean>[]);
    printTable('spend', [{ spentUsd: spentUsd.toFixed(5), cap, aborted: aborted ?? '-' }]);
    expect(aborted).toBeNull();
    expect(tallies.length).toBe(TEXTS.length * REPEATS);
    for (const g of gate) expect(g.pass, `gate ${g.group}: ${g.named}/${g.calls} named`).toBe(true);
  });
});
