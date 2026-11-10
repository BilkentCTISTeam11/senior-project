// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { libraryTabHidden } from '../builtinFinishes';
import { resetCatalogMemory, writeSurfaceNav } from '../catalogMemory';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { oak, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { SurfacePicker } from './SurfaceCatalog';

/** CV2-19 C: the Kütüphane tab is hidden per target, only while the catalogue has products (the master switch is off by default). */
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let catalogue: EditorProduct[] = [oak];
let failing = false;

function Panel({ target, hide = true }: { target: 'FLOOR' | 'WALL' | 'CEILING'; hide?: boolean }) {
  const scene = useEditorStore((s) => s.scene!);
  const current = target === 'FLOOR' ? scene.floor : target === 'WALL' ? scene.defaultWall : { key: 'wall/paint-white' };
  return (
    <SurfacePicker current={current} target={target} onPick={() => undefined} hideLibrary={hide}>
      <p>Library swatches</p>
    </SurfacePicker>
  );
}
async function render(target: 'FLOOR' | 'WALL' | 'CEILING', hide = true) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Panel target={target} hide={hide} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  resetCatalogMemory();
  catalogue = [oak];
  failing = false;
  await i18n.changeLanguage('tr');
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 'd', version: 1, room: surfaceRoom, scene: surfaceScene(), products: [oak],
  });
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => {
      if (failing) throw new Error('offline');
      return path.startsWith('/products/batch')
        ? catalogue
        : { items: catalogue, page: 1, pageSize: 24, total: catalogue.length };
    });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
});
const tabs = () => [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);

it('hides the Kütüphane tab for the floor while the catalogue has products, and names the built-in as Mevcut', async () => {
  await render('FLOOR');
  expect(tabs()).toEqual([]);
  expect(container.textContent).not.toContain('Library swatches');
  expect(container.querySelector('[data-testid="surface-current-builtin"]')?.textContent).toBe('Mevcut: Açık meşe');
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain('Meşe parke'), { timeout: 2000 });
  });
});

it('hides it for the wall target too', async () => {
  await render('WALL');
  expect(tabs()).toEqual([]);
  expect(container.querySelector('[data-testid="surface-current-builtin"]')?.textContent).toBe('Mevcut: Beyaz boya');
});

it('shows the library with zero catalogue products', async () => {
  catalogue = [];
  await render('FLOOR');
  expect(tabs()).toEqual(['Kütüphane', 'Katalog']);
  expect(container.textContent).toContain('Library swatches');
});

it('shows the library when the catalogue query fails (offline or error)', async () => {
  failing = true;
  await render('FLOOR');
  expect(tabs()).toEqual(['Kütüphane', 'Katalog']);
  expect(container.textContent).toContain('Library swatches');
});

it('keeps the library for the ceiling and for a picker that did not opt in (structures, others)', async () => {
  await render('CEILING');
  expect(tabs()).toEqual(['Kütüphane', 'Katalog']);
  await render('FLOOR', false);
  expect(tabs()).toEqual(['Kütüphane', 'Katalog']);
});

it('never opens a hidden tab from the remembered segment', async () => {
  writeSurfaceNav('FLOOR', { segment: 'library' });
  await render('FLOOR');
  expect(container.textContent).not.toContain('Library swatches');
  expect(tabs()).toEqual([]);
});

it('libraryTabHidden: the master switch, the opt-in, the target and the catalogue answer all have to agree', () => {
  const base = { hideLibrary: true, target: 'FLOOR', catalogCount: 3, catalogError: false, show: false };
  expect(libraryTabHidden(base)).toBe(true);
  expect(libraryTabHidden({ ...base, show: true })).toBe(false);
  expect(libraryTabHidden({ ...base, hideLibrary: false })).toBe(false);
  expect(libraryTabHidden({ ...base, target: 'CEILING' })).toBe(false);
  expect(libraryTabHidden({ ...base, catalogCount: 0 })).toBe(false);
  expect(libraryTabHidden({ ...base, catalogCount: null })).toBe(false);
  expect(libraryTabHidden({ ...base, catalogError: true })).toBe(false);
});
