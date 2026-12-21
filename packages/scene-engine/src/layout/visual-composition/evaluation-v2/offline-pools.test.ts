// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.4 offline pools and the arm-A freeze. Arm A is the existing selector; every oracle judgement, selection expectation, profile expectation and
// alternative expectation below is computed from the frozen oracle and pinned by sha256 BEFORE any new code is wired.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  alternativeExpectation, allPoolRuns, BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_PROFILES, gatePassing, profileExpectation, selectionExpectation, sha256Of,
} from './pools.testkit';

const ARM_A_SHA = 'a714fb496d9dbcd05adf138df1fe9d85c9285ecc66156d34ebb4d5b7c855c513';

function frozenView() {
  const runs = allPoolRuns();
  return runs.map((run) => {
    const sel = selectionExpectation(run);
    return {
      poolId: run.spec.id, seedId: run.context.seed.id, candidates: [...run.byId.values()].map((e) => e.record).sort((a, b) => a.id < b.id ? -1 : 1),
      armA: { winnerId: run.selection.winner.id, decidedBy: run.selection.decidedBy }, selection: sel,
      profiles: BENCHMARK_V2_PROFILES.map((p) => profileExpectation(run, p)),
      alternatives: BENCHMARK_V2_CONSTRAINTS.filter((f) => f.poolId === run.spec.id).map((f) => {
        const a = alternativeExpectation(run, f);
        return { fixtureId: a.fixtureId, outcome: a.outcome, eligibleIds: a.eligibleIds, clusters: a.clusters, expectedGroupLeaders: a.expectedGroupLeaders,
          labels: Object.fromEntries(Object.entries(a.labels).map(([id, l]) => [id, Object.entries(l).filter(([, v]) => !v).map(([k]) => k).sort()])) };
      }),
    };
  });
}

describe('S4.4 offline pools and arm-A freeze', () => {
  const t0 = performance.now();
  const view = frozenView();
  const genMs = performance.now() - t0;

  it('builds a pool for every seed from the existing engine only and selects arm A with the existing selector', () => {
    const runs = allPoolRuns();
    expect(runs.length).toBe(22);
    for (const run of runs) {
      expect(run.byId.size).toBeGreaterThan(1);
      expect(run.byId.has(run.context.seed.id)).toBe(true);
      expect(run.byId.has(run.selection.winner.id)).toBe(true);
    }
  });
  it('arm A and all oracle judgements are pinned by sha256', () => {
    expect(sha256Of(view)).toBe(ARM_A_SHA);
  });
  it('is deterministic: a second computation of the frozen view gives the same sha', () => {
    expect(sha256Of(frozenView())).toBe(sha256Of(view));
  });
  it('keeps arm A inside the head set and every seed inside its pool, and reports the benchmark counts', () => {
    const runs = allPoolRuns();
    const summary = {
      scenarios: new Set(runs.map((r) => r.spec.scenarioId)).size, seeds: runs.length, pools: runs.length,
      candidates: runs.reduce((s, r) => s + r.byId.size, 0), gatePassing: runs.reduce((s, r) => s + [...r.byId.values()].filter(gatePassing).length, 0),
      categories: Object.fromEntries(['improvable', 'a-optimal', 'no-acceptable', 'single-candidate', 'no-gate-passing'].map((c) => [c, view.filter((v) => v.selection.category === c).length])),
      nearTieBandsWithMeaningfulDifferences: view.filter((v) => v.selection.meaningfulBand).length,
      profiles: BENCHMARK_V2_PROFILES.length, poolProfileExpectations: view.reduce((s, v) => s + v.profiles.length, 0),
      profileExpected: Object.fromEntries(['no-change', 'retain-within-set', 'change-to-set'].map((c) => [c, view.reduce((s, v) => s + v.profiles.filter((p) => p.expected === c).length, 0)])),
      mustNotOverrideControls: view.reduce((s, v) => s + v.profiles.filter((p) => p.mustNotOverrideIds.length > 0).length, 0),
      constraintFixtures: BENCHMARK_V2_CONSTRAINTS.length, eligibilityLabels: view.reduce((s, v) => s + v.alternatives.reduce((n, a) => n + Object.keys(a.labels).length * 10, 0), 0),
      alternativeOutcomes: Object.fromEntries(['alternatives', 'one-valid', 'baseline-retained', 'no-satisfactory-alternative'].map((o) => [o, view.reduce((s, v) => s + v.alternatives.filter((a) => a.outcome === o).length, 0)])),
      generationMs: Math.round(genMs), armASha: sha256Of(view),
    };
    for (const run of allPoolRuns()) expect([...run.byId.values()].some((e) => e.record.id === run.selection.winner.id && e.record.headSet)).toBe(true);
    for (const v of view) for (const a of v.alternatives) expect(a.expectedGroupLeaders.length).toBeLessThanOrEqual(3);
    console.log(`S4.4 SUMMARY ${JSON.stringify(summary)}`);
    const dir = process.env.RENODA_S4_4_ARTIFACT;
    if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(`${dir}/s44-pools-armA.json`, JSON.stringify({ summary, view }, null, 1)); }
  });
});
