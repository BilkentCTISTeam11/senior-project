import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims, SeatingGeneration } from '@keyif/scene-engine';
import { committedCandidateFields, planSeatingGroup, type SeatingPlanArgs, type SeatingRecord } from './seating-group';

/*
 * AI-31 T6 (owner D6): a glare-driven TV wall move commits instead of falling back, only with `designRules.screenGlare`. The generator is
 * stubbed to return the moved winner, so these tests pin the planner's decision, not the geometry.
 */
let stub: ((options: unknown) => SeatingGeneration) | undefined;
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  return { ...real, seatingArchetypesWithReasons: (input: never, options: never) => (stub ? stub(options) : real.seatingArchetypesWithReasons(input, options)) };
});
afterEach(() => { stub = undefined; vi.unstubAllEnvs(); });

const sofa = { id: 'sofa', productId: 'p', position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'AI', variantId: null, assetVersion: 1 } as unknown as PlacedItem;
const args = (): SeatingPlanArgs => ({
  room: {} as never,
  working: { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [sofa] }, products: new Map(), fixtures: new Map(), requests: [],
  requested: 'tv', rearrangeOnly: true, generator: true,
});
const generation = (over: Partial<SeatingGeneration> = {}, metrics: Record<string, number> = { tvWallMoved: 1 }): SeatingGeneration => ({
  candidates: [{ archetype: 'wall', wallIndex: 1, items: [sofa], score: 3, walkwayWidthM: 0.9, costs: { tvWallChange: 1.5 }, moved: true, metrics } as never],
  reasons: ['TV_WALL_MOVED'], rejected: {}, proposals: 5, ...over,
});
const plan = (env: Record<string, string>, gen: SeatingGeneration, extra: Partial<SeatingPlanArgs> = {}) => {
  vi.stubEnv('AI_DESIGN_RULES', ''); vi.stubEnv('AI_DESIGN_RULES_OVERRIDES', '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const seen: unknown[] = [];
  stub = (options) => { seen.push(options); return gen; };
  return { result: planSeatingGroup({ ...args(), ...extra }), seen };
};

describe('AI-31 T6: planSeatingGroup and a glare-driven TV wall move', () => {
  it('with screenGlare active and the T6 marker, TV_WALL_MOVED commits the winner and records the reason', () => {
    const { result, seen } = plan({ AI_DESIGN_RULES: 'active' }, generation());
    expect((seen[0] as { designRules?: unknown }).designRules).toEqual({ screenGlare: true });
    expect(result.committed?.map((i) => i.id)).toEqual(['sofa']);
    expect(result.record).toMatchObject({ outcome: 'COMMITTED', reasons: ['TV_WALL_MOVED_GLARE'], tvWallKept: false, committedIds: ['sofa'] });
    expect(result.record.fallbackReason).toBeUndefined();
    expect(result.record.candidates?.[0]?.metrics.tvWallMoved).toBe(1);
  });

  it('without the marker the move still falls back', () => {
    const { result } = plan({ AI_DESIGN_RULES: 'active' }, generation({}, {}));
    expect(result.committed).toBeUndefined();
    expect(result.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'TV_WALL_MOVED', reasons: ['TV_WALL_MOVED'] });
  });

  it('another reason beside TV_WALL_MOVED still falls back', () => {
    const { result } = plan({ AI_DESIGN_RULES: 'active' }, generation({ reasons: ['TV_WALL_MOVED', 'NEEDS_SECOND_ZONE'] }));
    expect(result.committed).toBeUndefined();
    expect(result.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'TV_WALL_MOVED' });
  });

  it('with the option off (unset, off, shadow, screenGlare overridden off) TV_WALL_MOVED falls back exactly as today', () => {
    const offs: Record<string, string>[] = [{}, { AI_DESIGN_RULES: 'off' }, { AI_DESIGN_RULES: 'shadow' }, { AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: 'tv.screenGlare:shadow' }];
    for (const env of offs) {
      const { result, seen } = plan(env, generation());
      expect(result.committed, JSON.stringify(env)).toBeUndefined();
      expect(result.record, JSON.stringify(env)).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'TV_WALL_MOVED', reasons: ['TV_WALL_MOVED'] });
      expect(JSON.stringify((seen[0] as { designRules?: unknown }).designRules ?? { screenGlare: false })).toBe('{"screenGlare":false}');
    }
  });

  it('a plain winner (no reasons) is committed with no reason, option on or off', () => {
    for (const env of [{}, { AI_DESIGN_RULES: 'active' }] as Record<string, string>[]) {
      const { result } = plan(env, generation({ reasons: [] }, {}));
      expect(result.record).toMatchObject({ outcome: 'COMMITTED', reasons: [] });
    }
  });
});

describe('AI-31 T7: a mixed room (the dining group is the second zone)', () => {
  const both = generation({ reasons: ['TV_WALL_MOVED', 'NEEDS_SECOND_ZONE'] });
  it('mixed ignores NEEDS_SECOND_ZONE: the glare move beside it commits', () => {
    const { result } = plan({ AI_DESIGN_RULES: 'active' }, both, { mixed: true });
    expect(result.record).toMatchObject({ outcome: 'COMMITTED', reasons: ['TV_WALL_MOVED_GLARE'], tvWallKept: false });
  });
  it('mixed without the glare marker still falls back with TV_WALL_MOVED, and NEEDS_SECOND_ZONE alone commits', () => {
    expect(plan({ AI_DESIGN_RULES: 'active' }, generation({ reasons: ['TV_WALL_MOVED', 'NEEDS_SECOND_ZONE'] }, {}), { mixed: true }).result.record)
      .toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'TV_WALL_MOVED', reasons: ['TV_WALL_MOVED'] });
    expect(plan({}, generation({ reasons: ['NEEDS_SECOND_ZONE'] }, {}), { mixed: true }).result.record).toMatchObject({ outcome: 'COMMITTED', reasons: [] });
  });
  it('without the flag NEEDS_SECOND_ZONE stays a fallback (single-group behaviour unchanged)', () => {
    expect(plan({}, generation({ reasons: ['NEEDS_SECOND_ZONE'] }, {})).result.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'NEEDS_SECOND_ZONE' });
  });
});

describe('AI-31 T6: a forced TV wall move still falls back (real generator, no stub)', () => {
  /** Windowless living room, the TV wall taken by a fixed cabinet: no candidate on the current wall, so the TV is forced to another one. */
  const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../../../packages/scene-engine/src/layout/__fixtures__/ai-rearrange-living.json'), 'utf8'));
  function forced(): SeatingPlanArgs {
    const scene = SceneDocumentSchema.parse(fixture.scene), room = RoomDocumentSchema.parse(fixture.room);
    const cabinet = { id: 'cabinet', productId: 'cabinet', position: { x: 3.15, y: 0, z: 0.4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 } as unknown as PlacedItem;
    const products = new Map<string, ProductDims>((fixture.products as ProductDims[]).map((d) => [d.productId, d]));
    products.set('cabinet', { productId: 'cabinet', categorySlug: 'dolap', width: 3.3, depth: 0.8, height: 1.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as unknown as ProductDims);
    return {
      room: { ...room, openings: room.openings.filter((o) => o.type === 'DOOR') }, working: { ...scene, items: [...scene.items, cabinet] }, products, fixtures: new Map(),
      requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
      requested: 'auto', rearrangeOnly: true, generator: true,
    };
  }
  it.each([['unset', {}], ['shadow', { AI_DESIGN_RULES: 'shadow' }], ['active', { AI_DESIGN_RULES: 'active' }]])('AI_DESIGN_RULES %s: FALLBACK with TV_WALL_MOVED', (_n, env) => {
    vi.stubEnv('AI_DESIGN_RULES', '');
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const plan = planSeatingGroup(forced());
    expect(plan.committed).toBeUndefined();
    expect(plan.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'TV_WALL_MOVED', reasons: ['TV_WALL_MOVED'] });
  });
});

describe('AI-31 T6: the record follows the candidate that is actually committed', () => {
  const trace = (moved: boolean, metrics: Record<string, number> = {}) => ({ rank: 0, archetype: 'a', wallIndex: 0, score: 1, walkwayWidthM: 0.9, moved, costs: {}, metrics });
  const record = (over: Partial<SeatingRecord> = {}): SeatingRecord => ({
    flag: true, requested: 'tv', intent: 'tv', outcome: 'COMMITTED', reasons: ['TV_WALL_MOVED_GLARE'], tvWallKept: false, committedIds: ['sofa'],
    candidates: [trace(true, { tvWallMoved: 1 }), trace(false), trace(true, { tvWallMoved: 1 })], ...over });
  it('rank 1 keeps what the planner wrote', () => {
    expect(committedCandidateFields(record(), 1, ['sofa', 'tv'])).toEqual({ tvWallKept: false, reasons: ['TV_WALL_MOVED_GLARE'], committedIds: ['sofa', 'tv'] });
  });
  it('rank 2 (the first rest-solve failed) is a candidate that kept the wall: no glare reason, tvWallKept true', () => {
    expect(committedCandidateFields(record(), 2, ['tv', 'sofa'])).toEqual({ tvWallKept: true, reasons: [], committedIds: ['sofa', 'tv'] });
  });
  it('rank 3 moved the TV by glare again: the reason and tvWallKept false follow it', () => {
    expect(committedCandidateFields(record({ reasons: [], tvWallKept: true }), 3, ['sofa'])).toMatchObject({ tvWallKept: false, reasons: ['TV_WALL_MOVED_GLARE'] });
  });
  it('keeping the input layout (rank 0) is tvWallKept true without the glare reason', () => {
    expect(committedCandidateFields(record(), 0, ['sofa'])).toEqual({ tvWallKept: true, reasons: [], committedIds: ['sofa'] });
  });
  it('a rank outside the traced candidates leaves the planner fields alone', () => {
    expect(committedCandidateFields(record(), 4, ['sofa'])).toMatchObject({ tvWallKept: false, reasons: ['TV_WALL_MOVED_GLARE'] });
  });
});
