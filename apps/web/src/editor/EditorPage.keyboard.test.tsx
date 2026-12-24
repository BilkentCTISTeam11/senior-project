// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import type * as ReactI18next from 'react-i18next';
import type { EditorProduct } from './editor.api';
import { handleCapturedKey } from './capturedKeyboard';

vi.mock('./useOpeningsPersist', () => ({ useApplyOpeningProduct: () => vi.fn() }));
vi.mock('react-router', () => ({
  useParams: () => ({ designId: 'loading-design' }),
  useNavigate: () => vi.fn(),
  useLocation: () => ({ key: 'test', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// PRO-V1-8: the off-platform products are a react-query read of their own (EditorPage.external.test.tsx).
vi.mock('./external/externalItems', async (importOriginal) => ({ ...(await importOriginal<object>()), useDesignExternalProducts: () => ({ data: undefined, isError: false }) }));
vi.mock('./editor.api', () => ({
  fetchProductsBatch: vi.fn(),
  useDesign: () => ({}),
  useRoom: () => ({}),
  useSaveDesign: () => ({}),
}));
vi.mock('./sheets/CostSheet', () => ({ CostSheet: () => null, useCostSummary: () => ({}) }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({}) }));
vi.mock('./three/Viewport', () => ({ Viewport: () => null }));
const queryClient = new QueryClient();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
const product: EditorProduct = {
  displayOnly: false,
  id: 'p',
  slug: 'p',
  name: 'P',
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 1,
  height: 1,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
};
beforeEach(() => {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    ceilingHeight: 3,
    floorPolygon: [
      [0, 0],
      [6, 0],
      [6, 6],
      [0, 6],
    ],
    capturedObjects: [
      {
        id: 'scan',
        category: 'seating.sofa',
        width: 1,
        depth: 1,
        height: 1,
        position: { x: 2, y: 0, z: 2 },
        rotationY: 0,
      },
    ],
  });
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'D',
    version: 1,
    room,
    scene: {
      ...emptyScene('r'),
      items: [
        {
          id: 'item',
          productId: 'p',
          assetVersion: 1,
          variantId: null,
          anchor: 'FLOOR',
          origin: 'MANUAL',
          position: { x: 4, y: 0, z: 4 },
          rotationY: 0,
        },
      ],
    },
    products: [product],
  });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  root = createRoot(document.createElement('div'));
  // Keep the page on its loading view: the real page keyboard effect still mounts.
  act(() => root.render(<QueryClientProvider client={queryClient}><EditorPage /></QueryClientProvider>));
});
afterEach(() => act(() => root.unmount()));
const escape = () =>
  act(() =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
it.each(['scan', 'item'])(
  'Escape cancels an owned %s drag and keeps selection and sheet',
  (kind) => {
    const original = useEditorStore.getState().scene;
    act(() => {
      const store = useEditorStore.getState();
      if (kind === 'scan') store.selectCaptured('scan');
      else store.select('item');
      store.openSheet('openings');
      store.setDragging(true, 7);
      if (kind === 'scan') store.moveCapturedTo('scan', 3, 3);
      else store.moveItem('item', { x: 3, y: 0, z: 3 });
    });
    const before = useEditorStore.getState();
    escape();
    expect(useEditorStore.getState().dragging).toBe(false);
    expect(useEditorStore.getState().scene).toBe(original);
    expect(useEditorStore.getState().past).toBe(before.past);
    expect(useEditorStore.getState().future).toBe(before.future);
    expect(useEditorStore.getState().sheet).toBe('openings');
    expect(useEditorStore.getState().selectedCapturedId).toBe(before.selectedCapturedId);
    expect(useEditorStore.getState().selectedId).toBe(before.selectedId);
  },
);

it.each(['scan', 'item'])(
  'ignores all editing keys during a %s drag and adds exactly one undo entry on release',
  (kind) => {
    act(() => {
      const store = useEditorStore.getState();
      store.colorCaptured('scan', '#123456');
      store.nudgeCaptured('scan', 0.01, 0);
      store.undo(); // Both undo and redo are available before the drag.
      if (kind === 'scan') store.selectCaptured('scan');
      else store.select('item');
      store.setDragging(true, 7);
      if (kind === 'scan') store.moveCapturedTo('scan', 3, 3);
      else store.moveItem('item', { x: 3, y: 0, z: 3 });
    });
    const before = useEditorStore.getState();
    for (const key of [
      { key: 'r' },
      { key: 'ArrowRight' },
      { key: 'Delete' },
      { key: 'Backspace' },
      { key: 'z', ctrlKey: true },
      { key: 'z', ctrlKey: true, shiftKey: true },
      { key: 'z', metaKey: true },
    ]) {
      act(() =>
        document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true })),
      );
      const after = useEditorStore.getState();
      expect(after.scene).toBe(before.scene);
      expect(after.past).toBe(before.past);
      expect(after.future).toBe(before.future);
      expect(after.selectedId).toBe(before.selectedId);
      expect(after.selectedCapturedId).toBe(before.selectedCapturedId);
      expect(after.dragging).toBe(true);
    }
    act(() => useEditorStore.getState().setDragging(false, 7));
    expect(useEditorStore.getState().past).toHaveLength(before.past.length + 1);
    expect(useEditorStore.getState().future).toHaveLength(0);
  },
);

it('the captured key router also rejects edits during a drag when called directly', () => {
  act(() => {
    useEditorStore.getState().selectCaptured('scan');
    useEditorStore.getState().setDragging(true, 7);
  });
  const before = useEditorStore.getState().scene;
  for (const key of ['r', 'ArrowRight', 'Delete']) {
    const event = { key, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault: vi.fn() };
    expect(handleCapturedKey(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(useEditorStore.getState().scene).toBe(before);
  }
});

it.each(['opening', 'slider'])('Escape during an unowned %s drag does nothing', () => {
  act(() => useEditorStore.getState().setDragging(true));
  const before = useEditorStore.getState();
  escape();
  expect(useEditorStore.getState()).toBe(before);
});

it.each(['scan', 'item'])('Escape during an owned %s drag cancels before a focused input owns keys', (kind) => {
  const original = useEditorStore.getState().scene;
  act(() => {
    const store = useEditorStore.getState();
    if (kind === 'scan') store.selectCaptured('scan'); else store.select('item');
    store.openSheet('openings'); store.setDragging(true, 7);
    if (kind === 'scan') store.moveCapturedTo('scan', 3, 3); else store.moveItem('item', { x: 3, y: 0, z: 3 });
  });
  const input = document.createElement('input'); document.body.appendChild(input); input.focus();
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => input.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, sheet: 'openings' });
  expect(useEditorStore.getState().scene).toBe(original);
  input.remove();
});
