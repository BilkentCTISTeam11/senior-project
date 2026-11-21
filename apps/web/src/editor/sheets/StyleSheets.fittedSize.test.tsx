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

vi.mock('../../api/client', () => ({ api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOOR_ID = '00000000-0000-4000-8000-0000000000d1';
const door: EditorProduct = {
  ...oak,
  id: DOOR_ID,
  slug: 'door',
  name: 'Ahşap kapı',
  kind: 'OBJECT',
  width: 0.9,
  height: 2.1,
  depth: 0.05,
  anchorType: 'WALL',
  variants: [],
  surface: null,
  opening: { productId: DOOR_ID, openingType: 'DOOR', operation: 'SINGLE_LEAF' },
};
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 2.6,
  floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]],
  openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', offset: 1, width: 0.9, height: 2.1 }],
});

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'r',
    name: 'd',
    version: 1,
    room,
    scene: emptyScene('r'),
    products: [door],
  });
  vi.mocked(api).mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith('/designs/d/opening-product'))
      return {
        design: { version: 2, scene: useEditorStore.getState().scene },
        room: { id: 'r', updatedAt: 'x', document: room },
      };
    if (path.startsWith('/products/batch')) return [door];
    return { items: [door], page: 1, pageSize: 40, total: 1 };
  });
  useEditorStore.setState({ openingPickerFor: 'o1' }); // opens the product picker on mount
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
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const inputs = () => [...container.querySelectorAll<HTMLInputElement>('[data-testid="opening-card"] input[type="number"]')];
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const fit = () =>
  act(() => {
    useEditorStore.getState().setOpeningProduct('o1', { productId: DOOR_ID });
  });
const submit = () =>
  act(() => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

it('width and height are enabled without a product and disabled with one, showing the product size and the hint', () => {
  expect(inputs().every((i) => !i.disabled)).toBe(true);
  expect(container.textContent).not.toContain('Ölçü ürüne bağlı');
  fit();
  const [w, h] = inputs() as [HTMLInputElement, HTMLInputElement];
  expect(w.disabled).toBe(true);
  expect(h.disabled).toBe(true);
  expect(w.value).toBe('90');
  expect(h.value).toBe('210');
  expect(container.textContent).toContain('Ölçü ürüne bağlı');
});

it('commitSize refuses a size change on a fitted opening and sends nothing', () => {
  type(inputs()[1]!, '250'); // typed before the product was fitted
  fit();
  vi.mocked(api).mockClear();
  submit();
  expect(container.textContent).toContain('Ölçü ürüne bağlı');
  expect(api).not.toHaveBeenCalled();
});

it('shows the actual hole size and, when it differs from the product by more than 1 mm, the product size and the misfit hint', () => {
  // The hole is 90 x 210 and the product 95 x 215: more than 1 mm apart, so the product size and the misfit hint appear.
  useEditorStore.setState({ products: { [DOOR_ID]: { ...door, width: 0.95, height: 2.15 } } });
  fit();
  const [w, h] = inputs() as [HTMLInputElement, HTMLInputElement];
  expect(w.value).toBe('90');
  expect(h.value).toBe('210');
  expect(container.textContent).toContain('ürün: 95×215 cm');
  expect(container.textContent).toContain('Ürünü yeniden seçin');
});

it('a barn (SURFACE) is judged by its hole: a 90 x 210 opening is no misfit though the leaf is 100 x 220 (CV2-16g1b-1a-ii)', () => {
  const barn = { ...door, width: 1.0, height: 2.2, opening: { ...door.opening!, operation: 'SLIDING' as const, slideMode: 'SURFACE' as const, clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' as const } };
  useEditorStore.setState({ products: { [DOOR_ID]: barn } });
  fit();
  expect(container.textContent).not.toContain('Ürünü yeniden seçin');
  // an opening that is as big as the leaf is the misfit: the hint names the hole the product wants
  act(() => useEditorStore.getState().setRoom({ ...room, openings: [{ ...room.openings[0]!, width: 1.0, height: 2.2 }] } as never));
  expect(container.textContent).toContain('ürün: 90×210 cm');
  expect(container.textContent).toContain('Ürünü yeniden seçin');
});

it('fitting a product clears the stale size draft', async () => {
  type(inputs()[1]!, '250');
  expect(inputs()[1]!.value).toBe('250');
  const card = await vi.waitFor(() => {
    const b = [...container.querySelectorAll('button')].find((x) => x.textContent?.includes('Ahşap kapı'));
    if (!b) throw new Error('no card');
    return b;
  }, { timeout: 2000 });
  await act(async () => {
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  await act(async () => {});
  expect(inputs()[1]!.value).toBe('210');
  expect(container.querySelector('form button[type="submit"]')!.hasAttribute('disabled')).toBe(true);
});
