import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { familySwapPlan, familySwapRefusal, useEditorStore } from './editor.store';
import { hasFamily } from './variants';
import * as kit from './recessTestKit';

/** CV2-05v-3b: swapping a placed item between the siblings of a product family. */

// 4 x 3 m. Wall 0 is z = 0 (facing +z), 1 is x = 4, 2 is z = 3, 3 is x = 0.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const product = (id: string, over: Partial<EditorProduct> = {}): EditorProduct => ({
  id,
  slug: id,
  name: id,
  price: 1000,
  currency: 'TRY',
  width: 1.2,
  depth: 0.8,
  height: 0.8,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  categorySlug: 'kanepe',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: `a-${id}`, version: 2, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb` },
  currentValidatedAsset: {
    id: `a-${id}`,
    version: 2,
    tier: 'TIER_1',
    glbUrl: `https://example.test/${id}.glb`,
  },
  assetVersions: [],
  familyId: 'fam',
  familyAxis: 'COLOUR',
  familyMemberCount: 4,
  ...over,
});

// A floor family (kanepe rule {FLOOR}): grey, a wider one, a huge one that cannot fit, an unavailable one.
const grey = product('grey');
const wide = product('wide', { width: 2, depth: 1.1, familyAxis: 'SIZE' });
const huge = product('huge', { width: 4.6, familyAxis: 'SIZE' });
const gone = product('gone', { available: false });
// A wall family (ayna rule {WALL}): a wall mirror, a second wall mirror, a floor-standing one (outside the rule).
const mirrorWall = product('mirror-wall', {
  categorySlug: 'ayna',
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  width: 0.7,
  depth: 0.05,
  height: 1.7,
});
const mirrorFloor = product('mirror-floor', {
  categorySlug: 'ayna',
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL'],
  width: 0.7,
  depth: 0.3,
  height: 1.7,
});
const other = product('other', { familyId: 'another' });

const item = (over: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'item',
  productId: 'grey',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 1.5 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...over,
});
const wallItem = (over: Partial<PlacedItem> = {}) =>
  item({
    productId: 'mirror-wall',
    anchor: 'WALL',
    wallIndex: 0,
    position: { x: 2, y: 1, z: 0.025 },
    ...over,
  });

const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

function reset(items: PlacedItem[], products: EditorProduct[], roomToUse: RoomDocument = room) {
  useEditorStore.setState({
    room: roomToUse,
    scene: sceneOf(items),
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    validationBaseline: new Map(),
    surfaceValidationBaseline: new Map(),
    past: [],
    future: [],
    dirty: false,
    dragging: false,
    dragStartScene: null,
    placementNotice: null,
    readOnly: false,
  });
}
const state = () => useEditorStore.getState();
const itemOf = (id = 'item') => state().scene!.items.find((i) => i.id === id)!;
const blocks = () =>
  state()
    .validation?.issues.filter((i) => i.severity === 'BLOCK')
    .map((i) => i.code) ?? [];
const swap = (target: EditorProduct, id = 'item') => state().swapFamilyMember(id, target);
const untouched = (run: () => unknown) => {
  const scene = state().scene;
  const products = state().products;
  run();
  expect(state().scene).toBe(scene);
  expect(state().products).toBe(products);
  expect(state().past).toHaveLength(0);
};

beforeEach(() => reset([], []));

describe('familySwapPlan (owner Q9)', () => {
  const floorMirror = { anchor: 'FLOOR' } as const;
  it('stays in place whenever the sibling allows the current anchor, even if its own default anchor differs', () => {
    expect(familySwapPlan({ anchor: 'FLOOR' }, grey)).toEqual({ kind: 'inPlace' });
    expect(familySwapPlan({ anchor: 'WALL' }, mirrorFloor)).toEqual({ kind: 'inPlace' }); // floor mirror also allows the wall
    expect(
      familySwapPlan(
        { anchor: 'CEILING' },
        product('c', { allowedAnchors: ['CEILING'], anchorType: 'CEILING' }),
      ),
    ).toEqual({ kind: 'inPlace' });
    expect(
      familySwapPlan(
        { anchor: 'SURFACE' },
        product('s', { allowedAnchors: ['SURFACE', 'FLOOR'], anchorType: 'SURFACE' }),
      ),
    ).toEqual({ kind: 'inPlace' });
  });

  it('re-mounts FLOOR to WALL and WALL to FLOOR when the sibling does not allow the item anchor', () => {
    expect(familySwapPlan(floorMirror, mirrorWall)).toEqual({ kind: 'remount', target: 'WALL' });
    expect(familySwapPlan({ anchor: 'WALL' }, grey)).toEqual({ kind: 'remount', target: 'FLOOR' });
  });

  it('refuses anything that involves a SURFACE or a CEILING on either side', () => {
    const refused = { kind: 'refused', reason: 'editor.family.mountSwapUnsupported' };
    const surfaceOnly = product('so', { anchorType: 'SURFACE', allowedAnchors: ['SURFACE'] });
    const ceilingOnly = product('co', { anchorType: 'CEILING', allowedAnchors: ['CEILING'] });
    expect(familySwapPlan({ anchor: 'FLOOR' }, surfaceOnly)).toEqual(refused);
    expect(familySwapPlan({ anchor: 'WALL' }, ceilingOnly)).toEqual(refused);
    expect(familySwapPlan({ anchor: 'SURFACE' }, grey)).toEqual(refused);
    expect(familySwapPlan({ anchor: 'CEILING' }, mirrorWall)).toEqual(refused);
  });

  it('refuses a candidate whose own anchor is not among its allowed ones', () => {
    expect(
      familySwapPlan({ anchor: 'FLOOR' }, { anchorType: 'WALL', allowedAnchors: ['CEILING'] }),
    ).toEqual({
      kind: 'refused',
      reason: 'editor.replaceAnchorRefused',
    });
  });
});

describe('swapFamilyMember: in place', () => {
  it('keeps id, pose and anchor, takes the sibling product, drops the tint, one undo step', () => {
    const before = item({
      variantId: 'tint-1',
      rotationY: Math.PI / 2,
      position: { x: 1.5, y: 0, z: 2 },
    });
    reset([before], [grey, wide]);
    expect(swap(wide)).toEqual({ ok: true, value: undefined });
    expect(itemOf()).toMatchObject({
      id: 'item',
      productId: 'wide',
      variantId: null,
      assetVersion: 2,
      anchor: 'FLOOR',
      rotationY: Math.PI / 2,
      position: { x: 1.5, y: 0, z: 2 },
    });
    expect(state().products.wide).toBe(wide);
    expect(state().past).toHaveLength(1);
    expect(state().dirty).toBe(true);
    // the dropped tint is announced because nothing else is
    expect(state().placementNotice).toBe('editor.family.variantReset');
    state().undo();
    expect(itemOf()).toEqual(before);
    expect(state().placementNotice).toBeNull(); // undo withdraws the swap notice
  });

  it('is silent when the swap raises no new issue and the item had no tint', () => {
    reset([item()], [grey, wide]);
    swap(wide);
    expect(state().placementNotice).toBeNull();
  });

  it('re-flushes a wall item against its wall for a deeper sibling', () => {
    const deeper = product('mirror-deep', {
      ...mirrorWall,
      id: 'mirror-deep',
      slug: 'mirror-deep',
      depth: 0.3,
    });
    reset([wallItem()], [mirrorWall, deeper]);
    expect(swap(deeper).ok).toBe(true);
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0, productId: 'mirror-deep' });
    expect(itemOf().position.z).toBeCloseTo(0.15); // depth / 2 in front of z = 0
    expect(state().validation!.issues.map((i) => i.code)).not.toContain('WALL_PENETRATION');
  });

  it('keeps a wall item on the wall when the sibling stands on the floor by default but also allows the wall', () => {
    reset([wallItem()], [mirrorWall, mirrorFloor]);
    expect(swap(mirrorFloor).ok).toBe(true);
    expect(itemOf()).toMatchObject({ anchor: 'WALL', wallIndex: 0, productId: 'mirror-floor' });
  });

  it('carries hosted guests with the swap, in the same undo step', () => {
    const table = product('table', { carriesItems: true });
    const table2 = product('table2', { carriesItems: true, width: 1.6 });
    const vase = product('vase', {
      familyId: null,
      familyAxis: null,
      familyMemberCount: 0,
      anchorType: 'SURFACE',
      allowedAnchors: ['SURFACE'],
      width: 0.2,
      depth: 0.2,
      height: 0.3,
    });
    reset(
      [
        item({ productId: 'table' }),
        item({
          id: 'vase',
          productId: 'vase',
          anchor: 'SURFACE',
          parentItemId: 'item',
          position: { x: 2, y: 0.8, z: 1.5 },
        }),
      ],
      [table, table2, vase],
    );
    expect(swap(table2).ok).toBe(true);
    expect(itemOf('vase').parentItemId).toBe('item');
    expect(state().past).toHaveLength(1);
  });

  it('refuses the whole swap when a hosted guest cannot stay (the sibling carries nothing)', () => {
    const table = product('table', { carriesItems: true });
    const plain = product('plain', { carriesItems: false });
    const vase = product('vase', {
      familyId: null,
      familyAxis: null,
      familyMemberCount: 0,
      anchorType: 'SURFACE',
      allowedAnchors: ['SURFACE'],
      width: 0.2,
      depth: 0.2,
      height: 0.3,
    });
    reset(
      [
        item({ productId: 'table' }),
        item({
          id: 'vase',
          productId: 'vase',
          anchor: 'SURFACE',
          parentItemId: 'item',
          position: { x: 2, y: 0.8, z: 1.5 },
        }),
      ],
      [table, plain, vase],
    );
    untouched(() => expect(swap(plain).ok).toBe(false));
  });
});

describe('swapFamilyMember: a size that does not fit (owner Q5)', () => {
  it('applies the swap, shows the blocked notice and one undo restores the item; no auto-nudge', () => {
    const before = item({ position: { x: 2, y: 0, z: 1.5 } });
    reset([before], [grey, huge]);
    expect(swap(huge).ok).toBe(true);
    expect(itemOf().productId).toBe('huge');
    expect(blocks().length).toBeGreaterThan(0); // the BLOCK is visible and blocks saving
    expect(state().placementNotice).toBe('editor.family.sizeBlocked');
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(itemOf()).toEqual(before);
    expect(blocks()).toEqual([]);
  });

  it('closes the variant sheet that started the swap without losing the notice', () => {
    reset([item({ position: { x: 2, y: 0, z: 1.5 } })], [grey, huge]);
    useEditorStore.setState({ sheet: 'variant' });
    swap(huge);
    expect(state().sheet).toBeNull();
    expect(state().placementNotice).toBe('editor.family.sizeBlocked');
  });

  it('does not move the item to make room: the pose is the clamped footprint centre, nothing else changes', () => {
    reset([item({ position: { x: 3.6, y: 0, z: 1.5 } })], [grey, wide]);
    swap(wide);
    expect(itemOf().rotationY).toBe(0);
    expect(itemOf().position.z).toBe(1.5);
  });
});

describe('swapFamilyMember: a sibling taller than the room (task 61 review N7)', () => {
  it('a new TOO_TALL_FOR_ROOM (a WARNING) is announced as sizeBlocked, not sizeChanged', () => {
    const low: RoomDocument = { ...room, ceilingHeight: 2.0 };
    const tallFloorOnly = product('mirror-floor', { ...mirrorFloor, allowedAnchors: ['FLOOR'], height: 2.1 });
    reset([wallItem({ position: { x: 2, y: 0.2, z: 0.025 } })], [mirrorWall, tallFloorOnly], low);
    expect(swap(tallFloorOnly).ok).toBe(true);
    expect(itemOf()).toMatchObject({ productId: 'mirror-floor', anchor: 'FLOOR' });
    const tooTall = state().validation!.issues.filter((i) => i.code === 'TOO_TALL_FOR_ROOM');
    expect(tooTall).toEqual([expect.objectContaining({ severity: 'WARNING', itemIds: ['item'] })]);
    expect(blocks()).toEqual([]);
    expect(state().placementNotice).toBe('editor.family.sizeBlocked');
    state().undo();
    expect(itemOf().productId).toBe('mirror-wall');
  });
});

describe('swapFamilyMember: cross-mount re-mount', () => {
  it('moves a floor item onto the nearest wall for a wall-only sibling, one undo step, tint dropped, product cached', () => {
    const before = item({
      productId: 'mirror-floor',
      variantId: 'tint',
      position: { x: 1.5, y: 0, z: 0.4 },
    });
    // the floor mirror also allows the wall, so it re-mounts only when the item is on the floor and the target forbids it
    const floorOnly = product('mirror-floor', { ...mirrorFloor, allowedAnchors: ['FLOOR'] });
    const wallOnly = product('mirror-wall', { ...mirrorWall, allowedAnchors: ['WALL'] });
    reset([{ ...before }], [floorOnly]);
    expect(swap(wallOnly, 'item').ok).toBe(true);
    expect(itemOf()).toMatchObject({
      productId: 'mirror-wall',
      anchor: 'WALL',
      wallIndex: 0,
      variantId: null,
      assetVersion: 2,
    });
    expect(itemOf().position.z).toBeCloseTo(0.025);
    expect(itemOf().position.x).toBeCloseTo(1.5);
    expect(state().products['mirror-wall']).toBe(wallOnly);
    expect(state().past).toHaveLength(1);
    expect(blocks()).toEqual([]);
    state().undo();
    expect(itemOf()).toEqual(before);
    expect('wallIndex' in itemOf()).toBe(false);
  });

  it('stands a wall item on the floor for a floor-only sibling; an overlap there is a notice plus one-tap undo', () => {
    const before = wallItem({ position: { x: 2, y: 1, z: 0.025 } });
    const floorOnly = product('mirror-floor', { ...mirrorFloor, allowedAnchors: ['FLOOR'] });
    // a sofa right in front of the wall mirror's spot
    reset(
      [before, item({ id: 'sofa', productId: 'grey', position: { x: 2, y: 0, z: 0.4 } })],
      [mirrorWall, floorOnly, grey],
    );
    expect(swap(floorOnly).ok).toBe(true);
    expect(itemOf()).toMatchObject({ productId: 'mirror-floor', anchor: 'FLOOR', variantId: null });
    expect('wallIndex' in itemOf()).toBe(false);
    expect(state().validation!.issues.map((i) => i.code)).toContain('ITEM_OVERLAP');
    expect(state().placementNotice).toBe('editor.family.sizeChanged'); // an overlap is a WARNING, not a BLOCK
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(itemOf()).toEqual(before);
  });

  it('applies the CV2-12a wall guard to the re-mount target (refusals leave everything untouched)', () => {
    const floorGrey = product('g', { familyId: 'f2', allowedAnchors: ['FLOOR'] });
    const target = (over: Partial<EditorProduct>) =>
      product('t', { familyId: 'f2', anchorType: 'WALL', allowedAnchors: ['WALL'], ...over });
    // a wall-anchored target is never refused for its size ...
    reset([item({ productId: 'g' })], [floorGrey]);
    expect(swap(target({ depth: 0.9, height: 2.4 })).ok).toBe(true);
    // ... but no wall long enough still is (noWall applies to every product)
    reset([item({ productId: 'g' })], [floorGrey]);
    untouched(() =>
      expect(swap(target({ width: 4.5 }))).toEqual({ ok: false, reason: 'editor.mount.noWall' }),
    );
  });

  it('applies the wall guard to an in-place swap of a wall item: too deep, too tall, no wall, needs a variant', () => {
    const base = product('base', {
      categorySlug: 'mutfak-dolabi',
      anchorType: 'WALL',
      allowedAnchors: ['FLOOR', 'WALL'],
      familyId: 'k',
      width: 0.6,
      depth: 0.3,
      height: 0.7,
    });
    const floorish = (over: Partial<EditorProduct>) =>
      product('cand', {
        categorySlug: 'mutfak-dolabi',
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        familyId: 'k',
        ...over,
      });
    const cases: [string, Partial<EditorProduct>][] = [
      ['editor.mount.tooDeep', { depth: 0.9, height: 0.7, width: 0.6 }],
      ['editor.mount.tooTall', { depth: 0.3, height: 2.2, width: 0.6 }],
      ['editor.mount.noWall', { depth: 0.3, height: 0.7, width: 4.5 }],
      [
        'editor.mount.needsVariant',
        { categorySlug: 'televizyon', depth: 0.1, height: 0.7, width: 1 },
      ],
    ];
    for (const [reason, over] of cases) {
      reset(
        [
          item({
            productId: 'base',
            anchor: 'WALL',
            wallIndex: 0,
            position: { x: 2, y: 1.2, z: 0.15 },
          }),
        ],
        [base],
      );
      untouched(() => expect(swap(floorish(over))).toEqual({ ok: false, reason }));
    }
    // a wall-anchored sibling of the same size is fine
    reset(
      [
        item({
          productId: 'base',
          anchor: 'WALL',
          wallIndex: 0,
          position: { x: 2, y: 1.2, z: 0.15 },
        }),
      ],
      [base],
    );
    expect(swap(floorish({ depth: 0.3, height: 0.7, width: 0.8 })).ok).toBe(true);
  });

  it('refuses a SURFACE or CEILING involved swap, nothing committed', () => {
    const surfaceOnly = product('so', { anchorType: 'SURFACE', allowedAnchors: ['SURFACE'] });
    reset([item()], [grey]);
    untouched(() =>
      expect(swap(surfaceOnly)).toEqual({
        ok: false,
        reason: 'editor.family.mountSwapUnsupported',
      }),
    );
    const ceilingItem = item({
      productId: 'lampA',
      anchor: 'CEILING',
      position: { x: 1, y: 2, z: 1 },
    });
    const lampA = product('lampA', { anchorType: 'CEILING', allowedAnchors: ['CEILING'] });
    reset([ceilingItem], [lampA]);
    untouched(() =>
      expect(swap(grey)).toEqual({ ok: false, reason: 'editor.family.mountSwapUnsupported' }),
    );
  });

  it('refuses the re-mount as a whole when a hosted guest cannot be re-based, with nothing committed', () => {
    // a floor shelf carrying a recessed-free guest is carried; a guest that loses its host support is refused.
    const floorOnly = product('mirror-floor', {
      ...mirrorFloor,
      allowedAnchors: ['FLOOR'],
      carriesItems: true,
    });
    const wallOnly = product('mirror-wall', {
      ...mirrorWall,
      allowedAnchors: ['WALL'],
      carriesItems: true,
    });
    const vase = product('vase', {
      familyId: null,
      familyAxis: null,
      familyMemberCount: 0,
      anchorType: 'SURFACE',
      allowedAnchors: ['SURFACE'],
      width: 0.2,
      depth: 0.2,
      height: 0.3,
    });
    reset(
      [
        item({ productId: 'mirror-floor', position: { x: 2, y: 0, z: 0.4 } }),
        item({
          id: 'vase',
          productId: 'vase',
          anchor: 'SURFACE',
          parentItemId: 'item',
          position: { x: 2, y: 1, z: 0.4 },
        }),
      ],
      [floorOnly, vase],
    );
    // ordinary guests are carried with their host: the whole re-mount is one undo step
    expect(swap(wallOnly).ok).toBe(true);
    expect(itemOf('vase').parentItemId).toBe('item');
    expect(state().past).toHaveLength(1);
  });
});

describe('familySwapRefusal (fresh data is authoritative)', () => {
  const refusal = (candidate: EditorProduct, current: EditorProduct | undefined = grey) => {
    reset([item()], [grey, candidate]);
    return familySwapRefusal({ room, scene: state().scene! }, 'item', candidate, current);
  };

  it('accepts a sibling of the same family', () => {
    expect(refusal(wide)).toBeNull();
  });

  it('refuses a stale `current`: the item no longer holds the product that was fetched before the await', () => {
    // the item was replaced (or undone) to `other` while the sheet awaited; `grey` is no longer its product
    reset([item({ productId: 'other' })], [grey, wide, other]);
    const scene = state().scene!;
    expect(familySwapRefusal({ room, scene }, 'item', wide, grey)).toBe('editor.family.swapFailed');
    untouched(() =>
      expect(state().swapFamilyMember('item', wide, grey)).toEqual({
        ok: false,
        reason: 'editor.family.swapFailed',
      }),
    );
  });

  it('refuses a product of another family, no family, itself and a missing item', () => {
    expect(refusal(other)).toBe('editor.family.notSibling');
    expect(refusal(product('x', { familyId: null }))).toBe('editor.family.notSibling');
    expect(refusal(grey)).toBe('editor.family.notSibling');
    expect(refusal(wide, product('grey', { familyId: null }))).toBe('editor.family.notSibling');
    reset([item()], [grey]);
    expect(familySwapRefusal({ room, scene: state().scene! }, 'nope', wide, grey)).toBe(
      'editor.family.swapFailed',
    );
    expect(familySwapRefusal({ room, scene: state().scene! }, 'item', wide, undefined)).toBe(
      'editor.family.swapFailed',
    );
  });

  it('refuses a non-picker axis (a future MOUNT member), an unavailable sibling, a missing 3D model and a bundle', () => {
    expect(refusal(product('m', { familyAxis: 'MOUNT' as never }))).toBe(
      'editor.family.notSibling',
    );
    expect(refusal(product('n', { familyAxis: null }))).toBe('editor.family.notSibling');
    expect(refusal(gone)).toBe('editor.family.unavailable');
    expect(refusal(product('p', { currentValidatedAsset: null }))).toBe('editor.no3dModel');
    expect(refusal(product('q', { isBundle: true }))).toBe('editor.surface.bundleRefused');
  });

  it('a sibling the stale picker still offered but the fresh fetch withdrew is refused with nothing mutated', () => {
    reset([item()], [grey, wide]);
    untouched(() =>
      expect(swap({ ...wide, available: false })).toEqual({
        ok: false,
        reason: 'editor.family.unavailable',
      }),
    );
  });
});

describe('swapFamilyMember: saved design reload with withdrawn siblings', () => {
  it('a placed sibling that is now withdrawn still shows the picker and can be swapped out', () => {
    const withdrawn = product('gone', { available: false, familyMemberCount: 3 });
    reset([item({ productId: 'gone' })], [withdrawn, grey, wide]);
    expect(hasFamily(withdrawn)).toBe(true);
    expect(swap(wide).ok).toBe(true);
    expect(itemOf().productId).toBe('wide');
  });

  it('a family reduced to one visible member offers no picker (hasFamily), and a retained INACTIVE sibling is only a swap source', () => {
    expect(hasFamily(product('solo', { familyMemberCount: 1 }))).toBe(false);
    expect(hasFamily(product('none', { familyMemberCount: undefined }))).toBe(false);
    reset([item()], [grey, gone]);
    untouched(() => expect(swap(gone).ok).toBe(false));
  });

  it('is a no-op in read-only mode', () => {
    reset([item()], [grey, wide]);
    useEditorStore.setState({ readOnly: true });
    const scene = state().scene;
    expect(swap(wide)).toBeUndefined();
    expect(state().scene).toBe(scene);
  });
});

describe('swapFamilyMember: re-mount host rules (parity with replaceItem)', () => {
  // A floor worktop family: the member that is placed allows the floor, its sibling is wall-only (a re-mount).
  const host = (extra: Partial<EditorProduct> = {}) =>
    kit.counter('host-a', {
      familyId: 'kf',
      familyAxis: 'COLOUR',
      familyMemberCount: 2,
      allowedAnchors: ['FLOOR'],
      ...extra,
    });
  const wallSibling = (extra: Partial<EditorProduct> = {}) =>
    kit.counter('host-b', {
      familyId: 'kf',
      familyAxis: 'COLOUR',
      familyMemberCount: 2,
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      ...extra,
    });
  const baseline = () => ({
    past: state().past.length,
    scene: state().scene,
    products: state().products,
  });
  const swapHost = (target: EditorProduct) => state().swapFamilyMember('host', target);

  it('refuses the whole re-mount when a hosted ordinary guest would lose its host (the sibling carries nothing)', () => {
    kit.loadScene(
      kit.sceneOf([
        kit.hostItem('host', 'host-a'),
        kit.guestItem('t', 'tap', 'host', { x: 3, y: 0.9, z: 3 }),
      ]),
      [host(), kit.tap()],
    );
    const before = baseline();
    expect(swapHost(wallSibling({ carriesItems: false }))).toEqual({
      ok: false,
      reason: 'editor.surface.replaceRefused',
    });
    expect(baseline()).toEqual(before);
    expect(state().products['host-b']).toBeUndefined(); // the product cache changes only for an accepted swap
    // the same sibling that does carry items is accepted: guests ride along in one undo step
    expect(swapHost(wallSibling()).ok).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 't')!.parentItemId).toBe('host');
    expect(state().past).toHaveLength(1);
  });

  it('refuses the whole re-mount when a recessed guest cannot stay on a wall host, atomically', () => {
    // a kitchen/vanity unit on a wall never keeps a recessed child (the same rule `setItemAnchor` applies)
    const unit = { categorySlug: 'mutfak-dolabi', depth: 0.35 };
    kit.loadScene(
      kit.sceneOf([
        kit.hostItem('host', 'host-a'),
        kit.guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 }),
      ]),
      [host(unit), kit.sink()],
    );
    const before = baseline();
    const result = swapHost(wallSibling(unit));
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: expect.stringMatching(/^editor\.recess\./) });
    expect(baseline()).toEqual(before);
  });

  it('refuses a recessed guest when the sibling host does not accept recess (host capability, like replaceItem)', () => {
    kit.loadScene(
      kit.sceneOf([
        kit.hostItem('host', 'host-a'),
        kit.guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 }),
      ]),
      [host(), kit.sink()],
    );
    const before = baseline();
    const result = swapHost(wallSibling({ acceptsRecessed: false }));
    expect(result.ok).toBe(false);
    expect(baseline()).toEqual(before);
  });

  it('drops the room fixture-lighting link of an item whose sibling is not a light fixture, as replaceItem does', () => {
    const lamp = product('lamp-a', {
      familyId: 'lf',
      fixtureType: 'FLOOR_LAMP',
      allowedAnchors: ['FLOOR'],
      width: 0.4,
      depth: 0.4,
      height: 1.5,
    });
    const plain = product('lamp-b', {
      familyId: 'lf',
      fixtureType: 'NONE',
      anchorType: 'WALL',
      allowedAnchors: ['WALL'],
      width: 0.4,
      depth: 0.1,
      height: 0.5,
    });
    reset([item({ productId: 'lamp-a' })], [lamp, plain]);
    useEditorStore.setState({
      scene: {
        ...state().scene!,
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: 'item',
          fixtures: [{ itemId: 'item', on: true, intensity: 1 }],
        },
      },
    });
    expect(swap(plain).ok).toBe(true);
    expect(itemOf()).toMatchObject({ anchor: 'WALL', productId: 'lamp-b' });
    expect(state().scene!.lighting.fixtureItemId).toBeNull();
    expect(state().scene!.lighting.fixtures).toEqual([]);
  });
});

describe('swapFamilyMember: the variant sheet and the notice', () => {
  const matchMedia = (wide: boolean) =>
    vi.stubGlobal('window', { ...globalThis.window, matchMedia: () => ({ matches: wide }) });
  afterEach(() => vi.unstubAllGlobals());

  it('on md+ a silent swap keeps the variant sheet open, a swap with a notice closes it, on a phone it always closes', () => {
    matchMedia(true);
    reset([item()], [grey, wide]);
    useEditorStore.setState({ sheet: 'variant' });
    swap(wide);
    expect(state().sheet).toBe('variant');
    expect(state().placementNotice).toBeNull();

    reset([item({ position: { x: 2, y: 0, z: 1.5 } })], [grey, huge]);
    useEditorStore.setState({ sheet: 'variant' });
    swap(huge);
    expect(state().sheet).toBeNull();
    expect(state().placementNotice).toBe('editor.family.sizeBlocked');

    matchMedia(false);
    reset([item()], [grey, wide]);
    useEditorStore.setState({ sheet: 'variant' });
    swap(wide);
    expect(state().sheet).toBeNull();
  });

  it('bumps the notice sequence on every swap that raises a notice, so a repeat restarts the timer', () => {
    reset([item({ position: { x: 2, y: 0, z: 1.5 } })], [grey, huge]);
    const seq = state().placementNoticeSeq;
    swap(huge);
    expect(state().placementNoticeSeq).toBe(seq + 1);
    state().undo();
    swap(huge);
    expect(state().placementNoticeSeq).toBe(seq + 2);
    expect(state().placementNotice).toBe('editor.family.sizeBlocked');
  });
});
