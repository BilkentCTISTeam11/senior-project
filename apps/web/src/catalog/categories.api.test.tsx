// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import {
  categoryTreeKey,
  sparseCategoryTreeKey,
  useCategoryName,
  useCategoryTree,
  usePrefetchCategoryTrees,
  type CategoryNode,
} from './categories.api';
import {
  useCreateCategory,
  useDeleteCategory,
  useReorderCategories,
  useUpdateCategory,
} from '../admin/content.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ lang: 'en', calls: [] as string[] }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ i18n: { resolvedLanguage: state.lang }, t: (key: string) => key }),
}));
const node = (
  slug: string,
  nameEn: string | null,
  children: CategoryNode[] = [],
): CategoryNode => ({
  id: `id-${slug}`,
  slug,
  name: slug,
  nameEn,
  depth: 0,
  productCount: 0,
  children,
});
// The public tree hides the thin CV2-16a leaf; the sparse tree carries it.
const PUBLIC = [
  node('yuzey-malzemeleri', 'Surface Finishes', [node('parke', 'Parquet & Laminate')]),
];
const SPARSE = [
  node('yuzey-malzemeleri', 'Surface Finishes', [
    node('parke', 'Parquet & Laminate'),
    node('zemin-kaplama', 'Laminate & Vinyl Flooring'),
  ]),
];
vi.mock('../api/client', () => ({
  api: async (path: string) => {
    state.calls.push(path);
    return path === '/categories?sparse=1' ? SPARSE : path.startsWith('/categories') ? PUBLIC : {};
  },
  isApiError: () => false,
}));

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  state.calls = [];
  state.lang = 'en';
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
});
const flush = async () => {
  for (let i = 0; i < 5; i += 1)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};
const leaves = (tree: CategoryNode[] | undefined) =>
  (tree ?? []).flatMap((n) => [n.slug, ...n.children.map((c) => c.slug)]);

describe('CV2-16a sparse category tree (web)', () => {
  it('the default and the sparse tree use different cache keys and endpoints, and never share an entry', async () => {
    expect(categoryTreeKey).toEqual(['categories']);
    expect(sparseCategoryTreeKey).toEqual(['categories', 'sparse']);
    const seen: Record<string, string[]> = {};
    function Probe() {
      seen.public = leaves(useCategoryTree().data);
      seen.sparse = leaves(useCategoryTree({ sparse: true }).data);
      return null;
    }
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect(state.calls.sort()).toEqual(['/categories', '/categories?sparse=1']);
    expect(seen.public).toEqual(['yuzey-malzemeleri', 'parke']);
    expect(seen.sparse).toEqual(['yuzey-malzemeleri', 'parke', 'zemin-kaplama']);
    expect(leaves(client.getQueryData<CategoryNode[]>(categoryTreeKey))).not.toContain(
      'zemin-kaplama',
    );
    expect(leaves(client.getQueryData<CategoryNode[]>(sparseCategoryTreeKey))).toContain(
      'zemin-kaplama',
    );
  });

  it('useCategoryName resolves a product in a gated (still thin) leaf through the sparse tree', async () => {
    let name: ReturnType<typeof useCategoryName> | null = null;
    function Probe() {
      name = useCategoryName();
      return null;
    }
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect(state.calls).toEqual(['/categories?sparse=1']);
    expect(name!({ id: 'id-zemin-kaplama', name: 'Laminat ve Vinil Zemin' })).toBe(
      'Laminate & Vinyl Flooring',
    );
    expect(name!({ slug: 'zemin-kaplama', name: 'Laminat ve Vinil Zemin' })).toBe(
      'Laminate & Vinyl Flooring',
    );
  });

  it('one invalidation of the ["categories"] prefix (the admin category mutations) refreshes both trees', async () => {
    function Probe() {
      useCategoryTree();
      useCategoryTree({ sparse: true });
      return null;
    }
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await flush();
    state.calls = [];
    await act(async () => client.invalidateQueries({ queryKey: categoryTreeKey }));
    await flush();
    expect(state.calls.sort()).toEqual(['/categories', '/categories?sparse=1']);
  });

  it('every admin category write invalidates the ["categories"] prefix (public and sparse trees)', async () => {
    const spy = vi.spyOn(client, 'invalidateQueries');
    const mutations: { mutateAsync: (vars: never) => Promise<unknown> }[] = [];
    function Probe() {
      mutations.push(
        useCreateCategory(),
        useUpdateCategory(),
        useReorderCategories(),
        useDeleteCategory(),
      );
      return null;
    }
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    const [create, update, reorder, remove] = mutations.slice(0, 4);
    const vars = [{ name: 'x' }, { id: 'c1', name: 'y' }, ['c1'], 'c1'];
    for (const [i, mutation] of [create, update, reorder, remove].entries()) {
      spy.mockClear();
      await act(async () => {
        await mutation!.mutateAsync(vars[i] as never);
      });
      expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toContainEqual(['categories']);
    }
  });
});

describe('CV2-22 prefetch of both category trees on editor mount', () => {
  it('fetches the public and the sparse tree once, and the sheet hooks then read them from the cache', async () => {
    const seen: Record<string, string[]> = {};
    function Editor() {
      usePrefetchCategoryTrees();
      return null;
    }
    function Sheet() {
      seen.public = leaves(useCategoryTree().data);
      seen.sparse = leaves(useCategoryTree({ sparse: true }).data);
      return null;
    }
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect([...state.calls].sort()).toEqual(['/categories', '/categories?sparse=1']);
    // The sheet mounts later: fresh entries, no second request, and the sparse tree still carries the thin leaf.
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Editor />
          <Sheet />
        </QueryClientProvider>,
      ),
    );
    await flush();
    expect([...state.calls].sort()).toEqual(['/categories', '/categories?sparse=1']);
    expect(seen.public).not.toContain('zemin-kaplama');
    expect(seen.sparse).toContain('zemin-kaplama');
  });
});
