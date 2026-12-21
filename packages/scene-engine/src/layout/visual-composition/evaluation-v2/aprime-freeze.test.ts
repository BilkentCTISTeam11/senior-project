// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.4 arm A' freeze (disclosed protocol amendment, approved by the coordinator): same 22 seeds, selectLayout with baseline 'none'.
// Pins the A' arm view and the A' pool x profile expected sets, computed mechanically by the unchanged oracle. No visual-v2 call is made here.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BENCHMARK_V2_PROFILES } from '../benchmark-v2/corpus';
import { profileExpectation, selectionExpectation, sha256Of } from './pools.testkit';
import { allPoolRunsPrime } from './pools-prime.testkit';

const APRIME_ARM_SHA = '68b0bb1181edd357bfa5ef81edfb52a34cda6d02e00be8ab607b5dc19bb1c6dd';
const APRIME_PROFILE_SHA = '95852751bb0d9a610cc90f9732e537ddcdc9dc0dcd5f8e643f68060e55020ebe';

describe('S4.4 arm A-prime freeze', () => {
  const runs = allPoolRunsPrime();
  const arm = () => runs.map((run) => ({ poolId: run.spec.id, seedId: run.context.seed.id, policyBaseline: run.context.policy.baseline,
    candidates: [...run.byId.values()].map((e) => e.record).sort((a, b) => a.id < b.id ? -1 : 1), armA: { winnerId: run.selection.winner.id, decidedBy: run.selection.decidedBy, rationale: [...run.selection.rationale] },
    anyIsBaseline: run.pool.some((c) => !!c.isBaseline), selection: selectionExpectation(run) }));
  const profiles = () => runs.map((run) => ({ poolId: run.spec.id, profiles: BENCHMARK_V2_PROFILES.map((p) => profileExpectation(run, p)) }));
  it('pins the A-prime arm and the pool x profile expected sets', () => {
    const a = sha256Of(arm()), p = sha256Of(profiles());
    console.log(`S4.4 APRIME-FREEZE arm=${a} profiles=${p}`);
    const dir = process.env.RENODA_S4_4_ARTIFACT ?? '/tmp/renoda-s4-4/artifact'; mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/s44-aprime-frozen.json`, JSON.stringify({ arm: arm(), profiles: profiles() }));
    expect(a).toBe(APRIME_ARM_SHA);
    expect(p).toBe(APRIME_PROFILE_SHA);
  });
  it('is deterministic and carries no isBaseline seed', () => {
    expect(sha256Of(arm())).toBe(sha256Of(arm()));
    for (const run of runs) { expect(run.context.policy.baseline).toBe('none'); expect(run.pool.some((c) => !!c.isBaseline)).toBe(false); }
  });
  it('control arm distribution (recorded): band>=2 pools', () => {
    expect(runs.filter((r) => selectionExpectation(r).nearTieGateIds.length >= 2).length).toBe(21);
  });
});
