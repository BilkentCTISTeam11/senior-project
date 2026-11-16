import { Layers, Plus, Repeat2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import { dimsOf, useEditorStore } from '../editor.store';
import { itemDims } from '@keyif/scene-engine';
import { CARRIER_BUTTON_ID, GUESTS_BUTTON_ID } from '../GuestToolbarButtons';
import { carriesAnything, guestsOf } from '../guests';
import { slotLabelKey } from '../beddingSlots';
import { Sheet } from './Sheet';

export const GUESTS_PANEL_ID = 'guests-panel';

/**
 * Task 66-A: "Üzerindekiler", the products that sit on the selected product. Non-modal (the canvas stays live). The host is
 * the selection (as `VariantSheet` does): when the selection stops being a host the store closes the sheet. A row's body
 * selects that guest and closes the sheet (so the guest's own toolbar, with "Taşıyıcı", shows); the row buttons replace
 * and remove without leaving the list; the last row adds a product on this host.
 */
export function GuestListSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const markId = useEditorStore((s) => s.guestMarkId);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const host = scene?.items.find((item) => item.id === selectedId);
  const hostProduct = host ? products[host.productId] : undefined;
  const guests = useMemo(() => (scene && host ? guestsOf(scene, host.id) : []), [scene, host]);
  const panel = useRef<HTMLDivElement>(null);

  // The list marks a row that was just added (scrolled into view, announced).
  useEffect(() => {
    if (!markId) return;
    panel.current?.querySelector<HTMLElement>(`[data-guest-id="${markId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [markId, guests.length]);

  // However it closes (X, Escape, a row pick, a canvas tap), the hover highlight goes, and focus returns to a toolbar
  // button of what is selected then: the host's "Üzerindekiler" or, after a row pick, the guest's "Taşıyıcı". The opener is
  // unmounted while a sheet is open, so the sheet cannot rely on the browser restoring focus.
  useEffect(
    () => () => {
      const state = useEditorStore.getState();
      state.setHoveredItem(null);
      if (state.sheet !== null) return; // another panel (the catalogue) took over, or StrictMode's probe unmount
      useEditorStore.setState({ guestMarkId: null });
      const selected = state.scene?.items.find((item) => item.id === state.selectedId);
      if (!selected) return;
      const id = selected.parentItemId ? CARRIER_BUTTON_ID : GUESTS_BUTTON_ID;
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus());
    },
    [],
  );

  if (!scene || !host || !hostProduct) return null;
  const canAdd = carriesAnything(hostProduct);

  const pick = (id: string) => {
    const state = useEditorStore.getState();
    state.select(id);
    state.openSheet(null);
  };
  const remove = (id: string) => {
    useEditorStore.getState().requestRemoveItem(id);
    // The pressed row is gone: keep keyboard focus inside the list.
    requestAnimationFrame(() => {
      const next = panel.current?.querySelector<HTMLElement>('[data-testid="guest-add"], [data-testid="guest-select"]');
      (next ?? panel.current)?.focus();
    });
  };

  return (
    <Sheet id={GUESTS_PANEL_ID} title={t('editor.guests.title')} onClose={onClose} focusTitle>
      <div ref={panel} tabIndex={-1} data-testid="guests-panel" data-host-id={host.id} className="flex flex-col gap-3 outline-none">
        <p className="text-sm text-ink-700">{t('editor.guests.onHost', { name: hostProduct.name })}</p>
        {guests.length === 0 && <p className="text-sm text-ink-500">{t('editor.guests.empty')}</p>}
        {guests.length > 0 && (
          <ul className="flex flex-col gap-2" aria-label={t('editor.guests.title')}>
            {guests.map((guest) => {
              const product = products[guest.productId];
              const name = product?.name ?? guest.id;
              const variant = guest.variantId ? product?.variants.find((v) => v.id === guest.variantId) : undefined;
              const price = product ? formatPrice(product.price + (variant?.priceDelta ?? 0), product.currency) : '';
              const fresh = guest.id === markId;
              // 66-E E6a: a layer-0 guest with drape and fold metadata (only present when the build declares draping) can be shown folded.
              const foldable = guest.anchor === 'SURFACE' && itemDims({ ...guest, fold: undefined }, dimsOf(products))?.fold !== undefined;
              const folded = guest.fold === true;
              // 66-E E6b: a bedding guest names its slot (pillow, fitted sheet, top cover, throw); only in a build that declares draping.
              const slotKey = slotLabelKey(product?.categorySlug);
              return (
                <li
                  key={guest.id}
                  data-testid="guest-row"
                  data-guest-id={guest.id}
                  data-new={fresh || undefined}
                  className={cn(
                    'flex items-center rounded-xl bg-white ring-1 transition-shadow',
                    fresh ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
                  )}
                  onMouseEnter={() => setHoveredItem(guest.id)}
                  onMouseLeave={() => setHoveredItem(null)}
                  onFocus={() => setHoveredItem(guest.id)}
                  onBlur={() => setHoveredItem(null)}
                >
                  <button
                    type="button"
                    data-testid="guest-select"
                    aria-label={t('editor.guests.select', { name })}
                    onClick={() => pick(guest.id)}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-l-xl px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-emerald-500"
                  >
                    <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-100">
                      {product?.thumbnailUrl && <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-semibold text-ink-950">{name}</span>
                      {slotKey && <span className="truncate text-xs text-ink-500" data-testid="guest-slot">{t(slotKey)}</span>}
                      {variant && <span className="truncate text-xs text-ink-500">{variant.name}</span>}
                      <span className="text-xs text-ink-700">{price}</span>
                      {fresh && <span className="sr-only">{t('editor.guests.justAdded')}</span>}
                    </span>
                  </button>
                  {foldable && (
                    <button
                      type="button"
                      data-testid="guest-fold"
                      aria-label={`${t('editor.bedding.foldToggle')}: ${name}`}
                      aria-pressed={folded}
                      title={t('editor.bedding.foldToggle')}
                      onClick={() => useEditorStore.getState().setBeddingFold(guest.id, !folded)}
                      className={cn(
                        'flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500',
                        folded ? 'bg-emerald-50 text-emerald-700' : 'text-ink-700',
                      )}
                    >
                      <Layers className="size-4" aria-hidden />
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="guest-replace"
                    aria-label={t('editor.guests.replaceRow', { name })}
                    title={t('editor.replace')}
                    onClick={() => useEditorStore.getState().startGuestReplace(guest.id)}
                    className="flex size-11 shrink-0 items-center justify-center rounded-md text-ink-700 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500"
                  >
                    <Repeat2 className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    data-testid="guest-remove"
                    aria-label={t('editor.guests.removeRow', { name })}
                    title={t('editor.delete')}
                    onClick={() => remove(guest.id)}
                    className="flex size-11 shrink-0 items-center justify-center rounded-md text-danger-600 hover:bg-danger-50 focus-visible:outline-2 focus-visible:outline-emerald-500"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p role="status" className="sr-only">
          {markId ? t('editor.guests.justAdded') : ''}
        </p>
        {canAdd && (
          <button
            type="button"
            data-testid="guest-add"
            onClick={() => useEditorStore.getState().startAddOnTop(host.id)}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-ink-300 px-3 text-sm font-medium text-ink-700 hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-emerald-500"
          >
            <Plus className="size-4" aria-hidden />
            {t('editor.guests.add')}
          </button>
        )}
      </div>
    </Sheet>
  );
}
