import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { build, PRODUCTS, scene } from './../graph/kit.fixture';
import { poseHashOf } from '../graph/select';
import { bedroom, livingRoom, room } from '../graph/testKit';
import { profileFixture } from '../preferences/fixtures';
import {
  buildSuggestion, selectAlternatives, validateConstraints, verifyCandidate, baselineEvidenceOf,
  type CandidateConstraints, type MeasurementDelta, type VerifiedCandidate, type VerifyInput,
} from './index';

const deepFreeze = <T>(v: T): T => { if (v && typeof v === 'object' && !Object.isFrozen(v) && !(v instanceof Map)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); } return v; };
const moveTo = (items: PlacedItem[], id: string, x: number, z: number) => items.map((i) => i.id === id ? { ...i, position: { ...i.position, x, z } } : i);

const bedItems = bedroom();
const bedRoom = room(4.5, 4.5);
const bedBase = scene(bedItems);
const bedGraph = build(bedItems);
const constraintsOf = (over: Partial<CandidateConstraints> = {}, baseline: SceneDocument = bedBase): CandidateConstraints => ({
  source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseline), protectedObjectIds: ['bed'], protectedRegions: [],
  movementScopeIds: ['lamp', 'berjer', 'wardrobe'], mandatory: [{ id: 'm1', kind: 'present', itemId: 'wardrobe' }], requiredCirculationWidthM: 0.6, ...over });
const inputOf = (items: PlacedItem[], over: Partial<CandidateConstraints> = {}, rev = 'rev-1'): VerifyInput => ({
  room: bedRoom, products: PRODUCTS, graph: bedGraph, constraints: constraintsOf(over), baseline: bedBase, candidate: { scene: scene(items), baseRevision: rev } });
const outcome = (input: VerifyInput, id: string) => verifyCandidate(input).checks.find((c) => c.id === id)!.outcome;

describe('verifyCandidate', () => {
  it('passes every check for an unchanged layout and for an in-scope move, and does not mutate inputs', () => {
    const same = deepFreeze(inputOf(bedItems));
    const before = JSON.stringify(same);
    const r = verifyCandidate(same);
    expect(JSON.stringify(same)).toBe(before);
    expect(r.checks.map((c) => `${c.id}:${c.outcome}`).filter((x) => !x.endsWith(':pass'))).toEqual([]);
    expect(r.verified).toBe(true);
    const moved = verifyCandidate(inputOf(moveTo(bedItems, 'lamp', 4.2, 1.2)));
    expect(moved.verified).toBe(true);
    expect(moved.verificationHash).not.toBe(r.verificationHash);
    expect(verifyCandidate(inputOf(moveTo(bedItems, 'lamp', 4.2, 1.2))).verificationHash).toBe(moved.verificationHash);
  });
  it('fails on a revision mismatch or a different baseline fingerprint', () => {
    expect(outcome(inputOf(bedItems, {}, 'rev-2'), 'identity')).toBe('fail');
    expect(outcome(inputOf(bedItems, { baselineFingerprint: 'other' }), 'identity')).toBe('fail');
  });
  it('fails on an incomplete or altered inventory', () => {
    expect(outcome(inputOf(bedItems.filter((i) => i.id !== 'lamp')), 'inventory')).toBe('fail');
    expect(outcome(inputOf(bedItems.map((i) => i.id === 'lamp' ? { ...i, productId: 'shelf' } : i)), 'inventory')).toBe('fail');
    expect(outcome(inputOf([...bedItems, { ...bedItems[0]!, id: 'extra' }]), 'inventory')).toBe('fail');
  });
  it('fails when an item outside the authorized scope moves', () => {
    const r = verifyCandidate(inputOf(moveTo(bedItems, 'ns-l', 0.7, 0.2)));
    expect(r.checks.find((c) => c.id === 'scope')).toMatchObject({ outcome: 'fail', itemIds: ['ns-l'] });
    expect(r.verified).toBe(false);
  });
  it('fails when a protected object moves, even within tolerance of the scope list', () => {
    const r = verifyCandidate(inputOf(moveTo(bedItems, 'bed', 2.05, 1.07), { movementScopeIds: ['bed', 'lamp'] }));
    expect(r.checks.find((c) => c.id === 'protectedPoses')).toMatchObject({ outcome: 'fail', itemIds: ['bed'] });
  });
  it('fails when an item newly intrudes into a protected region and passes without that move', () => {
    const region = { id: 'path', polygon: [[3.6, 1.5], [4.4, 1.5], [4.4, 2.3], [3.6, 2.3]] as [number, number][] };
    expect(outcome(inputOf(moveTo(bedItems, 'lamp', 4.0, 1.9), { protectedRegions: [region] }), 'protectedRegions')).toBe('fail');
    expect(outcome(inputOf(moveTo(bedItems, 'lamp', 4.2, 1.2), { protectedRegions: [region] }), 'protectedRegions')).toBe('pass');
  });
  it('fails when mandatory requirements are not met', () => {
    const near = { id: 'm2', kind: 'near' as const, itemId: 'lamp', targetId: 'berjer', maxGapM: 0.5 };
    expect(outcome(inputOf(bedItems, { mandatory: [near] }), 'mandatory')).toBe('pass');
    expect(outcome(inputOf(moveTo(bedItems, 'lamp', 4.2, 0.6), { mandatory: [near] }), 'mandatory')).toBe('fail');
    expect(outcome(inputOf(bedItems, { mandatory: [{ id: 'm3', kind: 'pose', itemId: 'lamp', x: 0.5, z: 0.5, toleranceM: 0.1 }] }), 'mandatory')).toBe('fail');
  });
  it('fails on a new hard physical issue (overlap)', () => {
    expect(outcome(inputOf(moveTo(bedItems, 'lamp', 2.0, 1.07)), 'physicalSafety')).toBe('fail');
  });

  describe('carried children', () => {
    const items = livingRoom();
    const base = scene(items);
    const graph = build(items);
    const living = (next: PlacedItem[]): VerifyInput => ({ room: room(6, 5), products: PRODUCTS, graph, baseline: base, candidate: { scene: scene(next), baseRevision: 'rev-1' },
      constraints: { ...constraintsOf({ movementScopeIds: ['unit', 'tv'], protectedObjectIds: [], mandatory: [] }, base) } });
    const shift = (list: PlacedItem[], ids: string[]) => list.map((i) => ids.includes(i.id) ? { ...i, position: { ...i.position, x: i.position.x + 0.4 } } : i);
    it('fails when the child is left behind and passes when it travels with its host', () => {
      expect(verifyCandidate(living(shift(items, ['unit']))).checks.find((c) => c.id === 'carried')).toMatchObject({ outcome: 'fail', itemIds: ['tv'] });
      expect(outcome(living(shift(items, ['unit', 'tv'])), 'carried')).toBe('pass');
    });
    it('does not let a child move on its own outside the scope', () => {
      const r = verifyCandidate({ ...living(shift(items, ['tv'])), constraints: constraintsOf({ movementScopeIds: ['unit'], protectedObjectIds: [], mandatory: [] }, base) });
      expect(r.checks.find((c) => c.id === 'scope')?.outcome).toBe('fail');
    });
  });
});

describe('constraints contract', () => {
  it('accepts only user or server sources and rejects preference data', () => {
    expect(validateConstraints(constraintsOf()).ok).toBe(true);
    expect(validateConstraints({ ...constraintsOf(), source: 'preferences' })).toMatchObject({ ok: false });
    const mixed = validateConstraints({ ...constraintsOf(), ownerId: 'o', balance: {} });
    expect(mixed.ok ? [] : mixed.issues.map((i) => i.code)).toContain('preference_data');
    expect(validateConstraints({ ...constraintsOf(), requiredCirculationWidthM: 0 }).ok).toBe(false);
  });
});

describe('selectAlternatives', () => {
  const evidence = baselineEvidenceOf({ room: bedRoom, products: PRODUCTS, graph: bedGraph, constraints: constraintsOf(), baseline: bedBase });
  const make = (id: string, items: PlacedItem[], over: Partial<VerifiedCandidate> = {}, rev = 'rev-1'): VerifiedCandidate => {
    const s = scene(items);
    return { id, scene: s, report: verifyCandidate({ ...inputOf(items, {}, rev), baselineEvidence: evidence }), ...over };
  };
  const lampAt = (x: number, z: number) => moveTo(bedItems, 'lamp', x, z);
  const A = make('a', lampAt(4.2, 1.2)), B = make('b', lampAt(4.2, 1.9)), C = make('c', lampAt(4.2, 0.6)), D = make('d', lampAt(3.9, 0.7));

  it('returns at most three verified, distinct alternatives', () => {
    const r = selectAlternatives({ baseline: bedBase, candidates: [A, B, C, D] });
    expect(A.report.verified && B.report.verified && C.report.verified && D.report.verified).toBe(true);
    expect(r.status).toBe('alternatives');
    expect(r.alternatives).toHaveLength(3);
    expect(r.rejected.filter((x) => x.reason === 'over_cap')).toHaveLength(1);
  });
  it('uses the injected comparator for order', () => {
    const r = selectAlternatives({ baseline: bedBase, candidates: [A, B, C, D], comparator: (x, y) => (x.id === 'd' ? -1 : y.id === 'd' ? 1 : 0), max: 1 });
    expect(r.alternatives.map((x) => x.id)).toEqual(['d']);
  });
  it('removes exact duplicates, near duplicates and near-baseline candidates', () => {
    const dup = make('a-copy', lampAt(4.2, 1.2));
    const near = make('a-near', lampAt(4.22, 1.2));
    const still = make('still', lampAt(bedItems.find((i) => i.id === 'lamp')!.position.x + 0.01, bedItems.find((i) => i.id === 'lamp')!.position.z));
    const r = selectAlternatives({ baseline: bedBase, candidates: [A, dup, near, still] });
    expect(r.alternatives.map((x) => x.id)).toEqual(['a']);
    const reasons = Object.fromEntries(r.rejected.map((x) => [x.id, x.reason]));
    expect(reasons['a-copy']).toBe('duplicate_pose');
    expect(reasons['a-near']).toBe('near_duplicate');
    expect(reasons.still).toBe('near_duplicate_of_baseline');
  });
  it('returns one when only one is valid, none when none is, and never accepts an unverified or mismatched report', () => {
    const bad = make('bad', moveTo(bedItems, 'ns-l', 0.7, 0.2));
    expect(bad.report.verified).toBe(false);
    expect(selectAlternatives({ baseline: bedBase, candidates: [A, bad] }).alternatives.map((x) => x.id)).toEqual(['a']);
    const none = selectAlternatives({ baseline: bedBase, candidates: [bad] });
    expect(none).toMatchObject({ status: 'no_satisfactory_alternative', alternatives: [] });
    const forged = { ...bad, report: { ...A.report, poseHash: A.report.poseHash } };
    expect(selectAlternatives({ baseline: bedBase, candidates: [forged] }).rejected[0]?.reason).toBe('report_mismatch');
    expect(selectAlternatives({ baseline: bedBase, candidates: [] }).status).toBe('no_satisfactory_alternative');
  });
  it('keeps a verified baseline available next to the alternatives without using a slot', () => {
    const baseCand = make('baseline', bedItems, { isBaseline: true });
    const r = selectAlternatives({ baseline: bedBase, candidates: [baseCand, A, B, C] });
    expect(r.baselineRetained).toBe(true);
    expect(r.alternatives).toHaveLength(3);
    expect(selectAlternatives({ baseline: bedBase, candidates: [A] }).baselineRetained).toBe(false);
  });
  it('does not mutate its inputs', () => {
    const input = deepFreeze({ baseline: bedBase, candidates: [A, B] });
    expect(() => selectAlternatives(input)).not.toThrow();
  });

  describe('suggestions', () => {
    const picked = selectAlternatives({ baseline: bedBase, candidates: [A] }).alternatives[0]!;
    const delta = (over: Partial<MeasurementDelta> = {}): MeasurementDelta => ({ dimension: 'alignment', ruleId: 'vc:alignment.axes', unit: 'deg', baseline: 7, candidate: 0, direction: 'improved', evidence: 'objective', ...over });
    it('always requires approval and explains in EN and TR from the measurements', () => {
      const r = buildSuggestion({ kind: 'objective_improvement', alternative: picked, baseRevision: 'rev-1', deltas: [delta(), delta({ dimension: 'negativeSpace', ruleId: 'vc:space.negative', unit: 'ratio', baseline: 0.2, candidate: 0.25, direction: 'regressed' })] });
      expect(r.ok && r.suggestion.requiresApproval).toBe(true);
      if (!r.ok) throw new Error('expected a suggestion');
      expect(r.suggestion.tradeOffs).toHaveLength(1);
      expect(r.suggestion.verification.checks.every((c) => c.outcome === 'pass')).toBe(true);
      expect(r.suggestion.explanation.en).toContain('7');
      expect(r.suggestion.explanation.tr).toContain('hizalama');
      expect(r.suggestion.knowledgeVersions).toMatchObject({ design: 'v1', spatialHash: '94fea5fe', visual: 'visual-v1' });
    });
    it('needs a profile and preference evidence for a recommendation and a measured gain for an objective improvement', () => {
      const pref = delta({ evidence: 'subjective-preference' });
      expect(buildSuggestion({ kind: 'preference_recommendation', alternative: picked, baseRevision: 'rev-1', deltas: [pref] })).toMatchObject({ ok: false, reason: 'no_profile' });
      expect(buildSuggestion({ kind: 'preference_recommendation', alternative: picked, baseRevision: 'rev-1', deltas: [delta()], profile: profileFixture() })).toMatchObject({ ok: false, reason: 'no_preference_evidence' });
      const ok = buildSuggestion({ kind: 'preference_recommendation', alternative: picked, baseRevision: 'rev-1', deltas: [pref], profile: profileFixture() });
      expect(ok.ok && ok.suggestion.profile).toMatchObject({ ownerId: 'owner-fixture', revision: 1 });
      expect(buildSuggestion({ kind: 'objective_improvement', alternative: picked, baseRevision: 'rev-1', deltas: [pref] })).toMatchObject({ ok: false, reason: 'no_improvement' });
    });
    it('refuses an unverified alternative and lists unmeasured evidence as missing', () => {
      const bad = make('bad', moveTo(bedItems, 'ns-l', 0.7, 0.2));
      const fake = { id: 'bad', candidate: bad, changedItemIds: ['ns-l'], maxDisplacementM: 1, maxRotationRad: 0 };
      expect(buildSuggestion({ kind: 'objective_improvement', alternative: fake, baseRevision: 'rev-1', deltas: [delta()] })).toMatchObject({ ok: false, reason: 'not_verified' });
      const r = buildSuggestion({ kind: 'objective_improvement', alternative: picked, baseRevision: 'rev-1', deltas: [delta(), delta({ dimension: 'balance', ruleId: 'vc:balance.symmetry', direction: 'unmeasured', evidence: 'unavailable' })] });
      expect(r.ok && r.suggestion.missingEvidence).toEqual(['balance:vc:balance.symmetry']);
    });
  });
});
