// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.4 round 2, phase C: WB's verifier and selector against the frozen oracle eligibility labels and expected alternative outcomes.
// Neutral comparator = the existing selector's objective-key rank. Nothing is loosened; disagreements are counted and listed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_ALTERNATIVES, selectAlternatives, verifyCandidate, type CheckId, type VerifyContext } from '../../alternatives';
import { BENCHMARK_V2_CONSTRAINTS } from '../benchmark-v2/corpus';
import { ELIGIBILITY_CHECKS, eligible, nearDuplicate, preference, type EligibilityCheck } from '../benchmark-v2/oracle.testkit';
import { alternativeExpectation, allPoolRuns, engineProducts } from './pools.testkit';
import { CHECK_MAP, mapConstraints, VERIFY_MODE } from './mappings';

type Cm = { tp: number; tn: number; fp: number; fn: number; unmeasurable: number };
describe('S4.4 phase C: verifier and selector vs the frozen oracle', () => {
  const t0 = performance.now();
  const runs = allPoolRuns();
  const confusion = Object.fromEntries(ELIGIBILITY_CHECKS.map((c) => [c, { tp: 0, tn: 0, fp: 0, fn: 0, unmeasurable: 0 } as Cm])) as Record<EligibilityCheck, Cm>;
  const wbOnly: Record<string, { pass: number; fail: number; unmeasurable: number }> = {};
  const unsafe: unknown[] = [], overStrict: { pool: string; fixture: string; id: string; failed: string[]; oracleFailed: string[] }[] = [];
  const outcomes: Record<string, number> = {}, capViolations: string[] = [], altStats = { presented: 0, presentedOracleIneligible: 0, presentedNotBetterThanBaseline: 0, nearDuplicatePairs: 0, pairs: 0, minPairMaxMove: Infinity };
  const perFixture: unknown[] = [];
  let verifyCalls = 0;
  for (const run of runs) for (const fx of BENCHMARK_V2_CONSTRAINTS.filter((f) => f.poolId === run.spec.id)) {
    const expectation = alternativeExpectation(run, fx);
    const constraints = mapConstraints(run.spec, fx);
    const context: VerifyContext = { room: run.spec.room, roomId: run.spec.scene.roomId, products: engineProducts, graph: run.context.graph, constraints, baseline: run.spec.scene, mode: VERIFY_MODE };
    const candidates = [...run.byId.values()].map((e) => ({ id: e.candidate.id, scene: e.candidate.scene, baseRevision: fx.baseRevisionId }));
    const rank = new Map(run.selection.ranked.map((r, i) => [r.id, i]));
    for (const c of candidates) {
      const report = verifyCandidate({ ...context, candidate: c }); verifyCalls++;
      const labels = expectation.labels[c.id]!;
      const oracleOk = eligible(labels);
      const byId = new Map(report.checks.map((k) => [k.id, k.outcome]));
      for (const ec of ELIGIBILITY_CHECKS) {
        const outs = CHECK_MAP[ec].map((id) => byId.get(id)!);
        const cm = confusion[ec];
        if (outs.includes('unmeasurable')) { cm.unmeasurable++; continue; }
        const wbPass = outs.every((o) => o === 'pass');
        if (labels[ec] && wbPass) cm.tp++; else if (!labels[ec] && !wbPass) cm.tn++; else if (!labels[ec] && wbPass) cm.fp++; else cm.fn++;
      }
      for (const id of ['constraints', 'sceneEnvelope', 'dims'] as CheckId[]) { const w = (wbOnly[id] ??= { pass: 0, fail: 0, unmeasurable: 0 }); const o = byId.get(id)!; if (o === 'pass') w.pass++; else if (o === 'fail') w.fail++; else w.unmeasurable++; }
      if (report.verified && !oracleOk) unsafe.push({ pool: run.spec.id, fixture: fx.kind, id: c.id, oracleFailed: ELIGIBILITY_CHECKS.filter((k) => !labels[k]) });
      if (!report.verified && oracleOk) overStrict.push({ pool: run.spec.id, fixture: fx.kind, id: c.id, failed: report.failed, oracleFailed: [] });
    }
    const comparator = (a: { id: string }, b: { id: string }) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9);
    const sel = selectAlternatives({ context, candidates, comparator });
    if (sel.alternatives.length > MAX_ALTERNATIVES) capViolations.push(fx.id);
    const n = sel.alternatives.length;
    const wbOutcome = n >= 2 ? 'alternatives' : n === 1 ? 'one-valid' : sel.baselineRetained ? 'baseline-retained' : 'no-satisfactory-alternative';
    const key = `${expectation.outcome} -> ${wbOutcome}`; outcomes[key] = (outcomes[key] ?? 0) + 1;
    const base = run.byId.get(run.context.seed.id)!;
    const presented = sel.alternatives.map((a) => run.byId.get(a.id)!);
    for (const a of sel.alternatives) {
      altStats.presented++;
      if (!eligible(expectation.labels[a.id]!)) altStats.presentedOracleIneligible++;
      if (preference(run.byId.get(a.id)!.composition, base.composition) !== 'a') altStats.presentedNotBetterThanBaseline++;
    }
    for (let i = 0; i < presented.length; i++) for (let j = i + 1; j < presented.length; j++) {
      altStats.pairs++; if (nearDuplicate(presented[i]!.poses, presented[j]!.poses)) altStats.nearDuplicatePairs++;
    }
    perFixture.push({ fixture: fx.id, expected: expectation.outcome, wb: wbOutcome, wbIds: sel.alternatives.map((a) => a.id), expectedLeaders: expectation.expectedGroupLeaders, status: sel.status, baselineRetained: sel.baselineRetained, rejected: sel.rejected.length });
  }
  const ms = Math.round(performance.now() - t0);

  it('records verifier-vs-oracle disagreement (target 0 unsafe, currently 46 verified-but-ineligible), caps at 3, writes the report', () => {
    const summary = { fixtures: perFixture.length, verifyCalls, confusion, wbOnlyChecks: wbOnly, unsafeVerifiedButOracleIneligible: unsafe.length, wbRejectedButOracleEligible: overStrict.length,
      outcomeTransitions: outcomes, capViolations, alternatives: { ...altStats, minPairMaxMove: undefined }, ms };
    console.log(`S4.4 PHASE-C ${JSON.stringify(summary)}`);
    const dir = process.env.RENODA_S4_4_ARTIFACT ?? '/tmp/renoda-s4-4/artifact';
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/s44-phaseC.json`, JSON.stringify({ summary, unsafe, overStrict, perFixture }, null, 1));
    expect(capViolations).toEqual([]);
    // RECORDED, NOT ACCEPTED: the target is 0. These are the measured disagreements at WB aabd6d1a1 with the neutral comparator (see report).
    expect(altStats.presentedOracleIneligible).toBe(10);
    expect(unsafe.length).toBe(46);
  }, 600000);
});
