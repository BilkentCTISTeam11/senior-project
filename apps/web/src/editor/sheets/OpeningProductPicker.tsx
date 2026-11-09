import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { effectiveFit, type OpeningFit, type OpeningFitContext } from '@keyif/scene-engine';
import { type RoomOpening } from '@keyif/scene-schema';
import { formatPrice, useInfiniteProducts } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { type EditorProduct, fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { resolveOpeningProduct } from '../openings';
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
} as const;

const cm = (metres: number) => Math.round(metres * 100);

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
}: {
  opening: FitOpening;
  /** The wall, ceiling and neighbours the resize patch is checked against. */
  context: OpeningFitContext;
  /** Fits the product (with the patch the fit built; null when nothing changes) or, with a null patch for the current product, removes it. Resolves false (after showing why) when it cannot. */
  apply: (product: EditorProduct | null, patch: OpeningProductPatch | null) => Promise<boolean>;
  /** Designs of this room other than the open one: their rails and curtains follow the resize too. */
  otherDesigns?: number;
}) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  // 58-C: "Ürünle değiştir" on the shell toolbar opens the sheet with this picker already expanded.
  const [open, setOpen] = useState(() => useEditorStore.getState().openingPickerFor === opening.id);
  useEffect(() => {
    if (useEditorStore.getState().openingPickerFor === opening.id) useEditorStore.setState({ openingPickerFor: null });
  }, [opening.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const current = scene ? resolveOpeningProduct(scene, opening, products) : null;

  const { listing, cards, batch, fitting, resizing, blocked } = useOpeningCandidates(opening, context, open);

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

  const card = (row: Classified) => {
    const { product, fit } = row;
    const size = nominalSize(product);
    const disabled = busy !== null || fit.blocked !== null;
    const sliding = product.opening?.operation === 'SLIDING';
    return (
      <button
        key={product.id}
        type="button"
        aria-pressed={current?.product.id === product.id}
        disabled={disabled}
        onClick={(event) => void pick(row, event.detail > 0)}
        className={cn(
          'min-w-0 overflow-hidden rounded-xl bg-white text-left ring-2 disabled:opacity-60',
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
            {/* Only when the pick really changes the sill as the user reads it, in whole centimetres (a balcony door on a raised-sill opening, a window whose spec sill - the denizlik - differs
                from the opening's); an unchanged sill says nothing. CV2-16g2a: windows too, so the user reads "Denizlik yüksekliği 90 cm olacak" before picking. */}
            {!fit.blocked && fit.patch && cm(fit.patch.sillHeight) !== cm(opening.sillHeight) && (
              <span className="block text-ink-500">
                {t(opening.type === 'WINDOW' ? 'editor.openingProducts.sillSetWindow' : 'editor.openingProducts.sillSet', { cm: cm(fit.patch.sillHeight) })}
              </span>
            )}
          </p>
          <p className="mt-1 text-[13px] font-semibold">{formatPrice(product.price, product.currency)}</p>
        </div>
      </button>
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
      <Button size="sm" variant="secondary" block aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t('editor.openingProducts.replace')}
      </Button>
      {open && (
        <div className="mt-3 space-y-3">
          {otherDesigns > 0 && (
            <p className="text-xs text-ink-500">{t('editor.openingProducts.otherDesigns', { count: otherDesigns })}</p>
          )}
          {loading && (
            <p role="status" className="text-sm text-ink-500">
              {t('common.loading')}
            </p>
          )}
          {(listing.isError || batch.isError) && <Alert tone="danger">{t('common.error')}</Alert>}
          {fitting.length > 0 && <div className="grid grid-cols-2 gap-3">{fitting.map(card)}</div>}
          {batch.data && fitting.length === 0 && (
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
