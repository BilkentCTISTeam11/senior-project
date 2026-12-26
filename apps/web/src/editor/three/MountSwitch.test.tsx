// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { type CameraMode, useEditorStore } from '../editor.store';
import { SelectedItemToolbar } from './PlacedItemMesh';

// The toolbar lives next to the 3D item meshes; their renderer hooks are not needed here.
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'tv',
  slug: 'tv',
  name: 'TV',
  price: 0,
  currency: 'TRY',
  width: 1.2,
  depth: 0.1,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
  mountable: true,
  categorySlug: 'ayna',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/tv.glb' },
  assetVersions: [],
  ...overrides,
});

const item = (overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'item',
  productId: 'tv',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 1.5 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...overrides,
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

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function show(
  items: PlacedItem[],
  products: EditorProduct[],
  cameraMode: CameraMode = 'ORBIT',
  roomToUse: RoomDocument = room,
) {
  useEditorStore.setState({
    room: roomToUse,
    scene: sceneOf(items),
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    validationBaseline: new Map(),
    selectedId: 'item',
    cameraMode,
    sheet: null,
    wallPick: false,
    surfacePick: null,
    past: [],
    future: [],
    dragging: false,
  });
  act(() => root.render(<SelectedItemToolbar />));
}

const group = () => host.querySelector('[role="radiogroup"]');
const radio = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.getAttribute('aria-label') === name,
  )!;

describe('mount switch in the selection toolbar', () => {
  it('shows for a floor/wall product in every editing mode, but not in the walkthrough', () => {
    for (const mode of [
      'ORBIT',
      'TOP_DOWN',
      'TOP_3D',
      'DOLLHOUSE',
      'ELEVATION',
      'FLOOR_PLAN',
    ] as const) {
      show([item()], [product({})], mode);
      expect(group(), mode).not.toBeNull();
    }
    show([item()], [product({})], 'WALKTHROUGH');
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(host.textContent).toBe('');
  });

  it('offers any two allowed floor/wall/surface anchors, with no forbidden option', () => {
    show([item()], [product({ allowedAnchors: ['FLOOR'], mountable: false })]);
    expect(group()).toBeNull();
    // CV2-08b E8: WALL + SURFACE also offers the switch.
    show([item({ anchor: 'SURFACE' })], [product({ allowedAnchors: ['WALL', 'SURFACE'] })]);
    expect(group()).not.toBeNull();
    expect(radio('editor.mount.floor')).toBeUndefined();
    expect(radio('editor.surface.mount')).toBeDefined();
    // An older payload without allowedAnchors falls back to the default anchor alone.
    show([item()], [product({ allowedAnchors: undefined })]);
    expect(group()).toBeNull();
  });

  it('hides the wall option of a TV that has no stand-less variant: only "on top" is left, so no switch', () => {
    const tv = product({ categorySlug: 'televizyon', anchorType: 'SURFACE', allowedAnchors: ['WALL', 'SURFACE'] });
    show([item({ anchor: 'SURFACE', parentItemId: 'unit' })], [tv]);
    expect(group()).toBeNull();
    // A TV already hung on a wall keeps its current option and can be moved on top (not back, once it leaves).
    show([item({ anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1, z: 0.05 } })], [tv]);
    expect(group()).not.toBeNull();
    expect(radio('editor.mount.wall').getAttribute('aria-checked')).toBe('true');
    expect(radio('editor.surface.mount')).toBeDefined();
    // A wall TV that is its own wall product (a stand-less model) is not hidden.
    show([item({ anchor: 'SURFACE', parentItemId: 'unit' })], [{ ...tv, anchorType: 'WALL' }]);
    expect(group()).not.toBeNull();
  });

  it('a TV saved on the floor (no longer allowed) shows the hint but no dead "lower to the floor" button', () => {
    const tv = product({ categorySlug: 'televizyon', anchorType: 'SURFACE', allowedAnchors: ['WALL', 'SURFACE'] });
    show([item({ anchor: 'FLOOR' })], [tv]);
    expect(group()).not.toBeNull();
    expect(radio('editor.mount.floor').getAttribute('aria-checked')).toBe('true');
    expect(host.querySelector('[data-testid="mount-not-offered"]')?.textContent).toBe('editor.mount.notOffered');
    expect(host.querySelector('[data-testid="mount-lower-to-floor"]')).toBeNull();
    expect(radio('editor.mount.wall')).toBeUndefined(); // hidden: no stand-less variant
    expect(radio('editor.surface.mount')).toBeDefined(); // the way out is "on top"
  });

  it('disables the wall option of a bed-sized product with the reason', () => {
    show([item()], [product({ categorySlug: 'yatak-basligi', depth: 2.1, height: 1.4 })]);
    const wall = radio('editor.mount.wall');
    expect(wall.getAttribute('aria-disabled')).toBe('true');
    expect(wall.title).toBe('editor.mount.tooDeep');
    act(() => wall.click());
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('FLOOR');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('editor.mount.tooDeep');
  });

  // CV2-23 C0d: the wall guard reads the lowest ceiling over the item's footprint, like the store's footprint readers.
  describe('wall guard under a lowered ceiling (footprint, not centre)', () => {
    // Footprint x 1.4..2.6 (width 1.2 at x = 2); the dropped area (ceiling 2.0) starts at x = 2.5, so the centre is outside it.
    const mirror = product({ categorySlug: 'ayna', width: 1.2, depth: 0.1, height: 1.5 });
    const dropped: RoomDocument = {
      ...room,
      ceilingAreas: [{ id: 'drop', x: 2.5, z: 0, width: 1.5, depth: 3, elevation: 0.7 }],
    };
    it('a room without a dropped area is unchanged: the wall option stays enabled', () => {
      show([item()], [mirror]);
      expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBeNull();
    });
    it('a footprint reaching under a dropped area refuses the wall as too tall (it was allowed on the centre)', () => {
      show([item()], [mirror], 'ORBIT', dropped);
      const wall = radio('editor.mount.wall');
      expect(wall.getAttribute('aria-disabled')).toBe('true');
      expect(wall.title).toBe('editor.mount.tooTall');
    });
    it('an item whose footprint is clear of the dropped area keeps the wall option', () => {
      show([item({ position: { x: 1, y: 0, z: 1.5 } })], [mirror], 'ORBIT', dropped);
      expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBeNull();
    });
    it('a floor item is judged where the remount puts it (the wall point, the wall rotation), not at its floor pose', () => {
      // The 1.2 m mirror stands at x = 3 facing -x (its back to the x = 4 wall), under a dropped strip x 2.5..3.5 only.
      // On the floor its footprint is under the strip; hung on the x = 4 wall it is clear of it.
      const strip: RoomDocument = {
        ...room,
        ceilingAreas: [{ id: 'drop', x: 2.5, z: 0, width: 1, depth: 3, elevation: 0.7 }],
      };
      show([item({ position: { x: 3, y: 0, z: 1.5 }, rotationY: -Math.PI / 2 })], [mirror], 'ORBIT', strip);
      expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBeNull();
      // Store parity: the store's own guard (`setItemAnchor`) agrees with the switch; it mounts instead of refusing.
      act(() => radio('editor.mount.wall').click());
      expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('WALL');
      // And the other way: a floor pose clear of the strip whose wall point is under it is refused.
      const nearStrip: RoomDocument = {
        ...room,
        ceilingAreas: [{ id: 'drop', x: 3.6, z: 0, width: 0.4, depth: 3, elevation: 0.7 }],
      };
      show([item({ position: { x: 3.3, y: 0, z: 1.5 }, rotationY: -Math.PI / 2 })], [mirror], 'ORBIT', nearStrip);
      expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBe('true');
      // Store parity: the store refuses the same remount with the same reason (called directly, as a disabled button never fires).
      expect(useEditorStore.getState().setItemAnchor('item', 'WALL')).toBe(false);
      expect(useEditorStore.getState().placementNotice).toBe('editor.mount.tooTall');
      expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('FLOOR');
    });
    it('a test-only ceiling member over the footprint is seen too', () => {
      const withMember = {
        ...room,
        ceilingMembers: [{ id: 'm', outline: [[2.2, 0], [2.4, 0], [2.4, 3], [2.2, 3]], drop: 0.7 }],
      } as RoomDocument;
      show([item()], [mirror], 'ORBIT', withMember);
      expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBe('true');
    });
  });

  it('keeps a way back for an item on a wall it is no longer allowed on: checked, "not offered", and "lower to the floor"', () => {
    const bed = product({ categorySlug: 'yatak-basligi', allowedAnchors: ['FLOOR'], mountable: false, depth: 0.1, height: 0.7 });
    show([item({ anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1.27, z: 0.05 } })], [bed]);
    expect(group()).not.toBeNull();
    expect(radio('editor.mount.wall').getAttribute('aria-checked')).toBe('true');
    expect(radio('editor.mount.wall').getAttribute('data-stale')).toBe('true');
    expect(host.querySelector('[data-testid="mount-not-offered"]')?.textContent).toBe('editor.mount.notOffered');
    const lower = host.querySelector<HTMLButtonElement>('[data-testid="mount-lower-to-floor"]')!;
    expect(lower.textContent).toBe('editor.mount.lowerToFloor');
    act(() => lower.click());
    expect(useEditorStore.getState().scene!.items[0]).toMatchObject({ anchor: 'FLOOR', position: { y: 0 } });
    expect(useEditorStore.getState().past).toHaveLength(1);
    // Back on the floor the stale hint is gone and, with one allowed option, so is the switch.
    expect(group()).toBeNull();
  });

  it('is a labelled radio group reflecting the anchor, and switches it in one undo step', () => {
    show([item()], [product({})]);
    expect(group()?.getAttribute('aria-label')).toBe('editor.mount.label');
    expect(radio('editor.mount.floor').getAttribute('aria-checked')).toBe('true');
    expect(radio('editor.mount.floor').tabIndex).toBe(0);
    expect(radio('editor.mount.wall').getAttribute('aria-checked')).toBe('false');
    expect(radio('editor.mount.wall').tabIndex).toBe(-1);
    // Short visible labels for the phone toolbar; the full phrase is the accessible name.
    expect(radio('editor.mount.floor').textContent).toBe('editor.mount.floorShort');
    expect(radio('editor.mount.wall').textContent).toBe('editor.mount.wallShort');
    expect(radio('editor.mount.wall').hasAttribute('title')).toBe(false);
    expect(radio('editor.mount.wall').hasAttribute('aria-describedby')).toBe(false);

    act(() => radio('editor.mount.wall').click());
    expect(useEditorStore.getState().scene!.items[0]).toMatchObject({
      anchor: 'WALL',
      wallIndex: 0,
    });
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(radio('editor.mount.wall').getAttribute('aria-checked')).toBe('true');

    // Arrow keys move to the other option and choose it, as in any radio group.
    act(() => {
      radio('editor.mount.wall').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('FLOOR');
    expect(document.activeElement).toBe(radio('editor.mount.floor'));
    expect(useEditorStore.getState().past).toHaveLength(2);
  });

  it('disables the wall option, and tapping it says why in a status line', () => {
    show([item()], [product({ width: 5 })]);
    const wall = radio('editor.mount.wall');
    expect(wall.getAttribute('aria-disabled')).toBe('true');
    expect(wall.title).toBe('editor.mount.noWall');
    const describedBy = wall.getAttribute('aria-describedby');
    expect(host.querySelector(`[id="${describedBy}"]`)?.textContent).toBe('editor.mount.noWall');
    expect(radio('editor.mount.floor').hasAttribute('aria-describedby')).toBe(false);
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => wall.click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe('editor.mount.noWall');
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('FLOOR');
    expect(useEditorStore.getState().past).toHaveLength(0);
  });

  it('removes the tapped no-wall status when undo restores a fitting product on the same item', () => {
    show([item()], [product({})]);
    act(() => useEditorStore.getState().replaceItem('item', product({ id: 'wide-tv', width: 5 })));
    expect(useEditorStore.getState().scene!.items[0]).toMatchObject({
      id: 'item',
      productId: 'wide-tv',
    });
    const wall = radio('editor.mount.wall');
    expect(wall.getAttribute('aria-disabled')).toBe('true');
    act(() => {
      wall.focus();
      wall.click();
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('editor.mount.noWall');
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().scene!.items[0]).toMatchObject({
      id: 'item',
      productId: 'tv',
    });
    expect(radio('editor.mount.wall')).toBe(wall);
    expect(document.activeElement).toBe(wall);
    expect(wall.hasAttribute('aria-disabled')).toBe(false);
    expect(wall.hasAttribute('aria-describedby')).toBe(false);
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => wall.click());
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('WALL');
  });

  it('keeps host mount switching enabled when it carries guests', () => {
    show(
      [
        item(),
        item({
          id: 'child',
          parentItemId: 'item',
          anchor: 'SURFACE',
          position: { x: 2, y: 0.7, z: 1.5 },
        }),
      ],
      [product({ carriesItems: true })],
    );
    expect(radio('editor.mount.wall').hasAttribute('aria-disabled')).toBe(false);
    act(() => radio('editor.mount.wall').click());
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('WALL');
    expect(useEditorStore.getState().past).toHaveLength(1);
  });

  it('does not reuse a tapped reason when the current disabling cause changes', () => {
    show([item()], [product({ width: 5 })]);
    act(() => radio('editor.mount.wall').click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe('editor.mount.noWall');
    act(() => useEditorStore.setState({ dragging: true }));
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => radio('editor.mount.wall').click());
    act(() => useEditorStore.setState({ dragging: false }));
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => radio('editor.mount.wall').click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe('editor.mount.noWall');
  });

  it('lets the editor shortcuts through; only the arrow keys stay in the group', () => {
    show([item()], [product({})]);
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    window.addEventListener('keydown', listener);
    try {
      for (const key of ['z', 's', 'Escape', 'Delete', 'r', 'ArrowRight']) {
        radio('editor.mount.floor').dispatchEvent(
          new KeyboardEvent('keydown', { key, ctrlKey: key === 'z' || key === 's', bubbles: true }),
        );
      }
    } finally {
      window.removeEventListener('keydown', listener);
    }
    expect(seen).toEqual(['z', 's', 'Escape', 'Delete', 'r']);
  });

  it('is disabled while a drag is in progress', () => {
    show([item()], [product({})]);
    act(() => useEditorStore.setState({ dragging: true }));
    expect(radio('editor.mount.wall').getAttribute('aria-disabled')).toBe('true');
    expect(radio('editor.mount.floor').getAttribute('aria-disabled')).toBe('true');
    act(() => radio('editor.mount.wall').click());
    expect(useEditorStore.getState().scene!.items[0]!.anchor).toBe('FLOOR');
    // A drag ends by itself: no reason line for it.
    expect(host.querySelector('[role="status"]')).toBeNull();
  });
});
