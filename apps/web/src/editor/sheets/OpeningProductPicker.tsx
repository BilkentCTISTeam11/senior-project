import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { productFitsOpening } from '@keyif/scene-engine';
import { type RoomOpening } from '@keyif/scene-schema';
import { formatPrice, useInfiniteProducts } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { type EditorProduct, fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { resolveOpeningProduct } from '../openings';

/** Catalog category per opening type (46a seeds them; `CATEGORY_NAME_EN` names them). */
const CATEGORY = { DOOR: 'kapi', WINDOW: 'pencere' } as const;

/**
 * Task 50-A, "Ürünle değiştir": the door/window products that fit this opening (frame-inclusive
 * size within `OPENING_PRODUCT_TOLERANCE`), then the ones that don't. Picking either sets the
 * opening's size to the product's, through `resize` (a room PATCH, like the size fields above),
 * and then fits the product into the scene finish.
 */
export function OpeningProductPicker({
  opening,
  resize,
}: {
  opening: Pick<RoomOpening, 'id' | 'width' | 'height'> & { type: 'DOOR' | 'WINDOW' };
  /** Resizes the opening to the product. Resolves false (after showing why) when it cannot. */
  resize: (size: { width: number; height: number }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const addProducts = useEditorStore((s) => s.addProducts);
  const setOpeningProduct = useEditorStore((s) => s.setOpeningProduct);
  const collapseSheetAfterPick = useEditorStore((s) => s.collapseSheetAfterPick);
  // 58-C: "Ürünle değiştir" on the shell toolbar opens the sheet with this picker already expanded.
  const [open, setOpen] = useState(() => useEditorStore.getState().openingPickerFor === opening.id);
  useEffect(() => {
    if (useEditorStore.getState().openingPickerFor === opening.id) useEditorStore.setState({ openingPickerFor: null });
  }, [opening.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const current = scene ? resolveOpeningProduct(scene, opening, products) : null;

  const listing = useInfiniteProducts({ category: CATEGORY[opening.type], kind: 'OBJECT', has3d: true, pageSize: 40 });
  const cards = listing.data?.pages.flatMap((page) => page.items) ?? [];
  const ids = cards.map((card) => card.id);
  const batch = useQuery({
    queryKey: ['editor-opening-products', ids],
    queryFn: () => fetchProductsBatch(ids),
    enabled: open && ids.length > 0,
    staleTime: 60_000,
  });
  const usable = (batch.data ?? []).filter(
    (p) => p.available && p.opening?.openingType === opening.type,
  );
  const fitting = usable.filter((p) => productFitsOpening(p, opening));
  const others = usable.filter((p) => !productFitsOpening(p, opening));

  const pick = async (product: EditorProduct, pointer: boolean) => {
    // N1: the sheet this pick started in; a sheet closed or switched during the resize is left alone.
    const sheet = useEditorStore.getState().sheet;
    setBusy(product.id);
    try {
      const sameSize =
        Math.abs(product.width - opening.width) < 1e-3 && Math.abs(product.height - opening.height) < 1e-3;
      if (!sameSize && !(await resize({ width: product.width, height: product.height }))) return;
      addProducts([product]);
      setOpeningProduct(opening.id, { productId: product.id });
      setOpen(false);
      // 60-B: a pointer pick lowers the phone sheet so the new door/window shows (keyboard picks do not, S6).
      if (pointer) collapseSheetAfterPick(sheet);
    } finally {
      setBusy(null);
    }
  };

  const card = (product: EditorProduct) => (
    <button
      key={product.id}
      type="button"
      aria-pressed={current?.product.id === product.id}
      disabled={busy !== null}
      onClick={(event) => void pick(product, event.detail > 0)}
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
          {Math.round(product.width * 100)} × {Math.round(product.height * 100)} cm
        </p>
        <p className="mt-1 text-[13px] font-semibold">{formatPrice(product.price, product.currency)}</p>
      </div>
    </button>
  );

  return (
    <div className="mt-3 border-t border-ink-200 pt-3">
      {current && (
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-[13px]">
            <span className="text-ink-500">{t('editor.openingProducts.current')}: </span>
            <span className="font-medium">{current.product.name}</span>
          </p>
          <Button size="sm" variant="ghost" onClick={() => setOpeningProduct(opening.id, null)}>
            {t('editor.openingProducts.remove')}
          </Button>
        </div>
      )}
      <Button size="sm" variant="secondary" block aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t('editor.openingProducts.replace')}
      </Button>
      {open && (
        <div className="mt-3 space-y-3">
          {(listing.isPending || (ids.length > 0 && batch.isPending)) && (
            <p role="status" className="text-sm text-ink-500">
              {t('common.loading')}
            </p>
          )}
          {(listing.isError || batch.isError) && <Alert tone="danger">{t('common.error')}</Alert>}
          {fitting.length > 0 && <div className="grid grid-cols-2 gap-3">{fitting.map(card)}</div>}
          {batch.data && fitting.length === 0 && (
            <p className="text-sm text-ink-500">{t('editor.openingProducts.noneFit')}</p>
          )}
          {others.length > 0 && (
            <>
              <p className="text-xs text-ink-500">{t('editor.openingProducts.othersResize')}</p>
              <div className="grid grid-cols-2 gap-3">{others.map(card)}</div>
            </>
          )}
          {listing.data && cards.length === 0 && (
            <p className="text-sm text-ink-500">{t('editor.openingProducts.empty')}</p>
          )}
        </div>
      )}
    </div>
  );
}
