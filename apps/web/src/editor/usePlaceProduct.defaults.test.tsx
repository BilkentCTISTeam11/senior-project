// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_SPOT_PRODUCT_ID,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
} from '@keyif/scene-engine';
import { type EditorProduct, fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import { product } from './recessTestKit';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorIntents } from './usePlaceProduct';

/** CV2-19 C: the whole defaults flow against the REAL store (nothing of the store is mocked), in StrictMode. */
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: null } } } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 5), ceilingHeight: 2.7,
  openings: [
    { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'd2', wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
  ],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const surface = (id: string, target: 'WALL' | 'FLOOR') =>
  ({ ...product(id, { anchorType: 'SURFACE' }), kind: 'SURFACE', surface: { targets: [target], priceUnit: 'M2' } }) as EditorProduct;
const spot = product(DEFAULT_SPOT_PRODUCT_ID, { anchorType: 'CEILING', fixtureType: 'SPOT', width: 0.1, depth: 0.1, height: 0.035 });
const door = { ...product(DEFAULT_DOOR_PRODUCT_ID, { width: 1.016, height: 2.106 }), opening: { productId: DEFAULT_DOOR_PRODUCT_ID, openingType: 'DOOR', operation: 'SINGLE_LEAF' } } as EditorProduct;
const applyDoor = vi.fn();

function Harness() {
  useEditorIntents('design', true, applyDoor);
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchProductsBatch).mockResolvedValue([
    surface(DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL'), surface(DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'FLOOR'), door, spot,
  ]);
  useEditorStore.getState().load({ designId: 'design', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] });
  // The editor page's flushDesignSave: the save lands and the design is clean (version 2).
  useEditorStore.setState({
    flushDesignSave: async () => {
      useEditorStore.getState().markSaved(2, useEditorStore.getState().scene!, { scene: useEditorStore.getState().scene!, name: 'D' });
      return null;
    },
  });
  // The pick-product hook's local effect on the store, as `useApplyOpeningProduct` applies it.
  applyDoor.mockImplementation(async (input: { openingId: string; product: EditorProduct }) => {
    useEditorStore.getState().setOpeningProductQuiet(input.openingId, { productId: input.product.id });
  });
});
afterEach(() => { document.body.innerHTML = ''; });

it('applies wall, floor and spots in one undo step, then two doors outside history; one undo reverts only wall, floor and spots', async () => {
  const router = createMemoryRouter([{ path: '/editor/design', element: <Harness /> }], { initialEntries: ['/editor/design?newRoom=1'] });
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<StrictMode><RouterProvider router={router} /></StrictMode>); });
  await act(async () => {});

  // Once, even in StrictMode.
  expect(fetchProductsBatch).toHaveBeenCalledTimes(1);
  expect(applyDoor).toHaveBeenCalledTimes(2);
  const state = useEditorStore.getState();
  expect(state.scene!.defaultWall.productId).toBe(DEFAULT_WALL_SURFACE_PRODUCT_ID);
  expect(state.scene!.floor.productId).toBe(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
  expect(state.scene!.items.length).toBeGreaterThan(0);
  expect(state.scene!.openings?.map((o) => o.productId)).toEqual([DEFAULT_DOOR_PRODUCT_ID, DEFAULT_DOOR_PRODUCT_ID]);
  expect(state.past).toHaveLength(1);
  expect(state.dirty).toBe(false);
  expect(state.autosaveHold).toBe(false);

  state.undo();
  const undone = useEditorStore.getState().scene!;
  expect(undone.defaultWall.productId).toBeUndefined();
  expect(undone.floor.productId).toBeUndefined();
  expect(undone.items).toHaveLength(0);
  expect(undone.openings?.map((o) => o.productId)).toEqual([DEFAULT_DOOR_PRODUCT_ID, DEFAULT_DOOR_PRODUCT_ID]);
  act(() => root.unmount());
});
