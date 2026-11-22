import { validateStructures } from '@keyif/scene-engine';
import { beforeAll, expect, it } from 'vitest';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import { bodyErrors, storedByCreate } from '../../src/ai/room-draft/__fixtures__/parity';
import { RoomDraftService, type RoomDraftResponse } from '../../src/ai/room-draft/room-draft.service';
import { WINDOW_SIZES } from '../../src/ai/room-draft/room-plan.normalize';
import { roomPlanProvider } from '../../src/ai/room-draft/room-plan.schema';
import { describeLive, liveAi, liveConfig, printTable } from './guard';
import { MemoryLeaseStore, RecordingUsage, memoryBudgets } from './live-support';

/**
 * Opt-in, paid (about 0.005 to 0.015 USD), never in CI: `RUN_AI_LIVE=1 pnpm --filter @keyif/api test:ai-live`.
 * Real `AiClient`, real Haiku and the real `RoomDraftService`; entitlements and the per-user limits are stubs (no database,
 * no Redis). The file prints only numbers and fixed labels: never the key, a prompt or a model output; it asserts structure.
 */
function rig() {
  const config = liveConfig();
  const usage = new RecordingUsage();
  const leases = new AiLeaseService(config, new MemoryLeaseStore());
  const client = new AiClient(config, usage as unknown as AiUsageService, leases, memoryBudgets());
  const entitlements = { assertUser: async () => undefined, forUser: async () => ({ aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 }) };
  const limits = { assertDailyOperations: async () => undefined, assertUserMonthlyBudget: async () => undefined };
  const service = new RoomDraftService(client, leases, entitlements as never, limits as never, config);
  return { config, usage, leases, client, service };
}

describeLive('live Haiku: room plan schema smoke', () => {
  it('the provider accepts the converted room schema (one minimal call, end_turn)', async () => {
    liveAi();
    const { usage, leases, client } = rig();
    const lease = await leases.acquire('user:smoke');
    try {
      const result = await client.generate({
        feature: 'room', userId: 'smoke', operationId: 'smoke-room-1', lease, schema: roomPlanProvider.schema as Record<string, unknown>,
        effort: 'low', maxTokens: 1024,
        systemPrefix: 'You are a JSON generator. Return the smallest valid instance of the output schema. Use only values the schema allows.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Return the smallest valid instance.' }] }],
        parse: (json) => json,
      });
      expect(typeof result.callId).toBe('string');
    } finally { await lease.release(); }
    const last = usage.rows.at(-1)!;
    expect(last.stopReason).toBe('end_turn');
    expect(last.outcome).toBe('success');
    expect((last.costMicroUsd ?? 0n) < 1000n).toBe(true);
  });
});

type Case = { n: number; text: string; units?: 'm' | 'cm'; check: (out: RoomDraftResponse) => void };
const wallsOf = (out: RoomDraftResponse, type: string) => out.draft.body.openings.filter((o) => o.type === type).map((o) => o.wallIndex);
const windowsOf = (out: RoomDraftResponse) => out.draft.body.openings.filter((o) => o.type === 'WINDOW');
/** E6g: a window the text gave no number for has a catalogue-standard width. */
const STANDARD_WIDTHS = Object.values(WINDOW_SIZES).map((s) => s.w);

const CASES: Case[] = [
  { n: 1, text: '4x5 salon, kuzeyde kapı, güneyde iki pencere', check: (out) => {
    expect(out.draft.kind).toBe('RECT');
    expect(out.draft.body).toMatchObject({ width: 4, depth: 5 });
    expect(wallsOf(out, 'DOOR')).toEqual([0]);
    expect(wallsOf(out, 'WINDOW')).toEqual([2, 2]);
  } },
  { n: 2, text: '3,2 x 3,6 metre yatak odası, tavan 2,6 m, batıda pencere, kapı doğuda köşeye yakın', check: (out) => {
    expect(out.draft.body).toMatchObject({ ceilingHeight: 2.6 });
    expect(wallsOf(out, 'WINDOW')).toEqual([3]);
    expect(wallsOf(out, 'DOOR')).toEqual([1]);
  } },
  { n: 3, text: 'L şeklinde bir oturma odası, 5 m x 4 m, sağ alt köşesinde 2 x 1,5 metrelik girinti var, bir kapı ve iki pencere', check: (out) => {
    expect(out.draft.kind).toBe('POLYGON');
    if (out.draft.kind === 'POLYGON') expect(out.draft.body.floorPolygon).toHaveLength(6);
    expect(wallsOf(out, 'DOOR')).toHaveLength(1);
    expect(wallsOf(out, 'WINDOW')).toHaveLength(2);
  } },
  { n: 4, text: '6x5 ofis, ortasında bir kolon, güneyde kapı, kuzeyde üç pencere', check: (out) => {
    expect(out.draft.body.structures).toHaveLength(1);
    expect(validateStructures(out.document)).toEqual([]);
    expect(wallsOf(out, 'DOOR')).toEqual([2]);
    expect(wallsOf(out, 'WINDOW')).toEqual([0, 0, 0]);
  } },
  { n: 5, text: '400x300 cm mutfak, güneyde kapı, kuzeyde 2 pencere, tavan 250', units: 'cm', check: (out) => {
    expect(out.draft.body).toMatchObject({ width: 4, depth: 3, ceilingHeight: 2.5 });
    expect(wallsOf(out, 'DOOR')).toEqual([2]);
    expect(wallsOf(out, 'WINDOW')).toEqual([0, 0]);
  } },
  // E6g: the three hard-room prompts of the AI-07 E6 run (synthetic text). Window sizes come from the size hint, not 1.20 m.
  { n: 6, text: 'L şeklinde açık plan salon: uzun kol 7 m x 4 m, kısa kol 3,5 m x 3 m (yemek alanı). Tavan 2,8 m. Ortada 40x40 cm taşıyıcı kolon var. Güney duvarında 2 geniş pencere, batıda balkon kapısı, kuzeyde giriş kapısı.', check: (out) => {
    expect(out.draft.kind).toBe('POLYGON');
    const windows = windowsOf(out);
    expect(windows).toHaveLength(2); // both "geniş" windows kept
    expect(new Set(windows.map((o) => o.wallIndex)).size).toBe(1);
    for (const o of windows) expect(o.width).toBeGreaterThanOrEqual(1.4);
  } },
  { n: 7, text: 'Dar ve uzun stüdyo daire: 2,4 m genişlik, 7 m uzunluk, tavan 3,2 m. Kısa duvarlardan birinde giriş kapısı, karşı kısa duvarda büyük pencere. Uzun duvarlardan birinde ikinci küçük pencere.', check: (out) => {
    const widths = windowsOf(out).map((o) => o.width).sort((a, b) => a - b);
    expect(widths).toHaveLength(2);
    for (const w of widths) expect(STANDARD_WIDTHS).toContain(w);
    expect(widths[1]!).toBeGreaterThan(widths[0]!); // "büyük" vs "küçük"
  } },
  { n: 8, text: 'Küçük oda: 2,6 m x 3,2 m, tavan 2,6 m. Kısa duvarın köşesinde içeri açılan kapı, karşı uzun duvarda tek pencere ve pencerenin altında 1 m genişliğinde kalorifer.', check: (out) => {
    const windows = windowsOf(out);
    expect(windows).toHaveLength(1);
    expect(STANDARD_WIDTHS).toContain(windows[0]!.width);
  } },
];

describeLive('live Haiku: five Turkish room drafts', () => {
  const rows: Record<string, string | number>[] = [];
  // Built at run time, not while the suite body is collected: a skipped run (no RUN_AI_LIVE, no env) must not touch the config.
  let live!: ReturnType<typeof rig>;
  beforeAll(() => { live = rig(); });
  let validated = 0;

  it.each(CASES)('prompt $n produces a valid draft the create endpoints accept', async ({ n, text, units, check }) => {
    liveAi();
    const { usage, service } = live;
    const out = await service.draft('live-user', { text, locale: 'tr', ...(units ? { units } : {}) }, new AbortController().signal);
    const ledger = await usage.operationUsage(out.operationId);
    const tokens = ledger.rows.at(-1)!;
    rows.push({
      prompt: n, kind: out.draft.kind, openings: out.draft.body.openings.length,
      windows: windowsOf(out).map((o) => `w${o.wallIndex}:${o.width}x${o.height}`).join(' '), structures: out.draft.body.structures?.length ?? 0,
      assumptions: out.assumptions.length, warnings: out.warnings.length, attempts: ledger.calls,
      input: ledger.inputTokens, output: ledger.outputTokens, cacheRead: ledger.cacheReadTokens, cacheWrite: ledger.cacheWriteTokens,
      stop: usage.rows.filter((r) => r.operationId === out.operationId).at(-1)?.stopReason ?? '-', ms: ledger.durationMs, costUsd: Number(ledger.costMicroUsd) / 1_000_000,
    });
    void tokens;
    expect(await bodyErrors(out.draft)).toEqual([]);
    const stored = await storedByCreate(out.draft);
    expect(stored.floorPolygon).toEqual(out.document.floorPolygon);
    check(out);
    validated += 1;
  });

  it('prints the usage and cost table', () => {
    const { usage } = live;
    rows.sort((a, b) => Number(a.prompt) - Number(b.prompt));
    printTable('room draft usage (per prompt; text and output are never printed)', rows);
    const total = usage.rows.reduce((n, r) => n + Number(r.costMicroUsd ?? 0n), 0) / 1_000_000;
    printTable('room draft run summary', [{
      model: liveConfig().ai.model, drafts: rows.length, validated, providerCalls: usage.rows.length, totalUsd: total,
      avgUsdPerDraft: rows.length ? total / rows.length : 0,
    }]);
    expect(validated).toBe(CASES.length);
  });
});
