// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// Arm-A data only (no visual-v2 call): which abstention condition fires per pool on A, and the A' selection distribution.
import { mkdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { allPoolRuns, gatePassing, selectionExpectation, type PoolRun } from './pools.testkit';
import { allPoolRunsPrime } from './pools-prime.testkit';

const count = <T,>(xs: readonly T[], key: (x: T) => string): Record<string, number> => { const o: Record<string, number> = {}; for (const x of xs) { const k = key(x); o[k] = (o[k] ?? 0) + 1; } return o; };
const describeArm = (runs: PoolRun[]) => runs.map((r) => {
  const e = selectionExpectation(r), w = r.selection.winner;
  return { pool: r.spec.id, decidedBy: r.selection.decidedBy, rationale: [...r.selection.rationale], winnerIsBaseline: !!w.isBaseline, anySeedBaseline: r.pool.some((c) => !!c.isBaseline), acceptable: r.selection.acceptable,
    nearTie: r.selection.ranked.filter((x) => x.inNearTie).length, headSet: r.selection.ranked.filter((x) => x.inHeadSet).length, bandGate: e.nearTieGateIds.length, category: e.category,
    betterThanA: e.strictlyBetterThanAIds.length, meaningful: e.meaningfulBand, gatePassing: [...r.byId.values()].filter(gatePassing).length,
    abstentionConditions: { decidedBaselineNearTie: r.selection.decidedBy === 'baselineNearTie', rationaleNearTieBaseline: r.selection.rationale.includes('NEAR_TIE_BASELINE' as never), rationaleNoAcceptableBaseline: r.selection.rationale.includes('NO_ACCEPTABLE_BASELINE' as never), winnerIsBaseline: !!w.isBaseline } };
});
it('arm A control abstention conditions and arm A-prime distribution', () => {
  const a = describeArm(allPoolRuns()), p = describeArm(allPoolRunsPrime());
  const sum = (rows: ReturnType<typeof describeArm>) => ({ decidedBy: count(rows, (x) => x.decidedBy), rationale: count(rows.flatMap((x) => x.rationale), (x) => x), band2: rows.filter((x) => x.bandGate >= 2).length, nearTie2: rows.filter((x) => x.nearTie >= 2).length,
    winnerIsBaseline: rows.filter((x) => x.winnerIsBaseline).length, anySeedBaseline: rows.filter((x) => x.anySeedBaseline).length, categories: count(rows, (x) => x.category), meaningful: rows.filter((x) => x.meaningful).length,
    abstain: { decidedBaselineNearTie: rows.filter((x) => x.abstentionConditions.decidedBaselineNearTie).length, nearTieBaselineCode: rows.filter((x) => x.abstentionConditions.rationaleNearTieBaseline).length, noAcceptableBaselineCode: rows.filter((x) => x.abstentionConditions.rationaleNoAcceptableBaseline).length, winnerIsBaseline: rows.filter((x) => x.abstentionConditions.winnerIsBaseline).length, anyCondition: rows.filter((x) => Object.values(x.abstentionConditions).some(Boolean)).length } });
  const dir = '/tmp/renoda-s4-4/artifact'; mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/s44-aprime-explore.json`, JSON.stringify({ A: { summary: sum(a), rows: a }, Aprime: { summary: sum(p), rows: p } }, null, 1));
  console.log(`S4.4 APRIME ${JSON.stringify({ A: sum(a), Aprime: sum(p) })}`);
}, 900000);
