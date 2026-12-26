import { beforeEach, describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import * as recess from './recessTestKit';
import { useEditorStore } from './editor.store';
import { surfaceProduct, surfaceRoom, surfaceScene } from './surfacePlacement.fixtures';

const product = (id: string, categorySlug: string, width: number, depth: number, height: number, patch: Partial<EditorProduct> = {}) =>
  surfaceProduct({
    id, slug: id, name: id, width, depth, height, categorySlug, carriesItems: false,
    asset: { id: `${id}-asset`, version: 1, tier: 'TIER_1', glbUrl: `/${id}.glb` },
    ...patch,
  });
const rug = product('rug', 'hali', 2, 3, 0.01);
const sofa = product('sofa', 'kanepe', 1.68, 0.88, 0.8, { softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 });
const table = product('table', 'sehpa', 0.88, 0.88, 0.4);
const armchair = product('armchair', 'berjer', 0.74, 0.78, 0.8);
const chair = product('chair', 'sandalye', 0.45, 0.5, 0.9);
const diningTable = product('dining', 'yemek-masasi', 1.6, 0.9, 0.75);
const cushion = product('cushion', 'kirlent', 0.4, 0.2, 0.4, { anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'] });
const sconce = product('sconce', 'aplik', 0.2, 0.15, 0.3, { anchorType: 'WALL', allowedAnchors: ['WALL'] });

const at = (p: EditorProduct, offsetX = 0, offsetZ = 0, rotationDelta = 0) => ({ product: p, offsetX, offsetY: 0, offsetZ, rotationDelta });
const setOf = (...bundleMembers: NonNullable<EditorProduct['bundleMembers']>) => surfaceProduct({ id: 'set', isBundle: true, asset: null, bundleMembers });
/** The seed catalogue's "Sade Oturma Grubu Seti". */
const seed = setOf(at(rug), at(sofa, 0, -1.3), at(table, 0, 0.3), at(armchair, 1.2, -0.2, -Math.PI / 4));

const state = () => useEditorStore.getState();
const load = (room: Partial<RoomDocument> = {}) =>
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: { ...surfaceRoom, ...room }, scene: surfaceScene([]), products: [] });
const bad = () =>
  state().validation!.issues.filter((i) => ['ITEM_OVERLAP', 'ROOM_BOUNDARY', 'STRUCTURE_COLLISION', 'STEP_STRADDLE'].includes(i.code));
const items = () => state().scene!.items;
const of = (p: EditorProduct) => items().filter((i) => i.productId === p.id);

beforeEach(() => {
  useEditorStore.setState({ placementLimit: undefined, placementNotice: null });
  load();
});

describe('a set arrives in a sound layout', () => {
  it('keeps a sound authored set exactly', () => {
    expect(state().addBundle(seed, { x: 4, z: 4 }).ok).toBe(true);
    expect(items().map((i) => [+i.position.x.toFixed(3), +i.position.z.toFixed(3), i.rotationY])).toEqual([
      [4, 4, 0], [4, 2.7, 0], [4, 4.3, 0], [5.2, 3.8, -Math.PI / 4],
    ]);
    expect(bad()).toEqual([]);
  });

  it('arranges a set whose offsets were never filled in', () => {
    expect(state().addBundle(setOf(at(diningTable), at(chair), at(chair), at(chair), at(chair)), { x: 4, z: 4 }).ok).toBe(true);
    expect(bad()).toEqual([]);
    const [t] = of(diningTable);
    expect(of(chair).filter((c) => c.position.z > t!.position.z)).toHaveLength(2);
    expect(of(chair).filter((c) => c.position.z < t!.position.z)).toHaveLength(2);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(items()).toEqual([]);
  });

  it('puts a second set beside the first', () => {
    expect(state().addBundle(seed).ok).toBe(true);
    expect(state().addBundle(seed).ok).toBe(true);
    expect(items()).toHaveLength(8);
    expect(bad()).toEqual([]);
    expect(state().placementNotice).toBeNull();
  });

  it('stays inside a small room', () => {
    load({ floorPolygon: rectangularRoomPolygon(3.4, 2.9) });
    expect(state().addBundle(seed).ok).toBe(true);
    expect(bad()).toEqual([]);
    expect(state().placementNotice).toBeNull();
  });

  it('stays inside an L-shaped room', () => {
    const floorPolygon: Vec2[] = [[0, 0], [7, 0], [7, 3.5], [3.5, 3.5], [3.5, 7], [0, 7]];
    load({ floorPolygon });
    expect(state().addBundle(seed, { x: 4.5, z: 4.5 }).ok).toBe(true);
    expect(bad()).toEqual([]);
  });

  it('places it anyway and says so when the room is full', () => {
    load({ floorPolygon: rectangularRoomPolygon(4, 4) });
    expect(state().addBundle(seed).ok).toBe(true);
    expect(state().addBundle(seed).ok).toBe(true);
    expect(items()).toHaveLength(8);
    expect(state().placementNotice).toBe('editor.setDidNotFit');
    expect(state().validation!.issues.filter((i) => i.code === 'ROOM_BOUNDARY')).toEqual([]);
  });

  it('stands on one level beside a raised floor', () => {
    load({ raisedAreas: [{ id: 'podium', x: 4, z: 1.5, width: 8, depth: 3, polygon: [[0, 0], [8, 0], [8, 3], [0, 3]], elevation: 0.15 }] });
    expect(state().addBundle(seed, { x: 4, z: 3 }).ok).toBe(true);
    expect(bad()).toEqual([]);
    const levels = new Set(of(sofa).concat(of(table), of(armchair)).map((i) => i.position.y));
    for (const y of levels) expect([0, 0.15]).toContain(y);
  });

  it('takes a cushion with its sofa and leaves the wall lamp on its wall', () => {
    expect(state().addBundle(seed, { x: 4, z: 4 }).ok).toBe(true);
    const withGuests = setOf(at(sofa, 0, -1.3), at(table, 0, 0.3), at(cushion, -0.5, -1.3), at(sconce));
    expect(state().addBundle(withGuests, { x: 4, z: 4 }).ok).toBe(true);
    const moved = of(sofa)[1]!;
    const [guest] = of(cushion);
    expect(guest!.parentItemId).toBe(moved.id);
    expect(Math.hypot(guest!.position.x - moved.position.x, guest!.position.z - moved.position.z)).toBeCloseTo(0.5, 2);
    expect(of(sconce)[0]!.anchor).toBe('WALL');
    expect(bad()).toEqual([]);
  });
});

describe('guests and stacked pieces', () => {
  const setFrom = (...members: { product: EditorProduct; offsetY?: number; offsetZ?: number }[]) =>
    recess.product('recess-set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: members.map((m) => ({ product: m.product, offsetX: 0, offsetY: m.offsetY ?? 0, offsetZ: m.offsetZ ?? 0, rotationDelta: 0 })),
    });

  it.each([0, 0.2])('keeps a recessed sink with its counter when a stool is authored under the same point (stool at z %s)', (z) => {
    recess.loadScene(recess.sceneOf([]), []);
    const stool = product('stool', 'tabure', 0.4, 0.4, 0.45);
    expect(state().addBundle(setFrom({ product: stool, offsetZ: z }, { product: recess.counter() }, { product: recess.sink() }), { x: 3, z: 3 }).ok).toBe(true);
    const counter = items().find((i) => i.productId === 'counter')!;
    const sink = items().find((i) => i.productId === 'sink')!;
    expect(sink.parentItemId).toBe(counter.id);
    expect([sink.position.x, sink.position.z]).toEqual([counter.position.x, counter.position.z]);
    expect(bad()).toEqual([]);
  });

  it('keeps a screen standing on its stand', () => {
    const stand = product('stand', 'tv-unitesi', 1.2, 0.4, 0.5);
    const screen = product('screen', 'televizyon', 0.9, 0.1, 0.5);
    expect(state().addBundle(setFrom({ product: stand }, { product: screen, offsetY: 0.5 }), { x: 4, z: 4 }).ok).toBe(true);
    expect(items().map((i) => [i.position.x, i.position.y, i.position.z])).toEqual([[4, 0, 4], [4, 0.5, 4]]);
  });
});
