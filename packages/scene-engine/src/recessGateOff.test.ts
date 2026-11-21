import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { previousSurfaceBindingsOf } from './surfaceBindings';
import { clampSurfaceGuest, surfaceSpot } from './surfacePlacement';
import { validateScene, type ProductDims } from './validation';

/**
 * CV2-09a2 gate-off proof that stays in the repo: with the activation gate off the engine receives the inert
 * resolved triple (0 / false / null) next to populated raw metadata and capability. Over a fixed-seed
 * population of scenes the output must be identical to dims that carry no recess field at all, for
 * `validateScene`, `surfaceSpot` and `clampSurfaceGuest`. The one-off proof against the pre-change `HEAD` engine
 * (20 000 and 77 000 scenes, 0 differences) is recorded in CV2-09a2-validation.md; the digest below pins
 * today's ordinary output so a later edit that changes it has to say so.
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 0, offset: 2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'IN_LEFT' },
    { id: 'win', type: 'WINDOW', wallIndex: 1, offset: 2, width: 1.2, height: 1.2, sillHeight: 0.9 },
  ] as RoomDocument['openings'],
  capturedObjects: [{ id: 'cap', category: 'storage', userCorrected: false, position: { x: 6.5, y: 0, z: 6.5 }, width: 0.8, depth: 0.8, height: 1, rotationY: 0, visible: true }] as RoomDocument['capturedObjects'],
  raisedAreas: [{ id: 'step', x: 5, y: 0, z: 5, width: 2, depth: 2, elevation: 0.15 }] as unknown as RoomDocument['raisedAreas'],
  ceilingAreas: [],
};

const flat = { n: 2, min: [0, 0, 0, 0], max: [0.9, 0.9, 0.9, 0.9] };
const holed = { n: 2, min: [0, 0, null, 0], max: [0.9, 0.9, null, 0.9] };
const uneven = { n: 2, min: [0, 0, 0, 0], max: [0.9, 0.84, 0.9, 0.84] };
const pristine = (): Map<string, ProductDims> =>
  new Map<string, ProductDims>([
    ['counter', { productId: 'counter', width: 2, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true, categorySlug: 'tezgah', heightMap: flat }],
    ['holed', { productId: 'holed', width: 2, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: true, categorySlug: 'tezgah', heightMap: holed }],
    ['uneven', { productId: 'uneven', width: 2, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: true, categorySlug: 'tezgah', heightMap: uneven }],
    ['cabinet', { productId: 'cabinet', width: 1, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: false, categorySlug: 'mutfak-dolabi' }],
    ['vanity', { productId: 'vanity', width: 0.8, depth: 0.5, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true, categorySlug: 'lavabo-dolabi' }],
    ['sink', { productId: 'sink', width: 0.6, depth: 0.4, height: 0.25, anchorType: 'SURFACE' }],
    ['tap', { productId: 'tap', width: 0.1, depth: 0.1, height: 0.2, anchorType: 'SURFACE' }],
    ['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR', categorySlug: 'koltuk' }],
    ['lamp', { productId: 'lamp', width: 0.3, depth: 0.3, height: 1.5, anchorType: 'CEILING', allowedAnchors: ['CEILING'] }],
  ]);
/** Populated raw metadata and capability, but the resolved triple a gate-off API hands out. */
const inert = (): Map<string, ProductDims> =>
  new Map([...pristine()].map(([id, d]) => [id, {
    ...d,
    acceptsRecessed: true,
    recessShape: 'RECTANGLE',
    recessAssetId: `${id}-asset`,
    recessAssetVersion: 3,
    resolvedRecessDepth: 0,
    recessEligible: false,
    recessPlacementReason: null,
  }]));

function rng(seed: number) {
  let s = seed;
  const next = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
  return { next, pick: <T,>(a: T[]) => a[Math.floor(next() * a.length)]! };
}

function scenes(count: number): PlacedItem[][] {
  const { next, pick } = rng(20261027);
  const out: PlacedItem[][] = [];
  for (let n = 0; n < count; n++) {
    const items: PlacedItem[] = [];
    const hosts: string[] = [];
    const make = (id: string, productId: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
      ({ id, productId, variantId: null, assetVersion: 1, anchor, position: { x, y, z }, rotationY: next() * 6.28, origin: 'MANUAL', ...extra });
    const total = 1 + Math.floor(next() * 8);
    for (let i = 0; i < total; i++) {
      const kind = pick(['host', 'guest', 'guest', 'floor', 'wall', 'ceiling']);
      if (kind === 'host') {
        hosts.push(`h${i}`);
        items.push(make(`h${i}`, pick(['counter', 'holed', 'uneven', 'cabinet', 'vanity']), pick(['FLOOR', 'WALL']), 1 + next() * 6, next() * 0.3, 1 + next() * 6, { wallIndex: pick([0, 1, 2, 3]) }));
      } else if (kind === 'guest')
        items.push(make(`g${i}`, pick(['sink', 'tap', 'ghost', 'counter']), 'SURFACE', 1 + next() * 6, next() * 1.2, 1 + next() * 6, { parentItemId: next() < 0.85 ? pick([...hosts, 'nope', 'g0']) : undefined }));
      else if (kind === 'floor') items.push(make(`f${i}`, pick(['sofa', 'sink']), 'FLOOR', 1 + next() * 6, 0, 1 + next() * 6));
      else if (kind === 'wall') items.push(make(`w${i}`, pick(['cabinet', 'counter']), 'WALL', 1 + next() * 6, 0, 1 + next() * 6, { wallIndex: pick([0, 1, 2, 3, 7]) }));
      else items.push(make(`c${i}`, 'lamp', 'CEILING', 1 + next() * 6, 2, 1 + next() * 6));
    }
    if (next() < 0.1 && items.length) items.push({ ...items[0]! });
    for (const it of items)
      if (it.anchor === 'SURFACE' && it.parentItemId) {
        const h = items.find((x) => x.id === it.parentItemId);
        if (h && next() < 0.8)
          Object.assign(it, { position: { x: h.position.x + (next() - 0.5) * 1.2, y: h.position.y + (next() < 0.7 ? 0.9 : next()), z: h.position.z + (next() - 0.5) * 0.3 }, rotationY: h.rotationY });
      }
    out.push(items);
  }
  return out;
}

describe('gate off: populated-but-inert recess metadata changes nothing', () => {
  const population = scenes(300);

  it('validateScene output is byte-identical to dims without any recess field', () => {
    let issueCount = 0;
    for (const items of population) {
      const scene = { ...emptyScene('r'), items };
      const options = { skipWalkway: true, previousSurfaceBindings: previousSurfaceBindingsOf(scene) };
      const expected = validateScene(room, scene, pristine(), options);
      issueCount += expected.issues.length;
      expect(JSON.stringify(validateScene(room, scene, inert(), options))).toBe(JSON.stringify(expected));
    }
    expect(issueCount).toBeGreaterThan(300); // the population really exercises the surface branches
  });

  it('pins the ordinary output of the population (update the digest only when ordinary placement changes on purpose)', () => {
    const hash = createHash('sha256');
    for (const items of population) {
      const scene = { ...emptyScene('r'), items };
      const result = validateScene(room, scene, pristine(), { skipWalkway: true, previousSurfaceBindings: previousSurfaceBindingsOf(scene) });
      hash.update(JSON.stringify(result.issues));
    }
    expect(hash.digest('hex')).toBe(EXPECTED_DIGEST);
  });

  it('surfaceSpot and clampSurfaceGuest give identical results with inert dims', () => {
    const host: PlacedItem = { id: 'host', productId: 'counter', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 4, y: 0.1, z: 4 }, rotationY: 0.4, origin: 'MANUAL' };
    const polygon = room.floorPolygon;
    for (const productId of ['sink', 'tap'])
      for (const x of [-3, 0.2, 0.6, 1.3]) {
        const guest: PlacedItem = { ...host, id: 'g', productId, anchor: 'SURFACE', parentItemId: 'host', position: { x: 4 + x, y: 0, z: 4.1 } };
        const a = pristine(), b = inert();
        expect(surfaceSpot(host, b.get('counter')!, guest, b.get(productId)!, polygon)).toEqual(surfaceSpot(host, a.get('counter')!, guest, a.get(productId)!, polygon));
        expect(clampSurfaceGuest(host, b.get('counter')!, guest, b.get(productId)!, polygon)).toEqual(clampSurfaceGuest(host, a.get('counter')!, guest, a.get(productId)!, polygon));
      }
  });
});

// sha256 of the issues over the population, identical for the pre-change HEAD engine and this one (checked at commit c00a2e1).
// CV2-12b: re-pinned on purpose for the new WARNING codes WALL_ITEM_DETACHED / WALL_TOO_SHORT. With those two codes filtered
// out the digest is still e0b80461...71b6, so nothing else about ordinary placement changed.
// Task 61-H: VERTICAL_BOUNDARY gets `details.reason` and a split message, TOO_TALL_FOR_ROOM is a BLOCK.
// CV3-01a-2: the new BLOCK ITEM_DUPLICATE_ID (the population has ambiguous duplicate ids).
// Merge of main c2d8d123 into 61-H: re-pinned for both. With ITEM_DUPLICATE_ID filtered out the digest is 61-H's
// f0004086...bd67; with the two 61-H codes mapped back to their old form it is CV3's 71844c60...ed, and with both it is
// still 61d7b73c...e142, so nothing else about ordinary placement changed.
const EXPECTED_DIGEST = 'ca49fd301ef58d7e43d8f1d413c1ea96e86cfe5b659955e3191a7dfbc73e1b39';
