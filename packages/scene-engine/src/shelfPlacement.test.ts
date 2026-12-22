/**
 * CV3-09s-3 — shelf guests in `validateScene` (every reason of §3.3/§3.4, per-level overlap) and `reseatShelfGuests` (§3.5 steps
 * 1-4, idempotent), on run members of the storage test catalogue.
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, SceneDocumentSchema, type PlacedItem, type PlacedItemShelf, type SceneDocument, type StorageInterior } from '@keyif/scene-schema';
import { deriveRuns } from './runs/layout';
import { rectRoom, run as runOf } from './runs/runs.testkit';
import { reseatShelfGuests, seatShelfGuest, shelfSpot } from './shelfPlacement';
import { shelfCellRayEntry, surfaceRayHit, surfaceSpotIndex, type SurfaceSpot } from './surfacePlacement';
import { shelfCellOffered, SHELF_HOSTING_POLICY, storageShelfHost } from './storage/shelfHost';
import { STORAGE_CATALOG, storageDims, storageMember } from './storage/storageRuns.testkit';
import { STORAGE_PRESETS } from './storage/storageLine.testkit';
import { validateScene, type ProductDims } from './validation';

const ROOM = rectRoom(4.4, 3);
const POLY = ROOM.floorPolygon;
const carrying = (carriesItems: boolean): [string, ProductDims][] =>
  [...storageDims].map(([id, d]) => [id, { ...d, carriesItems }]);
const guestDims = (id: string, width: number, depth: number, height: number, extra: Partial<ProductDims> = {}): [string, ProductDims] =>
  [id, { productId: id, width, depth, height, anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], ...extra } as ProductDims];
const GUESTS: [string, ProductDims][] = [
  guestDims('vase', 0.15, 0.15, 0.25),
  guestDims('small', 0.1, 0.1, 0.1),
  guestDims('tall', 0.15, 0.15, 0.6),
  guestDims('wide', 0.6, 0.15, 0.1),
  guestDims('sink', 0.15, 0.15, 0.1, { recessEligible: true, resolvedRecessDepth: 0.05 }),
  guestDims('lamp', 0.15, 0.15, 0.25, { allowedAnchors: ['SURFACE'] }),
  ['table', { productId: 'table', width: 1, depth: 0.6, height: 0.75, anchorType: 'FLOOR', carriesItems: true } as ProductDims],
];
const DIMS: ReadonlyMap<string, ProductDims> = new Map([...carrying(true), ...GUESTS]);

/** A one-member storage run at its derived pose (so the guests below never get carried by `deriveRuns`). */
function hostScene(productId = 'bookcase', size: Partial<{ width: number; height: number; depth: number }> = {}, interior?: StorageInterior): SceneDocument {
  const stored: SceneDocument = { ...emptyScene('room'), items: [storageMember('a', 'r', 0, productId, size, interior ? { interior } : {})], kitchenRuns: [runOf('r', 'w0')] };
  return deriveRuns(ROOM, stored, DIMS, STORAGE_CATALOG).scene;
}
const hostItem = (scene: SceneDocument) => scene.items.find((i) => i.id === 'a')!;
const shelfHost = (scene: SceneDocument) => storageShelfHost(hostItem(scene), STORAGE_CATALOG, POLY)!;
const guestOf = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: 'a', ...extra,
});
/** A guest placed by `shelfSpot` on `shelf` (centre first). */
function onShelf(scene: SceneDocument, id: string, productId: string, shelf: PlacedItemShelf, avoid: PlacedItem[] = []): PlacedItem {
  const guest = guestOf(id, productId);
  const corners = avoid.map((o) => {
    const d = DIMS.get(o.productId)!;
    const h = d.width / 2, k = d.depth / 2;
    return [[o.position.x - h, o.position.z - k], [o.position.x + h, o.position.z - k], [o.position.x + h, o.position.z + k], [o.position.x - h, o.position.z + k]] as [number, number][];
  });
  const spot = shelfSpot('a', shelfHost(scene), shelf, guest, DIMS.get(productId)!, POLY, { avoid: corners });
  expect(spot, `${id} on ${shelf.zone}:${shelf.cell}`).not.toBeNull();
  return { ...guest, position: spot!.position, rotationY: spot!.rotationY, shelf: spot!.shelf };
}
const withItems = (scene: SceneDocument, ...items: PlacedItem[]): SceneDocument => ({ ...scene, items: [...scene.items, ...items] });
const validate = (scene: SceneDocument, options: Parameters<typeof validateScene>[3] = { templates: STORAGE_CATALOG }) =>
  validateScene(ROOM, scene, DIMS, { skipWalkway: true, ...options });
const reasons = (scene: SceneDocument, id: string) =>
  validate(scene).issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.includes(id)).map((i) => i.details?.reason ?? i.code);

describe('validateScene: shelf guests (§3.3/§3.4)', () => {
  it('a guest on an open shelf cell validates; the saved scene parses and passes the server-side validation unchanged', () => {
    const scene = hostScene();
    const saved = SceneDocumentSchema.parse(withItems(scene, onShelf(scene, 'g', 'vase', { zone: 'b1z2', cell: 1 })));
    expect(saved.items.find((i) => i.id === 'g')!.shelf).toEqual({ zone: 'b1z2', cell: 1 });
    const result = validate(saved);
    expect(result.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('behind a closed door (DOOR zone) and in a wardrobe: valid; validation never looks at the view (owner Q1/Q5 provisional)', () => {
    const scene = hostScene();
    expect(reasons(withItems(scene, onShelf(scene, 'g', 'small', { zone: 'b1z1', cell: 0 })), 'g')).toEqual([]);
    const wardrobe = hostScene('wardrobe');
    expect(reasons(withItems(wardrobe, onShelf(wardrobe, 'g', 'vase', { zone: 'b2z1', cell: 2 })), 'g')).toEqual([]);
  });

  it('shelf-missing: no such zone, or no such cell', () => {
    const scene = hostScene();
    const g = onShelf(scene, 'g', 'vase', { zone: 'b1z2', cell: 1 });
    expect(reasons(withItems(scene, { ...g, shelf: { zone: 'b1z2', cell: 7 } }), 'g')).toEqual(['shelf-missing']);
    expect(reasons(withItems(scene, { ...g, shelf: { zone: 'b1z5', cell: 0 } }), 'g')).toEqual(['shelf-missing']);
  });

  it('shelf-zone: a HANG or DRAWERS zone; a module that does not host on shelves (corner)', () => {
    const wardrobe = hostScene('wardrobe');
    const g = onShelf(wardrobe, 'g', 'vase', { zone: 'b2z1', cell: 2 });
    expect(reasons(withItems(wardrobe, { ...g, shelf: { zone: 'b1z2', cell: 0 } }), 'g')).toEqual(['shelf-zone']);
    expect(reasons(withItems(wardrobe, { ...g, shelf: { zone: 'b1z1', cell: 0 } }), 'g')).toEqual(['shelf-zone']);
    const corner = hostScene('corner');
    expect(reasons(withItems(corner, { ...g, shelf: { zone: 'b2z1', cell: 0 } }), 'g')).toEqual(['shelf-zone']);
  });

  it('shelf-footprint, shelf-height, shelf-recess, base-height', () => {
    const scene = hostScene();
    // The second bay: a 0.6 m wide guest there stays inside the room (the first bay is against the side wall).
    const g = onShelf(scene, 'g', 'vase', { zone: 'b2z2', cell: 1 });
    expect(reasons(withItems(scene, { ...g, productId: 'wide' }), 'g')).toEqual(['shelf-footprint']);
    expect(reasons(withItems(scene, { ...g, productId: 'tall' }), 'g')).toEqual(['shelf-height']);
    expect(reasons(withItems(scene, { ...g, productId: 'sink' }), 'g')).toEqual(['shelf-recess']);
    expect(reasons(withItems(scene, { ...g, position: { ...g.position, y: g.position.y + 0.05 } }), 'g')).toEqual(['base-height']);
    expect(reasons(withItems(scene, { ...g, position: { ...g.position, y: g.position.y + 0.005 } }), 'g')).toEqual([]);
    // The vase is too tall for the low door cells (about 0.19 m of air).
    expect(reasons(withItems(scene, { ...g, shelf: { zone: 'b2z1', cell: 0 } }), 'g')).toContain('shelf-height');
  });

  it('shelf-invalid: on a non-storage host, on a non-SURFACE item, with a runId or a slot', () => {
    const scene = hostScene();
    const g = onShelf(scene, 'g', 'vase', { zone: 'b1z2', cell: 1 });
    const table: PlacedItem = { ...guestOf('t', 'table'), anchor: 'FLOOR', parentItemId: undefined, position: { x: 3, y: 0, z: 2 } };
    expect(reasons(withItems(scene, table, { ...g, parentItemId: 't', position: { x: 3, y: 0.75, z: 2 } }), 'g')).toEqual(['shelf-invalid']);
    const floor: PlacedItem = { ...g, anchor: 'FLOOR', parentItemId: undefined, position: { x: 3, y: 0, z: 2 } };
    expect(reasons(withItems(scene, floor), 'g')).toContain('shelf-invalid');
    expect(reasons(withItems(scene, { ...g, runId: 'r' }), 'g')).toContain('shelf-invalid');
    expect(reasons(withItems(scene, { ...g, slot: { hostItemId: 'a', kind: 'SINK' } as unknown as PlacedItem['slot'] }), 'g')).toContain('shelf-invalid');
  });

  it('host-disabled: a storage host that does not carry items refuses a new shelf guest', () => {
    const scene = hostScene();
    const g = onShelf(scene, 'g', 'vase', { zone: 'b1z2', cell: 1 });
    const dims = new Map([...carrying(false), ...GUESTS]);
    const issues = validateScene(ROOM, withItems(scene, g), dims, { skipWalkway: true, templates: STORAGE_CATALOG }).issues;
    expect(issues.filter((i) => i.severity === 'BLOCK').map((i) => i.details?.reason)).toEqual(['host-disabled']);
  });

  it('without a template catalogue the shelf is not judged (no BLOCK from the cells)', () => {
    const scene = hostScene();
    const g = { ...onShelf(scene, 'g', 'vase', { zone: 'b1z2', cell: 1 }), shelf: { zone: 'b1z2', cell: 7 } };
    expect(validate(withItems(scene, g), {}).issues.filter((i) => i.itemIds.includes('g') && i.severity === 'BLOCK')).toEqual([]);
  });

  it('per-level overlap: guests on different cells or the top never overlap; two on one cell warn', () => {
    const scene = hostScene();
    const a = onShelf(scene, 'g1', 'vase', { zone: 'b1z2', cell: 1 });
    const b = onShelf(scene, 'g2', 'vase', { zone: 'b1z2', cell: 2 });
    const overlap = (s: SceneDocument) => validate(s).issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlap(withItems(scene, a, b))).toEqual([]);
    const host = hostItem(scene);
    const top: PlacedItem = { ...guestOf('g3', 'vase'), position: { x: a.position.x, y: host.position.y + STORAGE_PRESETS.bookcase.size.height, z: a.position.z }, rotationY: a.rotationY };
    expect(validate(withItems(scene, a, top)).issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(overlap(withItems(scene, a, top))).toEqual([]);
    expect(overlap(withItems(scene, a, { ...a, id: 'g4' }))).toHaveLength(1);
    // The spot search avoids the sibling.
    const c = onShelf(scene, 'g5', 'small', { zone: 'b1z2', cell: 1 }, [a]);
    expect(overlap(withItems(scene, a, c))).toEqual([]);
  });
});

describe('hosting policy (provisional, owner Q1/Q2/Q5)', () => {
  it('defaults: offered while open, floor on no fit, wardrobe shelves host', () => {
    expect(SHELF_HOSTING_POLICY).toEqual({ closedFronts: 'while-open', noFit: 'floor', wardrobeShelves: true });
    const open = { closedFront: false, moduleHasHang: false };
    const door = { closedFront: true, moduleHasHang: false };
    expect([shelfCellOffered(open, false), shelfCellOffered(door, false), shelfCellOffered(door, true)]).toEqual([true, false, true]);
    expect(shelfCellOffered(door, false, { ...SHELF_HOSTING_POLICY, closedFronts: 'always' })).toBe(true);
    expect(shelfCellOffered(door, true, { ...SHELF_HOSTING_POLICY, closedFronts: 'never' })).toBe(false);
  });

  it('wardrobeShelves: false leaves a wardrobe without hosting cells', () => {
    const wardrobe = hostItem(hostScene('wardrobe'));
    expect(storageShelfHost(wardrobe, STORAGE_CATALOG, POLY)!.cells.length).toBeGreaterThan(0);
    expect(storageShelfHost(wardrobe, STORAGE_CATALOG, POLY, { ...SHELF_HOSTING_POLICY, wardrobeShelves: false })!.cells).toEqual([]);
  });
});

describe('reseatShelfGuests (§3.5)', () => {
  const ctx = { room: ROOM, products: DIMS, templates: STORAGE_CATALOG };
  /** The host `a` of `scene` rebuilt with a new size/interior and re-derived, guests kept as they were. */
  function edited(scene: SceneDocument, size: Partial<{ height: number; width: number }>, interior?: StorageInterior): SceneDocument {
    const host = hostItem(scene);
    const config = { ...host.config!, ...size, ...(interior ? { interior } : {}) };
    const derived = deriveRuns(ROOM, { ...scene, items: [{ ...host, config }] }, DIMS, STORAGE_CATALOG).scene;
    expect(storageShelfHost(hostItem(derived), STORAGE_CATALOG, POLY), 'the edited host resolves').not.toBeNull();
    return { ...scene, items: scene.items.map((i) => (i.id === 'a' ? hostItem(derived) : i)) };
  }
  const ok = (scene: SceneDocument) => expect(validate(scene).issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  const byId = (scene: SceneDocument, id: string) => scene.items.find((i) => i.id === id)!;

  it('an unchanged host is a no-op (same objects); a second pass changes nothing (idempotent)', () => {
    const base = hostScene();
    const scene = withItems(base, onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 1 }));
    const same = reseatShelfGuests(scene, scene, ctx);
    expect(same.scene.items).toEqual(scene.items);
    expect(same.scene.items.every((item, k) => item === scene.items[k])).toBe(true);
    const after = edited(scene, { height: 2.2 });
    const once = reseatShelfGuests(scene, after, ctx);
    const twice = reseatShelfGuests(scene, once.scene, ctx);
    expect(twice.moved).toEqual([]);
    expect(twice.scene.items).toEqual(once.scene.items);
  });

  it('step 1: the host grows taller; the guest stays on its cell, at the new floor', () => {
    const base = hostScene();
    const g = onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 1 });
    const scene = withItems(base, g);
    const after = edited(scene, { height: 2.2 });
    const out = reseatShelfGuests(scene, after, ctx);
    const moved = byId(out.scene, 'g');
    expect(out.moved).toEqual(['g']);
    expect(moved.shelf).toEqual({ zone: 'b1z2', cell: 1 });
    expect(moved.position.y).toBeGreaterThan(g.position.y);
    expect([moved.position.x, moved.position.z]).toEqual([g.position.x, g.position.z]);
    expect(reasons(after, 'g')).toEqual(['base-height']);
    ok(out.scene);
  });

  it('step 1 (clamp): a narrower module keeps the cell and clamps x into it', () => {
    const base = hostScene();
    const g = onShelf(base, 'g', 'vase', { zone: 'b2z2', cell: 1 });
    const scene = withItems(base, { ...g, position: { ...g.position, x: g.position.x + 0.12 } });
    ok(scene);
    const out = reseatShelfGuests(scene, edited(scene, { width: 0.7 }), ctx);
    expect(byId(out.scene, 'g').shelf).toEqual({ zone: 'b2z2', cell: 1 });
    ok(out.scene);
  });

  it('step 2: fewer shelves; a guest on a cell that is gone moves to the cell of its bay with the nearest floor', () => {
    const base = hostScene();
    const g = onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 4 });
    const scene = withItems(base, g);
    const fewer: StorageInterior = {
      bays: STORAGE_PRESETS.bookcase.interior.bays.map((bay) => ({ zones: [bay.zones[0], { ...bay.zones[1], n: 2 }] })) as StorageInterior['bays'],
    };
    const after = edited(scene, {}, fewer);
    expect(reasons(after, 'g')).toEqual(['shelf-missing']);
    const out = reseatShelfGuests(scene, after, ctx);
    expect(out.moved).toEqual(['g']);
    expect(byId(out.scene, 'g').shelf).toEqual({ zone: 'b1z2', cell: 2 });
    ok(out.scene);
  });

  it('step 3: the zone becomes a hanging zone and no shelf of the bay holds it: the host top (shelf dropped)', () => {
    const base = hostScene();
    const scene = withItems(base, onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 1 }));
    const drawers: StorageInterior = {
      bays: [
        { zones: [STORAGE_PRESETS.bookcase.interior.bays[0].zones[0], { kind: 'HANG', front: 'OPEN' }] },
        STORAGE_PRESETS.bookcase.interior.bays[1],
      ] as StorageInterior['bays'],
    };
    const after = edited(scene, {}, drawers);
    const out = reseatShelfGuests(scene, after, ctx);
    const g = byId(out.scene, 'g');
    expect(out.moved).toEqual(['g']);
    expect(g.shelf).toBeUndefined();
    expect(g.parentItemId).toBe('a');
    expect(g.position.y).toBeCloseTo(STORAGE_PRESETS.bookcase.size.height, 6);
    ok(out.scene);
  });

  it('step 4: nothing holds it and the top does not carry: the floor in front of the host (policy floor), or removed (policy delete)', () => {
    const base = hostScene();
    const scene = withItems(base, onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 4 }));
    const after = edited(scene, {}, {
      bays: STORAGE_PRESETS.bookcase.interior.bays.map((bay) => ({ zones: [bay.zones[0], { kind: 'HANG', front: 'OPEN' }] })),
    } as StorageInterior);
    const noCarry = { ...ctx, products: new Map([...carrying(false), ...GUESTS]) };
    const out = reseatShelfGuests(scene, after, noCarry);
    expect(out.toFloor).toEqual(['g']);
    const g = byId(out.scene, 'g');
    expect(g).toMatchObject({ anchor: 'FLOOR', position: { y: 0 } });
    expect(g.parentItemId).toBeUndefined();
    expect(g.shelf).toBeUndefined();
    // In front of the host (wall 0 is z = 0; the host stands 0.35 m deep against it).
    expect(g.position.z).toBeGreaterThan(STORAGE_PRESETS.bookcase.size.depth + 0.05);
    const deleted = reseatShelfGuests(scene, after, { ...noCarry, policy: { ...SHELF_HOSTING_POLICY, noFit: 'delete' } });
    expect(deleted.removed).toEqual(['g']);
    expect(deleted.scene.items.map((i) => i.id)).toEqual(['a']);
  });

  it('step 4 at a room corner: a wide guest slides along the host front into the room instead of landing outside it', () => {
    const base = hostScene();
    const host = hostItem(base);
    const g = onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 4 });
    // Wall 0 starts at the room corner x = 0, where the run starts: the guest's x is the host's left end.
    const wide: PlacedItem = { ...g, productId: 'wide', position: { ...g.position, x: host.position.x - STORAGE_PRESETS.bookcase.size.width / 2 } };
    const scene = withItems(base, wide);
    const after = edited(scene, {}, {
      bays: STORAGE_PRESETS.bookcase.interior.bays.map((bay) => ({ zones: [bay.zones[0], { kind: 'HANG', front: 'OPEN' }] })),
    } as StorageInterior);
    const out = reseatShelfGuests(scene, after, { ...ctx, products: new Map([...carrying(false), ...GUESTS]) });
    expect(out.toFloor).toEqual(['g']);
    expect(byId(out.scene, 'g').position.x).toBeGreaterThanOrEqual(0.3 - 1e-9);
    ok(out.scene);
  });

  it('step 4: a product that may not stand on the floor is removed (provisional Q2), never left to BLOCK', () => {
    const base = hostScene();
    const g = onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 4 });
    const scene = withItems(base, { ...g, productId: 'lamp' });
    const after = edited(scene, {}, {
      bays: STORAGE_PRESETS.bookcase.interior.bays.map((bay) => ({ zones: [bay.zones[0], { kind: 'HANG', front: 'OPEN' }] })),
    } as StorageInterior);
    const out = reseatShelfGuests(scene, after, { ...ctx, products: new Map([...carrying(false), ...GUESTS]) });
    expect(out.toFloor).toEqual([]);
    expect(out.removed).toEqual(['g']);
    expect(out.scene.items.map((i) => i.id)).toEqual(['a']);
  });

  it('relevelled: only a change of level counts (a y re-level on the same cell does not)', () => {
    const base = hostScene();
    const scene = withItems(base, onShelf(base, 'g', 'vase', { zone: 'b1z2', cell: 4 }));
    const taller = reseatShelfGuests(scene, edited(scene, { height: 2.2 }), ctx);
    expect(taller.moved).toEqual(['g']);
    expect(taller.relevelled).toEqual([]);
    const fewer: StorageInterior = {
      bays: STORAGE_PRESETS.bookcase.interior.bays.map((bay) => ({ zones: [bay.zones[0], { ...bay.zones[1], n: 2 }] })) as StorageInterior['bays'],
    };
    const moved = reseatShelfGuests(scene, edited(scene, {}, fewer), ctx);
    expect(moved.relevelled).toEqual(['g']);
  });

  it('bonus: a top guest is re-levelled when the host grows taller', () => {
    const base = hostScene();
    const host = hostItem(base);
    const top: PlacedItem = { ...guestOf('g', 'vase'), position: { x: host.position.x, y: host.position.y + 2.0, z: host.position.z }, rotationY: host.rotationY };
    const scene = withItems(base, top);
    ok(scene);
    const out = reseatShelfGuests(scene, edited(scene, { height: 2.2 }), ctx);
    expect(out.moved).toEqual(['g']);
    expect(byId(out.scene, 'g').position.y).toBeCloseTo(2.2, 6);
    expect(byId(out.scene, 'g').shelf).toBeUndefined();
    ok(out.scene);
  });
});

describe('surfaceRayHit: shelf cells (§3.7, 09s-5)', () => {
  const scene = hostScene();
  const host = hostItem(scene);
  const cells = shelfHost(scene).cells;
  const cellOf = (zone: string, cell: number) => cells.find((c) => c.zone === zone && c.cell === cell)!;
  const spotOf = (zone: string, cell: number): SurfaceSpot => {
    const c = cellOf(zone, cell);
    return { hostId: 'a', shelf: { zone, cell }, cell: c, position: { x: host.position.x + (c.x[0] + c.x[1]) / 2, y: c.floorY, z: host.position.z }, rotationY: 0 };
  };
  const topY = host.position.y + STORAGE_PRESETS.bookcase.size.height;
  const top: SurfaceSpot = { hostId: 'a', position: { x: host.position.x, y: topY, z: host.position.z }, rotationY: 0 };
  const open = cells.filter((c) => !c.closedFront).map((c) => spotOf(c.zone, c.cell));
  /** A ray from 2 m in front of the host (rotation 0: front is +Z) aimed at host-local (lx, y) on the carcass front. */
  const ray = (lx: number, y: number, from = { dy: 0.3, dz: 2 }) => {
    const target = { x: host.position.x + lx, y, z: host.position.z + 0.175 };
    const origin = { x: target.x, y: target.y + from.dy, z: target.z + from.dz };
    const d = { x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z };
    const n = Math.hypot(d.x, d.y, d.z);
    return [origin, { x: d.x / n, y: d.y / n, z: d.z / n }] as const;
  };
  const hit = (spots: SurfaceSpot[], r: ReturnType<typeof ray>, body = true) => surfaceRayHit(r[0], r[1], spots, scene.items, DIMS, POLY, { body });

  it('a front tap into a cell picks that cell, projected onto its floor at the shelf front', () => {
    const c = cellOf('b1z2', 2);
    const r = ray(-0.2, (c.floorY + c.ceilingY) / 2);
    const entry = shelfCellRayEntry(r[0], r[1], c)!;
    expect(entry.position.y).toBeCloseTo(c.floorY, 9);
    expect(entry.position.z).toBeCloseTo(host.position.z + c.z[1], 9);
    for (const body of [false, true]) {
      const h = hit([top, ...open], r, body)!;
      expect(h.shelf).toEqual({ zone: 'b1z2', cell: 2 });
      expect(h.position.y).toBeCloseTo(c.floorY, 9);
    }
  });

  it('a body tap on a shelf edge or divider picks the nearest offered cell; a closed front far from any falls back to the top', () => {
    const upper = cellOf('b1z2', 3);
    // Inside the shelf panel just under cell 3: nearer cell 3's floor than cell 2's ceiling.
    expect(hit([top, ...open], ray(-0.2, upper.floorY - 0.003))!.shelf).toEqual({ zone: 'b1z2', cell: 3 });
    // On the middle divider (local x = 0), at cell b2z2:1 height: the nearer bay's cell (tie -> the first listed).
    const right = cellOf('b2z2', 1);
    expect(hit([top, ...open], ray(0.006, (right.floorY + right.ceilingY) / 2))!.shelf).toEqual({ zone: 'b2z2', cell: 1 });
    // The closed door cells of b1z1 are not offered: a tap on that door goes to the top spot (as before 09s).
    const door = cellOf('b1z1', 0);
    const onDoor = hit([top, ...open], ray(-0.2, door.floorY + 0.05))!;
    expect(onDoor.shelf).toBeUndefined();
    expect(onDoor.body).toBe(true);
    expect(onDoor.position).toEqual(top.position);
    // Without a top spot the nearest offered cell takes it, at any distance.
    expect(hit(open, ray(-0.2, door.floorY + 0.05))!.shelf).toEqual({ zone: 'b1z2', cell: 0 });
  });

  it('a tap from above on the top still hits the top plane; a drag ray between two cells hits nothing', () => {
    const fromAbove = surfaceRayHit({ x: host.position.x, y: topY + 1, z: host.position.z + 0.3 }, { x: 0, y: -0.958, z: -0.287 }, [top, ...open], scene.items, DIMS, POLY, { body: true })!;
    expect(fromAbove.shelf).toBeUndefined();
    expect(fromAbove.position.y).toBeCloseTo(topY, 9);
    const upper = cellOf('b1z2', 3);
    expect(hit(open, ray(-0.2, upper.floorY - 0.009, { dy: 0, dz: 2 }), false)).toBeNull();
  });

  it('surfaceSpotIndex tells the top from each cell of one host', () => {
    const spots = [top, ...open];
    expect(surfaceSpotIndex(spots, 'a')).toBe(0);
    expect(surfaceSpotIndex(spots, 'a', { zone: 'b1z2', cell: 2 })).toBe(spots.findIndex((s) => s.shelf?.zone === 'b1z2' && s.shelf.cell === 2));
    expect(surfaceSpotIndex(spots, 'a', { zone: 'b1z1', cell: 0 })).toBe(-1);
  });

  it('seatShelfGuest pulls a guest at the shelf front back inside the cell', () => {
    const c = cellOf('b1z2', 1);
    const seat = seatShelfGuest(c, { cx: host.position.x - 0.2, cz: host.position.z + c.z[1], width: 0.15, depth: 0.15, rotationY: 0 }, 0.25)!;
    expect(seat.y).toBeCloseTo(c.floorY, 9);
    expect(seat.z - host.position.z).toBeLessThanOrEqual(c.z[1] + 0.02 - 0.075 + 1e-9);
    expect(seatShelfGuest(c, { cx: host.position.x - 0.2, cz: host.position.z, width: 0.15, depth: 0.15, rotationY: 0 }, 0.6)).toBeNull();
  });
});
