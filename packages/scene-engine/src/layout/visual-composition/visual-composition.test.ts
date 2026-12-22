import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { build, PRODUCTS, scene, item } from '../graph/kit.fixture';
import { bedroom, diningGroup, livingRoom, room } from '../graph/testKit';
import { candidateIdOf, selectLayout } from '../graph/select';
import { bedroomScene, candidate, livingIn, scenario } from '../graph/objective.scenes.fixture';
import type { CandidateInput, RankedCandidate, RelationGraph } from '../graph/types';
import { DESIGN_KNOWLEDGE_V1 } from '../design-knowledge/catalog';
import { SPATIAL_KNOWLEDGE_V1 } from '../functional-zoning/knowledge';
import {
  assessVisualComposition, compareCandidatesVisual, spatialEvidenceOf, VISUAL_KNOWLEDGE_V1, VISUAL_RULE_IDS, VisualCompositionCache,
  type VisualCompositionInput, type VisualCompositionReport,
} from './index';

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value) && !(value instanceof Map)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
};
const inputOf = (items: PlacedItem[], r: RoomDocument = room(4.5, 4.5), extra: Partial<VisualCompositionInput> = {}): VisualCompositionInput =>
  ({ room: r, scene: scene(items), products: PRODUCTS, graph: build(items), ...extra });
const find = (report: VisualCompositionReport, id: string) => report.observations.filter((o) => o.id === id);

describe('visual-v1 knowledge', () => {
  it('links the unchanged V1 and spatial-v1 catalogues and is immutable', () => {
    expect(DESIGN_KNOWLEDGE_V1.hash).toBe('67fe2476');
    expect(SPATIAL_KNOWLEDGE_V1.hash).toBe('94fea5fe');
    expect(VISUAL_KNOWLEDGE_V1).toMatchObject({ version: 'visual-v1', baseHash: '67fe2476', spatialHash: '94fea5fe' });
    expect(VISUAL_KNOWLEDGE_V1.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(Object.isFrozen(VISUAL_KNOWLEDGE_V1.rules)).toBe(true);
    expect(VISUAL_RULE_IDS).toHaveLength(9);
    for (const p of Object.values(VISUAL_KNOWLEDGE_V1.provisional)) expect(p.provenance).toBe('Renoda provisional');
  });
});

describe('assessVisualComposition', () => {
  it('is read-only, deterministic, has no score and bilingual explanations', () => {
    const input = deepFreeze(inputOf(bedroom()));
    const before = JSON.stringify([input.room, input.scene, input.graph]);
    const a = assessVisualComposition(input);
    const b = assessVisualComposition(input);
    expect(JSON.stringify([input.room, input.scene, input.graph])).toBe(before);
    expect(a).toEqual(b);
    expect(a).not.toHaveProperty('score');
    for (const o of a.observations) { expect(o.explanation.en.length).toBeGreaterThan(0); expect(o.explanation.tr.length).toBeGreaterThan(0); }
  });

  it('reports missing appearance metadata as unavailable and tags as unverified catalogue claims', () => {
    const items = bedroom();
    const none = find(assessVisualComposition(inputOf(items)), 'vc:appearance.availability')[0]!;
    expect(none).toMatchObject({ status: 'unmeasurable', evidenceStatus: 'unavailable', reason: 'no_appearance_data' });
    const empty = new Map([['bed', { materials: [], colours: [''], source: 'catalogue-tag' as const }]]);
    expect(find(assessVisualComposition(inputOf(items, undefined, { appearance: empty })), 'vc:appearance.availability')[0]!.evidenceStatus).toBe('unavailable');
    const tags = new Map([['bed', { materials: ['Meşe'], source: 'catalogue-tag' as const }], ['ns-l', { materials: ['meşe'], source: 'catalogue-tag' as const }]]);
    const some = find(assessVisualComposition(inputOf(items, undefined, { appearance: tags })), 'vc:appearance.availability')[0]!;
    expect(some).toMatchObject({ status: 'observed', evidenceStatus: 'objective' });
    expect(some.limitations).toContain('catalogue_tags_unverified');
    expect(some.measurements.find((m) => m.name === 'sharedTagValues')?.value).toBe(1);
  });

  it('assesses symmetry only where the role pattern implies it and does not flag acceptable asymmetry', () => {
    const mirrored = find(assessVisualComposition(inputOf(bedroom())), 'vc:balance.symmetry').filter((o) => o.status !== 'not_applicable');
    expect(mirrored).toHaveLength(1);
    expect(mirrored[0]).toMatchObject({ status: 'consistent', evidenceStatus: 'objective', preference: { intent: 'symmetric', basis: 'role_pattern' } });
    const off = bedroom().map((i) => i.id === 'ns-r' ? { ...i, position: { ...i.position, z: i.position.z + 0.35 } } : i);
    expect(find(assessVisualComposition(inputOf(off)), 'vc:balance.symmetry').find((o) => o.status === 'divergent')).toMatchObject({ evidenceStatus: 'provisional-recommendation', band: 'outside' });
    const single = bedroom().filter((i) => i.id !== 'ns-r');
    const one = assessVisualComposition(inputOf(single));
    expect(find(one, 'vc:balance.symmetry').every((o) => o.status === 'not_applicable' || o.status === 'observed')).toBe(true);
    expect(one.observations.some((o) => o.status === 'divergent' && o.dimension === 'balance')).toBe(false);
    // Weight lopsided about the group axis is reported, never flagged without a caller preference.
    const living = assessVisualComposition(inputOf(livingRoom(), room(6, 5)));
    for (const o of find(living, 'vc:weight.distribution')) expect(o.status).toBe('observed');
    const centred = assessVisualComposition(inputOf(livingRoom(), room(6, 5), { preferences: { weight: 'centred' } }));
    for (const o of find(centred, 'vc:weight.distribution')) expect(o.preference).toMatchObject({ intent: 'centred', basis: 'caller' });
  });

  it('honours a caller symmetry preference only when a pair exists', () => {
    const living = inputOf(livingRoom(), room(6, 5));
    const groupId = living.graph.groups[0]!.id;
    const r = assessVisualComposition({ ...living, preferences: { balance: { [groupId]: 'symmetric' } } });
    expect(find(r, 'vc:balance.symmetry').some((o) => o.status === 'unmeasurable' && o.reason === 'no_pair')).toBe(true);
    const asym = assessVisualComposition({ ...living, preferences: { balance: { [groupId]: 'asymmetric' } } });
    expect(find(asym, 'vc:balance.symmetry').find((o) => o.preference?.intent === 'asymmetric')).toMatchObject({ status: 'observed', evidenceStatus: 'subjective-preference' });
  });

  it('measures weight as footprint area and volume, volume unmeasurable when a height is missing', () => {
    const ok = find(assessVisualComposition(inputOf(livingRoom(), room(6, 5))), 'vc:weight.distribution')[0]!;
    expect(ok.measurements.map((m) => m.name)).toEqual(expect.arrayContaining(['footprintM2', 'volumeM3']));
    const products = new Map(PRODUCTS);
    products.set('sofa', { ...PRODUCTS.get('sofa')!, height: 0 });
    const input = inputOf(livingRoom(), room(6, 5));
    const low = find(assessVisualComposition({ ...input, products }), 'vc:weight.distribution');
    for (const o of low) { expect(o.measurements.some((m) => m.name === 'volumeM3')).toBe(false); }
  });

  it('flags a near-miss axis angle but not a deliberate angle', () => {
    const items = (rot: number) => [item('sofa', 'sofa', 2, 2, rot), item('chair1', 'armchair', 3.5, 3, 0)];
    const near = find(assessVisualComposition(inputOf(items(Math.PI + 0.1))), 'vc:alignment.axes')[0]!;
    expect(near.status).toBe('divergent');
    const deliberate = find(assessVisualComposition(inputOf(items(Math.PI + Math.PI / 4))), 'vc:alignment.axes')[0]!;
    expect(deliberate.status).toBe('consistent');
  });

  it('invalidates the cache when a pose changes and reuses immutable room facts', () => {
    const cache = new VisualCompositionCache();
    const input = inputOf(bedroom());
    assessVisualComposition(input, cache);
    assessVisualComposition(input, cache);
    expect(cache.counters.stage1Count).toBe(1);
    expect(cache.counters.cacheHits).toBe(1);
    const moved = bedroom().map((i) => i.id === 'lamp' ? { ...i, position: { ...i.position, x: 3.0 } } : i);
    const second = assessVisualComposition(inputOf(moved), cache);
    expect(cache.counters.stage1Count).toBe(2);
    expect(second.poseHash).not.toBe(assessVisualComposition(input, cache).poseHash);
    expect(cache.counters.cacheHits).toBeGreaterThanOrEqual(3);
  });
});

describe('compareCandidatesVisual', () => {
  const living = livingIn(6, 5, 0);
  const sofaAt = (x: number, rot = Math.PI) => living.baseline.map((i) => i.id === 'sofa' ? { ...i, position: { ...i.position, x }, rotationY: rot } : i);
  const cand = (name: string, items: PlacedItem[]) => candidate(name, items, living.room);
  const run = (pool: CandidateInput<string>[], winnerIdx: number, patch: (r: RankedCandidate[]) => RankedCandidate[] = (r) => r,
    graph: RelationGraph = living.graph, sc: { room: RoomDocument; policy: typeof living.policy; ctx: typeof living.ctx } = living) => {
    const sel = selectLayout(pool, graph, sc.policy, sc.ctx);
    // Every candidate shares one real objective key, so the head is equal by construction; tests then vary the flags.
    const proto = selectLayout([cand('proto', sofaAt(3))], living.graph, living.policy, living.ctx).ranked[0]!.objective;
    void sel;
    const ranked = patch(pool.map((c) => ({ id: candidateIdOf(c.scene), objective: proto, inHeadSet: true, inNearTie: true })));
    const winner = { ...pool[winnerIdx]!, id: candidateIdOf(pool[winnerIdx]!.scene), objective: proto };
    const selection = { winner, ranked, decidedBy: 'comfort' as const, rationale: ['LEVEL_COMFORT' as const], acceptable: true };
    return { selection, pool, room: sc.room, products: sc.ctx.products, graph };
  };

  it('re-orders only inside the near-tie set and prefers the better-aligned candidate', () => {
    const pool = [cand('crooked', sofaAt(3, Math.PI + 0.1)), cand('square', sofaAt(3)), cand('outside', sofaAt(3.2))];
    const crooked = candidateIdOf(pool[0]!.scene), square = candidateIdOf(pool[1]!.scene), outside = candidateIdOf(pool[2]!.scene);
    const result = compareCandidatesVisual(run(pool, 0, (r) => r.map((x) => x.id === outside ? { ...x, inNearTie: false } : x)));
    expect(result).toMatchObject({ outcome: 'reordered', armAId: crooked, selectedId: square });
    expect(result.band).not.toContain(outside);
    expect(result.band).toEqual(expect.arrayContaining([crooked, square]));
  });

  it('never considers an unsafe or head-different member and keeps A when the winner leaves the band', () => {
    const pool = [cand('crooked', sofaAt(3, Math.PI + 0.1)), cand('square', sofaAt(3))];
    const [crooked, square] = pool.map((c) => candidateIdOf(c.scene)) as [string, string];
    const base = run(pool, 0);
    const unsafeKey = { ...base.selection.ranked[0]!.objective, key: { ...base.selection.ranked[0]!.objective.key, newHardIssues: 1 } };
    const unsafe = compareCandidatesVisual({ ...base, selection: { ...base.selection,
      ranked: base.selection.ranked.map((r) => r.id === square ? { ...r, objective: unsafeKey } : r) } });
    expect(unsafe.selectedId).toBe(crooked);
    expect(unsafe.excluded).toContainEqual({ id: square, reason: 'unsafe' });
    const differentHead = { ...base.selection.ranked[0]!.objective, key: { ...base.selection.ranked[0]!.objective.key, floorSubjects: 2 } };
    const head = compareCandidatesVisual({ ...base, selection: { ...base.selection,
      ranked: base.selection.ranked.map((r) => r.id === square ? { ...r, objective: differentHead } : r) } });
    expect(head.selectedId).toBe(crooked);
    expect(head.excluded).toContainEqual({ id: square, reason: 'head_differs' });
  });

  it('returns A on baseline decisions, unacceptable winners, unresolved graphs and missing visual evidence', () => {
    const pool = [cand('crooked', sofaAt(3, Math.PI + 0.1)), cand('square', sofaAt(3))];
    const base = run(pool, 0);
    const a = candidateIdOf(pool[0]!.scene);
    expect(compareCandidatesVisual({ ...base, selection: { ...base.selection, decidedBy: 'baselineNearTie' } })).toMatchObject({ outcome: 'a_retained', reason: 'baseline_decision', selectedId: a });
    expect(compareCandidatesVisual({ ...base, selection: { ...base.selection, rationale: ['NEAR_TIE_BASELINE'] } }).reason).toBe('baseline_decision');
    expect(compareCandidatesVisual({ ...base, selection: { ...base.selection, acceptable: false } }).reason).toBe('not_acceptable');
    const unresolved = { ...living.graph, unresolved: [{ code: 'FOCAL_TIE', nodeIds: ['sofa'] }] } as unknown as RelationGraph;
    expect(compareCandidatesVisual({ ...base, graph: unresolved })).toMatchObject({ outcome: 'a_retained', reason: 'unresolved_graph', selectedId: a });
    const ghosts = [cand('g1', [item('r1', 'rug', 1.5, 1.5)]), cand('g2', [item('r1', 'rug', 2.5, 2.5)])];
    expect(compareCandidatesVisual(run(ghosts, 0))).toMatchObject({ outcome: 'a_retained', reason: 'visual_evidence_unavailable' });
  });

  it('retains alternatives on a visual tie and bounds the Stage 2 analysis to K finalists', () => {
    const pool = [2.6, 2.8, 3.0, 3.2, 3.4].map((x) => cand(`x${x}`, sofaAt(x)));
    const cache = new VisualCompositionCache();
    const result = compareCandidatesVisual(run(pool, 2), { cache });
    expect(result.outcome).toBe('tie');
    expect(result.alternatives.length).toBe(5);
    expect(result.selectedId).toBe(result.armAId);
    expect(result.counters.stage1Count).toBe(5);
    expect(result.counters.stage2Count).toBe(3);
    const small = compareCandidatesVisual(run(pool, 2), { finalists: 1 });
    expect(small.counters.stage2Count).toBe(1);
    // Repeating the comparison reuses every cached result.
    const again = compareCandidatesVisual(run(pool, 2), { cache });
    expect(again.counters.stage1Count).toBe(5);
    expect(again.counters.stage2Count).toBe(3);
    expect(again.counters.cacheHits).toBeGreaterThanOrEqual(8);
  });

  it('works on a real selector result', () => {
    const s = scenario('real', living.baseline, { room: living.room, seatingIntent: 'tv' });
    const pool = [cand('a', sofaAt(3)), cand('b', sofaAt(3.4))];
    const sel = selectLayout(pool, s.graph, s.policy, s.ctx);
    const result = compareCandidatesVisual({ selection: sel, pool, room: s.room, products: s.ctx.products, graph: s.graph });
    expect(result.band.every((id) => sel.ranked.find((r) => r.id === id)?.inNearTie)).toBe(true);
    expect([result.armAId, ...result.alternatives, result.selectedId].every((id) => sel.ranked.some((r) => r.id === id))).toBe(true);
  });
});


describe('review fixes', () => {
  const cacheCase = (mutate: (i: VisualCompositionInput) => VisualCompositionInput) => {
    const cache = new VisualCompositionCache();
    const base = inputOf(bedroom());
    const a = assessVisualComposition(base, cache);
    const b = assessVisualComposition(mutate(base), cache);
    expect(cache.counters.stage1Count).toBe(2);
    return [a, b] as const;
  };
  it('does not reuse a cached result after the room, an opening, a product size or item params change', () => {
    const [a, b] = cacheCase((i) => ({ ...i, room: room(9, 9) }));
    expect(find(a, 'vc:space.negative')[0]!.measurements[0]!.value).toBeGreaterThan(find(b, 'vc:space.negative')[0]!.measurements[0]!.value);
    const opening = { id: 'w2', type: 'WINDOW', wallIndex: 1, offset: 1, width: 1, height: 1.2, sillHeight: 0.9 } as never;
    cacheCase((i) => ({ ...i, room: { ...i.room, openings: [...i.room.openings, opening] } }));
    const wide = new Map(PRODUCTS);
    wide.set('bed', { ...PRODUCTS.get('bed')!, width: 2.4 });
    const [c, d] = cacheCase((i) => ({ ...i, products: wide }));
    expect(find(c, 'vc:space.negative')[0]!.measurements[0]!.value).not.toBe(find(d, 'vc:space.negative')[0]!.measurements[0]!.value);
    cacheCase((i) => ({ ...i, scene: { ...i.scene, items: i.scene.items.map((x) => x.id === 'bed' ? { ...x, params: { width: 1.5 } as never } : x) } }));
    cacheCase((i) => ({ ...i, scene: { ...i.scene, items: i.scene.items.map((x) => x.id === 'bed' ? { ...x, variantId: 'other' } : x) } }));
  });
  it('keys the stage 2 evidence by the room as well', () => {
    const cache = new VisualCompositionCache();
    const base = inputOf(bedroom());
    spatialEvidenceOf(base, cache);
    spatialEvidenceOf({ ...base, room: room(9, 9) }, cache);
    expect(cache.counters.stage2Count).toBe(2);
    spatialEvidenceOf(base, cache);
    expect(cache.counters.stage2Count).toBe(2);
  });
  it('freezes cached reports', () => {
    const cache = new VisualCompositionCache();
    expect(Object.isFrozen(assessVisualComposition(inputOf(bedroom()), cache).observations)).toBe(true);
  });
  it('does not treat staggered dining chairs as an implied symmetric pattern and pairs independently of item order', () => {
    const dining = diningGroup(3, 2.5);
    const staggered = dining.map((i, n) => n === 1 ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i);
    const r = assessVisualComposition(inputOf(staggered, room(6, 5)));
    expect(r.observations.some((o) => o.dimension === 'balance' && o.status === 'divergent')).toBe(false);
    const forward = find(assessVisualComposition(inputOf(bedroom())), 'vc:balance.symmetry');
    const reversed = find(assessVisualComposition(inputOf([...bedroom()].reverse())), 'vc:balance.symmetry');
    expect(reversed.map((o) => o.measurements)).toEqual(forward.map((o) => o.measurements));
  });
  it('marks a group with a member lacking dimensions unmeasurable at low confidence', () => {
    const input = inputOf(bedroom());
    const products = new Map(PRODUCTS);
    products.delete('ns');
    const r = assessVisualComposition({ ...input, products });
    const cohesion = find(r, 'vc:cohesion.group').filter((o) => o.reason === 'missing_dimensions');
    expect(cohesion.length).toBeGreaterThan(0);
    expect(cohesion[0]).toMatchObject({ status: 'unmeasurable', confidence: 'low' });
  });
  it('localises measurement names and words divergence by the kind of limit', () => {
    const near = find(assessVisualComposition(inputOf([item('sofa', 'sofa', 2, 2, Math.PI + 0.1), item('c', 'armchair', 3.5, 3, 0)])), 'vc:alignment.axes')[0]!;
    expect(near.explanation.en).toContain('referenced limit');
    expect(near.explanation.tr).toContain('hizalı öğe');
    expect(near.explanation.params).toHaveProperty('alignedCount');
  });

  const bed = bedroomScene();
  const bedAt = (nsRight: { x: number; z: number }) => bedroom().map((i) => i.id === 'ns-r' ? { ...i, position: { ...i.position, x: nsRight.x, z: nsRight.z } } : i);
  const bedRun = (pool: CandidateInput<string>[], winner: number) => run(pool, winner, undefined, bed.graph, bed);
  const run = (pool: CandidateInput<string>[], winnerIdx: number, patch: undefined, graph: RelationGraph, sc: typeof bed) => {
    const proto = selectLayout([candidate('proto', sc.baseline, sc.room)], graph, sc.policy, sc.ctx).ranked[0]!.objective;
    const ranked: RankedCandidate[] = pool.map((c) => ({ id: candidateIdOf(c.scene), objective: proto, inHeadSet: true, inNearTie: true }));
    const winner = { ...pool[winnerIdx]!, id: candidateIdOf(pool[winnerIdx]!.scene), objective: proto };
    return { selection: { winner, ranked, decidedBy: 'comfort' as const, rationale: ['LEVEL_COMFORT' as const], acceptable: true }, pool, room: sc.room, products: sc.ctx.products, graph };
  };
  void (null as unknown as RoomDocument | SceneDocument);

  it('never reorders on a dimension that one candidate does not measure (balance)', () => {
    const lopsided = candidate('lopsided', bedAt({ x: 3.15, z: 0.55 }), bed.room);              // pair measured, divergent
    const sameSide = candidate('sameSide', bedAt({ x: 0.9, z: 0.2 }), bed.room);               // no opposite pair: not applicable
    const result = compareCandidatesVisual(bedRun([lopsided, sameSide], 0));
    expect(result.outcome).not.toBe('reordered');
    expect(result.selectedId).toBe(result.armAId);
    expect(result.incomparable).toContain('balance');
  });
  it('never reorders on rhythm that only one candidate measures', () => {
    const living = livingIn(6, 5, 0);
    const extra = (xs: [number, number, number], zOff = 0) => [...living.baseline, ...xs.map((x, n) => item(`t${n}`, 'side', x, 4.6 + (n === 2 ? zOff : 0)))];
    const irregular = candidate('irregular', extra([0.5, 1.0, 2.5]), living.room);
    const broken = candidate('broken', extra([0.5, 1.0, 2.5], 0.8), living.room);               // no longer collinear: rhythm absent
    const sel = run([irregular, broken], 0, undefined, living.graph, living as never);
    const r = compareCandidatesVisual(sel, { preferences: { rhythm: 'regular' } });
    expect(r.outcome).not.toBe('reordered');
    expect(r.selectedId).toBe(r.armAId);
  });
  it('compares unplaced sets rather than counts and rejects inconsistent inputs', () => {
    const living = livingIn(6, 5, 0);
    const a = candidate('a', living.baseline, living.room, { unplaced: [{ itemId: 'x', reason: 'NO_FIT' }] });
    const b = candidate('b', living.baseline.map((i) => i.id === 'sofa' ? { ...i, rotationY: i.rotationY + 0.1 } : i), living.room, { unplaced: [{ itemId: 'y', reason: 'NO_FIT' }] });
    const sel = run([a, b], 0, undefined, living.graph, living as never);
    expect(compareCandidatesVisual(sel).excluded).toContainEqual({ id: candidateIdOf(b.scene), reason: 'unplaced_differs' });
    expect(compareCandidatesVisual({ ...sel, pool: [a] }).reason).toBe('inconsistent_input');
  });
});
