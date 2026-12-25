import { focusEditorMenu } from '../capturedAccessibility';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { useTranslation } from 'react-i18next';
import { countedPlacements, effectiveProduct } from '@keyif/scene-engine';
import { BrickWall, ChefHat, ChevronLeft, Shirt } from 'lucide-react';
import { formatPrice, offerPriceFormat, type ProductCard, type ProductQuery, useInfiniteProducts, useProducts } from '../../catalog/catalog.api';
import { type CategoryNode, useCategoryTree } from '../../catalog/categories.api';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { useMe } from '../../auth/auth.api';
import { type FamilySwatch, isPickerMember, trAblativeSuffix } from '../../catalog/family';
import { cn } from '../../lib/cn';
import { type EditorProduct, fetchFamily, fetchProductsBatch } from '../editor.api';
import { prefetchBeddingFamily, prefetchGuestFamilies } from '../beddingPrefetch';
import { capturedReplaceRefusal, useEditorStore } from '../editor.store';
import { placedPieces } from '../placementLimit';
import { cardAcceptedBy, hostCategoryScope, onTopReasonKey } from '../guests';
import {
  acceptedCategories,
  type CatalogFilters,
  type CatalogSpace,
  filterChips,
  filterQuery,
  useProductTotals,
} from '../catalogFilters';
import {
  type CatalogNav,
  catalogEntryKey,
  catalogQueryKey,
  readCatalogFilters,
  readCatalogNav,
  writeCatalogFilters,
  writeCatalogNav,
} from '../catalogMemory';
import { EQUIV_PAGE_SIZE, EQUIV_PAGES, type EquivalentReference, rankEquivalentPages } from '../equivalents';
import { ExternalCatalogSwitch } from '../external/ExternalCatalogPanel';
import { useFocusTrap } from '../../configurator/useFocusTrap';
import { rememberModularSlug } from './ModularSheet';
import { CatalogFilterBar, CatalogFilterEmpty, type CatalogFilterState } from './CatalogFilterBar';
import { LoadMoreFooter, useLoadMore } from './LoadMoreFooter';
import { Sheet } from './Sheet';
import { useCatalogScrollMemory } from './useCatalogScrollMemory';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { SetSaving } from '../../components/catalog/SetSaving';

/** The catalogue's kitchen root (seed `mutfak`): its top shows the "Mutfak tasarla" card. */
const KITCHEN_BRANCH = 'mutfak';
/** CV3-09 §7.1: "Dolap tasarla" sits at the top of the storage branch. */
const STORAGE_BRANCH = 'depolama';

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
  /** Replace mode only (60-E): what is being replaced. With a category the sheet opens on its size equivalents. */
  reference?: EquivalentReference;
  /** CV2-21c: add mode scoped to one layer of a curtain rail: the pick hangs on that layer (`addCurtainToLayer`), with the family member that fits. */
  layer?: { railId: string; layer: number };
  /**
   * Task 66-A: the placed host item whose guests are being chosen. Only products it can carry are listed (a soft host:
   * its guest categories; `carriesItems`: every surface product); in add mode the pick goes on that host (`addOnTop`).
   */
  hostFilter?: string;
}

/** 60-D: the editor catalogue keeps its pages for a while, so a reopen restores them without a refetch burst. */
const CATALOG_CACHE = { staleTime: 5 * 60_000, gcTime: 30 * 60_000 } as const;

type NavState = CatalogNav & { key: string; filterKey: string; filters: CatalogFilters };

/** The remembered navigation and filters of an entry point, or fresh ones at its branch. */
function navigationFor(key: string, filterKey: string, branch: string | undefined): NavState {
  const remembered = readCatalogNav(key) ?? { slug: branch, q: '', mountableOnly: false };
  return { ...remembered, key, filterKey, filters: readCatalogFilters(filterKey) };
}

function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function findPath(nodes: CategoryNode[], slug: string): CategoryNode[] | undefined {
  for (const node of nodes) {
    if (node.slug === slug) return [node];
    const childPath = findPath(node.children, slug);
    if (childPath) return [node, ...childPath];
  }
}

function collectSlugs(nodes: CategoryNode[], into = new Set<string>()): Set<string> {
  for (const node of nodes) {
    into.add(node.slug);
    collectSlugs(node.children, into);
  }
  return into;
}

/**
 * CV2-22: the category a branch really lists. A new category that is still thin (fewer than 2 cards) is not in the public tree, so a
 * replace sheet opened on it would be an empty state: it falls back to the nearest ancestor that is in the public tree (found through
 * the sparse tree's parent links, which hold every node). A leaf that has appeared in the public tree (>= 2 cards) is used directly.
 * An unknown slug keeps its own scope (a removed branch), and a whole chain of thin ancestors falls back to the full catalogue.
 */
export function nearestPublicSlug(
  slug: string | undefined,
  publicTree: CategoryNode[] | undefined,
  sparseTree: CategoryNode[] | undefined,
): string | undefined {
  if (!slug || !publicTree || !sparseTree) return slug;
  if (collectSlugs(publicTree).has(slug)) return slug;
  const path = findPath(sparseTree, slug);
  if (!path) return slug;
  const visible = collectSlugs(publicTree);
  for (let i = path.length - 2; i >= 0; i--) if (visible.has(path[i]!.slug)) return path[i]!.slug;
  return undefined;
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
  reference,
  layer,
  hostFilter,
}: Props) {
  const { t } = useTranslation();
  const tabsId = useId();
  // 60-E: replacing something with a category opens on its equivalents; "Tüm katalog" is today's full list.
  const equivalentsAvailable = mode === 'replace' && Boolean(reference?.categorySlug);
  const [view, setView] = useState<'similar' | 'all'>(equivalentsAvailable ? 'similar' : 'all');
  const showSimilar = equivalentsAvailable && view === 'similar';
  // The equivalents search starts empty each time (the view is reference-specific and not remembered).
  const [similarQ, setSimilarQ] = useState('');
  // Ranking waits for the user to pause typing (each keystroke would otherwise be a request and a re-rank).
  const similarSearch = useDebouncedValue(similarQ, 250);
  // 60-D: navigation (sub-category, search, "Montelenebilir") is remembered per entry point for this tab. A new
  // entry point (another rail branch) starts from its own memory or fresh, so the chip resets with it (U4).
  // Task 66-A: an "Üstüne ekle" list is its own entry point (a remembered branch such as sofas would list nothing here).
  const addingOnTop = mode === 'add' && hostFilter !== undefined;
  const hostProduct = useEditorStore((st) => {
    const host = hostFilter ? st.scene?.items.find((i) => i.id === hostFilter) : undefined;
    return host ? st.products[host.productId] : undefined;
  });
  // The memory is per host product too: what a table list remembered (a category, a search) must not empty a sofa's list.
  const hostKey = hostFilter !== undefined ? `:on:${hostProduct?.id ?? '*'}` : '';
  const entryKey = addingOnTop
    ? `add-on-top${hostKey}`
    : catalogEntryKey(mode, branch, mode === 'replace' ? allowsAnchor : undefined) + hostKey;
  // GENEL-05: filters are remembered like the navigation, but per replaced object: a width set for a sofa says nothing about a table.
  const filterKey = mode === 'replace' ? `${entryKey}:for:${replaceTarget?.id ?? '*'}` : entryKey;
  const [navigationState, setNavigation] = useState<NavState>(() => navigationFor(entryKey, filterKey, branch));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterToggle = useRef<HTMLButtonElement>(null);
  let navigation = navigationState;
  if (navigationState.key !== entryKey || navigationState.filterKey !== filterKey) {
    navigation = navigationFor(entryKey, filterKey, branch);
    setNavigation(navigation);
    setFiltersOpen(false);
  }
  const { filters } = navigation;
  const rawCategory = navigation.slug;
  const q = navigation.q;
  // Adding only; a replacement is already filtered by its anchor.
  const mountableOnly = navigation.mountableOnly;
  const mountable = mode === 'add' && !addingOnTop && mountableOnly;
  // The guest being replaced keeps its own category listed even when its host no longer accepts it (a legacy guest).
  const ownCategory = useEditorStore((st) => {
    const target = mode === 'replace' && replaceTarget?.kind === 'item' ? st.scene?.items.find((i) => i.id === replaceTarget.id) : undefined;
    return target ? st.products[target.productId]?.categorySlug : undefined;
  });
  // A soft host (a sofa) takes a few guest categories: the server pages only those, the client filter is the backstop.
  const hostScope = hostFilter !== undefined ? hostCategoryScope(hostProduct, ownCategory) : null;
  useEffect(() => {
    writeCatalogNav(entryKey, { slug: rawCategory, q, mountableOnly });
  }, [entryKey, rawCategory, q, mountableOnly]);
  useEffect(() => {
    writeCatalogFilters(filterKey, filters);
  }, [filterKey, filters]);
  const categories = useCategoryTree();
  // S8: chips and Geri follow the public tree; the breadcrumb is display-only and also resolves thin CV2-16a categories.
  const sparseCategories = useCategoryTree({ sparse: true });
  // CV2-22: a thin new category falls back to its nearest public ancestor; the list waits for the trees that decide it.
  const publicCategory = nearestPublicSlug(rawCategory, categories.data, sparseCategories.data);
  const branchPending =
    Boolean(rawCategory) &&
    (categories.isPending ||
      (sparseCategories.isPending && !collectSlugs(categories.data ?? []).has(rawCategory!)));
  // GENEL-05: what the chips may offer. With an anchor (a replacement, "Üstüne ekle") most of the tree has nothing for it, so each
  // chip's own result count decides; a host that carries items also refuses bedding, which its scope leaves out on the server.
  const anchor = mode === 'replace' ? allowsAnchor : addingOnTop ? ('SURFACE' as const) : undefined;
  const refusesSome = hostFilter !== undefined && !hostScope && hostProduct !== undefined;
  const scopePending = refusesSome && sparseCategories.isPending;
  const accepts = (slug: string) => cardAcceptedBy(hostProduct, { category: { slug } }, ownCategory);
  /** The `category` parameter of one branch (`undefined`: the whole tree); null when the host takes nothing from it. */
  const scopeOf = (slug: string | undefined): string | undefined | null => {
    if (!refusesSome || !sparseCategories.data) return slug;
    const branchNode = slug ? findPath(sparseCategories.data, slug)?.at(-1) : undefined;
    if (slug && !branchNode) return slug;
    const { slugs, narrowed } = acceptedCategories(branchNode ? [branchNode] : sparseCategories.data, accepts);
    return !narrowed ? slug : slugs.length > 0 ? slugs.join(',') : null;
  };
  const hostNodes = (hostScope ?? []).flatMap((slug) => findPath(sparseCategories.data ?? [], slug)?.at(-1) ?? []);
  const path = !hostScope && publicCategory ? (findPath(categories.data ?? [], publicCategory) ?? []) : [];
  const stocked = (node: CategoryNode) => node.productCount !== 0 || node.slug === branch;
  // Unknown/removed branches retain their query scope, but All/Back and fresh roots remain usable.
  const rootNodes = hostScope ? (hostNodes.length > 1 ? hostNodes : []) : (categories.data ?? []).filter(stocked);
  // One level below the choice; a category without children keeps showing its siblings.
  const chosen = path.at(-1);
  const subNodes = (chosen?.children.some(stocked) ? chosen.children : path.length > 1 ? path.at(-2)!.children : []).filter(stocked);
  const currentProductId = useEditorStore((s) =>
    mode === 'replace' && replaceTarget?.kind === 'item'
      ? s.scene?.items.find((i) => i.id === replaceTarget.id)?.productId
      : undefined,
  );
  // A bundle (task 19) adds several items at once — there is no single item to swap it into, so it
  // never appears while replacing one.
  // CV2-05v-3b: replacing hides the placed product's own family (its siblings are reached through the variant sheet).
  const currentFamilyId = useEditorStore((s) =>
    currentProductId ? s.products[currentProductId]?.familyId : undefined,
  );
  // Task 66-A: only what the host can carry (also in the equivalents view); a bundle never goes on top of something.
  const listable = (p: ProductCard) =>
    p.id !== currentProductId &&
    (mode !== 'replace' || !p.isBundle) &&
    !(currentFamilyId && p.family?.id === currentFamilyId) &&
    (hostFilter === undefined || (!p.isBundle && cardAcceptedBy(hostProduct, p, ownCategory)));
  const chipNodes = [...rootNodes, ...subNodes];
  const chipTotals = useProductTotals(
    showSimilar || scopePending || (!anchor && !hostScope)
      ? []
      : chipNodes.map((node) => {
          const scope = scopeOf(node.slug);
          // A few products say whether the list would show any; the replaced product and its family may be all there is of their own category.
          const own = ownCategory !== undefined && collectSlugs([node]).has(ownCategory);
          return scope ? { category: scope, kind: 'OBJECT', has3d: true, allowsAnchor: anchor, pageSize: own ? 24 : 6 } : null;
        }),
    { listable },
  );
  /** Each chip waits for its own count only, then stays unless the count says it is empty; a failed count keeps it. */
  const offered = (node: CategoryNode): boolean => {
    if (!anchor && !hostScope) return true;
    if (path.some((parent) => parent.slug === node.slug)) return true;
    const index = chipNodes.indexOf(node);
    if (scopePending || chipTotals.pending[index] || scopeOf(node.slug) === null) return false;
    return chipTotals.totals[index] !== 0;
  };
  const rootChips = rootNodes.filter(offered);
  const subChips = subNodes.filter(offered);
  // A bed or sofa lists one or a few categories: they are a choice only when more than one has products.
  const hostChoice = hostScope !== null && (chipTotals.pending.some(Boolean) || rootChips.length > 1);
  const category = hostScope
    ? hostChoice && rawCategory && hostScope.includes(rawCategory)
      ? rawCategory
      : undefined
    : publicCategory;
  const navigate = (slug?: string) => setNavigation({ ...navigation, slug });
  const crumbSlug = showSimilar ? reference?.categorySlug : hostScope ? undefined : category;
  const fullPath = crumbSlug
    ? (findPath(sparseCategories.data ?? [], crumbSlug) ?? findPath(categories.data ?? [], crumbSlug) ?? [])
    : [];
  // The two category rows already say where the list is; the path is written out only for what they cannot show: the "similar" view,
  // a level between them, and a category that is not in the public tree.
  const inRows = fullPath.every((node) => node.slug === path[0]?.slug || subNodes.some((sub) => sub.slug === node.slug));
  const crumbPath = showSimilar || !inRows ? fullPath : [];
  const publicSlugs = collectSlugs(categories.data ?? []);
  // The space the editor knows: what is being replaced, or the top of a host that carries items (bedding hangs over a bed).
  const host = useEditorStore((st) => (addingOnTop ? st.scene?.items.find((i) => i.id === hostFilter) : undefined));
  const hostSize = host && hostProduct?.carriesItems ? effectiveProduct(host, hostProduct) : undefined;
  const space: CatalogSpace | undefined =
    mode === 'replace' && reference && Math.min(reference.width, reference.depth, reference.height) > 0
      ? { kind: 'replace', width: reference.width, depth: reference.depth, height: reference.height }
      : hostSize
        ? { kind: 'host', width: hostSize.width, depth: hostSize.depth }
        : undefined;
  const query = {
    q: q || undefined,
    category: hostScope ? (category ?? hostScope.join(',')) : (scopeOf(category) ?? category),
    kind: 'OBJECT' as const, // the object sheet lists placeable objects; surface finishes have their own material panels
    has3d: true, // only products with a 3D model can be placed in the editor
    allowsAnchor: anchor,
    mountable: mountable || undefined,
    pageSize: 40,
    ...filterQuery(filters, space),
  } satisfies ProductQuery;
  // MOD-8: the add list (where MOD-4 offers the configurator) shows one card per modular series; replace, add-on-top and the
  // "similar" view keep single modules.
  const collapseSeries = mode === 'add' && !addingOnTop;
  const products = useInfiniteProducts(query, {
    ...CATALOG_CACHE,
    enabled: !showSimilar && !branchPending && !scopePending,
    collapseSeries,
  });
  // The colour options come from the list without the colour choice, so picking one never hides the others. Asked for only while the
  // form is open, and not on every letter of a search.
  const optionSearch = useDebouncedValue(q, 250);
  const options = useProducts(
    { ...query, q: optionSearch || undefined, colour: undefined, pageSize: 1 },
    { enabled: filtersOpen && !showSimilar && !branchPending && !scopePending },
  );
  const kitchenEnabled = useEditorStore((s) => s.customFurnitureEnabled && !s.readOnly);
  const storageEnabled = useEditorStore((s) => s.customFurnitureEnabled && s.customStorageEnabled && !s.readOnly);
  const requestPlacement = useEditorStore((s) => s.requestPlacement);
  const addCurtainToLayer = useEditorStore((s) => s.addCurtainToLayer);
  const layerCount = useEditorStore((s) => s.scene?.curtainRails?.find((r) => r.id === layer?.railId)?.layers?.length ?? 1);
  const addBundle = useEditorStore((s) => s.addBundle);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  const replaceCaptured = useEditorStore((s) => s.replaceCaptured);
  const replaceItem = useEditorStore((s) => s.replaceItem);
  const addOnTop = useEditorStore((s) => s.addOnTop);
  const allItems = products.isPlaceholderData
    ? []
    : (products.data?.pages.flatMap((page) => page.items) ?? []);
  // Offset pagination can repeat a card when the catalogue changes between page requests: the first one wins.
  const loaded = uniqueById(allItems);
  const items = loaded.filter(listable);
  // The server's count; what this list hides itself (the replaced product and its family) is known once its page is loaded.
  const firstPage = products.isPlaceholderData ? undefined : products.data?.pages[0];
  const count = !firstPage || showSimilar ? undefined : products.hasNextPage ? firstPage.total - (loaded.length - items.length) : items.length;
  const narrowed = mountable || filterChips(filters, space, t).length > 0;
  const setNarrowing = (next: CatalogFilterState) => setNavigation({ ...navigation, ...next });
  const [clears, setClears] = useState(0);
  const clearFilters = () => {
    setNarrowing({ filters: {}, mountableOnly: false });
    setClears(clears + 1);
    filterToggle.current?.focus();
  };
  // CV2-16c2 + CV3 §9: the counted placements (default spots up to the room's cap, run modules and slotted appliances
  // are free), as the server counts them.
  const itemCount = useEditorStore((s) => (s.scene ? countedPlacements(s.scene, s.room) : 0));
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  // Captured replacement adds a scene item; placed-item replacement keeps the count.
  const atLimit =
    (mode === 'add' || replaceTarget?.kind === 'captured') && limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 60-D: the full list's scroll memory; any view or query change inside one mount starts at the top.
  // The key includes the mode: an add list and a replace list without an anchor are different entry points.
  const scrollKey = catalogQueryKey({ mode, ...query });
  // A filter change leaves the scroll box where the filter was used (GENEL-05); a new category or search starts at the top.
  const placeKey = catalogQueryKey({ mode, q: query.q, category: query.category });
  const [scrollBox, scrollRef] = useState<HTMLDivElement | null>(null);
  const [externalOpen, setExternalOpen] = useState(false); // PRO-V1-8: the off-platform list instead of the catalogue
  useCatalogScrollMemory(
    scrollBox,
    scrollKey,
    products,
    !showSimilar && !externalOpen,
    showSimilar ? `similar:${similarSearch}` : placeKey,
  );
  // Owner decision 2026-11-03: the next page loads on scroll; "N ürün daha yüklendi" after a user-triggered load.
  const loadMore = useLoadMore(
    products,
    scrollBox,
    !showSimilar && Boolean(products.data) && !products.isPlaceholderData,
    scrollKey,
    showSimilar || products.isPlaceholderData ? 0 : items.length,
  );
  // After a breadcrumb or "Tüm kataloğu göster" the activated control is gone; focus goes to the "Tüm katalog" tab, or
  // without tabs (add mode) to the new current crumb.
  const focusAfterShowAll = useRef(false);
  // "Aramayı temizle" disappears with the empty state, so focus goes back to the search box.
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!focusAfterShowAll.current) return;
    focusAfterShowAll.current = false;
    const target =
      document.getElementById(`${tabsId}-all`) ?? document.getElementById(`${tabsId}-crumb-current`);
    target?.focus();
  });
  /** Leaves the equivalents for the full list, optionally at a category (a breadcrumb, the "closest of 120" footer). */
  const showAll = (slug?: string | null, moveFocus = false) => {
    setView('all');
    if (slug !== null) navigate(slug);
    if (moveFocus) focusAfterShowAll.current = true;
  };

  // Owner (test 60.4): on a phone an added product drops the sheet to small, like a surface pick, so the next pick is
  // one drag away; replacing still closes it. Wide screens keep closing the panel.
  const afterAdd = () => {
    if (window.matchMedia?.('(min-width: 768px)').matches === true) onClose();
    else collapseSheetAfterPick('catalog');
  };
  /** The other members of a recessed circle spot's family as editor products (empty when it has none or the read fails). */
  const recessSiblingsOf = async (product: EditorProduct): Promise<EditorProduct[]> => {
    if (product.currentValidatedAsset?.recessShape !== 'CIRCLE' || !product.familyId) return [];
    try {
      const family = await fetchFamily(product.id);
      const ids = (family?.members ?? [])
        .filter((m) => m.productId !== product.id && m.available && m.has3d && isPickerMember(m.axis))
        .map((m) => m.productId);
      return await fetchProductsBatch(ids);
    } catch {
      return [];
    }
  };
  /** CV2-21c: the other available, 3D SIZE-family members of a curtain (empty without a family or when the read fails). */
  const curtainFamilyOf = async (product: EditorProduct): Promise<EditorProduct[]> => {
    if (!product.familyId) return [];
    try {
      const family = await fetchFamily(product.id);
      const ids = (family?.members ?? [])
        // Only SIZE members (same colour and material) are candidates for the width fit: a colour sibling is not a size of this curtain.
        .filter((m) => m.productId !== product.id && m.available && m.has3d && m.axis === 'SIZE')
        .map((m) => m.productId);
      return ids.length ? await fetchProductsBatch(ids) : [];
    } catch {
      return [];
    }
  };
  // `productId` is the card's product, or the member a swatch names: the sibling is fetched, rechecked and added itself.
  // MOD-4: a card of an ACTIVE modular system (its `modular` field, flag on) offers "Tek ürün ekle" or "Yapılandır"; no extra request.
  const modularEnabled = useEditorStore((s) => s.modularEnabled);
  const [modularChoice, setModularChoice] = useState<{ productId: string; slug: string } | null>(null);
  const add = async (productId: string, plain = false, modular: ProductCard['modular'] = null) => {
    if (atLimit) return;
    // GENEL-19: the rail this catalogue was opened for; it counts only while the same visit lasts, so it is read again after the fetches.
    const railTarget = useEditorStore.getState().curtainRailTarget;
    const onRail = () => (railTarget && useEditorStore.getState().curtainRailTarget === railTarget ? { curtainRailId: railTarget.railId } : null);
    setAdding(productId);
    setNotice(null);
    try {
      if (!plain && mode === 'add' && !addingOnTop && modular && useEditorStore.getState().modularEnabled) {
        rememberModularSlug({ id: modular.systemId, slug: modular.slug });
        // MOD-8: a series card stands for the whole system: it opens the configurator directly (no single/configure choice).
        if (modular.series) useEditorStore.getState().openModularSheet({ mode: 'new', systemSlug: modular.slug });
        else setModularChoice({ productId, slug: modular.slug });
        return;
      }
      const [full] = await fetchProductsBatch([productId]);
      // Task 66-D: a bedding product's size family is read before the store picks the member that fits (a failed read places the chosen one).
      await prefetchBeddingFamily(full);
      // …and so are the size families of the bedding on a bed that is being replaced (its guests swap to the new bed's sizes).
      if (mode === 'replace' && replaceTarget?.kind === 'item') await prefetchGuestFamilies(replaceTarget.id);
      // Re-check after fetching: another placement may have happened while the request was pending.
      const latest = useEditorStore.getState();
      if (replaceTarget?.kind === 'captured' && !latest.room?.capturedObjects.some((object) => object.id === replaceTarget.id)) {
        onClose(); focusEditorMenu(); return;
      }
      if (
        (mode === 'add' || replaceTarget?.kind === 'captured') &&
        limit !== null &&
        // OC-42: a set counts as all of its pieces, so it is refused before the first one is placed.
        (latest.scene ? countedPlacements(latest.scene, latest.room) : 0) + (mode === 'add' ? Math.max(1, placedPieces(full)) : 1) > limit
      ) {
        setNotice(t('editor.placementLimit'));
        return;
      }
      if ((mode === 'replace' || addingOnTop) && full?.isBundle) { setNotice(t('editor.surface.bundleRefused')); return; }
      // CV2-21c: a bundle is never hung on one layer (its curtain members would spread over the rail): refused like a full rail.
      if (layer && full?.isBundle) { setNotice(t('editor.curtainRail.layers.full')); return; }
      if (addingOnTop && full && hostFilter) {
        if (!full.asset?.glbUrl) setNotice(t('editor.no3dModel'));
        else {
          // Task 66-A: the pick goes on this host; closing returns to the list (`guestListReturn`), which marks the new row.
          const result = addOnTop(hostFilter, full);
          // A read-only editor answers undefined; any refusal shows a real message, never a raw code.
          if (result?.ok) onClose();
          else setNotice(t(onTopReasonKey(result?.reason)));
        }
        return;
      }
      if (full?.isBundle) {
        if (!full.bundleMembers?.every((m) => m.product.asset?.glbUrl)) {
          setNotice(t('editor.no3dModel'));
        } else {
          const rail = onRail();
          const result = rail ? addBundle(full, undefined, rail) : addBundle(full);
          if (result.ok) afterAdd();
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
          if (result.ok) {
            // Closing the sheet clears the placement notice; "the previous beam/optic was removed" (CV2-20) must outlive it, like the fallback size one.
            const { placementNotice, placementNoticeParams, placementNoticeSeq } = useEditorStore.getState();
            onClose();
            if (placementNotice === 'editor.opticNotAccepted')
              useEditorStore.setState({ placementNotice, placementNoticeParams, placementNoticeSeq: placementNoticeSeq + 1 });
          } else setNotice(t(result.reason));
        }
      } else if (full && layer) {
        // CV2-21c: hung on the chosen layer, as the SIZE-family member that fits the layer span best (products are never scaled).
        const members = await curtainFamilyOf(full);
        const result = addCurtainToLayer(layer.railId, layer.layer, full, { familyMembers: members });
        if (result.ok) afterAdd();
        else setNotice(t(result.reason));
      } else if (full) {
        // CV2-04g (S2b): a recessed spot that does not fit at the drop point falls back to the largest smaller member of its
        // family; the siblings are read only for a recessed circle product (any other product is placed as before).
        const siblings = await recessSiblingsOf(full);
        // CV2-12c-2: a product with several mounting modes is asked about first (`pending`: the store closed this panel).
        const options = { ...(siblings.length > 0 ? { fallbackMembers: siblings } : {}), ...onRail() };
        const result = Object.keys(options).length > 0 ? requestPlacement(full, options) : requestPlacement(full);
        if (result.ok && result.pending) return;
        if (result.ok) {
          // Closing the panel on a wide screen clears the placement notice; the "smaller size was placed" notice must outlive it.
          const { placementNotice, placementNoticeParams, placementNoticeSeq } = useEditorStore.getState();
          afterAdd();
          if (placementNotice === 'editor.recess.fallbackSize')
            useEditorStore.setState({ placementNotice, placementNoticeParams, placementNoticeSeq: placementNoticeSeq + 1 });
        } else setNotice(t(result.reason, 'params' in result ? result.params : undefined));
      } else if (replaceTarget?.kind === 'captured') setNotice(t('common.error'));
    } catch {
      setNotice(t('common.error'));
    } finally {
      setAdding(null);
    }
  };

  const renderCard = (p: ProductCard) => {
    // MOD-8: a series card shows the system name, its module count and the lowest module price; no family swatches.
    const series = p.modular?.series ?? null;
    return (
      <div
        key={p.id}
        data-product-id={p.id}
        className="flex flex-col overflow-hidden rounded-xl bg-white ring-1 ring-ink-200 transition-shadow hover:ring-emerald-500"
      >
        <button
          type="button"
          disabled={atLimit || adding === p.id}
          onClick={() => void add(p.id, false, p.modular ?? null)}
          className="flex flex-col text-left disabled:opacity-50"
        >
          {/* GENEL-05: the whole product on one light mat, so photos with a dark, a white or no background compare alike. */}
          <div className="relative aspect-square bg-ink-50 p-2">
            {p.thumbnailUrl && (
              <img
                src={p.thumbnailUrl}
                alt=""
                className="size-full object-contain"
                loading="lazy"
              />
            )}
            <div className="absolute right-1.5 top-1.5 flex flex-col items-end gap-1">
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
              {p.modular && modularEnabled && (
                <span data-testid="card-modular-badge" className="rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink-700">
                  {t('catalog.modularBadge')}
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
            <p className="line-clamp-2 text-[13px] font-medium leading-snug">{series ? p.modular!.name : p.name}</p>
            <p className="truncate text-xs text-ink-500">{p.vendor.companyName}</p>
            <p className="mt-1 text-[13px] font-semibold">
              {series
                ? t('catalog.series.modulesFrom', {
                    price: formatPrice(series.priceMin, series.currency),
                    suffix: trAblativeSuffix(series.priceMin),
                  })
                : p.family && p.family.priceMin < p.family.priceMax
                ? t('catalog.family.priceFrom', {
                    price: formatPrice(p.family.priceMin, p.currency),
                    suffix: trAblativeSuffix(p.family.priceMin),
                  })
                : offerPriceFormat(p)(p.price)}
            </p>
            {!series && <SetSaving product={p} className="text-[11px]" />}
            {p.displayOnly && <DisplayOnlyBadge />}
            <p className="text-[11px] text-ink-500" data-testid={series ? 'card-series-modules' : undefined}>
              {series ? (
                t('catalog.series.modules', { count: series.moduleCount })
              ) : (
                <>
                  {Math.round(p.width * 100)}×{Math.round(p.depth * 100)}×{Math.round(p.height * 100)} cm
                </>
              )}
            </p>
          </div>
        </button>
        {!series && (
          <CatalogSwatches
            card={p}
            disabled={atLimit}
            busyId={adding}
            onPick={(swatch) => void add(swatch.productId)}
          />
        )}
      </div>
    );
  };

  const onlyMountable = mountable && filterChips(filters, space, t).length === 0;
  // A search with no hit names the term and offers a way back; the 3D/mountable texts mislead here.
  const searchEmpty = (
    <div data-testid="catalog-search-empty" className="text-ink-500">
      <p>{t(onlyMountable ? 'catalog.noResultsForMountable' : 'catalog.noResultsFor', { q: q.trim() })}</p>
      <button
        type="button"
        onClick={() => {
          setNavigation({ ...navigation, q: '' });
          searchInput.current?.focus();
        }}
        className="mt-2 min-h-11 rounded-lg px-2 text-sm font-medium text-emerald-700 underline underline-offset-2 hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
      >
        {t('catalog.clearSearch')}
      </button>
    </div>
  );
  const views = ['similar', 'all'] as const;
  const choice = modularChoice && (
    <ModularChoice
      onSingle={() => { const id = modularChoice.productId; setModularChoice(null); void add(id, true); }}
      onConfigure={() => { const slug = modularChoice.slug; setModularChoice(null); useEditorStore.getState().openModularSheet({ mode: 'new', systemSlug: slug }); }}
      onCancel={() => setModularChoice(null)}
    />
  );
  return (
    <>
    {choice}
    <Sheet
      title={
        title ??
        (layer
          ? t('editor.curtainRail.layers.pickTitle', { layer: t(`editor.curtainRail.layers.${layerNameKey(layerCount, layer.layer)}`) })
          : mode === 'replace'
            ? t('editor.replaceProduct')
            : t('editor.catalog'))
      }
      onClose={onClose}
      scrollRef={scrollRef}
      coversTop
    >
      <ExternalCatalogSwitch offered={mode === 'add' && !addingOnTop && !layer} open={externalOpen} onOpenChange={setExternalOpen} count={itemCount} limit={limit} onPlaced={afterAdd}>
      {equivalentsAvailable && (
        <div
          role="tablist"
          aria-label={t('catalog.equivalents.source')}
          className="mb-3 flex rounded-xl bg-ink-200 p-1"
        >
          {views.map((value, index) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`${tabsId}-${value}`}
              aria-controls={`${tabsId}-panel`}
              aria-selected={view === value}
              tabIndex={view === value ? 0 : -1}
              onClick={() => (value === 'all' ? showAll(null) : setView('similar'))}
              onKeyDown={(event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
                if (views[next] === 'all') showAll(null);
                else setView('similar');
                document.getElementById(`${tabsId}-${views[next]}`)?.focus();
              }}
              className={cn(
                'min-h-11 flex-1 rounded-lg px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40',
                view === value && 'bg-white shadow-sm',
              )}
            >
              {t(`catalog.equivalents.${value}`)}
            </button>
          ))}
        </div>
      )}
      <input
        ref={searchInput}
        type="search"
        value={showSimilar ? similarQ : q}
        onChange={(e) =>
          showSimilar ? setSimilarQ(e.target.value) : setNavigation({ ...navigation, q: e.target.value })
        }
        placeholder={showSimilar ? t('catalog.equivalents.searchPlaceholder') : t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className="mb-3 h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
      />
      {crumbPath.length > 0 && (
        // 60-E: the category path; ancestors open the full list there (only public categories are navigable, S8).
        <nav aria-label={t('catalog.breadcrumb')} className="mb-2 text-xs text-ink-500">
          <ol className="flex flex-wrap items-center gap-y-0.5">
            {crumbPath.map((node, index) => {
              const last = index === crumbPath.length - 1;
              return (
                <li key={node.id} className="flex items-center">
                  {last ? (
                    <span
                      id={`${tabsId}-crumb-current`}
                      tabIndex={-1}
                      aria-current="page"
                      className="font-medium text-ink-700 focus:outline-none"
                    >
                      {node.name}
                    </span>
                  ) : publicSlugs.has(node.slug) ? (
                    <button
                      type="button"
                      onClick={() => showAll(node.slug, true)}
                      className="min-h-11 rounded-md px-2 underline decoration-ink-300 underline-offset-2 hover:text-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
                    >
                      {node.name}
                    </button>
                  ) : (
                    <span>{node.name}</span>
                  )}
                  {!last && <span aria-hidden="true" className="px-1">{' › '}</span>}
                </li>
              );
            })}
          </ol>
        </nav>
      )}
      {!showSimilar && (!hostScope || rootChips.length > 1) && (
        <ChipGroup label={t('search.f.category')}>
          <Chip active={!category} onClick={() => navigate()}>
            {t('catalog.all')}
          </Chip>
          {rootChips.map((c) => (
            <Chip key={c.id} active={c.slug === (hostScope ? category : path[0]?.slug)} onClick={() => navigate(c.slug)}>
              {c.name}
            </Chip>
          ))}
        </ChipGroup>
      )}
      {!showSimilar && !hostScope && category && (subNodes.length > 0 || path.length !== 1) && (
        <ChipGroup label={t('catalog.subcategory')}>
          <Chip onClick={() => navigate(path.at(-2)?.slug)} className="bg-transparent">
            <ChevronLeft className="-ml-1 size-4" aria-hidden />
            {t('catalog.back')}
          </Chip>
          {subChips.map((c) => (
            <Chip
              key={c.id}
              active={c.slug === category}
              onClick={() => navigate(c.slug)}
              className={c.slug === category ? 'bg-emerald-100 text-emerald-700' : 'bg-white'}
            >
              {c.name}
            </Chip>
          ))}
        </ChipGroup>
      )}
      {!showSimilar && (
        <CatalogFilterBar
          filters={filters}
          mountableOnly={mountable}
          onChange={setNarrowing}
          onClear={clearFilters}
          clears={clears}
          showMountable={mode === 'add' && !addingOnTop}
          space={space}
          colours={options.data?.facets?.colours}
          open={filtersOpen}
          onOpenChange={setFiltersOpen}
          toggle={filterToggle}
        />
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
      {mode === 'add' && storageEnabled && path[0]?.slug === STORAGE_BRANCH && (
        // CV3-09h: "Dolap tasarla" at the top of the Depolama branch opens the storage tool (wardrobe first; the setup step offers the rest).
        <button
          type="button"
          data-testid="storage-design-card"
          onClick={() => useEditorStore.getState().openStorageTool('wardrobe-hinged')}
          className="mb-3 flex w-full items-center gap-3 rounded-xl bg-emerald-50 p-3 text-left ring-1 ring-emerald-500 hover:bg-emerald-100"
        >
          <Shirt className="size-6 shrink-0 text-emerald-700" aria-hidden />
          <span>
            <span className="block text-sm font-semibold text-ink-950">{t('editor.storage.card.title')}</span>
            <span className="block text-xs text-ink-700">{t('editor.storage.card.body')}</span>
          </span>
        </button>
      )}
      <p className="mb-3 text-xs text-ink-500">
        {limit === null
          ? t('editor.placements', { count: itemCount })
          : t('catalog.placedOf', { count: itemCount, limit })}
        {atLimit && <span className="ml-1 text-warning-600">{t('editor.placementLimit')}</span>}
      </p>
      {replaceTarget?.kind === 'captured' && (
        <p className="mb-3 text-xs text-ink-500">{t('editor.capturedSurfaceNote')}</p>
      )}
      {layer && <p className="mb-3 text-xs text-ink-500" data-testid="curtain-layer-hint">{t('editor.curtainRail.layers.orderHint')}</p>}
      {notice && (
        <p role="status" className="mb-3 text-xs text-warning-600">
          {notice}
        </p>
      )}
      {!showSimilar && (
        <p role="status" data-testid="catalog-count" className="mb-2 min-h-5 text-sm font-semibold text-ink-950">
          {count !== undefined ? t('search.results', { count }) : products.isError ? '' : t('common.loading')}
        </p>
      )}
      <div
        // Results come and go while the form above is used: the room below it stays, so the form never moves under the finger.
        className={filtersOpen && !showSimilar ? 'min-h-screen' : undefined}
        {...(equivalentsAvailable
          ? { role: 'tabpanel', id: `${tabsId}-panel`, 'aria-labelledby': `${tabsId}-${view}` }
          : {})}
      >
        {showSimilar && reference ? (
          <EquivalentsList
            reference={reference}
            anchor={allowsAnchor}
            q={similarSearch}
            listable={listable}
            renderCard={renderCard}
            onShowAll={(slug) => showAll(slug, true)}
            scrollBox={scrollBox}
          />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">{items.map(renderCard)}</div>
            {products.data && !products.isPlaceholderData && items.length === 0 && (
              narrowed ? (
                <CatalogFilterEmpty
                  filters={filters}
                  mountableOnly={mountable}
                  onChange={(next) => {
                    setNarrowing(next);
                    filterToggle.current?.focus();
                  }}
                  onClear={clearFilters}
                  space={space}
                  query={query}
                  settled={optionSearch === q}
                  listable={listable}
                  collapseSeries={collapseSeries}
                >
                  {q.trim() ? searchEmpty : onlyMountable ? <p>{t('catalog.emptyMountable')}</p> : undefined}
                </CatalogFilterEmpty>
              ) : q.trim() ? (
                searchEmpty
              ) : (
                <p className="text-ink-500">{t('catalog.emptyNo3d')}</p>
              )
            )}
            <p role="status" className="sr-only">
              {loadMore.added ? t('catalog.loadedMore', { count: loadMore.added }) : ''}
            </p>
            <LoadMoreFooter {...loadMore} />
          </>
        )}
      </div>
      </ExternalCatalogSwitch>
    </Sheet>
    </>
  );
}

/** One named row of category choices ("Kategori", "Alt kategori"). */
function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="mb-3">
      <p className="mb-1.5 text-xs font-semibold text-ink-500" aria-hidden="true">
        {label}
      </p>
      <ChipRow className="-mx-5 px-5">{children}</ChipRow>
    </div>
  );
}

/** MOD-4: the single-or-configure choice for a product of an ACTIVE modular system, a real modal outside the scrolling list. */
function ModularChoice({ onSingle, onConfigure, onCancel }: { onSingle: () => void; onConfigure: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const ref = useFocusTrap<HTMLDivElement>(onCancel);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/40 p-4 md:items-center">
      <div ref={ref} role="dialog" aria-modal="true" aria-label={t('editor.modular.choiceTitle')} tabIndex={-1} data-testid="modular-choice" className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-4 shadow-xl">
        <p className="text-sm font-semibold">{t('editor.modular.choiceTitle')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="choice-single" className="min-h-11 rounded-lg border border-ink-200 px-3 text-sm font-semibold" onClick={onSingle}>
            {t('editor.modular.addSingle')}
          </button>
          <button type="button" data-testid="configure-product" className="min-h-11 rounded-lg bg-emerald-500 px-3 text-sm font-semibold text-white" onClick={onConfigure}>
            {t('editor.modular.configure')}
          </button>
          <button type="button" className="min-h-11 rounded-lg px-3 text-sm" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 60-E: the reference category's products ranked by size similarity. It loads up to two pages of 60 and renders only
 * once they settled, so the first ranking never reshuffles under the finger (S7). Later pages load on scroll (owner
 * decision 2026-11-03) and are appended after everything shown, ranked among themselves, in a "more" section. While a
 * new search loads, the previous ranking stays visible (dimmed). A failed second page settles with the first (it is then
 * appended when the retry succeeds); a failed first page offers the full catalogue.
 */
function EquivalentsList({
  reference,
  anchor,
  q,
  listable,
  renderCard,
  onShowAll,
  scrollBox,
}: {
  reference: EquivalentReference;
  anchor: string | undefined;
  q: string;
  listable: (card: ProductCard) => boolean;
  renderCard: (card: ProductCard) => ReactNode;
  onShowAll: (slug?: string | null) => void;
  scrollBox: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const equivalents = useInfiniteProducts(
    {
      q: q || undefined,
      category: reference.categorySlug,
      kind: 'OBJECT',
      has3d: true,
      allowsAnchor: anchor as 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE' | undefined,
      pageSize: EQUIV_PAGE_SIZE,
    },
    CATALOG_CACHE,
  );
  const { hasNextPage, isFetching, fetchNextPage, isFetchNextPageError, isPlaceholderData } = equivalents;
  const pages = equivalents.data?.pages ?? [];
  // The first batch is ranked as a whole once it settled. When page 2 failed it settled with page 1 alone; a later
  // retry then appends page 2 instead of reshuffling the shown ranking (remembered per search).
  const [shortBatch, setShortBatch] = useState<string | null>(null);
  const firstBatchPages = shortBatch === q ? 1 : EQUIV_PAGES;
  const firstBatchReady =
    pages.length >= firstBatchPages || !hasNextPage || (isFetchNextPageError && !equivalents.isFetchingNextPage);
  if (!isPlaceholderData && pages.length > 0 && pages.length < EQUIV_PAGES && firstBatchReady && hasNextPage && shortBatch !== q) {
    setShortBatch(q);
  }
  // Page 2 loads on its own (part of the first ranking); a failed one is not retried in a loop.
  const wantsMore = !isPlaceholderData && pages.length > 0 && !firstBatchReady;
  useEffect(() => {
    if (wantsMore && !isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [wantsMore, isFetching, fetchNextPage]);
  const failed = equivalents.isError && !isFetchNextPageError && pages.length === 0;
  const settled = pages.length > 0 && firstBatchReady;
  // While a new search loads, the last settled view (its pages and first-batch size) stays on screen, dimmed. It is
  // ranked exactly as it was shown, so the dimmed list never shuffles (placeholder pages are not re-ranked).
  const stale = isPlaceholderData;
  const [lastSettled, setLastSettled] = useState<{ data: typeof equivalents.data; firstBatchPages: number } | null>(null);
  if (settled && !stale && (lastSettled?.data !== equivalents.data || lastSettled?.firstBatchPages !== firstBatchPages)) {
    setLastSettled({ data: equivalents.data, firstBatchPages });
  }
  const view = settled && !stale ? { data: equivalents.data, firstBatchPages } : stale ? lastSettled : null;
  const ranked = view
    ? rankEquivalentPages((view.data?.pages ?? []).map((page) => page.items.filter(listable)), view.firstBatchPages, reference, anchor)
    : null;
  const shown = ranked && settled && !stale ? ranked.similar.length + ranked.rest.length + ranked.more.length : 0;
  const loadMore = useLoadMore(equivalents, scrollBox, settled && !stale, `similar:${q}`, shown);
  const loadedMore = loadMore.added;
  const empty =
    ranked !== null && ranked.similar.length === 0 && ranked.rest.length === 0 && ranked.more.length === 0 && !hasNextPage;
  const emptyText = q ? t('catalog.equivalents.noMatch') : t('catalog.equivalents.empty');
  const announcement = failed
    ? t('common.error')
    : !settled || stale
      ? t('common.loading')
      : empty
        ? emptyText
        : loadedMore
          ? t('catalog.loadedMore', { count: loadedMore })
          : t('catalog.equivalents.summary', { similar: ranked!.similar.length, rest: ranked!.rest.length });
  const showAllButton = (
    <button
      type="button"
      onClick={() => onShowAll(null)}
      className="h-11 w-full rounded-lg border border-ink-200 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-50"
    >
      {t('catalog.equivalents.showAll')}
    </button>
  );
  return (
    <div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {failed ? (
        <div>
          <p className="mb-3 text-warning-600">{t('common.error')}</p>
          {showAllButton}
        </div>
      ) : !ranked ? (
        <div aria-busy="true">
          <p className="mb-3 text-ink-500" aria-hidden="true">
            {t('common.loading')}
          </p>
          <div className="grid grid-cols-2 gap-3" aria-hidden="true">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="aspect-[4/5] animate-pulse rounded-xl bg-ink-100 motion-reduce:animate-none" />
            ))}
          </div>
        </div>
      ) : empty && !stale ? (
        <div>
          <p className="mb-3 text-ink-500">{emptyText}</p>
          {showAllButton}
        </div>
      ) : (
        <div
          data-testid="catalog-equivalents"
          aria-busy={stale || undefined}
          className={cn('transition-opacity', stale && 'opacity-50 motion-reduce:transition-none')}
        >
          {ranked.similar.length > 0 && (
            <section aria-labelledby={`${headingId}-similar`} className="mb-4">
              <h3 id={`${headingId}-similar`} className="mb-2 text-xs font-semibold text-ink-700">
                {t('catalog.equivalents.similarSize')}
              </h3>
              <div className="grid grid-cols-2 gap-3">{ranked.similar.map(renderCard)}</div>
            </section>
          )}
          {ranked.rest.length > 0 && (
            <section aria-labelledby={`${headingId}-rest`}>
              <h3 id={`${headingId}-rest`} className="mb-2 text-xs font-semibold text-ink-700">
                {t('catalog.equivalents.sameCategory')}
              </h3>
              <div className="grid grid-cols-2 gap-3">{ranked.rest.map(renderCard)}</div>
            </section>
          )}
          {ranked.more.length > 0 && (
            // Pages loaded by scrolling: ranked among themselves and appended, so nothing already shown moves.
            <section aria-labelledby={`${headingId}-more`} className="mt-4">
              <h3 id={`${headingId}-more`} className="mb-2 text-xs font-semibold text-ink-700">
                {t('catalog.equivalents.more')}
              </h3>
              <div className="grid grid-cols-2 gap-3">{ranked.more.map(renderCard)}</div>
            </section>
          )}
          <LoadMoreFooter {...loadMore} />
        </div>
      )}
    </div>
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

/** The translation key (under `editor.curtainRail.layers`) of layer `k` of a rail of `n` layers, for the picker title. */
function layerNameKey(n: number, k: number): string {
  if (n >= 3) return ['back', 'middle', 'front'][k] ?? 'back';
  return n === 2 ? ['backShort', 'frontShort'][k]! : 'single';
}
