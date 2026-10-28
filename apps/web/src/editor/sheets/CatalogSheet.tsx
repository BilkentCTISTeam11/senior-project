import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { formatPrice, type ProductCard, useInfiniteProducts } from '../../catalog/catalog.api';
import { type CategoryNode, useCategoryTree } from '../../catalog/categories.api';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { useMe } from '../../auth/auth.api';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

interface Props {
  onClose: () => void;
  /** Panel title; defaults to "Katalog" (Figma screen 11). */
  title?: string;
  /** Lock the panel to one top-level category (the rail's "Dekorasyon" tool). */
  category?: string;
  /** 'replace' swaps `replaceItemId`'s product in place instead of adding a new item. */
  mode?: 'add' | 'replace';
  replaceItemId?: string;
  /** Replace mode only: restrict results to this anchorType so the swap stays placeable. */
  anchorType?: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
}

/** Screen 11 — in-editor catalog panel [UC-17 · FR-DSN-02/14 · FR-SUB-10]. Placement quota shown
 * inline; in replace mode (task 10) the quota is not enforced, since the item count doesn't change. */
export function CatalogSheet({
  onClose,
  title,
  category: fixedCategory,
  mode = 'add',
  replaceItemId,
  anchorType,
}: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  // Nodes picked below the panel's root (the tree root, or `fixedCategory`'s own node when the
  // panel is locked to it) — one entry per level descended, so chips can reach a leaf category.
  const [path, setPath] = useState<CategoryNode[]>([]);
  const categories = useCategoryTree();
  // The panel may be locked to several categories (the Dekorasyon section: decoration plus
  // curtains, spots and LED strips). Its chips are the first one's subcategories, then the others.
  const fixedSlugs = fixedCategory ? fixedCategory.split(',') : [];
  const findNode = (nodes: CategoryNode[], slug: string): CategoryNode | undefined => {
    for (const node of nodes) {
      if (node.slug === slug) return node;
      const found = findNode(node.children, slug);
      if (found) return found;
    }
    return undefined;
  };
  const lockedRoots = fixedSlugs.flatMap((slug) => {
    const node = findNode(categories.data ?? [], slug);
    return node ? [node] : [];
  });
  const chipNodes = path.length
    ? path[path.length - 1]!.children
    : fixedSlugs.length
      ? [...(lockedRoots[0]?.children ?? []), ...lockedRoots.slice(1)]
      : (categories.data ?? []);
  const category = path.length ? path[path.length - 1]!.slug : fixedCategory;
  const products = useInfiniteProducts({
    q: q || undefined,
    category,
    has3d: true, // only products with a 3D model can be placed in the editor
    anchorType: mode === 'replace' ? anchorType : undefined,
    pageSize: 40,
  });
  const addItem = useEditorStore((s) => s.addItem);
  const addBundle = useEditorStore((s) => s.addBundle);
  const replaceItem = useEditorStore((s) => s.replaceItem);
  const currentProductId = useEditorStore((s) =>
    mode === 'replace' && replaceItemId
      ? s.scene?.items.find((i) => i.id === replaceItemId)?.productId
      : undefined,
  );
  const allItems = products.data?.pages.flatMap((page) => page.items) ?? [];
  // A bundle (task 19) adds several items at once — there is no single item to swap it into, so it
  // never appears while replacing one.
  const items = allItems.filter((p) => p.id !== currentProductId && (mode !== 'replace' || !p.isBundle));
  const itemCount = useEditorStore((s) => s.scene?.items.length ?? 0);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  // Replacing doesn't change the item count, so the quota never blocks it.
  const atLimit = mode === 'add' && limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const add = async (card: ProductCard) => {
    if (atLimit) return;
    setAdding(card.id);
    setNotice(null);
    try {
      const [full] = await fetchProductsBatch([card.id]);
      if (full?.isBundle) {
        if (!full.bundleMembers?.every((m) => m.product.asset?.glbUrl)) {
          setNotice(t('editor.no3dModel'));
        } else {
          addBundle(full);
          onClose();
        }
      } else if (full && !full.asset?.glbUrl) {
        setNotice(t('editor.no3dModel'));
      } else if (full && mode === 'replace' && replaceItemId) {
        replaceItem(replaceItemId, full);
        onClose();
      } else if (full) {
        addItem(full);
        onClose();
      }
    } finally {
      setAdding(null);
    }
  };

  return (
    <Sheet title={title ?? (mode === 'replace' ? t('editor.replaceProduct') : t('editor.catalog'))} onClose={onClose}>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className="mb-3 h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
      />
      {path.length > 0 && (
        <p className="mb-2 truncate text-xs text-ink-500">{path.map((n) => n.name).join(' › ')}</p>
      )}
      <ChipRow className="mb-3 -mx-5 px-5">
        <Chip active={path.length === 0} onClick={() => setPath([])}>
          {t('catalog.all')}
        </Chip>
        {path.length > 0 && (
          <Chip onClick={() => setPath(path.slice(0, -1))}>
            <ChevronLeft className="-ml-1 size-4" aria-hidden />
            {t('catalog.back')}
          </Chip>
        )}
        {chipNodes.map((c) => (
          <Chip key={c.id} onClick={() => setPath([...path, c])}>
            {c.name}
          </Chip>
        ))}
      </ChipRow>
      <p className="mb-3 text-xs text-ink-500">
        {limit === null
          ? t('editor.placements', { count: itemCount })
          : t('editor.placementsOf', { count: itemCount, limit })}
        {atLimit && <span className="ml-1 text-warning-600">{t('editor.placementLimit')}</span>}
      </p>
      {notice && (
        <p role="status" className="mb-3 text-xs text-warning-600">
          {notice}
        </p>
      )}
      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {items.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={atLimit || adding === p.id}
            onClick={() => void add(p)}
            className="flex flex-col overflow-hidden rounded-xl bg-white text-left ring-1 ring-ink-200 transition-shadow hover:ring-emerald-500 disabled:opacity-50"
          >
            <div className="relative aspect-[4/3] bg-ink-100">
              {p.thumbnailUrl && (
                <img
                  src={p.thumbnailUrl}
                  alt=""
                  className="size-full object-cover"
                  loading="lazy"
                />
              )}
              {p.has3d && (
                <span className="absolute right-1.5 top-1.5 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-ink-50">
                  3D
                </span>
              )}
              {p.bundleItemCount > 0 && (
                <span className="absolute left-1.5 top-1.5 rounded-md bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {t('catalog.bundleBadge', { count: p.bundleItemCount })}
                </span>
              )}
            </div>
            <div className="p-2">
              <p className="line-clamp-2 text-[13px] font-medium leading-snug">{p.name}</p>
              <p className="truncate text-xs text-ink-500">{p.vendor.companyName}</p>
              <p className="mt-1 text-[13px] font-semibold">{formatPrice(p.price, p.currency)}</p>
              <p className="text-[11px] text-ink-500">
                {Math.round(p.width * 100)}×{Math.round(p.depth * 100)}×{Math.round(p.height * 100)}{' '}
                cm
              </p>
            </div>
          </button>
        ))}
      </div>
      {products.data && items.length === 0 && (
        <p className="text-ink-500">{t('catalog.emptyNo3d')}</p>
      )}
      {products.hasNextPage && (
        <button
          type="button"
          onClick={() => void products.fetchNextPage()}
          disabled={products.isFetchingNextPage}
          className="mt-3 h-10 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-50 disabled:opacity-50"
        >
          {products.isFetchingNextPage ? t('common.loading') : t('catalog.showMore')}
        </button>
      )}
    </Sheet>
  );
}
