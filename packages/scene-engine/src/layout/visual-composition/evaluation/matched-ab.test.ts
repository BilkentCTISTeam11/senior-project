// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
import { describe, expect, it } from 'vitest';
import { allPoolRuns, sha256Of } from './pools.testkit';
import { classifyAb, compareRun, frac, writeArtifact, writeLog, type PreferenceConfig } from './visual.testkit';

const runs = allPoolRuns();
const configs: PreferenceConfig[] = ['neutral', 'preferred'];
const results = Object.fromEntries(configs.map((config) => [config, runs.map((run) => {
  const result = compareRun(run, config);
  return { run, result, judged: classifyAb(run, result) };
})])) as Record<PreferenceConfig, { run: (typeof runs)[number]; result: ReturnType<typeof compareRun>; judged: ReturnType<typeof classifyAb> }[]>;

const tally = (list: readonly string[]) => list.reduce<Record<string, number>>((acc, k) => { acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});

describe('S4.3 matched A/B over the 22 frozen pools (judged only by the frozen oracle)', () => {
  it('uses identical pools and constraints for both arms and the frozen arm A', () => {
    expect(runs).toHaveLength(22);
    for (const config of configs) for (const { run, result } of results[config]) {
      expect(result.armAId, run.record.id).toBe(run.record.armAWinnerId);
      expect(result.armAId).toBe(run.selection.winner.id);
    }
  });

  it.each(configs)('B (%s) never leaves the near-tie set, keeps the head fields and never selects an unsafe candidate', (config) => {
    for (const { run, result } of results[config]) {
      const selected = run.selection.ranked.find((entry) => entry.id === result.selectedId)!;
      const winner = run.selection.winner.objective.key;
      expect(selected.inNearTie, `${run.record.id}: selected outside A's near-tie set`).toBe(true);
      for (const field of ['invalid', 'newHardIssues', 'restrictionBreaches', 'requestUnmet', 'missingRequired', 'floorCells', 'floorSubjects', 'regressions', 'floorExcessQ'] as const)
        expect(selected.objective.key[field], `${run.record.id}/${field}`).toBe(winner[field]);
      expect(run.byId.get(result.selectedId)!.candidate.geometric.unreachableOpeningIds.length).toBe(run.byId.get(result.armAId)!.candidate.geometric.unreachableOpeningIds.length);
      if (result.outcome === 'a_retained') expect(result.selectedId).toBe(result.armAId);
      for (const id of result.alternatives) expect(run.selection.ranked.find((entry) => entry.id === id)!.inNearTie).toBe(true);
    }
  });

  it.each(configs)('B (%s) never turns a gate-passing arm-A choice into a gate-failing one (frozen-oracle gates)', (config) => {
    for (const { run, judged } of results[config]) if (judged.aPasses) expect(judged.bPasses, run.record.id).toBe(true);
  });

  it('records improved / regressed / unchanged / retained-alternatives / no-satisfactory-alternative with exact denominators', () => {
    const out: Record<string, unknown> = {};
    const log: string[] = [];
    for (const config of configs) {
      const list = results[config];
      const classes = tally(list.map(({ judged }) => judged.cls));
      const outcomes = tally(list.map(({ result }) => result.outcome));
      const reasons = tally(list.map(({ result }) => result.reason));
      const withBest = list.filter(({ judged }) => judged.oracleBestInPool);
      const headroom = list.filter(({ judged }) => judged.headroom);
      const reached = headroom.filter(({ judged, result }) => judged.oracleBestIsSelected || result.alternatives.includes(judged.oracleBestId!));
      const inBand = headroom.filter(({ judged }) => judged.oracleBestInBand);
      const inNearTie = headroom.filter(({ judged }) => judged.oracleBestInArmANearTie);
      const intentViolations = list.filter(({ judged }) => judged.aPasses && !judged.bPasses).length;
      out[config] = { pools: list.length, classes, outcomes, reasons,
        generation: { poolsWithGatePassingCandidate: frac(withBest.length, list.length), poolsWithHeadroomOverArmA: frac(headroom.length, list.length),
          headroomBestInArmANearTie: frac(inNearTie.length, headroom.length), headroomBestInBBand: frac(inBand.length, headroom.length),
          headroomBestSelectedOrRetainedByB: frac(reached.length, headroom.length) },
        intentOrGateViolationsByB: intentViolations,
        rows: list.map(({ run, result, judged }) => ({ pool: run.record.id, source: run.record.source, outcome: result.outcome, reason: result.reason, cls: judged.cls,
          selectedId: result.selectedId, armAId: result.armAId, bandSize: result.band.length, alternatives: result.alternatives.length,
          alternativesVsA: judged.alternativesVsA, oracleBestId: judged.oracleBestId, headroom: judged.headroom, counters: result.counters })) };
      log.push(`== ${config}: pools=${list.length} classes=${JSON.stringify(classes)} outcomes=${JSON.stringify(outcomes)} reasons=${JSON.stringify(reasons)}`);
      log.push(`  generation: gate-passing candidate in pool ${frac(withBest.length, list.length)}; oracle headroom over A ${frac(headroom.length, list.length)}; `
        + `headroom-best inside A near-tie ${frac(inNearTie.length, headroom.length)}, inside B band ${frac(inBand.length, headroom.length)}, selected/retained by B ${frac(reached.length, headroom.length)}`);
      for (const { run, result, judged } of list)
        log.push(`  ${run.record.id}: ${result.outcome}/${result.reason} class=${judged.cls} band=${result.band.length} alts=${result.alternatives.length} bestInPool=${judged.oracleBestInPool} headroom=${judged.headroom} s1=${result.counters.stage1Count} s2=${result.counters.stage2Count} hits=${result.counters.cacheHits}${judged.alternativesVsA ? ' altsVsA=' + JSON.stringify(judged.alternativesVsA) : ''}`);
    }
    writeArtifact('matched-ab', out);
    writeLog('matched-ab', log);
    expect(sha256Of(Object.keys(out))).toBeTruthy();
  });
});
