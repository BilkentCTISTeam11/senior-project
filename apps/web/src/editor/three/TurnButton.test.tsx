// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import type * as runs from '../runs';
import { isRunLocked } from '../runs';
import { SelectedItemToolbar } from './PlacedItemMesh';

/** M9-7a S2: "Çevir 180°" on the item toolbar (floor and surface items; not wall, ceiling or run-locked ones). */
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../runs', async (importOriginal) => {
  const actual = await importOriginal<typeof runs>();
  return { ...actual, isRunLocked: vi.fn(actual.isRunLocked) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  id: 'p', slug: 'p', name: 'P', price: 0, currency: 'TRY', width: 1, depth: 0.6, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/p.glb' }, assetVersions: [], ...overrides,
});
const floorP = product({ id: 'floor', categorySlug: 'kanepe' });
const wallP = product({ id: 'wall', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 0.8, depth: 0.05, height: 0.6, categorySlug: 'tablo' });
const ceilP = product({ id: 'ceil', anchorType: 'CEILING', allowedAnchors: ['CEILING'], width: 0.4, depth: 0.4, height: 0.4, categorySlug: 'plafonyer' });
const tableP = product({ id: 'table', carriesItems: true, width: 1.2, depth: 0.8, height: 0.75, categorySlug: 'sehpa' });
const cupP = product({ id: 'cup', anchorType: 'SURFACE', allowedAnchors: ['SURFACE', 'FLOOR'], width: 0.1, depth: 0.1, height: 0.1, categorySlug: 'masa-lambasi' });
const item = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

let root: Root;
let host: HTMLDivElement;
const state = () => useEditorStore.getState();
const turnButton = () => [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find((b) => b.getAttribute('aria-label') === 'editor.turn180') ?? null;

function show(items: PlacedItem[], selected: string) {
  useEditorStore.setState({
    room, scene: sceneOf(items), products: Object.fromEntries([floorP, wallP, ceilP, tableP, cupP].map((p) => [p.id, p])),
    validationBaseline: new Map(), selectedId: selected, cameraMode: 'ORBIT', sheet: null, wallPick: false, surfacePick: null, past: [], future: [], dragging: false,
  });
  act(() => root.render(<SelectedItemToolbar />));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.mocked(isRunLocked).mockImplementation(() => false);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Çevir 180° on the item toolbar', () => {
  it('a floor item: one click turns it by pi, one undo entry, and undo restores it', () => {
    show([item('i', 'floor')], 'i');
    expect(turnButton()).not.toBeNull();
    act(() => turnButton()!.click());
    expect(Math.abs(state().scene!.items[0]!.rotationY)).toBeCloseTo(Math.PI, 9);
    expect(state().past).toHaveLength(1);
    act(() => state().undo());
    expect(state().scene!.items[0]!.rotationY).toBe(0);
  });

  it('a second click turns it back (yaw + pi twice)', () => {
    show([item('i', 'floor', { rotationY: 0.5 })], 'i');
    act(() => turnButton()!.click());
    act(() => turnButton()!.click());
    expect(state().scene!.items[0]!.rotationY).toBeCloseTo(0.5, 9);
    expect(state().past).toHaveLength(2);
  });

  it('a surface guest has it and turns with support, in one undo step', () => {
    show([item('host', 'table'), item('g', 'cup', { anchor: 'SURFACE', parentItemId: 'host', position: { x: 3, y: 0.75, z: 2 } })], 'g');
    expect(turnButton()).not.toBeNull();
    act(() => turnButton()!.click());
    expect(Math.abs(state().scene!.items.find((i) => i.id === 'g')!.rotationY)).toBeCloseTo(Math.PI, 9);
    expect(state().past).toHaveLength(1);
  });

  it('a wall item, a ceiling item and a run-locked item do not have it (the ±15° rotate controls follow the same gate for the first and the last)', () => {
    show([item('w', 'wall', { anchor: 'WALL', wallIndex: 0, position: { x: 3, y: 1.4, z: 0.03 } })], 'w');
    expect(turnButton()).toBeNull();
    show([item('c', 'ceil', { anchor: 'CEILING', position: { x: 3, y: 2.5, z: 2 } })], 'c');
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(turnButton()).toBeNull();
    vi.mocked(isRunLocked).mockImplementation(() => true);
    show([item('i', 'floor')], 'i');
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(turnButton()).toBeNull();
  });
});
