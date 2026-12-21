/** S4.5 policy tests on scenes constructed here (no adjudication fixtures). */
import { RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../../validation';
import { build, dims, item, scene, PRODUCTS as BASE } from '../../graph/kit.fixture';
import { poseHashOf } from '../../graph/select';
import { constraintsHash, validateConstraints, type CandidateConstraints } from '../constraints';
import { referenceOf, selectAlternatives } from '../select';
import { buildSuggestion } from '../suggestion';
import { generateLayoutAlternatives } from '../pipeline';
import { verifyCandidate, type VerificationReport, type VerifyContext } from '../verify';
import { bedroom, room as plainRoom } from '../../graph/testKit';
import { doorSamplePoint } from './required';
import { convexParts, pointInPoly, polyArea, polygonPenetration } from './geometry';
import { geometricHosts } from './carried';
import { requiredCirculation } from './required';
import { isFlatCovering } from './regions';

const DOOR = { id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.9, height: 2.05, sillHeight: 0, swing: 'NONE' };
const mkRoom = (openings: Record<string, unknown>[] = [DOOR], w = 6, d = 5): RoomDocument => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ceilingHeight: 2.7, openings, capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const products = (extra: ProductDims[] = []) => new Map<string, ProductDims>([...BASE, ['hali', dims('hali', 2.4, 1.7, 0.01, 'hali')], ...extra.map((p) => [p.productId, p] as [string, ProductDims])]);
const constraintsOf = (baseline: SceneDocument, over: Partial<CandidateConstraints> = {}): CandidateConstraints => ({
  source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseline), protectedObjectIds: [], protectedRegions: [], movementScopeIds: [], mandatory: [],
  requiredCirculationWidthM: 0.8, ...over });
interface Setup { room: RoomDocument; items: PlacedItem[]; products: Map<string, ProductDims>; over?: Partial<CandidateConstraints> }
const ctxOf = (s: Setup, policy: 's4.4' | 's4.5' = 's4.5'): VerifyContext => {
  const baseline = scene(s.items);
  return { room: s.room, products: s.products, graph: build(s.items, { products: s.products }), baseline, constraints: constraintsOf(baseline, s.over), policy };
};
const verify = (s: Setup, candidate: PlacedItem[] = s.items, policy: 's4.4' | 's4.5' = 's4.5'): VerificationReport =>
  verifyCandidate({ ...ctxOf(s, policy), candidate: { scene: scene(candidate), baseRevision: 'rev-1' } });
const check = (r: VerificationReport, id: string) => r.checks.find((c) => c.id === id)!;

/** A barrier across the room at x = 3 with a slit of width g at z = 2.2 (slab depth is the z extent). */
const barrierScene = (g: number, w = 0.8): Setup => {
  const prods = products([dims('slabA', 0.2, 2.2, 1.0, 'duvar'), dims('slabB', 0.2, 2.8 - g, 1.0, 'duvar')]);
  return { room: mkRoom(), products: prods, over: { requiredCirculationWidthM: w },
    items: [item('slabA', 'slabA', 3, 1.1), item('slabB', 'slabB', 3, 3.6 + g / 2), item('bed', 'bed', 4.6, 2.6)] };
};

describe('s4.5 requiredCirculation (hard): analytic narrow passages', () => {
  it('a slit of exactly w is uncertain (a fail, disclosed with its band); w + 2 mm passes; w - 2 mm fails', () => {
    const exact = verify(barrierScene(0.8));
    expect(check(exact, 'requiredCirculation')).toMatchObject({ outcome: 'fail', uncertain: true });
    expect(exact.hard!.uncertain).toContain('requiredCirculation');
    expect(exact.hard!.failed).not.toContain('requiredCirculation');
    const band = exact.routes!.find((r) => r.verdict === 'uncertain')!.bandM!;
    expect(band[0]).toBeLessThanOrEqual(0.8 + 1e-3);
    expect(band[1]).toBeGreaterThanOrEqual(0.8 - 1e-3);
    expect(exact.verified).toBe(false);
    expect(check(verify(barrierScene(0.802)), 'requiredCirculation').outcome).toBe('pass');
    const narrow = verify(barrierScene(0.798));
    expect(check(narrow, 'requiredCirculation')).toMatchObject({ outcome: 'fail' });
    expect(check(narrow, 'requiredCirculation').uncertain).toBeUndefined();
    expect(narrow.hard!.failed).toContain('requiredCirculation');
  });
  it('a pillar in front of the door centre passes (route starts anywhere along the door line) although the single sample point is blocked', () => {
    const wide = { ...DOOR, width: 1.6 };
    const prods = products([dims('pillar', 0.3, 0.3, 2.5, 'kolon')]);
    // door centre z = 5 - 0.2 - 0.8 = 4.0, so the sample point is (0.7, 4.0)
    const s: Setup = { room: mkRoom([wide]), products: prods, over: { requiredCirculationWidthM: 0.5 }, items: [item('pillar', 'pillar', 0.7, 4.0), item('bed', 'bed', 4.6, 2.6)] };
    const sample = doorSamplePoint(s.room, 'entry')!;
    expect(sample[0]).toBeCloseTo(0.7, 6);
    expect(pointInPoly(sample[0], sample[1], [[0.55, 3.85], [0.85, 3.85], [0.85, 4.15], [0.55, 4.15]])).toBe(true);
    const r = verify(s);
    expect(check(r, 'requiredCirculation').outcome).toBe('pass');
    expect(r.routes!.every((x) => x.verdict === 'pass')).toBe(true);
  });
  it('a route that cannot enter or reach is a hard fail even when the baseline already had it (never regression-compared)', () => {
    const s = barrierScene(0.7);
    const r = verify(s);
    expect(check(r, 'requiredCirculation').outcome).toBe('fail');
    expect(r.verified).toBe(false);
    expect(r.hard!.status).toBe('fail');
    // mode no_regression never relaxes a hard check
    const nr = verifyCandidate({ ...ctxOf(s), mode: 'no_regression', candidate: { scene: scene(s.items), baseRevision: 'rev-1' } });
    expect(check(nr, 'requiredCirculation').outcome).toBe('fail');
    expect(nr.verified).toBe(false);
  });
  it('explicit requiredRoutes are validated, hashed, and an anyDoor route passes when one door serves it', () => {
    const base = scene(barrierScene(0.9).items);
    const c = constraintsOf(base);
    const withRoutes = { ...c, requiredRoutes: [{ from: { kind: 'anyDoor' as const }, to: { kind: 'item' as const, itemId: 'bed' }, widthM: 0.8 }] };
    expect(validateConstraints(withRoutes).ok).toBe(true);
    expect(constraintsHash(withRoutes)).not.toBe(constraintsHash(c));
    expect(validateConstraints({ ...c, requiredRoutes: [{ from: { kind: 'wall' }, to: { kind: 'seats' }, widthM: 0.8 }] }).ok).toBe(false);
    expect(validateConstraints({ ...c, requiredRoutes: [{ from: { kind: 'anyDoor' }, to: { kind: 'beds' }, widthM: 0 }] }).ok).toBe(false);
    const s = barrierScene(0.9);
    const r = verify({ ...s, over: { ...s.over, requiredRoutes: withRoutes.requiredRoutes } });
    expect(check(r, 'requiredCirculation').outcome).toBe('pass');
    expect(r.routeBasis).toBe('explicit');
    const ghost = verify({ ...s, over: { ...s.over, requiredRoutes: [{ from: { kind: 'anyDoor' }, to: { kind: 'item', itemId: 'ghost' }, widthM: 0.8 }] } });
    expect(check(ghost, 'identity').outcome).toBe('fail');
    expect(ghost.verified).toBe(false);
    expect(verify(s).routeBasis).toBe('default_A1');
  });
});

describe('s4.5 requiredCirculation: no door', () => {
  it('a bed in a room without any door is uncertain (never a vacuous pass)', () => {
    const r = verify({ room: mkRoom([]), products: products(), items: [item('bed', 'bed', 3, 2.5)] });
    expect(check(r, 'requiredCirculation')).toMatchObject({ outcome: 'fail', uncertain: true });
    expect(r.routes![0]).toMatchObject({ verdict: 'uncertain', reason: 'no_door' });
    expect(r.verified).toBe(false);
    // no seat and no bed: nothing to reach, a pass
    expect(check(verify({ room: mkRoom([]), products: products(), items: [item('lamp', 'lamp', 3, 2.5)] }), 'requiredCirculation').outcome).toBe('pass');
  });
});

describe('s4.5 protectedRegions', () => {
  const region = { id: 'path', polygon: [[3.6, 1.5], [4.4, 1.5], [4.4, 2.3], [3.6, 2.3]] as [number, number][] };
  const lampAt = (x: number, rot = 0) => item('lamp', 'lamp', x, 1.9, rot);
  const s = (lamp: PlacedItem): Setup => ({ room: mkRoom([]), products: products(), over: { protectedRegions: [region], movementScopeIds: ['lamp'] }, items: [item('lamp', 'lamp', 2, 1.9)].map(() => lamp) });
  const at = (x: number, rot = 0) => { const base = s(lampAt(1.0)); return verify(base, [lampAt(x, rot)]); };
  it('zero-area flush contact passes, a positive intrusion fails', () => {
    expect(check(at(4.4 + 0.26), 'protectedRegions').outcome).toBe('pass');
    expect(check(at(4.4 + 0.26 - 0.0005), 'protectedRegions').outcome).toBe('pass');
    expect(check(at(4.4 + 0.26 - 0.005), 'protectedRegions').outcome).toBe('fail');
  });
  it('a sliver deeper than eps with a tiny area is uncertain, which fails', () => {
    const r = at(4.4 + 0.26 * Math.SQRT2 - 0.003, Math.PI / 4);
    expect(check(r, 'protectedRegions')).toMatchObject({ outcome: 'fail', uncertain: true });
    expect(r.hard!.uncertain).toContain('protectedRegions');
  });
  it('a flat floor covering (rug) in the region is not an intrusion; a tall item is', () => {
    const rug = (x: number) => item('rug', 'hali', x, 1.9);
    const base: Setup = { room: mkRoom([]), products: products(), over: { protectedRegions: [region], movementScopeIds: ['rug', 'lamp'] }, items: [item('rug', 'hali', 1.2, 1.9)] };
    expect(check(verify(base, [rug(4.0)]), 'protectedRegions').outcome).toBe('pass');
    expect(check(verify({ ...base, items: [item('lamp', 'lamp', 1.2, 1.9)] }, [lampAt(4.0)]), 'protectedRegions').outcome).toBe('fail');
  });
  it('a protected, unmoved wardrobe inside a protected region is a contradiction, never verified and never guessed', () => {
    const wardrobe = item('wardrobe', 'wardrobe', 4.0, 1.9);
    const base: Setup = { room: mkRoom([]), products: products(), over: { protectedRegions: [region], protectedObjectIds: ['wardrobe'] }, items: [wardrobe] };
    const r = verify(base);
    expect(check(r, 'protectedRegions').outcome).toBe('contradictory');
    expect(r.contradictions).toHaveLength(1);
    expect(r.contradictions![0]).toMatchObject({ kind: 'protected_object_in_protected_region', itemId: 'wardrobe', regionId: 'path' });
    expect(r.hard!.status).toBe('contradictory');
    expect(r.verified).toBe(false);
    // the same wardrobe NOT protected is an ordinary intrusion
    expect(check(verify({ ...base, over: { protectedRegions: [region] } }), 'protectedRegions').outcome).toBe('fail');
  });
});

describe('s4.5 carried', () => {
  const base = (over: Partial<CandidateConstraints> = {}): Setup => ({ room: mkRoom([]), products: products(), over: { movementScopeIds: ['rug'], ...over },
    items: [item('rug', 'hali', 3, 2.5), item('coffee', 'coffee', 3, 2.5)] });
  const moveRug = (items: PlacedItem[], dx = 0.5) => items.map((i) => i.id === 'rug' ? { ...i, position: { ...i.position, x: i.position.x + dx } } : i);
  it('a rug and a coffee table without a declaration impose no carry requirement (a rug never carries a floor-standing table)', () => {
    const s = base();
    expect(check(verify(s, moveRug(s.items)), 'carried').outcome).toBe('pass');
  });
  it('with a trusted declaration the carry is enforced (and a rigid move passes)', () => {
    const s = base({ carried: [{ hostId: 'rug', childId: 'coffee' }] });
    expect(check(verify(s, moveRug(s.items)), 'carried').outcome).toBe('fail');
    const rigid = s.items.map((i) => ({ ...i, position: { ...i.position, x: i.position.x + 0.5 } }));
    expect(check(verify({ ...s, over: { ...s.over, movementScopeIds: ['rug', 'coffee'] } }, rigid), 'carried').outcome).toBe('pass');
    // 3 mm off is inside the uncertain band (1 mm .. 5 mm), 8 mm fails
    const off = (d: number) => rigid.map((i) => i.id === 'coffee' ? { ...i, position: { ...i.position, z: i.position.z + d } } : i);
    expect(check(verify({ ...s, over: { ...s.over, movementScopeIds: ['rug', 'coffee'] } }, off(0.003)), 'carried')).toMatchObject({ outcome: 'fail', uncertain: true });
    expect(check(verify({ ...s, over: { ...s.over, movementScopeIds: ['rug', 'coffee'] } }, off(0.008)), 'carried')).toMatchObject({ outcome: 'fail' });
  });
  it('geometric support counts: a lamp resting on a desk follows the desk, and may move with it out of scope', () => {
    const prods = products([dims('mlamp', 0.2, 0.2, 0.4, 'masa-lambasi', 'SURFACE')]);
    const items = [item('desk', 'desk', 2, 2), { ...item('lampOnDesk', 'mlamp', 2.1, 2, 0, { anchor: 'SURFACE' }), position: { x: 2.1, y: 0.75, z: 2 } } as PlacedItem];
    const s: Setup = { room: mkRoom([]), products: prods, over: { movementScopeIds: ['desk'] }, items };
    expect(check(verify(s, items.map((i) => i.id === 'desk' ? { ...i, position: { ...i.position, x: 2.5 } } : i)), 'carried').outcome).toBe('fail');
    expect(check(verify(s, items.map((i) => ({ ...i, position: { ...i.position, x: i.position.x + 0.5 } }))), 'carried').outcome).toBe('pass');
    expect(check(verify(s, items.map((i) => ({ ...i, position: { ...i.position, x: i.position.x + 0.5 } }))), 'scope').outcome).toBe('pass');
  });
});

describe('s4.5 advisory (no-regression by issue identity and measured severity)', () => {
  const win = (id: string, offset: number) => ({ id, type: 'WINDOW', wallIndex: 0, offset, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' });
  const room2 = mkRoom([DOOR, win('wA', 0.8), win('wB', 3.6)]);
  const prods = products();
  // 0.9 m from the north wall: inside the window approach band (advisory) but outside the engine's hard opening-access policy
  const shelf = (id: string, x: number, z = 0.9) => item(id, 'shelf', x, z);
  const lamp = (id: string, x: number, z = 0.95) => item(id, 'lamp', x, z);
  const sceneOf = (items: PlacedItem[], scope: string[]): Setup => ({ room: room2, products: prods, over: { movementScopeIds: scope, requiredCirculationWidthM: 0.5 }, items });
  const bed = item('bed', 'bed', 4.6, 3.4);
  it('a window-approach shortfall that is unchanged passes, is disclosed as preexisting and never as resolved', () => {
    const s = sceneOf([shelf('s1', 1.4), bed], ['s1', 'bed']);
    const r = verify(s);
    expect(r.hard!.status).toBe('pass');
    const preexisting = r.advisory!.preexisting.filter((e) => e.ruleId === 'window:sill-band');
    expect(preexisting.length).toBeGreaterThan(0);
    expect(preexisting[0]).toMatchObject({ baseline: 1, candidate: 1 });
    expect(r.advisory!.resolved).toHaveLength(0);
    expect(r.advisory!.status).toBe('pass');
    expect(r.verified).toBe(true);
    expect(r.preexistingIssues).toBeGreaterThan(0);
  });
  it('the same shortfall made worse (a second blocker in the same window band) fails', () => {
    const s = sceneOf([lamp('l1', 1.1), lamp('l2', 3.0, 2.5), bed], ['l1', 'l2', 'bed']);
    expect(verify(s).advisory!.status).toBe('pass');
    const worse = verify(s, [lamp('l1', 1.1), lamp('l2', 1.7), bed]);
    expect(worse.hard!.status).toBe('pass');
    // the blocker set is part of the identity: a larger set is a NEW issue (introduced) and the old one is gone (resolved), never "unchanged"
    expect(worse.advisory!.introduced.some((e) => e.ruleId === 'window:sill-band')).toBe(true);
    expect(worse.advisory!.status).toBe('fail');
    expect(check(worse, 'advisory').outcome).toBe('fail');
    expect(worse.verified).toBe(false);
  });
  it('swapping one blocker of a window band for another is introduced + resolved, not unchanged', () => {
    const s = sceneOf([lamp('l1', 1.1), lamp('l2', 3.0, 2.5), bed], ['l1', 'l2', 'bed']);
    const base = verify(s, [lamp('l1', 1.1), lamp('l2', 3.0, 2.5), bed]);
    expect(base.advisory!.status).toBe('pass');
    // baseline: l1 blocks the band; candidate: l2 blocks it instead (l1 moved out, l2 moved in)
    const r = verify(s, [lamp('l1', 3.0, 2.5), lamp('l2', 1.1), bed]);
    expect(r.advisory!.introduced.some((e) => e.id.startsWith('circulation:') && e.id.endsWith('|l2'))).toBe(true);
    expect(r.advisory!.resolved.some((e) => e.id.startsWith('circulation:') && e.id.endsWith('|l1'))).toBe(true);
    expect(r.advisory!.status).toBe('fail');
  });
  it('resolving one issue while introducing another is a trade-off and fails', () => {
    const s = sceneOf([shelf('s1', 1.4), bed], ['s1', 'bed']);
    const swapped = verify(s, [shelf('s1', 4.2), bed]);
    expect(swapped.hard!.status).toBe('pass');
    expect(swapped.advisory!.resolved.length).toBeGreaterThan(0);
    expect(swapped.advisory!.introduced.length + swapped.advisory!.worsened.length).toBeGreaterThan(0);
    expect(swapped.advisory!.tradeOff).toBeDefined();
    expect(swapped.advisory!.status).toBe('fail');
    expect(swapped.verified).toBe(false);
  });
  it('moving the blocker away resolves the issue and passes (resolved is reported, never "satisfied")', () => {
    const s = sceneOf([shelf('s1', 1.4), bed], ['s1', 'bed']);
    const fixed = verify(s, [shelf('s1', 2.9, 2.0), bed]);
    expect(fixed.advisory!.resolved.some((e) => e.ruleId === 'window:sill-band')).toBe(true);
    expect(fixed.advisory!.preexisting.filter((e) => e.ruleId === 'window:sill-band')).toHaveLength(0);
    expect(fixed.advisory!.status).toBe('pass');
  });
});

describe('s4.5 reference layout and report shape', () => {
  it('referenceOf returns the current layout read-only even when it fails hard checks; baselineRetained is false then', () => {
    const s = barrierScene(0.7);
    const ref = referenceOf(ctxOf(s));
    expect(ref).toMatchObject({ eligibleForApplication: false, label: 'current' });
    expect(ref.report.verified).toBe(false);
    expect(ref.report.hard!.failed).toContain('requiredCirculation');
    const sel = selectAlternatives({ context: ctxOf(s), candidates: [{ id: 'same', scene: scene(s.items), baseRevision: 'rev-1' }] });
    expect(sel.baselineRetained).toBe(false);
    expect(sel.reference!.report.hard!.status).toBe('fail');
    expect(sel.alternatives).toHaveLength(0);
  });
  it('the unchanged baseline may pass under s4.5 and is then retained', () => {
    const s = barrierScene(0.95);
    const r = verify(s);
    expect(r.policy).toBe('s4.5');
    expect(r.hard!.status).toBe('pass');
    expect(r.contradictions).toEqual([]);
    expect(Object.keys(r.hard!).sort()).toEqual(['contradictory', 'failed', 'status', 'uncertain']);
    expect(r.verified).toBe(true);
    expect(selectAlternatives({ context: ctxOf(s), candidates: [{ id: 'same', scene: scene(s.items), baseRevision: 'rev-1' }] }).baselineRetained).toBe(true);
  });
});


describe('s4.4 stays the default and unchanged', () => {
  // The literals below were produced by the pre-policy verifier (git HEAD e89d1b5d2) on this exact scene; they must never change.
  const items = bedroom();
  const base = scene(items);
  const c: CandidateConstraints = { source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(base), protectedObjectIds: ['bed'], protectedRegions: [],
    movementScopeIds: ['lamp', 'berjer', 'wardrobe'], mandatory: [{ id: 'm1', kind: 'present', itemId: 'wardrobe' }], requiredCirculationWidthM: 0.3 };
  const ctx = { room: plainRoom(4.5, 4.5), products: BASE, graph: build(items), baseline: base, constraints: c };
  const moved = scene(items.map((i) => i.id === 'lamp' ? { ...i, position: { ...i.position, x: 4.2, z: 1.2 } } : i));
  it('verification hashes equal the pre-policy ones with and without an explicit policy', () => {
    const run = (cand: SceneDocument, extra: Partial<VerifyContext>) => verifyCandidate({ ...ctx, ...extra, candidate: { scene: cand, baseRevision: 'rev-1' } });
    for (const extra of [{}, { policy: 's4.4' as const }]) {
      expect(run(base, extra).verificationHash).toBe('84ba883cf1edb168');
      expect(run(moved, extra).verificationHash).toBe('cf82211a69f7210e');
      expect(run(moved, { ...extra, mode: 'no_regression' }).verificationHash).toBe('52d536824312632c');
    }
    const r = run(moved, {});
    expect(r.policy).toBe('s4.4');
    expect(r.checks.map((k) => k.id)).toHaveLength(14);
    expect(r.hard).toBeUndefined();
    expect(r.advisory).toBeUndefined();
    expect(r.verified).toBe(true);
  });
  it('the constraints hash is unchanged by the optional requiredRoutes field when it is absent', () => {
    expect(constraintsHash(c)).toBe('8c956601');
    expect(validateConstraints(c).ok).toBe(true);
  });
});

describe('s4.5 selection and suggestion text', () => {
  const win = (id: string, offset: number) => ({ id, type: 'WINDOW', wallIndex: 0, offset, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' });
  const s: Setup = { room: mkRoom([DOOR, win('wA', 0.8)]), products: products(), over: { movementScopeIds: ['s1', 'bed'], requiredCirculationWidthM: 0.5 },
    items: [item('s1', 'shelf', 1.4, 0.9), item('bed', 'bed', 4.6, 3.4)] };
  it('an alternative that leaves an advisory shortfall untouched is selected, and its text says "still present", not "every check passed"', () => {
    const context = ctxOf(s);
    const moved = s.items.map((i) => i.id === 'bed' ? { ...i, position: { ...i.position, x: 4.0, z: 3.0 } } : i);
    const sel = selectAlternatives({ context, candidates: [{ id: 'a', scene: scene(moved), baseRevision: 'rev-1' }, { id: 'same', scene: scene(s.items), baseRevision: 'rev-1' }] });
    expect(sel.baselineRetained).toBe(true);
    expect(sel.status).toBe('alternatives');
    const alt = sel.alternatives[0]!;
    expect(alt.candidate.report.policy).toBe('s4.5');
    expect(alt.candidate.report.advisory!.preexisting.length).toBeGreaterThan(0);
    const built = buildSuggestion({ kind: 'objective_improvement', alternative: alt, context, baseRevision: 'rev-1',
      measurements: [{ dimension: 'alignment', ruleId: 'test', unit: 'm', baseline: 0.5, candidate: 0.2, higherIsBetter: false, evidence: 'objective' }] });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.suggestion.explanation.en).toContain('still present');
    expect(built.suggestion.explanation.en).not.toContain('every safety and constraint check passed');
    expect(built.suggestion.explanation.tr).toContain('sürüyor');
    // the pipeline text of a no-gain alternative never claims that every check passed while advisory shortcomings remain
    const piped = generateLayoutAlternatives({ room: s.room, products: s.products, baseline: scene(s.items), constraints: constraintsOf(scene(s.items), s.over), policy: 's4.5', budget: { deadlineMs: 6000, candidates: 6 } });
    for (const a of piped.alternatives) {
      expect(a.suggestion.text.en).not.toContain('passes every safety and constraint check');
      if ((a.verification.advisory?.preexisting.length ?? 0) > 0) expect(a.suggestion.text.en).toContain('still present');
    }
    if (process.env.WB_TIMINGS) console.log('TIMINGS', JSON.stringify({ reference: piped.timings.referenceMs, verifyEach: piped.timings.verifyEachMs, total: piped.timings.totalMs, v2: piped.timings.v2Ms, status: piped.status, alts: piped.alternatives.length }));
    expect(built.suggestion.verification.policy).toBe('s4.5');
    expect(built.suggestion.verification.stillPresent!.length).toBeGreaterThan(0);
    // a suggestion built for the other policy is refused
    expect(buildSuggestion({ kind: 'objective_improvement', alternative: alt, context: { ...context, policy: 's4.4' }, baseRevision: 'rev-1', measurements: [] })).toMatchObject({ ok: false });
  });
});

describe('s4.5 through the pipeline (opt-in by policy)', () => {
  it('the pipeline reports the policy, the hard / advisory split and the reference; s4.4 output is unchanged in shape', () => {
    const win = { id: 'wA', type: 'WINDOW', wallIndex: 0, offset: 0.8, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' };
    const s: Setup = { room: mkRoom([DOOR, win]), products: products(), over: { movementScopeIds: ['bed', 's1'], requiredCirculationWidthM: 0.5 },
      items: [item('s1', 'shelf', 1.4, 0.9), item('bed', 'bed', 4.6, 3.4)] };
    const baseline = scene(s.items);
    const input = { room: s.room, products: s.products, baseline, constraints: constraintsOf(baseline, s.over), budget: { deadlineMs: 6000, candidates: 6 } };
    const r45 = generateLayoutAlternatives({ ...input, policy: 's4.5' });
    expect(r45.status).not.toBe('error');
    expect(r45.reference.applicable).toBe(false);
    expect(r45.reference.verification.policy).toBe('s4.5');
    expect(r45.reference.verification.hard!.status).toBe('pass');
    expect(r45.reference.verification.advisory!.preexisting.length).toBeGreaterThan(0);
    for (const a of r45.alternatives) { expect(a.verification.policy).toBe('s4.5'); expect(a.verification.verified).toBe(true); }
    const r44 = generateLayoutAlternatives(input);
    expect(r44.reference.verification.policy).toBeUndefined();
    expect(r44.reference.verification.hard).toBeUndefined();
    // verifyOptions is an equivalent way to opt in
    expect(generateLayoutAlternatives({ ...input, verifyOptions: { policy: 's4.5' } }).reference.verification.policy).toBe('s4.5');
  });
});

describe('review round: non-convex regions, vacuous routes, flat coverings, openings, hosts', () => {
  const L: [number, number][] = [[0, 0], [3, 0], [3, 0.5], [0.5, 0.5], [0.5, 3], [0, 3]];
  it('convex decomposition tiles a non-convex polygon exactly', () => {
    const U: [number, number][] = [[0, 0], [3, 0], [3, 2], [2, 2], [2, 0.5], [1, 0.5], [1, 2], [0, 2]];
    for (const poly of [L, U]) {
      const parts = convexParts(poly)!;
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.reduce((a, p) => a + Math.abs(polyArea(p)), 0)).toBeCloseTo(Math.abs(polyArea(poly)), 9);
    }
    expect(polygonPenetration([[0.5, 0.495], [3.5, 0.495], [3.5, 0.995], [0.5, 0.995]], L)).toBeCloseTo(0.005, 9);
  });
  it('an L-shaped protected region: a bench pushed 5 mm into one arm fails, 0.5 mm passes (the area proxy never decides)', () => {
    const prods = products([dims('bench', 3.0, 0.5, 0.9, 'bank')]);
    const base = (z: number): Setup => ({ room: mkRoom([]), products: prods, over: { protectedRegions: [{ id: 'L', polygon: L }], movementScopeIds: ['bench'] }, items: [item('bench', 'bench', 2.0, z)] });
    const at = (z: number) => verify(base(2.0), [item('bench', 'bench', 2.0, z)]);
    // bench x 0.5 .. 3.5, depth 0.5: its near edge at z - 0.25
    expect(check(at(0.495 + 0.25), 'protectedRegions').outcome).toBe('fail');
    expect(check(at(0.4995 + 0.25), 'protectedRegions').outcome).toBe('pass');
  });
  it('an explicit route with no destination is uncertain (no_destination); the default rule with no seat and no bed passes and says so', () => {
    const lampOnly: Setup = { room: mkRoom(), products: products(), items: [item('lamp', 'lamp', 3, 2.5)] };
    const dflt = verify(lampOnly);
    expect(check(dflt, 'requiredCirculation').outcome).toBe('pass');
    expect(check(dflt, 'requiredCirculation').detail).toMatchObject({ noDestinations: 1 });
    expect(String(check(dflt, 'requiredCirculation').detail!.reason)).toContain('no seat and no bed');
    expect(dflt.routeBasis).toBe('default_A1_no_destinations');
    const explicit = verify({ ...lampOnly, over: { requiredRoutes: [{ from: { kind: 'anyDoor' }, to: { kind: 'seats' }, widthM: 0.8 }] } });
    expect(check(explicit, 'requiredCirculation')).toMatchObject({ outcome: 'fail', uncertain: true });
    expect(explicit.routes![0]).toMatchObject({ verdict: 'uncertain', reason: 'no_destination' });
    expect(explicit.verified).toBe(false);
    const ghost = verify({ ...lampOnly, over: { requiredRoutes: [{ from: { kind: 'anyDoor' }, to: { kind: 'beds' }, widthM: 0.8 }] } });
    expect(check(ghost, 'requiredCirculation').uncertain).toBe(true);
  });
  it('the flat-covering exemption needs a FLOOR rug (product kind), not just a low height', () => {
    expect(isFlatCovering({ rug: true, slug: 'hali', dims: { height: 0.01 } })).toBe(true);
    expect(isFlatCovering({ rug: true, slug: 'hali', dims: { height: 0.05 } })).toBe(false);
    expect(isFlatCovering({ rug: true, slug: 'plaka', dims: { height: 0.01 } })).toBe(false);
    expect(isFlatCovering({ rug: false, slug: 'hali', dims: { height: 0.01 } })).toBe(false);
    const region = { id: 'path', polygon: [[3.6, 1.5], [4.4, 1.5], [4.4, 2.3], [3.6, 2.3]] as [number, number][] };
    const prods = products([dims('plate', 0.5, 0.5, 0.01, 'plaka')]);
    const base: Setup = { room: mkRoom([]), products: prods, over: { protectedRegions: [region], movementScopeIds: ['plate'] }, items: [item('plate', 'plate', 1.2, 1.9)] };
    expect(check(verify(base, [item('plate', 'plate', 4.0, 1.9)]), 'protectedRegions').outcome).toBe('fail');
  });
  it('a walkable OPENING-type passage is an entrance (and not solid wall); a window is not', () => {
    const passage = { ...DOOR, id: 'pass', type: 'OPENING' };
    const win = { ...DOOR, id: 'win', type: 'WINDOW', sillHeight: 0.9, height: 1.2 };
    const bed: Setup = { room: mkRoom([passage]), products: products(), items: [item('bed', 'bed', 4.6, 2.6)] };
    const viaPassage = verify(bed);
    expect(check(viaPassage, 'requiredCirculation').outcome).toBe('pass');
    expect(viaPassage.routes![0]).toMatchObject({ verdict: 'pass', doorId: 'pass' });
    const onlyWindow = verify({ ...bed, room: mkRoom([win]) });
    expect(onlyWindow.routes![0]).toMatchObject({ verdict: 'uncertain', reason: 'no_door' });
  });
  it('geometric support on a non-convex host: inside the leg counts, in the notch does not; a child resting on two hosts reports both', () => {
    const at = (id: string, x: number, z: number, y: number) => ({ ...item(id, 'lamp', x, z), anchor: 'SURFACE' as const, position: { x, y, z } });
    const hostItem = { ...item('desk', 'shelf', 1, 1), position: { x: 1, y: 0, z: 1 } };
    const Lshape: [number, number][] = [[0, 0], [2, 0], [2, 0.5], [0.5, 0.5], [0.5, 2], [0, 2]];
    const sq = (x: number, z: number, h = 0.05): [number, number][] => [[x - h, z - h], [x + h, z - h], [x + h, z + h], [x - h, z + h]];
    const pieces = new Map([
      ['desk', { item: hostItem, shape: Lshape, heightM: 0.75 }],
      ['inLeg', { item: at('inLeg', 1.0, 0.25, 0.75), shape: sq(1.0, 0.25), heightM: 0.2 }],
      ['inNotch', { item: at('inNotch', 1.2, 1.2, 0.75), shape: sq(1.2, 1.2), heightM: 0.2 }],
      ['half', { item: at('half', 0.5, 0.5, 0.75), shape: sq(0.5, 0.5, 0.2), heightM: 0.2 }],
    ]);
    const hosts = geometricHosts(pieces);
    expect(hosts.get('inLeg')).toEqual(['desk']);
    expect(hosts.has('inNotch')).toBe(false);
    expect(hosts.has('half')).toBe(false);
    const second = { ...item('desk2', 'shelf', 1, 1), position: { x: 1, y: 0, z: 1 } };
    const two = geometricHosts(new Map([...pieces, ['desk2', { item: second, shape: [[0.8, 0], [1.4, 0], [1.4, 0.5], [0.8, 0.5]] as [number, number][], heightM: 0.75 }]]));
    expect(two.get('inLeg')!.sort()).toEqual(['desk', 'desk2']);
  });
});

describe('review round 2: empty requiredRoutes, missing dims, elongated overhang', () => {
  it('an explicit empty requiredRoutes list is rejected (bad_route) and, defensively, uncertain in the analysis', () => {
    const c = constraintsOf(scene([item('bed', 'bed', 4.6, 2.6)]));
    const v = validateConstraints({ ...c, requiredRoutes: [] });
    expect(v.ok).toBe(false);
    expect(!v.ok && v.issues.some((i) => i.path === 'requiredRoutes' && i.code === 'bad_route')).toBe(true);
    const r = verify({ room: mkRoom(), products: products(), items: [item('bed', 'bed', 4.6, 2.6)], over: { requiredRoutes: [] } });
    expect(r.verified).toBe(false);
    const direct = requiredCirculation({ room: mkRoom(), scene: scene([item('bed', 'bed', 4.6, 2.6)]), products: products(), constraints: { ...c, requiredRoutes: [] } });
    expect(direct.outcome).toBe('uncertain');
    expect(direct.routes[0]).toMatchObject({ verdict: 'uncertain', reason: 'no_destination' });
  });
  it('a seat whose product has no dimensions makes the verification unmeasurable, so default A1 cannot pass because the seat dropped out of the pieces', () => {
    const s: Setup = { room: mkRoom(), products: products(), items: [item('ghostseat', 'no-such-product', 3, 2.5), item('bed', 'bed', 4.6, 2.6)] };
    const r = verify(s);
    expect(check(r, 'dims').outcome).toBe('unmeasurable');
    expect(check(r, 'dims').itemIds).toContain('ghostseat');
    expect(check(r, 'requiredCirculation').outcome).toBe('unmeasurable');
    expect(r.hard!.uncertain).toContain('requiredCirculation');
    expect(r.hard!.status).not.toBe('pass');
    expect(r.verified).toBe(false);
    expect(r.unmeasurable).toContain('requiredCirculation');
  });
  it('an elongated child with a large overhang on a non-convex host is not "inside" (capped tolerance); a child fully inside is', () => {
    const Lshape: [number, number][] = [[0, 0], [4, 0], [4, 0.5], [0.5, 0.5], [0.5, 3], [0, 3]];
    const host = { ...item('desk', 'shelf', 1, 1), position: { x: 1, y: 0, z: 1 } };
    const child = (id: string, shape: [number, number][]) => ({ item: { ...item(id, 'lamp', 0, 0), anchor: 'SURFACE' as const, position: { x: 0, y: 0.75, z: 0 } }, shape, heightM: 0.05 });
    // a 3.0 x 0.01 strip along the leg overhanging its end (x = 4) by 0.5 m: the uncapped eps * perimeter tolerance (6 mm) exceeds the 5 mm deficit
    const overhang = child('strip', [[1.5, 0.2], [4.5, 0.2], [4.5, 0.21], [1.5, 0.21]]);
    const inside = child('ok', [[1.0, 0.2], [3.0, 0.2], [3.0, 0.21], [1.0, 0.21]]);
    const hosts = geometricHosts(new Map([['desk', { item: host, shape: Lshape, heightM: 0.75 }], ['strip', overhang], ['ok', inside]]));
    expect(hosts.has('strip')).toBe(false);
    expect(hosts.get('ok')).toEqual(['desk']);
  });
});
