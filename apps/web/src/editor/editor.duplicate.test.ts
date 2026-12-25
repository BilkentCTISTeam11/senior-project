import { beforeEach, describe, expect, it } from 'vitest';
import {
  emptyScene,
  type PlacedItem,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { findDuplicatePlacement, useEditorStore } from './editor.store';
import { placeDecision } from './placementLimit';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const product = (id: string, patch: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 0.8,
  height: 0.8,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: `asset-${id}`, version: 1, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb` },
  assetVersions: [],
  ...patch,
});

const chair = product('chair');
const spot = product('spot', { anchorType: 'CEILING', fixtureType: 'SPOT', width: 0.09, depth: 0.09, height: 0.06 });
const mirror = product('mirror', { anchorType: 'WALL', width: 0.5, depth: 0.05, height: 1.2 });
const curtain = product('curtain', { anchorType: 'WALL', categorySlug: 'perde', width: 1, depth: 0.1, height: 2.1 });
const table = product('table', { width: 2, depth: 1.2, height: 0.75, carriesItems: true });
const lamp = product('lamp', { anchorType: 'SURFACE', width: 0.2, depth: 0.2, height: 0.3 });
const huge = product('huge', { width: 5.9, depth: 4.9, height: 0.5 });
const products = [chair, spot, mirror, curtain, table, lamp, huge];

const placed = (id: string, productId: string, position: PlacedItem['position'], patch: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...patch,
});

const load = (scene: SceneDocument, r: RoomDocument = room) =>
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: r, scene, products });
const state = () => useEditorStore.getState();
const itemOf = (id: string) => state().scene!.items.find((i) => i.id === id)!;
/** Duplicate with the plan limit EditorPage would have set (null: unlimited). */
const duplicate = (id: string, limit: number | null = null) => {
  useEditorStore.setState({ placementLimit: limit });
  return state().duplicateItem(id);
};
const duplicated = (id: string, limit: number | null = null) => {
  const result = duplicate(id, limit);
  if (!result.ok) throw new Error(`duplicate refused: ${result.reason}`);
  return result.value;
};

beforeEach(() => useEditorStore.setState({ placementNotice: null, readOnly: false }));

describe('duplicateItem (58-A)', () => {
  it('copies the product, variant, pose and fixture overrides into a new selected MANUAL item, in one undo step', () => {
    load({
      ...emptyScene('r'),
      items: [
        placed('c', 'chair', { x: 2, y: 0, z: 2.5 }, { variantId: 'oak', origin: 'AI' }),
        placed('l', 'lamp', { x: 2, y: 0.8, z: 2.5 }, { anchor: 'SURFACE', parentItemId: 'c' }),
      ],
      lighting: {
        preset: 'DAYLIGHT',
        fixtureItemId: 'c',
        fixtures: [{ itemId: 'c', on: false, intensity: 0.5, colorTemp: 3000 }],
      },
    });
    const pastBefore = state().past.length;
    const before = state().scene!;
    const id = duplicated('c');
    const copy = itemOf(id);
    expect(id).not.toBe('c');
    expect(copy).toMatchObject({ productId: 'chair', variantId: 'oak', rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
    // The nearest free spot: one width (1 m) + 0.1 m along the item's own +x.
    expect(copy.position.x).toBeCloseTo(3.1);
    expect(copy.position.z).toBeCloseTo(2.5);
    expect(copy.parentItemId).toBeUndefined();
    // Guests stay with the original; the fixture entry is copied, the shared fixtureItemId is not.
    expect(state().scene!.items.filter((i) => i.parentItemId === id)).toHaveLength(0);
    expect(state().scene!.items).toHaveLength(3);
    expect(state().scene!.lighting.fixtureItemId).toBe('c');
    expect(state().scene!.lighting.fixtures).toEqual([
      { itemId: 'c', on: false, intensity: 0.5, colorTemp: 3000 },
      { itemId: id, on: false, intensity: 0.5, colorTemp: 3000 },
    ]);
    expect(state().selectedId).toBe(id);
    expect(state().past).toHaveLength(pastBefore + 1);
    state().undo();
    expect(state().scene).toEqual(before);
  });

  it('steps a rotated floor item along its own axes', () => {
    load({ ...emptyScene('r'), items: [placed('c', 'chair', { x: 3, y: 0, z: 2.5 }, { rotationY: Math.PI / 2 })] });
    const copy = itemOf(duplicated('c'));
    expect(copy.rotationY).toBeCloseTo(Math.PI / 2);
    // Local +x of a quarter turn is world −z.
    expect(copy.position.x).toBeCloseTo(3);
    expect(copy.position.z).toBeCloseTo(2.5 - 1.1);
  });

  it('skips an occupied side for the next free one', () => {
    load({
      ...emptyScene('r'),
      items: [placed('c', 'chair', { x: 2, y: 0, z: 2.5 }), placed('blocker', 'chair', { x: 3.1, y: 0, z: 2.5 })],
    });
    const copy = itemOf(duplicated('c'));
    expect(copy.position.x).toBeCloseTo(0.9);
    expect(copy.position.z).toBeCloseTo(2.5);
  });

  it('keeps a ceiling spot at its height and copies its recess (54-B)', () => {
    load({
      ...emptyScene('r'),
      items: [placed('s', 'spot', { x: 3, y: 2.64, z: 2.5 }, { anchor: 'CEILING' })],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 's', on: true, intensity: 1, recess: 0.03 }] },
    });
    const original = itemOf('s');
    const copy = itemOf(duplicated('s'));
    expect(copy.anchor).toBe('CEILING');
    expect(copy.position.y).toBeCloseTo(original.position.y);
    expect(copy.position.x).toBeCloseTo(3 + 0.19);
    expect(state().scene!.lighting.fixtures!.find((f) => f.itemId === copy.id)?.recess).toBe(0.03);
  });

  it('copies a spot\'s CV2-20 beam and optic with its entry', () => {
    load({
      ...emptyScene('r'),
      items: [placed('s', 'spot', { x: 3, y: 2.64, z: 2.5 }, { anchor: 'CEILING' })],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 's', on: true, intensity: 1, beam: 36, optic: 'HONEYCOMB' }] },
    });
    const copy = itemOf(duplicated('s'));
    expect(state().scene!.lighting.fixtures!.find((f) => f.itemId === copy.id)).toMatchObject({ beam: 36, optic: 'HONEYCOMB' });
  });

  it('puts a wall item beside itself on the same wall, at the same height', () => {
    load({
      ...emptyScene('r'),
      items: [placed('m', 'mirror', { x: 3, y: 1.2, z: 0.025 }, { anchor: 'WALL', wallIndex: 0 })],
    });
    const copy = itemOf(duplicated('m'));
    expect(copy).toMatchObject({ anchor: 'WALL', wallIndex: 0 });
    expect(copy.position.y).toBeCloseTo(1.2);
    expect(copy.position.z).toBeCloseTo(0.025);
    expect(Math.abs(copy.position.x - 3)).toBeCloseTo(0.6);
  });

  it('task 63: a wall copy never lands on another wall item (a BLOCK now); it searches wider along the wall', () => {
    const wall = (id: string, x: number): PlacedItem => placed(id, 'mirror', { x, y: 1.2, z: 0.025 }, { anchor: 'WALL', wallIndex: 0 });
    // Neighbours fill steps 1-3 on both sides (0.6 m apart), so the copy must go to step 4 or beyond.
    load({ ...emptyScene('r'), items: [wall('m', 3), wall('a', 3.6), wall('b', 2.4), wall('c', 4.2), wall('d', 1.8), wall('e', 4.8), wall('f', 1.2)] });
    const copy = itemOf(duplicated('m'));
    expect(Math.abs(copy.position.x - 3)).toBeGreaterThanOrEqual(2.39);
    const overlap = state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP' && i.details?.kind === 'wall');
    expect(overlap).toEqual([]);
  });

  it('hangs a curtain copy on the same rail only', () => {
    const rail = { id: 'rail', wallIndex: 0, offset: 0.5, length: 3, height: 2.4 };
    load({
      ...emptyScene('r'),
      curtainRails: [rail],
      items: [placed('cu', 'curtain', { x: 1.2, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 })],
    });
    // Normalise the original onto its rail first, as a drag would.
    state().moveItem('cu', itemOf('cu').position, 0);
    const original = itemOf('cu');
    const copy = itemOf(duplicated('cu'));
    expect(copy.wallIndex).toBe(0);
    expect(copy.position.y).toBeCloseTo(original.position.y);
    expect(copy.position.z).toBeCloseTo(original.position.z);
    expect(copy.position.x).toBeCloseTo(original.position.x + 1.1);
    expect(copy.position.x).toBeLessThanOrEqual(rail.offset + rail.length + 1e-6);
  });

  it('never hangs a curtain copy past the end of its rail: refused when it does not fit beside the original (GENEL-19)', () => {
    // The curtain is 1 m wide: the copy's centre (2.3) is on the rail, its far edge (2.8) is not.
    const rail = { id: 'rail', wallIndex: 0, offset: 0.5, length: 2, height: 2.4 };
    load({
      ...emptyScene('r'),
      curtainRails: [rail],
      items: [placed('cu', 'curtain', { x: 1.2, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 })],
    });
    state().moveItem('cu', itemOf('cu').position, 0);
    expect(state().duplicateItem('cu')).toMatchObject({ ok: false });
    expect(state().scene!.items).toHaveLength(1);
  });

  it('copies in a row take the free places of the rail and never land on another curtain; then the copy is refused (GENEL-19 review 2)', () => {
    // The curtain is 1 m wide and hangs in the middle of its rail; each copy is made from the last one, as with the toolbar.
    for (const [length, copies] of [[3, 2], [4.5, 2]] as const) {
      load({
        ...emptyScene('r'),
        curtainRails: [{ id: 'rail', wallIndex: 0, offset: 0.5, length, height: 2.4 }],
        items: [placed('cu', 'curtain', { x: 0.5 + length / 2, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 })],
      });
      state().moveItem('cu', itemOf('cu').position, 0);
      let last = 'cu';
      for (let n = 0; n < copies; n++) last = duplicated(last);
      expect(state().duplicateItem(last)).toMatchObject({ ok: false, reason: 'NO_SPACE' });
      expect(state().placementNotice).toBe('editor.duplicateNoSpace');
      const xs = state().scene!.items.map((i) => i.position.x).sort((p, q) => p - q);
      expect(xs).toHaveLength(copies + 1);
      xs.slice(1).forEach((x, i) => expect(x - xs[i]!, `rail ${length}`).toBeGreaterThanOrEqual(1 - 1e-6));
      expect(xs[0]!).toBeGreaterThanOrEqual(1 - 1e-6);
      expect(xs.at(-1)!).toBeLessThanOrEqual(0.5 + length - 0.5 + 1e-6);
    }
  });

  it('a free place between two curtains is found even when it is on no step from the original (GENEL-19 review 2)', () => {
    load({
      ...emptyScene('r'),
      curtainRails: [{ id: 'rail', wallIndex: 0, offset: 0.5, length: 4.6, height: 2.4 }],
      items: [1.2, 2.6, 4.6].map((x, n) => placed(`cu${n}`, 'curtain', { x, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 })),
    });
    const copy = itemOf(duplicated('cu0'));
    expect(copy.position.x).toBeCloseTo(3.6, 1);
  });

  it('keeps a surface guest on the same host', () => {
    load({
      ...emptyScene('r'),
      items: [
        placed('t', 'table', { x: 3, y: 0, z: 2.5 }),
        placed('l', 'lamp', { x: 3, y: 0.75, z: 2.5 }, { anchor: 'SURFACE', parentItemId: 't' }),
      ],
    });
    const copy = itemOf(duplicated('l'));
    expect(copy).toMatchObject({ anchor: 'SURFACE', parentItemId: 't' });
    expect(copy.position.x).toBeCloseTo(3.3);
    expect(copy.position.y).toBeCloseTo(itemOf('l').position.y);
  });

  it('refuses with NO_SPACE and changes nothing when no spot is free', () => {
    load({ ...emptyScene('r'), items: [placed('h', 'huge', { x: 3, y: 0, z: 2.5 })] });
    const before = state().scene;
    const past = state().past.length;
    expect(duplicate('h')).toEqual({ ok: false, reason: 'NO_SPACE' });
    expect(state().scene).toBe(before);
    expect(state().past).toHaveLength(past);
    expect(state().placementNotice).toBe('editor.duplicateNoSpace');
  });

  it('is not prevented by an unrelated BLOCK already in the scene', () => {
    load({
      ...emptyScene('r'),
      items: [
        // Half outside the room: a ROOM_BOUNDARY BLOCK that has nothing to do with the copy.
        placed('a', 'chair', { x: 0, y: 0, z: 1 }),
        placed('c', 'chair', { x: 4, y: 0, z: 3.5 }),
      ],
    });
    expect(state().validation?.issues.some((i) => i.severity === 'BLOCK')).toBe(true);
    const copy = itemOf(duplicated('c'));
    expect(copy.position.x).toBeCloseTo(5.1);
  });

  it('respects the plan limit like the catalogue', () => {
    load({ ...emptyScene('r'), items: [placed('c', 'chair', { x: 2, y: 0, z: 2.5 })] });
    const before = state().scene;
    expect(duplicate('c', 1)).toEqual({ ok: false, reason: 'QUOTA' });
    expect(state().scene).toBe(before);
    expect(state().placementNotice).toBe('editor.placementLimit');
    expect(duplicate('c', 2).ok).toBe(true);
    expect(placeDecision(chair, 1, 1)).toBe('quota');
    expect(placeDecision(chair, 1, null)).toBe('place');
    expect(placeDecision(product('x', { asset: null }), 0, null)).toBe('no3d');
  });

  it('refuses quietly while the plan limit is not known yet', () => {
    load({ ...emptyScene('r'), items: [placed('c', 'chair', { x: 2, y: 0, z: 2.5 })] });
    const before = state().scene;
    const seq = state().placementNoticeSeq;
    useEditorStore.setState({ placementLimit: undefined });
    expect(state().duplicateItem('c')).toEqual({ ok: false, reason: 'LIMIT_UNKNOWN' });
    expect(state().scene).toBe(before);
    expect(state().placementNotice).toBeNull();
    expect(state().placementNoticeSeq).toBe(seq);
    expect(duplicate('c', null).ok).toBe(true);
  });

  it('refuses NO_SPACE on a full curtain rail instead of stacking a copy over the original', () => {
    // A 1 m curtain on a 1 m rail: every clamped spot hangs over the original.
    load({
      ...emptyScene('r'),
      curtainRails: [{ id: 'rail', wallIndex: 0, offset: 0.5, length: 1, height: 2.4 }],
      items: [placed('cu', 'curtain', { x: 1, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 })],
    });
    state().moveItem('cu', itemOf('cu').position, 0);
    const before = state().scene;
    expect(duplicate('cu')).toEqual({ ok: false, reason: 'NO_SPACE' });
    expect(state().scene).toBe(before);
    expect(state().placementNotice).toBe('editor.duplicateNoSpace');
  });

  it('a copy does not cover a curtain that another rail of the wall holds', () => {
    // The neighbour's 1 m curtain sticks out 25 cm past its 0.5 m rail, over the start of the long one.
    load({
      ...emptyScene('r'),
      curtainRails: [
        { id: 'short', wallIndex: 0, offset: 0.5, length: 0.5, height: 2.4 },
        { id: 'long', wallIndex: 0, offset: 1, length: 2.1, height: 2.4 },
      ],
      items: [
        placed('near', 'curtain', { x: 0.75, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 }),
        placed('cu', 'curtain', { x: 2.6, y: 0.3, z: 0.22 }, { anchor: 'WALL', wallIndex: 0 }),
      ],
    });
    expect(duplicate('cu')).toEqual({ ok: false, reason: 'NO_SPACE' });
    expect(state().scene!.items).toHaveLength(2);
  });

  it('refuses a configured free-standing module and a run member, changing nothing (main c2d8d123 merge review)', () => {
    const config = { templateRev: 1, width: 0.6, depth: 0.6, height: 0.86, options: {} };
    load({
      ...emptyScene('r'),
      items: [
        placed('m', 'chair', { x: 2, y: 0, z: 2.5 }, { config }),
        placed('k', 'chair', { x: 4, y: 0, z: 2.5 }, { config, runId: 'run', runOffset: 0 }),
      ],
      kitchenRuns: [{ id: 'run', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 }],
    });
    const before = state().scene;
    expect(duplicate('m')).toEqual({ ok: false, reason: 'editor.customFurniture.swapRefused' });
    expect(state().placementNotice).toBe('editor.customFurniture.swapRefused');
    expect(duplicate('k')).toEqual({ ok: false, reason: 'RUN_LOCKED' });
    expect(state().scene).toBe(before);
  });

    it('does nothing in a read-only design', () => {
    load({ ...emptyScene('r'), items: [placed('c', 'chair', { x: 2, y: 0, z: 2.5 })] });
    useEditorStore.setState({ readOnly: true });
    expect(duplicate('c').ok).toBe(false);
    expect(state().scene!.items).toHaveLength(1);
  });
});

describe('findDuplicatePlacement (58-A)', () => {
  const scene: SceneDocument = { ...emptyScene('r'), items: [placed('c', 'chair', { x: 2, y: 0, z: 2.5 })] };
  const map = Object.fromEntries(products.map((p) => [p.id, p]));

  it('is pure: returns the copy without touching the scene', () => {
    const copy = findDuplicatePlacement(room, scene, map, scene.items[0]!, { copyId: 'copy' });
    expect(copy).toMatchObject({ id: 'copy', productId: 'chair', origin: 'MANUAL' });
    expect(scene.items).toHaveLength(1);
  });

  it('returns null for an unknown product or a full room', () => {
    expect(findDuplicatePlacement(room, scene, {}, scene.items[0]!)).toBeNull();
    const full = { ...emptyScene('r'), items: [placed('h', 'huge', { x: 3, y: 0, z: 2.5 })] };
    expect(findDuplicatePlacement(room, full, map, full.items[0]!)).toBeNull();
  });

  it('falls back to the first spot that clears the original when every spot overlaps something', () => {
    // A room-sized item under everything: each candidate overlaps it, so none is free. Near the right wall the +x step
    // has no room; the first candidate that clears the original (−x) wins.
    const crowded: SceneDocument = {
      ...emptyScene('r'),
      items: [placed('h', 'huge', { x: 3, y: 0, z: 2.5 }), placed('c', 'chair', { x: 5.2, y: 0, z: 2.5 })],
    };
    const copy = findDuplicatePlacement(room, crowded, map, crowded.items[1]!, { copyId: 'copy' });
    expect(copy).not.toBeNull();
    expect(copy!.position.x).toBeCloseTo(5.2 - 1.1);
    expect(copy!.position.z).toBeCloseTo(2.5);
  });

  it('returns null when every spot would overlap the original', () => {
    // A ceiling panel in a room barely larger than itself: every clamped candidate lands over the original.
    const panel = product('panel', { anchorType: 'CEILING', width: 1, depth: 1, height: 0.05 });
    const tiny: RoomDocument = { ...room, floorPolygon: rectangularRoomPolygon(1.4, 1.4) };
    const cramped: SceneDocument = {
      ...emptyScene('r'),
      items: [placed('p', 'panel', { x: 0.7, y: 2.65, z: 0.7 }, { anchor: 'CEILING' })],
    };
    expect(findDuplicatePlacement(tiny, cramped, { ...map, panel }, cramped.items[0]!, { copyId: 'copy' })).toBeNull();
  });
});
