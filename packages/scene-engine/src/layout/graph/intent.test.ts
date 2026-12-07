import { describe, expect, it } from 'vitest';
import { DestinationSchema, destinationInconsistency, displacementFrame, type LayoutRelation } from '../relations';
import { optimizeLayout } from '../search/optimizer';
import { heldStill, destinationGap, destinationOffsets, directionVector, effectiveProhibitions, evaluateDestination, intentOutcomeOf, preferredStepM, prohibitionBreach } from './intent';
import { candidate, placeItem, scenario } from './objective.scenes.fixture';
import { layoutObjectiveOf, prepareObjective } from './objective';
import { selectLayout } from './select';
import { item, room, scene } from './testKit';
import type { IntentSafety, ObjectiveContext, PreservationPolicy } from './types';

const office = room(6, 5);
const layoutOf = (category: string) => [
  item('moved', category, 2.4, 2.75, 0),
  item('reference', 'shelf', 4.75, 2.75, 0),
  item('other', 'sofa', 0.9, 2.75, 0),
];

function setup(category: string, r: Omit<LayoutRelation, 'item'>) {
  const start = layoutOf(category);
  const facts = scenario('targeted destination', start, { room: office, required: ['moved'],
    policy: { mode: 'targeted', scope: ['moved'], targeted: ['moved'], referenceId: 'reference', locked: ['other', 'reference'] } });
  const ctx: ObjectiveContext = { ...facts.ctx, targetRelations: [{ item: 'moved', ...r }],
    targetZones: [{ id: 'dest', polygon: [[2.3, 1.75], [2.7, 1.75], [2.7, 3.75], [2.3, 3.75]] }] };
  return { ...facts, ctx, start };
}

describe('targeted destination semantics', () => {
  it.each([
    { category: 'coffee', kind: 'closer', x: 2.45, wrongX: 2.35 },
    { category: 'deskChair', kind: 'farther', x: 2.35, wrongX: 2.45 },
  ] as const)('compares $kind against the starting footprint gap for $category', ({ category, kind, x, wrongX }) => {
    const s = setup(category, { destination: [{ kind, referenceId: 'reference' }] });
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, 2.75)), 'moved', 'reference').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', wrongX, 2.75)), 'moved', 'reference').status).toBe('unmet');
  });

  it('measures a 10 cm translation from baseline and requires the requested direction', () => {
    const s = setup('desk', { destination: [{ kind: 'displacement', referenceId: 'reference', direction: 'toward', distanceM: 0.10 }] });
    const at = (x: number, z: number) => evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, z)), 'moved').status;
    expect(at(2.5, 2.75)).toBe('satisfied');
    expect(at(2.45, 2.75)).toBe('partial');
    expect(at(2.3, 2.75)).toBe('unmet');
    expect(at(2.4, 2.85)).toBe('unmet');
  });

  it('uses an absolute footprint gap for a specified distance, independently of proximity', () => {
    const baseline = setup('table', {});
    const gap = destinationGap(baseline.ctx, baseline.ctx.baseline, baseline.start[0]!, baseline.start[1]!)!;
    const s = setup('table', { destination: [{ kind: 'distance', referenceId: 'reference', distanceM: gap - 0.1 }] });
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.5, 2.75)), 'moved', 'reference').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved', 'reference').status).toBe('unmet');
  });

  it('evaluates between along both references and rejects off-axis points', () => {
    const s = setup('berjer', { destination: [{ kind: 'between', referenceId: 'reference', otherReferenceId: 'other' }] });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('satisfied');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.4, 3.1)), 'moved').status).toBe('unmet');
  });

  it('distinguishes zone centering from zone membership and reports a missing zone', () => {
    const s = setup('desk', { centeredOn: { type: 'zone', zoneId: 'dest' }, zone: 'dest' });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('unmet');
    expect(evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', 2.5, 2.75)), 'moved').status).toBe('satisfied');
    expect(evaluateDestination({ ...s.ctx, targetZones: [] }, s.ctx.baseline, 'moved')).toMatchObject({
      status: 'unsupported', unsupportedPredicates: ['centeredOn'],
    });
  });

  it('does not add an implicit near to an explicit positional clause, but does to a bare targeted move', () => {
    const centred = setup('desk', { centeredOn: { type: 'zone', zoneId: 'dest' }, zone: 'dest' });
    const atCentre = scene(placeItem(centred.start, 'moved', 2.5, 2.75));
    expect(evaluateDestination(centred.ctx, atCentre, 'moved', 'reference')).toMatchObject({ status: 'satisfied', unsupportedPredicates: [] });
    expect(evaluateDestination(centred.ctx, centred.ctx.baseline, 'moved', 'reference').status).toBe('unmet');
    // plain zone membership is not positional: the implicit near still applies.
    const faced = setup('desk', { zone: 'dest' });
    const inZone = scene(placeItem(faced.start, 'moved', 2.5, 2.75));
    expect(evaluateDestination(faced.ctx, inZone, 'moved').status).toBe('satisfied');
    expect(evaluateDestination(faced.ctx, inZone, 'moved', 'reference').status).toBe('partial');
    const bare = setup('desk', {});
    expect(evaluateDestination(bare.ctx, bare.ctx.baseline, 'moved', 'reference').status).toBe('unmet');
    expect(evaluateDestination(bare.ctx, scene(placeItem(bare.start, 'moved', 4.2, 2.75)), 'moved', 'reference').status).toBe('satisfied');
  });

  it('distinguishes a distance beyond the room diagonal from a searched but unmet destination', () => {
    const s = setup('deskChair', { destination: [{ kind: 'distance', referenceId: 'reference', distanceM: 12 }] });
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved').status).toBe('infeasible');
  });

  it('selects a directed 10 cm move over the baseline and preserves both locked references', () => {
    const s = setup('deskChair', { destination: [{ kind: 'displacement', distanceM: 0.10, referenceId: 'reference', direction: 'toward' }] });
    const seed = { ...candidate('baseline', s.start, s.room, { baseline: true }), payload: null };
    const result = optimizeLayout({ seed, graph: s.graph, ctx: s.ctx, policy: s.policy });
    const chosen = selectLayout([seed, ...result.candidates], s.graph, s.policy, s.ctx).winner;
    expect(chosen.objective.breakdown.completeness.targetStatus).toBe('satisfied');
    expect(chosen.scene.items.find(x => x.id === 'moved')?.position.x).toBeCloseTo(2.5);
    expect(chosen.scene.items.filter(x => x.id !== 'moved')).toEqual(s.start.slice(1));
    expect(chosen.geometric.unreachableOpeningIds).toEqual([]);
    expect(chosen.objective.key.newHardIssues).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// S1.2: vague amounts, directions, preference-aware selection, outcome status
// ---------------------------------------------------------------------------------------------------------------------------------
describe('S1.2 vague amounts and directions', () => {
  it('maps the amounts to the provisional preference targets (absent = default)', () => {
    expect([undefined, 'slight', 'little', 'default', 'significant'].map(a => preferredStepM(a as never))).toEqual([0.2, 0.05, 0.1, 0.2, 0.3]);
  });

  it('measures progress against the baseline gap, reports preferred vs achieved, and meets the request at 5 mm', () => {
    const s = setup('coffee', { destination: [{ kind: 'closer', referenceId: 'reference', amount: 'significant' }] });
    const gap0 = destinationGap(s.ctx, s.ctx.baseline, s.start[0]!, s.start[1]!)!;
    const at = (x: number) => evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, 2.75)), 'moved');
    const small = at(2.4 + 0.01);
    expect(small.status).toBe('satisfied');
    expect(small.measures).toEqual([{ itemId: 'moved', operation: 'closer', preferredM: 0.3, achievedM: expect.closeTo(0.01, 6) }]);
    expect(small.preferenceErrorM).toBeCloseTo(0.29, 6);
    const exact = at(2.4 + 0.3);
    expect(exact.preferenceErrorM).toBeCloseTo(0, 6);
    expect(gap0).toBeGreaterThan(0.3);
    expect(at(2.4 + 0.004).status).toBe('partial');
  });

  it('intentOutcomeOf: satisfied, reduced below 80 % of the preferred amount, and the failure statuses', () => {
    const m = (achievedM: number) => [{ itemId: 'a', operation: 'closer' as const, preferredM: 0.2, achievedM }];
    expect(intentOutcomeOf('satisfied', m(0.2))?.status).toBe('satisfied');
    expect(intentOutcomeOf('satisfied', m(0.16))?.status).toBe('satisfied');
    expect(intentOutcomeOf('satisfied', m(0.159))?.status).toBe('reduced');
    expect(intentOutcomeOf('satisfied', [{ itemId: 'a', operation: 'displacement', requestedM: 0.1, achievedM: 0.1 }])?.status).toBe('satisfied');
    expect(intentOutcomeOf('partial', m(0.05))?.status).toBe('partial');
    expect(intentOutcomeOf('unmet', m(0))?.status).toBe('unresolved');
    expect(intentOutcomeOf('infeasible', m(0))?.status).toBe('infeasible');
    expect(intentOutcomeOf('satisfied', [])).toBeUndefined();
  });

  it('view frame: forward (sin t, cos t), right (-cos t, sin t); unsupported without a heading, never guessed', () => {
    const s = setup('desk', { destination: [{ kind: 'displacement', direction: 'right', amount: 'little' }] });
    const d = s.ctx.targetRelations![0]!.destination![0]! as Extract<NonNullable<typeof s.ctx.targetRelations>[0]['destination'], unknown>[0] & { kind: 'displacement' };
    const start = s.start[0]!;
    const near = (v: readonly number[] | undefined, x: number, z: number) => { expect(v?.[0]).toBeCloseTo(x, 9); expect(v?.[1]).toBeCloseTo(z, 9); };
    const at = (heading: number, direction: 'left' | 'right' | 'forward' | 'backward') =>
      directionVector({ ...s.ctx, viewHeadingRad: heading }, { ...d, direction }, start);
    near(at(0, 'forward'), 0, 1); near(at(0, 'backward'), 0, -1); near(at(0, 'right'), -1, 0); near(at(0, 'left'), 1, 0);
    near(at(Math.PI / 2, 'forward'), 1, 0); near(at(Math.PI / 2, 'right'), 0, 1); near(at(Math.PI, 'right'), 1, 0);
    expect(directionVector(s.ctx, d, start)).toBeUndefined();
    expect(evaluateDestination(s.ctx, s.ctx.baseline, 'moved')).toMatchObject({ status: 'unsupported' });
    expect(evaluateDestination({ ...s.ctx, viewHeadingRad: Number.NaN }, s.ctx.baseline, 'moved')).toMatchObject({ status: 'unsupported' });
  });

  it('world frame uses the room summary compass: north = -z, east = +x', () => {
    const s = setup('desk', { destination: [{ kind: 'displacement', direction: 'north', distanceM: 0.2 }] });
    const at = (x: number, z: number) => evaluateDestination(s.ctx, scene(placeItem(s.start, 'moved', x, z)), 'moved');
    expect(at(2.4, 2.55)).toMatchObject({ status: 'satisfied', measures: [{ operation: 'displacement', frame: 'world', direction: 'north', requestedM: 0.2 }] });
    expect(at(2.4, 2.95).status).toBe('unmet');
    expect(at(2.6, 2.75).status).toBe('unmet');
  });

  it('a view-frame vague clause: met by a clean 5 mm movement, ranked by distance from the preferred amount', () => {
    const s = setup('desk', { destination: [{ kind: 'displacement', direction: 'forward', amount: 'little' }] });
    const ctx = { ...s.ctx, viewHeadingRad: Math.PI / 2 };
    const at = (x: number, z = 2.75) => evaluateDestination(ctx, scene(placeItem(s.start, 'moved', x, z)), 'moved');
    expect(at(2.4 + 0.1)).toMatchObject({ status: 'satisfied', preferenceErrorM: expect.closeTo(0, 6) });
    expect(at(2.4 + 0.02)).toMatchObject({ status: 'satisfied', preferenceErrorM: expect.closeTo(0.08, 6) });
    expect(at(2.4 + 0.1, 2.9).status).toBe('partial');
    expect(at(2.4 - 0.1).status).toBe('unmet');
    const offsets = destinationOffsets(ctx, s.start[0]!);
    expect(offsets[0]?.[0]).toBeCloseTo(0.1, 9);
    expect(offsets.map(o => Math.round(o[0] * 1000))).toEqual([100, 75, 125, 50, 150]);
  });

  it('selection prefers the movement closest to the preferred amount over the least movement, and floor still dominates', () => {
    for (const [amount, want] of [['slight', 0.05], ['little', 0.10], ['default', 0.20], ['significant', 0.30]] as const) {
      const s = setup('deskChair', { destination: [{ kind: 'closer', referenceId: 'reference', amount }] });
      const seed = { ...candidate('baseline', s.start, s.room, { baseline: true }), payload: null };
      const result = optimizeLayout({ seed, graph: s.graph, ctx: s.ctx, policy: s.policy });
      const chosen = selectLayout([seed, ...result.candidates], s.graph, s.policy, s.ctx).winner;
      const gap0 = destinationGap(s.ctx, s.ctx.baseline, s.start[0]!, s.start[1]!)!;
      const moved = chosen.scene.items.find(x => x.id === 'moved')!;
      const progress = gap0 - destinationGap(s.ctx, chosen.scene, moved, chosen.scene.items.find(x => x.id === 'reference')!)!;
      expect(progress, amount).toBeCloseTo(want, 2);
      expect(chosen.objective.breakdown.completeness.targetStatus).toBe('satisfied');
      expect(chosen.objective.breakdown.completeness.intent?.[0]).toMatchObject({ operation: 'closer', preferredM: want });
    }
  });
});

describe('S1.2 destination schema', () => {
  const code = (d: unknown) => { const parsed = DestinationSchema.safeParse(d); return parsed.success ? destinationInconsistency(parsed.data) ?? 'ok' : 'SHAPE'; };
  it('accepts amounts on closer / farther and directional displacements, infers the frame', () => {
    expect(code({ kind: 'closer', referenceId: 'r', amount: 'slight' })).toBe('ok');
    expect(code({ kind: 'farther', referenceId: 'r' })).toBe('ok');
    expect(code({ kind: 'displacement', direction: 'left', amount: 'little' })).toBe('ok');
    expect(code({ kind: 'displacement', direction: 'north', distanceM: 0.3, frame: 'world' })).toBe('ok');
    expect(code({ kind: 'displacement', direction: 'toward', referenceId: 'r', distanceM: 0.1 })).toBe('ok');
    expect(displacementFrame({ direction: 'forward' })).toBe('view');
    expect(displacementFrame({ direction: 'east' })).toBe('world');
    expect(displacementFrame({ direction: 'away' })).toBe('reference');
    expect(displacementFrame({})).toBeUndefined();
  });
  it('rejects inconsistent combinations', () => {
    expect(code({ kind: 'displacement', direction: 'left' })).toBe('DISTANCE_XOR_AMOUNT');
    expect(code({ kind: 'displacement', direction: 'left', distanceM: 0.1, amount: 'little' })).toBe('DISTANCE_XOR_AMOUNT');
    expect(code({ kind: 'displacement', amount: 'little' })).toBe('AMOUNT_NEEDS_DIRECTION');
    expect(code({ kind: 'displacement', distanceM: 0.1, frame: 'view' })).toBe('FRAME_NEEDS_DIRECTION');
    expect(code({ kind: 'displacement', direction: 'left', distanceM: 0.1, frame: 'world' })).toBe('FRAME_DIRECTION_MISMATCH');
    expect(code({ kind: 'displacement', direction: 'toward', distanceM: 0.1 })).toBe('REFERENCE_NEEDS_REFERENCE');
    expect(code({ kind: 'displacement', direction: 'left', distanceM: 0.1, referenceId: 'r' })).toBe('FRAME_REFERENCE_MISMATCH');
    expect(code({ kind: 'closer', referenceId: 'r', amount: 'huge' })).toBe('SHAPE');
    expect(code({ kind: 'displacement', direction: 'up', distanceM: 0.1 })).toBe('SHAPE');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// S1.2.1: user prohibitions are hard restrictions (L2): a violating candidate can never win, the baseline stays
// ---------------------------------------------------------------------------------------------------------------------------------
describe('S1.2.1 prohibitions are restrictions, not preferences', () => {
  const GAP_X = (x: number) => x; // the moved item starts at x = 2.4, the reference stands at 4.75: +x is toward the reference
  function guarded(r: Omit<LayoutRelation, 'item'>, safety: IntentSafety, ctxExtra: Partial<ObjectiveContext> = {}) {
    const s = setup('coffee', r);
    const policy: PreservationPolicy = { ...s.policy, targeted: { ...s.policy.targeted!, safety } };
    const ctx = { ...s.ctx, ...ctxExtra };
    const at = (name: string, x: number, z = 2.75, rotation?: number) => candidate(name, placeItem(s.start, 'moved', GAP_X(x), z, rotation), s.room);
    const base = candidate('baseline', s.start, s.room, { baseline: true });
    const objective = (c: ReturnType<typeof at>) => layoutObjectiveOf(s.graph, c, prepareObjective(s.graph, policy, ctx, [base, c]));
    const select = (...cs: ReturnType<typeof at>[]) => selectLayout([{ ...base, payload: null }, ...cs.map(c => ({ ...c, payload: null }))], s.graph, policy, ctx);
    return { s, policy, ctx, at, base, objective, select };
  }

  it('notCloser: a candidate whose footprint gap shrinks by more than 5 mm breaches L2 and can never win, even though the model asked for closer', () => {
    const g = guarded({ destination: [{ kind: 'closer', referenceId: 'reference' }] }, { prohibitions: [{ kind: 'notCloser' }] });
    const closer = g.at('closer', 2.6), tiny = g.at('tiny', 2.4 + 0.004), farther = g.at('farther', 2.3);
    expect(g.objective(closer).breakdown.restrictions.prohibited).toEqual(['moved']);
    expect(g.objective(closer).key.restrictionBreaches).toBe(1);
    expect(g.objective(tiny).breakdown.restrictions.prohibited).toBeUndefined();
    expect(g.objective(farther).breakdown.restrictions.prohibited).toBeUndefined();
    const winner = g.select(closer).winner;
    expect(winner.id).not.toBe(closer.id);
    expect(winner.scene.items.find(i => i.id === 'moved')!.position.x).toBeLessThanOrEqual(2.4 + TARGET);
  });

  it('notFarther breaches when the gap grows; a farther candidate under notCloser is fine', () => {
    const g = guarded({}, { prohibitions: [{ kind: 'notFarther' }] });
    expect(g.objective(g.at('far', 2.2)).breakdown.restrictions.prohibited).toEqual(['moved']);
    expect(g.objective(g.at('near', 2.5)).breakdown.restrictions.prohibited).toBeUndefined();
  });

  it('notDirection: movement along the direction beyond 5 mm breaches; a world direction needs no heading, a view direction does', () => {
    const world = guarded({}, { prohibitions: [{ kind: 'notDirection', direction: 'east' }] });
    expect(world.objective(world.at('east', 2.6)).breakdown.restrictions.prohibited).toEqual(['moved']);
    expect(world.objective(world.at('west', 2.2)).breakdown.restrictions.prohibited).toBeUndefined();
    expect(world.objective(world.at('north', 2.4, 2.55)).breakdown.restrictions.prohibited).toBeUndefined();
    // forward = (sin t, cos t); heading pi/2 makes +x forward
    const view = guarded({}, { prohibitions: [{ kind: 'notDirection', direction: 'forward' }] }, { viewHeadingRad: Math.PI / 2 });
    expect(view.objective(view.at('fwd', 2.6)).breakdown.restrictions.prohibited).toEqual(['moved']);
    expect(view.objective(view.at('back', 2.2)).breakdown.restrictions.prohibited).toBeUndefined();
    const blind = guarded({}, { prohibitions: [{ kind: 'notDirection', direction: 'forward' }] });
    expect(blind.objective(blind.at('fwd', 2.6)).breakdown.restrictions.prohibited).toBeUndefined(); // unmeasurable without a heading
  });

  it('noMove: any translation or rotation beyond the locked-pose epsilon breaches; the baseline wins and the target is not evaluated for a destination', () => {
    const g = guarded({ destination: [{ kind: 'closer', referenceId: 'reference' }] }, { prohibitions: [{ kind: 'noMove' }] });
    for (const c of [g.at('t', 2.6), g.at('z', 2.4, 2.95), g.at('r', 2.4, 2.75, 0.2)]) expect(g.objective(c).breakdown.restrictions.prohibited, c.id).toEqual(['moved']);
    const winner = g.select(g.at('t', 2.6), g.at('z', 2.4, 2.95), g.at('r', 2.4, 2.75, 0.2)).winner;
    expect(winner.isBaseline).toBe(true);
    // staying put is what was asked: no unmet request, no destination evaluation
    const stay = g.objective(g.base);
    expect(stay.key.requestUnmet).toBe(0);
    expect(stay.key.restrictionBreaches).toBe(0);
    expect(stay.breakdown.completeness.targetStatus).toBe('satisfied');
    expect(stay.breakdown.completeness.intent).toBeUndefined();
  });

  it('a recovery holds every target still, like noMove', () => {
    const g = guarded({ destination: [{ kind: 'closer', referenceId: 'reference' }] }, { prohibitions: [], recovery: { reason: 'AMBIGUOUS_INSTRUCTION' } });
    expect(g.objective(g.at('t', 2.6)).breakdown.restrictions.prohibited).toEqual(['moved']);
    expect(g.select(g.at('t', 2.6)).winner.isBaseline).toBe(true);
    expect(effectiveProhibitions({ prohibitions: [], recovery: { reason: 'x' } })).toEqual([{ kind: 'noMove' }]);
  });

  it('the holder is live: a recovery set after the policy was built takes effect', () => {
    const safety: IntentSafety = { prohibitions: [] };
    const g = guarded({ destination: [{ kind: 'closer', referenceId: 'reference' }] }, safety);
    expect(g.objective(g.at('t', 2.6)).breakdown.restrictions.prohibited).toBeUndefined();
    safety.recovery = { reason: 'PROHIBITED_BY_USER' };
    expect(g.objective(g.at('t', 2.6)).breakdown.restrictions.prohibited).toEqual(['moved']);
  });

  it('noMove with turnOk (FIX-01 Part 6): a pure turn about the own centre is allowed, any translation still breaches, and it never holds the target still', () => {
    const g = guarded({ destination: [{ kind: 'rotate', deg: 90 }] }, { prohibitions: [{ kind: 'noMove', turnOk: true }] });
    const turned = { ...g.base.scene, items: g.base.scene.items.map(i => (i.id === 'moved' ? { ...i, rotationY: i.rotationY + Math.PI / 2 } : i)) };
    const slid = { ...turned, items: turned.items.map(i => (i.id === 'moved' ? { ...i, position: { ...i.position, x: i.position.x + 0.05 } } : i)) };
    const safety: IntentSafety = { prohibitions: [{ kind: 'noMove', turnOk: true }] };
    expect(prohibitionBreach(g.ctx, turned, 'moved', safety, undefined, true)).toBeUndefined();
    expect(prohibitionBreach(g.ctx, slid, 'moved', safety, undefined, true)).toBe('noMove');
    expect(heldStill(safety)).toBe(false);
    // the plain noMove keeps its full meaning: the same pure turn breaches it, and it holds the target
    const plain: IntentSafety = { prohibitions: [{ kind: 'noMove' }] };
    expect(prohibitionBreach(g.ctx, turned, 'moved', plain, undefined, true)).toBe('noMove');
    expect(heldStill(plain)).toBe(true);
  });

  it('an explicit reference on the prohibition overrides the request reference; no measurable reference is no breach', () => {
    // "other" (the sofa) touches the moved item at the start (gap 0), "reference" stands 2.35 m away on the other side
    const g = guarded({}, { prohibitions: [{ kind: 'notFarther', referenceId: 'other' }] });
    expect(g.objective(g.at('toRef', 2.6)).breakdown.restrictions.prohibited).toEqual(['moved']); // farther from "other"
    expect(g.objective(g.at('toOther', 2.3)).breakdown.restrictions.prohibited).toBeUndefined();
    const refOnly = guarded({}, { prohibitions: [{ kind: 'notFarther' }] });
    expect(refOnly.objective(refOnly.at('toRef', 2.6)).breakdown.restrictions.prohibited).toBeUndefined(); // closer to the request reference
    expect(prohibitionBreach(g.ctx, g.at('x', 2.6).scene, 'moved', { prohibitions: [{ kind: 'notFarther', referenceId: 'missing' }] }, undefined, false)).toBeUndefined();
  });

  it('implicitNear is suppressed whenever a prohibition exists: a bare targeted move is not asked to get near the reference', () => {
    const g = guarded({}, { prohibitions: [{ kind: 'notDirection', direction: 'west' }] });
    const stay = g.objective(g.base);
    // the baseline gap to the reference is large: with an implicit near it would be unmet, without it nothing is evaluated for the bare relation
    expect(stay.breakdown.completeness.targetStatus).not.toBe('satisfied');
    expect(stay.breakdown.completeness.unsupportedPredicates).toContain('destination');
  });
});

const TARGET = 0.005;
