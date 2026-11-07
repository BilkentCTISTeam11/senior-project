import { focusEditorMenu } from '../capturedAccessibility';
import { useState } from 'react';
import { placementCount } from '@keyif/scene-engine';
import { useTranslation } from 'react-i18next';
import { BrickWall, ChefHat, ChevronLeft } from 'lucide-react';
import { formatPrice, type ProductCard, useInfiniteProducts } from '../../catalog/catalog.api';
import { type CategoryNode, useCategoryTree } from '../../catalog/categories.api';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { useMe } from '../../auth/auth.api';
import { type FamilySwatch, isPickerMember, trAblativeSuffix } from '../../catalog/family';
import { cn } from '../../lib/cn';
import { fetchProductsBatch } from '../editor.api';
import { capturedReplaceRefusal, useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

/** The catalogue's kitchen root (seed `mutfak`): its top shows the "Mutfak tasarla" card. */
const KITCHEN_BRANCH = 'mutfak';

interface Props {
  onClose: () => void;
  /** Panel title; defaults to "Katalog" (Figma screen 11). */
  title?: string;
  /** Start at this branch; Tümü and Geri can navigate back to the whole tree. */
  branch?: string;
  /** 'replace' swaps a placed item's product in place, or replaces a captured object. */
  mode?: 'add' | 'replace';
  replaceTarget?: { kind: 'item' | 'captured'; id: string };
  /** Replace mode only: restrict results to products that allow this anchor (the item's current
   * one), so the swap stays placeable where the item is (CV2-07b D8). */
  allowsAnchor?: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
}

/** Screen 11 — in-editor catalog panel [UC-17 · FR-DSN-02/14 · FR-SUB-10]. Placement quota shown
 * inline; in replace mode (task 10) the quota is not enforced, since the item count doesn't change. */
export function CatalogSheet({
  onClose,
  title,
  branch,
  mode = 'add',
  replaceTarget,
  allowsAnchor,
}: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  // Keep only navigation identity; tree refreshes/localisation supply current display nodes. The
  // "Montelenebilir" filter (CV2-07b D11) is part of it, so a new rail branch starts without it.
  const [navigation, setNavigation] = useState({ branch, slug: branch, mountableOnly: false });
  if (navigation.branch !== branch) setNavigation({ branch, slug: branch, mountableOnly: false });
  const current = navigation.branch === branch;
  const category = current ? navigation.slug : branch;
  // Adding only; a replacement is already filtered by its anchor.
  const mountableOnly = current && navigation.mountableOnly;
  const mountable = mode === 'add' && mountableOnly;
  const categories = useCategoryTree();
  const findPath = (nodes: CategoryNode[]): CategoryNode[] | undefined => {
    for (const node of nodes) {
      if (node.slug === category) return [node];
      const childPath = findPath(node.children);
      if (childPath) return [node, ...childPath];
    }
  };
  const path = category ? (findPath(categories.data ?? []) ?? []) : [];
  // Unknown/removed branches retain their query scope, but All/Back and fresh roots remain usable.
  const chipNodes = (path.at(-1)?.children ?? categories.data ?? [])
    .filter((node) => node.productCount !== 0 || node.slug === branch);
  const navigate = (slug?: string) => setNavigation({ branch, slug, mountableOnly });
  const products = useInfiniteProducts({
    q: q || undefined,
    category,
    kind: 'OBJECT', // the object sheet lists placeable objects; surface finishes have their own material panels
    has3d: true, // only products with a 3D model can be placed in the editor
    allowsAnchor: mode === 'replace' ? allowsAnchor : undefined,
    mountable: mountable || undefined,
    pageSize: 40,
  });
  const kitchenEnabled = useEditorStore((s) => s.customFurnitureEnabled && !s.readOnly);
  const addItem = useEditorStore((s) => s.addItem);
  const addBundle = useEditorStore((s) => s.addBundle);
  const replaceCaptured = useEditorStore((s) => s.replaceCaptured);
  const replaceItem = useEditorStore((s) => s.replaceItem);
  const currentProductId = useEditorStore((s) =>
    mode === 'replace' && replaceTarget?.kind === 'item'
      ? s.scene?.items.find((i) => i.id === replaceTarget.id)?.productId
      : undefined,
  );
  const allItems = products.isPlaceholderData
    ? []
    : (products.data?.pages.flatMap((page) => page.items) ?? []);
  // A bundle (task 19) adds several items at once — there is no single item to swap it into, so it
  // never appears while replacing one.
  // CV2-05v-3b: replacing hides the placed product's own family (its siblings are reached through the variant sheet).
  const currentFamilyId = useEditorStore((s) =>
    currentProductId ? s.products[currentProductId]?.familyId : undefined,
  );
  const items = allItems.filter(
    (p) =>
      p.id !== currentProductId &&
      (mode !== 'replace' || !p.isBundle) &&
      !(currentFamilyId && p.family?.id === currentFamilyId),
  );
  // §9 (CV3-01a): a kitchen run is one placement, its modules and slotted appliances are free (as on the server).
  const itemCount = useEditorStore((s) => (s.scene ? placementCount(s.scene) : 0));
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  // Captured replacement adds a scene item; placed-item replacement keeps the count.
  const atLimit =
    (mode === 'add' || replaceTarget?.kind === 'captured') && limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // `productId` is the card's product, or the member a swatch names: the sibling is fetched, rechecked and added itself.
  const add = async (productId: string) => {
    if (atLimit) return;
    setAdding(productId);
    setNotice(null);
    try {
      const [full] = await fetchProductsBatch([productId]);
      // Re-check after fetching: another placement may have happened while the request was pending.
      const latest = useEditorStore.getState();
      if (replaceTarget?.kind === 'captured' && !latest.room?.capturedObjects.some((object) => object.id === replaceTarget.id)) {
        onClose(); focusEditorMenu(); return;
      }
      if (
        (mode === 'add' || replaceTarget?.kind === 'captured') &&
        limit !== null &&
        (latest.scene ? placementCount(latest.scene) : 0) >= limit
      ) {
        setNotice(t('editor.placementLimit'));
        return;
      }
      if (mode === 'replace' && full?.isBundle) { setNotice(t('editor.surface.bundleRefused')); return; }
      if (full?.isBundle) {
        if (!full.bundleMembers?.every((m) => m.product.asset?.glbUrl)) {
          setNotice(t('editor.no3dModel'));
        } else {
          const result = addBundle(full);
          if (result.ok) onClose();
          else setNotice(t(result.reason));
        }
      } else if (full && !full.asset?.glbUrl) {
        setNotice(t('editor.no3dModel'));
      } else if (full && mode === 'replace' && replaceTarget) {
        if (replaceTarget.kind === 'captured') {
          if (replaceCaptured(replaceTarget.id, full, limit)) { onClose(); focusEditorMenu(); }
          else {
            const state = useEditorStore.getState();
            setNotice(t(state.room && state.scene ? (capturedReplaceRefusal({ room: state.room, scene: state.scene }, replaceTarget.id, full, limit) ?? 'common.error') : 'common.error'));
          }
        } else {
          const result = replaceItem(replaceTarget.id, full);
          if (result.ok) onClose();
          else setNotice(t(result.reason));
        }
      } else if (full) {
        const result = addItem(full);
        if (result.ok) onClose();
        else setNotice(t(result.reason));
      } else if (replaceTarget?.kind === 'captured') setNotice(t('common.error'));
    } catch {
      setNotice(t('common.error'));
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
        <Chip active={!category} onClick={() => navigate()}>
          {t('catalog.all')}
        </Chip>
        {category && (
          <Chip onClick={() => navigate(path.at(-2)?.slug)}>
            <ChevronLeft className="-ml-1 size-4" aria-hidden />
            {t('catalog.back')}
          </Chip>
        )}
        {chipNodes.map((c) => (
          <Chip key={c.id} onClick={() => navigate(c.slug)}>
            {c.name}
          </Chip>
        ))}
      </ChipRow>
      {mode === 'add' && (
        <div className="mb-3 flex">
          <Chip
            active={mountableOnly}
            onClick={() => setNavigation({ branch, slug: category, mountableOnly: !mountableOnly })}
          >
            <BrickWall className="-ml-1 mr-1.5 size-4" aria-hidden />
            {t('catalog.mountable')}
          </Chip>
        </div>
      )}
      {mode === 'add' && kitchenEnabled && path[0]?.slug === KITCHEN_BRANCH && (
        // CV3-05a OD1: "Mutfak tasarla" at the top of the Mutfak branch opens the Mutfak tool.
        <button
          type="button"
          data-testid="kitchen-design-card"
          onClick={() => useEditorStore.getState().openSheet('kitchen')}
          className="mb-3 flex w-full items-center gap-3 rounded-xl bg-emerald-50 p-3 text-left ring-1 ring-emerald-500 hover:bg-emerald-100"
        >
          <ChefHat className="size-6 shrink-0 text-emerald-700" aria-hidden />
          <span>
            <span className="block text-sm font-semibold text-ink-950">{t('editor.kitchen.card.title')}</span>
            <span className="block text-xs text-ink-700">{t('editor.kitchen.card.body')}</span>
          </span>
        </button>
      )}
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
      {(products.isPending || products.isPlaceholderData) && (
        <p className="text-ink-500">{t('common.loading')}</p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {items.map((p) => (
          <div
            key={p.id}
            className="flex flex-col overflow-hidden rounded-xl bg-white ring-1 ring-ink-200 transition-shadow hover:ring-emerald-500"
          >
          <button
            type="button"
            disabled={atLimit || adding === p.id}
            onClick={() => void add(p.id)}
            className="flex flex-col text-left disabled:opacity-50"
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
              <div className="absolute right-1.5 top-1.5 flex flex-col items-end gap-1">
                {p.has3d && (
                  <span className="rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-ink-50">
                    3D
                  </span>
                )}
                {p.anchorType === 'SURFACE' && (
                  <span className="rounded-md bg-white/90 px-1.5 py-0.5 text-[10px]">
                    {t('catalog.surfaceBadge')}
                  </span>
                )}
                {p.mountable && (
                  <span className="flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink-700">
                    <BrickWall className="size-3" aria-hidden />
                    {t('catalog.mountableBadge')}
                  </span>
                )}
              </div>
              {p.bundleItemCount > 0 && (
                <span className="absolute left-1.5 top-1.5 rounded-md bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {t('catalog.bundleBadge', { count: p.bundleItemCount })}
                </span>
              )}
            </div>
            <div className="p-2">
              <p className="line-clamp-2 text-[13px] font-medium leading-snug">{p.name}</p>
              <p className="truncate text-xs text-ink-500">{p.vendor.companyName}</p>
              <p className="mt-1 text-[13px] font-semibold">
                {p.family && p.family.priceMin < p.family.priceMax
                  ? t('catalog.family.priceFrom', {
                      price: formatPrice(p.family.priceMin, p.currency),
                      suffix: trAblativeSuffix(p.family.priceMin),
                    })
                  : formatPrice(p.price, p.currency)}
              </p>
              <p className="text-[11px] text-ink-500">
                {Math.round(p.width * 100)}×{Math.round(p.depth * 100)}×{Math.round(p.height * 100)}{' '}
                cm
              </p>
            </div>
          </button>
          <CatalogSwatches
            card={p}
            disabled={atLimit}
            busyId={adding}
            onPick={(swatch) => void add(swatch.productId)}
          />
          </div>
        ))}
      </div>
      {products.data && !products.isPlaceholderData && items.length === 0 && (
        <p className="text-ink-500">
          {mountable ? t('catalog.emptyMountable') : t('catalog.emptyNo3d')}
        </p>
      )}
      {products.hasNextPage && !products.isPlaceholderData && (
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

/**
 * CV2-05v-3b: the family swatches of a catalogue card. Tapping an eligible swatch adds (or, when replacing, swaps in)
 * THAT member: it needs a 3D model and must match the current search. Siblings of the card's own product are the same
 * family, so the card's representative is just one of the options.
 */
function CatalogSwatches({
  card,
  disabled,
  busyId,
  onPick,
}: {
  card: ProductCard;
  disabled: boolean;
  busyId: string | null;
  onPick: (swatch: FamilySwatch) => void;
}) {
  const { t } = useTranslation();
  const swatches = (card.family?.swatches ?? []).filter((s) => isPickerMember(s.axis)).slice(0, 6);
  if (swatches.length === 0) return null;
  const more = Math.max(0, (card.family?.memberCount ?? 0) - swatches.length);
  return (
    <ul className="flex flex-wrap items-center px-1 pb-1" data-testid="catalog-swatches">
      {swatches.map((swatch) => {
        const eligible = swatch.has3d && swatch.matches && !disabled && busyId !== swatch.productId;
        return (
          <li key={swatch.productId}>
            <button
              type="button"
              aria-disabled={!eligible || undefined}
              aria-label={t('catalog.family.openOption', { name: card.name, label: swatch.label })}
              title={swatch.label}
              data-testid={`catalog-swatch-${swatch.slug}`}
              onClick={() => {
                if (eligible) onPick(swatch);
              }}
              className={cn('flex h-11 min-w-11 items-center justify-center', !eligible && 'opacity-35')}
            >
              <span
                className={cn(
                  'flex items-center justify-center rounded-full ring-1 ring-ink-500',
                  swatch.chip === 'text' ? 'h-6 max-w-[88px] bg-white px-2 text-[11px] font-medium' : 'size-6',
                )}
                style={swatch.chip === 'colour' && swatch.colourHex ? { background: swatch.colourHex } : undefined}
              >
                {swatch.chip === 'photo' && swatch.thumbnailUrl && (
                  <img src={swatch.thumbnailUrl} alt="" loading="lazy" className="size-full rounded-full object-cover" />
                )}
                {swatch.chip === 'text' && <span className="truncate">{swatch.label}</span>}
              </span>
            </button>
          </li>
        );
      })}
      {more > 0 && <li className="px-1 text-xs font-medium text-ink-500">{t('catalog.family.more', { count: more })}</li>}
    </ul>
  );
}
