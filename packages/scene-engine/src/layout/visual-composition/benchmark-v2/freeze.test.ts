// S4.4 benchmark v2 freeze: sha256 pins, deep-frozen corpus, schema-parse, engine-valid seeds, oracle reproduces the geometry labels.
// Changing the corpus or the oracle source invalidates the pins on purpose; a new benchmark version gets new pins.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { validateScene, type ProductDims } from '../../../validation';
import { layoutUnreachableOpenings } from '../../solve';
import { buildRelationGraph } from '../../graph/graph';
import { candidateIdOf, selectLayout } from '../../graph/select';
import {
  BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_ID, BENCHMARK_V2_METHODOLOGY, BENCHMARK_V2_POOL_SEEDS, BENCHMARK_V2_PRODUCTS, BENCHMARK_V2_PROFILES, SCENARIOS_V2,
} from './corpus';
import { evaluateComposition, preference, type OProduct, type Status } from './oracle.testkit';
import { PROBE_PAIRS, PROBE_ROOM, PROBES } from './probes';

const CORPUS_SHA = '885ef78cb3b26339f8de798531ccb20415c32bf7c56fb34bb6fad5a944e2125e';
const ORACLE_SHA = 'd3b1c1af8223cf526e71af4cb898eaf106bc37b2df3e2abbbb85432c3ee35856';
const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
const corpusJson = (): string => JSON.stringify({ id: BENCHMARK_V2_ID, products: BENCHMARK_V2_PRODUCTS, scenarios: SCENARIOS_V2, seeds: BENCHMARK_V2_POOL_SEEDS.map((s) => ({ id: s.id, scene: s.scene, baseRevisionId: s.baseRevisionId })),
  constraints: BENCHMARK_V2_CONSTRAINTS, profiles: BENCHMARK_V2_PROFILES, probes: PROBES, probePairs: PROBE_PAIRS, methodology: BENCHMARK_V2_METHODOLOGY });
const here = (name: string): string => new URL(name, import.meta.url).pathname;

const deepFrozen = (v: unknown): boolean => v === null || typeof v !== 'object' || (Object.isFrozen(v) && Object.values(v as object).every(deepFrozen));
const engineProducts = new Map<string, ProductDims>(BENCHMARK_V2_PRODUCTS.map((p) => [p.productId, { productId: p.productId, categorySlug: p.categorySlug, width: p.width, depth: p.depth, height: p.height, anchorType: 'FLOOR' }]));
const oracleProducts = new Map<string, OProduct>(BENCHMARK_V2_PRODUCTS.map((p) => [p.productId, p]));

describe('S4.4 benchmark v2 freeze', () => {
  it('pins the corpus and the oracle source by sha256', () => {
    expect(sha(corpusJson())).toBe(CORPUS_SHA);
    expect(sha(readFileSync(here('./oracle.testkit.ts')))).toBe(ORACLE_SHA);
  });
  it('is deep-frozen', () => {
    expect(deepFrozen(BENCHMARK_V2_POOL_SEEDS)).toBe(true);
    expect(deepFrozen(BENCHMARK_V2_CONSTRAINTS)).toBe(true);
    expect(deepFrozen(BENCHMARK_V2_PROFILES)).toBe(true);
    expect(deepFrozen(PROBES)).toBe(true);
    expect(deepFrozen(BENCHMARK_V2_METHODOLOGY)).toBe(true);
  });
  it('keeps the oracle independent of the production layout modules', () => {
    const imports = [...readFileSync(here('./oracle.testkit.ts'), 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual(['./fixtures']);
  });
  it('has production-shaped rooms and scenes that parse with the schema', () => {
    for (const seed of BENCHMARK_V2_POOL_SEEDS) {
      expect(RoomDocumentSchema.safeParse(seed.room).success).toBe(true);
      expect(SceneDocumentSchema.safeParse(seed.scene).success).toBe(true);
      for (const item of seed.scene.items) expect(engineProducts.has(item.productId)).toBe(true);
    }
    expect(SCENARIOS_V2.length).toBeGreaterThanOrEqual(10);
    expect(new Set(SCENARIOS_V2.map((s) => s.shape)).size).toBe(SCENARIOS_V2.length);
  });
  it('labels fixture-only appearance tags as fixture metadata and keeps untagged products', () => {
    expect(BENCHMARK_V2_PRODUCTS.some((p) => p.styleTags.length > 0)).toBe(true);
    expect(BENCHMARK_V2_PRODUCTS.some((p) => p.styleTags.length === 0)).toBe(true);
  });
  it('every seed is engine-valid: no hard issue, no unreachable opening, floor fields clean', () => {
    for (const spec of BENCHMARK_V2_POOL_SEEDS) {
      const ids = spec.scene.items.map((i) => i.id);
      const graph = buildRelationGraph({ entities: spec.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), products: engineProducts, baseline: spec.scene, relations: [],
        intent: { mode: 'rearrange', scopeIds: new Set(ids), lockedIds: new Set() } });
      const policy = { locked: new Set<string>(), preserveSatisfiedEdges: true, scopeMode: 'full' as const, scope: new Set(ids), baseline: 'candidate' as const, requireChange: false };
      const ctx = { room: spec.room, products: engineProducts, baseline: spec.scene, completeness: { required: new Set(ids), optional: new Map() } };
      const unreachable = layoutUnreachableOpenings({ room: spec.room, products: engineProducts }, spec.scene);
      const seed = { id: candidateIdOf(spec.scene), origins: ['baseline'], scene: spec.scene, status: 'COMPLETE' as const, payload: null, isBaseline: true as const,
        geometric: { validation: validateScene(spec.room, spec.scene, engineProducts), unreachableOpeningIds: unreachable }, unplaced: [] };
      const key = selectLayout([seed], graph, policy, ctx).winner.objective.key;
      expect({ id: spec.id, hard: key.newHardIssues, unreachable: unreachable.length, invalid: key.invalid, floorSubjects: key.floorSubjects, floorCells: key.floorCells, floorExcessQ: key.floorExcessQ })
        .toEqual({ id: spec.id, hard: 0, unreachable: 0, invalid: 0, floorSubjects: 0, floorCells: 0, floorExcessQ: 0 });
    }
  });
  it('the oracle reproduces the authored geometry labels on the synthetic probes', () => {
    const products = oracleProducts;
    for (const probe of PROBES) {
      const c = evaluateComposition({ room: PROBE_ROOM, poses: probe.poses, products, facts: probe.facts });
      for (const [name, want] of Object.entries(probe.expect) as [string, Status][]) expect({ probe: probe.id, name, status: c.measures.find((m) => m.name === name)?.status }).toEqual({ probe: probe.id, name, status: want });
    }
    const comp = new Map(PROBES.map((p) => [p.id, evaluateComposition({ room: PROBE_ROOM, poses: p.poses, products, facts: p.facts })]));
    for (const pair of PROBE_PAIRS) expect({ pair: pair.id, got: preference(comp.get(pair.a)!, comp.get(pair.b)!) }).toEqual({ pair: pair.id, got: pair.expected });
  });
});
