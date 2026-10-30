// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlacedItem, type RoomDocument, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** CV3-01a Part C parity in the editor: one template product placed at 0.6 m and at 0.9 m. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
// Its measured model (0.8 × 0.6 × 0.9) describes the template's default only.
const template: EditorProduct = {
  id: 'template', slug: 'template', name: 'Alt modül', price: 0, currency: 'TRY', width: 0.6, depth: 0.56, height: 0.72,
  anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], categorySlug: 'mutfak-dolabi', fixtureType: 'NONE',
  thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'Renoda' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/m.glb', boundsWidth: 0.8, boundsDepth: 0.6, boundsHeight: 0.9 },
  assetVersions: [],
};
const config = (width: number, height = 0.72) => ({ templateRev: 1, width, height, depth: 0.56, options: {} });
const module = (id: string, x: number, width: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'template', variantId: null, assetVersion: 1, position: { x, y: 0, z: 1.5 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL', config: config(width), ...extra,
});
const load = (items: PlacedItem[]) =>
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene: { ...emptyScene('room'), items }, products: [template],
  });

describe('CV3-01a item dims parity (editor)', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('the 2D plan draws each footprint at its configured width', () => {
    load([module('narrow', 1, 0.6), module('wide', 3, 0.9)]);
    act(() => root.render(<FloorPlanView />));
    const labels = Array.from(container.querySelectorAll('text')).map((t) => t.textContent);
    expect(labels).toEqual(expect.arrayContaining(['60×56', '90×56']));
    const spans = Array.from(container.querySelectorAll('g > polygon')).slice(-2).map((p) => {
      const xs = p.getAttribute('points')!.split(' ').map((pair) => Number(pair.split(',')[0]));
      return Math.max(...xs) - Math.min(...xs);
    });
    expect(spans.map((s) => Math.round(s * 100) / 100)).toEqual([0.6, 0.9]);
  });

  it('editor validation uses the configured footprints (same engine path as the server)', () => {
    load([module('narrow', 0.35, 0.6), module('wide', 0.35, 0.9, { position: { x: 0.35, y: 0, z: 0.5 } })]);
    const boundary = useEditorStore.getState().validation!.issues.filter((i) => i.code === 'ROOM_BOUNDARY');
    expect(boundary.map((i) => i.itemIds[0])).toEqual(['wide']);
    const walls = useEditorStore.getState().validation!.clearances.map((c) => c.walls[3]);
    // 0.35 m from the wall: the narrow one keeps 5 cm, the wide one reaches 10 cm past it.
    expect(walls.map((d) => Math.round(d! * 100) / 100)).toEqual([0.05, 0.1]);
  });

  it('the height control limits a wall module by its configured height', () => {
    const wall = (id: string, height: number): PlacedItem =>
      module(id, 1, 0.6, { anchor: 'WALL', wallIndex: 0, position: { x: 1, y: 1, z: 0.28 }, config: config(0.6, height) });
    load([wall('short', 0.4), wall('tall', 1.2)]);
    for (const id of ['short', 'tall']) act(() => useEditorStore.getState().setItemHeight(id, 10));
    const y = (id: string) => useEditorStore.getState().scene!.items.find((i) => i.id === id)!.position.y;
    expect(y('short')).toBeCloseTo(2.7 - 0.4);
    expect(y('tall')).toBeCloseTo(2.7 - 1.2);
  });
});
