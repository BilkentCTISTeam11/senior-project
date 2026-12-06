import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { PRODUCTS, scene } from '../../graph/kit.fixture';
import { poseHashOf, candidateIdOf, selectLayout } from '../../graph/select';
import { bedroomScene, candidate, livingIn, type Scenario } from '../../graph/objective.scenes.fixture';
import type { CandidateInput, RankedCandidate } from '../../graph/types';
import { DESIGN_KNOWLEDGE_V1 } from '../../design-knowledge/catalog';
import { SPATIAL_KNOWLEDGE_V1 } from '../../functional-zoning/knowledge';
import { profileFixture } from '../../preferences/fixtures';
import { selectAlternatives } from '../../alternatives/select';
import type { CandidateConstraints } from '../../alternatives/constraints';
import { compareCandidatesVisual, VISUAL_KNOWLEDGE_V1 } from '../index';
import {
  assessV2Stage1, assessV2Stage2, buildV2Suggestion, compareCandidatesV2, describeMeasure, NEUTRAL_PROFILE, profileComparisonOf, v2Comparator, v2Measurements,
  VISUAL_KNOWLEDGE_V2, VisualV2Cache, type CandidateMeasures, type V2Measure,
} from './index';
import { resolveTier1, resolveTier2, tier1DimsOf, tier2DimsOf, tier2Eligible } from './ranking';

const AT = '2026-01-01T00:00:00Z';
const sourced = <T>(provenance: 'explicit' | 'accepted_suggestion' | 'inferred', value: T) => ({ provenance, value, source: 'test', at: AT });
const profile = (over: Record<string, unknown>) => profileFixture({ balance: { provenance: 'unspecified' }, openness: { provenance: 'unspecified' }, ...over } as never);
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
void lex;

/** Selection harness: every candidate shares one real objective key, so the band is equal by construction. */
function harness(sc: Scenario) {
  const cand = (name: string, items: PlacedItem[]) => candidate(name, items, sc.room);
  const run = (pool: CandidateInput<string>[], winnerIdx: number, patch: (r: RankedCandidate[]) => RankedCandidate[] = (r) => r) => {
    const proto = selectLayout([pool[0]!], sc.graph, sc.policy, sc.ctx).ranked[0]!.objective;
    const ranked = patch(pool.map((c) => ({ id: candidateIdOf(c.scene), objective: proto, inHeadSet: true, inNearTie: true })));
    const winner = { ...pool[winnerIdx]!, id: candidateIdOf(pool[winnerIdx]!.scene), objective: proto };
    const selection = { winner, ranked, decidedBy: 'comfort' as const, rationale: ['LEVEL_COMFORT' as const], acceptable: true };
    return { selection, pool, room: sc.room, products: sc.ctx.products, graph: sc.graph };
  };
  return { cand, run };
}

describe('visual-v2 knowledge', () => {
  it('links the unchanged V1, spatial-v1 and visual-v1 hashes, is immutable, and leaves visual-v1 untouched', () => {
    expect(DESIGN_KNOWLEDGE_V1.hash).toBe('67fe2476');
    expect(SPATIAL_KNOWLEDGE_V1.hash).toBe('94fea5fe');
    expect(VISUAL_KNOWLEDGE_V1.hash).toBe('425268b2');
    expect(VISUAL_KNOWLEDGE_V2).toMatchObject({ version: 'visual-v2', baseHash: '67fe2476', spatialHash: '94fea5fe', visualV1Hash: '425268b2' });
    expect(VISUAL_KNOWLEDGE_V2.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(Object.isFrozen(VISUAL_KNOWLEDGE_V2.measures)).toBe(true);
    for (const p of Object.values(VISUAL_KNOWLEDGE_V2.provisional)) expect(p.provenance).toBe('Renoda provisional');
  });
});

describe('measures and wording', () => {
  const living = livingIn(6, 5, 0);
  const input = (items: PlacedItem[]) => ({ room: living.room, scene: scene(items), products: living.ctx.products, graph: living.graph });
  it('measures continuous near-miss offsets and keeps deliberate angles at zero', () => {
    const turn = (rot: number) => living.baseline.map((i) => i.id === 'sofa' ? { ...i, rotationY: rot } : i);
    const v = (rot: number) => assessV2Stage1(input(turn(rot))).measures.find((m) => m.id === 'vc2:align.axis')!.value;
    expect(v(Math.PI)).toBe(0);
    expect(v(Math.PI + 0.02)).toBeGreaterThan(0);
    expect(v(Math.PI + 0.1)).toBeGreaterThan(v(Math.PI + 0.02));
    expect(v(Math.PI + 0.5)).toBe(0); // 28.6 degrees reads as deliberate, never penalised
  });
  it('separates measured facts, provisional heuristics and preferences in the wording, and fixes the v1 wording issues', () => {
    const report = assessV2Stage1(input(living.baseline));
    const cohesion = report.measures.filter((m) => m.id === 'vc2:cohesion.gap' || m.id === 'vc2:cohesion.compact').map(describeMeasure);
    expect(cohesion.find((l) => l.id === 'vc2:cohesion.gap')?.en).toContain('internal policy');
    expect(cohesion.find((l) => l.id === 'vc2:cohesion.compact')?.en).toContain('Renoda heuristic');
    expect(cohesion.find((l) => l.id === 'vc2:cohesion.compact')?.kind).toBe('provisional');
    expect(cohesion.find((l) => l.id === 'vc2:cohesion.gap')?.kind).toBe('measured');
    expect(describeMeasure(report.measures.find((m) => m.id === 'vc2:weight.lateral')!).kind).toBe('preference');
    const pair: V2Measure = { id: 'vc2:balance.pair', dimension: 'balance', scopeKey: 'p', itemIds: [], value: 0.1, unit: 'ratio', orientation: 'lower', tier: 1, evidence: 'provisional-recommendation', tolerance: 0.02, basis: 'declared', detail: { positionResidualM: 0.2 } };
    const line = describeMeasure(pair);
    expect(line.en).toContain('Elsewhere asymmetry is not judged');
    expect(line.tr).toContain('İma');
    expect(line.tr).toContain('asimetri değerlendirilmez');
  });
  it('treats non-TV focals only where declared, never requires one, and reports several focals as an observation', () => {
    const base = assessV2Stage1(input(living.baseline));
    expect(base.measures.find((m) => m.id === 'vc2:focal.ambiguity')).toBeUndefined();
    const declared = assessV2Stage1({ ...input(living.baseline), focals: [{ id: 'fp', point: [0.2, 4.4], kind: 'fireplace', source: 'user' }] });
    const breach = declared.measures.find((m) => m.id === 'vc2:focal.coneBreach')!;
    expect(breach.detail.focalKinds).toBe('fireplace,tv');
    expect(declared.measures.find((m) => m.id === 'vc2:focal.ambiguity')?.value).toBe(2);
    expect(declared.measures.find((m) => m.id === 'vc2:focal.seatAngle')).toBeDefined();
    const unlocatable = assessV2Stage1({ ...input(living.baseline), focals: [{ id: 'x', kind: 'art', source: 'user' }] });
    expect(unlocatable.unavailable.some((u) => u.scopeKey === 'x')).toBe(true);
  });
  it('stage 2 measures the bounded free-space raster and is cached by scene', () => {
    const cache = new VisualV2Cache();
    const a = assessV2Stage2(input(living.baseline), cache);
    expect(a.measures.map((m) => m.id).sort()).toEqual(['vc2:space.doorOpenness', 'vc2:space.fragmentation', 'vc2:space.largestFree']);
    assessV2Stage2(input(living.baseline), cache);
    expect(cache.counters.stage2Count).toBe(1);
    expect(cache.counters.cacheHits).toBeGreaterThanOrEqual(1);
    expect(Object.isFrozen(a)).toBe(true);
  });
});

describe('profile comparison mapping', () => {
  it('maps nothing for an absent or fully unspecified profile (identical to neutral)', () => {
    expect(profileComparisonOf(undefined)).toBe(NEUTRAL_PROFILE);
    const p = profileComparisonOf(profile({}));
    expect(p.entries).toEqual([]);
    expect(p.dropped).toEqual([]);
    expect(p.hash).toBe(NEUTRAL_PROFILE.hash);
  });
  it('maps preferences to directions with provenance order, and explicit asymmetry drops implied symmetry but inferred asymmetry cannot', () => {
    const p = profileComparisonOf(profile({ visualWeight: sourced('inferred', 'centred'), rhythm: sourced('explicit', 'regular'), openness: sourced('accepted_suggestion', 0.9) }));
    expect(p.entries.map((e) => e.field)).toEqual(['rhythm', 'openness', 'openness', 'visualWeight']);
    expect(p.entries[0]).toMatchObject({ measureId: 'vc2:rhythm.spacing', direction: 'lower', provenance: 'explicit' });
    expect(profileComparisonOf(profile({ balance: sourced('explicit', 'asymmetric') })).dropped).toMatchObject([{ measureId: 'vc2:balance.pair' }]);
    const inferred = profileComparisonOf(profile({ balance: sourced('inferred', 'asymmetric') }));
    expect(inferred.dropped).toEqual([]);
    expect(inferred.unavailable).toContainEqual({ field: 'balance', reason: 'inferred_cannot_change_neutral' });
    expect(profileComparisonOf(profile({ balance: sourced('explicit', 'symmetric') })).symmetricIntent).toBe(true);
    expect(profileComparisonOf(profile({ openness: sourced('explicit', 0.2) })).entries[0]).toMatchObject({ measureId: 'vc2:cohesion.compact', direction: 'higher' });
    expect(profileComparisonOf(profile({ openness: sourced('explicit', 0.55) })).entries).toEqual([]); // inside the dead zone
  });
  it('maps conversation vs tv and activity priorities, and reports tags as unavailable without catalogue tags', () => {
    const tv = profileComparisonOf(profile({ activityPriorities: { tv: sourced('explicit', 0.9), conversation: sourced('explicit', 0.2) } }));
    expect(tv.entries[0]).toMatchObject({ measureId: 'vc2:focal.seatAngle' });
    const conv = profileComparisonOf(profile({ activityPriorities: { tv: sourced('explicit', 0.2), conversation: sourced('explicit', 0.9) } }));
    expect(conv.entries[0]).toMatchObject({ measureId: 'vc2:focal.conversation' });
    const work = profileComparisonOf(profile({ activityPriorities: { work: sourced('explicit', 0.9), seating: sourced('explicit', 0.4) } }));
    expect(work.entries.map((e) => e.groupKind)).toEqual(['work', 'seating']);
    const tags = { styleTags: sourced('explicit', ['modern']) };
    expect(profileComparisonOf(profile(tags)).unavailable).toContainEqual({ field: 'styleTags', reason: 'no_catalogue_tags' });
    expect(profileComparisonOf(profile(tags), { catalogueTagsAvailable: true }).unavailable).toContainEqual({ field: 'styleTags', reason: 'no_positional_effect' });
    expect(profileComparisonOf(profile(tags)).entries).toEqual([]);
  });
});

describe('ranking engine (synthetic measures)', () => {
  const m = (id: V2Measure['id'], scopeKey: string, value: number, orientation: V2Measure['orientation'] = 'lower', basis: V2Measure['basis'] = 'rule', tier: 1 | 2 = 1): V2Measure =>
    ({ id, dimension: 'x', scopeKey, itemIds: [], value, unit: 'ratio', orientation, tier, evidence: 'objective', tolerance: 0.02, basis, detail: {} });
  const cands = (rows: Record<string, V2Measure[]>) => new Map<string, CandidateMeasures>(Object.entries(rows).map(([id, measures]) => [id, { id, measures, stage2: false }]));
  it('never rewards a missing measurement or a disappearing pair', () => {
    const by = cands({ a: [m('vc2:balance.pair', 'p1', 0.4, 'lower', 'role_pattern')], b: [] });
    const dims = tier1DimsOf([...by.values()], NEUTRAL_PROFILE).dims;
    const r = resolveTier1(['a', 'b'], by, dims);
    expect(r.dimensions[0]).toMatchObject({ status: 'incomparable', reason: 'not_measured_by_all' });
    expect(r.status).toBe('none');
    const scopes = cands({ a: [m('vc2:cohesion.gap', 'g1', 0.5)], b: [m('vc2:cohesion.gap', 'g2', 0)] });
    expect(resolveTier1(['a', 'b'], scopes, tier1DimsOf([...scopes.values()], NEUTRAL_PROFILE).dims).dimensions[0]).toMatchObject({ status: 'incomparable', reason: 'different_scopes' });
  });
  it('treats differences inside the tolerance as ties and retains a conflict between dimensions', () => {
    const tie = cands({ a: [m('vc2:cohesion.gap', 'g', 0.5)], b: [m('vc2:cohesion.gap', 'g', 0.51)] });
    expect(resolveTier1(['a', 'b'], tie, tier1DimsOf([...tie.values()], NEUTRAL_PROFILE).dims).status).toBe('tie');
    const conflict = cands({ a: [m('vc2:cohesion.gap', 'g', 0.1), m('vc2:align.axis', 'room', 3)], b: [m('vc2:cohesion.gap', 'g', 0.5), m('vc2:align.axis', 'room', 0)] });
    const r = resolveTier1(['a', 'b'], conflict, tier1DimsOf([...conflict.values()], NEUTRAL_PROFILE).dims);
    expect(r.status).toBe('conflict');
    expect(r.survivors).toEqual(['a', 'b']);
    const dominated = cands({ a: [m('vc2:cohesion.gap', 'g', 0.1), m('vc2:align.axis', 'room', 0)], b: [m('vc2:cohesion.gap', 'g', 0.5), m('vc2:align.axis', 'room', 3)] });
    expect(resolveTier1(['a', 'b'], dominated, tier1DimsOf([...dominated.values()], NEUTRAL_PROFILE).dims).survivors).toEqual(['a']);
  });
  it('orders profile entries by provenance: an explicit preference decides before an inferred one (explicit > inferred)', () => {
    const by = cands({ a: [m('vc2:weight.lateral', 'g', 0, 'observe', 'rule', 2), m('vc2:cohesion.compact', 'g', 0.4, 'observe', 'rule', 2)],
      b: [m('vc2:weight.lateral', 'g', 0.5, 'observe', 'rule', 2), m('vc2:cohesion.compact', 'g', 0.8, 'observe', 'rule', 2)] });
    const explicitWeight = profileComparisonOf(profile({ visualWeight: sourced('explicit', 'centred'), openness: sourced('inferred', 0.1) }));
    expect(resolveTier2(['a', 'b'], by, tier2DimsOf(explicitWeight)).survivors).toEqual(['a']);
    const explicitCompact = profileComparisonOf(profile({ visualWeight: sourced('inferred', 'centred'), openness: sourced('explicit', 0.1) }));
    expect(resolveTier2(['a', 'b'], by, tier2DimsOf(explicitCompact)).survivors).toEqual(['b']);
  });
});

describe('compareCandidatesV2 (living room)', () => {
  const living = livingIn(6, 5, 0);
  const { cand, run } = harness(living);
  const sofa = (rot: number, x = 3) => living.baseline.map((i) => i.id === 'sofa' ? { ...i, rotationY: rot, position: { ...i.position, x } } : i);
  const coffeeAt = (x: number, z = 3.2) => living.baseline.map((i) => i.id === 'coffee' ? { ...i, position: { ...i.position, x, z } } : i);
  const ids = (pool: CandidateInput<string>[]) => pool.map((c) => candidateIdOf(c.scene));

  it('distinguishes candidates visual-v1 tied, by continuous magnitude, and stays inside the band', () => {
    const pool = [cand('crooked', sofa(Math.PI + 0.12)), cand('slight', sofa(Math.PI + 0.05))];
    const [crooked, slight] = ids(pool) as [string, string];
    const v1 = compareCandidatesVisual(run(pool, 0));
    expect(v1).toMatchObject({ outcome: 'tie', selectedId: crooked }); // v1 counts both as one near miss and cannot choose
    const v2 = compareCandidatesV2(run(pool, 0));
    expect(v2).toMatchObject({ outcome: 'reordered', armAId: crooked, selectedId: slight, reason: 'v2_prefers_other' });
    expect(v2.band).toContain(v2.selectedId);
    expect(v2.dimensions.find((d) => d.measureId === 'vc2:align.axis')).toMatchObject({ status: 'compared', tier: 1 });
  });
  it('never leaves the band: a member outside the near-tie set cannot be chosen', () => {
    const pool = [cand('crooked', sofa(Math.PI + 0.1)), cand('square', sofa(Math.PI)), cand('outside', sofa(Math.PI, 3.2))];
    const [, square, outside] = ids(pool) as [string, string, string];
    const r = compareCandidatesV2(run(pool, 0, (x) => x.map((c) => c.id === outside ? { ...c, inNearTie: false } : c)));
    expect(r.selectedId).toBe(square);
    expect(r.band).not.toContain(outside);
  });
  it('returns A on baseline decisions, unacceptable winners, unresolved graphs and when nothing is comparable', () => {
    const pool = [cand('crooked', sofa(Math.PI + 0.1)), cand('square', sofa(Math.PI))];
    const base = run(pool, 0);
    expect(compareCandidatesV2({ ...base, selection: { ...base.selection, decidedBy: 'baselineNearTie' } })).toMatchObject({ outcome: 'a_retained', reason: 'baseline_decision' });
    expect(compareCandidatesV2({ ...base, selection: { ...base.selection, acceptable: false } }).reason).toBe('not_acceptable');
    expect(compareCandidatesV2({ ...base, graph: { ...base.graph, unresolved: [{ code: 'FOCAL_TIE', nodeIds: ['sofa'] }] } as never }).reason).toBe('unresolved_graph');
  });
  it('retains a tie on indistinguishable candidates and bounds stage 2 to the finalists budget', () => {
    const pool = [2.6, 2.8, 3.0, 3.2, 3.4].map((x) => cand(`x${x}`, sofa(Math.PI, x)));
    const cache = new VisualV2Cache();
    const wide = compareCandidatesV2({ ...run(pool, 2), cache });
    expect(wide).toMatchObject({ outcome: 'tie', selectedId: wide.armAId });
    expect(wide.counters.stage1Count).toBe(5);
    expect(wide.counters.stage2Count).toBe(0);
    expect(wide.counters.stage2Skipped).toBeGreaterThanOrEqual(1);
    const exact = compareCandidatesV2({ ...run(pool, 2), budget: { finalists: 5 } });
    expect(exact.counters.stage2Count).toBe(5);
    const capped = compareCandidatesV2({ ...run(pool, 2), budget: { candidates: 2 } });
    expect(capped.band).toHaveLength(2);
    expect(capped.excluded.filter((e) => e.reason === 'over_budget')).toHaveLength(3);
    expect(capped.band).toContain(capped.armAId);
  });
  it('skips stage 2 when the deadline is exhausted', () => {
    const pool = [2.6, 3.0].map((x) => cand(`x${x}`, sofa(Math.PI, x)));
    let t = 0;
    const r = compareCandidatesV2({ ...run(pool, 0), budget: { deadlineMs: 5, finalists: 3 }, now: () => (t += 10) });
    expect(r.counters.deadlineHit).toBe(true);
    expect(r.counters.stage2Count).toBe(0);
    expect(r.selectedId).toBe(r.armAId);
  });
  it('is deterministic across fresh caches', () => {
    const pool = [cand('crooked', sofa(Math.PI + 0.1)), cand('slight', sofa(Math.PI + 0.02)), cand('square', sofa(Math.PI))];
    const strip = (r: ReturnType<typeof compareCandidatesV2>) => JSON.stringify({ ...r, counters: undefined });
    expect(strip(compareCandidatesV2(run(pool, 0)))).toBe(strip(compareCandidatesV2(run(pool, 0))));
  });

  describe('profiles', () => {
    const pool = [cand('centred', coffeeAt(3.0)), cand('offset', coffeeAt(3.7))];
    const [centred, offset] = ids(pool) as [string, string];
    const withProfile = (p: Record<string, unknown> | undefined, winner = 0) => compareCandidatesV2({ ...run(pool, winner), ...(p ? { profile: profile(p) } : {}) });
    it('is a neutral tie without a preference', () => {
      expect(withProfile(undefined)).toMatchObject({ outcome: 'tie', selectedId: centred });
    });
    it('contrasting profiles select different eligible candidates from one pool, never leaving the band', () => {
      const c = withProfile({ visualWeight: sourced('explicit', 'centred') }, 1);
      const o = withProfile({ visualWeight: sourced('explicit', 'offset') }, 0);
      expect(c).toMatchObject({ outcome: 'reordered', selectedId: centred, reason: 'profile_prefers_other' });
      expect(o).toMatchObject({ outcome: 'reordered', selectedId: offset });
      expect(c.neutral.outcome).toBe('tie');
      expect(c.profile.changedSelection).toBe(true);
      for (const r of [c, o]) expect(r.band).toContain(r.selectedId);
    });
    it('treats an unspecified profile exactly as neutral', () => {
      const strip = (r: ReturnType<typeof compareCandidatesV2>) => JSON.stringify({ ...r, counters: undefined, profile: undefined });
      expect(strip(compareCandidatesV2({ ...run(pool, 0), profile: profile({}) }))).toBe(strip(withProfile(undefined)));
    });
    it('has no style or material effect without catalogue tags, and reports them unavailable', () => {
      const r = compareCandidatesV2({ ...run(pool, 0), profile: profile({ styleTags: sourced('explicit', ['modern']), materials: sourced('explicit', ['oak']) }) });
      expect(r.selectedId).toBe(withProfile(undefined).selectedId);
      expect(r.profile.entries).toEqual([]);
      expect(r.profile.unavailable.map((u) => u.field)).toEqual(['styleTags', 'materials']);
    });
    it('lets an inferred preference break a tie but never override a neutral difference', () => {
      const crooked = [cand('crooked', sofa(Math.PI + 0.1)), cand('square', sofa(Math.PI))];
      const r = compareCandidatesV2({ ...run(crooked, 0), profile: profile({ visualWeight: sourced('inferred', 'offset') }) });
      expect(r.selectedId).toBe(candidateIdOf(crooked[1]!.scene));
      expect(r.dimensions.filter((d) => d.tier === 2)).toEqual([]); // tier 2 is never consulted when tier 1 decided
    });
    it('recomputes on a focal or profile change and reuses everything else (cache invalidation)', () => {
      const cache = new VisualV2Cache();
      const base = { ...run(pool, 0), cache };
      compareCandidatesV2(base);
      expect(cache.counters.stage1Count).toBe(2);
      compareCandidatesV2(base);
      expect(cache.counters.resultHits).toBe(1);
      expect(cache.counters.stage1Count).toBe(2);
      compareCandidatesV2({ ...base, profile: profile({ visualWeight: sourced('explicit', 'centred') }) });
      expect(cache.counters.stage1Count).toBe(2); // profile changes the result, not the measures
      expect(cache.counters.resultHits).toBe(1);
      compareCandidatesV2({ ...base, profile: profile({ balance: sourced('explicit', 'symmetric') }) });
      expect(cache.counters.stage1Count).toBe(4); // a symmetry intent measures more pairs
      compareCandidatesV2({ ...base, focals: [{ id: 'fp', point: [0.2, 4.4], kind: 'fireplace', source: 'user' }] });
      expect(cache.counters.stage1Count).toBe(6);
      compareCandidatesV2({ ...base, focals: [{ id: 'fp', point: [5.8, 4.4], kind: 'fireplace', source: 'user' }] });
      expect(cache.counters.stage1Count).toBe(8);
    });
  });

  describe('verification gate', () => {
    const baseScene = scene(living.baseline);
    const constraints: CandidateConstraints = { source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseScene), protectedObjectIds: [], protectedRegions: [],
      movementScopeIds: ['sofa', 'coffee'], mandatory: [], requiredCirculationWidthM: 0.3 };
    const ctx = { room: living.room, products: living.ctx.products, graph: living.graph, baseline: baseScene, constraints, mode: 'no_regression' as const };
    it('never selects an unverified candidate even when it ranks best', () => {
      const moveUnit = living.baseline.map((i) => i.id === 'unit' ? { ...i, position: { ...i.position, x: 3.4 } } : i);
      const pool = [cand('crooked', sofa(Math.PI + 0.1)), cand('bad', moveUnit.map((i) => i.id === 'sofa' ? { ...i, rotationY: Math.PI } : i))];
      const bad = candidateIdOf(pool[1]!.scene);
      const free = compareCandidatesV2(run(pool, 0));
      expect(free.selectedId).toBe(bad);
      const gated = compareCandidatesV2({ ...run(pool, 0), constraints: ctx });
      expect(gated.excluded).toContainEqual({ id: bad, reason: 'unverified' });
      expect(gated.selectedId).not.toBe(bad);
      expect(gated.counters.verifyCount).toBe(2);
    });
    it('keeps a verified better candidate', () => {
      const pool = [cand('crooked', sofa(Math.PI + 0.1)), cand('square', sofa(Math.PI))];
      const r = compareCandidatesV2({ ...run(pool, 0), constraints: ctx });
      expect(r).toMatchObject({ outcome: 'reordered', selectedId: candidateIdOf(pool[1]!.scene) });
    });
  });

  describe('alternatives bridge', () => {
    const baseScene = scene(living.baseline);
    const constraints: CandidateConstraints = { source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseScene), protectedObjectIds: [], protectedRegions: [],
      movementScopeIds: ['sofa', 'coffee'], mandatory: [], requiredCirculationWidthM: 0.3 };
    const context = { room: living.room, products: living.ctx.products, graph: living.graph, baseline: baseScene, constraints, mode: 'no_regression' as const };
    const bridge = { room: living.room, products: living.ctx.products, graph: living.graph };
    const asInput = (id: string, items: PlacedItem[]) => ({ id, scene: scene(items), baseRevision: 'rev-1' });
    it('orders verified alternatives by the v2 ranking and builds an objective suggestion from measured deltas', () => {
      const crookedBase = living.baseline.map((i) => i.id === 'sofa' ? { ...i, rotationY: Math.PI + 0.1 } : i);
      const base2 = scene(crookedBase);
      const c2 = { ...context, baseline: base2, constraints: { ...constraints, baselineFingerprint: poseHashOf(base2) } };
      const cands = [asInput('square', sofa(Math.PI)), asInput('slight', sofa(Math.PI + 0.02, 3.3))];
      const sel = selectAlternatives({ context: c2, candidates: cands, comparator: v2Comparator({ ...bridge, candidates: cands }) });
      expect(sel.alternatives.length).toBeGreaterThan(0);
      expect(sel.alternatives[0]!.id).toBe('square');
      const s = buildV2Suggestion({ ...bridge, alternative: sel.alternatives[0]!, context: c2, baseRevision: 'rev-1' });
      if (!s.ok) throw new Error(`expected a suggestion, got ${s.reason}`);
      expect(s.suggestion.kind).toBe('objective_improvement');
      expect(s.suggestion.requiresApproval).toBe(true);
      expect(s.suggestion.improvements.map((d) => d.ruleId)).toContain('vc2:align.axis');
      expect(s.suggestion.explanation.tr.length).toBeGreaterThan(10);
    });
    it('decides preference_recommendation when the gain exists only under the profile, and nothing when neither tier improves', () => {
      const offsetBase = living.baseline.map((i) => i.id === 'coffee' ? { ...i, position: { ...i.position, x: 3.7 } } : i);
      const base2 = scene(offsetBase);
      const c2 = { ...context, baseline: base2, constraints: { ...constraints, baselineFingerprint: poseHashOf(base2) } };
      const cands = [asInput('centred', coffeeAt(3.0))];
      const sel = selectAlternatives({ context: c2, candidates: cands });
      const p = profile({ visualWeight: sourced('explicit', 'centred') });
      const set = v2Measurements({ ...bridge, baseline: base2, candidate: scene(coffeeAt(3.0)), profile: p });
      expect(set.neutral.improvedObjective).toBe(0);
      expect(set.preference.improved).toBe(1);
      const s = buildV2Suggestion({ ...bridge, profile: p, alternative: sel.alternatives[0]!, context: c2, baseRevision: 'rev-1' });
      expect(s.ok && s.suggestion.kind).toBe('preference_recommendation');
      expect(buildV2Suggestion({ ...bridge, alternative: sel.alternatives[0]!, context: c2, baseRevision: 'rev-1' })).toMatchObject({ ok: false, reason: 'no_improvement_in_either_tier' });
    });
  });
});

describe('compareCandidatesV2 (bedroom)', () => {
  const bed = bedroomScene();
  const { cand, run } = harness(bed);
  const nsAt = (id: string, x: number, z?: number) => bed.baseline.map((i) => i.id === id ? { ...i, position: { ...i.position, x, ...(z === undefined ? {} : { z }) } } : i);
  const ids = (pool: CandidateInput<string>[]) => pool.map((c) => candidateIdOf(c.scene));
  it('measures the role-pattern pair continuously and prefers the better mirror in the neutral comparison', () => {
    const pool = [cand('skew', nsAt('ns-r', bed.baseline.find((i) => i.id === 'ns-r')!.position.x + 0.25)), cand('mirror', bed.baseline)];
    const [skew, mirror] = ids(pool) as [string, string];
    const r = compareCandidatesV2(run(pool, 0));
    expect(r).toMatchObject({ armAId: skew, selectedId: mirror, reason: 'v2_prefers_other' });
    expect(r.dimensions.find((d) => d.measureId === 'vc2:balance.pair')?.status).toBe('compared');
  });
  it('does not penalise intentional asymmetry when the profile asks for it, and never rewards a pair that disappears', () => {
    const nsRx = bed.baseline.find((i) => i.id === 'ns-r')!.position.x;
    const pool = [cand('skew', nsAt('ns-r', nsRx + 0.25)), cand('mirror', bed.baseline)];
    const [skew] = ids(pool) as [string];
    const asym = compareCandidatesV2({ ...run(pool, 0), profile: profile({ balance: sourced('explicit', 'asymmetric') }) });
    expect(asym.dimensions.some((d) => d.measureId === 'vc2:balance.pair' && d.status === 'dropped')).toBe(true);
    expect(asym.selectedId).toBe(skew);
    // moving the right bedside to the left side of the bed removes the opposite-sides pair altogether
    const lx = bed.baseline.find((i) => i.id === 'ns-l')!.position.x;
    const gone = [cand('mirror', bed.baseline), cand('gone', nsAt('ns-r', lx - 0.7))];
    const r = compareCandidatesV2(run(gone, 0));
    const pair = r.dimensions.find((d) => d.measureId === 'vc2:balance.pair');
    expect(pair === undefined || pair.status === 'incomparable').toBe(true);
    expect(r.selectedId).toBe(candidateIdOf(gone[0]!.scene));
  });
});

describe('S4.4 review fixes (regression)', () => {
  const living = livingIn(6, 5, 0);
  const { cand, run } = harness(living);
  const sofa = (rot: number, x = 3) => living.baseline.map((i) => i.id === 'sofa' ? { ...i, rotationY: rot, position: { ...i.position, x } } : i);
  const coffeeAt = (x: number, z = 3.2) => living.baseline.map((i) => i.id === 'coffee' ? { ...i, position: { ...i.position, x, z } } : i);
  const baseScene = scene(living.baseline);
  const constraints: CandidateConstraints = { source: 'user', baseRevision: 'rev-1', baselineFingerprint: poseHashOf(baseScene), protectedObjectIds: [], protectedRegions: [],
    movementScopeIds: ['sofa', 'coffee'], mandatory: [], requiredCirculationWidthM: 0.3 };
  const ctx = { room: living.room, products: living.ctx.products, graph: living.graph, baseline: baseScene, constraints, mode: 'no_regression' as const };
  const crooked = () => [cand('crooked', sofa(Math.PI + 0.12)), cand('square', sofa(Math.PI))];

  it('H1: a deadline-truncated result is never memoised for a later unbounded call', () => {
    const pool = [cand('x26', sofa(Math.PI, 2.6)), cand('x30', sofa(Math.PI, 3.0))];
    const cache = new VisualV2Cache();
    let t = 0;
    const cut = compareCandidatesV2({ ...run(pool, 0), cache, budget: { deadlineMs: 5, finalists: 3 }, now: () => (t += 10) });
    expect(cut.counters.deadlineHit).toBe(true);
    expect(cut.counters.stage2Count).toBe(0);
    const full = compareCandidatesV2({ ...run(pool, 0), cache, budget: { finalists: 3 } });
    expect(full.counters.fromCache).toBe(false);
    expect(full.counters.deadlineHit).toBe(false);
    expect(full.counters.stage2Count).toBe(2);
    // an untruncated result is still memoised, and a different deadline never shares the key
    expect(compareCandidatesV2({ ...run(pool, 0), cache, budget: { finalists: 3 } }).counters.fromCache).toBe(true);
    expect(compareCandidatesV2({ ...run(pool, 0), cache, budget: { finalists: 3, deadlineMs: 60000 } }).counters.fromCache).toBe(false);
  });
  it('H2: candidate status, unplaced items, unreachable openings and the baseline flag are part of the memo key', () => {
    const pool = crooked();
    const squareId = candidateIdOf(pool[1]!.scene);
    const cache = new VisualV2Cache();
    expect(compareCandidatesV2({ ...run(pool, 0), cache }).selectedId).toBe(squareId);
    const variants: [string, CandidateInput<string>, string][] = [
      ['status', { ...pool[1]!, status: 'partial' as never }, 'status_differs'],
      ['unreachable', { ...pool[1]!, geometric: { ...pool[1]!.geometric, unreachableOpeningIds: ['door-1'] } }, 'unreachable_opening'],
      ['baseline', { ...pool[1]!, isBaseline: true }, 'baseline'],
      ['unplaced', { ...pool[1]!, unplaced: [{ itemId: 'x', productId: 'p', reason: 'NO_SPACE' }] as never }, 'unplaced_differs'],
    ];
    for (const [name, changed, reason] of variants) {
      const r = compareCandidatesV2({ ...run([pool[0]!, changed], 0), cache });
      expect(r.counters.fromCache, name).toBe(false);
      expect(r.excluded, name).toContainEqual({ id: squareId, reason });
      expect(r.selectedId, name).not.toBe(squareId);
    }
  });
  it('H3: verifier room, products and graph hash change the verification and memo keys', () => {
    const pool = crooked();
    const cache = new VisualV2Cache();
    const first = compareCandidatesV2({ ...run(pool, 0), cache, constraints: ctx });
    expect(first.counters.verifyCount).toBe(2);
    expect(compareCandidatesV2({ ...run(pool, 0), cache, constraints: ctx }).counters.fromCache).toBe(true);
    const probes = {
      room: { ...ctx, room: { ...ctx.room, probe: 1 } as never },
      graph: { ...ctx, graph: { ...ctx.graph, hash: 'other-graph' } },
      // an s4.5 band must never reuse s4.4 cached verdicts (or the s4.4 memoised result)
      policy: { ...ctx, policy: 's4.5' as const },
      products: { ...ctx, products: new Map([...ctx.products, ['probe', [...ctx.products.values()][0]!]]) },
    };
    for (const [name, c] of Object.entries(probes)) {
      const r = compareCandidatesV2({ ...run(pool, 0), cache, constraints: c });
      expect(r.counters.fromCache, name).toBe(false);
      expect(r.counters.verifyCount, name).toBe(2);
    }
  });
  it('M1: an objective measure is never dropped by a preference; explicit asymmetry drops the role-pattern basis only', () => {
    const relaxed = profileComparisonOf(profile({ alignment: sourced('explicit', 'relaxed') }));
    expect(relaxed.dropped).toEqual([]);
    expect(relaxed.unavailable).toContainEqual({ field: 'alignment', reason: 'objective_measure_not_droppable' });
    const pool = crooked();
    const squareId = candidateIdOf(pool[1]!.scene);
    const r = compareCandidatesV2({ ...run(pool, 0), profile: profile({ alignment: sourced('explicit', 'relaxed') }) });
    expect(r.selectedId).toBe(squareId); // the neutral axis reorder stands
    expect(r.dimensions.some((d) => d.measureId === 'vc2:align.axis' && d.status === 'compared')).toBe(true);
    expect(profileComparisonOf(profile({ balance: sourced('explicit', 'asymmetric') })).dropped).toEqual([expect.objectContaining({ measureId: 'vc2:balance.pair', bases: ['role_pattern'] })]);
  });
  it('M2: the evidence class comes from the measures taken, and a profile regression blocks a preference recommendation', () => {
    const fireplace = [{ id: 'fp', point: [0.2, 4.4] as const, kind: 'fireplace' as const, source: 'user' as const }];
    const bridge = { room: living.room, products: living.ctx.products, graph: living.graph };
    const set = v2Measurements({ ...bridge, focals: fireplace, baseline: scene(sofa(Math.PI + 0.3)), candidate: scene(sofa(Math.PI)) });
    const cone = set.measurements.find((r) => r.ruleId === 'vc2:focal.coneBreach');
    expect(cone).toBeDefined();
    expect(cone!.evidence).not.toBe('objective');
    const axis = set.measurements.find((r) => r.ruleId === 'vc2:align.axis');
    expect(axis?.evidence).toBe('objective');
    // preference regression: centred preferred but the candidate moves away from centre while another preference improves
    const p = profile({ visualWeight: sourced('explicit', 'centred') });
    const worse = v2Measurements({ ...bridge, profile: p, baseline: scene(coffeeAt(3.0)), candidate: scene(coffeeAt(3.7)) });
    expect(worse.preference.regressed).toBeGreaterThan(0);
  });
  it('M3: tier 2 runs only on a neutral tie; no comparable dimension returns A', () => {
    const by = new Map<string, CandidateMeasures>([
      ['a', { id: 'a', measures: [{ id: 'vc2:balance.pair', dimension: 'balance', scopeKey: 'p', itemIds: [], value: 0.4, unit: 'ratio', orientation: 'lower', tier: 1, evidence: 'provisional-recommendation', tolerance: 0.02, basis: 'role_pattern', detail: {} } as V2Measure,
        { id: 'vc2:weight.lateral', dimension: 'weight', scopeKey: 'g', itemIds: [], value: 0, unit: 'ratio', orientation: 'observe', tier: 2, evidence: 'subjective-preference', tolerance: 0.02, basis: 'rule', detail: {} } as V2Measure], stage2: false }],
      ['b', { id: 'b', measures: [{ id: 'vc2:weight.lateral', dimension: 'weight', scopeKey: 'g', itemIds: [], value: 0.5, unit: 'ratio', orientation: 'observe', tier: 2, evidence: 'subjective-preference', tolerance: 0.02, basis: 'rule', detail: {} } as V2Measure], stage2: false }],
    ]);
    const t1 = resolveTier1(['a', 'b'], by, tier1DimsOf([...by.values()], NEUTRAL_PROFILE).dims);
    expect(t1.status).toBe('none');
    expect(tier2Eligible(t1.status)).toBe(false);
    expect(tier2Eligible('tie')).toBe(true);
    expect(tier2Eligible('conflict')).toBe(false);
    expect(tier2Eligible('single')).toBe(false);
  });
  it('M4: activity priorities at or below the dead zone are ignored', () => {
    const lo = profileComparisonOf(profile({ activityPriorities: { tv: sourced('explicit', 0.3), conversation: sourced('explicit', 0.1) } }));
    expect(lo.entries).toEqual([]);
    const work = profileComparisonOf(profile({ activityPriorities: { work: sourced('explicit', 0.3), seating: sourced('explicit', 0.2) } }));
    expect(work.entries).toEqual([]);
    expect(profileComparisonOf(profile({ activityPriorities: { work: sourced('explicit', 0.31) } })).entries.length).toBe(1);
  });
  it('L1: dominatedA is exposed and is false unless A is dominated yet retained', () => {
    const swapped = compareCandidatesV2(run(crooked(), 0)); // A is dominated and replaced: not "retained"
    expect(swapped).toMatchObject({ outcome: 'reordered', dominatedA: false });
    const kept = compareCandidatesV2(run([cand('a', sofa(Math.PI)), cand('b', sofa(Math.PI + 0.12))], 0));
    expect(kept).toMatchObject({ outcome: 'a_retained', dominatedA: false });
    expect(compareCandidatesV2({ ...run(crooked(), 0), selection: { ...run(crooked(), 0).selection, acceptable: false } }).dominatedA).toBe(false);
  });
  it('L2/L3/L4: the comparator never yields NaN, unknown ids sort last, and trade-off notes are rounded', () => {
    const bridge = { room: living.room, products: living.ctx.products, graph: living.graph };
    const cands = [{ id: 'sq', scene: scene(sofa(Math.PI)) }, { id: 'cr', scene: scene(sofa(Math.PI + 0.12)) }];
    const cmp = v2Comparator({ ...bridge, candidates: cands });
    const v = (id: string) => ({ id, candidate: { id, scene: scene(sofa(Math.PI)), baseRevision: 'r' } }) as never;
    expect(Number.isNaN(cmp(v('x'), v('y')))).toBe(false);
    expect(cmp(v('sq'), v('zz'))).toBeLessThan(0);
    const set = v2Measurements({ ...bridge, baseline: scene(sofa(Math.PI)), candidate: scene(sofa(Math.PI + 0.123456789)) });
    for (const r of set.measurements) if (r.tradeOffNote) expect(r.tradeOffNote.en).not.toMatch(/\d\.\d{4,}/);
  });
});
