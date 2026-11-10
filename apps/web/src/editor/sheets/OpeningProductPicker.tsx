import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { effectiveFit, type OpeningFit, type OpeningFitContext } from '@keyif/scene-engine';
import { type RoomOpening } from '@keyif/scene-schema';
import { formatPrice, useInfiniteProducts } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { type EditorProduct, fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { resolveOpeningProduct } from '../openings';
import { isSlidingProduct, neededFreeWallCm, passesFacet, pocketDoorOnStructure, type OperationFacet, type SlideFacet } from '../slidingDoorUi';
import { useSetInteriorWallDepth } from '../useThickenInteriorWall';
import { type OpeningProductPatch } from '../useOpeningsPersist';

/** Catalog category per opening type (46a seeds them; `CATEGORY_NAME_EN` names them). */
const CATEGORY = { DOOR: 'kapi', WINDOW: 'pencere' } as const;
const PAGE_SIZE = 40;

type FitOpening = Pick<RoomOpening, 'id' | 'width' | 'height' | 'sillHeight' | 'offset' | 'swing'> & { type: 'DOOR' | 'WINDOW' };

const BLOCK_KEY = {
  RANGE: 'editor.openingSizeInvalid',
  TOO_WIDE: 'editor.openingSizeTooWide',
  TOO_TALL: 'editor.openingSizeTooTall',
  OVERLAPS: 'editor.openingSizeOverlap',
  NO_STACK_SPACE: 'editor.openingNoStackSpace',
  WALL_TOO_THIN: 'editor.openingWallTooThin',
} as const;

const cm = (metres: number) => Math.round(metres * 100);
/** Centimetres in the locale's own number format, a decimal only when needed ("12,5" in tr, "12.5" in en; "10"). */
const formatCm = (value: number, language: string) => new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(Math.round(value * 10) / 10);

/** The size a card shows: the nominal clear size of the spec ("90×210") when it has one, else the outer size. */
export function nominalSize(product: Pick<EditorProduct, 'width' | 'height' | 'opening'>): { width: number; height: number; nominal: boolean } {
  const spec = product.opening;
  return spec?.clearWidth && spec.clearHeight
    ? { width: cm(spec.clearWidth), height: cm(spec.clearHeight), nominal: true }
    : { width: cm(product.width), height: cm(product.height), nominal: false };
}

interface Classified {
  product: EditorProduct;
  fit: OpeningFit;
}

/**
 * The door/window products of the opening's type classified against it (the picker's list). `batchEnabled` loads the product details:
 * the picker passes "expanded"; the door chips pass true to learn, without opening the picker, whether any product can be fitted.
 */
export function useOpeningCandidates(opening: FitOpening, context: OpeningFitContext, batchEnabled: boolean, enabled = true) {
  const listing = useInfiniteProducts({ category: CATEGORY[opening.type], kind: 'OBJECT', has3d: true, pageSize: PAGE_SIZE }, { enabled });
  const cards = listing.data?.pages.flatMap((page) => page.items) ?? [];
  const ids = cards.map((card) => card.id);
  const batch = useQuery({
    queryKey: ['editor-opening-products', ids],
    queryFn: () => fetchProductsBatch(ids),
    enabled: enabled && batchEnabled && ids.length > 0,
    staleTime: 60_000,
    // "Daha fazla göster" changes the ids: keep the cards (and the scroll position) while the next page's products load.
    placeholderData: keepPreviousData,
  });
  const classified = useMemo(() => {
    const rows: Classified[] = [];
    for (const product of batch.data ?? []) {
      if (!product.available || product.opening?.openingType !== opening.type) continue;
      const fit = effectiveFit(product.opening, product, opening, context);
      if (fit.state !== 'TYPE_MISMATCH') rows.push({ product, fit });
    }
    const rank = { EXACT: 0, FIT: 1, RESIZE: 2, TYPE_MISMATCH: 3 } as const;
    return rows.sort((a, b) => rank[a.fit.state] - rank[b.fit.state]);
  }, [batch.data, opening, context]);
  const fitting = classified.filter((c) => !c.fit.blocked && c.fit.state !== 'RESIZE');
  const resizing = classified.filter((c) => !c.fit.blocked && c.fit.state === 'RESIZE');
  const blocked = classified.filter((c) => c.fit.blocked);
  return { listing, cards, batch, classified, fitting, resizing, blocked };
}

/** CV2-19 C: whether at least one catalogue product can be fitted into the opening (a resize that is not refused counts). */
export const hasFittableCandidate = (classified: readonly Classified[]): boolean => classified.some((c) => !c.fit.blocked);

/**
 * Task 50-A, "Ürünle değiştir", CV2-16d0c: the door/window products of the opening's type, classified by `effectiveFit` on the
 * product's outer (frame-inclusive) size: exact, fits within 5 cm, or "oda ölçüsü değişir" (the opening is resized to the product,
 * recentred, with the product's sill; a blocked resize is shown disabled with its reason). Picking calls `apply`, which is the one
 * atomic server operation (room patch, the room's other designs and the product together).
 */
export function OpeningProductPicker({
  opening,
  context,
  apply,
  otherDesigns = 0,
  interiorWallId,
}: {
  opening: FitOpening;
  /** The wall, ceiling and neighbours the resize patch is checked against. */
  context: OpeningFitContext;
  /** Fits the product (with the patch the fit built; null when nothing changes) or, with a null patch for the current product, removes it. Resolves false (after showing why) when it cannot. */
  apply: (product: EditorProduct | null, patch: OpeningProductPatch | null) => Promise<boolean>;
  /** Designs of this room other than the open one: their rails and curtains follow the resize too. */
  otherDesigns?: number;
  /** The interior wall (structure id) the opening stands in; only then a pocket door blocked by `WALL_TOO_THIN` offers "Duvarı 12,5 cm yap". Never an outer wall. */
  interiorWallId?: string;
}) {
  const { t, i18n } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const room = useEditorStore((s) => s.room);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  // 58-C: "Ürünle değiştir" on the shell toolbar opens the sheet with this picker already expanded.
  const [open, setOpen] = useState(() => useEditorStore.getState().openingPickerFor === opening.id);
  useEffect(() => {
    if (useEditorStore.getState().openingPickerFor === opening.id) useEditorStore.setState({ openingPickerFor: null });
  }, [opening.id]);
  const [busy, setBusy] = useState<string | null>(null);
  // CV2-16g1b-1b-UI: client-side operation facets over the loaded pages (spec 8 answer 8), and the last "Duvarı 12,5 cm yap".
  const [facet, setFacet] = useState<OperationFacet>('ALL');
  const [subFacet, setSubFacet] = useState<SlideFacet>('ALL');
  const [thickened, setThickened] = useState<{ depth: number; previous: number; stuck?: boolean } | null>(null);
  const [wallError, setWallError] = useState('');
  const wallDepth = useSetInteriorWallDepth();
  const current = scene ? resolveOpeningProduct(scene, opening, products) : null;

  const { listing, cards, batch, classified, fitting: allFitting, resizing: allResizing, blocked: allBlocked } = useOpeningCandidates(opening, context, open);
  const visible = (rows: typeof classified) => rows.filter((row) => passesFacet(row.product, facet, subFacet));
  const fitting = visible(allFitting);
  const resizing = visible(allResizing);
  const blocked = visible(allBlocked);
  // Facets show for a door once a sliding product is loaded, or while more pages could still bring one (so a live catalogue of hinged doors only looks as before).
  const showFacets = opening.type === 'DOOR' && (classified.some((row) => isSlidingProduct(row.product)) || Boolean(listing.hasNextPage));

  const pick = async ({ product, fit }: Classified, pointer: boolean) => {
    // N1: the sheet this pick started in; a sheet closed or switched during the call is left alone.
    const sheet = useEditorStore.getState().sheet;
    setBusy(product.id);
    try {
      if (!(await apply(product, fit.patch))) return;
      setOpen(false);
      // 60-B: a pointer pick lowers the phone sheet so the new door/window shows (keyboard picks do not, S6).
      if (pointer) collapseSheetAfterPick(sheet);
    } finally {
      setBusy(null);
    }
  };

  /**
   * CV2-16g1b-1b-UI (spec 11.3): "Duvarı 12,5 cm yap". Two server calls, one tap: the interior wall's depth (a room PATCH, `structures` only),
   * then the pick judged again on the new depth. A failed pick puts the depth back. The room is not in the editor's undo history, so Ctrl+Z
   * takes back the pick only; the wall's thickness has its own "Eski kalınlığa dön" button (below) and the "Kolon & duvar" panel.
   */
  const holdAutosave = (by: 1 | -1) => useEditorStore.setState((st) => ({ autosaveHold: Math.max(0, st.autosaveHold + by) }));
  const thicken = async ({ product, fit }: Classified, pointer: boolean) => {
    if (!interiorWallId || fit.minWallDepth === undefined) return;
    const sheet = useEditorStore.getState().sheet;
    setBusy(product.id);
    setWallError('');
    // Autosave waits while the wall PATCH and the pick run (a design save would race the pick's `baseVersion`); released in finally.
    holdAutosave(1);
    try {
      const done = await wallDepth.thicken(interiorWallId, fit.minWallDepth);
      if (!done.ok) {
        setWallError(done.message);
        return;
      }
      const refit = product.opening ? effectiveFit(product.opening, product, opening, { ...context, wallDepth: fit.minWallDepth }) : null;
      if (!refit || refit.blocked || !(await apply(product, refit.patch))) {
        if (refit?.blocked) setWallError(t(BLOCK_KEY[refit.blocked]));
        // The pick failed: the wall goes back. If that fails too, the wall stays thick: say so and offer the restore button again.
        const back = await wallDepth.restore(interiorWallId, done.previous);
        if (!back.ok) {
          setWallError(t('editor.openingProducts.thickenStuck', { cm: formatCm(fit.minWallDepth * 100, i18n.language), before: formatCm(done.previous * 100, i18n.language) }));
          setThickened({ depth: fit.minWallDepth, previous: done.previous, stuck: true });
        }
        return;
      }
      setThickened({ depth: fit.minWallDepth, previous: done.previous });
      setOpen(false);
      if (pointer) collapseSheetAfterPick(sheet);
    } finally {
      holdAutosave(-1);
      setBusy(null);
    }
  };

  const restoreWall = async () => {
    if (!interiorWallId || !thickened) return;
    setBusy('restore-wall');
    setWallError('');
    holdAutosave(1);
    try {
      const done = await wallDepth.restore(interiorWallId, thickened.previous);
      if (done.ok) setThickened(null);
      else setWallError(done.message);
    } finally {
      holdAutosave(-1);
      setBusy(null);
    }
  };

  const card = (row: Classified) => {
    const { product, fit } = row;
    const size = nominalSize(product);
    const disabled = busy !== null || fit.blocked !== null;
    const sliding = product.opening?.operation === 'SLIDING';
    const freeWall = neededFreeWallCm(product);
    const wallBlocked = fit.blocked === 'WALL_TOO_THIN' && fit.minWallDepth !== undefined && interiorWallId !== undefined;
    // The depth is room-level: with other designs on this room the one-tap action could leave one of them unsaveable (items flush to the wall),
    // and only the open design can be checked. So it is offered only when this is the room's only design; else the card stays blocked and says where to change it.
    const canThicken = wallBlocked && otherDesigns === 0;
    return (
      <div key={product.id} className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-pressed={current?.product.id === product.id}
        disabled={disabled}
        onClick={(event) => void pick(row, event.detail > 0)}
        className={cn(
          'block w-full min-w-0 flex-1 overflow-hidden rounded-xl bg-white text-left ring-2 disabled:opacity-60',
          current?.product.id === product.id ? 'ring-emerald-500' : 'ring-ink-200',
        )}
      >
        {product.thumbnailUrl ? (
          <img src={product.thumbnailUrl} alt="" loading="lazy" className="aspect-square w-full object-cover" />
        ) : (
          <div aria-hidden className="aspect-square w-full bg-ink-100" />
        )}
        <div className="p-2">
          <p className="text-[13px] font-medium">{product.name}</p>
          <p className="text-xs text-ink-500">
            {size.width}×{size.height} cm
            {size.nominal && (
              <span className="block">
                {t('editor.openingProducts.outer', { width: cm(product.width), height: cm(product.height) })}
              </span>
            )}
          </p>
          <p className="mt-1 text-xs text-ink-700">
            {fit.blocked
              ? t(BLOCK_KEY[fit.blocked])
              : fit.state === 'RESIZE'
                ? t('editor.openingProducts.resizes')
                : t(`editor.openingProducts.state.${fit.state}`)}
            {!fit.blocked && fit.patch?.swing && (
              <span className="block text-ink-500">
                {sliding
                  ? t('editor.openingProducts.stackSet', {
                      side: t(fit.patch.swing.endsWith('RIGHT') ? 'editor.openingProducts.right' : 'editor.openingProducts.left'),
                    })
                  : t('editor.openingProducts.swingSet', { swing: t(`rooms.openings.swings.${fit.patch.swing}`) })}
              </span>
            )}
            {/* Only when the pick really changes the sill as the user reads it, in whole centimetres (a balcony door on a raised-sill opening); an
                unchanged sill says nothing. A picked window keeps the opening's sill (CV2-16g2a section 9), so there is no window note. */}
            {!fit.blocked && opening.type === 'DOOR' && fit.patch && cm(fit.patch.sillHeight) !== cm(opening.sillHeight) && (
              <span className="block text-ink-500">{t('editor.openingProducts.sillSet', { cm: cm(fit.patch.sillHeight) })}</span>
            )}
          </p>
          {sliding && product.opening?.slideMode && (
            <p className="mt-1 text-xs text-ink-500">
              {t(`editor.openingProducts.slideModes.${product.opening.slideMode}`)}
              {freeWall !== null && <span className="block">{t('editor.openingProducts.freeWall', { cm: freeWall })}</span>}
            </p>
          )}
          <p className="mt-1 text-[13px] font-semibold">{formatPrice(product.price, product.currency)}</p>
        </div>
      </button>
      {canThicken && (
        <Button
          size="sm"
          variant="secondary"
          block
          className="mt-2"
          disabled={busy !== null}
          onClick={(event) => void thicken(row, event.detail > 0)}
        >
          {t('editor.openingProducts.thicken', { cm: formatCm(fit.minWallDepth! * 100, i18n.language) })}
        </Button>
      )}
      {wallBlocked && otherDesigns > 0 && (
        <p className="mt-1 text-xs text-ink-500">{t('editor.openingProducts.thickenSharedWall', { count: otherDesigns + 1 })}</p>
      )}
      </div>
    );
  };

  const total = listing.data?.pages[0]?.total ?? 0;
  const loading = listing.isPending || (cards.length > 0 && batch.isPending);
  return (
    <div className="mt-3 border-t border-ink-200 pt-3">
      {current && (
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-[13px]">
            <span className="text-ink-500">{t('editor.openingProducts.current')}: </span>
            <span className="font-medium">{current.product.name}</span>
          </p>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => {
              setBusy('remove');
              void apply(null, null).finally(() => setBusy(null));
            }}
          >
            {t('editor.openingProducts.remove')}
          </Button>
        </div>
      )}
      {thickened && interiorWallId && Math.abs((context.wallDepth ?? 0) - thickened.depth) < 1e-6 && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {!thickened.stuck && (
            <p role="status" className="min-w-0 text-xs text-ink-500">
              {t('editor.openingProducts.thickened', { cm: formatCm(thickened.depth * 100, i18n.language), before: formatCm(thickened.previous * 100, i18n.language) })}
            </p>
          )}
          {scene && room && pocketDoorOnStructure(room, scene, products, interiorWallId) ? (
            // A pocket door in this wall needs the thicker wall: no restore until the door is gone (undo takes the pick back).
            <p className="min-w-0 text-xs text-ink-500">{t('editor.openingProducts.restoreNeededByPocket')}</p>
          ) : (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void restoreWall()}>
              {t('editor.openingProducts.restoreWall', { cm: formatCm(thickened.previous * 100, i18n.language) })}
            </Button>
          )}
        </div>
      )}
      {wallError && <Alert tone="danger" className="mb-2">{wallError}</Alert>}
      <Button size="sm" variant="secondary" block aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t('editor.openingProducts.replace')}
      </Button>
      {open && (
        <div className="mt-3 space-y-3">
          {otherDesigns > 0 && (
            <p className="text-xs text-ink-500">{t('editor.openingProducts.otherDesigns', { count: otherDesigns })}</p>
          )}
          {showFacets && (
            <div data-testid="door-facets" role="group" aria-label={t('editor.openingProducts.facets.title')}>
              <div className="flex flex-wrap gap-2">
                {(['ALL', 'HINGED', 'SLIDING'] as const).map((f) => (
                  <Chip
                    key={f}
                    active={facet === f}
                    onClick={() => {
                      setFacet(f);
                      setSubFacet('ALL');
                    }}
                  >
                    {t(`editor.openingProducts.facets.${f}`)}
                  </Chip>
                ))}
              </div>
              {facet === 'SLIDING' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(['ALL', 'SURFACE', 'POCKET', 'IN_FRAME'] as const).map((m) => (
                    <Chip key={m} active={subFacet === m} onClick={() => setSubFacet(m)}>
                      {t(m === 'ALL' ? 'editor.openingProducts.facets.ALL' : `editor.openingProducts.slideModes.${m}`)}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          )}
          {loading && (
            <p role="status" className="text-sm text-ink-500">
              {t('common.loading')}
            </p>
          )}
          {(listing.isError || batch.isError) && <Alert tone="danger">{t('common.error')}</Alert>}
          {fitting.length > 0 && <div className="grid grid-cols-2 gap-3">{fitting.map(card)}</div>}
          {batch.data && facet !== 'ALL' && fitting.length + resizing.length + blocked.length === 0 && (
            <p className="text-sm text-ink-500">{t('editor.openingProducts.facets.none')}</p>
          )}
          {batch.data && fitting.length === 0 && !(facet !== 'ALL' && resizing.length + blocked.length === 0) && (
            <p className="text-sm text-ink-500">
              {t('editor.openingProducts.noneFit')}
              {resizing.length > 0 && <> {t('editor.openingProducts.resizeNote')}</>}
            </p>
          )}
          {resizing.length > 0 && (
            <>
              <p className="text-xs text-ink-500">{t('editor.openingProducts.othersResize')}</p>
              <div className="grid grid-cols-2 gap-3">{resizing.map(card)}</div>
            </>
          )}
          {blocked.length > 0 && (
            <>
              <p className="text-xs text-ink-500">{t('editor.openingProducts.blocked')}</p>
              <div className="grid grid-cols-2 gap-3">{blocked.map(card)}</div>
            </>
          )}
          {listing.hasNextPage && (
            <Button size="sm" variant="secondary" block loading={listing.isFetchingNextPage} onClick={() => void listing.fetchNextPage()}>
              {t('editor.openingProducts.loadMore', { shown: cards.length, total })}
            </Button>
          )}
          {listing.data && cards.length === 0 && (
            <p className="text-sm text-ink-500">{t('editor.openingProducts.empty')}</p>
          )}
        </div>
      )}
    </div>
  );
}
