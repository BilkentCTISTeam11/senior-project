import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { build, PRODUCTS, scene } from './../graph/kit.fixture';
import { poseHashOf } from '../graph/select';
import { bedroom, livingRoom, room } from '../graph/testKit';
import { profileFixture } from '../preferences/fixtures';
import {
  ALTERNATIVE_THRESHOLDS, buildSuggestion, deltaOf, isIssuedReport, reportVerified, selectAlternatives, validateConstraints, constraintsHash, verifyCandidate, CHECK_IDS,
  type CandidateConstraints, type CandidateInput, type MeasurementInput, type VerifyContext, type VerificationReport,
} from './index';

const deepFreeze = <T>(v: T): T => { if (v && typeof v === 'object' && !Object.isFrozen(v) && !(v instanceof Map)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); } return v; };
const moveTo = (items: PlacedItem[], id: string, x: number, z: number, y?: number) => items.map((i) => i.id === id ? { ...i, position: { ...i.position, x, z, ...(y === undefined ? {} : { y }) } } : i);

const bedItems = bedroom();
const bedRoom = room(4.5, 4.5);
const bedBase = scene(bedItems);
const bedGraph = build(bedItems);
const constraintsOf = (over: Partial<CandidateConstraints> = {}, baseline: SceneDocument = bedBase): CandidateConstraints => ({
  source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseline), protectedObjectIds: ['bed'], protectedRegions: [],
  movementScopeIds: ['lamp', 'berjer', 'wardrobe'], mandatory: [{ id: 'm1', kind: 'present', itemId: 'wardrobe' }], requiredCirculationWidthM: 0.3, ...over });
const ctxOf = (over: Partial<VerifyContext> = {}, c: Partial<CandidateConstraints> = {}): VerifyContext => ({
  room: bedRoom, products: PRODUCTS, graph: bedGraph, baseline: bedBase, constraints: constraintsOf(c), ...over });
const verify = (items: PlacedItem[], over: Partial<VerifyContext> = {}, c: Partial<CandidateConstraints> = {}, rev = 'rev-1') =>
  verifyCandidate({ ...ctxOf(over, c), candidate: { scene: scene(items), baseRevision: rev } });
const outcome = (r: VerificationReport, id: string) => r.checks.find((k) => k.id === id)!.outcome;
const input = (id: string, items: PlacedItem[], rev = 'rev-1'): CandidateInput => ({ id, scene: scene(items), baseRevision: rev });
const lampAt = (x: number, z: number) => moveTo(bedItems, 'lamp', x, z);
const lampBase = bedItems.find((i) => i.id === 'lamp')!;

describe('verifyCandidate', () => {
  it('passes every check for an unchanged layout and an in-scope move, is deterministic and does not mutate inputs', () => {
    const frozen = deepFreeze(ctxOf());
    const before = JSON.stringify(frozen);
    const r = verifyCandidate({ ...frozen, candidate: { scene: bedBase, baseRevision: 'rev-1' } });
    expect(JSON.stringify(frozen)).toBe(before);
    expect(r.checks.map((c) => c.id).sort()).toEqual([...CHECK_IDS].sort());
    expect(r.checks.filter((c) => c.outcome !== 'pass')).toEqual([]);
    expect(r.verified && isIssuedReport(r) && Object.isFrozen(r)).toBe(true);
    const moved = verify(lampAt(4.2, 1.2));
    expect(moved.verified).toBe(true);
    expect(moved.verificationHash).toBe(verify(lampAt(4.2, 1.2)).verificationHash);
    expect(moved.verificationHash).not.toBe(r.verificationHash);
  });
  it('fails on revision mismatch, baseline fingerprint, room id and unknown constraint ids (M2, LOW)', () => {
    expect(outcome(verify(bedItems, {}, {}, 'rev-2'), 'identity')).toBe('fail');
    expect(outcome(verify(bedItems, {}, { baselineFingerprint: 'other' }), 'identity')).toBe('fail');
    expect(outcome(verify(bedItems, { roomId: 'another-room' }), 'identity')).toBe('fail');
    for (const over of [{ protectedObjectIds: ['ghost'] }, { movementScopeIds: ['ghost'] }, { mandatory: [{ id: 'm', kind: 'present' as const, itemId: 'ghost' }] }]) {
      expect(outcome(verify(bedItems, {}, over), 'identity')).toBe('fail');
    }
  });
  it('refuses unvalidated constraints: a preference-sourced constraint set is never verified (M2)', () => {
    const r = verify(bedItems, {}, { source: 'preferences' as unknown as 'user' });
    expect(outcome(r, 'constraints')).toBe('fail');
    expect(r.verified).toBe(false);
    expect(r.checks).toHaveLength(CHECK_IDS.length);
  });
  it('fails on incomplete or altered inventory, including assetVersion and origin', () => {
    expect(outcome(verify(bedItems.filter((i) => i.id !== 'lamp')), 'inventory')).toBe('fail');
    expect(outcome(verify(bedItems.map((i) => i.id === 'lamp' ? { ...i, productId: 'shelf' } : i)), 'inventory')).toBe('fail');
    expect(outcome(verify([...bedItems, { ...bedItems[0]!, id: 'extra' }]), 'inventory')).toBe('fail');
    expect(outcome(verify(bedItems.map((i) => i.id === 'lamp' ? { ...i, assetVersion: (i.assetVersion ?? 1) + 1 } : i)), 'inventory')).toBe('fail');
    expect(outcome(verify(bedItems.map((i) => i.id === 'lamp' ? { ...i, origin: i.origin === 'AI' ? 'MANUAL' : 'AI' } as PlacedItem : i)), 'inventory')).toBe('fail');
  });
  it('fails when anything outside the items changes (sceneEnvelope, H4)', () => {
    const r = verifyCandidate({ ...ctxOf(), candidate: { scene: { ...bedBase, floor: { key: 'floor/other' } }, baseRevision: 'rev-1' } });
    expect(outcome(r, 'sceneEnvelope')).toBe('fail');
    expect(r.verified).toBe(false);
    const w = verifyCandidate({ ...ctxOf(), candidate: { scene: { ...bedBase, defaultWall: { key: 'wall/other' } }, baseRevision: 'rev-1' } });
    expect(outcome(w, 'sceneEnvelope')).toBe('fail');
  });
  it('fails when an out-of-scope item moves or a protected object moves (even by a hair rotation, M3)', () => {
    expect(verify(moveTo(bedItems, 'ns-l', 0.7, 0.2)).checks.find((c) => c.id === 'scope')).toMatchObject({ outcome: 'fail', itemIds: ['ns-l'] });
    expect(verify(moveTo(bedItems, 'bed', 2.05, 1.07), {}, { movementScopeIds: ['bed', 'lamp'] }).checks.find((c) => c.id === 'protectedPoses')).toMatchObject({ outcome: 'fail', itemIds: ['bed'] });
    const turned = bedItems.map((i) => i.id === 'bed' ? { ...i, rotationY: i.rotationY + 5e-4 } : i);
    expect(outcome(verify(turned, {}, { movementScopeIds: ['bed', 'lamp'] }), 'protectedPoses')).toBe('fail');
  });
  it('fails when an item intrudes into a protected region', () => {
    const region = { id: 'path', polygon: [[3.6, 1.5], [4.4, 1.5], [4.4, 2.3], [3.6, 2.3]] as [number, number][] };
    const nr = { mode: 'no_regression' as const };
    expect(outcome(verify(moveTo(bedItems, 'lamp', 4.0, 1.9), nr, { protectedRegions: [region] }), 'protectedRegions')).toBe('fail');
    expect(outcome(verify(lampAt(4.2, 1.2), nr, { protectedRegions: [region] }), 'protectedRegions')).toBe('pass');
    // absolute mode also refuses an intrusion that the baseline already had (berjer sits in the region)
    expect(outcome(verify(lampAt(4.2, 1.2), {}, { protectedRegions: [region] }), 'protectedRegions')).toBe('fail');
  });
  it('fails mandatory requirements', () => {
    const near = { id: 'm2', kind: 'near' as const, itemId: 'lamp', targetId: 'berjer', maxGapM: 0.5 };
    expect(outcome(verify(bedItems, {}, { mandatory: [near] }), 'mandatory')).toBe('pass');
    expect(outcome(verify(lampAt(4.2, 0.6), {}, { mandatory: [near] }), 'mandatory')).toBe('fail');
    expect(outcome(verify(bedItems, {}, { mandatory: [{ id: 'm3', kind: 'pose', itemId: 'lamp', x: 0.5, z: 0.5, toleranceM: 0.1 }] }), 'mandatory')).toBe('fail');
  });
  it('fails on a new hard physical issue (overlap)', () => {
    expect(outcome(verify(lampAt(2.0, 1.07)), 'physicalSafety')).toBe('fail');
  });

  it('is not verified when an item has no product dimensions, even when it is moved onto a protected object (H3)', () => {
    const ghost = { ...lampBase, id: 'ghost', productId: 'no-such-product', position: { ...lampBase.position, x: 4.2, z: 1.2 } };
    const base2 = scene([...bedItems, ghost]);
    const c = constraintsOf({ movementScopeIds: ['ghost'] }, base2);
    const onBed = moveTo([...bedItems, ghost], 'ghost', 2.0, 1.07);
    const r = verifyCandidate({ ...ctxOf({ baseline: base2 }, c), candidate: { scene: scene(onBed), baseRevision: 'rev-1' } });
    expect(r.verified).toBe(false);
    expect(['dims', 'physicalSafety', 'protectedRegions', 'circulation'].map((id) => outcome(r, id))).toEqual(['unmeasurable', 'unmeasurable', 'unmeasurable', 'unmeasurable']);
  });

  describe('modes and preexisting issues (M1)', () => {
    // The baseline lamp overlaps the bed edge.
    const bedAt = bedItems.find((i) => i.id === 'bed')!.position;
    const overlapping = moveTo(bedItems, 'lamp', bedAt.x + 0.9, bedAt.z);
    const deeper = moveTo(bedItems, 'lamp', bedAt.x + 0.5, bedAt.z);
    const base = scene(overlapping);
    const both = (items: PlacedItem[], mode: 'absolute' | 'no_regression') =>
      verifyCandidate({ ...ctxOf({ baseline: base, mode }, constraintsOf({}, base)), candidate: { scene: scene(items), baseRevision: 'rev-1' } });
    it('the premise: the baseline overlap is a hard issue', () => {
      expect(outcome(both(overlapping, 'absolute'), 'physicalSafety')).toBe('fail');
    });
    it('absolute mode never verifies a candidate with any hard issue, even a preexisting one', () => {
      expect(both(overlapping, 'absolute').verified).toBe(false);
    });
    it('no_regression mode accepts an unchanged preexisting issue, reports it, and rejects one that grows', () => {
      const same = both(overlapping, 'no_regression');
      expect(outcome(same, 'physicalSafety')).toBe('pass');
      expect(same.preexistingIssues).toBeGreaterThan(0);
      expect(outcome(both(deeper, 'no_regression'), 'physicalSafety')).toBe('fail');
    });
  });

  describe('carried children', () => {
    const items = livingRoom();
    const base = scene(items);
    const graph = build(items);
    const living = (next: PlacedItem[], scopeIds = ['unit', 'tv']): VerifyContext & { candidate: { scene: SceneDocument; baseRevision: string } } =>
      ({ room: room(6, 5), products: PRODUCTS, graph, baseline: base, constraints: constraintsOf({ movementScopeIds: scopeIds, protectedObjectIds: [], mandatory: [] }, base), candidate: { scene: scene(next), baseRevision: 'rev-1' } });
    const shift = (list: PlacedItem[], ids: string[]) => list.map((i) => ids.includes(i.id) ? { ...i, position: { ...i.position, x: i.position.x + 0.4 } } : i);
    it('fails when the child is left behind and passes when it travels with its host', () => {
      expect(verifyCandidate(living(shift(items, ['unit']))).checks.find((c) => c.id === 'carried')).toMatchObject({ outcome: 'fail', itemIds: ['tv'] });
      expect(outcome(verifyCandidate(living(shift(items, ['unit', 'tv']))), 'carried')).toBe('pass');
    });
    it('does not let a child move on its own outside the scope', () => {
      expect(outcome(verifyCandidate(living(shift(items, ['tv']), ['unit'])), 'scope')).toBe('fail');
    });
    it('checks slot.hostItemId hosts as well as parentItemId (LOW)', () => {
      const slotOnly = items.map((i) => i.id === 'tv' ? { ...i, parentItemId: undefined, slot: { hostItemId: 'unit', key: 'top' } } as PlacedItem : i);
      const b = scene(slotOnly);
      const c = { ...living(shift(slotOnly, ['unit'])), baseline: b, constraints: constraintsOf({ movementScopeIds: ['unit', 'tv'], protectedObjectIds: [], mandatory: [] }, b) };
      expect(verifyCandidate(c).checks.find((k) => k.id === 'carried')).toMatchObject({ outcome: 'fail', itemIds: ['tv'] });
    });
    describe('declared carried pairs (trusted constraint)', () => {
      const loose = items.map((i) => i.id === 'tv' ? ({ ...i, parentItemId: undefined } as PlacedItem) : i);
      const lb = scene(loose);
      const decl = [{ hostId: 'unit', childId: 'tv' }];
      const ctx = (next: PlacedItem[], carried: readonly { hostId: string; childId: string }[] | undefined = decl) =>
        ({ ...living(next), baseline: lb, constraints: constraintsOf({ movementScopeIds: ['unit', 'tv'], protectedObjectIds: [], mandatory: [], ...(carried ? { carried } : {}) }, lb) });
      it('passes when the declared pair moves together', () => expect(outcome(verifyCandidate(ctx(shift(loose, ['unit', 'tv']))), 'carried')).toBe('pass'));
      it('fails when the host moves alone', () => expect(verifyCandidate(ctx(shift(loose, ['unit']))).checks.find((k) => k.id === 'carried')).toMatchObject({ outcome: 'fail', itemIds: ['tv'] }));
      it('fails when the child moves alone', () => expect(verifyCandidate(ctx(shift(loose, ['tv']))).checks.find((k) => k.id === 'carried')).toMatchObject({ outcome: 'fail', itemIds: ['tv'] }));
      it('is unchanged without a declaration', () => expect(outcome(verifyCandidate(ctx(shift(loose, ['unit']), [])), 'carried')).toBe('pass'));
      it('rejects invalid ids and shapes, and changes the constraints hash', () => {
        expect(outcome(verifyCandidate(ctx(loose, [{ hostId: 'unit', childId: 'nope' }])), 'identity')).toBe('fail');
        const raw = constraintsOf({ carried: decl });
        expect(validateConstraints(raw).ok).toBe(true);
        for (const bad of [[{ hostId: 'a', childId: 'a' }], [{ hostId: 'a', childId: 'b' }, { hostId: 'a', childId: 'b' }], [{ hostId: 'a', childId: 'b' }, { hostId: 'b', childId: 'a' }], 'x', [{ hostId: 1 }]]) {
          expect(validateConstraints({ ...raw, carried: bad }).ok, JSON.stringify(bad)).toBe(false);
        }
        expect(constraintsHash(raw)).not.toBe(constraintsHash(constraintsOf()));
      });
    });
  });
});

describe('constraints contract', () => {
  it('accepts only user or server sources, rejects preference data, and returns a deep copy', () => {
    const raw = constraintsOf();
    const ok = validateConstraints(raw);
    expect(ok.ok && ok.constraints !== raw && Object.isFrozen(ok.constraints)).toBe(true);
    expect(validateConstraints({ ...raw, source: 'preferences' })).toMatchObject({ ok: false });
    const mixed = validateConstraints({ ...raw, ownerId: 'o', balance: {} });
    expect(mixed.ok ? [] : mixed.issues.map((i) => i.code)).toContain('preference_data');
    expect(validateConstraints({ ...raw, requiredCirculationWidthM: 0 }).ok).toBe(false);
  });
});

describe('selectAlternatives', () => {
  const sel = (candidates: CandidateInput[], extra: Partial<Parameters<typeof selectAlternatives>[0]> = {}, ctx: VerifyContext = ctxOf()) =>
    selectAlternatives({ context: ctx, candidates, ...extra });
  const A = input('a', lampAt(4.2, 1.2)), B = input('b', lampAt(4.2, 1.9)), C = input('c', lampAt(4.2, 0.6)), D = input('d', lampAt(3.9, 0.7));

  it('returns at most three verified, distinct alternatives and issues the reports itself', () => {
    const r = sel([A, B, C, D]);
    expect(r.status).toBe('alternatives');
    expect(r.alternatives).toHaveLength(3);
    expect(r.alternatives.every((a) => isIssuedReport(a.candidate.report) && reportVerified(a.candidate.report))).toBe(true);
    expect(r.rejected.filter((x) => x.reason === 'over_cap' || x.reason === 'not_different_enough' || x.reason === 'near_duplicate')).toHaveLength(1);
  });
  it('cannot be forced past the cap: NaN max fails closed, a huge max stays 3, hardCap or bad thresholds are refused (H1)', () => {
    expect(sel([A, B, C, D], { max: NaN }).alternatives).toHaveLength(0);
    expect(sel([A, B, C, D], { max: Infinity }).alternatives).toHaveLength(0);
    expect(sel([A, B, C, D], { max: 99 }).alternatives.length).toBeLessThanOrEqual(3);
    expect(sel([A, B, C, D], { max: 1 }).alternatives).toHaveLength(1);
    expect(sel([A, B, C, D], { max: -2 }).alternatives).toHaveLength(0);
    expect(sel([A, B], { thresholds: { hardCap: 10 } as never }).status).toBe('invalid_input');
    for (const bad of [NaN, -1, 0, Infinity]) {
      const r = sel([A, B], { thresholds: { maxDisplacementM: bad } });
      expect(r).toMatchObject({ status: 'invalid_input', alternatives: [] });
      expect(r.invalidThresholds).toEqual(['maxDisplacementM']);
    }
    expect(ALTERNATIVE_THRESHOLDS).not.toHaveProperty('hardCap');
  });
  it('does not trust anything the caller says about verification: an out-of-scope move is rejected by re-verification (H2)', () => {
    const forged = { ...input('bad', moveTo(bedItems, 'ns-l', 0.7, 0.2)), report: { checks: [], verified: true, poseHash: 'x' } } as CandidateInput;
    const r = sel([forged, A]);
    expect(r.alternatives.map((x) => x.id)).toEqual(['a']);
    expect(r.rejected).toContainEqual({ id: 'bad', reason: 'not_verified' });
    expect(isIssuedReport({ checks: [], verified: true })).toBe(false);
    expect(reportVerified({ checks: [] })).toBe(false);
    const real = verify(bedItems);
    expect(reportVerified({ checks: real.checks.slice(1) })).toBe(false);
    expect(reportVerified({ checks: [...real.checks.slice(0, -1), { ...real.checks.at(-1)!, outcome: 'unmeasurable' }] })).toBe(false);
  });
  it('binds every candidate to the full scene, one baseline and one constraints hash (H2)', () => {
    const variant = bedItems.map((i) => i.id === 'lamp' ? { ...i, variantId: 'other' } as PlacedItem : i);
    const r = sel([input('v', moveTo(variant, 'lamp', 4.2, 1.2)), A]);
    expect(r.rejected).toContainEqual({ id: 'v', reason: 'not_verified' });
    const hashes = new Set(sel([A, B]).alternatives.map((a) => `${a.candidate.report.constraintsHash}|${a.candidate.report.baselineHash}`));
    expect(hashes.size).toBe(1);
    expect(verify(bedItems, {}, { baselineFingerprint: poseHashOf(scene(lampAt(4.2, 1.2))) }).verified).toBe(false);
    expect(sel([A, { ...A, id: 'a' }]).rejected).toContainEqual({ id: 'a', reason: 'duplicate_id' });
    expect(sel([A, { ...A, id: 'a2' }]).rejected).toContainEqual({ id: 'a2', reason: 'duplicate_scene' });
  });
  it('uses the injected comparator for order', () => {
    const r = sel([A, B, C, D], { comparator: (x, y) => (x.id === 'd' ? -1 : y.id === 'd' ? 1 : 0), max: 1 });
    expect(r.alternatives.map((x) => x.id)).toEqual(['d']);
  });
  it('removes near duplicates (including a few centimetres away, and height-only changes) and near-baseline candidates (M5)', () => {
    const near = input('a-near', lampAt(4.22, 1.2)), sixCm = input('a-6cm', lampAt(4.14, 1.2));
    const still = input('still', lampAt(lampBase.position.x + 0.01, lampBase.position.z));
    const r = sel([A, near, sixCm, still]);
    expect(r.alternatives.map((x) => x.id)).toEqual(['a']);
    const reasons = Object.fromEntries(r.rejected.map((x) => [x.id, x.reason]));
    expect(reasons['a-near']).toBe('near_duplicate');
    expect(reasons['a-6cm']).toBe('not_different_enough');
    expect(reasons.still).toBe('near_duplicate_of_baseline');
    const raised = input('raised', moveTo(bedItems, 'lamp', lampBase.position.x, lampBase.position.z, lampBase.position.y + 0.3));
    expect(sel([raised]).rejected.find((x) => x.id === 'raised')?.reason).not.toBe('near_duplicate_of_baseline');
  });
  it('returns one when only one is valid and none when none is', () => {
    const bad = input('bad', moveTo(bedItems, 'ns-l', 0.7, 0.2));
    expect(sel([A, bad]).alternatives.map((x) => x.id)).toEqual(['a']);
    expect(sel([bad])).toMatchObject({ status: 'no_satisfactory_alternative', alternatives: [] });
    expect(sel([]).status).toBe('no_satisfactory_alternative');
  });
  it('derives baseline retention from full-scene equality, never from a flag, and only when the baseline verifies (M4)', () => {
    expect(sel([input('same', bedItems), A, B, C]).baselineRetained).toBe(true);
    expect(sel([input('same', bedItems), A, B, C]).alternatives).toHaveLength(3);
    expect(sel([A]).baselineRetained).toBe(false);
    expect(sel([{ ...input('flag', lampAt(4.2, 1.2)), isBaseline: true } as CandidateInput]).baselineRetained).toBe(false);
    const variant = bedItems.map((i) => i.id === 'lamp' ? { ...i, variantId: 'other' } as PlacedItem : i);
    expect(sel([input('same-poses', variant)]).baselineRetained).toBe(false);
    const bedAt = bedItems.find((i) => i.id === 'bed')!.position;
    const bad = scene(moveTo(bedItems, 'lamp', bedAt.x + 0.9, bedAt.z));
    expect(selectAlternatives({ context: ctxOf({ baseline: bad }, constraintsOf({}, bad)), candidates: [{ id: 'same', scene: bad, baseRevision: 'rev-1' }] }).baselineRetained).toBe(false);
  });
  it('does not mutate its inputs', () => {
    expect(() => sel(deepFreeze([A, B]) as CandidateInput[], {}, deepFreeze(ctxOf()))).not.toThrow();
  });

  describe('suggestions', () => {
    const ctx = ctxOf();
    const picked = sel([A]).alternatives[0]!;
    const m = (over: Partial<MeasurementInput> = {}): MeasurementInput => ({ dimension: 'alignment', ruleId: 'vc:alignment.axes', unit: 'deg', baseline: 7, candidate: 0, higherIsBetter: false, evidence: 'objective', ...over });
    const make = (over: Partial<Parameters<typeof buildSuggestion>[0]> = {}) =>
      buildSuggestion({ kind: 'objective_improvement', alternative: picked, context: ctx, baseRevision: 'rev-1', measurements: [m()], ...over });
    it('always requires approval, copies the result, and explains in EN and TR from the measurements', () => {
      const r = make({ measurements: [m(), m({ dimension: 'negativeSpace', ruleId: 'vc:space.negative', unit: 'ratio', baseline: 0.2, candidate: 0.25, higherIsBetter: false, tradeOffNote: { en: 'tighter', tr: 'daha sıkışık' } })] });
      if (!r.ok) throw new Error('expected a suggestion');
      expect(r.suggestion.requiresApproval).toBe(true);
      expect(r.suggestion.tradeOffs).toHaveLength(1);
      expect(r.suggestion.verification.checks.every((c) => c.outcome === 'pass')).toBe(true);
      expect(r.suggestion.explanation.en).toContain('every safety and constraint check passed');
      expect(r.suggestion.explanation.tr).toContain('hizalama');
      expect(r.suggestion.sceneFingerprint).toBe(picked.candidate.report.sceneHash);
      expect(r.suggestion.knowledgeVersions).toMatchObject({ design: 'v1', spatialHash: '94fea5fe', visual: 'visual-v1' });
    });
    it('recomputes the direction from the numbers and a descriptor (M7)', () => {
      expect(deltaOf(m()).direction).toBe('improved');
      expect(deltaOf(m({ higherIsBetter: true })).direction).toBe('regressed');
      expect(deltaOf(m({ higherIsBetter: undefined })).direction).toBe('unmeasured');
      expect(deltaOf(m({ candidate: undefined })).direction).toBe('unmeasured');
      expect(deltaOf(m({ candidate: NaN })).direction).toBe('unmeasured');
      expect(deltaOf(m({ baseline: 5, candidate: 5 })).direction).toBe('unchanged');
      expect(deltaOf(m({ higherIsBetter: undefined, targetBand: { min: 0.3, max: 0.5 }, baseline: 0.1, candidate: 0.4 })).direction).toBe('improved');
      expect(deltaOf(m({ evidence: 'unavailable' })).direction).toBe('unmeasured');
    });
    it('needs both numbers for objective evidence, and a profile plus preference evidence for a recommendation', () => {
      expect(make({ measurements: [m({ baseline: undefined })] })).toMatchObject({ ok: false, reason: 'no_improvement' });
      const pref = m({ evidence: 'subjective-preference' });
      expect(make({ kind: 'preference_recommendation', measurements: [pref] })).toMatchObject({ ok: false, reason: 'no_profile' });
      expect(make({ kind: 'preference_recommendation', measurements: [m()], profile: profileFixture() })).toMatchObject({ ok: false, reason: 'no_preference_evidence' });
      const ok = make({ kind: 'preference_recommendation', measurements: [pref], profile: profileFixture() });
      expect(ok.ok && ok.suggestion.profile).toMatchObject({ ownerId: 'owner-fixture', revision: 1 });
    });
    it('refuses an objective regression without a stated trade-off', () => {
      const worse = m({ dimension: 'cohesion', ruleId: 'vc:cohesion.gap', baseline: 1, candidate: 2 });
      expect(make({ measurements: [m(), worse] })).toMatchObject({ ok: false, reason: 'regression_without_tradeoff_evidence' });
    });
    it('refuses a hand-made, mismatched or stale alternative (M7)', () => {
      expect(make({ alternative: { ...picked } })).toMatchObject({ ok: false, reason: 'not_verified' });
      const other = sel([B]).alternatives[0]!;
      expect(make({ alternative: other, context: ctxOf({}, { baseRevision: 'rev-9' }) })).toMatchObject({ ok: false });
      expect(make({ baseRevision: 'rev-2' })).toMatchObject({ ok: false, reason: 'stale_revision' });
      expect(make({ context: ctxOf({ mode: 'no_regression' }) })).toMatchObject({ ok: false, reason: 'inconsistent_alternative' });
      expect(make({ context: ctxOf({ baseline: scene(lampAt(4.2, 1.9)) }) })).toMatchObject({ ok: false, reason: 'inconsistent_alternative' });
    });
    it('does not claim every check passed when preexisting issues remain, and lists unmeasured evidence as missing', () => {
      const bedAt = bedItems.find((i) => i.id === 'bed')!.position;
      const base = scene(moveTo(bedItems, 'lamp', bedAt.x + 0.9, bedAt.z));
      const c2 = ctxOf({ baseline: base, mode: 'no_regression' }, constraintsOf({}, base));
      const alt = selectAlternatives({ context: c2, candidates: [{ id: 'x', scene: scene(moveTo(bedItems, 'lamp', bedAt.x + 0.9, bedAt.z + 0.0)), baseRevision: 'rev-1' }, { id: 'y', scene: scene(moveTo(bedItems, 'lamp', bedAt.x + 0.9, bedAt.z - 0.6)), baseRevision: 'rev-1' }] }).alternatives;
      if (alt[0]) {
        const r = buildSuggestion({ kind: 'objective_improvement', alternative: alt[0], context: c2, baseRevision: 'rev-1', measurements: [m()] });
        if (r.ok) { expect(r.suggestion.explanation.en).not.toContain('every safety and constraint check passed'); expect(r.suggestion.explanation.en).toContain('already present'); }
      }
      const r2 = make({ measurements: [m(), m({ dimension: 'balance', ruleId: 'vc:balance.symmetry', evidence: 'unavailable' })] });
      expect(r2.ok && r2.suggestion.missingEvidence).toEqual(['balance:vc:balance.symmetry']);
    });
  });
});
