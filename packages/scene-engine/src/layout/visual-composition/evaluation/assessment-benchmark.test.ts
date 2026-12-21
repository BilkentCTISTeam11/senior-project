// Opt-in offline evaluation suite (excluded by default, see vitest.config.ts): SCENE_ENGINE_EVAL=1 pnpm exec vitest run <this file>
import { describe, expect, it } from 'vitest';
import { VISUAL_BENCHMARK_SCENARIOS as scenarios } from '../benchmark/corpus';
import { VISUAL_RULE_IDS, VISUAL_KNOWLEDGE_V1 } from '../index';
import type { VisualCompositionReport } from '../index';
import { RANKED_DIMENSIONS } from '../index';
import { evaluateFunctional } from '../benchmark/oracle.testkit';
import { engineProducts, oracleProducts } from './pools.testkit';
import {
  assessLayout, expectedIsJudged, frac, mappingOf, predict, ratio, writeArtifact, writeLog, type Prediction, type PreferenceConfig,
} from './visual.testkit';

interface Cell {
  scenario: string; layout: string; probe: string; dimension: string; mapping: string; mappingKind: string; assessment: string;
  expected: string; predicted: Prediction;
}
const configs: PreferenceConfig[] = ['neutral', 'preferred'];
const reports = new Map<string, VisualCompositionReport | 'error'>();
const key = (config: string, scenario: string, layout: string) => `${config}/${scenario}/${layout}`;
const cells: Record<PreferenceConfig, Cell[]> = { neutral: [], preferred: [] };

for (const config of configs) for (const scenario of scenarios) for (const layout of scenario.layouts) {
  let report: VisualCompositionReport | 'error';
  try { report = assessLayout(scenario.room, layout.scene, scenario, config); } catch { report = 'error'; }
  reports.set(key(config, scenario.id, layout.id), report);
  for (const probe of scenario.probes) {
    if (probe.basis !== 'geometry') continue;
    const mapping = mappingOf(probe);
    cells[config].push({ scenario: scenario.id, layout: layout.id, probe: probe.id, dimension: probe.dimension,
      mapping: mapping.id ?? 'GAP', mappingKind: mapping.kind, assessment: mapping.id ?? `gap:${probe.dimension}`,
      expected: layout.expected[probe.id]!, predicted: report === 'error' ? 'error' : predict(probe, report) });
  }
}

function metrics(list: Cell[]) {
  const issues = list.filter((c) => c.expected === 'issue');
  const tp = issues.filter((c) => c.predicted === 'issue').length;
  const fpAcceptable = list.filter((c) => c.expected === 'acceptable' && c.predicted === 'issue').length;
  const fpControl = list.filter((c) => (c.expected === 'unmeasurable' || c.expected === 'notApplicable') && c.predicted === 'issue').length;
  const judged = list.filter((c) => expectedIsJudged(c.expected as never));
  const measured = judged.filter((c) => c.predicted === 'issue' || c.predicted === 'acceptable').length;
  const observedOnly = judged.filter((c) => c.predicted === 'observed').length;
  const acceptable = list.filter((c) => c.expected === 'acceptable');
  const controls = list.filter((c) => c.expected === 'unmeasurable' || c.expected === 'notApplicable');
  const agree = controls.filter((c) => c.predicted === c.expected).length;
  return {
    cells: list.length, labelledIssues: issues.length, tp, fp: fpAcceptable + fpControl, fpAcceptable, fpControl,
    precision: ratio(tp, tp + fpAcceptable + fpControl), precisionDen: tp + fpAcceptable + fpControl,
    recall: ratio(tp, issues.length), recallDen: issues.length, misses: issues.length - tp,
    missesByCause: { observedNoJudgment: issues.filter((c) => c.predicted === 'observed').length,
      gap: issues.filter((c) => c.predicted === 'gap').length, absent: issues.filter((c) => c.predicted === 'absent').length,
      predictedAcceptable: issues.filter((c) => c.predicted === 'acceptable').length,
      other: issues.filter((c) => !['observed', 'gap', 'absent', 'acceptable', 'issue'].includes(c.predicted)).length },
    measurementCoverage: ratio(measured, judged.length), coverageDen: judged.length, observedNoJudgmentOverJudged: frac(observedOnly, judged.length),
    falseAlarmRateOverAcceptable: ratio(fpAcceptable, acceptable.length), acceptableDen: acceptable.length,
    controlAgreement: ratio(agree, controls.length), controlDen: controls.length,
  };
}
const groupBy = (list: Cell[], pick: (c: Cell) => string) => {
  const out: Record<string, Cell[]> = {};
  for (const c of list) (out[pick(c)] ??= []).push(c);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, metrics(v)]));
};

/** Pareto view of a report: divergent counts over the ranked dimensions. */
const vector = (report: VisualCompositionReport) =>
  RANKED_DIMENSIONS.map((d) => report.observations.filter((o) => o.dimension === d && o.status === 'divergent').length);
const dominates = (a: number[], b: number[]) => a.every((v, i) => v <= b[i]!) && a.some((v, i) => v < b[i]!);
const view = (a: number[], b: number[]): 'a' | 'b' | 'tie' | 'incomparable' =>
  a.join() === b.join() ? 'tie' : dominates(a, b) ? 'a' : dominates(b, a) ? 'b' : 'incomparable';

function pairwise(config: PreferenceConfig) {
  const rows: { id: string; expected: string; basis: string; view: string; verdict: string }[] = [];
  for (const scenario of scenarios) for (const pair of scenario.pairs) {
    const left = reports.get(key(config, scenario.id, pair.leftId))!; const right = reports.get(key(config, scenario.id, pair.rightId))!;
    if (left === 'error' || right === 'error') { rows.push({ id: `${scenario.id}/${pair.id}`, expected: pair.expected, basis: pair.basis, view: 'error', verdict: 'error' }); continue; }
    const v = view(vector(left), vector(right));
    const verdict = pair.expected === 'a' || pair.expected === 'b' ? (v === pair.expected ? 'agree' : v === 'tie' || v === 'incomparable' ? 'indeterminate' : 'disagree')
      : pair.expected === 'tie' ? (v === 'tie' ? 'agree' : 'differs')
        : pair.expected === 'tradeoff-functional-wins'
          ? (() => { const aesthetic = pair.functionalWinner === 'a' ? 'b' : 'a'; return v === aesthetic ? 'prefers-aesthetic-candidate' : v === 'tie' || v === 'incomparable' ? 'no-aesthetic-preference' : 'prefers-functional-candidate'; })()
          : (v === 'tie' ? 'no-preference-from-assessment' : `orders-${v}`);
    rows.push({ id: `${scenario.id}/${pair.id}`, expected: pair.expected, basis: pair.basis, view: v, verdict });
  }
  return rows;
}
const count = <T,>(list: T[], pick: (t: T) => string) => list.reduce<Record<string, number>>((acc, t) => { const k = pick(t); acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});

describe('S4.3 assessment benchmark projection (visual-v1 against the frozen probes)', () => {
  it('projects every geometry probe onto an assessment id or a coverage gap', () => {
    const geometry = scenarios.flatMap((s) => s.probes).filter((p) => p.basis === 'geometry');
    expect(geometry).toHaveLength(34);
    for (const probe of geometry) {
      const mapping = mappingOf(probe);
      expect(mapping.id === null || (VISUAL_RULE_IDS as readonly string[]).includes(mapping.id), probe.id).toBe(true);
    }
    expect(VISUAL_KNOWLEDGE_V1.version).toBe('visual-v1');
    expect(cells.neutral.length).toBe(cells.preferred.length);
  });

  it('assesses every benchmark layout without throwing and deterministically', () => {
    const errors = [...reports].filter(([, r]) => r === 'error').map(([k]) => k);
    writeLog('assess-errors', errors);
    const first = scenarios[0]!;
    const again = assessLayout(first.room, first.layouts[0]!.scene, first, 'neutral');
    expect(JSON.stringify(again)).toBe(JSON.stringify(reports.get(key('neutral', first.id, first.layouts[0]!.id))));
    expect(errors.length).toBe(0);
  });

  it('never reports a score and keeps unmeasurable distinct from pass or fail', () => {
    for (const report of reports.values()) {
      if (report === 'error') continue;
      expect(JSON.stringify(report)).not.toMatch(/"(score|rating|grade)"/);
      for (const o of report.observations) expect(['observed', 'consistent', 'divergent', 'not_applicable', 'unmeasurable']).toContain(o.status);
    }
  });

  it('records per-assessment, per-dimension and overall metrics (recorded, not asserted favourable)', () => {
    const out: Record<string, unknown> = {};
    const log: string[] = [];
    for (const config of configs) {
      const list = cells[config];
      const overall = metrics(list);
      const byAssessment = groupBy(list, (c) => c.assessment);
      const byDimension = groupBy(list, (c) => c.dimension);
      const pairs = pairwise(config);
      out[config] = { overall, byAssessment, byDimension, mappingKinds: count(list, (c) => c.mappingKind),
        pairs: { byKind: count(pairs, (p) => p.expected), verdicts: count(pairs.filter((p) => p.basis === 'geometry'), (p) => `${p.expected}:${p.verdict}`), rows: pairs } };
      log.push(`== ${config}: cells=${overall.cells} labelledIssues=${overall.labelledIssues} TP=${overall.tp} FP=${overall.fp} (acceptable ${overall.fpAcceptable}, control ${overall.fpControl})`
        + ` precision=${overall.tp}/${overall.precisionDen}=${overall.precision} recall=${overall.tp}/${overall.recallDen}=${overall.recall}`
        + ` coverage=${overall.measurementCoverage} (den ${overall.coverageDen}, observed-no-judgment ${overall.observedNoJudgmentOverJudged}) falseAlarm=${overall.fpAcceptable}/${overall.acceptableDen}`
        + ` controlAgreement=${overall.controlAgreement} (den ${overall.controlDen})`);
      for (const [k, m] of Object.entries(byAssessment)) log.push(`  ${k}: cells=${m.cells} issues=${m.labelledIssues} TP=${m.tp} FP=${m.fp} P=${m.tp}/${m.precisionDen} R=${m.tp}/${m.recallDen} cov=${m.measurementCoverage}(${m.coverageDen}) ctrl=${m.controlAgreement}(${m.controlDen}) miss=${JSON.stringify(m.missesByCause)}`);
      for (const [k, m] of Object.entries(byDimension)) log.push(`  [dim ${k}] issues=${m.labelledIssues} TP=${m.tp} FP=${m.fp} P=${m.precision} R=${m.recall}`);
      log.push(`  pairs: ${JSON.stringify(count(pairs.filter((p) => p.basis === 'geometry'), (p) => `${p.expected}:${p.verdict}`))} all=${pairs.length} synthetic=${pairs.filter((p) => p.basis !== 'geometry').map((p) => `${p.id}:${p.verdict}`).join(',')}`);
    }
    writeArtifact('assessment', out);
    writeLog('assessment', log);
    expect(Object.keys(out)).toEqual(configs);
  });

  it('records trade-off pairs: the assessment alone may prefer the aesthetic layout, the gate stays outside the assessment', () => {
    const rows = pairwise('preferred').filter((p) => p.expected === 'tradeoff-functional-wins');
    expect(rows).toHaveLength(2);
    // Invariant that holds by construction: the functional guard is judged by the engine head fields and the oracle, never by this assessment.
    for (const scenario of scenarios) for (const pair of scenario.pairs.filter((p) => p.expected === 'tradeoff-functional-wins')) {
      const winner = scenario.layouts.find((l) => l.id === (pair.functionalWinner === 'a' ? pair.leftId : pair.rightId))!;
      for (const guard of scenario.guards ?? [])
        expect(evaluateFunctional({ room: scenario.room, scene: winner.scene, products: oracleProducts }, guard.check)).toBe('pass');
    }
    expect(engineProducts.size).toBeGreaterThan(0);
  });
});
