import { describe, expect, it } from 'vitest';
import { diningCapacity } from './bind';
import { PI, build, diningAt, edgesOf, groupOf, item, living, roleOf } from './kit.fixture';
import { LEGACY_GRAPH_OPTIONS, type RelationGraph } from './types';

/*
 * AI-33 Phase 2, agent C: binding (design 4.1-4.3). Intended edges are not satisfied edges: poor geometry never drops an intended
 * relation; baseline poses only break ties.
 */
const seatsOf = (g: RelationGraph, tableId: string) => groupOf(g, tableId)!.members.filter((m) => m.role === 'diningSeat' || m.role === 'workSeat').map((m) => m.nodeId).sort();

describe('binding: living', () => {
  it('sofa + TV unit + TV + coffee: one seating group, the unit is the focal, the TV is supported by the unit', () => {
    const g = build(living());
    expect(g.groups).toHaveLength(1);
    const s = g.groups[0]!;
    expect(s).toMatchObject({ kind: 'seating', anchorIds: ['sofa'], focalId: 'unit', legacyType: 'seating' });
    expect(s.members).toEqual([{ nodeId: 'coffee', role: 'supportSurface' }, { nodeId: 'unit', role: 'focal' }]);
    expect(roleOf(g, 'sofa')!.role).toBe('viewerSeat');
    expect(roleOf(g, 'tv')).toMatchObject({ role: 'focal', provenance: 'engine', evidence: ['PARENT'] });
    expect(roleOf(g, 'tv')!.groupId).toBeUndefined();
    expect(edgesOf(g, 'supportedBy:guest>host').map((e) => [e.source, e.target])).toEqual([['tv', 'unit']]);
    expect(edgesOf(g, 'faces:viewer>focal').map((e) => [e.source, e.target])).toEqual([['sofa', 'unit']]);
    expect(g.unresolved).toEqual([]);
  });

  it('a sofa facing AWAY from its TV keeps the TV (intended, not satisfied)', () => {
    const g = build(living({ sofaRot: 0 }));
    expect(g.groups[0]!.focalId).toBe('unit');
    expect(edgesOf(g, 'faces:viewer>focal')).toHaveLength(1);
    expect(edgesOf(g, 'distanceBand:viewer>focal')).toHaveLength(1);
  });

  it('conversation intent: conversationSeat anchor, conversation facing template instead of the TV ones', () => {
    const g = build(living(), { intent: { seatingIntent: 'conversation' } });
    expect(roleOf(g, 'sofa')!.role).toBe('conversationSeat');
    expect(edgesOf(g, 'faces:anchor>focal.conv')).toHaveLength(1);
    expect(edgesOf(g, 'faces:viewer>focal')).toHaveLength(0);
    expect(edgesOf(g, 'distanceBand:viewer>focal')).toHaveLength(0);
  });

  it('an unbound TV unit stays storage', () => {
    const g = build([item('unit', 'unit', 3, 0.4), item('chair', 'chair', 1, 1)]);
    expect(roleOf(g, 'unit')!.role).toBe('storage');
  });
});

describe('binding: seats and tables', () => {
  it('capacity from size', () => {
    expect(diningCapacity(1.3, 0.9)).toBe(6);
    expect(diningCapacity(1.6, 0.9)).toBe(6);
    expect(diningCapacity(1.2, 0.8)).toBe(6);
    expect(diningCapacity(0.8, 0.5)).toBe(2);
    expect(diningCapacity(3.0, 1.2)).toBe(8);
  });

  it('dining + 4: every chair is a diningSeat of its table', () => {
    const g = build(diningAt('', 3, 2.5));
    expect(seatsOf(g, 'table')).toEqual(['chair1', 'chair2', 'chair3', 'chair4']);
    expect(edgesOf(g, 'faces:diningSeat>table')).toHaveLength(4);
    expect(edgesOf(g, 'clearance:diningSeat.back').every((e) => e.target === 'room')).toBe(true);
    expect(g.unresolved).toEqual([]);
  });

  it('a chair 2 m from its table stays bound to it', () => {
    const items = diningAt('', 3, 2.5).map((i) => (i.id === 'chair1' ? item('chair1', 'chair', 3, 0.3, PI / 2) : i));
    const g = build(items);
    expect(seatsOf(g, 'table')).toContain('chair1');
  });

  it('two tables, 8 chairs: capacity + baseline proximity split 4/4; legacy puts every chair on the larger table', () => {
    const items = [...diningAt('a', 1.5, 2.5, 4), ...diningAt('b', 4.5, 2.5, 4, 'bigTable')];
    const g = build(items);
    expect(seatsOf(g, 'atable')).toEqual(['achair1', 'achair2', 'achair3', 'achair4']);
    expect(seatsOf(g, 'btable')).toEqual(['bchair1', 'bchair2', 'bchair3', 'bchair4']);
    const legacy = build(items, { options: LEGACY_GRAPH_OPTIONS });
    expect(seatsOf(legacy, 'btable')).toHaveLength(8);
  });

  it('14 chairs for two 6-seat tables: 12 bound, 2 CAPACITY_EXCEEDED; no chair is bound to two tables', () => {
    const items = [...diningAt('a', 1.5, 2.5, 6), ...diningAt('b', 4.5, 2.5, 6), item('x1', 'chair', 3, 0.4), item('x2', 'chair', 3, 4.6)];
    const g = build(items);
    expect(seatsOf(g, 'atable')).toHaveLength(6);
    expect(seatsOf(g, 'btable')).toHaveLength(6);
    const over = g.unresolved.filter((u) => u.code === 'CAPACITY_EXCEEDED');
    expect(over.flatMap((u) => u.nodeIds)).toHaveLength(2);
    const memberships = g.roles.filter((r) => r.groupId).map((r) => r.nodeId);
    expect(new Set(memberships).size).toBe(memberships.length);
    expect(g.groups.flatMap((x) => x.members.map((m) => m.nodeId)).filter((id) => id.includes('chair') || id.startsWith('x'))).toHaveLength(12);
  });

  it('an LLM beside to table B outranks proximity to table A', () => {
    const items = [...diningAt('a', 1.5, 2.5, 4), ...diningAt('b', 4.5, 2.5, 3)];
    const g = build(items, { relations: [{ item: 'achair1', beside: { itemId: 'btable', side: 'left', gapM: 0.15 } }] });
    expect(seatsOf(g, 'btable')).toContain('achair1');
    expect(roleOf(g, 'achair1')).toMatchObject({ provenance: 'llmRelation' });
    expect(roleOf(g, 'achair1')!.evidence).toContain('LLM_BESIDE');
  });

  it('a user reference outranks an LLM relation: the LLM edge is kept as superseded with PROVENANCE_CONFLICT', () => {
    const items = [...diningAt('a', 1.5, 2.5, 3), ...diningAt('b', 4.5, 2.5, 3), item('c', 'chair', 3, 4.5)];
    const g = build(items, {
      relations: [{ item: 'c', beside: { itemId: 'btable', side: 'left', gapM: 0.15 } }],
      intent: { mode: 'targeted', scopeIds: new Set(['c']), referenceId: 'atable' },
    });
    expect(seatsOf(g, 'atable')).toContain('c');
    const lost = g.edges.find((e) => e.status === 'superseded' && e.source === 'c');
    expect(lost).toMatchObject({ target: 'btable', provenance: 'llmRelation', templateId: 'faces:diningSeat>table' });
    expect(lost!.supersededBy).toBe(g.edges.find((e) => e.status === 'bound' && e.source === 'c' && e.templateId === 'faces:diningSeat>table')!.id);
    expect(g.unresolved).toContainEqual({ code: 'PROVENANCE_CONFLICT', nodeIds: ['c'], candidates: ['atable', 'btable'], chosen: 'atable' });
    expect(edgesOf(g, 'near:moved>reference').map((e) => [e.source, e.target, e.provenance])).toEqual([['c', 'atable', 'user']]);
  });

  it('desk chair goes to the desk, dining chairs to the dining table', () => {
    const items = [item('desk', 'desk', 1, 0.35), item('dc', 'deskChair', 1, 1.0, PI), ...diningAt('', 4, 3, 2)];
    const g = build(items);
    expect(seatsOf(g, 'desk')).toEqual(['dc']);
    expect(roleOf(g, 'dc')!.role).toBe('workSeat');
    expect(seatsOf(g, 'table')).toEqual(['chair1', 'chair2']);
    expect(edgesOf(g, 'faces:workSeat>desk').map((e) => e.source)).toEqual(['dc']);
    expect(edgesOf(g, 'clearance:diningSeat.back').map((e) => e.source).sort()).toEqual(['chair1', 'chair2']);
  });

  it('a surplus sandalye without a dining table is not seated at a desk without an LLM edge', () => {
    const g = build([item('desk', 'desk', 1, 0.35), item('dc', 'deskChair', 1, 1.0, PI), item('c', 'chair', 3, 3)]);
    expect(seatsOf(g, 'desk')).toEqual(['dc']);
    expect(g.unresolved).toContainEqual({ code: 'NO_TARGET', nodeIds: ['c'], candidates: [] });
  });

  it('chairs without a baseline and two equal tables: ROLE_AMBIGUOUS is explicit', () => {
    const items = [...diningAt('a', 1.5, 2.5, 0), ...diningAt('b', 4.5, 2.5, 0), item('c1', 'chair', 3, 1)];
    const g = build(items, { noBaseline: true });
    expect(g.unresolved.find((u) => u.code === 'ROLE_AMBIGUOUS')).toMatchObject({ nodeIds: ['c1'], candidates: ['atable', 'btable'] });
  });
});

describe('binding: reading corner, focals, rugs, beds, unknown', () => {
  // The berjer stands > 2.5 m (edge gap) from the sofa, with a floor lamp beside it.
  const corner = [item('berjer', 'berjer', 0.55, 0.55, PI / 2), item('lamp', 'lamp', 0.4, 1.4)];

  it('TV area + reading corner: the far armchair with a lamp forms a reading group', () => {
    const g = build([...living({ coffee: false }), ...corner]);
    const r = groupOf(g, 'berjer')!;
    expect(r).toMatchObject({ kind: 'reading', anchorIds: ['berjer'] });
    expect(r.legacyType).toBeUndefined();
    expect(roleOf(g, 'berjer')!.role).toBe('readingSeat');
    expect(edgesOf(g, 'near:readingSeat>lamp').map((e) => [e.source, e.target])).toEqual([['berjer', 'lamp']]);
    expect(groupOf(g, 'sofa')!.members.map((m) => m.nodeId)).not.toContain('berjer');
    expect(edgesOf(g, 'separation:group<>group')).toHaveLength(0);
  });

  it('control: the same armchair next to the coffee table is a seating member; legacy options never form reading groups', () => {
    const near = build([...living(), item('berjer', 'berjer', 1.8, 3.2, PI / 2), item('lamp', 'lamp', 1.3, 3.8)]);
    expect(groupOf(near, 'berjer')!.kind).toBe('seating');
    expect(roleOf(near, 'berjer')!.role).toBe('viewerSeat');
    const legacy = build([...living({ coffee: false }), ...corner], { options: LEGACY_GRAPH_OPTIONS });
    expect(groupOf(legacy, 'berjer')!.kind).toBe('seating');
  });

  it('two mirror TV units: FOCAL_TIE, chosen = lexical; an LLM facing binds the other without a tie', () => {
    // The sofa faces east; one unit north, one south, both facing it: equally (and equally badly) seen.
    const mirror = [item('sofa', 'sofa', 3, 2.5, PI / 2), item('unitA', 'unit', 3, 0.3, 0), item('unitB', 'unit', 3, 4.7, PI)];
    for (const set of [mirror]) {
      const g = build(set);
      expect(g.groups[0]!.focalId).toBe('unitA');
      expect(g.unresolved).toContainEqual({ code: 'FOCAL_TIE', nodeIds: ['sofa'], candidates: ['unitA', 'unitB'], chosen: 'unitA' });
      const llm = build(set, { relations: [{ item: 'sofa', facing: 'unitB' }] });
      expect(llm.groups[0]!.focalId).toBe('unitB');
      expect(roleOf(llm, 'unitB')!.provenance).toBe('llmRelation');
      expect(llm.unresolved.filter((u) => u.code === 'FOCAL_TIE')).toEqual([]);
      expect(roleOf(llm, 'unitA')!.role).toBe('storage');
    }
  });

  it('two sofas, one TV: one-to-one primary binding, the second sofa shares the focal without membership', () => {
    const g = build([item('sofa', 'sofa', 3, 4.4, PI), item('sofa2', 'sofa', 0.6, 2.5, PI / 2), item('unit', 'unit', 3, 0.4, 0)]);
    const a = groupOf(g, 'sofa')!, b = groupOf(g, 'sofa2')!;
    expect(a.focalId).toBe('unit');
    expect(b.focalId).toBe('unit');
    expect(a.members.map((m) => m.nodeId)).toContain('unit');
    expect(b.members.map((m) => m.nodeId)).not.toContain('unit');
  });

  it('legacy best view without a baseline defers the focal', () => {
    const g = build(living(), { options: LEGACY_GRAPH_OPTIONS, noBaseline: true });
    expect(g.focalBinding).toBe('deferred');
    expect(g.groups[0]!.focalId).toBeUndefined();
    expect(build(living(), { options: LEGACY_GRAPH_OPTIONS }).focalBinding).toBe('bound');
  });

  it('a rug covering two groups about equally: SHARED_RUG, chosen = larger anchor', () => {
    const items = [item('sofa', 'sofa', 2, 2.5, PI), ...diningAt('', 4.2, 2.5, 0), item('rug', 'rug', 3.2, 2.5)];
    const g = build(items);
    const u = g.unresolved.find((x) => x.code === 'SHARED_RUG');
    expect(u).toBeDefined();
    expect(u!.chosen).toBe(groupOf(g, 'sofa')!.id);
    expect(groupOf(g, 'rug')!.anchorIds).toEqual(['sofa']);
  });

  it('bed + 3 nightstands: 2 bound, 1 CAPACITY_EXCEEDED; the wardrobe is storage, not a member', () => {
    const items = [item('bed', 'bed', 2, 1.07), item('ns1', 'ns', 0.85, 0.2), item('ns2', 'ns', 3.15, 0.2), item('ns3', 'ns', 4, 0.2),
      item('wardrobe', 'wardrobe', 2, 4.2, PI)];
    const g = build(items);
    expect(groupOf(g, 'bed')!.members.map((m) => m.nodeId)).toEqual(['ns1', 'ns2']);
    expect(g.unresolved).toContainEqual({ code: 'CAPACITY_EXCEEDED', nodeIds: ['ns3'], candidates: ['bed'] });
    expect(roleOf(g, 'wardrobe')!.role).toBe('storage');
    expect(groupOf(g, 'wardrobe')).toBeUndefined();
    expect(edgesOf(g, 'clearance:storage.front').map((e) => e.source)).toContain('wardrobe');
    expect(edgesOf(g, 'againstWall:storage').map((e) => e.source)).toContain('wardrobe');
    expect(edgesOf(g, 'symmetry:bedside')).toHaveLength(1);
  });

  it('desk + chair + bookcase + lamp on the desk: one work group', () => {
    const items = [item('desk', 'desk', 2, 0.35), item('dc', 'deskChair', 2, 1.0, PI), item('shelf', 'shelf', 0.6, 0.5, PI / 2),
      item('dl', 'lamp', 2.3, 0.35, 0, { anchor: 'SURFACE', parentItemId: 'desk' })];
    const g = build(items);
    const w = groupOf(g, 'desk')!;
    expect(w.kind).toBe('work');
    expect(w.members.map((m) => m.nodeId).sort()).toEqual(['dc', 'dl', 'shelf']);
    expect(edgesOf(g, 'supportedBy:guest>host').map((e) => [e.source, e.target])).toEqual([['dl', 'desk']]);
  });

  it('unknown categories are safe: no group, no seat / focal role, only role-free or storage edges', () => {
    const items = [...living(), item('kids', 'kids', 5, 4), item('tall', 'unknownTall', 5.5, 1), item('flat', 'unknownFlat', 1, 1)];
    const g = build(items);
    expect(roleOf(g, 'kids')).toMatchObject({ role: 'unknown' });
    expect(g.nodes.find((n) => n.id === 'kids')!.unknown).toBe('outOfScope');
    expect(roleOf(g, 'tall')).toMatchObject({ role: 'storage', confidence: 'heuristic' });
    expect(roleOf(g, 'flat')).toMatchObject({ role: 'floorCovering', confidence: 'heuristic' });
    for (const id of ['kids', 'tall']) expect(groupOf(g, id)).toBeUndefined();
    const touching = g.edges.filter((e) => ['kids', 'tall', 'flat'].includes(e.source) || ['kids', 'tall', 'flat'].includes(e.target));
    expect(touching.every((e) => ['clearance:storage.front', 'againstWall:storage', 'centeredOn:rug>group'].includes(e.templateId))).toBe(true);
    const base = build(living());
    expect(g.groups.find((x) => x.kind === 'seating')!.focalId).toBe(base.groups[0]!.focalId);
  });

  it('an entity with an unknown product is recorded, not guessed', () => {
    const g = build([...living(), item('ghost', 'no-such-product', 1, 1)]);
    expect(g.nodes.find((n) => n.id === 'ghost')).toBeUndefined();
    expect(g.unresolved).toContainEqual({ code: 'UNPLACEABLE_ROLE', nodeIds: ['ghost'], candidates: [] });
  });

  it('a surface item without a host is bound to the room and recorded', () => {
    const g = build([item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE' })]);
    expect(edgesOf(g, 'supportedBy:guest>host').map((e) => e.target)).toEqual(['room']);
    expect(g.unresolved).toContainEqual({ code: 'NO_TARGET', nodeIds: ['tv'], candidates: [], chosen: 'room' });
  });
});
