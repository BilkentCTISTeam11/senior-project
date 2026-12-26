// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';
import { isSlidingDoor } from './openings';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
// P3-6i: the plan's home-stairs layer reads the API client, which these tests do not load.
vi.mock('./PlanHomeStairs', () => ({ PlanHomeStairs: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// CV2-16g1b-0: the editor plan draws no quarter arc for a door whose fitted product slides (FloorPlanSvg, the list thumbnail, keeps it).
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'win', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const product = (id: string, operation: 'SINGLE_LEAF' | 'SLIDING', openingType: 'DOOR' | 'WINDOW' = 'DOOR', available = true, slideDepth: number | null = operation === 'SLIDING' ? 0.1 : null): EditorProduct =>
  ({
    id, slug: id, name: id, price: 0, currency: 'TRY', width: 0.9, depth: 0.1, height: 2.1, anchorType: 'WALL', allowedAnchors: ['WALL'],
    categorySlug: 'kapi', fixtureType: 'NONE', thumbnailUrl: null, available, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
    asset: null, assetVersions: [],
    opening: { productId: id, openingType, operation, slideDepth, stackHint: operation === 'SLIDING' ? 'LEFT' : null },
  }) as unknown as EditorProduct;
const products = {
  slider: product('slider', 'SLIDING'),
  hinged: product('hinged', 'SINGLE_LEAF'),
  windowSlider: product('windowSlider', 'SLIDING', 'WINDOW'),
  delisted: product('delisted', 'SLIDING', 'DOOR', false),
  noDepth: product('noDepth', 'SLIDING', 'DOOR', true, null),
  zeroDepth: product('zeroDepth', 'SLIDING', 'DOOR', true, 0),
};
const sceneWith = (openings: SceneDocument['openings']): SceneDocument => ({ ...emptyScene('room'), openings });

describe('FloorPlanView door arc (CV2-16g1b-0)', () => {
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
  const arcCount = (openings: SceneDocument['openings']) => {
    useEditorStore.getState().load({
      designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene: sceneWith(openings), products: Object.values(products),
    });
    act(() => root.render(<FloorPlanView />));
    return container.querySelectorAll('[data-testid="opening-plan"] polygon').length;
  };

  it('draws the quarter arc with no product or a hinged product', () => {
    expect(arcCount([])).toBe(1);
    expect(arcCount([{ openingId: 'door', productId: 'hinged' }])).toBe(1);
  });

  it('draws no arc for a door whose product slides', () => {
    expect(arcCount([{ openingId: 'door', productId: 'slider' }])).toBe(0);
  });

  it('keeps the arc of a door whose sliding product is for windows or no longer listed (the procedural leaf swings)', () => {
    expect(arcCount([{ openingId: 'door', productId: 'windowSlider' }])).toBe(1);
    expect(arcCount([{ openingId: 'door', productId: 'delisted' }])).toBe(1);
  });

  it('keeps the arc of a sliding product with no slide depth (no clearance zone)', () => {
    expect(arcCount([{ openingId: 'door', productId: 'noDepth' }])).toBe(1);
    expect(arcCount([{ openingId: 'door', productId: 'zeroDepth' }])).toBe(1);
  });
});

describe('isSlidingDoor', () => {
  const door = room.openings[0]!;
  const win = room.openings[1]!;
  it('is true only for a door with a usable sliding product', () => {
    expect(isSlidingDoor(sceneWith([{ openingId: 'door', productId: 'slider' }]), door, products)).toBe(true);
    expect(isSlidingDoor(sceneWith([{ openingId: 'door', productId: 'hinged' }]), door, products)).toBe(false);
    expect(isSlidingDoor(sceneWith([]), door, products)).toBe(false);
    expect(isSlidingDoor(sceneWith([{ openingId: 'win', productId: 'slider' }]), win, products)).toBe(false);
    expect(isSlidingDoor(sceneWith([{ openingId: 'door', productId: 'noDepth' }]), door, products)).toBe(false);
  });
  it('also answers for a door in an interior wall (CV2-16g1b-1a-ii: it has a clearance zone on face 0)', () => {
    const inner = { id: 'inner', type: 'DOOR' as const, structureId: 'iw' };
    const withMode = { ...products, modeSlider: { ...products.slider, id: 'modeSlider', opening: { ...products.slider.opening!, slideMode: 'IN_FRAME' as const } } };
    expect(isSlidingDoor(sceneWith([{ openingId: 'inner', productId: 'modeSlider' }]), inner, withMode)).toBe(true);
    expect(isSlidingDoor(sceneWith([{ openingId: 'inner', productId: 'hinged' }]), inner, withMode)).toBe(false);
    // a NULL-mode sliding product (a vendor's) keeps its legacy arc on an interior wall, but not on an outer one
    expect(isSlidingDoor(sceneWith([{ openingId: 'inner', productId: 'slider' }]), inner, withMode)).toBe(false);
    expect(isSlidingDoor(sceneWith([{ openingId: 'door', productId: 'slider' }]), door, withMode)).toBe(true);
  });
});
