import { X } from 'lucide-react';
import { useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { fetchProductsBatch } from './editor.api';
import { capturedLabel } from './capturedEdits';
import { useEditorStore } from './editor.store';
import { carrierLookupVersion, getCarrierLookup, subscribeCarrierLookup } from './match/carrierPlacement';

/**
 * M9-1f part 2: "Yerleştirilecekler", the generic pending-placements tray. A chip is a product picked elsewhere (the capture review now,
 * home capture and the B1 carriers later) that still needs a spot in this design. "Yerleştir" runs the editor's own placement (a SURFACE
 * product opens the host pick: choose the furniture, then place; the chip goes when the item is placed, not when the pick opens). "Kaldır"
 * drops the chip without placing. The chips are real buttons (keyboard and screen reader), at least 44 px, and the status line is a live
 * region.
 */
export function PendingPlacementsTray({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const entries = useEditorStore((s) => s.pendingPlacements);
  const products = useEditorStore((s) => s.products);
  const skipped = useEditorStore((s) => s.pendingSkipped);
  const picking = useEditorStore((s) => s.surfacePick !== null);
  const room = useEditorStore((s) => s.room);
  // The carrier word of a keyed chip comes from the proposal on show: read it so the note appears when the proposal arrives.
  useSyncExternalStore(subscribeCarrierLookup, carrierLookupVersion);
  // The last refusal of a chip, shown on that chip as text (never colour alone).
  const [errors, setErrors] = useState<Record<string, string>>({});
  const region = useRef<HTMLDivElement>(null);
  if ((entries.length === 0 && skipped === 0) || picking) return null;

  const fail = (id: string, text: string) => setErrors((current) => ({ ...current, [id]: text }));
  const clear = (id: string) => setErrors(({ [id]: _gone, ...rest }) => rest);
  const place = async (id: string) => {
    const entry = useEditorStore.getState().pendingPlacements.find((e) => e.id === id);
    if (!entry) return;
    // A chip restored from storage may not have its product yet: fetch it (a failed fetch is a visible error, not silence).
    if (!useEditorStore.getState().products[entry.productId]) {
      try {
        const [found] = await fetchProductsBatch([entry.productId]);
        if (found) useEditorStore.getState().addProducts([found]);
      } catch {
        return fail(id, t('editor.pending.failed'));
      }
    }
    const index = useEditorStore.getState().pendingPlacements.findIndex((e) => e.id === id);
    const result = useEditorStore.getState().placePendingPlacement(id);
    if (result.ok) {
      clear(id);
      // A placed chip leaves the tray with its focus (B1 makes this a loop of up to 16 chips): carry on with the chip that took its place.
      if (result.state === 'placed') focusAfter(index);
      return;
    }
    if (result.reason === 'editor.surface.noHost') fail(id, t('editor.pending.needHost'));
    else if (result.reason.startsWith('editor.')) {
      // M9-1f B1: a carrier note names the scanned object ("masa", "kanepe") the chip's item rested on.
      const params = result.params;
      const carrier = params ? useEditorStore.getState().room?.capturedObjects.find((o) => o.id === params.carrierId) : undefined;
      fail(id, params
        ? t(result.reason, { carrier: carrier ? capturedLabel(carrier, i18n.language).toLocaleLowerCase(i18n.language) : t('editor.pending.carrierFallback') })
        : t(result.reason));
    } else fail(id, t('editor.pending.failed'));
  };
  // The chip that had the focus is gone: land on the chip that took its place (the last one when it was last); an emptied tray hands the focus to the editor.
  const focusAfter = (index: number) =>
    queueMicrotask(() => {
      const buttons = region.current?.querySelectorAll<HTMLElement>('[data-pending-place]');
      if (buttons?.length) buttons[Math.min(index, buttons.length - 1)]?.focus();
      else if (useEditorStore.getState().pendingPlacements.length === 0) document.querySelector<HTMLElement>('[data-testid="editor"]')?.focus();
    });
  const remove = (id: string) => {
    const index = useEditorStore.getState().pendingPlacements.findIndex((e) => e.id === id);
    useEditorStore.getState().removePendingPlacement(id);
    clear(id);
    focusAfter(index);
  };
  // What tells keyed chips of one product apart: the scanned piece the item rested on ("kanepe üzerinde") and the ordinal among them ("2/6").
  const noteOf = (entry: (typeof entries)[number]): string => {
    if (!entry.key) return '';
    const lookup = getCarrierLookup()(entry.key);
    const parts: string[] = [];
    if (lookup && lookup !== 'pending') {
      const piece = room?.capturedObjects.find((o) => o.id === lookup.carrierId);
      parts.push(t('editor.pending.chipOn', { carrier: piece ? capturedLabel(piece, i18n.language).toLocaleLowerCase(i18n.language) : t('editor.pending.carrierFallback') }));
    }
    const same = entries.filter((e) => e.key && e.productId === entry.productId);
    if (same.length > 1) parts.push(`${same.indexOf(entry) + 1}/${same.length}`);
    return parts.join(', ');
  };

  return (
    <div
      ref={region}
      role="region"
      aria-label={t('editor.pending.title')}
      data-testid="pending-tray"
      className={cn('pointer-events-auto flex max-w-full flex-col gap-1.5 rounded-2xl bg-white/95 p-2 text-ink-950 shadow-lg', className)}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-xs font-semibold">{t('editor.pending.title')}</h2>
        {skipped > 0 && (
          <button
            type="button"
            className="min-h-11 min-w-11 rounded-lg px-2 text-xs underline focus-visible:outline focus-visible:outline-2"
            onClick={() => useEditorStore.getState().setPendingSkipped(0)}
          >
            {t('editor.pending.dismissSkipped')}
          </button>
        )}
      </div>
      <ul role="list" className="flex items-start gap-2 overflow-x-auto pb-1" data-testid="pending-chips">
        {entries.map((entry) => {
          const name = products[entry.productId]?.name ?? t('editor.pending.unknown');
          const error = errors[entry.id];
          const note = noteOf(entry);
          return (
            <li key={entry.id} data-key={entry.key} data-entry-id={entry.id} className="flex shrink-0 flex-col rounded-2xl border border-ink-200 bg-white">
              <div className="flex items-center">
                <button
                  type="button"
                  data-pending-place
                  data-testid={`pending-place-${entry.productId}`}
                  className="flex min-h-11 items-center gap-2 rounded-l-full px-3 text-sm focus-visible:outline focus-visible:outline-2"
                  aria-label={note ? t('editor.pending.placeLabelNote', { name, note }) : t('editor.pending.placeLabel', { name })}
                  aria-describedby={error ? `pending-error-${entry.id}` : undefined}
                  onClick={() => void place(entry.id)}
                >
                  <span className="max-w-[9rem] truncate" title={name}>{name}</span>
                  {note && <span className="max-w-[9rem] truncate text-xs text-ink-700" data-testid={`pending-note-${entry.id}`}>{note}</span>}
                  <span className="font-semibold">{t('editor.pending.place')}</span>
                </button>
                <button
                  type="button"
                  data-testid={`pending-remove-${entry.productId}`}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-r-full focus-visible:outline focus-visible:outline-2"
                  aria-label={note ? t('editor.pending.removeLabelNote', { name, note }) : t('editor.pending.removeLabel', { name })}
                  title={t('editor.pending.remove')}
                  onClick={() => remove(entry.id)}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
              {error && (
                <p id={`pending-error-${entry.id}`} role="status" data-testid={`pending-error-${entry.id}`} className="max-w-[14rem] px-3 pb-2 text-xs">
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p role="status" aria-live="polite" data-testid="pending-status" className={cn('px-1 text-xs', skipped === 0 && 'sr-only')}>
        {skipped > 0 ? t('editor.pending.skipped', { count: skipped }) : t('editor.pending.count', { count: entries.length })}
      </p>
    </div>
  );
}
