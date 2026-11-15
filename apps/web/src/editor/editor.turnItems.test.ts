// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import type * as runs from './runs';
import { isRunLocked } from './runs';

/** M9-7a S2: `turnItems` turns several items by a delta in ONE commit, all or nothing. */
vi.mock('./runs', async (importOriginal) => {
  const actual = await importOriginal<typeof runs>();
  return { ...actual, isRunLocked: vi.fn(actual.isRunLocked) };
});

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const sofa: EditorProduct = {
  id: 'sofa', slug: 'sofa', name: 'Sofa', price: 0, currency: 'TRY', width: 1.8, depth: 0.9, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  categorySlug: 'kanepe', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/sofa.glb' }, assetVersions: [],
};
const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'sofa', variantId: null, assetVersion: 1, position: { x, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MATCH', ...extra,
});
const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});
const state = () => useEditorStore.getState();
const yaw = (id: string) => state().scene!.items.find((i) => i.id === id)!.rotationY;

function boot(items: PlacedItem[]) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: sceneOf(items), products: [sofa] });
  useEditorStore.setState({ surfacePick: null, placementNotice: null, dragging: false });
}

beforeEach(() => {
  vi.mocked(isRunLocked).mockImplementation(() => false);
});

describe('turnItems', () => {
  it('turns every item by the delta in one commit, and one undo restores all of them', () => {
    boot([item('a', 1.5), item('b', 4)]);
    const past = state().past.length;
    expect(state().turnItems(['a', 'b'], Math.PI)).toBe(true);
    expect(Math.abs(yaw('a'))).toBeCloseTo(Math.PI, 9);
    expect(Math.abs(yaw('b'))).toBeCloseTo(Math.PI, 9);
    expect(state().past.length).toBe(past + 1);
    state().undo();
    expect(yaw('a')).toBe(0);
    expect(yaw('b')).toBe(0);
  });

  it('is all or nothing: a run member or a modular group member refuses the whole batch and names why', () => {
    boot([item('a', 1.5), item('b', 4)]);
    const past = state().past.length;
    vi.mocked(isRunLocked).mockImplementation((_scene, id) => id === 'b');
    expect(state().turnItems(['a', 'b'], Math.PI)).toBe(false);
    expect(state().placementNotice).toBe('editor.run.locked');
    expect(yaw('a')).toBe(0);
    expect(state().past.length).toBe(past);

    vi.mocked(isRunLocked).mockImplementation(() => false);
    boot([item('a', 1.5), item('g', 4, { compositionId: 'c-missing' })]);
    expect(state().turnItems(['a', 'g'], Math.PI)).toBe(false);
    expect(state().placementNotice).toBe('editor.modular.configureGroup');
    expect(yaw('a')).toBe(0);
  });

  it('does nothing for no ids, a missing id only, a non-finite delta, a pending surface pick or a read of a wall item', () => {
    boot([item('a', 1.5), item('w', 3, { anchor: 'WALL', wallIndex: 0 })]);
    const before = state().scene;
    expect(state().turnItems([], Math.PI)).toBe(false);
    expect(state().turnItems(['nope'], Math.PI)).toBe(false);
    expect(state().turnItems(['a'], Number.NaN)).toBe(false);
    expect(state().turnItems(['w'], Math.PI)).toBe(false);
    expect(state().scene).toBe(before);
  });

  it('setRotation still turns one loose item in one commit (the shared steps are unchanged)', () => {
    boot([item('a', 1.5)]);
    const past = state().past.length;
    state().rotateItem('a', Math.PI / 12);
    expect(yaw('a')).toBeCloseTo(Math.PI / 12, 9);
    expect(state().past.length).toBe(past + 1);
  });
});
