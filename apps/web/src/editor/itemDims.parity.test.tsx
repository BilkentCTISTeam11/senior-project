// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlacedItem, type RoomDocument, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';
import { selectRecessPreview } from './recessSelectors';
import { itemOutline } from './three/MeasurementOverlay';
import { modelUrlOf } from './modelUrl';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
// P3-6i: the plan's home-stairs layer reads the API client, which these tests do not load.
vi.mock('./PlanHomeStairs', () => ({ PlanHomeStairs: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** CV3-01a Part C parity in the editor: one template product placed at 0.6 m and at 0.9 m. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
// Its measured model (0.8 × 0.6 × 0.9) describes the template's default only.
const template: EditorProduct = {
  displayOnly: false,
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
  it('the spacing-line outline (measurement overlay) uses the configured width', () => {
    load([module('narrow', 1, 0.6), module('wide', 3, 0.9)]);
    const { scene, products } = useEditorStore.getState();
    const span = (id: string) => {
      const xs = itemOutline(scene!, products, room.floorPolygon, id)!.map(([x]) => x);
      return Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100;
    };
    expect([span('narrow'), span('wide')]).toEqual([0.6, 0.9]);
  });

  it('the recess preview selector judges a sink against the configured host size, never the template model', () => {
    // The template's own (strict-current) model is 2 m wide: a configured 0.6 m host must not inherit it.
    const counter: EditorProduct = {
      ...template, id: 'counter', width: 2, depth: 0.6, height: 0.9, carriesItems: true, acceptsRecessed: true,
      currentValidatedAsset: { id: 'c', version: 1, tier: 'T', glbUrl: 'https://example.test/c.glb', boundsWidth: 2, boundsDepth: 0.6, boundsHeight: 0.9 },
    };
    const sinkAsset = { id: 's', version: 1, tier: 'T', glbUrl: 'https://example.test/s.glb', boundsWidth: 0.6, boundsDepth: 0.4, boundsHeight: 0.25, recessShape: 'RECTANGLE' };
    const sink: EditorProduct = {
      ...template, id: 'sink', width: 0.6, depth: 0.4, height: 0.25, anchorType: 'SURFACE', asset: sinkAsset,
      currentValidatedAsset: sinkAsset, resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null,
    };
    const preview = (hostWidth: number) => {
      const host: PlacedItem = { ...module('host', 2, hostWidth), productId: 'counter', config: { ...config(hostWidth, 0.9), depth: 0.6 } };
      const guest: PlacedItem = { id: 'g', productId: 'sink', variantId: null, assetVersion: 1, position: { x: 2, y: 0.7, z: 1.5 }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: 'host' };
      const products = { counter, sink };
      return selectRecessPreview({
        scene: { items: [host] }, room, products, surfacePick: { preview: guest, reason: null },
      });
    };
    // A 0.6 m sink needs 3 cm margins: it fits a 0.9 m host, not a 0.6 m one.
    expect(preview(0.6)).toBeNull();
    expect(preview(0.9)).toMatchObject({ hostId: 'host', cutout: { yMax: expect.closeTo(0.9 + 0.001, 6) } });
  });
  it('a configured module draws the proxy box at its size, never the template model (C-F7)', () => {
    expect(modelUrlOf({ assetVersion: 1 }, { ...template, assetVersions: [] }, false)).toBe('https://example.test/m.glb');
    expect(modelUrlOf({ assetVersion: 1, config: config(0.9) }, template, false)).toBeNull();
    expect(modelUrlOf({ assetVersion: 1, config: config(0.9) }, template, true)).toBeNull();
  });
});

/** CV2-16e0b: the same parity for a stretched item (`params`) — the editor reads the size through the shared `itemDims`. */
describe('CV2-16e0b item dims parity (params, editor)', () => {
  const strip: EditorProduct = {
    ...template, id: 'strip', slug: 'strip', name: 'LED şerit', width: 1, depth: 0.03, height: 0.03, anchorType: 'FLOOR',
    fixtureType: 'LINEAR', categorySlug: 'led-serit', asset: null,
    paramSpec: {
      axes: [{ axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' }],
      openEnabled: false, priceUnit: 'METRE', basePrice: 0, minBillable: 0, maxSlices: 64, hostKinds: ['WALL'], kit: null, revision: 1,
    },
  };
  const stretched = (id: string, x: number, width?: number): PlacedItem => ({
    id, productId: 'strip', variantId: null, assetVersion: 1, position: { x, y: 0, z: 1.5 }, rotationY: 0,
    anchor: 'FLOOR', origin: 'MANUAL', ...(width === undefined ? {} : { params: { width } }),
  });
  const loadStrips = (items: PlacedItem[]) =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene: { ...emptyScene('room'), items }, products: [strip],
    });

  it('validation uses the stretched footprint (same engine path as the server)', () => {
    // A 3 m strip centred 0.35 m from the wall leaves the 4 m room on the left; the default 1 m one at the same x does not.
    loadStrips([stretched('long', 1, 3), stretched('short', 3, undefined)]);
    const boundary = useEditorStore.getState().validation!.issues.filter((i) => i.code === 'ROOM_BOUNDARY');
    expect(boundary.map((i) => i.itemIds[0])).toEqual(['long']);
  });

  it('the spacing-line outline uses the stretched width, snapped to the spec step', () => {
    loadStrips([stretched('a', 2, 2.004), stretched('b', 3.5)]);
    const { scene, products } = useEditorStore.getState();
    const span = (id: string) => {
      const xs = itemOutline(scene!, products, room.floorPolygon, id)!.map(([x]) => x);
      return Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100;
    };
    expect([span('a'), span('b')]).toEqual([2, 1]);
  });

  it('a stretched LINEAR strip changes its light count through the editor fixture map (0.5 m: 1, 3 m: 2)', async () => {
    const { resolveLights } = await import('./three/fixtureLights');
    const ceiling = (id: string, width: number): PlacedItem => ({
      ...stretched(id, 2, width), anchor: 'CEILING', position: { x: 2, y: 2.68, z: 1.5 },
    });
    const countFor = (width: number) => {
      const scene = { ...emptyScene('room'), items: [ceiling('s', width)] };
      return resolveLights(room, scene, { strip: { ...strip, anchorType: 'CEILING' } }, 'desktop').resolved.filter((l) => l.itemId === 's').length;
    };
    expect([countFor(0.5), countFor(3)]).toEqual([1, 2]);
  });
});
