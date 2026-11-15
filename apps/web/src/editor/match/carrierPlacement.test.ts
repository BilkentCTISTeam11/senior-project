// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type CapturedObject, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { clampSurfaceGuest, hostAcceptsGuest, itemSurfaceSupport, surfaceGuestBase, productDimsOf, type ProductDims } from '@keyif/scene-engine';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { HANDLED_TTL_MS, keyPlaced, markHandoffHandled, markKeyPlaced, pendingKeyId, readPendingEntries, resetPendingStorageForTests, writePendingEntries } from '../pendingPlacements';
import type * as runs from '../runs';
import { isRunLocked } from '../runs';
import { registerSurfaceCameraTarget } from '../surfaceCamera';
import { carrierGuestOrigin, planCarrierGuest, setCarrierLookup, setOnKeyPlaced, type CarrierLookup, type CarrierRef } from './carrierPlacement';

vi.mock('../runs', async (importOriginal) => {
  const actual = await importOriginal<typeof runs>();
  return { ...actual, isRunLocked: vi.fn(actual.isRunLocked) };
});

const KEY = 's-00000000-0000-4000-8000-000000000001';
const KEY2 = 's-00000000-0000-4000-8000-000000000002';
const polygon = rectangularRoomPolygon(8, 8);

const product = (patch: Partial<EditorProduct>): EditorProduct => ({
  id: 'p', slug: 'p', name: 'P', width: 1, depth: 1, height: 0.75, price: 1, currency: 'TRY', anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true,
  fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], assetVersions: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: '/p.glb' }, ...patch,
});
const table = product({ id: 'table-p', name: 'Table', width: 1.2, depth: 0.8, height: 0.75 });
const sofa = product({ id: 'sofa-p', name: 'Sofa', width: 1.8, depth: 0.9, height: 0.9, carriesItems: false, softHostGuests: ['kirlent'], softHostSeatFraction: 0.5, categorySlug: 'kanepe' });
const bareHost = product({ id: 'bare-p', name: 'Bare', carriesItems: false });
const lamp = product({ id: 'lamp-p', name: 'Lamp', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'masa-lambasi' });
const cushion = product({ id: 'cushion-p', name: 'Cushion', width: 0.4, depth: 0.4, height: 0.15, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'kirlent' });
const huge = product({ id: 'huge-p', name: 'Huge', width: 2, depth: 2, height: 0.3, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], carriesItems: false, categorySlug: 'masa-lambasi' });
const floorProduct = product({ id: 'floor-p', name: 'Floor', width: 0.5, depth: 0.5, height: 0.5, anchorType: 'FLOOR', carriesItems: false });
const coffee = product({ id: 'coffee-p', name: 'Coffee', width: 0.6, depth: 1.2, height: 0.4 });
const all = [table, sofa, bareHost, lamp, cushion, huge, floorProduct, coffee];

const box = (id: string, x: number, z: number, extra: Partial<CapturedObject> = {}): CapturedObject => ({
  id, category: 'storage.cabinet', rawCategory: 'table', source: 'ROOMPLAN', width: 1.2, depth: 0.8, height: 0.75, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...extra,
});
const room = (objects: CapturedObject[]): RoomDocument => ({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: polygon, ceilingHeight: 3, openings: [], capturedObjects: objects, raisedAreas: [], ceilingAreas: [],
});
const hostOf = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x, y: 0, z }, rotationY: 0, origin: 'MATCH', ...extra,
});
const sceneOf = (items: PlacedItem[], capturedEdits: SceneDocument['capturedEdits'] = [{ capturedId: 'box-1', replacedByItemId: 'host-1' }]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null }, ...(capturedEdits ? { capturedEdits } : {}),
});
const ref = (local: [number, number], carrierId = 'box-1'): CarrierRef => ({ carrierId, carrierCategory: 'table', local });
const state = () => useEditorStore.getState();

/** The editor's own rules, rebuilt from the engine for the pure planner tests (the store tests below use the store's functions). */
function engineDeps(products: EditorProduct[], r: RoomDocument) {
  const dims = new Map<string, ProductDims>(products.map((p) => [p.id, productDimsOf(p)]));
  return {
    dims,
    hostEligible: (host: PlacedItem, hd: ProductDims, guest: PlacedItem, gd: ProductDims) =>
      host.id !== guest.id && host.parentItemId === undefined && (host.anchor === 'FLOOR' || host.anchor === 'WALL') && hostAcceptsGuest(hd, host.anchor, gd),
    support: (items: readonly PlacedItem[], guest: PlacedItem) => {
      const host = items.find((i) => i.id === guest.parentItemId)!;
      const hd = dims.get(host.productId)!, gd = dims.get(guest.productId)!;
      const proposed = clampSurfaceGuest(host, hd, guest, gd, r.floorPolygon);
      const result = itemSurfaceSupport(host, hd, proposed, gd, r.floorPolygon);
      return result.supported ? { ok: true as const, item: { ...proposed, position: { ...proposed.position, y: surfaceGuestBase(result.topY) } } } : { ok: false as const, reason: null };
    },
  };
}
const plan = (opts: { objects?: CapturedObject[]; items: PlacedItem[]; edits?: SceneDocument['capturedEdits']; product?: EditorProduct; carrier: CarrierRef }) => {
  const r = room(opts.objects ?? [box('box-1', 3, 3)]);
  return planCarrierGuest({ room: r, scene: sceneOf(opts.items, opts.edits), guestProduct: opts.product ?? lamp, carrier: opts.carrier, guestId: 'guest-1' }, engineDeps(all, r));
};
/** The phone's forward frame (`footprintDistance`): the offset of a room point in the carrier's own frame. */
const phoneLocal = (point: [number, number], c: { x: number; z: number; rotationY: number }): [number, number] => {
  const dx = point[0] - c.x, dz = point[1] - c.z, cos = Math.cos(c.rotationY), sin = Math.sin(c.rotationY);
  return [dx * cos - dz * sin, dx * sin + dz * cos];
};

describe('planCarrierGuest (pure)', () => {
  it('a table: the guest lands at the offset on the replacement, on its top, MANUAL, facing like the host', () => {
    const result = plan({ items: [hostOf('host-1', 'table-p', 3, 3)], carrier: ref([0.3, 0.1]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.guest).toMatchObject({ id: 'guest-1', productId: 'lamp-p', anchor: 'SURFACE', parentItemId: 'host-1', origin: 'MANUAL', rotationY: 0 });
    expect(result.guest).not.toHaveProperty('wallIndex');
    expect(result.guest.position.x).toBeCloseTo(3.3, 6);
    expect(result.guest.position.z).toBeCloseTo(3.1, 6);
    expect(result.guest.position.y).toBeCloseTo(0.75, 6);
  });
  it('a sofa: a cushion (seeded kirlent leaf slug) rests on the seat plane; a slug that is not on the host list is refused', () => {
    const result = plan({ items: [hostOf('host-1', 'sofa-p', 3, 3)], objects: [box('box-1', 3, 3, { rawCategory: 'sofa', width: 1.8, depth: 0.9 })], product: cushion, carrier: ref([0.2, 0]) });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.guest.position.y).toBeCloseTo(0.45, 6); // 0.5 x 0.9 m
    const child = product({ ...cushion, id: 'child-p', categorySlug: 'kirlent-desenli' });
    const refused = (() => { const r = room([box('box-1', 3, 3, { rawCategory: 'sofa' })]); return planCarrierGuest({ room: r, scene: sceneOf([hostOf('host-1', 'sofa-p', 3, 3)]), guestProduct: child, carrier: ref([0, 0]), guestId: 'g' }, engineDeps([...all, child], r)); })();
    expect(refused).toMatchObject({ ok: false, kind: 'cannotCarry' });
  });
  it('a rotated host and box: the offset turns with the box, and the phone frame round trips to the scanned point', () => {
    const rotation = 0.5, centre = { x: 3, z: 3, rotationY: rotation };
    const point: [number, number] = [3.4, 3.15];
    const local = phoneLocal(point, centre);
    const result = plan({ objects: [box('box-1', 3, 3, { rotationY: rotation })], items: [hostOf('host-1', 'table-p', 3, 3, { rotationY: rotation })], carrier: ref([Math.round(local[0] * 100) / 100, Math.round(local[1] * 100) / 100]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.guest.position.x).toBeCloseTo(point[0], 1);
    expect(result.guest.position.z).toBeCloseTo(point[1], 1);
    expect(result.guest.rotationY).toBeCloseTo(rotation, 9);
  });
  it('a slid or clamped replacement: the guest follows the host centre, not the scanned box', () => {
    const result = plan({ items: [hostOf('host-1', 'table-p', 3.04, 2.97)], carrier: ref([0.3, 0.1]) });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.guest.position.x).toBeCloseTo(3.34, 6);
      expect(result.guest.position.z).toBeCloseTo(3.07, 6);
    }
  });
  it('a box the user moved and turned per design: the host stands at the design pose and the guest follows it', () => {
    const edits = [{ capturedId: 'box-1', replacedByItemId: 'host-1', move: { dx: 1, dz: -0.5, dRotationY: 0.3 } }];
    const result = plan({ items: [hostOf('host-1', 'table-p', 4, 2.5, { rotationY: 0.3 })], edits, carrier: ref([0.3, 0.1]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const c = Math.cos(0.3), s = Math.sin(0.3);
    expect(result.guest.position.x).toBeCloseTo(4 + 0.3 * c + 0.1 * s, 6);
    expect(result.guest.position.z).toBeCloseTo(2.5 - 0.3 * s + 0.1 * c, 6);
    expect(result.guest.rotationY).toBeCloseTo(0.3, 9);
  });
  it('a host scaled against the box: the x offset scales by hostWidth / boxWidth (a cushion at the end of a long scanned sofa stays on the shorter product)', () => {
    const result = plan({ objects: [box('box-1', 3, 3, { rawCategory: 'sofa', width: 2.2, depth: 0.9 })], items: [hostOf('host-1', 'sofa-p', 3, 3)], product: cushion, carrier: ref([0.5, 0]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 0.5 x (1.8 / 2.2) = 0.409; unscaled it would be 0.5. Both are inside the clamp (0.9 + 0.02 - 0.2), so the scaling alone decides.
    expect(result.guest.position.x).toBeCloseTo(3 + 0.5 * (1.8 / 2.2), 3);
    expect(result.guest.position.x).not.toBeCloseTo(3.5, 2);
    expect(result.guest.position.z).toBeCloseTo(3, 6);
  });
  it('the depth axis scales too: a table 0.8 m deep on a 1.6 m deep scanned box halves the z offset, x is unchanged', () => {
    const result = plan({ objects: [box('box-1', 3, 3, { width: 1.2, depth: 1.6 })], items: [hostOf('host-1', 'table-p', 3, 3)], carrier: ref([0.2, 0.2]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.guest.position.x).toBeCloseTo(3.2, 6);
    expect(result.guest.position.z).toBeCloseTo(3.1, 6); // 0.2 x (0.8 / 1.6)
  });
  it('the per-axis ratios are clamped to [0.5, 2]: a degenerate 0.3 m scanned box scales the offset 2x, not 4x', () => {
    const result = plan({ objects: [box('box-1', 3, 3, { width: 0.3, depth: 0.8 })], items: [hostOf('host-1', 'table-p', 3, 3)], carrier: ref([0.1, 0]) });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.guest.position.x).toBeCloseTo(3.2, 6); // 1.2 / 0.3 = 4 -> 2; unclamped 3.4 would also fit the top, so the clamp is what is tested
    const small = plan({ objects: [box('box-1', 3, 3, { width: 4, depth: 0.8 })], items: [hostOf('host-1', 'table-p', 3, 3)], carrier: ref([1, 0]) });
    expect(small.ok).toBe(true);
    if (small.ok) expect(small.guest.position.x).toBeCloseTo(3.5, 6); // 1.2 / 4 = 0.3 -> 0.5; unclamped 0.3 would give 3.3
  });
  it('a host turned a quarter turn from the box (M9-7a H5): the scanned offset stays where it was seen, with the width and depth ratios crossed', () => {
    // Before M9-7a the offset [0.3, 0.1] was carried rigidly (x = hx + 0.1, z = hz - 0.3). A quarter turn is now the same footprint seen in another
    // orientation: world offset = (0.3 * 0.8 / 1.2, 0.1 * 1.2 / 0.8) from the host centre; only the guest's yaw follows the host.
    const result = plan({ objects: [box('box-1', 3, 3, { rotationY: 0 })], items: [hostOf('host-1', 'table-p', 3, 3, { rotationY: Math.PI / 2 })], carrier: ref([0.3, 0.1]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.guest.position.x).toBeCloseTo(3.2, 6);
    expect(result.guest.position.z).toBeCloseTo(3.15, 6);
    expect(result.guest.rotationY).toBeCloseTo(Math.PI / 2, 9);
  });
  describe('M9-7a H5: quarter turns of the host', () => {
    const coffeeBox = box('box-1', 2.5, 2, { width: 1.2, depth: 0.6 });
    it('a front-less host turned 90 (footprint swap): a guest seen at the long end stays at the long end, not squashed and rotated', () => {
      // Box 1.20 x 0.60, product 0.60 x 1.20 at yaw pi/2: the offset (0.4, 0) is along the box's long axis, which is the product's long axis too.
      const result = plan({ objects: [coffeeBox], items: [hostOf('host-1', 'coffee-p', 2.5, 2, { rotationY: Math.PI / 2 })], carrier: ref([0.4, 0]) });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.guest.position.x).toBeCloseTo(2.9, 6);
      expect(result.guest.position.z).toBeCloseTo(2.0, 6);
      expect(result.guest.rotationY).toBeCloseTo(Math.PI / 2, 9);
    });
    it('k = -1 (host at box yaw minus pi/2) crosses the ratios the same way', () => {
      const result = plan({ objects: [coffeeBox], items: [hostOf('host-1', 'coffee-p', 2.5, 2, { rotationY: -Math.PI / 2 })], carrier: ref([0.4, 0]) });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.guest.position.x).toBeCloseTo(2.9, 6);
      expect(result.guest.position.z).toBeCloseTo(2.0, 6);
    });
    it('a host flipped by pi (a user flip or an R3 turn): the guest is not mirrored to the other end', () => {
      const sofaBox = box('box-1', 2.5, 2, { rawCategory: 'sofa', width: 1.8, depth: 0.9 });
      const flipped = plan({ objects: [sofaBox], items: [hostOf('host-1', 'sofa-p', 2.5, 2, { rotationY: Math.PI })], product: cushion, carrier: ref([0.6, 0]) });
      expect(flipped.ok).toBe(true);
      if (!flipped.ok) return;
      expect(flipped.guest.position.x).toBeCloseTo(3.1, 6); // not 1.9
      expect(flipped.guest.position.z).toBeCloseTo(2.0, 6);
      expect(flipped.guest.rotationY).toBeCloseTo(Math.PI, 9);
    });
    it('a free user yaw keeps the rigid carry of the whole turn', () => {
      const result = plan({ objects: [coffeeBox], items: [hostOf('host-1', 'coffee-p', 2.5, 2, { rotationY: 0.3 })], carrier: ref([0.4, 0]) });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // Ratios 0.6 / 1.2 = 0.5 on x: the scaled offset (0.2, 0) is rotated by the whole 0.3.
      expect(result.guest.position.x).toBeCloseTo(2.5 + 0.2 * Math.cos(0.3), 6);
      expect(result.guest.position.z).toBeCloseTo(2.0 - 0.2 * Math.sin(0.3), 6);
    });
  });
  it('a box turned by the user per design (0.4 + 0.3) and a host turned again afterwards (1.2): the guest follows the host frame, whatever the delta', () => {
    const edits = [{ capturedId: 'box-1', replacedByItemId: 'host-1', move: { dx: 0.5, dz: 0, dRotationY: 0.3 } }];
    const result = plan({ objects: [box('box-1', 3, 3, { rotationY: 0.4 })], items: [hostOf('host-1', 'table-p', 3.5, 3, { rotationY: 1.2 })], edits, carrier: ref([0.3, 0.1]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const c = Math.cos(1.2), s = Math.sin(1.2);
    expect(result.guest.position.x).toBeCloseTo(3.5 + 0.3 * c + 0.1 * s, 6);
    expect(result.guest.position.z).toBeCloseTo(3 - 0.3 * s + 0.1 * c, 6);
    expect(result.guest.rotationY).toBeCloseTo(1.2, 9);
  });
  it('a WALL-anchored replacement, a host that cannot carry, and a guest too big for the top are refused', () => {
    expect(plan({ items: [hostOf('host-1', 'table-p', 3, 3, { anchor: 'WALL', wallIndex: 0 })], carrier: ref([0, 0]) })).toMatchObject({ ok: false, kind: 'cannotCarry' });
    expect(plan({ items: [hostOf('host-1', 'bare-p', 3, 3)], carrier: ref([0, 0]) })).toMatchObject({ ok: false, kind: 'cannotCarry', reason: null });
    const tooBig = plan({ items: [hostOf('host-1', 'table-p', 3, 3)], product: huge, carrier: ref([0, 0]) });
    expect(tooBig).toMatchObject({ ok: false, kind: 'cannotCarry' });
    if (!tooBig.ok && tooBig.kind === 'cannotCarry') expect(tooBig.reason).toBe('editor.surface.footprint');
  });
  it('the carrier has no replacement yet (no edit, a replacement that is gone) or no usable data: no placement', () => {
    expect(plan({ items: [hostOf('host-1', 'table-p', 3, 3)], edits: [], carrier: ref([0, 0]) })).toEqual({ ok: false, kind: 'notReplaced' });
    expect(plan({ items: [hostOf('other', 'table-p', 3, 3)], carrier: ref([0, 0]) })).toEqual({ ok: false, kind: 'notReplaced' });
    expect(plan({ items: [hostOf('host-1', 'table-p', 3, 3)], objects: [], carrier: ref([0, 0]) })).toEqual({ ok: false, kind: 'noCarrier' });
    expect(plan({ items: [hostOf('host-1', 'table-p', 3, 3)], carrier: ref([Number.NaN, 0]) })).toEqual({ ok: false, kind: 'noCarrier' });
  });
});

describe('placePendingPlacement for a keyed chip (store)', () => {
  const load = (items: PlacedItem[], objects: CapturedObject[] = [box('box-1', 3, 3)], edits?: SceneDocument['capturedEdits'], products: EditorProduct[] = all) => {
    state().load({ designId: 'design-1', roomId: 'room', name: 't', version: 1, room: room(objects), scene: sceneOf(items, edits), products });
    registerSurfaceCameraTarget(() => ({ x: 3, z: 3 }));
    useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, placementLimit: null, pendingPlacements: [], pendingPick: null, pendingSkipped: 0, readOnly: false });
  };
  const lookupOf = (local: [number, number] = [0.3, 0.1], extra: Partial<CarrierRef> = {}): CarrierLookup => (key) => key === KEY ? { ...ref(local), ...extra } : undefined;
  const chip = (productId = 'lamp-p', key = KEY) => state().addPendingPlacements([{ productId, source: 'capture', key }])[0]!;

  beforeEach(() => {
    window.localStorage.clear();
    resetPendingStorageForTests();
    vi.mocked(isRunLocked).mockClear();
  });
  afterEach(() => {
    setCarrierLookup(null);
    setOnKeyPlaced(null);
    vi.mocked(isRunLocked).mockReset();
  });

  it('places the guest on the carrier in one undo step, MANUAL, chip gone, key recorded, selection on the guest, hook called once', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    const placed = vi.fn();
    setOnKeyPlaced(placed);
    setCarrierLookup(lookupOf());
    const entry = chip();
    expect(entry.id).toBe(pendingKeyId(KEY));
    const before = state().past.length;
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'placed' });
    const guest = state().scene!.items.find((i) => i.productId === 'lamp-p')!;
    expect(guest).toMatchObject({ anchor: 'SURFACE', parentItemId: 'host-1', origin: 'MANUAL' });
    expect(guest.position.x).toBeCloseTo(3.3, 6);
    expect(state().past.length).toBe(before + 1);
    expect(state().pendingPlacements).toEqual([]);
    expect(state().selectedId).toBe(guest.id);
    expect(state().surfacePick).toBeNull();
    expect(keyPlaced('design-1', KEY)).toBe(true);
    expect(placed).toHaveBeenCalledTimes(1);
    expect(placed).toHaveBeenCalledWith(KEY);
    // The placed key is never added again, by a rebuild or a replay.
    expect(state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture', key: KEY }])).toEqual([]);
    state().undo();
    expect(state().scene!.items.some((i) => i.productId === 'lamp-p')).toBe(false);
  });
  it('no lookup (no proposal) behaves as today: the host pick opens and the chip stays; a pending proposal says so on the notice line', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    const entry = chip();
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'picking' });
    expect(state().surfacePick).not.toBeNull();
    expect(state().placementNotice).toBeNull();
    state().cancelSurfacePick();
    setCarrierLookup(() => 'pending');
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'picking' });
    expect(state().placementNotice).toBe('editor.pending.carrierPending');
    expect(state().pendingPlacements).toHaveLength(1);
    expect(state().scene!.items).toHaveLength(1);
  });
  it('a carrier that is not replaced yet: a note, the chip stays; the second tap opens the host pick (no dead end)', () => {
    load([hostOf('host-1', 'table-p', 3, 3)], undefined, []);
    setCarrierLookup(lookupOf());
    const entry = chip();
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: false, reason: 'editor.pending.carrierNotReplaced', params: { carrierId: 'box-1' } });
    expect(state().pendingPlacements).toHaveLength(1);
    expect(state().surfacePick).toBeNull();
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'picking' });
    expect(state().surfacePick).not.toBeNull();
    expect(keyPlaced('design-1', KEY)).toBe(false);
  });
  it('a host that cannot carry or a too-big guest: the note with the reason, then the host pick', () => {
    load([hostOf('host-1', 'bare-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    const entry = chip();
    expect(state().placePendingPlacement(entry.id)).toMatchObject({ ok: false, reason: 'editor.pending.carrierCannotCarry' });
    expect(state().placePendingPlacement(entry.id).ok).toBe(false); // no host can carry it: the pick says so (noHost)
    load([hostOf('host-1', 'table-p', 3, 3)]);
    const big = chip('huge-p');
    expect(state().placePendingPlacement(big.id)).toMatchObject({ ok: false, reason: 'editor.surface.footprint' });
  });
  it('a WALL-anchored replacement is refused with the note', () => {
    load([hostOf('host-1', 'table-p', 3, 3, { anchor: 'WALL', wallIndex: 0 })]);
    setCarrierLookup(lookupOf());
    expect(state().placePendingPlacement(chip().id)).toMatchObject({ ok: false, reason: 'editor.pending.carrierCannotCarry' });
    expect(state().scene!.items).toHaveLength(1);
  });
  it('a run-locked host is refused and nothing is committed', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    vi.mocked(isRunLocked).mockReturnValue(true);
    const before = state().past.length;
    expect(state().placePendingPlacement(chip().id)).toEqual({ ok: false, reason: 'editor.run.locked' });
    expect(state().past.length).toBe(before);
    expect(state().pendingPlacements).toHaveLength(1);
  });
  describe('origin of the carrier guest (owner decision 2026-11-15)', () => {
    const matching = (extra: Partial<CarrierRef> = {}) => lookupOf([0.3, 0.1], { candidateProductIds: ['lamp-p'], ...extra });
    const guestOf = () => state().scene!.items.find((i) => i.productId === 'lamp-p')!;
    // The placed key is remembered per design: a second scene in one test starts with a clean record.
    const reload = (...args: Parameters<typeof load>) => { window.localStorage.clear(); resetPendingStorageForTests(); load(...args); };

    it('a candidate of THAT surface entry on the MATCH host that replaced the carrier is MATCH; one undo step, chip gone, key recorded', () => {
      load([hostOf('host-1', 'table-p', 3, 3)]);
      setCarrierLookup(matching());
      const before = state().past.length;
      expect(state().placePendingPlacement(chip().id)).toEqual({ ok: true, state: 'placed' });
      expect(guestOf()).toMatchObject({ anchor: 'SURFACE', parentItemId: 'host-1', origin: 'MATCH' });
      expect(state().past.length).toBe(before + 1);
      expect(keyPlaced('design-1', KEY)).toBe(true);
    });
    it('MANUAL (counted) otherwise: no candidate list, a product outside it, or a host that is the user\'s own placement', () => {
      load([hostOf('host-1', 'table-p', 3, 3)]);
      setCarrierLookup(lookupOf());
      state().placePendingPlacement(chip().id);
      expect(guestOf().origin).toBe('MANUAL');
      reload([hostOf('host-1', 'table-p', 3, 3)]);
      setCarrierLookup(matching({ candidateProductIds: ['cushion-p'] }));
      state().placePendingPlacement(chip().id);
      expect(guestOf().origin).toBe('MANUAL');
      reload([hostOf('host-1', 'table-p', 3, 3, { origin: 'MANUAL' })]);
      setCarrierLookup(matching());
      state().placePendingPlacement(chip().id);
      expect(guestOf().origin).toBe('MANUAL');
    });
    it('a host-pick placement (no carrier) stays MANUAL even for a candidate product', () => {
      load([hostOf('host-1', 'table-p', 3, 3)]);
      const entry = state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture' }])[0]!;
      setCarrierLookup(() => undefined);
      expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'picking' });
      expect(state().scene!.items.every((i) => i.origin === 'MATCH' || i.productId !== 'lamp-p')).toBe(true);
    });
    it('a MATCH guest needs no plan quota (limit 0 places it), a MANUAL one is refused with the quota', () => {
      load([hostOf('host-1', 'table-p', 3, 3)]);
      useEditorStore.setState({ placementLimit: 0 });
      setCarrierLookup(lookupOf());
      const manual = chip();
      expect(state().placePendingPlacement(manual.id)).toEqual({ ok: false, reason: 'editor.placementLimit' });
      setCarrierLookup(matching());
      expect(state().placePendingPlacement(manual.id)).toEqual({ ok: true, state: 'placed' });
      expect(guestOf().origin).toBe('MATCH');
    });
    it('a MATCH guest still obeys the no-3D rule, and waits for nothing while the plan limit is unknown', () => {
      load([hostOf('host-1', 'table-p', 3, 3)]);
      useEditorStore.setState({ placementLimit: undefined });
      setCarrierLookup(matching());
      const entry = chip();
      expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'placed' });
      const noModel = product({ ...lamp, id: 'lamp-p', asset: undefined });
      reload([hostOf('host-1', 'table-p', 3, 3)], undefined, undefined, [table, noModel, cushion]);
      setCarrierLookup(matching());
      expect(state().placePendingPlacement(chip().id)).toEqual({ ok: false, reason: 'editor.no3dModel' });
      expect(state().scene!.items).toHaveLength(1);
    });
    it('the 64-item matcher cap: at the cap the guest is MANUAL (and the quota applies); below it MATCH', () => {
      const fillers = Array.from({ length: 62 }, (_, i) => hostOf(`m${i}`, 'floor-p', 1 + (i % 5) * 0.1, 1 + Math.floor(i / 5) * 0.1));
      load([hostOf('host-1', 'table-p', 3, 3), ...fillers]);
      setCarrierLookup(matching());
      state().placePendingPlacement(chip().id);
      expect(guestOf().origin).toBe('MATCH'); // host + 62 fillers = 63 matcher items: the guest is the 64th
      reload([hostOf('host-1', 'table-p', 3, 3), ...fillers, hostOf('m62', 'floor-p', 2, 2)]);
      useEditorStore.setState({ placementLimit: 0 });
      setCarrierLookup(matching());
      expect(state().placePendingPlacement(chip().id)).toEqual({ ok: false, reason: 'editor.placementLimit' });
    });
    it('P3 S2: a host holds at most MATCH_GUESTS_PER_HOST (8) MATCH guests: the 9th identical guest on one carrier is MANUAL, and MANUAL guests do not count', () => {
      const carrier = ref([0.3, 0.1]);
      const host = hostOf('host-1', 'table-p', 3, 3);
      const guests = (n: number, origin: PlacedItem['origin']) => Array.from({ length: n }, (_, i) => hostOf(`g${origin}${i}`, 'lamp-p', 3, 3, { anchor: 'SURFACE', parentItemId: 'host-1', origin }));
      const originAfter = (existing: PlacedItem[]) => carrierGuestOrigin(sceneOf([host, ...existing]), { ...carrier, candidateProductIds: ['lamp-p'] }, 'lamp-p');
      expect(originAfter(guests(7, 'MATCH'))).toBe('MATCH');
      expect(originAfter(guests(8, 'MATCH'))).toBe('MANUAL');
      expect(originAfter([...guests(8, 'MANUAL'), ...guests(3, 'MATCH')])).toBe('MATCH');
      // Simulated placement of 20 identical guests one after another: exactly 8 are matcher placements.
      let items: PlacedItem[] = [];
      for (let i = 0; i < 20; i++) items = [...items, hostOf(`n${i}`, 'lamp-p', 3, 3, { anchor: 'SURFACE', parentItemId: 'host-1', origin: originAfter(items) })];
      expect(items.filter((i) => i.origin === 'MATCH')).toHaveLength(8);
      expect(items.slice(0, 8).every((i) => i.origin === 'MATCH')).toBe(true);
    });
    it('a MATCH guest whose plan is refused: the note first, then the host pick, which is a MANUAL placement and meets the quota', () => {
      load([hostOf('host-1', 'bare-p', 3, 3)]);
      useEditorStore.setState({ placementLimit: 0 });
      setCarrierLookup(matching());
      const entry = chip();
      expect(state().placePendingPlacement(entry.id)).toMatchObject({ ok: false, reason: 'editor.pending.carrierCannotCarry' });
      expect(state().placePendingPlacement(entry.id)).toEqual({ ok: false, reason: 'editor.placementLimit' });
      expect(state().scene!.items).toHaveLength(1);
    });
  });
  it('the plan limit still applies (quota) and a read-only design takes nothing', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    const entry = chip();
    useEditorStore.setState({ placementLimit: 0 });
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: false, reason: 'editor.placementLimit' });
    useEditorStore.setState({ placementLimit: null, readOnly: true });
    state().placePendingPlacement(entry.id); // a read-only store answers nothing (the editing guard) and commits nothing
    expect(state().scene!.items).toHaveLength(1);
    expect(state().pendingPlacements).toHaveLength(1);
  });
  it('dragging and the walkthrough place nothing; an open host pick of another chip is cancelled by a carrier placement', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    const entry = chip();
    useEditorStore.setState({ dragging: true });
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: false, reason: 'missing' });
    useEditorStore.setState({ dragging: false, cameraMode: 'WALKTHROUGH' });
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: false, reason: 'missing' });
    useEditorStore.setState({ cameraMode: 'ORBIT' });
    const other = state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture' }])[0]!;
    expect(state().placePendingPlacement(other.id)).toEqual({ ok: true, state: 'picking' });
    expect(state().surfacePick).not.toBeNull();
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'placed' });
    expect(state().surfacePick).toBeNull();
    expect(state().pendingPick).toBeNull();
    expect(state().pendingPlacements.map((e) => e.id)).toEqual([other.id]);
  });
  it('a product that is not a plain SURFACE guest takes the existing path, and its key is recorded when it is placed', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    const placed = vi.fn();
    setOnKeyPlaced(placed);
    const entry = chip('floor-p');
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'placed' });
    expect(state().scene!.items.find((i) => i.productId === 'floor-p')).toMatchObject({ anchor: 'FLOOR', origin: 'MANUAL' });
    expect(keyPlaced('design-1', KEY)).toBe(true);
    expect(placed).toHaveBeenCalledWith(KEY);
  });
  it('a keyed chip placed through the host pick records its key, a removed chip does not', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    const placed = vi.fn();
    setOnKeyPlaced(placed);
    const entry = chip();
    expect(state().placePendingPlacement(entry.id)).toEqual({ ok: true, state: 'picking' });
    state().previewSurface({ x: 3, y: 3, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(state().placeSurface()).toBe(true);
    expect(state().pendingPlacements).toEqual([]);
    expect(keyPlaced('design-1', KEY)).toBe(true);
    expect(placed).toHaveBeenCalledTimes(1);
    const second = chip('lamp-p', KEY2);
    state().removePendingPlacement(second.id);
    expect(keyPlaced('design-1', KEY2)).toBe(false);
    expect(placed).toHaveBeenCalledTimes(1);
  });
  it('a failing key hook never undoes the placement', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    setCarrierLookup(lookupOf());
    setOnKeyPlaced(() => { throw new Error('patch failed'); });
    expect(state().placePendingPlacement(chip().id)).toEqual({ ok: true, state: 'placed' });
    expect(state().scene!.items).toHaveLength(2);
  });
  it('addPendingPlacements: keyed chips have a deterministic id and are not added twice; unkeyed chips stay independent; a malformed key is dropped', () => {
    load([hostOf('host-1', 'table-p', 3, 3)]);
    const first = state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture', key: KEY }, { productId: 'lamp-p', source: 'capture', key: KEY }, { productId: 'lamp-p', source: 'capture' }, { productId: 'lamp-p', source: 'capture' }]);
    expect(first.map((e) => e.id).filter((id) => id === pendingKeyId(KEY))).toHaveLength(1);
    expect(first).toHaveLength(3);
    expect(state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture', key: KEY }])).toEqual([]);
    const bad = state().addPendingPlacements([{ productId: 'lamp-p', source: 'capture', key: 'nope' }])[0]!;
    expect(bad).not.toHaveProperty('key');
  });
  it('the tray record keeps the key through a write and a read (round trip) and the placed keys survive an emptied tray and a handled hand-off', () => {
    const product = '00000000-0000-4000-8000-0000000000a1';
    writePendingEntries('design-1', [{ id: pendingKeyId(KEY), productId: product, source: 'capture', key: KEY }, { id: 'plain-id', productId: product, source: 'capture' }]);
    expect(readPendingEntries('design-1')).toEqual([{ id: pendingKeyId(KEY), productId: product, source: 'capture', key: KEY }, { id: 'plain-id', productId: product, source: 'capture' }]);
    expect(pendingKeyId(KEY)).toHaveLength(43);
    markKeyPlaced('design-1', KEY2);
    writePendingEntries('design-1', []);
    markHandoffHandled('design-1', 'h-1');
    expect(keyPlaced('design-1', KEY2)).toBe(true);
    expect(readPendingEntries('design-1')).toEqual([]);
    // Survives a reload of the persisted record (the in-memory copy is not the truth).
    resetPendingStorageForTests();
    expect(keyPlaced('design-1', KEY2)).toBe(true);
    // A malformed key is not recorded; a placed key has no TTL (its guest stays in the design) and only the cap of 40 forgets the oldest.
    markKeyPlaced('design-1', 'bad');
    expect(keyPlaced('design-1', 'bad')).toBe(false);
    const stored = JSON.parse(window.localStorage.getItem('keyif.pendingPlacements.v1:design-1')!) as { placedKeys: { key: string; at: number }[] };
    window.localStorage.setItem('keyif.pendingPlacements.v1:design-1', JSON.stringify({ ...stored, placedKeys: [{ key: KEY2, at: Date.now() - HANDLED_TTL_MS - 1000 }] }));
    expect(keyPlaced('design-1', KEY2)).toBe(true);
    const many = Array.from({ length: 41 }, (_, i) => `s-00000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`);
    for (const key of many) markKeyPlaced('design-1', key);
    expect(keyPlaced('design-1', many[0]!)).toBe(false); // 41st key: the oldest (KEY2, then many[0]) fell off the 40-key cap
    expect(keyPlaced('design-1', many[1]!)).toBe(true);
    expect(keyPlaced('design-1', many[40]!)).toBe(true);
  });
});
