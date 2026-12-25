// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../../test-i18n';
import { VendorProductsPage } from './VendorProductsPage';

/** z8tj1j0h0j: search by name in the vendor's product list. */
const api = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', () => ({ api, apiUpload: vi.fn(), isApiError: () => false }));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canWrite: true, canPublish: true }) }));
vi.mock('../../vendor/vendorModels.api', () => ({ useVendorModelStatuses: () => ({ data: undefined }) }));
vi.mock('../../catalog/categories.api', () => ({ useCategoryName: () => () => '' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let catalogueSize = 40;
const product = (name: string) => ({
  id: name, slug: name, name, status: 'ACTIVE', price: 10, currency: 'TRY', category: null, thumbnailUrl: null, asset: null,
  isBundle: false, imageCount: 0, viewCount: 0, takenDownAt: null, family: null,
});
const respond = (path: string) => {
  const q = new URL(path, 'http://x').searchParams.get('q');
  const names = catalogueSize === 0 || q === 'yok' ? [] : [q ? `Bulunan ${q}` : 'Koltuk'];
  return Promise.resolve({
    items: names.map(product),
    page: 1,
    pageSize: 30,
    total: q ? names.length : catalogueSize,
    counts: { all: catalogueSize, DRAFT: 0, ACTIVE: catalogueSize, INACTIVE: 0 },
    entitlements: { plan: { code: 'x', name: 'x' }, planHidden: true, activeListings: { used: 0, limit: 200 } },
  });
};

let root: Root;
let host: HTMLDivElement;
async function render() {
  const i18n = await testI18n('tr');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <VendorProductsPage />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  );
}
/** Polls with a short `act` each time: updates queued inside one long `act` would not render until it ends. */
async function waitFor(check: () => void) {
  for (let i = 0; i < 100; i += 1) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    try {
      return check();
    } catch {
      // not there yet
    }
  }
  check();
}
const text = () => host.textContent ?? '';
const field = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const paths = () => api.mock.calls.map(([path]) => path as string);
const click = (match: (button: HTMLButtonElement) => boolean) =>
  act(() => [...host.querySelectorAll('button')].find(match)!.click());
function type(value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  catalogueSize = 40;
  api.mockReset().mockImplementation(respond);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('vendor product search', () => {
  it('asks once for the typed words, keeps focus and works with the status chip', async () => {
    await render();
    await waitFor(() => expect(text()).toContain('Koltuk'));
    expect(host.querySelector(`label[for="${field().id}"]`)?.textContent).toBe('Ürün adına göre ara');
    field().focus();
    type('ma');
    type('masa ');
    await waitFor(() => expect(text()).toContain('Bulunan masa'));
    expect(paths()).toEqual(['/vendor/products?page=1&pageSize=30', '/vendor/products?page=1&pageSize=30&q=masa']);
    expect(document.activeElement).toBe(field());
    click((b) => b.textContent === 'Aktif');
    await waitFor(() => expect(paths().at(-1)).toBe('/vendor/products?status=ACTIVE&page=1&pageSize=30&q=masa'));
  });

  it('starts a new search on the first page', async () => {
    await render();
    await waitFor(() => expect(text()).toContain('Koltuk'));
    click((b) => b.textContent === 'Sonraki');
    await waitFor(() => expect(paths().at(-1)).toBe('/vendor/products?page=2&pageSize=30'));
    type('masa');
    await waitFor(() => expect(paths().at(-1)).toBe('/vendor/products?page=1&pageSize=30&q=masa'));
    expect(paths()).not.toContain('/vendor/products?page=2&pageSize=30&q=masa');
  });

  it('says there is no result, never the first-product state, and clearing brings the list back', async () => {
    await render();
    await waitFor(() => expect(text()).toContain('Koltuk'));
    type('yok');
    await waitFor(() => expect(text()).toContain('“yok” için sonuç yok'));
    expect(text()).not.toContain('İlk ürün');
    click((b) => b.textContent === 'Aramayı temizle');
    await waitFor(() => expect(text()).toContain('Koltuk'));
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(text()).not.toContain('için sonuç yok');
  });

  it('has no search field while the catalogue is empty', async () => {
    catalogueSize = 0;
    await render();
    await waitFor(() => expect(text()).toContain('İlk ürününüzü ekleyin'));
    expect(field()).toBeNull();
  });
});
