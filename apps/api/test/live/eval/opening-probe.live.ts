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
import { MemoryLeaseStore, RecordingUsage } from '../live-support';
import { EvalStop } from './replay-ai';
import { MAX_NEW_ITEMS } from './run-cell';
import { roomIdOf, templateRooms } from './seed-catalogue';

/**
 * AI-07 E10e-w §5.3, review F2: the opening recall probe (opt-in, paid, never in CI). The current-prompt arm ran on prefix
 * f02aa39e… (validation §6); this is the w2 arm (prefix pinned below) with the original §5.3 texts plus a HELD-OUT set (h*)
 * written after the w2 sentence and not resembling it.
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_AI_OPENING_PROBE=1 AI_LIVE_MAX_USD=0.10 AI_PROBE_OUT=<new dir> \
 *     pnpm --filter @keyif/api test:ai-live -- test/live/eval/opening-probe.live.ts
 *
 * Runs the real `ProposalPipeline` with the eval's fixed inputs (FULL_ROOM, empty scene, MAX_NEW_ITEMS, curated styles) on a
 * template room with a door and a window, but only the A1 brief call reaches the provider: every other provider call throws
 * `EvalStop`, and the candidate port answers empty, so the proposal ends at NO_CANDIDATES without A4/A5. It records, per call,
 * the opening slots of the parsed brief (category, named, mustHave) and the cost. No key, prompt or model text is printed;
 * the out file holds slot fields only. Kept out of judge-*, aggregate.ts and layout-replay.ts.
 */
const ENABLED = LIVE_ENABLED && process.env.RUN_AI_OPENING_PROBE === '1' && !!process.env.AI_PROBE_OUT;
const REPEATS = 3;
/** Worst case of one brief call incl. its retry (2 x ~4k input + 4096 output at Haiku short rates), checked before each call. */
const WORST_CALL_USD = 0.006;
/** w2 prefix (stages.spec.ts pins the same hash). */
const W2_PREFIX_SHA = '04041b197ac1404da77cb519e6a3bb1372492775d6c8d9feb47dc9d30beea685';
/** b07 (validation): the plain furnishing brief and its band, used for every text. */
const BAND = { min: 37500, max: 150000 };

type Polarity = 'positive' | 'negative';
type ProbeSet = 'original' | 'heldout';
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
];

describe.skipIf(!ENABLED)('AI-07 E10e-w2: opening recall probe, w2 prompt', () => {
  it('records named/mustHave on the opening slots of 14 texts x 3 repeats (brief stage only)', { timeout: 600_000 }, async () => {
    const ai = liveAi();
    expect(ai.model).toBe('claude-haiku-5-5');
    const prefixSha = createHash('sha256').update(briefPrefix()).digest('hex');
    expect(prefixSha).toBe(W2_PREFIX_SHA);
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

    for (const t of TEXTS) {
      const room = rooms.get(t.room)!;
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        if (spentUsd + WORST_CALL_USD > cap) { aborted = 'SPEND_CAP'; break; }
        const usage = new RecordingUsage();
        const client = new AiClient(config, usage as never, leases);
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
        rows.push({ id: t.id, set: t.set, rep: repeat, outcome, openings: openings.map((o) => `${o.category}:${o.named ? 'N' : '-'}${o.mustHave ? 'M' : '-'}`).join(' ') || '-', named: record.namedOpening, calls: ledger.calls, costUsd: costUsd.toFixed(5) });
      }
      if (aborted) break;
    }
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ model: ai.model, prefixSha, cap, band: BAND, maxNewItems: MAX_NEW_ITEMS, repeats: REPEATS, texts: TEXTS, spentUsd, aborted }, null, 2));
    printTable('opening probe (w2 prompt)', rows);
    printTable('spend', [{ spentUsd: spentUsd.toFixed(5), cap, aborted: aborted ?? '-' }]);
    expect(aborted).toBeNull();
  });
});
