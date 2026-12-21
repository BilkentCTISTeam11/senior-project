import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import {
  VISUAL_BENCHMARK_ID as id,
  VISUAL_BENCHMARK_PRODUCTS as products,
  VISUAL_BENCHMARK_SCENARIOS as scenarios,
  VISUAL_SELECTION_METHODOLOGY as methodology,
  VISUAL_UNSEEN_SPECS as unseen,
  type CompositionLayout,
  type CompositionScenario,
} from './corpus';
import {
  TOLERANCES, compositionBattery, evaluateComposition, evaluateFunctional, inGuardBand, judgeSelection, selectFromPool,
  type Evidence, type OracleInput,
} from './oracle.testkit';

const catalogue = new Map(products.map((entry) => [entry.productId, entry]));
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const input = (scenario: CompositionScenario, layout: CompositionLayout): OracleInput =>
  ({ room: scenario.room, scene: layout.scene, products: catalogue });
const geometryIssues = (scenario: CompositionScenario, layout: CompositionLayout): number =>
  scenario.probes.filter(({ check }) => check).filter(({ check }) =>
    evaluateComposition(input(scenario, layout), check!).status === 'issue').length;
const layoutOf = (scenario: CompositionScenario, layoutId: string) => scenario.layouts.find((entry) => entry.id === layoutId)!;

describe(id, () => {
  it('pins the corpus data and the independent oracle source', () => {
    expect(sha(JSON.stringify({ id, products, scenarios, methodology, unseen })))
      .toBe('891343ba1e831dd68e3b424217b9a048e0ae6cbcdb0cf031b9ab7c194b7397fb');
    expect(sha(readFileSync(new URL('./oracle.testkit.ts', import.meta.url))))
      .toBe('1ddafe63ab20492443fbe87d3108db338184020dbe41995bb98cf98c598ca6e8');
    expect(Object.isFrozen(scenarios)).toBe(true);
    expect(Object.isFrozen(scenarios[0]?.layouts[0]?.expected)).toBe(true);
    expect(Object.isFrozen(scenarios[0]?.layouts[0]?.scene.items[0]?.position)).toBe(true);
    expect(Object.isFrozen(scenarios[0]?.room.floorPolygon[0])).toBe(true);
    expect(Object.isFrozen(products[0])).toBe(true);
    expect(Object.isFrozen(methodology.priorityOrder)).toBe(true);
    expect(Object.isFrozen(unseen[0]?.inventory)).toBe(true);
  });

  it('records the appearance fields the catalogue actually has', () => {
    const schema = readFileSync(new URL('../../../../../../apps/api/prisma/schema.prisma', import.meta.url), 'utf8');
    for (const field of ['materials', 'colours', 'styleTags']) expect(schema).toMatch(new RegExp(`\\n\\s+${field}\\s+String\\[\\]`));
    const vocabulary = readFileSync(new URL('../../../../../../apps/api/src/ai/propose/vocabulary.ts', import.meta.url), 'utf8');
    for (const { categorySlug } of products) expect(vocabulary, categorySlug).toContain(`"${categorySlug}":`);
  });

  it.each(scenarios)('$id matches the authored labels in production-shaped documents', (scenario) => {
    const { room, probes, layouts, guards = [] } = scenario;
    expect(RoomDocumentSchema.parse(room)).toEqual(room);
    expect(new Set(probes.map((probe) => probe.id)).size).toBe(probes.length);
    expect(new Set(layouts.map((layout) => layout.id)).size).toBe(layouts.length);
    for (const probe of probes) {
      expect(probe.basis === 'geometry', probe.id).toBe(probe.check !== undefined);
      if (probe.check) expect(probe.check.kind === 'negativeSpace' || probe.check.kind === 'alignment' || probe.check.kind === 'visualWeight'
        || probe.check.kind === 'grouping' || probe.check.kind === 'proportion' || probe.check.kind === 'focal'
        || probe.check.kind === 'symmetry' || probe.check.kind === 'rhythm' || probe.check.kind === 'appearance').toBe(true);
    }
    for (const layout of layouts) {
      const { id: layoutId, scene, expected } = layout;
      expect(SceneDocumentSchema.parse(scene)).toEqual(scene);
      expect(new Set(scene.items.map((item) => item.id)).size).toBe(scene.items.length);
      expect(Object.keys(expected).sort(), layoutId).toEqual(probes.map((probe) => probe.id).sort());
      for (const probe of probes) {
        if (!probe.check) {
          expect(['acceptable', 'issue', 'unmeasurable', 'notApplicable']).toContain(expected[probe.id]);
          continue;
        }
        const result = evaluateComposition(input(scenario, layout), probe.check);
        expect(result.status, `${layoutId}/${probe.id}`).toBe(expected[probe.id]);
        for (const measure of result.measures) expect(inGuardBand(measure), `${layoutId}/${probe.id}/${measure.name}`).toBe(false);
      }
      expect(Object.keys(layout.functional ?? {}).sort()).toEqual(guards.map((guard) => guard.id).sort());
      for (const guard of guards)
        expect(evaluateFunctional(input(scenario, layout), guard.check), `${layoutId}/${guard.id}`).toBe(layout.functional![guard.id]);
    }
  });

  it.each(scenarios)('$id pair labels agree with the oracle, the guards or the recorded preference', (scenario) => {
    for (const pair of scenario.pairs) {
      const left = layoutOf(scenario, pair.leftId); const right = layoutOf(scenario, pair.rightId);
      expect(left && right, pair.id).toBeTruthy();
      const a = geometryIssues(scenario, left); const b = geometryIssues(scenario, right);
      if (pair.expected === 'a' || pair.expected === 'b' || pair.expected === 'tie') {
        if (pair.basis === 'geometry') {
          expect(a < b ? 'a' : a > b ? 'b' : 'tie', pair.id).toBe(pair.expected);
          if (pair.mirror) {
            for (const probe of scenario.probes.filter(({ check }) => check)) {
              const x = evaluateComposition(input(scenario, left), probe.check!).measures;
              const y = evaluateComposition(input(scenario, right), probe.check!).measures;
              x.forEach((measure, index) => expect(measure.value).toBeCloseTo(y[index]!.value, 6));
            }
          }
        } else expect(pair.expected).not.toBe('tie');
      } else if (pair.expected === 'tradeoff-functional-wins') {
        const winner = pair.functionalWinner!;
        const [win, lose] = winner === 'a' ? [left, right] : [right, left];
        expect(Object.values(win.functional!).every((value) => value === 'pass'), pair.id).toBe(true);
        expect(Object.values(lose.functional!).some((value) => value === 'fail'), pair.id).toBe(true);
        expect(geometryIssues(scenario, lose), `${pair.id}: the loser must be the aesthetically better layout`)
          .toBeLessThan(geometryIssues(scenario, win));
      } else {
        expect(a, pair.id).toBe(b);
        expect(pair.basis).toBe('synthetic-judgment');
        expect(pair.preferences?.map((entry) => entry.preferred).sort()).toEqual(['a', 'b']);
        expect(pair.preferences?.every((entry) => entry.statement.length > 10)).toBe(true);
        expect(pair.withoutPreference).toBeDefined();
      }
    }
  });

  it('covers every dimension, label kind and pair kind the brief requires', () => {
    const geometry = scenarios.flatMap((scenario) => scenario.probes).filter((probe) => probe.basis === 'geometry');
    for (const dimension of ['alignment', 'grouping', 'visualWeight', 'proportion', 'negativeSpace', 'focal', 'symmetry', 'rhythm', 'appearanceMetadata'])
      expect(geometry.some((probe) => probe.dimension === dimension), dimension).toBe(true);
    const statuses = new Set(scenarios.flatMap((scenario) => scenario.layouts.flatMap((layout) => Object.values(layout.expected))));
    expect([...statuses].sort()).toEqual(['acceptable', 'issue', 'notApplicable', 'unmeasurable']);
    const kinds = new Set(scenarios.flatMap((scenario) => scenario.pairs.map((pair) => pair.expected)));
    expect([...kinds].sort()).toEqual(['a', 'b', 'preference-dependent', 'tie', 'tradeoff-functional-wins']);
    expect(scenarios.some((scenario) => scenario.probes.some((probe) => probe.basis === 'synthetic-judgment'))).toBe(true);
    expect(scenarios.some((scenario) => scenario.room.floorPolygon.length > 4)).toBe(true);
    expect(scenarios.length).toBeGreaterThanOrEqual(14);
  });

  it('freezes four to six unseen specs without layouts, over catalogued products', () => {
    expect(unseen.length).toBeGreaterThanOrEqual(4);
    expect(unseen.length).toBeLessThanOrEqual(6);
    for (const spec of unseen) {
      expect(RoomDocumentSchema.parse(spec.room)).toEqual(spec.room);
      expect(spec).not.toHaveProperty('layouts');
      expect(spec).not.toHaveProperty('scene');
      for (const line of spec.inventory) expect(catalogue.has(line.productId), line.productId).toBe(true);
    }
  });

  it('keeps the methodology tolerances identical to the oracle tolerances', () => {
    const { label, ...numbers } = methodology.tolerances;
    expect(label).toBe('Renoda provisional benchmark tolerance');
    expect(numbers).toEqual(TOLERANCES);
    expect(methodology.priorityOrder).toHaveLength(4);
  });

  describe('selection judging', () => {
    const scenario = scenarios.find((entry) => entry.id === 'balance-and-acceptable-asymmetry')!;
    const battery = (layoutId: string) => compositionBattery(input(scenario, layoutOf(scenario, layoutId)));
    const gates = { safety: true, intent: true, functional: true };
    const ev = (layoutId: string, over: Partial<Evidence> = {}): Evidence => ({ ...gates, battery: battery(layoutId), ...over });

    it('prefers fewer composition issues and ties identical selections', () => {
      expect(battery('balanced').issues).toBeLessThan(battery('concentrated-west').issues);
      expect(judgeSelection(ev('concentrated-west'), ev('balanced')).outcome).toBe('improved');
      expect(judgeSelection(ev('balanced'), ev('concentrated-west')).outcome).toBe('regressed');
      expect(judgeSelection(ev('balanced'), ev('balanced')).outcome).toBe('tie');
    });

    it('never credits aesthetics to a candidate that fails gates 1-3', () => {
      const failing = ev('balanced', { functional: false });
      expect(judgeSelection(ev('concentrated-west'), failing)).toMatchObject({ outcome: 'regressed', reason: 'gate-regression' });
      expect(judgeSelection(failing, ev('concentrated-west'))).toMatchObject({ outcome: 'improved', reason: 'gate-repair-no-aesthetic-credit' });
      expect(judgeSelection(failing, ev('balanced', { safety: false })).outcome).toBe('no-satisfactory-alternative');
    });

    it('reports a different measurable set as unmeasurable, not as a win', () => {
      const missing = compositionBattery({ ...input(scenario, layoutOf(scenario, 'balanced')), products: new Map() });
      expect(missing.unmeasurable.length).toBeGreaterThan(0);
      expect(judgeSelection(ev('balanced'), { ...gates, battery: missing }).outcome).toBe('unmeasurable');
    });

    it('selects, retains alternatives, or reports no satisfactory alternative', () => {
      const pool = (...entries: [string, string, Partial<Evidence>?][]) => entries.map(([cid, layoutId, over]) => ({ id: cid, evidence: ev(layoutId, over) }));
      expect(selectFromPool([])).toEqual({ outcome: 'no-satisfactory-alternative', retainedIds: [] });
      expect(selectFromPool(pool(['x', 'balanced', { safety: false }], ['y', 'balanced', { intent: false }])).outcome).toBe('no-satisfactory-alternative');
      expect(selectFromPool(pool(['x', 'balanced'], ['y', 'concentrated-west']))).toEqual({ outcome: 'selected', retainedIds: ['x'] });
      expect(selectFromPool(pool(['x', 'balanced'], ['y', 'balanced'])).retainedIds).toEqual(['x', 'y']);
      expect(selectFromPool(pool(['x', 'concentrated-west'], ['y', 'concentrated-west'], ['z', 'concentrated-west'], ['w', 'concentrated-west'])).retainedIds)
        .toHaveLength(TOLERANCES.poolRetainCap);
      expect(selectFromPool(pool(['x', 'balanced', { functional: false }], ['y', 'concentrated-west'])).retainedIds).toEqual(['y']);
    });
  });
});
