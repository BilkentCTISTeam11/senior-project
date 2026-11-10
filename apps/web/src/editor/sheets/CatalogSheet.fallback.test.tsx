// @vitest-environment jsdom
// CV2-22: a replace/add sheet opened on a thin new category lists its nearest public ancestor instead of an empty state.
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { CategoryNode } from '../../catalog/categories.api';
import { resetCatalogMemory } from '../catalogMemory';
import { CatalogSheet, nearestPublicSlug } from './CatalogSheet';

const mocks = vi.hoisted(() => ({
  tree: undefined as CategoryNode[] | undefined,
  sparseTree: undefined as CategoryNode[] | undefined,
  pending: false,
}));
vi.mock('../../catalog/categories.api', () => ({
  useCategoryTree: (options?: { sparse?: boolean }) => ({
    data: options?.sparse ? mocks.sparseTree : mocks.tree,
    isPending: mocks.pending && (options?.sparse ? !mocks.sparseTree : !mocks.tree),
  }),
}));
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../editor.api', () => ({ fetchProductsBatch: vi.fn() }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (slug: string, children: CategoryNode[] = [], productCount = 1): CategoryNode => ({
  id: slug,
  slug,
  name: slug,
  nameEn: slug,
  depth: 0,
  productCount,
  children,
});
// The sparse tree holds every node; the public tree drops the thin gated ones (yastik, and the whole ticari-mekan branch).
const sparse = [
  node('dekorasyon', [node('kirlent'), node('yastik', [], 0)]),
  node('ticari-mekan', [node('kafe-restoran', [node('banket', [], 1)], 1)], 1),
];
const publicTree = [node('dekorasyon', [node('kirlent')])];

describe('nearestPublicSlug', () => {
  it('keeps a public slug, falls back to the nearest public ancestor, and never invents one', () => {
    expect(nearestPublicSlug('kirlent', publicTree, sparse)).toBe('kirlent');
    expect(nearestPublicSlug('yastik', publicTree, sparse)).toBe('dekorasyon');
    // A whole thin chain (root > group > leaf) falls back to the full catalogue.
    expect(nearestPublicSlug('banket', publicTree, sparse)).toBeUndefined();
    // An unknown slug keeps its own scope; nothing changes before the trees are loaded.
    expect(nearestPublicSlug('gone', publicTree, sparse)).toBe('gone');
    expect(nearestPublicSlug('yastik', undefined, sparse)).toBe('yastik');
    expect(nearestPublicSlug('yastik', publicTree, undefined)).toBe('yastik');
    expect(nearestPublicSlug(undefined, publicTree, sparse)).toBeUndefined();
  });

  it('applies to thin CV2-16a gated leaves too, not only the CV2-22 ones', () => {
    const sparse16 = [
      node('aydinlatma', [node('spot'), node('lineer-armatur', [], 1)]),
      node('tasarim-uygulamalari', [node('led-profil', [], 0)], 0),
    ];
    const public16 = [node('aydinlatma', [node('spot')])];
    // A thin leaf under a public parent falls back to that parent; a thin root chain falls back to the full catalogue.
    expect(nearestPublicSlug('lineer-armatur', public16, sparse16)).toBe('aydinlatma');
    expect(nearestPublicSlug('led-profil', public16, sparse16)).toBeUndefined();
    expect(nearestPublicSlug('tasarim-uygulamalari', public16, sparse16)).toBeUndefined();
  });

  it('uses the leaf directly once it appears in the public tree (2 cards)', () => {
    const later = [node('dekorasyon', [node('kirlent'), node('yastik', [], 2)])];
    expect(nearestPublicSlug('yastik', later, sparse)).toBe('yastik');
  });
});

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetCatalogMemory();
  mocks.tree = publicTree;
  mocks.sparseTree = sparse;
  mocks.pending = false;
  vi.mocked(api).mockReset();
  vi.mocked(api).mockResolvedValue({
    items: [],
    page: 1,
    pageSize: 40,
    total: 0,
    facets: { colours: [], materials: [], styles: [], cities: [] },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});
const flush = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 0));
  });
const categoriesRequested = () =>
  vi
    .mocked(api)
    .mock.calls.map(([url]) => new URLSearchParams(String(url).split('?')[1]).get('category'));
async function mount(branch: string) {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <CatalogSheet onClose={() => {}} branch={branch} />
      </QueryClientProvider>,
    ),
  );
  await flush();
}

describe('CatalogSheet on a thin new category', () => {
  it('lists the nearest public ancestor instead of the thin leaf', async () => {
    await mount('yastik');
    expect(categoriesRequested()).toEqual(['dekorasyon']);
  });

  it('lists the leaf directly once it is public', async () => {
    mocks.tree = [node('dekorasyon', [node('kirlent'), node('yastik', [], 2)])];
    await mount('yastik');
    expect(categoriesRequested()).toEqual(['yastik']);
  });

  it('waits for the trees before the first request, so the thin slug is never queried', async () => {
    mocks.tree = undefined;
    mocks.sparseTree = undefined;
    mocks.pending = true;
    await mount('yastik');
    expect(vi.mocked(api)).not.toHaveBeenCalled();
    mocks.tree = publicTree;
    mocks.sparseTree = sparse;
    mocks.pending = false;
    await mount('yastik');
    expect(categoriesRequested()).toEqual(['dekorasyon']);
  });
});
