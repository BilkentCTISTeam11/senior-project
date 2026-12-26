import { emptyScene, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { designHasContent, MERGE_CAPS, mergeRefusalException, mergeTooLarge, openingIdMapWithMovedStructureOpenings, planMergeConnections, type MergeConnectionRow } from './merge.rules';

const A = 'space-a';
const B = 'space-b';
const X = 'space-x';
let n = 0;
const row = (extra: Partial<MergeConnectionRow>): MergeConnectionRow => ({
  id: `c${++n}`,
  kind: 'DOOR',
  spaceAId: B,
  spaceBId: X,
  openingAId: null,
  openingBId: null,
  stale: false,
  source: 'CAPTURE',
  ...extra,
});
const map = (entries: [string, string][] = []) => new Map(entries);

describe('designHasContent', () => {
  const scene = emptyScene('room');
  it('an empty design (what the phone editor creates on open) is not content', () => {
    expect(designHasContent(scene)).toBe(false);
  });
  it('one placed item is content', () => {
    const item = { id: 'i1', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' };
    const withItem = { ...scene, items: [item] };
    expect(SceneDocumentSchema.safeParse(withItem).success).toBe(true);
    expect(designHasContent(withItem)).toBe(true);
  });
  it('a wall finish alone is content (owner 2026-11-15: items, wall finishes and the like block); so is another floor', () => {
    const painted = { ...scene, walls: [{ wallIndex: 0, material: { key: 'wall/paint-blue' } }] };
    expect(SceneDocumentSchema.safeParse(painted).success).toBe(true);
    expect(designHasContent(painted)).toBe(true);
    expect(designHasContent({ ...scene, floor: { key: 'floor/tile-grey' } })).toBe(true);
    expect(designHasContent({ ...scene, lighting: { preset: 'WARM_EVENING' } })).toBe(false);
  });
  it('a design zone (WALL_ZONE / WALL_OPENING name a wall id the union may retire) is content', () => {
    const wallZone = { id: 'dz1', kind: 'WALL_ZONE', wallId: 'w_0', from: 0, to: 1, finish: { key: 'wall/paint-blue' } };
    const withZone = { ...scene, designZones: [wallZone] };
    expect(SceneDocumentSchema.safeParse(withZone).success).toBe(true);
    expect(designHasContent(withZone)).toBe(true);
    expect(designHasContent({ ...scene, designZones: [{ id: 'dz2', kind: 'SOMETHING_NEW' }] })).toBe(true);
    expect(designHasContent({ ...scene, designZones: [] })).toBe(false);
    // PRO-V2-12: a design with only electrical points is a design with content.
    const electrical = { points: [{ id: 'p', kind: 'SOCKET', on: { wallId: 'w' }, along: 1, height: 0.4 }], controls: [] };
    expect(designHasContent({ ...scene, electrical })).toBe(true);
    expect(designHasContent({ ...scene, electrical: { points: [], controls: [], notLights: ['item:a'] } })).toBe(true);
    expect(designHasContent({ ...scene, electrical: { points: [], controls: [], notLights: [] } })).toBe(false);
  });
  it('a scene that does not parse blocks (it may hold anything)', () => {
    expect(designHasContent({ broken: true })).toBe(true);
    expect(designHasContent(null)).toBe(true);
  });
  it('accepts a stored JSON scene as well as a parsed one', () => {
    expect(designHasContent(JSON.parse(JSON.stringify(scene)))).toBe(false);
  });
});

describe('planMergeConnections', () => {
  it('deletes a connection between A and B, either way round, whatever its kind', () => {
    const plan = planMergeConnections([row({ spaceAId: A, spaceBId: B }), row({ spaceAId: B, spaceBId: A, kind: 'OPENING' }), row({ kind: 'STAIR', spaceAId: A, spaceBId: B })], A, B, map());
    expect(plan.deletes).toHaveLength(3);
    expect(plan).toMatchObject({ removed: 3, repointed: 0, stale: 0, updates: [] });
  });

  it('leaves rows that do not touch B alone', () => {
    const plan = planMergeConnections([row({ spaceAId: A, spaceBId: X, openingAId: 'oa', openingBId: 'ox' })], A, B, map());
    expect(plan).toMatchObject({ deletes: [], updates: [], removed: 0, repointed: 0 });
  });

  it('re-points B to A on either side, remaps the opening and marks the row USER', () => {
    const asA = row({ spaceAId: B, spaceBId: X, openingAId: 'b-door', openingBId: 'x-door' });
    const asB = row({ spaceAId: X, spaceBId: B, openingAId: 'x-win', openingBId: 'b-win', kind: 'OPENING' });
    const plan = planMergeConnections([asA, asB], A, B, map([['b-door', 'new-door'], ['b-win', 'a-win']]));
    expect(plan.deletes).toEqual([]);
    expect(plan.updates).toEqual([
      { id: asA.id, data: { spaceAId: A, openingAId: 'new-door' } },
      { id: asB.id, data: { spaceBId: A, openingBId: 'a-win' } },
    ]);
    expect(plan).toMatchObject({ repointed: 2, stale: 0, removed: 0 });
  });

  it('keeps a row whose B opening was dropped, clears the opening and marks it stale', () => {
    const r = row({ spaceAId: B, spaceBId: X, openingAId: 'gone', openingBId: 'x-door' });
    const plan = planMergeConnections([r], A, B, map());
    expect(plan.updates).toEqual([{ id: r.id, data: { spaceAId: A, openingAId: null, stale: true } }]);
    expect(plan).toMatchObject({ repointed: 1, stale: 1, removed: 0 });
  });

  it('keeps a row to outside (no space B) the same way', () => {
    const r = row({ spaceAId: B, spaceBId: null, openingAId: 'entrance' });
    const plan = planMergeConnections([r], A, B, map([['entrance', 'new-entrance']]));
    expect(plan.updates).toEqual([{ id: r.id, data: { spaceAId: A, openingAId: 'new-entrance' } }]);
  });

  it('deletes a re-pointed row whose (A, opening) pair is already used, on either side of an existing row', () => {
    const existingA = row({ spaceAId: A, spaceBId: X, openingAId: 'a-door', openingBId: 'x1' });
    const existingB = row({ spaceAId: X, spaceBId: A, openingAId: 'x2', openingBId: 'a-win' });
    const dupA = row({ spaceAId: B, spaceBId: X, openingAId: 'b-door', openingBId: 'x3' });
    const dupB = row({ spaceAId: B, spaceBId: X, openingAId: 'b-win', openingBId: 'x4', kind: 'OPENING' });
    const plan = planMergeConnections([existingA, existingB, dupA, dupB], A, B, map([['b-door', 'a-door'], ['b-win', 'a-win']]));
    expect(plan.deletes.sort()).toEqual([dupA.id, dupB.id].sort());
    expect(plan).toMatchObject({ removed: 2, repointed: 0, updates: [] });
  });

  it('two B openings that map to the same A opening claim it once: the second row is deleted', () => {
    const first = row({ spaceAId: B, spaceBId: X, openingAId: 'b1', openingBId: 'x1' });
    const second = row({ spaceAId: B, spaceBId: 'y', openingAId: 'b2', openingBId: 'y1' });
    const plan = planMergeConnections([first, second], A, B, map([['b1', 'a1'], ['b2', 'a1']]));
    expect(plan.updates.map((u) => u.id)).toEqual([first.id]);
    expect(plan.deletes).toEqual([second.id]);
  });

  it('drops a DOOR or OPENING re-pointed without any opening when A already has one of that kind to the same space', () => {
    const existing = row({ spaceAId: A, spaceBId: X, openingAId: 'a-door', openingBId: 'x-door' });
    const dup = row({ spaceAId: B, spaceBId: X, openingAId: null, openingBId: null });
    const otherKind = row({ spaceAId: B, spaceBId: X, openingAId: null, openingBId: null, kind: 'OPENING' });
    const withRealOpening = row({ spaceAId: B, spaceBId: X, openingAId: null, openingBId: 'x-other' });
    const plan = planMergeConnections([existing, dup, otherKind, withRealOpening], A, B, map());
    expect(plan.deletes).toEqual([dup.id]);
    expect(plan.updates.map((u) => u.id)).toEqual([otherKind.id, withRealOpening.id]);
  });

  it('a duplicate is judged after the remap: a row that loses its opening counts as one without', () => {
    const existing = row({ spaceAId: A, spaceBId: null, openingAId: 'a-entrance' });
    const lost = row({ spaceAId: B, spaceBId: null, openingAId: 'gone' });
    const plan = planMergeConnections([existing, lost], A, B, map());
    expect(plan.deletes).toEqual([lost.id]);
  });

  it('never drops a STAIR, also not a second one between the same two spaces', () => {
    const existing = row({ kind: 'STAIR', spaceAId: A, spaceBId: X });
    const s1 = row({ kind: 'STAIR', spaceAId: B, spaceBId: X });
    const s2 = row({ kind: 'STAIR', spaceAId: X, spaceBId: B });
    const plan = planMergeConnections([existing, s1, s2], A, B, map());
    expect(plan.deletes).toEqual([]);
    expect(plan.updates).toEqual([
      { id: s1.id, data: { spaceAId: A } },
      { id: s2.id, data: { spaceBId: A } },
    ]);
  });

  it('says whether B was the lower space of a stair that stays (a stair to A does not count)', () => {
    expect(planMergeConnections([row({ kind: 'STAIR', spaceAId: B, spaceBId: X })], A, B, map()).bLowerStair).toBe(true);
    expect(planMergeConnections([row({ kind: 'STAIR', spaceAId: X, spaceBId: B })], A, B, map()).bLowerStair).toBe(false);
    expect(planMergeConnections([row({ kind: 'STAIR', spaceAId: B, spaceBId: A })], A, B, map()).bLowerStair).toBe(false);
  });
});

describe('mergeRefusalException', () => {
  const body = (e: { getResponse: () => unknown }) => e.getResponse() as { code: string; message: string; details: Record<string, unknown> };
  it.each([
    ['MERGE_NOT_NESTED', 422],
    ['MERGE_FLOOR_MISMATCH', 422],
    ['MERGE_KIND_MISMATCH', 422],
    ['MERGE_HAS_AREAS', 422],
    ['MERGE_TOO_LARGE', 422],
    ['MERGE_NOT_ONE_PIECE', 422],
  ] as const)('%s is a %i with its details', (code, status) => {
    const e = mergeRefusalException(code, { share: 0.4 });
    expect(e.getStatus()).toBe(status);
    expect(body(e)).toMatchObject({ code, message: expect.any(String), details: { share: 0.4 } });
  });
  it('ROOM_HAS_DESIGN is a 409 naming the room, with the number of designs that have content', () => {
    const e = mergeRefusalException('ROOM_HAS_DESIGN', { roomId: 'r1', name: 'Stairs' }, new Map([['r1', 2]]));
    expect(e.getStatus()).toBe(409);
    expect(body(e)).toMatchObject({ code: 'ROOM_HAS_DESIGN', details: { roomId: 'r1', name: 'Stairs', count: 2 } });
    expect(body(e).message).toContain('Stairs');
  });
});

describe('openingIdMapWithMovedStructureOpenings (review 2 item 5)', () => {
  const so = (id: string) => ({ id, structureId: 's', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const });
  it('adds an identity entry for each B interior-wall opening that is in the merged document and was not A\'s, so its connection is not marked stale', () => {
    const base = new Map([['b-door', 'new-door']]);
    const out = openingIdMapWithMovedStructureOpenings(base, { structureOpenings: [so('so1'), so('so-dropped'), so('so-clash')] }, { structureOpenings: [so('so-clash')] }, { structureOpenings: [so('so-clash'), so('so1')] });
    expect([...out.entries()]).toEqual([['b-door', 'new-door'], ['so1', 'so1']]);
    expect([...base.entries()]).toEqual([['b-door', 'new-door']]);
  });
  it('a connection through such an opening is re-pointed with its opening kept, not cleared', () => {
    const r = row({ spaceAId: B, spaceBId: X, openingAId: 'so1', openingBId: 'x-door' });
    const idMap = openingIdMapWithMovedStructureOpenings(map(), { structureOpenings: [so('so1')] }, {}, { structureOpenings: [so('so1')] });
    const plan = planMergeConnections([r], A, B, idMap);
    expect(plan.updates).toEqual([{ id: r.id, data: { spaceAId: A, openingAId: 'so1' } }]);
    expect(plan).toMatchObject({ stale: 0, repointed: 1 });
  });
  it('without it (the old behaviour) the same row is stale: only a DROPPED opening may be', () => {
    const r = row({ spaceAId: B, spaceBId: X, openingAId: 'so-dropped', openingBId: 'x-door' });
    const idMap = openingIdMapWithMovedStructureOpenings(map(), { structureOpenings: [so('so-dropped')] }, {}, {});
    expect(planMergeConnections([r], A, B, idMap)).toMatchObject({ stale: 1 });
  });
});

describe('mergeTooLarge (review 2 A4)', () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `o${i}` }));
  const doc = (o: { openings?: number; structureOpenings?: number; structures?: number; objects?: number }) =>
    ({ openings: list(o.openings ?? 0), structureOpenings: list(o.structureOpenings ?? 0), structures: list(o.structures ?? 0), capturedObjects: list(o.objects ?? 0) }) as never;
  it('the caps are the DTOs\': 20 openings, 20 interior-wall openings, 20 interior walls, 150 captured objects', () => {
    expect(MERGE_CAPS).toEqual({ openings: 20, structureOpenings: 20, structures: 20, capturedObjects: 150 });
  });
  it('is null at the caps and when nothing grew past them', () => {
    expect(mergeTooLarge(doc({ openings: 19 }), doc({ openings: 20, structureOpenings: 20, structures: 20, objects: 150 }))).toBeNull();
    // a legacy room that is over a cap already is not refused for a list the merge did not grow
    expect(mergeTooLarge(doc({ openings: 25 }), doc({ openings: 25, objects: 3 }))).toBeNull();
  });
  it('refuses a list that grew past its cap and names every count and cap', () => {
    expect(mergeTooLarge(doc({ openings: 20 }), doc({ openings: 21, structureOpenings: 2 }))).toEqual({
      openings: 21, structureOpenings: 2, structures: 0, objects: 0, maxOpenings: 20, maxStructureOpenings: 20, maxStructures: 20, maxObjects: 150, over: ['openings'],
    });
    expect(mergeTooLarge(doc({ objects: 149 }), doc({ objects: 151 }))).toMatchObject({ over: ['objects'], objects: 151 });
    expect(mergeTooLarge(doc({ structureOpenings: 19 }), doc({ structureOpenings: 21, structures: 21 }))).toMatchObject({ over: ['structureOpenings', 'structures'] });
  });
});
