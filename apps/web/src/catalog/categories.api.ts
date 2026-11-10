import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';

export interface CategoryNode {
  id: string;
  name: string;
  /** English name; null when the team has not given one. */
  nameEn: string | null;
  slug: string;
  depth: number;
  productCount: number;
  children: CategoryNode[];
}

export const categoryTreeKey = ['categories'] as const;
/**
 * CV2-16a: the tree WITH the new categories that are still thin (`GET /categories?sparse=1`). A separate cache entry: the public
 * tree never shows them. Both keys share the `['categories']` prefix, so one prefix invalidation refreshes both.
 */
export const sparseCategoryTreeKey = ['categories', 'sparse'] as const;

const fetchTree = (sparse: boolean) => () =>
  api<CategoryNode[]>(sparse ? '/categories?sparse=1' : '/categories', { anonymous: true });

const isEnglish = (lng: string | undefined) => Boolean(lng?.startsWith('en'));

function localize(nodes: CategoryNode[], en: boolean): CategoryNode[] {
  return nodes.map((n) => ({ ...n, name: en && n.nameEn ? n.nameEn : n.name, children: localize(n.children, en) }));
}

/**
 * The public category tree with `name` in the interface language (categories are platform taxonomy and carry an
 * English name; product and vendor texts are not translated). Re-renders when the language changes.
 * `sparse`: also the thin CV2-16a categories (vendor/admin pickers and admin analytics only).
 */
export function useCategoryTree(options: { sparse?: boolean } = {}) {
  const { i18n } = useTranslation();
  const en = isEnglish(i18n.resolvedLanguage);
  const select = useCallback((tree: CategoryNode[]) => localize(tree, en), [en]);
  const sparse = options.sparse === true;
  return useQuery({
    queryKey: sparse ? sparseCategoryTreeKey : categoryTreeKey,
    queryFn: fetchTree(sparse),
    staleTime: 5 * 60_000,
    select,
  });
}

/**
 * CV2-22: warms both category trees (public and sparse) when the editor opens, so the catalogue sheet can resolve a thin new category
 * to its nearest public ancestor without waiting for two requests. Same keys and staleTime as `useCategoryTree` (raw data is cached; the
 * language `select` runs on read), so an already fresh entry is not fetched again.
 */
export function usePrefetchCategoryTrees(): void {
  // The context is read directly so a host without a QueryClient (a test shell) simply skips the warm-up.
  const queryClient = useContext(QueryClientContext);
  useEffect(() => {
    if (!queryClient) return;
    for (const sparse of [false, true])
      void queryClient.prefetchQuery({
        queryKey: sparse ? sparseCategoryTreeKey : categoryTreeKey,
        queryFn: fetchTree(sparse),
        staleTime: 5 * 60_000,
      });
  }, [queryClient]);
}

/**
 * For a category that arrives inside another response (a product, a stats row): its name in the interface
 * language, looked up by id or slug in the tree. Unknown or untranslated categories keep their own name.
 */
export function useCategoryName() {
  const { i18n } = useTranslation();
  const en = isEnglish(i18n.resolvedLanguage);
  // CV2-16a: the sparse tree, so a product in a still-thin new category resolves its name too.
  const tree = useQuery({
    queryKey: sparseCategoryTreeKey,
    queryFn: fetchTree(true),
    staleTime: 5 * 60_000,
    enabled: en,
  });
  const english = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: CategoryNode[]) => {
      for (const n of nodes) {
        if (n.nameEn) {
          map.set(n.id, n.nameEn);
          map.set(n.slug, n.nameEn);
        }
        walk(n.children);
      }
    };
    walk(tree.data ?? []);
    return map;
  }, [tree.data]);
  return useCallback(
    (c: { id?: string | null; slug?: string | null; name: string; nameEn?: string | null }) => {
      if (!en) return c.name;
      return c.nameEn || (c.id ? english.get(c.id) : undefined) || (c.slug ? english.get(c.slug) : undefined) || c.name;
    },
    [en, english],
  );
}

/**
 * AI-19 E: a category slug (as AI proposals carry it) to its display name in the interface language, from the public tree; an
 * unknown slug, or a tree that is not loaded (yet), shows the slug itself.
 */
export function useCategoryNameBySlug() {
  const { i18n } = useTranslation();
  const en = isEnglish(i18n.resolvedLanguage);
  const tree = useQuery({
    queryKey: categoryTreeKey,
    queryFn: () => api<CategoryNode[]>('/categories', { anonymous: true }),
    staleTime: 5 * 60_000,
  });
  const names = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: unknown) => {
      if (!Array.isArray(nodes)) return;
      for (const n of nodes as CategoryNode[]) {
        if (n?.slug && n.name) map.set(n.slug, en && n.nameEn ? n.nameEn : n.name);
        walk(n?.children);
      }
    };
    walk(tree.data);
    return map;
  }, [tree.data, en]);
  return useCallback((slug: string | null | undefined): string => (slug ? (names.get(slug) ?? slug) : ''), [names]);
}
