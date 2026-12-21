import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import type { QualityContext } from '../functionalQuality';
import { diffQualityReports } from './diff';
import {
  EXACT7, PI, PRODUCTS, READING_ROOM, bedroom, blocks, boundEdges, diningGroup, entityOf, exact7Room, functionalOf, graphOf, item, judge, keys,
  livingRoom, lockedTargeted, moved, room, scene, shuffled, study, summary, tvAndReading, twoFocals, twoTables, withUnknowns, type SceneSpec,
} from './testKit';
import { buildRelationGraph } from './graph';
import { evaluateRelationGraph } from './evaluate';
import { LEGACY_GRAPH_OPTIONS, type DiffReason, type GraphEvaluation, type RelationGraph } from './types';

/*
 * AI-33 Phase 2, agent D: the 10 generalization scenes (design 8.3) and the invariants (design 8.5). These are GENERALIZATION tests: the
 * graph code has no special case for any scene; a scene that fails because the generic algorithm is wrong is reported, not patched here.
 * Each scene has a reasonable start and an intentionally poor one. For every pair:
 *   - fixture precondition: no BLOCK on the reasonable start, and (where legacy can represent the scene) the legacy gate passes it;
 *   - the expected graph (groups, roles, unresolved) built on the start;
 *   - legacy parity: a graph built with LEGACY_GRAPH_OPTIONS reports the same `functional` as the legacy gate on both scenes;
 *   - default options: the shadow diff against the legacy report has no unexplained key;
 *   - the graph judges the poor scene against the SAME graph (built on the start): intended relations survive the poor geometry.
 */
const H = PI / 2;

/** Judges `items` against `g` (default options) and against a legacy-options graph of the same spec; returns both plus the diff. */
function shadow(spec: SceneSpec, items: PlacedItem[], ctx: Partial<QualityContext> = {}) {
  const g = graphOf(spec), gl = graphOf(spec, LEGACY_GRAPH_OPTIONS);
  const def = judge(g, items, spec, ctx);
  const leg = judge(gl, items, spec, ctx, LEGACY_GRAPH_OPTIONS);
  const diff = diffQualityReports(def.legacy, def.graph.report, g, def.graph,
    { scene: scene(items), room: spec.room ?? room(), products: PRODUCTS, ...(spec.relations ? { relations: spec.relations } : {}) });
  return { g, gl, legacy: def.legacy, graph: def.graph, legacyGraph: leg.graph, diff };
}
const tiersOf = (g: RelationGraph, e: GraphEvaluation, tier: string) => {
  const byId = new Map(g.edges.map((x) => [x.id, x]));
  return e.edges.filter((r) => r.tier === tier).map((r) => { const x = byId.get(r.edgeId)!; return `${x.templateId}|${x.source}`; }).sort();
};
const reasons = (d: { intentional: { reason: DiffReason }[] }) => [...new Set(d.intentional.map((x) => x.reason))].sort();

/** The pair checks shared by every scene: legacy parity under LEGACY_GRAPH_OPTIONS on both scenes; unexplained diff 0 (default options). */
function pairChecks(name: string, spec: SceneSpec, poor: PlacedItem[], ctx: Partial<QualityContext> = {}) {
  it(`${name}: legacy parity (LEGACY_GRAPH_OPTIONS) on the reasonable and the poor scene`, () => {
    for (const items of [spec.items, poor]) {
      const s = shadow(spec, items, ctx);
      expect(functionalOf(s.legacyGraph.report)).toEqual(functionalOf(s.legacy));
    }
  });
  it(`${name}: default options: every legacy/graph difference is explained (unexplained = 0)`, () => {
    for (const items of [spec.items, poor]) expect(shadow(spec, items, ctx).diff.unexplained).toEqual([]);
  });
  it(`${name}: the graph is built once: judging both scenes leaves it frozen with the same edges and hash`, () => {
    const g = graphOf(spec), before = JSON.stringify(g);
    const a = evaluateRelationGraph(g, scene(spec.items), { room: spec.room ?? room(), products: PRODUCTS, mode: 'full', geometric: false, ...ctx });
    const b = evaluateRelationGraph(g, scene(poor), { room: spec.room ?? room(), products: PRODUCTS, mode: 'full', geometric: false, ...ctx });
    expect(JSON.stringify(g)).toBe(before);
    expect(Object.isFrozen(g)).toBe(true);
    expect(a.edges.map((e) => e.edgeId)).toEqual(b.edges.map((e) => e.edgeId));
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 1: sofa + TV + stand', () => {
  const spec: SceneSpec = { items: livingRoom() };
  const poor = livingRoom({ sofaRot: 0 });
  it('precondition: no BLOCK; legacy passes the start', () => {
    expect(blocks(spec.items)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: one seating group (sofa, focal = the unit), TV supported by the unit, no unresolved', () => {
    const s = summary(graphOf(spec));
    expect(s.groups).toEqual(['seating[sofa]{unit:focal}->unit']);
    expect(s.roles).toMatchObject({ sofa: 'viewerSeat', unit: 'focal' });
    expect(s.unresolved).toEqual([]);
    expect(boundEdges(graphOf(spec))).toEqual(expect.arrayContaining([
      'faces:viewer>focal|sofa|unit', 'distanceBand:viewer>focal|sofa|unit', 'sightLine:viewer>focal|sofa|unit', 'supportedBy:guest>host|tv|unit',
    ]));
  });
  it('reasonable: 0 floors in graph and legacy; poor (sofa turned by pi): focalFacing + seatFacesAway floors in both, diff 0', () => {
    const good = shadow(spec, spec.items), bad = shadow(spec, poor);
    expect(good.graph.report.metrics.floorCount).toBe(0);
    expect(keys(bad.legacy.functional.violations, 'floor')).toEqual(['seating.focalFacing:sofa:floor', 'seating.seatFacesAway:sofa:floor']);
    expect(keys(bad.graph.report.functional.violations, 'floor')).toEqual(['seating.focalFacing:sofa:floor', 'seating.seatFacesAway:sofa:floor']);
    expect(tiersOf(bad.g, bad.graph, 'floor')).toEqual(expect.arrayContaining(['faces:viewer>focal|sofa']));
    expect([...bad.diff.onlyLegacy, ...bad.diff.onlyGraph, ...bad.diff.severityChanged]).toEqual([]);
  });
  it('intended relations survive the poor geometry: the graph bound on the poor start has the same bound edges', () => {
    expect(boundEdges(graphOf({ items: poor }))).toEqual(boundEdges(graphOf(spec)));
  });
  pairChecks('scene 1', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 2: dining table + 4 chairs', () => {
  const spec: SceneSpec = { items: diningGroup(3, 2.5) };
  const poor = moved(moved(spec.items, 'chair-1', 3 - 0.82 - 0.5, 2.5 + 0.325), 'chair-2', 3 - 0.82, 2.5 - 0.325, PI);
  it('precondition: no BLOCK; legacy passes the start', () => {
    expect(blocks(spec.items)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: one dining group with 4 diningSeat members, no unresolved', () => {
    const g = graphOf(spec), s = summary(g);
    expect(s.groups).toEqual(['dining[table]{chair-1:diningSeat,chair-2:diningSeat,chair-3:diningSeat,chair-4:diningSeat}']);
    expect(s.unresolved).toEqual([]);
    expect(boundEdges(g).filter((e) => e.startsWith('faces:diningSeat>table|'))).toHaveLength(4);
  });
  it('poor: chair-1 0.5 m out -> chairTucked floor; chair-2 turned 90 deg -> chairFacing floor (graph and legacy)', () => {
    const bad = shadow(spec, poor);
    for (const r of [bad.legacy, bad.graph.report]) {
      expect(keys(r.functional.violations, 'floor')).toEqual(expect.arrayContaining(['dining.chairTucked:chair-1:floor', 'dining.chairFacing:chair-2:floor']));
    }
    expect(tiersOf(bad.g, bad.graph, 'floor')).toEqual(expect.arrayContaining(['distanceBand:diningSeat>table|chair-1', 'faces:diningSeat>table|chair-2']));
  });
  it('a corner chair turned 40 deg toward the centre: any difference is CHAIR_FACING_SIDE_NORMAL only', () => {
    const items = [...spec.items, item('chair-5', 'chair062', 3.3, 3.5, PI + 0.7)];
    const s = shadow({ items }, items);
    expect(s.diff.unexplained).toEqual([]);
    for (const r of reasons(s.diff)) expect(['CHAIR_FACING_SIDE_NORMAL']).toContain(r);
  });
  it('intended relations survive the poor geometry (graph bound on the poor start = graph bound on the start)', () => {
    expect(boundEdges(graphOf({ items: poor }))).toEqual(boundEdges(graphOf(spec)));
  });
  pairChecks('scene 2', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 3: the combined 8 objects (exact-scenario-7)', () => {
  const r = exact7Room();
  const good: SceneSpec = { items: EXACT7.good(), room: r }, floor: SceneSpec = { items: EXACT7.floor(), room: r }, bad: SceneSpec = { items: EXACT7.bad(), room: r };
  it('precondition: no BLOCK on any start; GOOD_START_FLOOR has no violation at all; GOOD_START passes the floor', () => {
    for (const s of [good, floor, bad]) expect(blocks(s.items, r)).toEqual([]);
    expect(judge(graphOf(floor), floor.items, floor).legacy.functional.violations).toEqual([]);
    expect(judge(graphOf(good), good.items, good).legacy.functional.ok).toBe(true);
  });
  it('graph: seating (sofa, focal unit) + dining (table + 4), separation edge, TV supported by the unit; same graph for all three starts', () => {
    const g = graphOf(good);
    expect(summary(g).groups).toEqual([
      'seating[sofa]{unit:focal}->unit', 'dining[table]{chair-1:diningSeat,chair-2:diningSeat,chair-3:diningSeat,chair-4:diningSeat}',
    ]);
    expect(g.edges.filter((e) => e.templateId === 'separation:group<>group' && e.status === 'bound')).toHaveLength(1);
    expect(g.edges.find((e) => e.templateId === 'separation:group<>group')!.crossGroup).toBe(true);
    expect(boundEdges(g)).toContain('supportedBy:guest>host|tv|unit');
    expect(boundEdges(graphOf(bad))).toEqual(boundEdges(g));
    expect(boundEdges(graphOf(floor))).toEqual(boundEdges(g));
  });
  it('BAD_START: focalDistance + sightLine floors in graph and legacy; GOOD_START_FLOOR: 0 floors in the graph', () => {
    const b = shadow(good, bad.items);
    for (const rep of [b.legacy, b.graph.report]) expect(keys(rep.functional.violations, 'floor')).toEqual(['seating.focalDistance:sofa:floor', 'seating.sightLine:sofa:floor']);
    expect(shadow(floor, floor.items).graph.report.metrics.floorCount).toBe(0);
  });
  pairChecks('scene 3 (good / bad)', good, bad.items);
  pairChecks('scene 3 (floor / bad)', floor, bad.items);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 4: two dining tables with separate chair groups', () => {
  const spec: SceneSpec = { items: twoTables() };
  const poor = moved(spec.items, 'bchair1', 4.1, 1.3);
  it('precondition: no BLOCK (legacy cannot represent two tables: it puts every chair on one table, so it is NOT asked to pass)', () => {
    expect(blocks(spec.items)).toEqual([]);
  });
  it('graph (capacity): a 4 / 4 split by proximity, independent groups, every chair on exactly one table', () => {
    const g = graphOf(spec);
    expect(summary(g).groups).toEqual([
      'dining[atable]{achair1:diningSeat,achair2:diningSeat,achair3:diningSeat,achair4:diningSeat}',
      'dining[btable]{bchair1:diningSeat,bchair2:diningSeat,bchair3:diningSeat,bchair4:diningSeat}',
    ]);
    expect(g.unresolved).toEqual([]);
  });
  it('reasonable: graph 0 floors; legacy flags the 4 chairs it moved onto table A; every difference is explained, SEAT_REASSIGNED among them', () => {
    const s = shadow(spec, spec.items);
    expect(s.graph.report.metrics.floorCount).toBe(0);
    expect(s.legacy.metrics.floorCount).toBeGreaterThan(0);
    expect(s.diff.unexplained).toEqual([]);
    expect(reasons(s.diff)).toContain('SEAT_REASSIGNED');
  });
  // graph/diff.ts classifier 2 applies only when the chair is judged against the same table on both sides; otherwise SEAT_REASSIGNED.
  it('reasonable: the difference is SEAT_REASSIGNED only (design 8.3)', () => {
    expect(reasons(shadow(spec, spec.items).diff)).toEqual(['SEAT_REASSIGNED']);
  });
  it('poor: bchair1 pulled 0.5 m out -> the graph judges it against ITS table B (chairTucked floor on bchair1)', () => {
    const s = shadow(spec, poor);
    expect(keys(s.graph.report.functional.violations, 'floor')).toEqual(expect.arrayContaining(['dining.chairTucked:bchair1:floor']));
    expect(tiersOf(s.g, s.graph, 'floor')).toContain('distanceBand:diningSeat>table|bchair1');
    expect(s.g.edges.find((e) => e.templateId === 'distanceBand:diningSeat>table' && e.source === 'bchair1')!.target).toBe('btable');
  });
  it('variant 14 chairs: 12 bound (capacity 6 per table) and CAPACITY_EXCEEDED x 2', () => {
    const extra = Array.from({ length: 6 }, (_, i) => item(`x${i}`, 'chair', 1.2 + i * 0.55, 4.4, PI));
    const g = graphOf({ items: [...spec.items, ...extra] });
    const seats = g.groups.flatMap((x) => x.members.filter((m) => m.role === 'diningSeat'));
    expect(seats).toHaveLength(12);
    expect(g.unresolved.filter((u) => u.code === 'CAPACITY_EXCEEDED')).toHaveLength(2);
  });
  it('variant LLM beside chair-1 -> table B while it stands near A: bound to B (provenance outranks proximity), only that slot changes', () => {
    const base = graphOf(spec);
    const g = graphOf({ ...spec, relations: [{ item: 'achair1', beside: { itemId: 'btable', side: 'left', gapM: 0.1 } }] });
    const tableOf = (x: RelationGraph, id: string) => x.groups.find((gr) => gr.members.some((m) => m.nodeId === id))!.anchorIds[0];
    expect(tableOf(g, 'achair1')).toBe('btable');
    expect(g.roles.find((r) => r.nodeId === 'achair1')!.provenance).toBe('llmRelation');
    for (const id of ['achair2', 'achair3', 'achair4', 'bchair1', 'bchair2', 'bchair3', 'bchair4']) expect(tableOf(g, id)).toBe(tableOf(base, id));
  });
  it('a chair midway between the tables is bound to exactly one (ROLE_AMBIGUOUS, lexical fallback), never to both', () => {
    const g = graphOf({ items: [...spec.items, item('mid', 'chair', 3.0, 2.5, H)] });
    expect(g.groups.filter((x) => x.members.some((m) => m.nodeId === 'mid'))).toHaveLength(1);
    expect(g.unresolved).toEqual([{ code: 'ROLE_AMBIGUOUS', nodeIds: ['mid'], candidates: expect.any(Array), chosen: 'atable' }]);
  });
  it('the diff stays explained on the poor scene too', () => {
    expect(shadow(spec, poor).diff.unexplained).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 5: TV area + reading corner', () => {
  const R = READING_ROOM();
  const spec: SceneSpec = { items: tvAndReading(), room: R };
  const poor = tvAndReading({ berjer: [7.2, 1.0, H] }); // the reading chair turned to the wall
  const control: SceneSpec = { items: tvAndReading({ berjer: [1.56, 3.2, H] }), room: R };
  it('precondition: no BLOCK on start, poor and control', () => {
    for (const items of [spec.items, poor, control.items]) expect(blocks(items, R)).toEqual([]);
  });
  it('graph: a reading group {berjer + lamp} apart from the seating group; control (0.45 m from the coffee): the berjer joins the seating group', () => {
    expect(summary(graphOf(spec)).groups).toEqual(['seating[sofa]{coffee:supportSurface,unit:focal}->unit', 'reading[berjer]{lamp:lighting}']);
    expect(boundEdges(graphOf(spec))).toContain('near:readingSeat>lamp|berjer|lamp');
    expect(summary(graphOf(control)).groups).toEqual(['seating[sofa]{coffee:supportSurface,unit:focal,berjer:viewerSeat}->unit']);
  });
  it('multi-role by context: the same armchair is a readingSeat in the corner and a viewerSeat next to the coffee table', () => {
    expect(summary(graphOf(spec)).roles.berjer).toBe('readingSeat');
    expect(summary(graphOf(control)).roles.berjer).toBe('viewerSeat');
  });
  it('reasonable: graph 0 floors; legacy pulls the corner armchair into the TV group (coffeeGap floor) = ARMCHAIR_REASSIGNED', () => {
    const s = shadow(spec, spec.items);
    expect(s.graph.report.metrics.floorCount).toBe(0);
    expect(keys(s.legacy.functional.violations, 'floor')).toEqual(['seating.coffeeGap:berjer:floor']);
    expect(s.diff.unexplained).toEqual([]);
    expect(reasons(s.diff)).toEqual(['ARMCHAIR_REASSIGNED']);
  });
  it('poor (reading chair faces the wall): legacy seatFacesAway is an ARMCHAIR_REASSIGNED difference; control: diff 0', () => {
    const s = shadow(spec, poor);
    expect(keys(s.legacy.functional.violations, 'floor')).toContain('seating.seatFacesAway:berjer:floor');
    expect(s.diff.unexplained).toEqual([]);
    const c = shadow(control, control.items);
    expect([...c.diff.onlyLegacy, ...c.diff.onlyGraph, ...c.diff.severityChanged]).toEqual([]);
  });
  pairChecks('scene 5', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 6: desk + work chair + bookcase + lamp', () => {
  const R = room(4, 4);
  const spec: SceneSpec = { items: study(), room: R };
  const poor = moved(spec.items, 'deskChair', 2, 1.0, H);
  it('precondition: no BLOCK; legacy passes the start', () => {
    expect(blocks(spec.items, R)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: work group {desk, workSeat, lamp on the desk, bookcase by proximity}; the lamp is supported by the desk', () => {
    const g = graphOf(spec);
    expect(summary(g).groups).toEqual(['work[desk]{deskChair:workSeat,lamp:lighting,shelf:storage}']);
    expect(boundEdges(g)).toContain('supportedBy:guest>host|lamp|desk');
  });
  it('poor (desk chair turned 90 deg): chairFacing floor in both; the legacy report only covers dining pull-out', () => {
    const s = shadow(spec, poor);
    for (const r of [s.legacy, s.graph.report]) {
      expect(keys(r.functional.violations, 'floor')).toEqual(['dining.chairFacing:deskChair:floor']);
      expect(r.functional.violations.some((v) => v.ruleId === 'dining.chairPullout')).toBe(false);
    }
  });
  it('variant + dining table and 2 chairs: the desk chair stays on the desk, the dining chairs go to the table', () => {
    const items = [...spec.items, item('t', 'table', 2.8, 2.9, H), item('s1', 'chair', 2.1, 2.9, H), item('s2', 'chair', 3.5, 2.9, -H)];
    expect(summary(graphOf({ items, room: R })).groups).toEqual(['dining[t]{s1:diningSeat,s2:diningSeat}', 'work[desk]{deskChair:workSeat,lamp:lighting,shelf:storage}']);
  });
  it('variant lamp on the floor: FLOOR not allowed -> support.surface floor in both; FLOOR allowed -> SUPPORT_FLOOR_ALLOWED', () => {
    const notAllowed = study({ lamp: 'floor' }), allowed = study({ lamp: 'floorOk' });
    const a = shadow({ items: notAllowed, room: R }, notAllowed);
    for (const r of [a.legacy, a.graph.report]) expect(keys(r.functional.violations, 'floor')).toEqual(['support.surface:lamp:floor']);
    const b = shadow({ items: allowed, room: R }, allowed);
    expect(keys(b.legacy.functional.violations, 'floor')).toEqual(['support.surface:lamp:floor']);
    expect(keys(b.graph.report.functional.violations, 'floor')).toEqual([]);
    expect(reasons(b.diff)).toEqual(['SUPPORT_FLOOR_ALLOWED']);
    expect(b.diff.unexplained).toEqual([]);
  });
  pairChecks('scene 6', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 7: bed + 2 nightstands + wardrobe + seating', () => {
  const R = room(4.5, 4.5);
  const spec: SceneSpec = { items: bedroom(), room: R };
  const poor = bedroom({ nsGap: 0.3 });
  it('precondition: no BLOCK; legacy passes the start (floor)', () => {
    expect(blocks(spec.items, R)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: sleeping group (bed + 2 bedside), reading group (armchair + lamp), wardrobe = storage with its graph-only edges', () => {
    const g = graphOf(spec);
    expect(summary(g).groups).toEqual(['sleeping[bed]{ns-l:supportSurface,ns-r:supportSurface}', 'reading[berjer]{lamp:lighting}']);
    expect(summary(g).roles.wardrobe).toBe('storage');
    expect(boundEdges(g)).toEqual(expect.arrayContaining(['beside:bedside>bed|ns-l|bed', 'beside:bedside>bed|ns-r|bed']));
    expect(g.edges.filter((e) => e.source === 'wardrobe').map((e) => e.templateId).sort()).toEqual(['againstWall:storage', 'clearance:storage.front']);
  });
  it('poor (nightstands 0.35 m from the bed): bed.nightstand comfort in both; bed rules identical (exactly one bed)', () => {
    const s = shadow(spec, poor);
    for (const r of [s.legacy, s.graph.report]) expect(keys(r.functional.violations).filter((k) => k.startsWith('bed.'))).toEqual(['bed.nightstand:bed:comfort']);
    expect(s.diff.unexplained).toEqual([]);
  });
  it('the legacy bed / armchair separation comfort is an ARMCHAIR_REASSIGNED difference (the armchair is a reading corner)', () => {
    const s = shadow(spec, spec.items);
    expect(keys(s.legacy.functional.violations)).toContain('zones.separation:bed:comfort');
    for (const r of reasons(s.diff)) expect(['ARMCHAIR_REASSIGNED']).toContain(r);
  });
  pairChecks('scene 7', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 8: multiple focals, ambiguous seating', () => {
  const spec: SceneSpec = { items: twoFocals() };
  const poor = moved(spec.items, 'sofa', 3.0, 2.5, -H);
  it('precondition: no BLOCK; legacy passes the start', () => {
    expect(blocks(spec.items)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: FOCAL_TIE, the lexical unit chosen; the other unit takes its secondary role (storage)', () => {
    const s = summary(graphOf(spec));
    expect(s.unresolved).toEqual(['FOCAL_TIE(sofa)=unitA']);
    expect(s.groups).toEqual(['seating[sofa]{unitA:focal}->unitA']);
    expect(s.roles.unitB).toBe('storage');
  });
  it('with an LLM facing -> unitB: bound to it, no unresolved; any difference to legacy best-view is FOCAL_REASSIGNED', () => {
    const withLlm: SceneSpec = { ...spec, relations: [{ item: 'sofa', facing: 'unitB' }] };
    const g = graphOf(withLlm);
    expect(summary(g).groups).toEqual(['seating[sofa]{unitB:focal}->unitB']);
    expect(g.unresolved).toEqual([]);
    const s = shadow(withLlm, spec.items);
    expect(s.diff.unexplained).toEqual([]);
    for (const r of reasons(s.diff)) expect(['FOCAL_REASSIGNED']).toContain(r);
  });
  it('poor (sofa turned away): focalFacing + seatFacesAway floors in the graph', () => {
    const s = shadow(spec, poor);
    expect(keys(s.graph.report.functional.violations, 'floor')).toEqual(expect.arrayContaining(['seating.focalFacing:sofa:floor', 'seating.seatFacesAway:sofa:floor']));
  });
  pairChecks('scene 8', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 9: unknown categories', () => {
  const spec: SceneSpec = { items: withUnknowns() };
  const without: SceneSpec = { items: withUnknowns({ unknowns: false }) };
  const poor = moved(spec.items, 'sofa', 3, 4.4, 0);
  it('precondition: no BLOCK; legacy passes the start', () => {
    expect(blocks(spec.items)).toEqual([]);
    expect(judge(graphOf(spec), spec.items, spec).legacy.functional.ok).toBe(true);
  });
  it('graph: kids = unknown (outOfScope), tall = heuristic storage, flat = heuristic floorCovering; no group and no floor-tier edge from them', () => {
    const g = graphOf(spec), s = summary(g);
    expect(s.roles).toMatchObject({ kids: 'unknown', tall: 'storage', flat: 'floorCovering' });
    expect(g.nodes.find((n) => n.id === 'kids')!.unknown).toBe('outOfScope');
    expect(g.nodes.filter((n) => ['tall', 'flat'].includes(n.id)).map((n) => n.confidence)).toEqual(['heuristic', 'heuristic']);
    expect(s.groups).toEqual(summary(graphOf(without)).groups);
    const ev = judge(g, poor, spec).graph;
    const byId = new Map(g.edges.map((e) => [e.id, e]));
    expect(ev.edges.filter((r) => r.tier === 'floor' && ['kids', 'tall', 'flat'].includes(byId.get(r.edgeId)!.source))).toEqual([]);
  });
  it('adding / removing the unknown items changes no legacy-mapped violation (start and poor)', () => {
    for (const [a, b] of [[spec.items, without.items], [poor, poor.filter((i) => !['kids', 'tall', 'flat'].includes(i.id))]] as const) {
      expect(keys(shadow(spec, a).graph.report.functional.violations)).toEqual(keys(shadow(without, b).graph.report.functional.violations));
    }
  });
  pairChecks('scene 9', spec, poor);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('scene 10: locked items + a targeted move', () => {
  const start = lockedTargeted();
  const ids = start.map((i) => i.id);
  const intent = { mode: 'targeted' as const, scopeIds: new Set(['armchair-2']), lockedIds: new Set(ids.filter((i) => i !== 'armchair-2')), referenceId: 'armchair-1' };
  const spec: SceneSpec = { items: start, intent };
  const far = lockedTargeted({ armchair2: [4.4, 1.0, -H] });
  const ctx: Partial<QualityContext> = { mode: 'targeted', scope: intent.scopeIds, baseline: scene(start) };
  it('precondition: no BLOCK; legacy passes the start (full mode, chair not turned)', () => {
    expect(blocks(start)).toEqual([]);
    const reasonable = lockedTargeted({ turnedChair: false });
    expect(judge(graphOf({ items: reasonable }), reasonable, {}).legacy.functional.ok).toBe(true);
  });
  it('graph: a user edge near:moved>reference; every non-scoped node is locked, the reference is marked', () => {
    const g = graphOf(spec);
    const user = g.edges.find((e) => e.templateId === 'near:moved>reference')!;
    expect(user).toMatchObject({ source: 'armchair-2', target: 'armchair-1', provenance: 'user', status: 'bound' });
    expect(user.evidence).toContain('USER_REFERENCE');
    for (const n of g.nodes) if (n.id !== 'armchair-2' && n.id !== 'armchair-1') expect(n.scope, n.id).toBe('locked');
    expect(g.nodes.find((n) => n.id === 'armchair-1')!.scope).toBe('reference');
    expect(g.nodes.find((n) => n.id === 'armchair-2')!.scope).toBe('targeted');
  });
  it('targeted mode ignores the unrelated turned dining chair (preexisting / outOfScope), the same as legacy', () => {
    const s = shadow(spec, start, ctx);
    expect(s.graph.report.functional.ok).toBe(true);
    expect(s.legacy.functional.ok).toBe(true);
    expect(s.graph.report.functional.ignored.some((v) => v.itemIds[0] === 'dchair1')).toBe(true);
  });
  it('moving armchair-2 far from the reference: the user extra (near:moved>reference) is no longer ok; locked items unchanged', () => {
    const s = shadow(spec, far, ctx);
    const user = s.g.edges.find((e) => e.templateId === 'near:moved>reference')!;
    expect(s.graph.edges.find((r) => r.edgeId === user.id)!.tier).not.toBe('ok');
    expect(s.graph.extras.some((v) => v.edgeId === user.id || v.templateId === 'near:moved>reference')).toBe(true);
    expect(functionalOf(shadow(spec, far, ctx).legacyGraph.report)).toEqual(functionalOf(s.legacy));
  });
  pairChecks('scene 10', spec, far, ctx);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Invariants across the scenes (design 8.5)
// ---------------------------------------------------------------------------------------------------------------------------------
const ALL: [string, SceneSpec, PlacedItem[]][] = [
  ['1', { items: livingRoom() }, livingRoom({ sofaRot: 0 })],
  ['2', { items: diningGroup(3, 2.5) }, moved(diningGroup(3, 2.5), 'chair-2', 3 - 0.82, 2.5 - 0.325, PI)],
  ['3', { items: EXACT7.good(), room: exact7Room() }, EXACT7.bad()],
  ['4', { items: twoTables() }, moved(twoTables(), 'bchair1', 4.1, 1.3)],
  // Poor for the reading corner: its lamp carried 2 m away (the chair turned to the wall is not a graph violation: no reading-seat facing template).
  ['5', { items: tvAndReading(), room: READING_ROOM() }, moved(tvAndReading(), 'lamp', 5.6, 0.35)],
  ['6', { items: study(), room: room(4, 4) }, moved(study(), 'deskChair', 2, 1.0, H)],
  ['7', { items: bedroom(), room: room(4.5, 4.5) }, bedroom({ nsGap: 0.3 })],
  ['8', { items: twoFocals(), relations: [{ item: 'sofa', facing: 'unitB' }] }, moved(twoFocals(), 'sofa', 3.0, 2.5, -H)],
  ['9', { items: withUnknowns() }, moved(withUnknowns(), 'sofa', 3, 4.4, 0)],
  ['10', { items: lockedTargeted(), intent: { mode: 'targeted', scopeIds: new Set(['armchair-2']), lockedIds: new Set(lockedTargeted().map((i) => i.id).filter((i) => i !== 'armchair-2')), referenceId: 'armchair-1' } },
    lockedTargeted({ armchair2: [4.4, 1.0, -H] })],
];

describe.each(ALL)('invariants: scene %s', (_name, spec, poor) => {
  it('determinism: entities, relations and products in any order -> deep-equal graph and the same hash', () => {
    const g = graphOf(spec);
    for (const seed of [1, 7, 42]) {
      const products = new Map(shuffled([...PRODUCTS], seed));
      const h = buildRelationGraph({
        entities: shuffled(spec.items.map(entityOf), seed), products, baseline: scene(shuffled(spec.items, seed + 1)),
        relations: shuffled(spec.relations ?? [], seed), intent: { mode: 'full', scopeIds: new Set(shuffled(spec.items.map((i) => i.id), seed)), lockedIds: new Set(), ...spec.intent },
      });
      expect(h.hash).toBe(g.hash);
      expect(JSON.stringify(h)).toBe(JSON.stringify(g));
    }
  });
  it('moving furniture never erases an intended relation: the moved scene judged against the same graph covers every bound edge', () => {
    const g = graphOf(spec);
    const e = judge(g, poor, spec).graph;
    const bound = g.edges.filter((x) => x.status === 'bound').map((x) => x.id).sort();
    expect([...new Set(e.edges.map((r) => r.edgeId))].sort()).toEqual(bound);
    expect(e.edges.every((r) => r.tier !== 'unplaced')).toBe(true);
  });
  it('independent groups stay independent: no node is a member or anchor of two groups; group ids follow kind + anchors', () => {
    const g = graphOf(spec);
    const seen = new Map<string, string>();
    for (const gr of g.groups) for (const id of [...gr.anchorIds, ...gr.members.map((m) => m.nodeId)]) {
      expect(seen.get(id), `${id} in ${seen.get(id)} and ${gr.id}`).toBeUndefined();
      seen.set(id, gr.id);
    }
  });
  it('cross-group edges never merge groups: separation edges are crossGroup, their ends are different groups, no member comes from them', () => {
    const g = graphOf(spec);
    const groupOfId = (id: string) => g.groups.find((x) => x.id === id || x.anchorIds.includes(id) || x.members.some((m) => m.nodeId === id))?.id;
    for (const e of g.edges.filter((x) => x.crossGroup)) {
      expect(e.source).not.toBe(e.target);
      expect(groupOfId(e.source)).not.toBe(groupOfId(e.target));
    }
  });
  it('no chair on two tables; every diningSeat belongs to exactly one dining group; every non-unknown node has a role', () => {
    const g = graphOf(spec);
    for (const n of g.nodes.filter((x) => g.roles.some((r) => r.nodeId === x.id && r.role === 'diningSeat'))) {
      expect(g.groups.filter((gr) => gr.kind === 'dining' && gr.members.some((m) => m.nodeId === n.id))).toHaveLength(1);
    }
    for (const n of g.nodes) if (!n.unknown) expect(n.candidates.length, n.id).toBeGreaterThan(0);
  });
  it('the graph detects meaningful violations: the poor scene has more non-ok edges than the start', () => {
    const g = graphOf(spec);
    const bad = (items: PlacedItem[]) => judge(g, items, spec, spec.intent?.mode === 'targeted' ? { mode: 'targeted', scope: spec.intent.scopeIds, baseline: scene(spec.items) } : {})
      .graph.edges.filter((r) => ['floor', 'comfort', 'aesthetic'].includes(r.tier)).length;
    expect(bad(poor)).toBeGreaterThan(bad(spec.items));
  });
  it('shadow never changes placement: evaluation leaves the scene items untouched', () => {
    const g = graphOf(spec), items = structuredClone(poor), before = JSON.stringify(items);
    judge(g, items, spec);
    expect(JSON.stringify(items)).toBe(before);
  });
  it('explicit intent is preserved: user / LLM bindings keep their provenance and are never superseded by scene context', () => {
    const g = graphOf(spec);
    for (const e of g.edges.filter((x) => x.status === 'superseded')) {
      const winner = g.edges.find((x) => x.id === e.supersededBy);
      if (e.provenance === 'user' || e.provenance === 'llmRelation') expect(winner && ['user', 'llmRelation'].includes(winner.provenance)).toBe(true);
    }
  });
});

describe('performance (recorded, not asserted)', () => {
  it('build and evaluate the 10 scenes', () => {
    const now = () => globalThis.performance.now();
    const out: Record<string, { buildMs: number; evalMs: number; nodes: number; edges: number }> = {};
    for (const [name, spec, poor] of ALL) {
      const t0 = now(); const g = graphOf(spec); const t1 = now(); judge(g, poor, spec); const t2 = now();
      out[name] = { buildMs: Math.round((t1 - t0) * 100) / 100, evalMs: Math.round((t2 - t1) * 100) / 100, nodes: g.nodes.length, edges: g.edges.length };
    }
    if (process.env.GRAPH_PERF_FILE) writeFileSync(process.env.GRAPH_PERF_FILE, JSON.stringify(out, null, 1));
    expect(Object.keys(out)).toHaveLength(10);
  });
});

