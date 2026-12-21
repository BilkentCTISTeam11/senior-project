// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { benchmarkPoolSpecs, judgeArmA, runPool, sha256Of, unseenPoolSpecs } from './pools.testkit';

const specs = [...benchmarkPoolSpecs(), ...unseenPoolSpecs()];
/** Arm A and the frozen-oracle judgement of every candidate, frozen BEFORE arm B (the adapter) is wired. */
const ARM_A_SHA256 = '2c1089ff42ba9eaa75926b2d92cffeb64694951fe6fe06ed1670006f24aca5dd';

describe('S4.3 offline candidate pools (existing engine only)', () => {
  const runs = specs.map((spec) => runPool(spec));
  const armA = runs.map((run) => ({ record: run.record, judged: judgeArmA(run) }));

  it('freezes arm A, the near-tie sets and the oracle judgement of every candidate', () => {
    const digest = sha256Of(armA);
    const logDir = join(tmpdir(), 'renoda-s4-3');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, 'wa-armA.sha'), digest + '\n');
    if (process.env.RENODA_S4_3_ARTIFACT) writeFileSync(`${process.env.RENODA_S4_3_ARTIFACT}.pools.json`, JSON.stringify(armA, null, 1));
    expect(digest).toBe(ARM_A_SHA256);
  }, 600_000);

  it('covers 16 benchmark pools and the 6 unseen specs', () => {
    expect(armA.filter(({ record }) => record.source === 'benchmark')).toHaveLength(16);
    expect(armA.filter(({ record }) => record.source === 'unseen')).toHaveLength(6);
  });

  it('generates only with the existing engine: same items, arm A inside the pool, near-tie inside the head set', () => {
    for (const run of runs) {
      const ids = run.spec.seed.items.map((item) => item.id).sort();
      for (const { candidate } of run.byId.values()) expect(candidate.scene.items.map((item) => item.id).sort()).toEqual(ids);
      const { record } = run;
      expect(record.candidates.some((entry) => entry.id === record.armAWinnerId)).toBe(true);
      for (const id of record.nearTieIds) expect(record.headSetIds).toContain(id);
      expect(record.gatePassingIds.every((id) => run.byId.get(id)!.evidence.safety)).toBe(true);
    }
  });

  it('repeats a pool exactly (determinism of generation, arm A and judgement)', () => {
    const spec = specs.find((entry) => entry.id === 'seating-composition')!;
    expect(sha256Of(runPool(spec).record)).toBe(sha256Of(runPool(spec).record));
  }, 120_000);
});
