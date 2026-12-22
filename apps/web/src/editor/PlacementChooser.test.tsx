// @vitest-environment jsdom
import { rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../test-i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { PlacementChooser } from './PlacementChooser';
import { registerSurfaceCameraTarget } from './surfaceCamera';

/** CV2-12c-2: the "where and how" chooser, the wall pick and the store layer above `addItem`. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'vase',
  slug: 'vase',
  name: 'Vazo',
  price: 1,
  currency: 'TRY',
  width: 0.4,
  depth: 0.2,
  height: 0.4,
  anchorType: 'SURFACE',
  allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
  categorySlug: 'vazo-obje',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  assetVersions: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: '/inert.glb' },
  ...overrides,
});
const vase = product({});
const table = product({
  id: 'table', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'sehpa', carriesItems: true, width: 1, depth: 1, height: 0.5,
});
const sofa = product({ id: 'sofa', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.8 });
const tv = product({ id: 'tv', anchorType: 'FLOOR', categorySlug: 'televizyon', width: 0.8, depth: 0.3, height: 0.7 });
const wide = product({ id: 'wide', anchorType: 'WALL', allowedAnchors: ['WALL', 'FLOOR'], categorySlug: 'klima', width: 12 });
const bed = product({ id: 'bed', anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], categorySlug: 'yatak', width: 1.6, depth: 2, height: 0.6 });

// 5 × 4 m: wall 0 is z = 0, wall 1 x = 5, wall 2 z = 4, wall 3 x = 0.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const scene = (withTable: boolean): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items: withTable
    ? [{ id: 't', productId: 'table', anchor: 'FLOOR', variantId: null, assetVersion: 1, origin: 'MANUAL', rotationY: 0, position: { x: 2, y: 0, z: 2 } }]
    : [],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
function load(withTable: boolean) {
  useEditorStore.getState().load({
    designId: 'd', roomId: 'r', name: 'test', version: 1, room, scene: scene(withTable), products: [table, vase],
  });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: 'catalog', placementLimit: null });
}
beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  registerSurfaceCameraTarget(() => ({ x: 2, z: 2 }));
  load(true);
  const i18n = await testI18n('en');
  act(() => root.render(<I18nextProvider i18n={i18n}><PlacementChooser /></I18nextProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useEditorStore.getState().cancelPlacement();
  vi.unstubAllGlobals();
});

const request = (p: EditorProduct) => {
  let result!: ReturnType<ReturnType<typeof useEditorStore.getState>['requestPlacement']>;
  act(() => {
    result = useEditorStore.getState().requestPlacement(p);
  });
  return result;
};
const state = () => useEditorStore.getState();
const added = () => state().scene!.items.filter((i) => i.id !== 't');
const radio = (mode: string) => container.querySelector<HTMLButtonElement>(`[data-testid="placement-mode-${mode}"]`)!;
const radios = () => [...container.querySelectorAll('[role="radio"]')].map((r) => r.getAttribute('data-testid'));
const click = (element: Element) => act(() => (element as HTMLElement).click());
const press = (target: EventTarget, key: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

describe('requestPlacement', () => {
  it('asks for a product with several modes, closes the catalogue and adds nothing yet', () => {
    expect(request(vase)).toEqual({ ok: true, pending: true });
    expect(added()).toHaveLength(0);
    expect(state().past).toHaveLength(0);
    expect(state().sheet).toBeNull();
    expect(radios()).toEqual(['placement-mode-FLOOR', 'placement-mode-WALL', 'placement-mode-SURFACE']);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Where and how would you like to place it?');
    expect(document.activeElement).toBe(radio('FLOOR'));
  });
  it('places a single-mode product without asking', () => {
    expect(request(sofa)).toMatchObject({ ok: true });
    expect(state().placementChoice).toBeNull();
    expect(added()[0]).toMatchObject({ anchor: 'FLOOR' });
  });
  it('sends a TV straight to the host pick, never to the floor or a wall', () => {
    request(tv);
    expect(state().placementChoice).toBeNull();
    expect(state().surfacePick?.guest.anchor).toBe('SURFACE');
    expect(added()).toHaveLength(0);
  });
  it('never offers a wall the guard refuses: a bed is placed on the floor without asking', () => {
    request(bed);
    expect(state().placementChoice).toBeNull();
    expect(added()[0]).toMatchObject({ anchor: 'FLOOR' });
  });
});

describe('chooser', () => {
  it('places on the floor with the chosen anchor', () => {
    request(vase);
    click(radio('FLOOR'));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(added()[0]).toMatchObject({ anchor: 'FLOOR' });
    expect(state().past).toHaveLength(1);
  });
  it('goes to the host pick for "on top"', () => {
    request(vase);
    click(radio('SURFACE'));
    expect(state().surfacePick?.spots[0]?.hostId).toBe('t');
  });
  it('says why a mode has no target, keeps it unchosen and offers to add a host', () => {
    load(false);
    request(vase);
    expect(radio('SURFACE').getAttribute('aria-disabled')).toBe('true');
    expect(radio('SURFACE').textContent).toContain('No supporting surface');
    click(radio('SURFACE'));
    expect(state().placementChoice).not.toBeNull();
    expect(state().surfacePick).toBeNull();
    expect(added()).toHaveLength(0);
    click(container.querySelector('[data-testid="placement-add-host"]')!);
    expect(state().placementChoice).toBeNull();
    expect(state().sheet).toBe('catalog');
  });
  it('says when no wall is long enough', () => {
    request(wide);
    expect(radio('WALL').getAttribute('aria-disabled')).toBe('true');
    expect(radio('WALL').textContent).toContain('No wall in this room is long enough');
  });
  it('moves with the arrows and cancels with Escape, adding nothing', () => {
    request(vase);
    press(radio('FLOOR'), 'ArrowDown');
    expect(document.activeElement).toBe(radio('WALL'));
    expect(radio('WALL').getAttribute('aria-checked')).toBe('true');
    press(radio('WALL'), 'Escape');
    expect(state().placementChoice).toBeNull();
    expect(added()).toHaveLength(0);
  });
  it('ends when another panel opens', () => {
    request(vase);
    act(() => state().openSheet('cost'));
    expect(state().placementChoice).toBeNull();
  });
  it('refuses the commit when the plan limit is reached meanwhile', () => {
    request(vase);
    useEditorStore.setState({ placementLimit: 1 });
    click(radio('FLOOR'));
    expect(added()).toHaveLength(0);
    expect(state().placementNotice).toBe('editor.placementLimit');
  });
});

describe('wall pick', () => {
  const start = () => {
    request(vase);
    click(radio('WALL'));
  };
  it('announces the pick, focuses "place", cycles walls with arrows and places on the chosen one', () => {
    start();
    expect(state().placementPick).toMatchObject({ active: 0 });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Click a highlighted wall');
    expect(document.activeElement).toBe(container.querySelector('[data-testid="placement-wall-place"]'));
    press(window, 'ArrowRight');
    expect(state().placementPick?.active).toBe(1);
    press(window, 'Enter');
    expect(state().placementPick).toBeNull();
    expect(added()[0]).toMatchObject({ anchor: 'WALL', wallIndex: 1 });
    expect(state().past).toHaveLength(1);
  });
  it('places at the tapped point of that wall', () => {
    start();
    act(() => state().placeOnPickedWall(2, { x: 1, z: 4 }));
    expect(added()[0]).toMatchObject({ anchor: 'WALL', wallIndex: 2 });
    expect(added()[0]!.position.x).toBeCloseTo(1);
    expect(added()[0]!.position.z).toBeCloseTo(3.9);
  });
  it('says why a wall cannot take the item and stays in the pick', () => {
    start();
    act(() => state().hoverPlacementWall(9));
    expect(container.querySelector('[data-testid="placement-wall-reason"]')?.textContent).toBe('This wall has no room for this item.');
    act(() => state().placeOnPickedWall(9));
    expect(state().placementPick).not.toBeNull();
    expect(added()).toHaveLength(0);
  });
  it('cancels with Escape, adding nothing', () => {
    start();
    press(window, 'Escape');
    expect(state().placementPick).toBeNull();
    expect(added()).toHaveLength(0);
  });
});

describe('ineligible walls, limits and leaks', () => {
  // 4.5 m wide: only the two 5 m walls (0 and 2) can take it.
  const long = product({ id: 'long', anchorType: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], width: 4.5 });
  const start = (p: EditorProduct = vase) => {
    request(p);
    click(radio('WALL'));
  };

  it('never makes a wall shorter than the item active or places on it', () => {
    start(long);
    expect(state().placementPick?.active).toBe(0);
    press(window, 'ArrowRight');
    expect(state().placementPick?.active).toBe(2);
    act(() => state().placeOnPickedWall(1));
    expect(state().placementPick).toMatchObject({ active: 2, reason: 'editor.place.wallIneligible' });
    expect(added()).toHaveLength(0);
  });
  it('keeps the arrow selection under a moving pointer and drops the reason when the pointer leaves', () => {
    start(long);
    act(() => state().hoverPlacementWall(2));
    expect(state().placementPick?.active).toBe(2);
    press(window, 'ArrowRight');
    act(() => state().hoverPlacementWall(2));
    expect(state().placementPick?.active).toBe(0);
    act(() => state().hoverPlacementWall(1));
    expect(state().placementPick?.reason).toBe('editor.place.wallIneligible');
    act(() => state().leavePlacementWall());
    expect(state().placementPick).toMatchObject({ active: 0, reason: null });
    press(window, 'Enter');
    expect(added()[0]).toMatchObject({ wallIndex: 0 });
  });
  it('does not survive a reload of the same design', () => {
    request(vase);
    act(() => load(true));
    expect(state().placementChoice).toBeNull();
    start();
    act(() => load(true));
    expect(state().placementPick).toBeNull();
  });
  it('does not survive the editor', () => {
    start();
    act(() => root.render(null));
    expect(state().placementPick).toBeNull();
  });
  it('ends on undo and on redo', () => {
    request(sofa);
    start();
    act(() => state().undo());
    expect(state().placementPick).toBeNull();
    start();
    act(() => state().redo());
    expect(state().placementPick).toBeNull();
    expect(added()).toHaveLength(1);
  });
  it('picks walls in 3D only: leaves the plan view first and ends when the view goes back', () => {
    act(() => state().setCameraMode('FLOOR_PLAN'));
    useEditorStore.setState({ cameraRestore: { nonce: 1 } as never });
    start();
    expect(state()).toMatchObject({ cameraMode: 'ORBIT', cameraRestore: null });
    expect(state().placementPick).not.toBeNull();
    act(() => state().setCameraMode('TOP_DOWN'));
    expect(state().placementPick).toBeNull();
  });
  it('judges the plan limit again at the wall commit', () => {
    start();
    useEditorStore.setState({ placementLimit: 1 });
    press(window, 'Enter');
    expect(added()).toHaveLength(0);
    expect(state().placementPick).toBeNull();
    expect(state().placementNotice).toBe('editor.placementLimit');
  });
  it('commits nothing while the plan limit is unknown', () => {
    request(vase);
    useEditorStore.setState({ placementLimit: undefined });
    click(radio('FLOOR'));
    expect(state().placementChoice).not.toBeNull();
    useEditorStore.setState({ placementLimit: null });
    click(radio('WALL'));
    useEditorStore.setState({ placementLimit: undefined });
    press(window, 'Enter');
    expect(state().placementPick).not.toBeNull();
    expect(added()).toHaveLength(0);
  });
  it('tells a TV with nothing to stand on to add furniture first', () => {
    load(false);
    request(tv);
    expect(radios()).toEqual(['placement-mode-SURFACE']);
    expect(radio('SURFACE').hasAttribute('aria-checked')).toBe(false);
    expect(document.activeElement).toBe(radio('SURFACE'));
    expect(container.querySelector('[data-testid="placement-add-host"]')).not.toBeNull();
    expect(added()).toHaveLength(0);
  });
  it('moves focus to the editor menu when the wall pick ends', () => {
    const menu = document.createElement('button');
    menu.setAttribute('data-editor-menu-trigger', '');
    document.body.append(menu);
    for (const end of [() => press(window, 'Escape'), () => press(window, 'Enter'), () => act(() => state().setCameraMode('FLOOR_PLAN'))]) {
      useEditorStore.setState({ cameraMode: 'ORBIT' });
      start();
      end();
      expect(document.activeElement).toBe(menu);
    }
    menu.remove();
  });
});

describe('copy', () => {
  it('has the same editor.place keys in Turkish and English', () => {
    const keys = (value: object): string[] =>
      Object.entries(value).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object).map((rest) => `${k}.${rest}`) : [k]));
    expect(keys(tr.editor.place)).toEqual(keys(en.editor.place));
  });
});
