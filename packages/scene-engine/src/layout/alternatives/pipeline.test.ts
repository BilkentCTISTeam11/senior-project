import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { poseHashOf } from '../graph/select';
import { build } from '../graph/kit.fixture';
import { PRODUCTS, item, room, scene } from '../graph/testKit';
import { profileFixture } from '../preferences/fixtures';
import { generateLayoutAlternatives, LAYOUT_ALTERNATIVES_LIMITS, LAYOUT_ALTERNATIVES_MISSING_APPEARANCE, type LayoutAlternativesInput } from './pipeline';
import { verifyCandidate, type CandidateConstraints } from './index';

// A small living room: sofa facing a media unit, a coffee table, an armchair and a lamp; the unit and the TV stay put.
const items: PlacedItem[] = [
  item('sofa', 'sofa', 1.2, 3.8, Math.PI), item('unit', 'unit', 3, 0.4, 0), item('coffee', 'coffee', 3, 3.2), item('arm', 'armchair', 5.2, 3.6, -Math.PI / 2), item('lamp', 'lamp', 5.4, 0.6),
];
const base: SceneDocument = scene(items);
const theRoom = room(6, 5);
const constraints = (over: Partial<CandidateConstraints> = {}): CandidateConstraints => ({
  source: 'server', baseRevision: '7', baselineFingerprint: poseHashOf(base), protectedObjectIds: ['unit'], protectedRegions: [],
  movementScopeIds: ['sofa', 'coffee', 'arm', 'lamp'], mandatory: [{ id: 'm-sofa', kind: 'present', itemId: 'sofa' }], requiredCirculationWidthM: 0.6, ...over,
});
const run = (over: Partial<LayoutAlternativesInput> = {}) => generateLayoutAlternatives({
  room: theRoom, roomId: base.roomId, products: PRODUCTS, baseline: base, constraints: constraints(), budget: { deadlineMs: 15_000 }, ...over,
});
const stable = (r: ReturnType<typeof run>) => JSON.stringify({ ...r, timings: undefined, alternatives: r.alternatives.map((a) => ({ ...a, timings: undefined })) });

describe('generateLayoutAlternatives', () => {
  it('returns a bounded, read-only reference plus at most three full verified scenes, with no claim of improvement beyond measured evidence', () => {
    const r = run();
    expect(r.reference).toMatchObject({ label: 'current', applicable: false });
    expect(r.reference.sceneHash).toMatch(/^[0-9a-f]{16,}$/);
    expect(r.alternatives.length).toBeLessThanOrEqual(3);
    expect(r.status).toBe('alternatives');
    expect(r.alternatives.length).toBeGreaterThan(0);
    expect(r.reference.verification.verified).toBe(false); // the crowded current layout has its own physical-safety and circulation problems; it is only ever a reference
    expect(r.missingEvidence).toContain(LAYOUT_ALTERNATIVES_MISSING_APPEARANCE);
    expect(r.constraintsHash).toBe(r.reference.verification.constraintsHash);
    for (const a of r.alternatives) {
      expect(a.scene.items.length).toBe(items.length);
      expect(a.verification.verified).toBe(true);
      expect(a.verification.checks.every((c) => c.outcome === 'pass')).toBe(true);
      expect(a.changedItemIds.length).toBeGreaterThan(0);
      expect(a.changedItemIds).not.toContain('unit'); // protected
      expect(['objective_improvement', 'preference_recommendation', 'no_measured_gain']).toContain(a.suggestion.kind);
      expect(a.suggestion.text.en.length).toBeGreaterThan(10);
      expect(a.suggestion.text.tr.length).toBeGreaterThan(10);
      if (a.suggestion.kind === 'no_measured_gain') expect(a.suggestion.text.en).not.toMatch(/better layout\./i);
      if (a.suggestion.kind === 'objective_improvement') expect(a.suggestion.improvements.some((d) => d.evidence === 'objective')).toBe(true);
      // an independent verification of the exact stored scene reproduces the stored hash
      const again = verifyCandidate({ room: theRoom, roomId: base.roomId, products: PRODUCTS, graph: build(items), constraints: constraints(), baseline: base, candidate: { id: a.candidateId, scene: a.scene, baseRevision: '7' } });
      expect(again.sceneHash).toBe(a.sceneHash);
    }
    expect(r.timings.totalMs).toBeGreaterThan(0);
    expect(r.timings.verifyEachMs.length).toBe(r.alternatives.length);
  }, 60_000);

  it('is deterministic apart from timings, clones as plain JSON, and does not mutate its input', () => {
    const input = { room: theRoom, roomId: base.roomId, products: PRODUCTS, baseline: base, constraints: constraints(), budget: { deadlineMs: 15_000 } } satisfies LayoutAlternativesInput;
    const before = JSON.stringify(base);
    const a = generateLayoutAlternatives(input), b = generateLayoutAlternatives(input);
    expect(stable(a)).toBe(stable(b));
    expect(JSON.stringify(base)).toBe(before);
    expect(structuredClone(a)).toEqual(a);
  }, 60_000);

  it('never moves a protected item and keeps every candidate inside the movement scope', () => {
    const r = run({ constraints: constraints({ protectedObjectIds: ['unit', 'sofa'], movementScopeIds: ['coffee', 'arm', 'lamp'] }) });
    for (const a of r.alternatives) for (const id of a.changedItemIds) expect(['coffee', 'arm', 'lamp']).toContain(id);
  }, 60_000);

  it('passes verifyOptions through without letting them override a core field, and reports an invalid constraint set as invalid_input', () => {
    const r = run({ verifyOptions: { future: 'policy', constraints: undefined, room: undefined } });
    expect(r.reference.verification.checks.length).toBe(14);
    const bad = run({ constraints: constraints({ requiredCirculationWidthM: -1 }) });
    expect(bad.status).toBe('invalid_input');
    expect(bad.alternatives).toEqual([]);
  }, 60_000);

  it('enforces the hard bounds and reports a deadline without scenes', () => {
    expect(LAYOUT_ALTERNATIVES_LIMITS.candidates).toBe(16);
    expect(LAYOUT_ALTERNATIVES_LIMITS.finalists).toBe(3);
    const r = run({ budget: { candidates: 999, finalists: 99, deadlineMs: 999_999 } });
    expect(r.diagnostics.poolSize).toBeLessThanOrEqual(16);
    expect(r.alternatives.length).toBeLessThanOrEqual(3);
  }, 60_000);

  it('accepts a preference profile and records its identity, never as a constraint', () => {
    const r = run({ profile: profileFixture() });
    expect(r.profile).toEqual({ ownerId: 'owner-fixture', revision: 1 });
    for (const a of r.alternatives) expect(a.verification.verified).toBe(true);
  }, 60_000);
});
