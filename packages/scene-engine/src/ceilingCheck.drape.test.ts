/** 66-E E5: save and reload of draped and folded bedding (`reseatSurfaceGuests` = `resupportGuests`, `adaptForLoad`), spec §5a.4 and test 10. */
import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { adaptForLoad, reseatSurfaceGuests, resupportGuests } from './ceilingCheck';
import { beddingSpot } from './bedding';
import { relevelUnderZoneChange } from './designZoneEdit';
import { carryGuests } from './surfacePlacement';
import { type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const LEAVES = ['yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye'];
const DOWN = 0.0966;
const bedOf = (id: string, height: number): ProductDims => ({ productId: id, width: 1.65, depth: 2.04, height, anchorType: 'FLOOR', categorySlug: 'yatak', softHostGuests: LEAVES, softHostSeatFraction: 0.45 });
const duvet: ProductDims = {
  productId: 'duvet', width: 2.029, depth: 1.6275, height: 0.226, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim',
  drape: { version: 4, side: 0.202, foot: 0.167, down: DOWN, refW: 1.6, refL: 2.0 },
  fold: { width: 1.1, depth: 0.6, height: 0.2 },
};
const dims = new Map<string, ProductDims>([
  ['bed', bedOf('bed', 0.46)],
  ['lowbed', bedOf('lowbed', 0.31)],
  ['duvet', duvet],
  ['pillow', { productId: 'pillow', width: 0.7, depth: 0.5, height: 0.13, anchorType: 'SURFACE', categorySlug: 'yastik' }],
  ['throw', { productId: 'throw', width: 0.65, depth: 0.45, height: 0.05, anchorType: 'SURFACE', categorySlug: 'battaniye' }],
  ['flat', { productId: 'flat', width: 1.65, depth: 1.32, height: 0.05, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim' }],
]);
const SEAT = 0.9 * 0.46;
const LOW_SEAT = 0.9 * 0.31;
const mk = (id: string, productId: string, x: number, y: number, z: number, parentItemId?: string, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: dims.get(productId)!.anchorType, origin: 'MANUAL', ...(parentItemId ? { parentItemId } : {}), ...extra }) as PlacedItem;
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
const yOf = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position.y;
const bed = mk('bed', 'bed', 3, 0, 3);
const spotOf = (host: PlacedItem, hostId: string) =>
  beddingSpot(host, dims.get(hostId)!, mk('duvet', 'duvet', 0, 0, 0, host.id), duvet, room.floorPolygon)!.position;
const spot = spotOf(bed, 'bed');
const stack = (duvetY: number): PlacedItem[] => [
  bed,
  mk('duvet', 'duvet', spot.x, duvetY, spot.z, 'bed'),
  mk('throw', 'throw', spot.x, duvetY + DOWN + 0.226 - DOWN, spot.z, 'bed'),
  mk('pillow', 'pillow', 3, SEAT, 2.25, 'bed'),
];

describe('reload of a draped duvet (66-E E5, test 10)', () => {
  it('the entry point has both names', () => expect(reseatSurfaceGuests).toBe(resupportGuests));

  it('a saved draped duvet with a throw over it and a pillow beside it comes back as the same object', () => {
    const s = scene(stack(SEAT - DOWN));
    expect(yOf(s, 'throw')).toBeCloseTo(SEAT + 0.226 - DOWN, 9);
    expect(resupportGuests(room, s, dims)).toBe(s);
  });

  it('a throw saved too low sinks back onto the duvet top and the duvet and pillow stay', () => {
    const good = scene(stack(SEAT - DOWN));
    const bad = scene(good.items.map((i) => (i.id === 'throw' ? { ...i, position: { ...i.position, y: SEAT } } : i)));
    const out = resupportGuests(room, bad, dims);
    expect(yOf(out, 'throw')).toBeCloseTo(SEAT + 0.226 - DOWN, 6); // duvet top, past the seat range by the D1 allowance
    expect(yOf(out, 'duvet')).toBeCloseTo(SEAT - DOWN, 9);
    expect(yOf(out, 'pillow')).toBe(SEAT);
  });

  it('a bed replaced by one with another seat height re-sinks the duvet and the throw over it', () => {
    const s = scene(stack(SEAT - DOWN).map((i) => (i.id === 'bed' ? { ...i, productId: 'lowbed' } : i)));
    const out = resupportGuests(room, s, dims);
    expect(yOf(out, 'duvet')).toBeCloseTo(LOW_SEAT - DOWN, 6);
    expect(yOf(out, 'throw')).toBeCloseTo(LOW_SEAT + 0.226 - DOWN, 6);
    expect(yOf(out, 'pillow')).toBeCloseTo(LOW_SEAT, 6);
  });

  it('a duvet saved at y = seat is moved to seat - down (decision: the rest plane is derived, as for flat guests)', () => {
    const out = resupportGuests(room, scene(stack(SEAT)), dims);
    expect(yOf(out, 'duvet')).toBeCloseTo(SEAT - DOWN, 6);
  });

  it('a folded duvet rests at the seat and lifts a throw over it by its folded height', () => {
    const items = [bed, mk('duvet', 'duvet', 3, SEAT - DOWN, 3.7, 'bed', { fold: true }), mk('throw', 'throw', 3, 0.1, 3.7, 'bed')];
    const out = resupportGuests(room, scene(items), dims);
    expect(yOf(out, 'duvet')).toBeCloseTo(SEAT, 6);
    expect(out.items.find((i) => i.id === 'duvet')!.fold).toBe(true);
    expect(yOf(out, 'throw')).toBeCloseTo(SEAT + 0.2, 6);
  });
});

describe('fold the product cannot show is stripped on load (R10-F9)', () => {
  it('on a product without fold metadata, on a pillow, and for a pinned older assetVersion; fold false stays', () => {
    const items = [
      bed,
      mk('flat', 'flat', 3, SEAT, 3.34, 'bed', { fold: true }),
      mk('pillow', 'pillow', 3, SEAT, 2.25, 'bed', { fold: true }),
      mk('duvet', 'duvet', spot.x, SEAT - DOWN, spot.z, 'bed', { fold: false }),
    ];
    const out = resupportGuests(room, scene(items), dims);
    expect('fold' in out.items.find((i) => i.id === 'flat')!).toBe(false);
    expect('fold' in out.items.find((i) => i.id === 'pillow')!).toBe(false);
    expect(out.items.find((i) => i.id === 'duvet')!.fold).toBe(false);
    const pinned = new Map(dims);
    pinned.set('duvet', { ...duvet, recessAssetVersion: 2 } as ProductDims);
    const old = scene([bed, mk('duvet', 'duvet', 3, SEAT, 3.7, 'bed', { fold: true, assetVersion: 1 })]);
    expect('fold' in resupportGuests(room, old, pinned).items[1]!).toBe(false);
  });

  it('stripInvalidFold cases one by one: fold false kept, fold true kept on a foldable duvet, stripped on a pillow and on a non-fold product', () => {
    const kept = (extra: Partial<PlacedItem>, id: string, productId: string) => resupportGuests(room, scene([bed, mk(id, productId, spot.x, SEAT - DOWN, spot.z, 'bed', extra)]), dims).items.find((i) => i.id === id)!;
    expect(kept({ fold: false }, 'duvet', 'duvet').fold).toBe(false);
    expect(kept({ fold: true }, 'duvet', 'duvet').fold).toBe(true);
    expect('fold' in kept({ fold: true }, 'pillow', 'pillow')).toBe(false);
    expect('fold' in kept({ fold: true }, 'flat', 'flat')).toBe(false);
  });

  it('stripped fold: the guest is then seated flat (at the seat, no down)', () => {
    const out = resupportGuests(room, scene([bed, mk('flat', 'flat', 3, 0.1, 3.34, 'bed', { fold: true })]), dims);
    expect(yOf(out, 'flat')).toBeCloseTo(SEAT, 6);
  });

  it('flat guests without fold are byte-identical (same object)', () => {
    const s = scene([bed, mk('flat', 'flat', 3, SEAT, 3.34, 'bed')]);
    expect(resupportGuests(room, s, dims)).toBe(s);
  });
});

describe('the server load equals the web load (adaptForLoad)', () => {
  it('adaptForLoad gives the same scene as the guest re-seat on the loaded scene, strip and re-sink included', () => {
    const saved = scene([...stack(SEAT), mk('flat', 'flat', 1, 0.2, 1, undefined, { fold: true })].map((i) => (i.id === 'bed' ? { ...i, productId: 'lowbed' } : i)));
    const server = adaptForLoad(room, saved, dims);
    expect(yOf(server, 'duvet')).toBeCloseTo(LOW_SEAT - DOWN, 6);
    expect(server).toEqual(resupportGuests(room, saved, dims));
  });
});

describe('relevelForRoom: carryGuests keeps seat - down valid (finding: no re-seat needed)', () => {
  it('a bed moved up by a floor rise carries a draped duvet and its throw rigidly; a reload then changes nothing', () => {
    const before = scene(stack(SEAT - DOWN));
    const after = { ...before, items: before.items.map((i) => (i.id === 'bed' ? { ...i, position: { ...i.position, y: 0.15 } } : i)) };
    const carried = carryGuests(before, after, room);
    expect(yOf(carried, 'duvet')).toBeCloseTo(0.15 + SEAT - DOWN, 9);
    expect(resupportGuests(room, carried, dims)).toBe(carried);
  });

  it('the zone relevel (re-seats followers) agrees', () => {
    const base = scene(stack(SEAT - DOWN));
    const rise = { id: 'r', kind: 'FLOOR_ZONE', polygon: [[1.5, 1.5], [4.5, 1.5], [4.5, 4.5], [1.5, 4.5]], elevation: 0.15, finish: { key: 'floor/x' } };
    const out = relevelUnderZoneChange(room, base, { ...base, designZones: [rise] } as unknown as SceneDocument, { dims });
    expect(yOf(out.scene, 'duvet')).toBeCloseTo(0.15 + SEAT - DOWN, 6);
    expect(yOf(out.scene, 'throw')).toBeCloseTo(0.15 + SEAT + 0.226 - DOWN, 6);
  });
});
