// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { useEditorStore } from '../editor.store';
import { type EditorProduct } from '../editor.api';
import { oak, paint, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { SurfacePicker } from './SurfaceCatalog';

vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
/** What the catalogue listing and batch return; reset to the oak fixture before each test. */
let catalogue: EditorProduct[] = [oak];
function Panel() {
  const ref = useEditorStore((s) => s.scene!.floor);
  return (
    <SurfacePicker current={ref} target="FLOOR" onPick={useEditorStore.getState().setFloor}>
      <p>Library swatches</p>
      <button type="button" onClick={() => useEditorStore.getState().setFloor('floor/oak-light')}>
        Oak swatch
      </button>
    </SurfacePicker>
  );
}
beforeEach(async () => {
  resetCatalogMemory();
  catalogue = [oak];
  await i18n.changeLanguage('tr');
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: surfaceRoom,
    scene: surfaceScene(),
    products: [oak],
  });
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) =>
      path.startsWith('/products/batch')
        ? catalogue
        : {
            items: catalogue,
            page: 1,
            pageSize: 24,
            total: catalogue.length,
          },
    );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Panel />
      </QueryClientProvider>,
    );
  });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
});
async function click(text: string) {
  const button = [...container.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(text),
  )!;
  expect(button).toBeDefined();
  await act(async () => {
    button.click();
    await new Promise((done) => setTimeout(done, 20));
  });
}
async function waitForCards() {
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain('Meşe parke'), {
      timeout: 2000,
    });
  });
}
it('has keyboard-operated tabs, filtered catalog cards, variant chips and one undo per pick', async () => {
  const library = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
  act(() => {
    library.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(document.activeElement?.textContent).toBe('Katalog');
  await waitForCards();
  expect(
    vi
      .mocked(api)
      .mock.calls.some(
        ([path]) => path.includes('kind=SURFACE') && path.includes('surfaceTarget=FLOOR'),
      ),
  ).toBe(true);
  expect(container.textContent).toContain('₺180/m²');
  expect(container.textContent).toContain('Lâl Ev');
  await click('Meşe parke');
  expect(useEditorStore.getState().scene!.floor).toEqual({
    key: 'floor/oak-light',
    productId: oak.id,
  });
  expect(useEditorStore.getState().past).toHaveLength(1);
  await click('Koyu');
  expect(useEditorStore.getState().scene!.floor.variantId).toBe(oak.variants[0]!.id);
  expect(useEditorStore.getState().past).toHaveLength(2);
  // 60-F: no "Kütüphaneye dön"; the tabs only switch the list (no commit) and a library swatch replaces the product.
  expect(container.textContent).not.toContain('Kütüphaneye dön');
  await click('Kütüphane');
  expect(container.textContent).toContain('Library swatches');
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Kütüphane');
  expect(useEditorStore.getState().scene!.floor.productId).toBe(oak.id);
  expect(useEditorStore.getState().past).toHaveLength(2);
  await click('Oak swatch');
  expect(useEditorStore.getState().scene!.floor).toEqual({ key: 'floor/oak-light' });
  expect(useEditorStore.getState().past).toHaveLength(3);
});
it('shows the unavailable note on an existing reference while preserving its fallback', async () => {
  act(() => {
    useEditorStore.getState().addProducts([{ ...oak, available: false }]);
    useEditorStore.getState().setFloor({ key: 'floor/oak-light', productId: oak.id });
  });
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Ürün artık satışta değil');
  expect(container.textContent).not.toContain('Kütüphaneye dön');
  await click('Kütüphane');
  await click('Oak swatch');
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(useEditorStore.getState().scene!.floor.productId).toBeUndefined();
});
it('60-B: a pointer pick of a catalogue finish lowers the phone sheet to small; a keyboard pick does not', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  act(() => useEditorStore.getState().openSheet('floor'));
  const library = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
  act(() => {
    library.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  await waitForCards();
  const card = () =>
    [...container.querySelectorAll('button')].find((node) => node.textContent?.includes('Meşe parke'))!;
  await click('Meşe parke'); // element.click(): detail 0, as keyboard activation
  expect(useEditorStore.getState().sheetSnap).toBe('half');
  act(() => {
    card().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(useEditorStore.getState().scene!.floor.productId).toBe(oak.id);
  expect(useEditorStore.getState().sheetSnap).toBe('small');
  vi.unstubAllGlobals();
});

it('shows the 512 px thumbnail on an M2 card, the colour map only without one, and a swatch for paint', async () => {
  const thumb = 'https://example.test/oak-thumb-512.webp';
  catalogue = [
    { ...oak, thumbnailUrl: thumb },
    {
      ...oak,
      id: '00000000-0000-4000-8000-000000000010',
      name: 'Ceviz parke',
      surface: { ...oak.surface!, colorMapUrl: 'https://example.test/walnut-1k.jpg' },
    },
    {
      ...paint,
      thumbnailUrl: 'https://example.test/paint-thumb.webp',
      surface: { ...paint.surface!, targets: ['FLOOR'], paintHex: '#f4f1ea' },
    },
  ];
  await click('Katalog');
  await waitForCards();
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain('Beyaz boya'), {
      timeout: 2000,
    });
  });
  const sources = [
    ...container.querySelectorAll<HTMLImageElement>('[data-testid="surface-card-thumb"]'),
  ].map((img) => img.getAttribute('src'));
  expect(sources).toEqual([thumb, 'https://example.test/walnut-1k.jpg']);
  const allSources = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));
  expect(allSources).not.toContain(oak.surface!.colorMapUrl);
  expect(allSources).not.toContain('https://example.test/paint-thumb.webp');
  expect(container.querySelectorAll('[data-testid="surface-paint-swatch"]')).toHaveLength(1);
});
