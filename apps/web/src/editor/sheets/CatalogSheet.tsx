import { focusEditorMenu } from '../capturedAccessibility';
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
  /** Lock the panel to any category (the rail's "Dekorasyon" tool). */
  category?: string;
  /** 'replace' swaps a placed item or replaces a captured object. */
  mode?: 'add' | 'replace';
  replaceTarget?: { kind: 'item' | 'captured'; id: string };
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
  replaceTarget,
  anchorType,
}: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  // Nodes picked below the panel's root (the tree root, or `fixedCategory`'s own node when the
  // panel is locked to it) — one entry per level descended, so chips can reach a leaf category.
  const [path, setPath] = useState<CategoryNode[]>([]);
  const categories = useCategoryTree();
  const lockedRoot = fixedCategory
    ? findCategoryNode(categories.data ?? [], fixedCategory)
    : undefined;
  const chipNodes = path.length
    ? path[path.length - 1]!.children
    : (lockedRoot?.children ?? categories.data ?? []);
  const category = path.length ? path[path.length - 1]!.slug : (lockedRoot?.slug ?? (categories.isSuccess ? undefined : fixedCategory));
  const products = useInfiniteProducts({
    q: q || undefined,
    category,
    has3d: true, // only products with a 3D model can be placed in the editor
    anchorType: mode === 'replace' ? anchorType : undefined,
    pageSize: 40,
  });
  const addItem = useEditorStore((s) => s.addItem);
  const addBundle = useEditorStore((s) => s.addBundle);
  const replaceCaptured = useEditorStore((s) => s.replaceCaptured);
  const replaceItem = useEditorStore((s) => s.replaceItem);
  const currentProductId = useEditorStore((s) =>
    mode === 'replace' && replaceTarget?.kind === 'item'
      ? s.scene?.items.find((i) => i.id === replaceTarget.id)?.productId
      : undefined,
  );
  const allItems = products.data?.pages.flatMap((page) => page.items) ?? [];
  // A bundle (task 19) adds several items at once — there is no single item to swap it into, so it
  // never appears while replacing one.
  const items = allItems.filter(
    (p) => p.id !== currentProductId && (mode !== 'replace' || !p.isBundle),
  );
  const itemCount = useEditorStore((s) => s.scene?.items.length ?? 0);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  // Captured replacement adds a scene item; placed-item replacement keeps the count.
  const atLimit =
    (mode === 'add' || replaceTarget?.kind === 'captured') && limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const add = async (card: ProductCard) => {
    if (atLimit) return;
    setAdding(card.id);
    setNotice(null);
    try {
      const [full] = await fetchProductsBatch([card.id]);
      // Re-check after fetching: another placement may have happened while the request was pending.
      const current = useEditorStore.getState();
      if (replaceTarget?.kind === 'captured' && !current.room?.capturedObjects.some((object) => object.id === replaceTarget.id)) {
        onClose(); focusEditorMenu(); return;
      }
      if (
        (mode === 'add' || replaceTarget?.kind === 'captured') &&
        limit !== null &&
        (current.scene?.items.length ?? 0) >= limit
      ) {
        setNotice(t('editor.placementLimit'));
        return;
      }
      if (mode === 'replace' && full?.isBundle) { setNotice(t('common.error')); return; }
      if (full?.isBundle) {
        if (!full.bundleMembers?.every((m) => m.product.asset?.glbUrl)) {
          setNotice(t('editor.no3dModel'));
        } else {
          addBundle(full);
          onClose();
        }
      } else if (full && !full.asset?.glbUrl) {
        setNotice(t('editor.no3dModel'));
      } else if (full && mode === 'replace' && replaceTarget) {
        if (replaceTarget.kind === 'captured') {
          if (replaceCaptured(replaceTarget.id, full, limit)) { onClose(); focusEditorMenu(); }
          else setNotice(t('common.error'));
        } else {
          replaceItem(replaceTarget.id, full);
          onClose();
        }
      } else if (full) {
        addItem(full);
        onClose();
      } else if (replaceTarget?.kind === 'captured') setNotice(t('common.error'));
    } catch {
      setNotice(t('common.error'));
    } finally {
      setAdding(null);
    }
  };

  return (
    <Sheet
      title={title ?? (mode === 'replace' ? t('editor.replaceProduct') : t('editor.catalog'))}
      onClose={onClose}
    >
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
      {replaceTarget?.kind === 'captured' && (
        <p className="mb-3 text-xs text-ink-500">{t('editor.capturedSurfaceNote')}</p>
      )}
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

export function findCategoryNode(nodes: CategoryNode[], slug: string): CategoryNode | undefined {
  for (const node of nodes) {
    if (node.slug === slug) return node;
    const child = findCategoryNode(node.children, slug);
    if (child) return child;
  }
  return undefined;
}
