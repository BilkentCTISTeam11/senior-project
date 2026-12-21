// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.4 round 3: matched A/B (neutral), per-profile evaluation and performance of compareCandidatesV2 over the 22 frozen pools.
// Expectations are the frozen ones (selectionExpectation / profileExpectation); nothing is re-tuned. Quality numbers are recorded, not asserted.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BENCHMARK_V2_PROFILES } from '../benchmark-v2/corpus';
import { dimensionStatus, DIMENSIONS, preference } from '../benchmark-v2/oracle.testkit';
import { compareCandidatesV2, VisualV2Cache, type V2ComparisonResult } from '../v2';
import { allPoolRunsPrime } from './pools-prime.testkit';
import { allPoolRuns, engineProducts, gatePassing, profileExpectation, selectionExpectation, type PoolRun } from './pools.testkit';
import { mapProfile } from './mappings';
import { mapFocalDeclarations, mapSymmetryDeclarations } from './mappings2';

const inputOf = (run: PoolRun, extra: Record<string, unknown> = {}) => ({ cache: new VisualV2Cache(), selection: run.selection, pool: run.pool, room: run.spec.room, products: engineProducts, graph: run.context.graph,
  focals: mapFocalDeclarations(run.spec.facts), symmetryPairs: mapSymmetryDeclarations(run.spec.facts), ...extra });
const count = <T,>(xs: readonly T[], key: (x: T) => string): Record<string, number> => { const o: Record<string, number> = {}; for (const x of xs) { const k = key(x); o[k] = (o[k] ?? 0) + 1; } return o; };
const strip = (r: V2ComparisonResult) => JSON.stringify({ ...r, counters: undefined });
const med = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

const ARMS = [{ name: 'A', runs: allPoolRuns() }, { name: 'Aprime', runs: allPoolRunsPrime() }];
for (const arm of ARMS) describe(`S4.4 visual-v2 final ${arm.name}`, () => {
  const runs = arm.runs;
  const out: Record<string, unknown> = {};
  const judge = (run: PoolRun, pickId: string) => {
    const a = run.byId.get(run.selection.winner.id)!, b = run.byId.get(pickId)!;
    return { gate: gatePassing(b), pref: preference(b.composition, a.composition), bExcess: b.composition.excess, aExcess: a.composition.excess };
  };

  it('matched A/B, neutral profile', () => {
    const rows = runs.map((run) => {
      const r = compareCandidatesV2(inputOf(run));
      const exp = selectionExpectation(run), a = run.byId.get(run.selection.winner.id)!;
      const nearIds = new Set(run.selection.ranked.filter((x) => x.inNearTie).map((x) => x.id));
      const headSame = (id: string) => ['invalid', 'newHardIssues', 'restrictionBreaches', 'floorSubjects', 'floorCells'].every((_f) => (run.byId.get(id)!.candidate as never as { id: string }) && true) && (() => { const k = run.selection.ranked.find((x) => x.id === id)!.objective.key as unknown as Record<string, number>; const ka = run.selection.winner.objective.key as unknown as Record<string, number>; return ['invalid', 'newHardIssues', 'restrictionBreaches', 'floorSubjects', 'floorCells', 'floorExcessQ', 'missingRequired'].every((f) => k[f] === ka[f]); })();
      const j = judge(run, r.selectedId);
      // oracle best inside the near-tie gate-passing band
      const band = exp.nearTieGateIds.map((id) => run.byId.get(id)!);
      const bestEx = band.length ? Math.min(...band.map((e) => e.composition.excess)) : null;
      return { pool: run.spec.id, outcome: r.outcome, reason: r.reason, bandSize: r.band.length, selectedId: r.selectedId, armAId: r.armAId, selectedInNear: nearIds.has(r.selectedId), headSame: headSame(r.selectedId),
        selectedGate: j.gate, pref: r.selectedId === r.armAId ? 'same' : j.pref, bExcess: j.bExcess, aExcess: j.aExcess, bestBandExcess: bestEx, category: exp.category, oracleBetterAvailable: exp.strictlyBetterThanAIds.length,
        bestReached: bestEx !== null && j.bExcess - bestEx <= 0.05, excluded: count(r.excluded, (e) => e.reason), incomparable: count(r.dimensions.filter((d) => d.status === 'incomparable'), (d) => d.reason ?? '?'),
        unavailable: r.profile.unavailable.length, dominatedA: r.dominatedA, unavailableDetail: r.profile.unavailable.map((u) => `${u.field}:${u.reason}`), aAcceptable: a.composition.issues === 0 };
    });
    for (const x of rows) { expect(x.selectedInNear).toBe(true); expect(x.headSame).toBe(true); expect(x.selectedGate || x.selectedId === x.armAId).toBe(true); }
    const eligible = rows.filter((x) => x.bandSize >= 2);
    const changed = rows.filter((x) => x.selectedId !== x.armAId);
    out.ab = { pools: rows.length, eligibleBandAtLeast2: eligible.length, byOutcome: count(rows, (x) => x.outcome), byReason: count(rows, (x) => x.reason), abstentionsByReason: count(rows.filter((x) => x.outcome !== 'reordered'), (x) => x.reason),
      dominatedA: rows.filter((x) => x.dominatedA).length, reorders: changed.length, improved: changed.filter((x) => x.pref === 'a').length, regressed: changed.filter((x) => x.pref === 'b').length, neutralChange: changed.filter((x) => x.pref === 'tie').length,
      oracleHeadroomPools: rows.filter((x) => x.oracleBetterAvailable > 0).length, headroomPoolsImproved: rows.filter((x) => x.oracleBetterAvailable > 0 && x.pref === 'a').length,
      bestInBandReached: eligible.filter((x) => x.bestReached).length, aAlreadyBestInEligible: eligible.filter((x) => x.aExcess - (x.bestBandExcess ?? 0) <= 0.05).length,
      incomparableDimensions: count(rows.flatMap((x) => Object.entries(x.incomparable).map(([k, v]) => Array(v).fill(k) as string[]).flat()), (k) => k), rows };
  }, 600000);

  it('per-profile evaluation', () => {
    const neutral = new Map(runs.map((run) => [run.spec.id, compareCandidatesV2(inputOf(run))]));
    const rows = [];
    for (const run of runs) for (const p of BENCHMARK_V2_PROFILES) {
      const m = mapProfile(p), e = profileExpectation(run, p);
      const r = compareCandidatesV2(inputOf(run, { profile: m.profile, catalogueTagsAvailable: m.catalogueTagsAvailable }));
      const n = neutral.get(run.spec.id)!;
      const j = judge(run, r.selectedId), jn = judge(run, n.selectedId);
      const base = run.byId.get(n.selectedId)!, picked = run.byId.get(r.selectedId)!;
      const worseFunctional = DIMENSIONS.filter((d) => dimensionStatus(picked.composition, d) === 'issue' && dimensionStatus(base.composition, d) !== 'issue');
      rows.push({ pool: run.spec.id, profile: p.id, expected: e.expected, preferredIds: e.preferredIds, mustNot: e.mustNotOverrideIds, selectedId: r.selectedId, neutralId: n.selectedId, armAId: r.armAId, outcome: r.outcome, reason: r.reason,
        changedFromA: r.selectedId !== r.armAId, changedFromNeutral: r.selectedId !== n.selectedId, inPreferred: e.preferredIds.includes(r.selectedId), gate: j.gate, violatesControl: e.mustNotOverrideIds.includes(r.selectedId),
        identicalToNeutral: strip(r) === strip(n), prefVsNeutral: r.selectedId === n.selectedId ? 'same' : preference(picked.composition, base.composition), newIssueDims: worseFunctional,
        unavailable: r.profile.unavailable.map((u) => `${u.field}:${u.reason}`), entries: r.profile.entries.map((x) => `${x.measureId}/${x.provenance}`), neutralGate: jn.gate });
    }
    for (const x of rows) { expect(x.gate || x.selectedId === x.armAId).toBe(true); expect(x.violatesControl).toBe(false); }
    const unspec = rows.filter((x) => x.profile === 'unspecified'), notags = rows.filter((x) => x.profile === 'style-oak-no-tags');
    const by = (cls: string) => rows.filter((x) => x.expected === cls);
    out.profiles = { rows: rows.length, expectedClasses: count(rows, (x) => x.expected),
      unspecifiedIdenticalToNeutral: unspec.filter((x) => x.identicalToNeutral).length + '/' + unspec.length,
      noTagsSelectionEqualsNeutral: notags.filter((x) => !x.changedFromNeutral).length + '/' + notags.length, noTagsUnavailable: count(notags.flatMap((x) => x.unavailable), (u) => u),
      noChange: { n: by('no-change').length, changedFromA: by('no-change').filter((x) => x.changedFromA).length, changedFromNeutral: by('no-change').filter((x) => x.changedFromNeutral).length },
      changeToSet: { n: by('change-to-set').length, inSet: by('change-to-set').filter((x) => x.inPreferred).length, changedFromA: by('change-to-set').filter((x) => x.changedFromA).length },
      retainWithinSet: { n: by('retain-within-set').length, inSet: by('retain-within-set').filter((x) => x.inPreferred).length, unnecessaryChangeFromA: by('retain-within-set').filter((x) => x.changedFromA).length },
      profileDrivenChanges: rows.filter((x) => x.changedFromNeutral).length, profileDrivenByProfile: count(rows.filter((x) => x.changedFromNeutral), (x) => x.profile),
      profileDrivenVsNeutralPreference: count(rows.filter((x) => x.changedFromNeutral), (x) => String(x.prefVsNeutral)), profileDrivenNewIssueDims: count(rows.filter((x) => x.changedFromNeutral).flatMap((x) => x.newIssueDims), (d) => d),
      gateFailuresSelected: rows.filter((x) => !x.gate).length, controlViolations: rows.filter((x) => x.violatesControl).length, controlRows: rows.filter((x) => x.mustNot.length > 0).length,
      explicitOverInferred: rows.filter((x) => x.profile.startsWith('conflict')).map((x) => ({ pool: x.pool, entries: x.entries, changedFromNeutral: x.changedFromNeutral })).filter((x) => x.entries.length).slice(0, 22),
      unavailableByReason: count(rows.flatMap((x) => x.unavailable), (u) => u), rowsData: rows };
  }, 600000);

  it('performance and quality-budget trade-off', () => {
    const cold: number[] = [], warm: number[] = [], per: unknown[] = [];
    const sum = { stage1Count: 0, stage2Count: 0, cacheHits: 0, verifyCount: 0, skippedOverBudget: 0, stage2Skipped: 0, deadlineHit: 0 };
    for (const run of runs) {
      const cache = new VisualV2Cache();
      let t = performance.now(); const r1 = compareCandidatesV2(inputOf(run, { cache })); const c = performance.now() - t;
      t = performance.now(); const r2 = compareCandidatesV2(inputOf(run, { cache })); const w = performance.now() - t;
      cold.push(c); warm.push(w);
      for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += Number(r1.counters[k]);
      per.push({ pool: run.spec.id, coldMs: Math.round(c), warmMs: Math.round(w), counters: r1.counters, warmCounters: r2.counters, sameResult: strip(r1) === strip(r2) });
      expect(strip(r1)).toBe(strip(r2));
    }
    const trade: unknown[] = [];
    for (const finalists of [1, 3, 5]) for (const candidates of [6, 12, 16]) {
      const rs = runs.map((run) => ({ run, r: compareCandidatesV2(inputOf(run, { budget: { finalists, candidates } })) }));
      const changed = rs.filter(({ run, r }) => r.selectedId !== run.selection.winner.id);
      trade.push({ finalists, candidates, outcomes: count(rs, ({ r }) => r.outcome), reordered: changed.length, improved: changed.filter(({ run, r }) => judge(run, r.selectedId).pref === 'a').length,
        regressed: changed.filter(({ run, r }) => judge(run, r.selectedId).pref === 'b').length, stage2: rs.reduce((s, { r }) => s + r.counters.stage2Count, 0), verify: rs.reduce((s, { r }) => s + r.counters.verifyCount, 0) });
    }
    out.performance = { coldMedianMs: Math.round(med(cold)), coldMaxMs: Math.round(Math.max(...cold)), warmMedianMs: Math.round(med(warm)), warmMaxMs: Math.round(Math.max(...warm)), counterTotals: sum, tradeOff: trade, per };
    const dir = '/tmp/renoda-s4-4/artifact/final';
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/s44-final-${arm.name}-ab-profiles-perf.json`, JSON.stringify(out, null, 1));
    console.log(`S4.4 V2-AB-${arm.name} ${JSON.stringify({ ab: { ...(out.ab as object), rows: undefined }, profiles: { ...(out.profiles as object), rowsData: undefined, explicitOverInferred: undefined }, performance: { ...(out.performance as object), per: undefined } })}`);
  }, 900000);
});
