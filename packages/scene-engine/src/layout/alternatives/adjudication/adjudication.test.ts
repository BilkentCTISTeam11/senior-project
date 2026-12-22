// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
// S4.5 adjudication: runs the frozen witnesses on every frozen case and writes the results artifact (deterministic: sorted keys, no timestamps).
// /tmp/renoda-s4-5/artifact/adjudication-results.json is always written; `adjudication-results.json` next to this file is written only with RENODA_S4_5_WRITE=1,
// otherwise the run must reproduce it byte for byte (regression of the frozen results).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adjudicatePair, adjudicateSynthetic, stableStringify, type CaseResult, type FixturesFile, type SyntheticResult } from './adjudicate';
import { syntheticCases } from './synthetic';

const dir = new URL('.', import.meta.url).pathname;
const fixtures = JSON.parse(readFileSync(`${dir}fixtures.json`, 'utf8')) as FixturesFile;
const LIMIT = process.env.RENODA_S4_5_LIMIT ? Number(process.env.RENODA_S4_5_LIMIT) : undefined;
const FAMILIES = ['i-46', 'ii-baseline30', 'iii-circ705-sample', 'iv-protectedRegions30', 'iv-protectedPoses4', 'iv-functionalFloor32'] as const;

const count = <T>(xs: readonly T[], key: (x: T) => string): Record<string, number> => { const out: Record<string, number> = {}; for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1; return out; };

describe('S4.5 adjudication of the frozen cases', () => {
  it('adjudicates every case and freezes the results', () => {
    const cases = LIMIT ? fixtures.cases.slice(0, LIMIT) : fixtures.cases;
    const results: CaseResult[] = cases.map((c) => adjudicatePair(fixtures, c));
    const synth: SyntheticResult[] = fixtures.synthetic.map(adjudicateSynthetic);
    const families: Record<string, unknown> = {};
    for (const fam of FAMILIES) {
      const members = results.filter((r) => r.disputes.some((d) => d.categories.includes(fam)));
      const disputes = results.flatMap((r) => r.disputes.filter((d) => d.categories.includes(fam)).map((d) => ({ r, d })));
      families[fam] = {
        pairs: members.length, disputes: disputes.length,
        disputeLabels: count(disputes, ({ d }) => d.label), caseLabels: count(members, (r) => r.label),
        byCheck: Object.fromEntries(Object.entries(Object.groupBy(disputes, ({ d }) => d.check)).map(([k, v]) => [k, { n: v!.length, labels: count(v!, ({ d }) => d.label), truth: count(v!, ({ d }) => d.truth), engine: count(v!, ({ d }) => d.engine), oracle: count(v!, ({ d }) => d.oracle) }])),
      };
    }
    // the 30 baselines: HARD destination versus only advisory routes versus uncertain
    const baselines = results.filter((r) => r.disputes.some((d) => d.categories.includes('ii-baseline30')));
    const baselineRows = baselines.map((r) => {
      const d = r.disputes.find((x) => x.check === 'circulation')!, w = d.witness as { hardVerdict: string; advisoryVerdict: string; hardAnyDoorVerdict: string };
      const klass = w.hardVerdict === 'fail' ? 'hard-destination-fails' : w.hardVerdict === 'uncertain' ? 'hard-uncertain' : w.advisoryVerdict === 'fail' ? 'only-advisory-routes-fail' : w.advisoryVerdict === 'uncertain' ? 'only-advisory-uncertain' : 'no-route-fails';
      return { id: r.id, class: klass, hard: w.hardVerdict, hardAnyDoor: w.hardAnyDoorVerdict, advisory: w.advisoryVerdict, oracleCirculation: d.oracle, engine: d.engine, label: d.label, engineRules: r.engine.circulationFindingsByRule, engineSeatOrBedDoorFinding: r.engine.circulationFindingInvolvesSeatOrBedAndDoor };
    });
    const synthetic = { total: synth.length, matched: synth.filter((s) => s.match).length, byQuestion: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((q) => [q, { total: synth.filter((s) => s.question === q).length, matched: synth.filter((s) => s.question === q && s.match).length }])) };
    const summary = {
      reproduction: { pairsInFixtures: fixtures.cases.length, i: { pairs: 46, disputes: 47 }, ii: 30, iii: { sample: 60, of: 705 }, iv: { protectedRegions: 30, protectedPoses: 4, functionalFloor: 32 }, source: fixtures.source },
      families, baselines30: { total: baselines.length, byClass: count(baselineRows, (b) => b.class), oracleCirculationLabel: count(baselineRows, (b) => b.oracleCirculation), rows: baselineRows },
      synthetic, caseLabels: count(results, (r) => r.label),
    };
    const out = stableStringify({ summary, cases: results, synthetic: synth });
    mkdirSync('/tmp/renoda-s4-5/artifact', { recursive: true });
    writeFileSync('/tmp/renoda-s4-5/artifact/adjudication-results.json', out);
    console.log(`S4.5 ADJUDICATION ${JSON.stringify({ cases: results.length, caseLabels: summary.caseLabels, synthetic, baselines: summary.baselines30.byClass })}`);
    if (LIMIT) return;
    // structure of the frozen case list
    expect(results.filter((r) => r.categories.includes('i-46')).length).toBe(46);
    expect((families['i-46'] as { disputes: number }).disputes).toBe(47);
    expect(baselines.length).toBe(30);
    expect((families['iii-circ705-sample'] as { disputes: number }).disputes).toBe(60);
    expect(['iv-protectedRegions30', 'iv-protectedPoses4', 'iv-functionalFloor32'].map((f) => (families[f] as { disputes: number }).disputes)).toEqual([30, 4, 32]);
    expect(synth.length).toBe(syntheticCases().length);
    expect(synthetic.matched).toBe(synthetic.total);
    const frozen = `${dir}adjudication-results.json`;
    if (process.env.RENODA_S4_5_WRITE === '1') writeFileSync(frozen, out);
    else { expect(existsSync(frozen)).toBe(true); expect(out).toBe(readFileSync(frozen, 'utf8')); }
  }, 7_200_000);
});
