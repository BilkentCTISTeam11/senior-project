import { describe, expect, it } from 'vitest';
import { QUALITY_RULE_IDS } from '../functionalQuality';
import { buildRelationGraph, edgeIdOf } from './graph';
import { fnv1a, stableJSON } from './hash';
import { PI, PRODUCTS, argsOf, build, diningAt, edgesOf, groupOf, item, living, roleOf } from './kit.fixture';
import { RELATION_TEMPLATES, resolveDSPath, validateTemplates } from './templates';
import { PROVENANCE_RANK, type BuildRelationGraphArgs, type RelationGraph } from './types';

/* AI-33 Phase 2, agent C: graph invariants I1, I6-I9 (design 8.5) and the template registry. */

const combined = () => [
  ...living(), ...diningAt('d', 3, 1.8, 4), item('berjer', 'berjer', 0.55, 0.55, PI / 2), item('lamp', 'lamp', 0.4, 1.4),
  item('side', 'side', 4.4, 4.4), item('rug', 'rug', 3, 3.8), item('kids', 'kids', 5.5, 4.5),
];
const relations = [
  { item: 'dchair1', beside: { itemId: 'dtable', side: 'left' as const, gapM: 0.15 } },
  { item: 'sofa', facing: 'unit' },
  { item: 'rug', under: ['sofa', 'coffee'] },
];

/** Deterministic Fisher-Yates with a fixed LCG (no Math.random). */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('templates', () => {
  it('validate: unique ids, every DS path resolves, every legacy rule is covered', () => {
    expect(validateTemplates()).toEqual([]);
    const covered = new Set(RELATION_TEMPLATES.flatMap((t) => (t.legacy ? [t.legacy.ruleId] : [])));
    expect([...covered].sort()).toEqual([...QUALITY_RULE_IDS].sort());
  });
  it('detects a broken path and a duplicate id', () => {
    const t = RELATION_TEMPLATES[0]!;
    const bad = { ...t, tiers: { floor: { max: 'tvViewing.nope' } } };
    expect(validateTemplates([bad, bad]).length).toBeGreaterThanOrEqual(2);
  });
  it('the two additive DS keys of design 2.4 resolve from DESIGN_STANDARDS', () => {
    expect(resolveDSPath('reading.lampReachM')).toBe(0.6);
    expect(resolveDSPath('targeted.nextToMaxGapM')).toBe(0.6);
  });
  it('graph-only templates never carry a legacy rule; group-forming set matches the design', () => {
    const forming = RELATION_TEMPLATES.filter((t) => t.groupForming).map((t) => t.id);
    for (const id of ['faces:viewer>focal', 'distanceBand:seat>coffee', 'faces:diningSeat>table', 'beside:bedside>bed', 'near:readingSeat>lamp'])
      expect(forming).toContain(id);
    for (const id of ['sightLine:viewer>focal', 'separation:group<>group', 'supportedBy:guest>host', 'clearance:diningSeat.back', 'faces:seat>groupTarget'])
      expect(forming).not.toContain(id);
  });
});

describe('graph invariants', () => {
  it('I1 determinism: same input -> same hash; shuffled entities, relations and products map -> deep-equal graph', () => {
    const items = combined();
    const a = build(items, { relations });
    expect(build(items, { relations }).hash).toBe(a.hash);
    for (const seed of [1, 7, 42]) {
      const args: BuildRelationGraphArgs = {
        ...argsOf(shuffled(items, seed), { relations: shuffled(relations, seed) }),
        products: new Map(shuffled([...PRODUCTS.entries()], seed)),
      };
      const b = buildRelationGraph(args);
      expect(b.hash).toBe(a.hash);
      expect(JSON.parse(JSON.stringify(b))).toEqual(JSON.parse(JSON.stringify(a)));
    }
  });

  it('frozen, JSON-serialisable, hash = fnv1a(stableJSON(graph without hash)), edge ids from the template + ends', () => {
    const g = build(combined(), { relations });
    expect(Object.isFrozen(g)).toBe(true);
    expect(Object.isFrozen(g.edges[0])).toBe(true);
    expect(() => (g.intent.scopeIds as Set<string>).add('x')).toThrow();
    const json = JSON.parse(JSON.stringify(g)) as RelationGraph & { intent: { scopeIds: string[] } };
    expect(json.intent.scopeIds).toEqual([...g.intent.scopeIds].sort());
    const { hash, ...rest } = g;
    expect(hash).toBe(fnv1a(stableJSON(rest)));
    for (const e of g.edges) expect(e.id).toBe(edgeIdOf(e.templateId, e.source, e.target));
    expect(new Set(g.edges.map((e) => e.id)).size).toBe(g.edges.length);
  });

  it('I6: every edge has a provenance; every node one role from its candidates; group ids recompute from anchors', () => {
    const g = build(combined(), { relations });
    for (const e of g.edges) expect(PROVENANCE_RANK[e.provenance]).toBeGreaterThan(0);
    expect(g.roles.map((r) => r.nodeId)).toEqual(g.nodes.map((n) => n.id));
    for (const n of g.nodes) {
      const r = roleOf(g, n.id)!;
      expect(r.role === 'unknown' || n.candidates.includes(r.role)).toBe(true);
      if (!n.unknown) expect(n.candidates.length).toBeGreaterThan(0);
    }
    for (const grp of g.groups) expect(grp.id).toBe(`g:${grp.kind}:${fnv1a([...grp.anchorIds].sort().join('|'))}`);
    // An item never belongs to two groups.
    const ids = g.groups.flatMap((x) => [...x.anchorIds, ...x.members.map((m) => m.nodeId)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('I7: every unbound seat / coffee / bedside / host-less guest is in unresolved', () => {
    const items = [...combined(), item('c9', 'chair', 5.5, 0.4), item('coffee2', 'coffee', 1, 3), item('nsX', 'ns', 5.6, 2)];
    const g = build(items, { relations });
    const grouped = new Set(g.groups.flatMap((x) => [...x.anchorIds, ...x.members.map((m) => m.nodeId)]));
    const listed = new Set(g.unresolved.flatMap((u) => u.nodeIds));
    for (const id of ['coffee2', 'nsX']) expect(grouped.has(id) || listed.has(id)).toBe(true);
    for (const n of g.nodes.filter((x) => x.candidates.includes('diningSeat'))) expect(grouped.has(n.id) || listed.has(n.id)).toBe(true);
  });

  it('I8 cardinality: table <= capacity, desk <= 1 seat, bed <= 2 nightstands, group <= 1 coffee', () => {
    const items = [...diningAt('a', 1.5, 2.5, 6), item('extra', 'chair', 1.5, 4.2), item('desk', 'desk', 5, 0.35), item('dc1', 'deskChair', 5, 1, PI),
      item('dc2', 'deskChair', 5.5, 1.2, PI), item('sofa', 'sofa', 3, 4.5, PI), item('coffee1', 'coffee', 3, 3.6), item('coffee2', 'coffee', 4.5, 3.6)];
    const g = build(items);
    expect(groupOf(g, 'atable')!.members.filter((m) => m.role === 'diningSeat')).toHaveLength(6);
    expect(groupOf(g, 'desk')!.members.filter((m) => m.role === 'workSeat' || m.role === 'diningSeat')).toHaveLength(1);
    expect(groupOf(g, 'sofa')!.members.filter((m) => m.role === 'supportSurface')).toHaveLength(1);
    expect(g.unresolved.filter((u) => u.code === 'CAPACITY_EXCEEDED').flatMap((u) => u.nodeIds).sort()).toEqual(['coffee2', 'dc2', 'extra'].sort());
  });

  it('I9 precedence: scene context never overrides an LLM binding; an added LLM relation changes only the slots it names', () => {
    const items = [...diningAt('a', 1.5, 2.5, 4), ...diningAt('b', 4.5, 2.5, 3), ...living().map((i) => ({ ...i, id: `l${i.id}`, ...(i.parentItemId ? { parentItemId: 'lunit' } : {}) }))];
    const rel = [{ item: 'achair1', beside: { itemId: 'btable', side: 'left' as const, gapM: 0.15 } }];
    const noPoses = build(items, { relations: rel, noBaseline: true });
    const withPoses = build(items, { relations: rel });
    for (const g of [noPoses, withPoses]) expect(groupOf(g, 'achair1')!.anchorIds).toEqual(['btable']);
    const plain = build(items);
    const membership = (g: RelationGraph) => new Map(g.roles.map((r) => [r.nodeId, `${r.groupId}|${r.role}`]));
    const before = membership(plain), after = membership(withPoses);
    const changed = [...before.keys()].filter((id) => before.get(id) !== after.get(id));
    expect(changed).toEqual(['achair1']);
  });

  it('separation is cross-group and never merges groups', () => {
    const g = build([...living(), ...diningAt('d', 3, 1.8, 4)]);
    const sep = edgesOf(g, 'separation:group<>group');
    expect(sep).toHaveLength(1);
    expect(sep[0]).toMatchObject({ crossGroup: true });
    expect(sep[0]!.groupId).toBeUndefined();
    expect(sep[0]!.source < sep[0]!.target).toBe(true);
    expect(g.groups).toHaveLength(2);
  });

  it('intended edges carry no measurement', () => {
    const g = build(combined(), { relations });
    for (const e of g.edges) for (const k of Object.keys(e))
      expect(['id', 'templateId', 'source', 'target', 'groupId', 'crossGroup', 'provenance', 'evidence', 'status', 'supersededBy']).toContain(k);
  });
});
