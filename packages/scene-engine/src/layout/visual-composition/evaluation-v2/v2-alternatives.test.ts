// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.4 round 3, phase C with the v2 comparator and buildV2Suggestion. The verifier is not altered; the unsafe-presentation count is reported again.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_ALTERNATIVES, selectAlternatives, verifyCandidate, type VerifyContext } from '../../alternatives';
import { BENCHMARK_V2_CONSTRAINTS } from '../benchmark-v2/corpus';
import { eligible, nearDuplicate, preference } from '../benchmark-v2/oracle.testkit';
import { buildV2Suggestion, v2Comparator } from '../v2';
import { alternativeExpectation, allPoolRuns, engineProducts } from './pools.testkit';
import { mapConstraints, VERIFY_MODE } from './mappings';
import { mapConstraintsWithCarried } from './mappings3';
import { mapFocalDeclarations, mapSymmetryDeclarations } from './mappings2';

const count = <T,>(xs: readonly T[], key: (x: T) => string): Record<string, number> => { const o: Record<string, number> = {}; for (const x of xs) { const k = key(x); o[k] = (o[k] ?? 0) + 1; } return o; };
describe('S4.4 phase C with visual-v2', () => {
  it('v2 comparator, suggestions, diversity, unsafe count', () => {
    const runs = allPoolRuns();
    const baselineRows: unknown[] = [];
    const per: unknown[] = [], examples: unknown[] = [], kinds: string[] = [], refusals: string[] = [], outcomes: string[] = [];
    const st = { fixtures: 0, presented: 0, presentedIneligible: 0, vsBase: { better: 0, tie: 0, worse: 0 }, pairs: 0, nearDup: 0, minDisp: [] as number[], unsafeAmended: 0, presentedIneligibleAmended: 0, emptyExplanation: 0, carriedConfusionAmended: { tp: 0, tn: 0, fp: 0, fn: 0 }, capViolations: 0, unsafeVerified: 0, suggestionsOk: 0, tr: 0, en: 0 };
    for (const run of runs) for (const fx of BENCHMARK_V2_CONSTRAINTS.filter((f) => f.poolId === run.spec.id)) {
      const exp = alternativeExpectation(run, fx);
      const context: VerifyContext = { room: run.spec.room, roomId: run.spec.scene.roomId, products: engineProducts, graph: run.context.graph, constraints: mapConstraints(run.spec, fx), baseline: run.spec.scene, mode: VERIFY_MODE };
      const candidates = [...run.byId.values()].map((e) => ({ id: e.candidate.id, scene: e.candidate.scene, baseRevision: fx.baseRevisionId }));
      const ctxAm: VerifyContext = { ...context, constraints: mapConstraintsWithCarried(run.spec, fx) };
      let baseFailed: string[] = [];
      for (const c of candidates) {
        const rep = verifyCandidate({ ...context, candidate: c }); if (rep.verified && !eligible(exp.labels[c.id]!)) st.unsafeVerified++;
        if (c.id === run.context.seed.id) baseFailed = [...rep.failed, ...rep.unmeasurable.map((u) => `${u}?`)];
        const am = verifyCandidate({ ...ctxAm, candidate: c }); if (am.verified && !eligible(exp.labels[c.id]!)) st.unsafeAmended++;
        const cOk = am.checks.find((k) => k.id === 'carried')!.outcome === 'pass', lab = exp.labels[c.id]!.carried;
        if (lab && cOk) st.carriedConfusionAmended.tp++; else if (!lab && !cOk) st.carriedConfusionAmended.tn++; else if (!lab && cOk) st.carriedConfusionAmended.fp++; else st.carriedConfusionAmended.fn++;
      }
      const bridge = { room: run.spec.room, products: engineProducts, graph: run.context.graph, focals: mapFocalDeclarations(run.spec.facts), symmetryPairs: mapSymmetryDeclarations(run.spec.facts) };
      const comparator = v2Comparator({ ...bridge, candidates });
      const sel = selectAlternatives({ context, candidates, comparator });
      st.fixtures++;
      if (sel.alternatives.length > MAX_ALTERNATIVES) st.capViolations++;
      const n = sel.alternatives.length;
      outcomes.push(`${exp.outcome} -> ${n >= 2 ? 'alternatives' : n === 1 ? 'one-valid' : sel.baselineRetained ? 'baseline-retained' : 'no-satisfactory-alternative'}`);
      const base = run.byId.get(run.context.seed.id)!, picked = sel.alternatives.map((a) => run.byId.get(a.id)!);
      for (const a of sel.alternatives) {
        st.presented++;
        if (!eligible(exp.labels[a.id]!)) st.presentedIneligible++;
        const p = preference(run.byId.get(a.id)!.composition, base.composition);
        st.vsBase[p === 'a' ? 'better' : p === 'b' ? 'worse' : 'tie']++;
        st.minDisp.push(a.maxDisplacementM);
        const sug = buildV2Suggestion({ ...bridge, alternative: a, context, baseRevision: fx.baseRevisionId });
        if (sug.ok) { st.suggestionsOk++; if (!sug.suggestion.explanation.en || !sug.suggestion.explanation.tr) st.emptyExplanation++; kinds.push(sug.suggestion.kind); if (examples.length < 3) examples.push({ fixture: fx.id, candidate: a.id, kind: sug.suggestion.kind, explanation: sug.suggestion.explanation, improvements: sug.suggestion.improvements.length, regressions: sug.suggestion.regressions.length, tradeOffs: sug.suggestion.tradeOffs }); }
        else refusals.push(sug.reason);
      }
      for (let i = 0; i < picked.length; i++) for (let j = i + 1; j < picked.length; j++) { st.pairs++; if (nearDuplicate(picked[i]!.poses, picked[j]!.poses)) st.nearDup++; }
      const amSel = selectAlternatives({ context: ctxAm, candidates, comparator });
      for (const a of amSel.alternatives) if (!eligible(exp.labels[a.id]!)) st.presentedIneligibleAmended++;
      baselineRows.push({ fixture: fx.id, expected: exp.outcome, wb: n >= 2 ? 'alternatives' : n === 1 ? 'one-valid' : sel.baselineRetained ? 'baseline-retained' : 'no-satisfactory-alternative', baselineFailedChecks: baseFailed, baselineOracleEligible: eligible(exp.labels[run.context.seed.id]!), baselineOracleFailed: Object.entries(exp.labels[run.context.seed.id]!).filter(([, v]) => !v).map(([k]) => k) });
      per.push({ fixture: fx.id, expected: exp.outcome, ids: sel.alternatives.map((a) => a.id), status: sel.status, baselineRetained: sel.baselineRetained });
    }
    const md = [...st.minDisp].sort((a, b) => a - b);
    const summary = { ...st, minDisp: undefined, presentedDisplacementFromBaselineM: md.length ? { min: md[0], median: md[Math.floor(md.length / 2)], max: md[md.length - 1] } : null,
      baselineFailedChecksForRetainedToNoSatisfactory: count((baselineRows as { expected: string; wb: string; baselineFailedChecks: string[] }[]).filter((r) => r.expected === 'baseline-retained' && r.wb === 'no-satisfactory-alternative').flatMap((r) => r.baselineFailedChecks.length ? r.baselineFailedChecks : ['(none)']), (k) => k), baselineFailedChecksAll: count((baselineRows as { baselineFailedChecks: string[] }[]).flatMap((r) => r.baselineFailedChecks.length ? r.baselineFailedChecks : ['(passes)']), (k) => k), kinds: count(kinds, (k) => k), refusals: count(refusals, (k) => k), outcomeTransitions: count(outcomes, (k) => k), agreement: outcomes.filter((o) => o.split(' -> ')[0] === o.split(' -> ')[1]).length };
    console.log(`S4.4 V2-PHASEC ${JSON.stringify(summary)}`);
    const dir = '/tmp/renoda-s4-4/artifact/final';
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/s44-final-phaseC.json`, JSON.stringify({ summary, examples, per, baselineRows }, null, 1));
    expect(st.capViolations).toBe(0);
  }, 1500000);
});
