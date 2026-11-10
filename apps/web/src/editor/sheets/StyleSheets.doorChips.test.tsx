// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { oak } from '../surfaceProducts.fixtures';
import { RoomSheet } from './StyleSheets';

/** CV2-19 C: the procedural shape/colour chips of a DOOR step aside only when a catalogue product can be fitted; windows keep them. */
vi.mock('../../api/client', () => ({ api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOOR_ID = '00000000-0000-4000-8000-0000000000d1';
const WINDOW_ID = '00000000-0000-4000-8000-0000000000e1';
const opening = (id: string, type: 'DOOR' | 'WINDOW'): EditorProduct => ({
  ...oak, id, slug: id, name: type === 'DOOR' ? 'Ahşap kapı' : 'PVC pencere', kind: 'OBJECT', width: type === 'DOOR' ? 1.016 : 1.2,
  height: type === 'DOOR' ? 2.106 : 1.2, depth: 0.05, anchorType: 'WALL', variants: [], surface: null,
  opening: { productId: id, openingType: type, operation: 'SINGLE_LEAF' },
});
const base = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]],
};
const doorRoom = RoomDocumentSchema.parse({ ...base, openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', offset: 1, width: 0.9, height: 2.1 }] });
const windowRoom = RoomDocumentSchema.parse({ ...base, openings: [{ id: 'o1', wallIndex: 0, type: 'WINDOW', offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9 }] });

let root: Root;
let container: HTMLDivElement;
let catalogue: EditorProduct[] = [];
async function mount(room: typeof doorRoom, products: EditorProduct[]) {
  catalogue = products;
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene: emptyScene('r'), products: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoomSheet tab="openings" onClose={() => {}} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api).mockReset().mockImplementation(async (path: string) =>
    path.startsWith('/products/batch') ? catalogue : { items: catalogue, page: 1, pageSize: 40, total: catalogue.length },
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const card = () => container.querySelector('[data-testid="opening-card"]')!.textContent ?? '';

it('hides the shape and colour chips of a door that has a fitting catalogue product', async () => {
  await mount(doorRoom, [opening(DOOR_ID, 'DOOR')]);
  expect(card()).not.toContain('Şekil');
  expect(card()).not.toContain('Renk');
  expect(card()).toContain('Ürünle değiştir');
});

it('keeps the chips of a door when no product can be fitted (no products, or the fit is refused)', async () => {
  await mount(doorRoom, []);
  expect(card()).toContain('Şekil');
  expect(card()).toContain('Renk');
});

it('keeps the chips of a door whose only product does not fit (1.016 m door into a 0.95 m wall slot)', async () => {
  const narrow = RoomDocumentSchema.parse({ ...base, floorPolygon: [[0, 0], [0.95, 0], [0.95, 4], [0, 4]], openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', offset: 0.02, width: 0.9, height: 2.1 }] });
  await mount(narrow, [opening(DOOR_ID, 'DOOR')]);
  expect(card()).toContain('Şekil');
});

it('keeps the chips of a window even with a fitting window product', async () => {
  await mount(windowRoom, [opening(WINDOW_ID, 'WINDOW')]);
  expect(card()).toContain('Şekil');
  expect(card()).toContain('Renk');
});
