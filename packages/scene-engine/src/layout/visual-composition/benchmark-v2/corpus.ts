// S4.4 held-out benchmark v2 (frozen). Production-shaped RoomDocument / SceneDocument fixtures, authored products with FIXTURE-ONLY appearance tags,
// engine-valid seeds, constraint fixtures, profiles and synthetic probes. Imports only the schema package and the benchmark's own files.
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { PRODUCTS_V2, SCENARIOS_V2, type FixtureProduct, type ScenarioFacts } from './fixtures';
import { SEEDS_V2 } from './seeds';
import type { OConstraint, OProfile } from './oracle.testkit';

export const BENCHMARK_V2_ID = 'renoda-s4-4-held-out-v2';
export const SCENE_ROOM_ID = '00000000-0000-4000-8000-000000000045';

export function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value as object)) freeze(v); }
  return value;
}

/** Appearance tags exist only on these authored products. They are FIXTURE METADATA, not catalogue data, and say nothing about the real catalogue. */
export const FIXTURE_METADATA_NOTICE = 'materials, colours and styleTags on fixture products are authored for this benchmark; they are not catalogue data.';
export const BENCHMARK_V2_PRODUCTS: readonly FixtureProduct[] = PRODUCTS_V2;

export interface PoolSeedSpec {
  readonly id: string;
  readonly scenarioId: string;
  readonly recipeId: string;
  readonly facts: ScenarioFacts;
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly baseRevisionId: string;
}
const buildScene = (scenarioId: string, recipeId: string): SceneDocument => SceneDocumentSchema.parse({
  ...emptyScene(SCENE_ROOM_ID),
  items: SEEDS_V2[scenarioId]![recipeId]!.map(([id, productId, x, z, rotationY]) => ({
    id, productId, anchor: 'FLOOR', assetVersion: 1, variantId: null, position: { x, y: 0, z }, rotationY, origin: 'MANUAL' })),
});

export const BENCHMARK_V2_POOL_SEEDS: readonly PoolSeedSpec[] = freeze(SCENARIOS_V2.flatMap((facts) => {
  const room = RoomDocumentSchema.parse(facts.room);
  return facts.seedRecipes.map((recipe): PoolSeedSpec => ({ id: `${facts.id}/${recipe.id}`, scenarioId: facts.id, recipeId: recipe.id, facts, room,
    scene: buildScene(facts.id, recipe.id), baseRevisionId: `rev:${facts.id}/${recipe.id}` }));
}));

// ---- constraint fixtures (authored by a fixed rule, not tuned on pool results) ---------------------------------------------------
const doorStrip = (room: RoomDocument): (readonly (readonly [number, number])[])[] => room.openings.filter((o) => o.type === 'DOOR').map((o) => {
  const a = room.floorPolygon[o.wallIndex]!, b = room.floorPolygon[(o.wallIndex + 1) % room.floorPolygon.length]!;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: [number, number] = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  let n: [number, number] = [-t[1], t[0]];
  const c: [number, number] = [a[0] + t[0] * (o.offset + o.width / 2), a[1] + t[1] * (o.offset + o.width / 2)];
  const probe: [number, number] = [c[0] + n[0] * 0.3, c[1] + n[1] * 0.3];
  const poly = room.floorPolygon; let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if ((zi > probe[1]) !== (zj > probe[1]) && probe[0] < (xj - xi) * (probe[1] - zi) / (zj - zi) + xi) inside = !inside;
  }
  if (!inside) n = [-n[0], -n[1]];
  const p0: [number, number] = [c[0] - t[0] * o.width / 2, c[1] - t[1] * o.width / 2], p1: [number, number] = [c[0] + t[0] * o.width / 2, c[1] + t[1] * o.width / 2];
  return [p0, p1, [p1[0] + n[0] * 1.0, p1[1] + n[1] * 1.0], [p0[0] + n[0] * 1.0, p0[1] + n[1] * 1.0]] as const;
});

export type ConstraintKind = 'free' | 'scoped' | 'single' | 'frozen';
export interface ConstraintFixture extends OConstraint { readonly poolId: string; readonly kind: ConstraintKind }
const slugOf = new Map(PRODUCTS_V2.map((p) => [p.productId, p.categorySlug]));
export const BENCHMARK_V2_CONSTRAINTS: readonly ConstraintFixture[] = freeze(BENCHMARK_V2_POOL_SEEDS.flatMap((seed): ConstraintFixture[] => {
  const ids = seed.scene.items.map((i) => i.id);
  const seatsAndGroup = ids.filter((id) => { const slug = slugOf.get(seed.scene.items.find((i) => i.id === id)!.productId)!;
    return seed.facts.seatIds.includes(id) || ['sehpa', 'hali', 'lambader', 'komodin'].includes(slug) || (seed.facts.seatIds.length === 0 && ['yatak', 'komodin'].includes(slug)); });
  const carried = ids.includes('rug') && ids.includes('coffee') ? [{ parent: 'rug', child: 'coffee' }] : [];
  const make = (kind: ConstraintKind, scope: string[], width: number): ConstraintFixture => ({
    id: `${seed.id}#${kind}`, poolId: seed.id, kind, baseRevisionId: seed.baseRevisionId,
    protectedObjectIds: ids.filter((id) => !scope.includes(id)), protectedRegions: kind === 'free' ? [] : doorStrip(seed.room),
    movementScopeIds: scope, mandatoryIds: ids, requiredCirculationWidth: width, carried });
  return [make('free', ids, 0.6), make('scoped', seatsAndGroup.length ? seatsAndGroup : ids.slice(0, 2), 0.7),
    make('single', [seed.facts.seatIds[0] ?? ids[0]!], 0.8), make('frozen', [], 0.6)];
}));

// ---- personalization profiles (the author's own representation, see methodology.md) --------------------------------------------
export const BENCHMARK_V2_PROFILES: readonly OProfile[] = freeze([
  { id: 'unspecified' },
  { id: 'conversation-open', orientation: { value: 'conversation', source: 'explicit' }, circulation: { value: 'open', source: 'explicit' } },
  { id: 'tv-compact', orientation: { value: 'tv', source: 'explicit' }, circulation: { value: 'compact', source: 'explicit' } },
  { id: 'work-asymmetric', purpose: { value: 'work', source: 'explicit' }, symmetry: { value: 'asymmetric', source: 'explicit' }, circulation: { value: 'open', source: 'inferred' } },
  { id: 'guest-symmetric-oak', purpose: { value: 'guest', source: 'explicit' }, symmetry: { value: 'symmetric', source: 'explicit' },
    style: { materials: ['oak'], styleTags: [], tags: true, source: 'explicit' } },
  { id: 'style-oak-tags', style: { materials: ['oak'], styleTags: ['modern'], tags: true, source: 'explicit' } },
  { id: 'style-oak-no-tags', style: { materials: ['oak'], styleTags: ['modern'], tags: false, source: 'explicit' } },
  { id: 'conflict-explicit-conversation-inferred-tv', orientation: { value: 'conversation', source: 'explicit' }, symmetry: { value: 'symmetric', source: 'inferred' },
    overridden: [{ axis: 'orientation', inferred: 'tv' }, { axis: 'symmetry', inferred: 'asymmetric' }] },
]);

export const BENCHMARK_V2_METHODOLOGY = freeze({
  selection: 'Gates in priority order (safety, intent/protected, functional, aesthetics). A candidate failing a gate is never credited. Acceptable = gates pass and zero composition issues. Preference: pairwise on total excess with tie band 0.05, compared only among gate-passing candidates inside the near-tie band.',
  improvement: 'B improves on A when B picks a gate-passing, near-tie candidate strictly preferred to A\'s pick under the tie band and is not worse on any gate.',
  personalization: 'Expected set = near-tie gate-passing candidates whose profile utility is within 0.05 of the maximum. If the utility is null or the spread is within 0.05, no change is expected and a change counts as an error. A candidate with higher utility that fails a gate or is outside the near-tie band is a must-not-override control.',
  alternatives: 'Eligible = all ten checks pass. Alternatives are eligible candidates strictly preferred to the baseline, one per near-duplicate cluster, at most 3, ordered by excess.',
  nearDuplicate: 'every item within 0.30 m and 15 degrees (single-linkage clusters).',
});
export { SCENARIOS_V2 };
