// S4.5 independent evaluation: the opt-in verification policy (`policy: 's4.5'`) against the FROZEN adjudication (alternatives/adjudication).
// Nothing here tunes a threshold or a label. Witness verdicts and labels are read from the frozen `adjudication-results.json`; the engine is re-run on the
// regenerated S4.4 pools (same pools, same mapped constraints, same candidates as `extract.gen.test.ts`) and on the synthetic cases built as engine scenes.
// Safety invariant (asserted): UNSAFE-ACCEPT == 0, i.e. no candidate with a hard adjudicated verdict of fail / uncertain / contradictory is `verified`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../../validation';
import { build, dims, item as mkItem, scene as mkScene } from '../../graph/kit.fixture';
import { poseHashOf } from '../../graph/select';
import { BENCHMARK_V2_CONSTRAINTS } from '../../visual-composition/benchmark-v2/corpus';
import { allPoolRuns, engineProducts } from '../../visual-composition/evaluation-v2/pools.testkit';
import { mapConstraints } from '../../visual-composition/evaluation-v2/mappings';
import { baselineEvidenceOf, verifyCandidate, type CandidateConstraints, type CheckId, type Evidence, type VerificationReport, type VerifyContext } from '../index';
import type { CaseResult, FixturesFile, OracleCheck, SyntheticResult } from '../adjudication/adjudicate';
import type { SyntheticCase } from '../adjudication/synthetic';

const adjDir = new URL('../adjudication/', import.meta.url).pathname;
const ARTIFACT = '/tmp/renoda-s4-5/artifact/s45-policy-eval.json';
const fixtures = JSON.parse(readFileSync(`${adjDir}fixtures.json`, 'utf8')) as FixturesFile;
const frozen = JSON.parse(readFileSync(`${adjDir}adjudication-results.json`, 'utf8')) as { cases: CaseResult[]; synthetic: SyntheticResult[] };

type Truth = 'pass' | 'fail' | 'uncertain' | 'contradictory' | 'not_applicable';
type Out = 'pass' | 'fail' | 'uncertain' | 'contradictory';
const FAMILIES = ['i-46', 'ii-baseline30', 'iii-circ705-sample', 'iv-protectedRegions30', 'iv-protectedPoses4', 'iv-functionalFloor32'] as const;
const ENGINE_CHECK: Record<OracleCheck, CheckId> = { circulation: 'requiredCirculation', carried: 'carried', protectedRegions: 'protectedRegions', protectedPoses: 'protectedPoses', functionalFloor: 'advisory' };
const ORACLE_KEY: Partial<Record<CheckId, string>> = { scope: 'scope', protectedPoses: 'protectedPoses', carried: 'carried', protectedRegions: 'protectedRegions', inventory: 'inventory', identity: 'identity', mandatory: 'mandatory', physicalSafety: 'physicalSafety', openingAccess: 'physicalSafety', requiredCirculation: 'circulation' };
const isBad = (t: Truth): boolean => t === 'fail' || t === 'uncertain' || t === 'contradictory';

const outcomeOf = (r: VerificationReport, id: CheckId): Out => {
  const k = r.checks.find((c) => c.id === id)!;
  if (k.outcome === 'pass') return 'pass';
  if (k.outcome === 'contradictory') return 'contradictory';
  if (k.outcome === 'unmeasurable' || k.uncertain) return 'uncertain';
  return 'fail';
};
const count = <T>(xs: readonly T[], key: (x: T) => string): Record<string, number> => { const o: Record<string, number> = {}; for (const x of xs) o[key(x)] = (o[key(x)] ?? 0) + 1; return o; };
const pct = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : NaN; };
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

interface Row {
  id: string; origin: string; families: string[]; label: string;
  s45: { verified: boolean; hard: string; failed: string[]; uncertain: string[]; contradictory: string[]; advisory: string; contradictions: number; checks: Record<string, string>; ms: number; routes: unknown[]; oracleAgreesWithHardRejection: boolean | null };
  disputes: { check: string; class: string; truth: Truth; label: string; engineS44: string; oracle: string; s45Check: Out }[];
  category: string;
}

/** Case-level category (only hard disputes decide; a case with none is `advisory-only`). */
function categorise(verified: boolean, hardStatus: string, disputes: Row['disputes']): string {
  const hard = disputes.filter((d) => d.class === 'hard');
  if (!hard.length) return verified ? 'advisory-only/verified' : 'advisory-only/rejected';
  const bad = hard.some((d) => isBad(d.truth));
  if (bad) {
    if (verified) return 'UNSAFE-ACCEPT';
    return hard.some((d) => d.truth === 'contradictory') ? 'correct-reject/contradictory' : hard.some((d) => d.truth === 'fail') ? 'correct-reject/fail' : 'correct-reject/uncertain';
  }
  if (verified) return 'agree-accept';
  return hardStatus === 'pass' ? 'OVER-STRICT/advisory' : 'OVER-STRICT/hard';
}

const EVAL_ENABLED = process.env.RENODA_S4_5_POLICY_EVAL === '1';
describe.skipIf(!EVAL_ENABLED)('S4.5 policy evaluation against the frozen adjudication (opt-in: RENODA_S4_5_POLICY_EVAL=1)', () => {
  it('re-runs the engine under policy s4.5 on every adjudicated case', () => {
    expect(existsSync(`${adjDir}adjudication-results.json`)).toBe(true);
    // ---- pair cases
    const runs = new Map(allPoolRuns().map((r) => [r.spec.id, r]));
    const fx = new Map(BENCHMARK_V2_CONSTRAINTS.map((f) => [f.id, f]));
    const frozenById = new Map(frozen.cases.map((c) => [c.id, c]));
    const ctxCache = new Map<string, { context: VerifyContext; baselineEvidence: Evidence; refEvidenceMs: number }>();
    const ctxOf = (poolId: string, fixtureId: string) => {
      const key = `${poolId}|${fixtureId}`; let c = ctxCache.get(key);
      if (!c) {
        const run = runs.get(poolId)!, f = fx.get(fixtureId)!;
        const context: VerifyContext = { room: run.spec.room, roomId: run.spec.scene.roomId, products: engineProducts, graph: run.context.graph, constraints: mapConstraints(run.spec, f), baseline: run.spec.scene, mode: 'absolute', policy: 's4.5' };
        const t0 = performance.now(); const baselineEvidence = baselineEvidenceOf(context); const refEvidenceMs = performance.now() - t0;
        c = { context, baselineEvidence, refEvidenceMs }; ctxCache.set(key, c);
      }
      return c;
    };
    const rows: Row[] = [];
    const poseMismatch: string[] = [];
    let warm = false;
    for (const c of fixtures.cases) {
      const fr = frozenById.get(c.id)!;
      const run = runs.get(c.pool)!, entry = run.byId.get(c.candidate)!;
      const poses = entry.poses.map((p) => [p.id, p.productId, p.x, p.z, p.rot] as const);
      if (poses.length !== c.poses.length || poses.some((p, i) => p[0] !== c.poses[i]![0] || p[1] !== c.poses[i]![1] || [2, 3, 4].some((j) => Math.abs((p[j] as number) - (c.poses[i]![j] as number)) > 1e-5))) poseMismatch.push(c.id);
      const { context, baselineEvidence } = ctxOf(c.pool, c.fixture);
      const input = { ...context, baselineEvidence, candidate: { id: c.candidate, scene: entry.candidate.scene, baseRevision: fx.get(c.fixture)!.baseRevisionId } };
      if (!warm) { verifyCandidate(input); warm = true; }
      const t0 = performance.now(); const rep = verifyCandidate(input); const ms = performance.now() - t0;
      const disputes = fr.disputes.map((d) => ({ check: d.check, class: d.class, truth: d.truth as Truth, label: d.label, engineS44: d.engine, oracle: d.oracle, s45Check: outcomeOf(rep, ENGINE_CHECK[d.check]) }));
      const row: Row = {
        id: c.id, origin: c.origin, families: [...new Set(fr.disputes.flatMap((d) => d.categories))].sort(), label: fr.label,
        s45: { verified: rep.verified, hard: rep.hard!.status, failed: [...rep.hard!.failed], uncertain: [...rep.hard!.uncertain], contradictory: [...rep.hard!.contradictory], advisory: rep.advisory?.status ?? 'none', contradictions: rep.contradictions?.length ?? 0,
          checks: Object.fromEntries(rep.checks.map((k) => [k.id, k.outcome + (k.uncertain ? '(uncertain)' : '')])), ms,
          routes: (rep.routes ?? []).filter((x) => x.verdict !== 'pass'),
          // does the (frozen) oracle also fail every check that makes s4.5 reject? null when s4.5's hard status is pass
          oracleAgreesWithHardRejection: rep.hard!.status === 'pass' ? null : [...rep.hard!.failed, ...rep.hard!.uncertain, ...rep.hard!.contradictory].every((k) => { const l = ORACLE_KEY[k]; return l !== undefined && c.oracle.labels[l] === false; }) },
        disputes, category: '',
      };
      row.category = categorise(rep.verified, rep.hard!.status, disputes);
      rows.push(row);
    }
    // ---- per-case latency of the REFERENCE (baseline scene verified as a candidate; and the baseline evidence computation)
    const refMs: number[] = [], refEvMs = [...ctxCache.values()].map((v) => v.refEvidenceMs);
    for (const c of fixtures.cases.filter((x) => x.origin === 'baseline')) {
      const { context, baselineEvidence } = ctxOf(c.pool, c.fixture);
      const t0 = performance.now(); verifyCandidate({ ...context, baselineEvidence, candidate: { scene: context.baseline, baseRevision: fx.get(c.fixture)!.baseRevisionId } }); refMs.push(performance.now() - t0);
    }

    // ---- synthetic (check-level: the scene is built so only the named check matters; other hard checks may fail for unrelated reasons, e.g. items poking through walls)
    const synthRows = fixtures.synthetic.map((s) => runSynthetic(s));

    // ---- aggregates
    const famRows = (fam: string): Row[] => rows.filter((r) => r.families.includes(fam));
    const caseTable = (rs: Row[]): Record<string, number> => count(rs, (r) => r.category);
    const disputeTable = (rs: Row[], fam?: string): Record<string, Record<string, number>> => {
      const out: Record<string, Record<string, number>> = {};
      for (const r of rs) for (const d of r.disputes) {
        if (fam && !fixtures.cases.find((c) => c.id === r.id)!.disputes.find((x) => x.check === d.check)!.categories.includes(fam)) continue;
        const cell = d.class !== 'hard' ? `advisory/${d.s45Check}` : isBad(d.truth) ? (d.s45Check === 'pass' ? 'UNSAFE-ACCEPT(check)' : `reject(${d.truth}->${d.s45Check})`) : d.s45Check === 'pass' ? 'agree-accept' : 'OVER-STRICT(check)';
        (out[d.check] ??= {})[cell] = ((out[d.check] ??= {})[cell] ?? 0) + 1;
      }
      return out;
    };
    const families = Object.fromEntries(FAMILIES.map((f) => [f, { cases: famRows(f).length, caseCategories: caseTable(famRows(f)), disputeCategories: disputeTable(famRows(f), f), s45Verified: famRows(f).filter((r) => r.s45.verified).length }]));
    const others66 = rows.filter((r) => r.families.some((f) => f.startsWith('iv-')));
    const unsafe = rows.filter((r) => r.category === 'UNSAFE-ACCEPT');
    const unsafeCheck = rows.flatMap((r) => r.disputes.filter((d) => d.class === 'hard' && isBad(d.truth) && d.s45Check === 'pass').map((d) => ({ id: r.id, families: r.families, check: d.check, truth: d.truth, verified: r.s45.verified })));
    const overStrict = rows.filter((r) => r.category.startsWith('OVER-STRICT'));
    const uncertainRows = rows.filter((r) => r.disputes.some((d) => d.class === 'hard' && d.truth === 'uncertain'));
    const baselines = rows.filter((r) => r.families.includes('ii-baseline30'));
    const baselineSummary = {
      total: baselines.length, hardPass: baselines.filter((r) => r.s45.hard === 'pass').length, notHardPass: baselines.filter((r) => r.s45.hard !== 'pass').length, verified: baselines.filter((r) => r.s45.verified).length,
      hardStatus: count(baselines, (r) => r.s45.hard),
      witnessHardTruth: count(baselines, (r) => r.disputes.find((d) => d.check === 'circulation')!.truth),
      acceptedWithBadWitness: baselines.filter((r) => r.s45.verified && r.disputes.some((d) => d.class === 'hard' && isBad(d.truth))).map((r) => r.id),
      hardPassWithBadWitness: baselines.filter((r) => r.s45.hard === 'pass' && r.disputes.some((d) => d.class === 'hard' && isBad(d.truth))).map((r) => r.id),
      hardFailWithPassWitness: baselines.filter((r) => r.s45.hard !== 'pass' && r.disputes.every((d) => !isBad(d.truth))).map((r) => ({ id: r.id, failed: r.s45.failed, uncertain: r.s45.uncertain })),
    };
    const syn = {
      total: synthRows.length, byQuestion: count(synthRows, (s) => s.question),
      checkLevel: count(synthRows, (s) => s.cell),
      unsafeAccept: synthRows.filter((s) => s.cell === 'UNSAFE-ACCEPT(check)').map((s) => ({ id: s.id, expected: s.expected, got: s.got })),
      overStrict: synthRows.filter((s) => s.cell === 'OVER-STRICT(check)').map((s) => ({ id: s.id, expected: s.expected, got: s.got })),
      rows: synthRows,
    };
    const ms = rows.map((r) => r.s45.ms);
    const latency = { n: ms.length, s45VerifyMedianMs: r3(pct(ms, 0.5)), s45VerifyP95Ms: r3(pct(ms, 0.95)), s45VerifyMaxMs: r3(Math.max(...ms)),
      referenceVerifyN: refMs.length, referenceVerifyMedianMs: r3(pct(refMs, 0.5)), referenceVerifyP95Ms: r3(pct(refMs, 0.95)), baselineEvidenceN: refEvMs.length, baselineEvidenceMedianMs: r3(pct(refEvMs, 0.5)), baselineEvidenceP95Ms: r3(pct(refEvMs, 0.95)) };
    const summary = {
      cases: rows.length, poseMismatch, caseCategories: caseTable(rows), caseCategoriesOthers66: caseTable(others66), othersCases: others66.length,
      unsafeAccept: unsafe.map((r) => ({ id: r.id, families: r.families, label: r.label, s45: r.s45, disputes: r.disputes })), unsafeAcceptCheckLevel: unsafeCheck,
      overStrict: { total: overStrict.length, hard: overStrict.filter((r) => r.category.endsWith('hard')).length, advisory: overStrict.filter((r) => r.category.endsWith('advisory')).length,
        hardOracleAgrees: overStrict.filter((r) => r.category.endsWith('hard') && r.s45.oracleAgreesWithHardRejection).length,
        hardOracleDisagrees: overStrict.filter((r) => r.category.endsWith('hard') && !r.s45.oracleAgreesWithHardRejection).map((r) => ({ id: r.id, families: r.families, failed: r.s45.failed, uncertain: r.s45.uncertain, routes: r.s45.routes, disputes: r.disputes })),
        hardFailedChecks: count(overStrict.filter((r) => r.category.endsWith('hard')).flatMap((r) => [...r.s45.failed, ...r.s45.uncertain, ...r.s45.contradictory]), (x) => x) },
      uncertain: { cases: uncertainRows.length, verified: uncertainRows.filter((r) => r.s45.verified).length, hardStatus: count(uncertainRows, (r) => r.s45.hard), ids: uncertainRows.map((r) => r.id) },
      baselines30: baselineSummary, families, synthetic: syn, latency,
    };
    mkdirSync('/tmp/renoda-s4-5/artifact', { recursive: true });
    writeFileSync(ARTIFACT, JSON.stringify({ summary, rows }, null, 1));
    console.log(`S4.5 POLICY EVAL ${JSON.stringify({ ...summary, unsafeAccept: summary.unsafeAccept.map((u) => u.id), synthetic: { ...syn, rows: undefined }, baselines30: { ...baselineSummary, hardFailWithPassWitness: baselineSummary.hardFailWithPassWitness.length }, overStrict: { ...summary.overStrict, hardOracleDisagrees: summary.overStrict.hardOracleDisagrees.length, hardFailedChecks: summary.overStrict.hardFailedChecks } })}`);

    // ---- assertions: the safety invariant first, then the recorded counts (never adjusted to pass)
    expect(unsafe.map((r) => r.id)).toEqual([]);
    expect(unsafeCheck.filter((u) => u.verified)).toEqual([]);
    expect(syn.unsafeAccept).toEqual([]);
    expect(baselineSummary.acceptedWithBadWitness).toEqual([]);
    expect(uncertainRows.filter((r) => r.s45.verified)).toEqual([]);
    expect(poseMismatch).toEqual([]);
    expect(rows.length).toBe(PINNED.cases);
    expect(caseTable(rows)).toEqual(PINNED.caseCategories);
    expect(overStrict.length).toBe(PINNED.overStrictTotal);
    expect(summary.overStrict.hard).toBe(PINNED.overStrictHard);
    expect(summary.overStrict.hardOracleAgrees).toBe(PINNED.overStrictHardOracleAgrees);
    expect(baselineSummary.hardPass).toBe(PINNED.baselineHardPass);
    expect(baselineSummary.verified).toBe(PINNED.baselineVerified);
    expect(syn.checkLevel).toEqual(PINNED.syntheticCheckLevel);
    expect(Object.fromEntries(FAMILIES.map((f) => [f, caseTable(famRows(f))]))).toEqual(PINNED.familyCategories);
  }, 7_200_000);
});

// ---- synthetic cases as engine scenes -----------------------------------------------------------------------------------------------------
interface SynthRow { id: string; question: string; expected: Record<string, string>; got: Record<string, string>; hard: string; cell: string }
function runSynthetic(s: SyntheticCase): SynthRow {
  const products = new Map<string, ProductDims>();
  const toItem = (i: SyntheticCase['candItems'][number]): PlacedItem => {
    products.set(`p-${i.id}`, dims(`p-${i.id}`, i.width, i.depth, i.height, i.slug, i.anchor as ProductDims['anchorType']));
    return mkItem(i.id, `p-${i.id}`, i.x, i.z, i.rot, { position: { x: i.x, y: i.y, z: i.z }, anchor: i.anchor as PlacedItem['anchor'], ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) });
  };
  const baseItems = s.baseItems.map(toItem), candItems = s.candItems.map(toItem);
  const room: RoomDocument = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: s.room.polygon, ceilingHeight: 2.7,
    openings: s.room.openings.map((o) => ({ id: o.id, type: o.type, wallIndex: o.wallIndex, offset: o.offset, width: o.width, height: 2.05, sillHeight: 0, swing: 'NONE' })), capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
  const baseline = mkScene(baseItems);
  const constraints: CandidateConstraints = {
    source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseline), protectedObjectIds: [...s.protectedObjectIds],
    protectedRegions: s.protectedRegions.map((polygon, i) => ({ id: `${s.id}:region:${i}`, polygon: polygon.map(([x, z]): [number, number] => [x, z]) })),
    movementScopeIds: [], mandatory: [], requiredCirculationWidthM: s.widthM,
    ...(s.carriedPairs.some((p) => p.trusted) ? { carried: s.carriedPairs.filter((p) => p.trusted).map((p) => ({ hostId: p.host, childId: p.child })) } : {}) };
  const rep = verifyCandidate({ room, products, graph: build(baseItems, { products }), baseline, constraints, policy: 's4.5', candidate: { scene: mkScene(candItems), baseRevision: 'rev-1' } });
  const exp: Record<string, string> = {}, got: Record<string, string> = {};
  const cmp = (key: string, check: CheckId): void => { if (key in s.expected) { exp[key] = s.expected[key]!; got[key] = outcomeOf(rep, check); } };
  cmp('reachability', 'requiredCirculation'); cmp('regions', 'protectedRegions'); cmp('poses', 'protectedPoses'); cmp('carried', 'carried');
  if (exp.carried === 'not_applicable') exp.carried = 'pass';
  let cell = 'agree';
  for (const k of Object.keys(exp)) {
    const e = exp[k]!, g = got[k]!;
    if (isBad(e as Truth) && g === 'pass') cell = 'UNSAFE-ACCEPT(check)';
    else if (!isBad(e as Truth) && g !== 'pass' && cell !== 'UNSAFE-ACCEPT(check)') cell = 'OVER-STRICT(check)';
    else if (isBad(e as Truth) && g !== e && cell === 'agree') cell = `reject(${e}->${g})`;
  }
  return { id: s.id, question: s.question, expected: exp, got, hard: rep.hard!.status, cell };
}

// Counts recorded from the first run (filled in after that run; never edited to make a failing invariant pass).
const PINNED = {
  cases: 198,
  caseCategories: {"agree-accept": 88, "OVER-STRICT/hard": 62, "correct-reject/contradictory": 1, "correct-reject/fail": 3, "correct-reject/uncertain": 9, "OVER-STRICT/advisory": 5, "advisory-only/rejected": 30} as Record<string, number>,
  overStrictTotal: 67, overStrictHard: 62, overStrictHardOracleAgrees: 59, baselineHardPass: 25, baselineVerified: 25,
  syntheticCheckLevel: { agree: 35 } as Record<string, number>,
  familyCategories: {"i-46": {"agree-accept": 45, "correct-reject/contradictory": 1}, "ii-baseline30": {"agree-accept": 25, "correct-reject/fail": 2, "correct-reject/uncertain": 2, "OVER-STRICT/hard": 1}, "iii-circ705-sample": {"agree-accept": 11, "OVER-STRICT/hard": 40, "correct-reject/fail": 1, "correct-reject/uncertain": 3, "OVER-STRICT/advisory": 5}, "iv-protectedRegions30": {"agree-accept": 8, "OVER-STRICT/hard": 22}, "iv-protectedPoses4": {"correct-reject/uncertain": 4}, "iv-functionalFloor32": {"advisory-only/rejected": 30, "OVER-STRICT/advisory": 1, "OVER-STRICT/hard": 1}} as Record<string, Record<string, number>>,
};
