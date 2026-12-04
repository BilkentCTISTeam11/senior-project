/**
 * AI-33 Phase 3, agent A (design phase3/design.md 7.1): the Global Layout Objective. Objective-level guarantees (keys, terms, cells,
 * demotion, completeness, restrictions, normalisation, determinism) on hand-built candidates; selection itself is select.test.ts (agent B).
 */
import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { evaluateLayoutQuality } from '../functionalQuality';
import { evaluateRelationGraph } from './evaluate';
import { buildRelationGraph } from './graph';
import { diningAt, entityOf, item, scene } from './kit.fixture';
import {
  OBJECTIVE_CONFIG, compareLayouts, familyOf, layoutObjectiveOf, prepareObjective, presentationOf, validateObjectiveConfig,
} from './objective';
import { comfortTiebreakEpsilonOf, OBJECTIVE_FAMILIES } from './objective.config';
import {
  SCENE_PRODUCTS, bedroomScene, candidate, exact7Bad, exact7Floor, exact7Good, livingIn, lockedScene, missingScene, moveItem, multipleTables,
  placeItem, scenario, studyScene, targetedScene, twoFocalsNew, unknownScene, unplaceableScene, without, type Cand, type Scenario,
} from './objective.scenes.fixture';
import { comparePair } from './select';
import { RELATION_TEMPLATES } from './templates';
import { livingRoom, room, shuffled, twoFocals } from './testKit';
import { LEGACY_GRAPH_OPTIONS, type LayoutObjective, type ObjectiveConfig, type RelationTemplate } from './types';

const P = Math.PI, H = Math.PI / 2;

/** Objective of `c` with the scenario prepared over `pool` (default: every scenario candidate). */
function objOf(s: Omit<Scenario, 'c'> & { c?: Scenario['c'] }, c: Cand, pool: readonly Cand[] = Object.values(s.c ?? {}).concat([])): LayoutObjective {
  const prep = prepareObjective(s.graph, s.policy, s.ctx, pool.length ? pool : [c]);
  return layoutObjectiveOf(s.graph, c, prep);
}
const head = (o: LayoutObjective) => {
  const k = o.key;
  return [k.invalid, k.newHardIssues, k.restrictionBreaches, k.requestUnmet, k.missingRequired, k.missingOptional, k.missingOptionalWeightQ,
    k.floorCells, k.floorSubjects, k.regressions, k.floorExcessQ];
};
const floorTerms = (o: LayoutObjective) => o.terms.filter((t) => t.tier === 'floor');

// ---------------------------------------------------------------------------------------------------------------------------------
describe('OBJECTIVE_CONFIG (design 3.1)', () => {
  it('is deep-frozen, valid, and carries the provisional documented values', () => {
    expect(validateObjectiveConfig(OBJECTIVE_CONFIG)).toEqual([]);
    expect(Object.isFrozen(OBJECTIVE_CONFIG) && Object.isFrozen(OBJECTIVE_CONFIG.familyOf) && Object.isFrozen(OBJECTIVE_CONFIG.epsilon)
      && Object.isFrozen(OBJECTIVE_CONFIG.preservation.displacementUnit) && Object.isFrozen(OBJECTIVE_CONFIG.demoteUnresolved)).toBe(true);
    expect(() => { (OBJECTIVE_CONFIG as { saturationK: number }).saturationK = 2; }).toThrow();
    expect(OBJECTIVE_CONFIG).toMatchObject({
      saturationK: 1, aggregationAlpha: 0.5, tierWeight: { floor: 1, comfort: 1, aesthetic: 0.25, unplaced: 1 },
      epsilon: { floorExcess: 0.02, optionalWeight: 0.5, comfortAbs: 0.05, comfortRel: 0.02, displacement: 0.02 },
      preservation: { baselineMarginAbs: 0.15, baselineMarginRel: 0.05, minChangeM: 0.25, minChangeDeg: 15, displacementUnit: { m: 0.5, deg: 30 } },
      worseEps: { m: 0.1, count: 0, bool: Infinity }, pool: { maxEager: 16, maxLazySolves: 3, traceCandidates: 16, traceTerms: 8 },
    });
    expect(OBJECTIVE_CONFIG.worseEps.deg).toBeCloseTo(1 / 6, 12);
    expect(OBJECTIVE_CONFIG.familyWeight).toEqual({ 'seating.view': 1, 'seating.coffee': 0.5, 'dining.seat': 1, 'work.seat': 1, zones: 1, support: 0.5,
      'bed.access': 1, 'bed.nightstand': 0.5, extra: 0 });
  });

  it('every registry template maps to a family; uncalibrated graph-only edges are trace-only', () => {
    for (const t of RELATION_TEMPLATES) {
      const f = familyOf(t.id);
      expect(OBJECTIVE_FAMILIES).toContain(f);
      expect(f === 'extra').toBe(!t.legacy && t.id !== 'clearance:workSeat.back');
    }
    expect(Object.keys(OBJECTIVE_CONFIG.familyOf).sort()).toEqual(RELATION_TEMPLATES.map((t) => t.id).sort());
  });

  it('an unknown or unmapped template is a loud failure (init check, familyOf, custom config)', () => {
    const fake = { ...RELATION_TEMPLATES[0]!, id: 'faces:new>thing' } as RelationTemplate;
    expect(validateObjectiveConfig(OBJECTIVE_CONFIG, [...RELATION_TEMPLATES, fake])).toEqual([expect.stringContaining('faces:new>thing has no objective family')]);
    expect(validateObjectiveConfig(OBJECTIVE_CONFIG, RELATION_TEMPLATES.slice(1))).toEqual([expect.stringContaining(`unknown template ${RELATION_TEMPLATES[0]!.id}`)]);
    expect(() => familyOf('faces:new>thing')).toThrow(/has no family/);
    const bad: ObjectiveConfig = { ...OBJECTIVE_CONFIG, familyOf: { ...OBJECTIVE_CONFIG.familyOf, 'faces:viewer>focal': 'extra' }, aggregationAlpha: 2,
      familyWeight: { ...OBJECTIVE_CONFIG.familyWeight, extra: 1 } };
    const problems = validateObjectiveConfig(bad);
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining('legacy-mapped'), expect.stringContaining('aggregationAlpha'),
      expect.stringContaining('familyWeight.extra')]));
    const s = exact7Floor();
    expect(() => prepareObjective(s.graph, s.policy, { ...s.ctx, config: bad }, [s.c.baseline!])).toThrow(/invalid ObjectiveContext.config/);
  });

  it('epsilon.comfortTiebreak: a dedicated L5 tiebreak quantum (default 0.02), validated, absent = epsilon.floorExcess', () => {
    expect(comfortTiebreakEpsilonOf(OBJECTIVE_CONFIG)).toBe(0.02);
    expect((OBJECTIVE_CONFIG.epsilon as { comfortTiebreak?: number }).comfortTiebreak).toBe(0.02);
    const { comfortTiebreak: _drop, ...legacyEps } = OBJECTIVE_CONFIG.epsilon as ObjectiveConfig['epsilon'] & { comfortTiebreak?: number };
    const without: ObjectiveConfig = { ...OBJECTIVE_CONFIG, epsilon: { ...legacyEps, floorExcess: 0.04 } };
    expect(validateObjectiveConfig(without)).toEqual([]);
    expect(comfortTiebreakEpsilonOf(without)).toBe(0.04);
    const withOwn = { ...OBJECTIVE_CONFIG, epsilon: { ...legacyEps, comfortTiebreak: 0.1 } } as ObjectiveConfig;
    expect(comfortTiebreakEpsilonOf(withOwn)).toBe(0.1);
    for (const v of [0, -1, Number.NaN, Infinity]) {
      expect(validateObjectiveConfig({ ...OBJECTIVE_CONFIG, epsilon: { ...legacyEps, comfortTiebreak: v } } as ObjectiveConfig))
        .toEqual([expect.stringContaining('epsilon.comfortTiebreak')]);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('evaluator subject keys (EdgeResult head / chainKey, additive)', () => {
  it('every result carries a chainKey; legacy keys are ruleId|head|target, extras the edge id; measured results carry the head', () => {
    const s = exact7Bad();
    const ev = evaluateRelationGraph(s.graph, s.c.badOn!.scene, { room: s.room, products: SCENE_PRODUCTS, mode: 'full', geometric: false });
    const byId = new Map(s.graph.edges.map((e) => [e.id, e]));
    for (const r of ev.edges) {
      const e = byId.get(r.edgeId)!;
      const t = RELATION_TEMPLATES.find((x) => x.id === e.templateId)!;
      expect(r.chainKey).toBe(t.legacy ? `${t.legacy.ruleId}|${r.head ?? e.source}|${e.target}` : e.id);
      if (r.tier !== 'na' && r.tier !== 'unplaced') expect(typeof r.head).toBe('string');
    }
    const viewer = ev.edges.find((r) => byId.get(r.edgeId)!.templateId === 'faces:viewer>focal');
    expect(viewer?.head).toBe('sofa');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('determinism and noise', () => {
  it('same input twice: deep-equal objective; scene item order and pool order never matter; graph untouched', () => {
    const s = exact7Floor();
    const hash = s.graph.hash, json = JSON.stringify(s.graph);
    const a = objOf(s, s.c.floorOff!);
    expect(objOf(s, s.c.floorOff!)).toEqual(a);
    const permuted: Cand = { ...s.c.floorOff!, scene: { ...s.c.floorOff!.scene, items: shuffled(s.c.floorOff!.scene.items, 7) } };
    const b = objOf(s, permuted, [s.c.floorOff!, s.c.baseline!]);
    expect(b.key).toEqual(a.key);
    expect(b.terms).toEqual(a.terms);
    expect(s.graph.hash).toBe(hash);
    expect(JSON.stringify(s.graph)).toBe(json);
    expect(Object.isFrozen(s.graph)).toBe(true);
  });

  it('a 1e-9 perturbation of every pose changes no head entry and comfort by < 1e-6 (quantised against noise)', () => {
    const s = exact7Floor();
    const jitter = (items: PlacedItem[]) => items.map((i, n) => ({ ...i, position: { ...i.position, x: i.position.x + 1e-9 * (n % 2 ? 1 : -1), z: i.position.z + 1e-9 }, rotationY: i.rotationY + 1e-9 }));
    for (const c of [s.c.baseline!, s.c.floorOff!]) {
      const a = objOf(s, c), b = objOf(s, candidate('j', jitter(c.scene.items), s.room, c.isBaseline ? { baseline: true } : {}));
      expect(head(b)).toEqual(head(a));
      expect(Math.abs(b.key.comfort - a.key.comfort)).toBeLessThan(1e-6);
      expect(Number.isInteger(a.key.floorExcessQ) && Number.isInteger(a.key.missingOptionalWeightQ)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('L1 validity / L2 restrictions', () => {
  it('invalid status or a lost baseline item is L1 invalid, however good the rest; an invalid candidate cannot win through comfort', () => {
    const s = exact7Floor();
    const inv = candidate('inv', s.baseline, s.room, { status: 'INVALID_INPUT' });
    expect(objOf(s, inv).key.invalid).toBe(1);
    const lost = candidate('lost', without(s.baseline, 'chair-4'), s.room);
    const o = objOf(s, lost);
    expect(o.key.invalid).toBe(1);
    expect(o.breakdown.validity.lostIds).toEqual(['chair-4']);
    // Pairwise: the wrecked flags-off final (valid, 3 floors) beats a perfect-comfort invalid candidate.
    const cmp = compareLayouts(s.graph, inv, s.c.floorOff!, s.policy, s.ctx);
    expect(objOf(s, inv).key.comfort).toBeLessThan(objOf(s, s.c.floorOff!).key.comfort);
    expect(cmp).toMatchObject({ winner: 'b', decidedBy: 'validity' });
  });

  it('new BLOCK issues count relative to the baseline; the baseline itself has none', () => {
    const s = exact7Floor();
    expect(objOf(s, s.c.baseline!).key.newHardIssues).toBe(0);
    const overlap = candidate('overlap', placeItem(s.baseline, 'unit', 1.92, 4.875), s.room);
    const o = objOf(s, overlap);
    expect(o.key.newHardIssues).toBeGreaterThan(0);
    expect(o.breakdown.validity.newBlocks.length).toBeGreaterThan(0);
  });

  it('a locked item moved by 1 mm is an L2 breach; moving a free item is not', () => {
    const s = lockedScene();
    expect(objOf(s, s.c.lockedNudged!)).toMatchObject({ key: { restrictionBreaches: 1 }, breakdown: { restrictions: { lockedMoved: ['armchair-1'] } } });
    expect(objOf(s, s.c.freeMove!).key.restrictionBreaches).toBe(0);
  });

  it('charges inherited geometry to full-room candidates', () => {
    const base = livingRoom({ coffee: true });
    const overlapped = placeItem(base, 'coffee', -5, -5);
    const s = scenario('inherited', overlapped);
    expect(objOf(s, candidate('same', overlapped, s.room)).key.newHardIssues).toBeGreaterThan(0);
  });

  it('locks vertical position and support binding at identical horizontal poses', () => {
    const s = lockedScene();
    for (const change of [{ parentItemId: 'sofa' }, { anchor: 'SURFACE' as const }, { wallIndex: 0 }, { raised: true }]) {
      const altered = s.baseline.map(x => x.id !== 'armchair-1' ? x : 'raised' in change
        ? { ...x, position: { ...x.position, y: x.position.y + 0.1 } } : { ...x, ...change });
      expect(objOf(s, candidate('altered', altered, s.room)).breakdown.restrictions.lockedMoved).toContain('armchair-1');
    }
  });

  it('targeted: a non-target move leaks (L2); the target and its children may move', () => {
    const s = targetedScene();
    expect(objOf(s, s.c.moved!).key.restrictionBreaches).toBe(0);
    expect(objOf(s, s.c.leak!).breakdown.restrictions.targetedLeak).toEqual(['coffee']);
    const unit = scenario('unit-targeted', livingRoom({ coffee: true }), { policy: { mode: 'targeted', scope: ['unit'], targeted: ['unit'] } });
    const movedUnit = moveItem(moveItem(unit.baseline, 'unit', 0.5, 0), 'tv', 0.5, 0);
    expect(objOf(unit, candidate('u', movedUnit, unit.room)).breakdown.restrictions.targetedLeak).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('L3 completeness and unplaced edges', () => {
  it('requireChange: the targeted baseline is request-unmet and a small valid movement meets it', () => {
    const s = targetedScene();
    expect(objOf(s, s.c.baseline!)).toMatchObject({ key: { requestUnmet: 1 }, breakdown: { completeness: { requestUnmet: 'TARGET_NOT_MOVED' } } });
    expect(objOf(s, s.c.moved!).key.requestUnmet).toBe(0);
    expect(objOf(s, candidate('nudge', moveItem(s.baseline, 'armchair-2', 0, 0.1), s.room)).key.requestUnmet).toBe(0);
    const turned = objOf(s, candidate('turn', moveItem(s.baseline, 'armchair-2', 0, 0, (16 * P) / 180), s.room));
    expect(turned.key.requestUnmet).toBe(0);
    const wrong = candidate('wrong destination', placeItem(s.baseline, 'armchair-2', 0.4, 0.5), s.room);
    expect(objOf(s, wrong).breakdown.completeness.requestUnmet).toBe('REFERENCE_UNSATISFIED');
    // Without targets (a "different arrangement" request): no in-scope change => NO_CHANGE.
    const r = scenario('different', livingRoom({ coffee: true }), { policy: { requireChange: true } });
    expect(objOf(r, candidate('same', r.baseline, r.room)).breakdown.completeness.requestUnmet).toBe('NO_CHANGE');
  });

  it('rejects an overlapping floor pair even though editor validation classifies it as a warning', () => {
    const s = exact7Floor();
    const sofa = s.baseline.find(i => i.id === 'sofa')!;
    const overlap = candidate('overlap', placeItem(s.baseline, 'table', sofa.position.x, sofa.position.z), s.room);
    expect(overlap.geometric.validation.issues).toContainEqual(expect.objectContaining({ code: 'ITEM_OVERLAP', severity: 'WARNING' }));
    expect(objOf(s, overlap).breakdown.validity.newBlocks.some(key => key.includes('ITEM_OVERLAP'))).toBe(true);
  });

  it('requires an additional facing destination even when the explicit reference is already close', () => {
    const s = targetedScene();
    const id = 'armchair-2';
    const subject = s.c.moved!.scene.items.find(i => i.id === id)!;
    const sofa = s.c.moved!.scene.items.find(i => i.id === 'sofa')!;
    const yawAway = Math.atan2(sofa.position.x-subject.position.x, sofa.position.z-subject.position.z) + Math.PI;
    const c = candidate('close but reversed', placeItem(s.c.moved!.scene.items, id, subject.position.x, subject.position.z, yawAway), s.room);
    expect(objOf({ ...s, ctx: { ...s.ctx, targetRelations: [{ item: id, facing: 'sofa' }] } }, c).key.requestUnmet).toBe(1);
  });

  it('scores work-seat pull-out from the swept lane even when its orientation and desk gap pass', () => {
    const study = studyScene();
    const blocker = item('blocker', 'side', 2, 2.0, 0);
    const scenarioWithBlocker = scenario('blocked work lane', [...study.baseline, blocker], { room: study.room });
    const obstructed = candidate('obstructed', scenarioWithBlocker.baseline, study.room);
    const clear = candidate('clear', placeItem(scenarioWithBlocker.baseline, 'blocker', 3.6, 2, 0), study.room);
    expect(obstructed.geometric.validation.issues).toEqual([]);
    const scores = [obstructed, clear].map(layout => objOf(scenarioWithBlocker, layout));
    expect(scores[0]!.terms).toContainEqual(expect.objectContaining({
      templateId: 'clearance:workSeat.back', family: 'work.seat', subjectId: 'deskChair', tier: 'floor', limit: 0.6,
    }));
    expect(scores[1]!.terms).toContainEqual(expect.objectContaining({
      templateId: 'clearance:workSeat.back', tier: 'ok', measured: 0.9,
    }));
    expect(scores[0]!.key.floorSubjects).toBeGreaterThan(scores[1]!.key.floorSubjects);
  });

  it('a missing required item is L3 and its edges are unplaced (value 1, never floor)', () => {
    const s = missingScene();
    const o = objOf(s, s.c.noCoffee!);
    expect(o.key).toMatchObject({ missingRequired: 1, missingOptional: 0 });
    expect(o.breakdown.completeness.required).toEqual({ placed: 0, total: 1, missing: ['coffee'] });
    const un = o.terms.filter((t) => t.tier === 'unplaced');
    expect(un.length).toBeGreaterThan(0);
    for (const t of un) expect(t).toMatchObject({ value01: 1, magnitude: 0 });
    expect(o.terms.some((t) => t.tier === 'floor' && t.itemIds.includes('coffee'))).toBe(false);
  });

  it('missing never improves: dropping an optional chair that breaches its pull-out loses to keeping it with the breach', () => {
    const base = diningAt('', 2, 2.5, 4);
    const s = scenario('pullout', base, { room: room(4, 5) });
    // chair1 pushed against the north wall: pull-out floor (or tuck) breach; the alternative drops chair1 entirely.
    const squeezed = placeItem(base, 'chair1', 1.6, 0.25);
    const dropped = without(base, 'chair1');
    const pool = [candidate('squeezed', squeezed, s.room), candidate('dropped', dropped, s.room, { unplaced: [{ itemId: 'chair1', reason: 'NO_SPACE' }] })];
    const oKeep = objOf(s, pool[0]!, pool), oDrop = objOf(s, pool[1]!, pool);
    expect(oDrop.key.missingOptional + oDrop.key.invalid).toBeGreaterThan(0);
    expect(oDrop.terms.filter((t) => t.tier === 'unplaced').every((t) => t.value01 === 1)).toBe(true);
    // At L1/L3 the drop is already worse than the kept-with-breach candidate (whatever its floors).
    const hk = head(oKeep), hd = head(oDrop);
    const i = hk.findIndex((v, j) => v !== hd[j]);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(7);
    expect(hk[i]!).toBeLessThan(hd[i]!);
  });

  it('missing optional weight is quantised: round(sum priority / 0.5)', () => {
    const s = missingScene();
    const o = objOf(s, s.c.noArmchair!);
    expect(o.key).toMatchObject({ missingOptional: 1, missingOptionalWeightQ: 2, missingRequired: 0 });
  });

  it('identical search failures still count in requested inventory', () => {
    const s = unplaceableScene();
    const pool = [s.c.a!, s.c.b!];
    const o = objOf(s, s.c.a!, pool);
    expect(o.breakdown.completeness.excluded).toEqual([]);
    expect(o.key.missingOptional).toBe(1);
    expect(o.coverage.notFound).toEqual(['lamp']);
    expect(o.coverage.provenInfeasible).toEqual([]);
    const mandatory = { ...s, ctx: { ...s.ctx, completeness: { required: new Set(['lamp']), optional: new Map<string, number>() } } };
    expect(objOf(mandatory, s.c.a!, pool).breakdown.completeness.required).toEqual({ placed: 0, total: 1, missing: ['lamp'] });
    const tooTall = { ...mandatory, graph: { ...s.graph, nodes: s.graph.nodes.map(n => n.id === 'lamp'
      ? { ...n, caps: { ...n.caps, h: s.room.ceilingHeight + 1 } } : n) } };
    expect(objOf(tooTall, s.c.a!, pool).coverage).toMatchObject({ outcome: 'infeasible', provenInfeasible: ['lamp'], notFound: [] });
    // ROOM_FULL in only ONE candidate is not intrinsic for the selection: it counts as missing there.
    const roomFull = { ...s.c.a!, unplaced: [{ itemId: 'lamp', reason: 'ROOM_FULL' }] };
    const other = candidate('withLamp', [...s.baseline, item('lamp', 'lamp', 5.5, 4.5)], s.room);
    const o2 = objOf(s, roomFull, [roomFull, other]);
    expect(o2.breakdown.completeness.excluded).toEqual([]);
    expect(o2.key.missingOptional).toBe(1);
  });

  it('moving a chair 3 m away keeps its intended edges measured (breach), never na or unplaced', () => {
    const s = multipleTables();
    const far = candidate('far', placeItem(s.baseline, 'achair1', 5.6, 0.4), s.room);
    const o = objOf(s, far);
    const t = o.terms.filter((x) => x.subjectId === 'achair1' && x.family === 'dining.seat');
    expect(t.length).toBeGreaterThan(0);
    expect(t.some((x) => x.tier !== 'ok' && x.tier !== 'unplaced')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('de-duplication (chains, nightstands, extras, superseded)', () => {
  it('a legacy chain with several breached steps yields ONE term (the lowest chain position)', () => {
    // Coffee far beside the sofa: the coffeeGap chain breaches several steps for the same (rule, sofa, coffee).
    const base = livingRoom({ coffee: true });
    const s = scenario('coffee-chain', base, { seatingIntent: 'tv' });
    const c = candidate('far', placeItem(base, 'coffee', 5.3, 1.2, H), s.room);
    const ev = evaluateRelationGraph(s.graph, c.scene, { room: s.room, products: SCENE_PRODUCTS, mode: 'full', geometric: false, seatingIntent: 'tv' });
    const nonOk = ev.edges.filter((r) => r.tier !== 'ok' && r.tier !== 'na' && r.chainKey?.startsWith('seating.coffeeGap|sofa|'));
    expect(nonOk.length).toBeGreaterThanOrEqual(2);
    const o = objOf(s, c);
    const terms = o.terms.filter((t) => t.chainKey === nonOk[0]!.chainKey);
    expect(terms).toHaveLength(1);
    const byId = new Map(s.graph.edges.map((e) => [e.id, e.templateId]));
    const chainOf = (edgeId: string) => RELATION_TEMPLATES.find((t) => t.id === byId.get(edgeId))!.legacy!.chain!;
    expect(chainOf(terms[0]!.edgeId)).toBe(Math.min(...nonOk.map((r) => chainOf(r.edgeId))));
    const later = nonOk.find(r => chainOf(r.edgeId) !== chainOf(terms[0]!.edgeId))!;
    const injected = { ...ev, edges: ev.edges.map(r => r.chainKey !== later.chainKey ? r
      : { ...r, tier: r === later ? 'floor' as const : 'comfort' as const }) };
    const worst = layoutObjectiveOf(s.graph, c, prepareObjective(s.graph, s.policy, s.ctx, [c]), injected);
    expect(worst.terms.find(t => t.chainKey === later.chainKey)?.edgeId).toBe(later.edgeId);
    // Every chain key appears at most once among the terms.
    expect(new Set(o.terms.map((t) => t.chainKey)).size).toBe(o.terms.length);
  });

  it('reports an unmeasured unsupported item as partially evaluated', () => {
    const unknowns = unknownScene();
    const items = unknowns.baseline.filter(i => i.id === 'tall');
    const s = scenario('solo unknown', items);
    const result = objOf(s, candidate('solo', items, s.room));
    expect(result.coverage).toMatchObject({ outcome: 'partial', measuredTerms: 0, unsupportedIds: ['tall'] });
    expect(result.presentation).toBe(0);
  });

  it('a nightstand pair gives one bed.nightstand subject per bed', () => {
    const s = bedroomScene();
    const o = objOf(s, s.c.nsFar!);
    const ev = evaluateRelationGraph(s.graph, s.c.nsFar!.scene, { room: s.room, products: SCENE_PRODUCTS, mode: 'full', geometric: false });
    const beside = new Set(s.graph.edges.filter((e) => e.templateId === 'beside:bedside>bed').map((e) => e.id));
    expect(ev.edges.filter((r) => beside.has(r.edgeId) && r.tier !== 'ok').length).toBe(2);
    expect(o.terms.filter((t) => t.family === 'bed.nightstand')).toHaveLength(1);
  });

  it('extras weigh 0 and change no key; superseded edges are never scored', () => {
    const s = unknownScene();
    for (const c of [s.c.baseline!, s.c.unknownMoved!]) {
      const prep = prepareObjective(s.graph, s.policy, s.ctx, [c]);
      const ev = evaluateRelationGraph(s.graph, c.scene, { room: s.room, products: SCENE_PRODUCTS, mode: 'full', geometric: c.geometric });
      const o = layoutObjectiveOf(s.graph, c, prep, ev);
      for (const t of o.terms.filter((x) => x.family === 'extra')) expect(t.weight).toBe(0);
      const extraIds = new Set(s.graph.edges.filter((e) => familyOf(e.templateId) === 'extra').map((e) => e.id));
      const noExtras = layoutObjectiveOf(s.graph, c, prep, { ...ev, edges: ev.edges.filter((r) => !extraIds.has(r.edgeId)) });
      expect(noExtras.key).toEqual(o.key);
      const bound = new Set(s.graph.edges.filter((e) => e.status === 'bound').map((e) => e.id));
      for (const t of o.terms) expect(bound.has(t.edgeId)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('cells, saturation and normalisation', () => {
  it('per-(group, family) cells: more well-placed chairs never hide one bad chair (agg >= alpha * s_bad); two tables = two cells', () => {
    const r = room(6, 5);
    const aggOfBad = (n: number) => {
      const base = diningAt('', 3, 2.5, n);
      const s = scenario(`chairs-${n}`, base, { room: r });
      const o = objOf(s, candidate('bad', moveItem(base, 'chair1', 0, 0, P), r));
      const bad = o.terms.find((t) => t.subjectId === 'chair1' && t.tier !== 'ok')!;
      const cell = o.breakdown.families.find((c) => c.family === 'dining.seat')!;
      return { o, bad, cell };
    };
    const two = aggOfBad(2), six = aggOfBad(6);
    for (const x of [two, six]) {
      expect(x.cell.agg).toBeGreaterThanOrEqual(OBJECTIVE_CONFIG.aggregationAlpha * x.bad.value01 * OBJECTIVE_CONFIG.tierWeight[x.bad.tier as 'floor'] - 1e-12);
      expect(x.o.key.floorCells).toBe(two.o.key.floorCells);
    }
    expect(six.cell.n).toBeGreaterThan(two.cell.n);
    const t = multipleTables();
    const o = objOf(t, t.c.oneBadEach!);
    expect(o.breakdown.families.filter((c) => c.family === 'dining.seat')).toHaveLength(2);
    expect(o.key.floorCells).toBe(2);
    expect(objOf(t, t.c.twoBadOne!).key.floorCells).toBe(1);
  });

  it('severe violations stay distinguishable after saturation: raw magnitude kept, value01 and floorExcessQ strictly larger', () => {
    const mild = livingIn(6, 5, 0.9), severe = livingIn(6, 5, 2.4);
    const om = objOf(mild, mild.c.baseline!), os = objOf(severe, severe.c.baseline!);
    const vm = om.terms.find((t) => t.templateId === 'faces:viewer>focal')!, vs = os.terms.find((t) => t.templateId === 'faces:viewer>focal')!;
    expect(vm.tier).toBe('floor');
    expect(vs.tier).toBe('floor');
    expect(vs.magnitude).toBeGreaterThan(vm.magnitude);
    expect(vs.value01).toBeGreaterThan(vm.value01);
    expect(vs.value01).toBeLessThan(1);
    expect(vm.value01).toBeCloseTo(vm.magnitude / (vm.magnitude + 1), 12);
    expect(os.key.floorExcessQ).toBeGreaterThan(om.key.floorExcessQ);
    expect(os.breakdown.floor.excess).toBeGreaterThan(om.breakdown.floor.excess);
  });

  it('room size: the same relative arrangement in a 6x5 and a 9x5 room (shifted 1.5 m) scores the same comfort and presentation band', () => {
    const shift = (s: Scenario, dx: number) => s.baseline.map((i) => ({ ...i, position: { ...i.position, x: i.position.x + dx } }));
    const small = livingIn(6, 5, 0.5), big = livingIn(9, 5, 0.5);
    const os = objOf(small, small.c.baseline!);
    const bigShifted = candidate('b', shift(big, 1.5), big.room, { baseline: true });
    const bigScen = scenario('big', bigShifted.scene.items, { room: big.room, seatingIntent: 'tv' });
    const ob = objOf(bigScen, bigShifted);
    expect(head(ob)).toEqual(head(os));
    expect(Math.abs(ob.key.comfort - os.key.comfort)).toBeLessThan(OBJECTIVE_CONFIG.epsilon.comfortAbs);
    expect(Math.floor(ob.presentation / 20)).toBe(Math.floor(os.presentation / 20));
  });

  it('cross-group terms get an x: group key; separation is one zones cell', () => {
    const s = exact7Floor();
    const o = objOf(s, s.c.floorOff!);
    const sep = o.terms.find((t) => t.templateId === 'separation:group<>group')!;
    expect(sep.groupKey.startsWith('x:')).toBe(true);
    expect(sep.family).toBe('zones');
  });

  it('displacement: 0 for the baseline; 0.25 m equals 15 deg on the shared scale; new items are not counted', () => {
    const s = lockedScene();
    expect(objOf(s, s.c.baseline!).key.displacement).toBe(0);
    const dm = objOf(s, candidate('m', moveItem(s.baseline, 'armchair-2', 0, 0.25), s.room)).key.displacement;
    const dd = objOf(s, candidate('d', moveItem(s.baseline, 'armchair-2', 0, 0, (15 * P) / 180), s.room)).key.displacement;
    expect(dm).toBeGreaterThan(0);
    expect(dm).toBeCloseTo(dd, 9);
    const m = missingScene();
    expect(objOf(m, m.c.full!).key.displacement).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('uncertain roles and policies', () => {
  it('heuristic (unregistered) items never hard-fail', () => {
    const s = unknownScene();
    const o = objOf(s, s.c.unknownMoved!);
    expect(floorTerms(o).some((t) => t.itemIds.some((id) => ['tall', 'flat', 'kids'].includes(id)))).toBe(false);
  });

  it('FOCAL_TIE (two TVs, no poses): the focal floor is demoted to comfort ("unresolved"), never L4', () => {
    const s = twoFocalsNew();
    expect(s.graph.unresolved.some((u) => u.code === 'FOCAL_TIE')).toBe(true);
    const turned = candidate('turned', moveItem(twoFocals(), 'sofa', 0, 0, P), s.room);
    const o = objOf(s, turned, [s.c.a!, turned]);
    const view = o.terms.filter((t) => t.family === 'seating.view');
    expect(view.some((t) => t.demoted === 'unresolved' && t.tier === 'comfort')).toBe(true);
    expect(view.some((t) => t.tier === 'floor')).toBe(false);
  });

  it('a deferred focal graph (legacyBestView, no poses) demotes every focal-target floor in every candidate', () => {
    const items = livingRoom({ coffee: true });
    const g = buildRelationGraph({ entities: items.map(entityOf), products: SCENE_PRODUCTS, baseline: scene([]), relations: [],
      intent: { mode: 'full', scopeIds: new Set(items.map((i) => i.id)), lockedIds: new Set() }, options: LEGACY_GRAPH_OPTIONS });
    expect(g.focalBinding).toBe('deferred');
    const base = scenario('deferred', items);
    const s = { ...base, graph: g, ctx: { ...base.ctx, baseline: scene([]) } };
    const turned = candidate('t', moveItem(items, 'sofa', 0, 0, 2.4), s.room);
    const prep = prepareObjective(g, s.policy, s.ctx, [turned]);
    expect(prep.deferredFocal).toBe(true);
    const o = layoutObjectiveOf(g, turned, prep);
    const focal = o.terms.filter((t) => ['faces:viewer>focal', 'distanceBand:viewer>focal', 'sightLine:viewer>focal', 'faces:seat>focal.comfort'].includes(t.templateId));
    expect(focal.filter(t => t.measured !== undefined)).toHaveLength(0);
    expect(focal.some((t) => t.tier === 'floor')).toBe(false);
  });

  it('targeted: an unrelated pre-existing defect is ignored, but counted when the candidate makes it worse', () => {
    const s = targetedScene();
    const policy = { ...s.policy, scope: new Set(['armchair-2', 'dchair1']) };
    const t = { ...s, policy };
    const pre = objOf(t, s.c.moved!).terms.filter((x) => x.subjectId === 'dchair1' && x.status);
    expect(pre.length).toBeGreaterThan(0);
    expect(pre.every((x) => x.status === 'preexisting' && x.tier === 'ok')).toBe(true);
    const worse = candidate('worse', placeItem(moveItem(s.baseline, 'armchair-2', 0, 0.6), 'dchair1', 2.2, 1.3, H), s.room);
    const o = objOf(t, worse);
    expect(o.terms.some((x) => x.subjectId === 'dchair1' && (x.status === 'worse' || x.status === 'new'))).toBe(true);
  });

  it('full mode counts a violation present at input (no exemption)', () => {
    const s = scenario('full-turned', moveItem(livingRoom({ coffee: true }), 'sofa', 0, 0, 2.4), { seatingIntent: 'tv' });
    const o = objOf(s, candidate('baseline', s.baseline, s.room, { baseline: true }));
    expect(o.key.floorSubjects).toBeGreaterThan(0);
    expect(o.terms.every((t) => t.status === undefined)).toBe(true);
  });

  it('regressions: an edge ok at an admissible baseline that turns floor is counted (O4 traced), only with preserveSatisfiedEdges', () => {
    const s = exact7Floor();
    const o = objOf(s, s.c.floorOff!);
    expect(o.key.regressions).toBe(o.breakdown.floor.regressions.length);
    expect(o.key.regressions).toBeGreaterThan(0);
    const off = { ...s, policy: { ...s.policy, preserveSatisfiedEdges: false } };
    expect(objOf(off, s.c.floorOff!).key.regressions).toBe(0);
  });

  it('floor before comfort: a candidate with a floor but less comfort loss loses to one without floors (pairwise)', () => {
    const s = exact7Floor();
    const ob = objOf(s, s.c.baseline!), of = objOf(s, s.c.floorOff!);
    expect(ob.key.floorSubjects).toBe(0);
    expect(of.key.floorSubjects).toBeGreaterThanOrEqual(3);
    expect(compareLayouts(s.graph, s.c.floorOff!, s.c.baseline!, s.policy, s.ctx)).toMatchObject({ winner: 'b', decidedBy: 'floor' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('legacy parity hook, presentation, compareLayouts', () => {
  it('legacyKey equals the compareLayoutQuality input of the legacy gate (LEGACY options) on the exact-7 starts and finals', () => {
    for (const make of [exact7Good, exact7Bad, exact7Floor]) {
      const s = make();
      const items = s.baseline;
      const g = buildRelationGraph({ entities: items.map(entityOf), products: SCENE_PRODUCTS, baseline: scene(items), relations: [],
        intent: { mode: 'rearrange', scopeIds: s.policy.scope, lockedIds: new Set() }, options: LEGACY_GRAPH_OPTIONS });
      for (const c of Object.values(s.c)) {
        const prep = prepareObjective(g, s.policy, s.ctx, [c]);
        const o = layoutObjectiveOf(g, c, prep);
        const fq = evaluateLayoutQuality(c.scene, { room: s.room, products: SCENE_PRODUCTS, mode: 'full', geometric: c.geometric });
        expect(o.legacyKey[0]).toBe(fq.geometric.ok ? 1 : 0);
        expect(o.legacyKey[1]).toBe(fq.metrics.floorCount);
        expect(o.legacyKey[2]).toBeCloseTo(fq.metrics.floorExcess, 9);
        expect(o.legacyKey[3]).toBe(fq.metrics.comfortCount);
      }
    }
  });

  it('presentation bands follow the level order (0 invalid, 1-39 unmet, 40-59 floor, 60-100 acceptable) and are derived only', () => {
    const k = { invalid: 0 as const, newHardIssues: 0, restrictionBreaches: 0, requestUnmet: 0 as const, missingRequired: 0, missingOptional: 0,
      missingOptionalWeightQ: 0, floorCells: 0, floorSubjects: 0, regressions: 0, floorExcessQ: 0, comfort: 0, displacement: 0 };
    expect(presentationOf({ ...k, invalid: 1 }, 1)).toBe(0);
    expect(presentationOf({ ...k, restrictionBreaches: 1 }, 1)).toBe(0);
    expect(presentationOf({ ...k, missingRequired: 1 }, 1)).toBe(39);
    expect(presentationOf({ ...k, missingRequired: 1, comfort: 1 }, 1)).toBe(1);
    expect(presentationOf({ ...k, floorSubjects: 1, comfort: 0.99 }, 1)).toBeGreaterThanOrEqual(40);
    expect(presentationOf({ ...k, floorSubjects: 1 }, 1)).toBe(59);
    expect(presentationOf({ ...k, comfort: 0.999 }, 1)).toBeGreaterThanOrEqual(60);
    expect(presentationOf(k, 1)).toBe(100);
    expect(presentationOf(k, 0)).toBe(0);
    const s = exact7Floor();
    const ob = objOf(s, s.c.baseline!), of = objOf(s, s.c.floorOff!);
    expect(ob.presentation).toBeGreaterThanOrEqual(60);
    expect(of.presentation).toBeGreaterThanOrEqual(40);
    expect(of.presentation).toBeLessThan(60);
    expect(objOf(s, candidate('inv', s.baseline, s.room, { status: 'INVALID_INPUT' })).presentation).toBe(0);
  });

  it('compareLayouts is selectLayout([a, b]) (delegates to the selector), symmetric in winner', () => {
    const s = exact7Floor();
    const ab = compareLayouts(s.graph, s.c.baseline!, s.c.floorOff!, s.policy, s.ctx);
    expect(ab).toEqual(comparePair(s.graph, s.c.baseline!, s.c.floorOff!, s.policy, s.ctx));
    const ba = compareLayouts(s.graph, s.c.floorOff!, s.c.baseline!, s.policy, s.ctx);
    expect(ab.winner).toBe('a');
    expect(ba.winner).toBe('b');
    expect(ab.decidedBy).toBe(ba.decidedBy);
    expect(compareLayouts(s.graph, s.c.baseline!, s.c.baseline!, s.policy, s.ctx).winner).toBe('tie');
  });
});
