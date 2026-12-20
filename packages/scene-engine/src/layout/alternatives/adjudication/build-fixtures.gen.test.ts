// S4.5 adjudication: builds the FROZEN case list `fixtures.json` from the extraction (opt-in: RENODA_S4_5_BUILD=1, input /tmp/renoda-s4-5/adj-extract.json).
// Selection rules are fixed here, before any witness has run on the real cases:
//   i   all 46 pairs of the S4.4 round-2 `unsafe` list (engine verified, oracle ineligible); disputes = the oracle-failed checks (47 in all)
//   ii  the 30 baseline-retention fixtures (final Phase C: expected baseline-retained, engine no-satisfactory-alternative); dispute = circulation, ALWAYS adjudicated
//   iii a deterministic stratified sample of 60 of the 705 circulation pairs (engine fail, oracle pass); strata = pool x required width x {approach, route-only}
//   iv  all 30 protectedRegions, 4 protectedPoses and 32 functionalFloor pairs (engine fail, oracle pass)
//   v   the synthetic cases of synthetic.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Dispute, FixturesFile, OracleCheck, PairCase, PoolFixture } from './adjudicate';
import { stableStringify } from './adjudicate';
import { syntheticCases } from './synthetic';

const ENABLED = process.env.RENODA_S4_5_BUILD === '1';
const SEED = 'renoda-s4.5-adjudication-iii-v1';
const SAMPLE = 60;
const dir = new URL('.', import.meta.url).pathname;
const ENGINE: Record<OracleCheck, string> = { circulation: 'circulation', carried: 'carried', protectedRegions: 'protectedRegions', protectedPoses: 'protectedPoses', functionalFloor: 'functionalFloors' };

function mulberry32(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function hashSeed(s: string): number { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

type ExtractProduct = { categorySlug: string; width: number; depth: number; height: number; anchor: unknown };
type ExtractItemMeta = { id: string; y: number; anchor: unknown; parentItemId?: string | null; slot?: { hostItemId?: string } | null };
type ExtractPool = Pick<PoolFixture, 'openings' | 'seatIds' | 'deskIds'> & { floorPolygon: PoolFixture['polygon']; zones: { id: string; polygon: PoolFixture['zones'][number]['polygon'] }[]; products: Record<string, ExtractProduct>; itemMeta: ExtractItemMeta[] };
type ExtractFixture = { id: string; requiredCirculationWidth: number; [k: string]: unknown };
type ExtractPair = { pool: string; fixture: string; kind: string; id: string; isBaseline: boolean; verified: boolean; oracleEligible: boolean; labels: Record<string, boolean>; checks: Record<string, string>; evidence: { circulationKeys?: string[] }; poses: PoolFixture['baselinePoses'] };

describe.skipIf(!ENABLED)('S4.5 fixture build (opt-in)', () => {
  it('writes fixtures.json', () => {
    const x = JSON.parse(readFileSync(process.env.RENODA_S4_5_EXTRACT_OUT ?? '/tmp/renoda-s4-5/adj-extract.json', 'utf8')) as { pools: Record<string, ExtractPool>; fixtures: ExtractFixture[]; pairs: ExtractPair[] };
    const round2 = JSON.parse(readFileSync(`${dir}s44-original/s44-phaseC-round2.json`, 'utf8')), final = JSON.parse(readFileSync(`${dir}s44-original/s44-final-phaseC.json`, 'utf8'));
    const fx = new Map(x.fixtures.map((f) => [f.id as string, f]));
    const pairKey = (p: ExtractPair): string => `${p.fixture}|${p.id}`;
    const byKey = new Map(x.pairs.map((p) => [pairKey(p), p]));
    const engineOk = (p: ExtractPair, c: OracleCheck): boolean => p.checks[ENGINE[c]] === 'pass';
    const disputes = new Map<string, Map<OracleCheck, Set<string>>>();
    const add = (p: ExtractPair, check: OracleCheck, cat: string): void => { const k = pairKey(p); const m = disputes.get(k) ?? new Map(); const s = m.get(check) ?? new Set(); s.add(cat); m.set(check, s); disputes.set(k, m); };
    // ---- i
    const unsafe = round2.unsafe as { pool: string; fixture: string; id: string; oracleFailed: string[] }[];
    let iDisputes = 0;
    for (const u of unsafe) {
      const p = x.pairs.find((q) => q.pool === u.pool && q.kind === u.fixture && q.id === u.id)!;
      expect(p.verified && !p.oracleEligible).toBe(true);
      for (const c of u.oracleFailed) { add(p, c as OracleCheck, 'i-46'); iDisputes++; }
    }
    expect(unsafe.length).toBe(46); expect(iDisputes).toBe(47);
    // ---- ii
    const baseRows = (final.baselineRows as { fixture: string; expected: string; wb: string; baselineFailedChecks: string[]; baselineOracleEligible: boolean }[]).filter((r) => r.expected === 'baseline-retained' && r.wb === 'no-satisfactory-alternative');
    expect(baseRows.length).toBe(30);
    for (const r of baseRows) { const p = x.pairs.find((q) => q.fixture === r.fixture && q.isBaseline)!; expect(engineOk(p, 'circulation')).toBe(false); add(p, 'circulation', 'ii-baseline30'); }
    // ---- iii: stratified deterministic sample
    const c705 = x.pairs.filter((p) => p.labels.circulation && !engineOk(p, 'circulation'));
    expect(c705.length).toBe(705);
    const width = (p: ExtractPair): number => fx.get(p.fixture)!.requiredCirculationWidth;
    const family = (p: ExtractPair): string => (p.evidence.circulationKeys ?? []).some((k: string) => k.startsWith('opening:approach')) ? 'approach' : 'route';
    const strata = new Map<string, ExtractPair[]>();
    for (const p of [...c705].sort((a, b) => (pairKey(a) < pairKey(b) ? -1 : 1))) { const k = `${p.pool}|${width(p)}|${family(p)}`; strata.set(k, [...(strata.get(k) ?? []), p]); }
    const keys = [...strata.keys()].sort(), rnd = mulberry32(hashSeed(SEED));
    const quota = new Map(keys.map((k) => [k, 1]));
    // one per stratum, the remaining slots to the largest strata (ties by key)
    for (const k of [...keys].sort((a, b) => strata.get(b)!.length - strata.get(a)!.length || (a < b ? -1 : 1)).slice(0, SAMPLE - keys.length)) quota.set(k, Math.min(2, strata.get(k)!.length));
    let picked = 0;
    for (const k of keys) {
      const pool = [...strata.get(k)!]; for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j]!, pool[i]!]; }
      for (const p of pool.slice(0, quota.get(k)!)) { add(p, 'circulation', 'iii-circ705-sample'); picked++; }
    }
    expect(picked).toBe(SAMPLE);
    // ---- iv
    const iv: [OracleCheck, string, number][] = [['protectedRegions', 'iv-protectedRegions30', 30], ['protectedPoses', 'iv-protectedPoses4', 4], ['functionalFloor', 'iv-functionalFloor32', 32]];
    for (const [check, cat, n] of iv) { const ps = x.pairs.filter((p) => p.labels[check] && !engineOk(p, check)); expect(ps.length).toBe(n); for (const p of ps) add(p, check, cat); }
    // ---- cases
    const pools: Record<string, PoolFixture> = {};
    for (const [id, p] of Object.entries(x.pools)) {
      const base = x.pairs.find((q) => q.pool === id && q.isBaseline)!;
      pools[id] = { polygon: p.floorPolygon, openings: p.openings, seatIds: p.seatIds, deskIds: p.deskIds, zones: p.zones.map((z: { id: string; polygon: PoolFixture['zones'][number]['polygon'] }) => ({ id: z.id, polygon: z.polygon })),
        products: Object.fromEntries(Object.entries(p.products as Record<string, ExtractProduct>).map(([k, v]) => [k, { slug: v.categorySlug, width: v.width, depth: v.depth, height: v.height, anchor: v.anchor }])),
        itemMeta: p.itemMeta.map((m: ExtractItemMeta) => ({ id: m.id, y: m.y, anchor: m.anchor, parentItemId: m.parentItemId, slotHostId: m.slot?.hostItemId ?? null })), baselinePoses: base.poses };
    }
    const cases: PairCase[] = [...disputes.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, m]): PairCase => {
      const p = byKey.get(k)!, f = fx.get(p.fixture)!;
      const ds: Dispute[] = [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([check, cats]) => ({ check, categories: [...cats].sort() }));
      return { id: k, origin: p.isBaseline && ds.some((d) => d.categories.includes('ii-baseline30')) ? 'baseline' : 'pair', pool: p.pool, fixture: p.fixture, kind: p.kind, candidate: p.id, widthM: f.requiredCirculationWidth,
        protectedObjectIds: f.protectedObjectIds, protectedRegions: f.protectedRegions, carriedFixture: f.carried, poses: p.poses,
        engine: { verified: p.verified, checks: p.checks, circulationKeys: p.evidence.circulationKeys, floorKeys: p.evidence.floorKeys, unreachable: p.evidence.unreachable },
        oracle: { eligible: p.oracleEligible, labels: p.labels }, disputes: ds };
    });
    const file: FixturesFile = { version: 1, source: { seed: SEED, sample: SAMPLE, strata: keys.length, extractedPairs: x.pairs.length, note: 'engine/oracle fields are the S4.4 verifier (round-2 mapping, absolute mode) and the frozen oracle as re-run at HEAD dc950f5d9; reproduction gate in adjudication.test.ts' },
      pools, cases, synthetic: syntheticCases() };
    writeFileSync(`${dir}fixtures.json`, stableStringify(file));
    console.log(`S4.5 FIXTURES ${cases.length} pair cases, ${syntheticCases().length} synthetic, strata ${keys.length}`);
  }, 120_000);
});
