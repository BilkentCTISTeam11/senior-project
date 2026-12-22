// S4.5 adjudication driver: turns a frozen case into witness verdicts and the final label (protocol.md section 6). No engine or oracle code is imported;
// the engine and oracle verdicts are DATA recorded in fixtures.json at extraction time.
import { itemDims } from '../../../itemDims';
import type { SyntheticCase } from './synthetic';
import {
  aggregateVerdicts, type FreeSpace, freeSpaceOf, measureSeatFocal, PROTOCOL, witnessCarried, witnessProtectedPoses, witnessProtectedRegions, witnessReachability,
  type V2, type Verdict, type WItem, type WOpening, type WScene,
} from './witnesses';

export type OracleCheck = 'circulation' | 'carried' | 'protectedRegions' | 'protectedPoses' | 'functionalFloor';
export type Label = 'engine-correct' | 'oracle-correct' | 'both-wrong' | 'uncertain' | 'contradictory' | 'both-correct' | 'advisory-only';
export type CheckClass = 'hard' | 'advisory' | 'unclassified';
/** Section 5 of the protocol: functionalFloors finding rules and their class. Any rule not listed is `unclassified` and never forced. */
export const FLOOR_RULE_CLASS: Readonly<Record<string, CheckClass>> = Object.freeze({ 'zones.separation': 'advisory', 'dining.chairFacing': 'advisory', 'dining.chairTucked': 'advisory' });

export interface PoolFixture {
  readonly polygon: readonly V2[]; readonly openings: readonly WOpening[]; readonly seatIds: readonly string[]; readonly deskIds: readonly string[];
  readonly zones: readonly { readonly id: string; readonly polygon: readonly V2[] }[];
  readonly products: Readonly<Record<string, { readonly slug: string; readonly width: number; readonly depth: number; readonly height: number; readonly anchor: string }>>;
  readonly itemMeta: readonly { readonly id: string; readonly y: number; readonly anchor: string; readonly parentItemId: string | null; readonly slotHostId: string | null }[];
  readonly baselinePoses: readonly (readonly [string, string, number, number, number])[];
}
export interface EngineRecord {
  readonly verified: boolean; readonly checks: Readonly<Record<string, string>>;
  readonly circulationKeys: readonly string[] | null; readonly floorKeys: readonly string[] | null; readonly unreachable: readonly string[];
}
export interface Dispute { readonly check: OracleCheck; readonly categories: readonly string[] }
export interface PairCase {
  readonly id: string; readonly origin: 'pair' | 'baseline'; readonly pool: string; readonly fixture: string; readonly kind: string; readonly candidate: string; readonly widthM: number;
  readonly protectedObjectIds: readonly string[]; readonly protectedRegions: readonly (readonly V2[])[]; readonly carriedFixture: readonly { readonly parent: string; readonly child: string }[];
  readonly poses: readonly (readonly [string, string, number, number, number])[];
  readonly engine: EngineRecord; readonly oracle: { readonly eligible: boolean; readonly labels: Readonly<Record<string, boolean>> };
  readonly disputes: readonly Dispute[];
}
export interface FixturesFile {
  readonly version: number; readonly source: Readonly<Record<string, unknown>>;
  readonly pools: Readonly<Record<string, PoolFixture>>; readonly cases: readonly PairCase[]; readonly synthetic: readonly SyntheticCase[];
}

/** Oracle check name -> the engine checks that answer it (S4.4 CHECK_MAP, restated so this module imports nothing). */
export const ENGINE_CHECKS: Readonly<Record<OracleCheck, readonly string[]>> = Object.freeze({
  circulation: ['circulation'], carried: ['carried'], protectedRegions: ['protectedRegions'], protectedPoses: ['protectedPoses'], functionalFloor: ['functionalFloors'],
});
export const CHECK_CLASS: Readonly<Record<string, CheckClass>> = Object.freeze({
  constraints: 'hard', identity: 'hard', inventory: 'hard', sceneEnvelope: 'hard', scope: 'hard', protectedPoses: 'hard', carried: 'hard', protectedRegions: 'hard', dims: 'hard',
  physicalSafety: 'hard', openingAccess: 'hard', mandatory: 'hard', functionalFloors: 'advisory', circulation: 'hard',
});

function itemsOf(pool: PoolFixture, poses: PairCase['poses']): WItem[] {
  const meta = new Map(pool.itemMeta.map((m) => [m.id, m])), catalogue = new Map(Object.entries(pool.products));
  return poses.map(([id, productId, x, z, rot]): WItem => {
    const p = itemDims({ productId } as Parameters<typeof itemDims>[0], catalogue)!, m = meta.get(id);
    return { id, productId, slug: p.slug, x, z, rot, width: p.width, depth: p.depth, height: p.height, y: m?.y ?? 0, anchor: m?.anchor ?? p.anchor, parentItemId: m?.parentItemId ?? null, hostSlotId: m?.slotHostId ?? null };
  });
}
export interface Resolved { readonly scene: WScene; readonly base: readonly WItem[]; readonly cand: readonly WItem[]; readonly widthM: number; readonly regions: readonly (readonly V2[])[]; readonly protectedIds: readonly string[]; readonly carried: readonly { host: string; child: string; trusted: boolean }[] }
export function resolvePair(f: FixturesFile, c: PairCase): Resolved {
  const pool = f.pools[c.pool]!, cand = itemsOf(pool, c.poses), base = itemsOf(pool, pool.baselinePoses);
  const links = base.filter((i) => i.parentItemId || i.hostSlotId).map((i) => ({ host: (i.parentItemId ?? i.hostSlotId)!, child: i.id, trusted: true }));
  return { scene: { room: { polygon: pool.polygon, openings: pool.openings }, items: cand, seatIds: pool.seatIds, deskIds: pool.deskIds, zones: pool.zones }, base, cand, widthM: c.widthM, regions: c.protectedRegions, protectedIds: c.protectedObjectIds,
    // the fixture's own carried pairs have NO provenance (corpus.ts derives them from ids.includes('rug') && ids.includes('coffee')): trusted = false
    carried: [...links, ...c.carriedFixture.map((p) => ({ host: p.parent, child: p.child, trusted: false }))] };
}

export interface DisputeResult {
  readonly check: OracleCheck; readonly categories: readonly string[]; readonly engine: 'pass' | 'fail'; readonly oracle: 'pass' | 'fail';
  readonly truth: Verdict; readonly class: CheckClass; readonly label: Label; readonly reason: string; readonly witness: Record<string, unknown>;
}
export interface CaseResult {
  readonly id: string; readonly origin: string; readonly pool: string; readonly fixture: string; readonly candidate: string; readonly widthM: number; readonly categories: readonly string[];
  readonly engine: { readonly verified: boolean; readonly failedChecks: readonly string[]; readonly circulationFindingsByRule: Readonly<Record<string, number>>; readonly circulationFindingInvolvesSeatOrBedAndDoor: boolean; readonly floorRules: readonly string[] };
  readonly oracle: { readonly eligible: boolean; readonly failedLabels: readonly string[] };
  readonly disputes: readonly DisputeResult[]; readonly label: Label; readonly hardDisputes: number; readonly advisoryDisputes: number;
}

export function labelOf(truth: Verdict, cls: CheckClass, engine: 'pass' | 'fail', oracle: 'pass' | 'fail'): { label: Label; reason: string } {
  if (cls === 'advisory') return { label: 'advisory-only', reason: 'the disputed aspect is ADVISORY (protocol 5): no hard ground truth exists' };
  if (cls === 'unclassified') return { label: 'uncertain', reason: 'the disputed rule is not classified' };
  if (truth === 'uncertain') return { label: 'uncertain', reason: 'the witness band straddles the threshold (+-eps / sliver / raster band)' };
  if (truth === 'contradictory') return { label: 'contradictory', reason: 'the requirements contradict the inventory: neither satisfied nor violated' };
  const t = truth === 'fail' ? 'fail' : 'pass'; // not_applicable = the check cannot be violated = pass
  const e = engine === t, o = oracle === t;
  if (e && o) return { label: 'both-correct', reason: 'engine and oracle agree with the witness' };
  if (e) return { label: 'engine-correct', reason: `witness ${truth}: engine ${engine}, oracle ${oracle}` };
  if (o) return { label: 'oracle-correct', reason: `witness ${truth}: engine ${engine}, oracle ${oracle}` };
  return { label: 'both-wrong', reason: 'neither agrees with the witness' };
}
/** protocol 6.3: contradictory > uncertain > both-wrong (distinct checks wrong on both sides) > single label; advisory-only when no HARD dispute. */
export function caseLabelOf(ds: readonly DisputeResult[]): Label {
  const hard = ds.filter((d) => d.label !== 'advisory-only');
  if (!hard.length) return ds.length ? 'advisory-only' : 'both-correct';
  const ls = new Set(hard.map((d) => d.label));
  if (ls.has('contradictory')) return 'contradictory';
  if (ls.has('uncertain')) return 'uncertain';
  if (ls.has('engine-correct') && ls.has('oracle-correct')) return 'both-wrong';
  for (const l of ['both-wrong', 'engine-correct', 'oracle-correct', 'both-correct'] as const) if (ls.has(l)) return l;
  return 'uncertain';
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;
const sceneKey = (r: Resolved): string => JSON.stringify([r.scene.room, r.scene.items.map((i) => [i.id, i.x, i.z, i.rot, i.width, i.depth, i.height])]);
const spaces = new Map<string, FreeSpace>();
function spaceOf(r: Resolved): FreeSpace {
  const k = sceneKey(r); let s = spaces.get(k);
  if (!s) { if (spaces.size >= 48) spaces.clear(); s = freeSpaceOf(r.scene, k); spaces.set(k, s); }
  return s;
}

export function witnessFor(check: OracleCheck, r: Resolved, c: PairCase | undefined): { truth: Verdict; cls: CheckClass; witness: Record<string, unknown> } {
  switch (check) {
    case 'circulation': {
      const w = witnessReachability(r.scene, r.widthM, spaceOf(r));
      // route id -> [class, kind, verdict, widthLoM, widthHiM, refined?, pinch?]: the proven band of the maximum passable width (L6 reads these)
      const routes = Object.fromEntries(w.routes.map((x) => [x.id, [x.klass, x.kind, x.verdict, x.widthLoM, x.widthHiM, ...(x.refined ? [1] : [0]), ...(x.pinch && x.verdict !== 'pass' ? [x.pinch] : [])]]));
      return { truth: w.hardVerdict, cls: 'hard', witness: { hardVerdict: w.hardVerdict, advisoryVerdict: w.advisoryVerdict, hardAnyDoorVerdict: w.hardAnyDoorVerdict, doorComparison: w.doorComparison, routes } };
    }
    case 'carried': {
      const w = witnessCarried(r.base, r.cand, r.carried);
      return { truth: w.verdict, cls: 'hard', witness: { rows: w.rows, sensitivityIfFixturePairWereTrusted: witnessCarried(r.base, r.cand, r.carried.map((p) => ({ ...p, trusted: true }))).verdict } };
    }
    case 'protectedRegions': {
      const poses = witnessProtectedPoses(r.base, r.cand, r.protectedIds);
      const unmoved = new Set(poses.rows.filter((x) => x.verdict !== 'fail').map((x) => x.id));
      const w = witnessProtectedRegions(r.cand, r.regions, unmoved);
      return { truth: w.verdict, cls: 'hard', witness: { rows: w.rows.filter((x) => x.verdict !== 'pass' || x.penetrationM > -0.005), unmovedProtected: [...unmoved].sort() } };
    }
    case 'protectedPoses': {
      const w = witnessProtectedPoses(r.base, r.cand, r.protectedIds);
      return { truth: w.verdict, cls: 'hard', witness: { rows: w.rows.filter((x) => x.verdict !== 'pass').map((x) => ({ ...x, cornerShiftM: round(x.cornerShiftM) })) } };
    }
    case 'functionalFloor': {
      const rules = [...new Set((c?.engine.floorKeys ?? []).map((k) => k.split('|')[0]!))].sort();
      const classes = rules.map((x) => FLOOR_RULE_CLASS[x] ?? 'unclassified');
      const cls: CheckClass = !rules.length ? 'unclassified' : classes.every((x) => x === 'advisory') ? 'advisory' : classes.includes('unclassified') ? 'unclassified' : 'hard';
      return { truth: 'not_applicable', cls, witness: { rules, seatToTv: measureSeatFocal(r.cand, r.scene.seatIds, 'tv') } };
    }
  }
}

export function adjudicatePair(f: FixturesFile, c: PairCase): CaseResult {
  const r = resolvePair(f, c);
  const byRule: Record<string, number> = {};
  for (const k of c.engine.circulationKeys ?? []) byRule[k.split('|')[0]!] = (byRule[k.split('|')[0]!] ?? 0) + 1;
  const seatOrBed = new Set([...r.scene.seatIds, ...r.scene.items.filter((i) => i.slug === 'yatak').map((i) => i.id)]);
  const involves = (c.engine.circulationKeys ?? []).some((k) => { const [rule, , items, openings] = k.split('|'); return rule === 'route:connection' && (openings ?? '').split(',').includes('door') && (items ?? '').split(',').some((i) => seatOrBed.has(i)); });
  const disputes = c.disputes.map((d): DisputeResult => {
    const mapped = ENGINE_CHECKS[d.check].map((id) => c.engine.checks[id]);
    const engine: 'pass' | 'fail' = mapped.every((o) => o === 'pass') ? 'pass' : 'fail', oracle: 'pass' | 'fail' = c.oracle.labels[d.check] ? 'pass' : 'fail';
    const { truth, cls, witness } = witnessFor(d.check, r, c);
    const { label, reason } = labelOf(truth, cls, engine, oracle);
    return { check: d.check, categories: [...d.categories].sort(), engine, oracle, truth, class: cls, label, reason, witness };
  });
  return {
    id: c.id, origin: c.origin, pool: c.pool, fixture: c.fixture, candidate: c.candidate, widthM: c.widthM, categories: [...new Set(c.disputes.flatMap((d) => d.categories))].sort(),
    engine: { verified: c.engine.verified, failedChecks: Object.entries(c.engine.checks).filter(([, v]) => v !== 'pass').map(([k]) => k).sort(), circulationFindingsByRule: byRule, circulationFindingInvolvesSeatOrBedAndDoor: involves,
      floorRules: [...new Set((c.engine.floorKeys ?? []).map((k) => k.split('|')[0]!))].sort() },
    oracle: { eligible: c.oracle.eligible, failedLabels: Object.entries(c.oracle.labels).filter(([, v]) => !v).map(([k]) => k).sort() },
    disputes, label: caseLabelOf(disputes), hardDisputes: disputes.filter((d) => d.label !== 'advisory-only').length, advisoryDisputes: disputes.filter((d) => d.label === 'advisory-only').length,
  };
}

// ---- synthetic -------------------------------------------------------------------------------------------------------------------------
export function runSynthetic(c: SyntheticCase): Record<string, Verdict> {
  const out: Record<string, Verdict> = {};
  const scene: WScene = { room: c.room, items: c.candItems, seatIds: c.seatIds, deskIds: [], zones: [] };
  if (c.question === 'a' || c.question === 'b') {
    const w = witnessReachability(scene, c.widthM);
    out.reachability = w.hardVerdict;
    if ('hardAnyDoor' in c.expected) out.hardAnyDoor = w.hardAnyDoorVerdict;
    if ('entry' in c.expected) { const d = w.doorComparison[0]!; out.entry = d.entry; out.stripAny = d.stripAny; out.sample = d.sample; }
  }
  const poses = witnessProtectedPoses(c.baseItems, c.candItems, c.protectedObjectIds);
  const unmoved = new Set(poses.rows.filter((x) => x.verdict !== 'fail').map((x) => x.id));
  if (c.question === 'c' || c.question === 'd') out.regions = witnessProtectedRegions(c.candItems, c.protectedRegions, unmoved).verdict;
  if ('poses' in c.expected) out.poses = poses.verdict;
  if (c.question === 'e') out.carried = witnessCarried(c.baseItems, c.candItems, c.carriedPairs).verdict;
  return out;
}

export interface SyntheticResult { readonly id: string; readonly question: string; readonly expected: Readonly<Record<string, Verdict>>; readonly got: Readonly<Record<string, Verdict>>; readonly match: boolean }
export function adjudicateSynthetic(c: SyntheticCase): SyntheticResult {
  const got = runSynthetic(c);
  return { id: c.id, question: c.question, expected: c.expected, got, match: Object.entries(c.expected).every(([k, v]) => got[k] === v) };
}

// ---- deterministic JSON ----------------------------------------------------------------------------------------------------------------
export function stableStringify(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : String(v);
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(norm(value), null, 1) + '\n';
}
export { aggregateVerdicts, PROTOCOL };
