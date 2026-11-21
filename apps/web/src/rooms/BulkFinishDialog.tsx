import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/Button';
import { canApply, keptParts, keptTotal, opHasZones, roomState } from './bulkFinishOps';
import type { HomeDesignApplyOp, HomeDesignApplyPreviewRoom } from './homeDesigns.api';

export interface BulkDialogRoom {
  roomId: string;
  name: string;
}

/** The dry run behind the dialog: loading, failed (text) or the per-room answer. */
export type BulkPreview = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; rooms: HomeDesignApplyPreviewRoom[] };

/**
 * P3-7 S6: the in-page confirmation of a bulk finish (never `window.confirm`): which finish goes on which rooms, the rooms that get a new
 * design, and the note that zone floors keep their own finish. Escape and "Vazgeç" close it; nothing is written until "Uygula".
 */
export function BulkFinishDialog({ op, materialName, rooms, preview, pending, onConfirm, onCancel }: { op: HomeDesignApplyOp; materialName: string; rooms: BulkDialogRoom[]; preview: BulkPreview; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !pending) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div data-testid="bulk-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="max-h-[90vh] w-full max-w-[480px] space-y-3 overflow-y-auto rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl">
        <h2 id={`${id}-title`} className="text-[17px] font-semibold text-ink-950">{t('homeDesigns.bulk.dialogTitle', { count: rooms.length })}</h2>
        <p className="text-sm text-ink-700">{t(`homeDesigns.bulk.summary.${op}`, { material: materialName })}</p>
        {preview.status === 'loading' && <p data-testid="bulk-dialog-loading" className="text-xs text-ink-500">{t('homeDesigns.bulk.preview.loading')}</p>}
        {preview.status === 'error' && <p data-testid="bulk-dialog-preview-error" role="alert" className="text-xs text-red-700">{preview.message}</p>}
        <ul className="space-y-1.5">
          {rooms.map((room) => {
            const row = preview.status === 'ready' ? preview.rooms.find((r) => r.roomId === room.roomId) : undefined;
            const state = row ? roomState(row) : null;
            const parts = row ? keptParts(t, row.kept) : [];
            return (
              <li key={room.roomId} data-testid={`bulk-dialog-room-${room.roomId}`} data-state={state ?? 'pending'} className="rounded-lg border border-ink-200 px-3 py-2 text-sm">
                <span className="font-medium">{room.name}</span>
                {row && state === 'blocked' && (
                  <span data-testid={`bulk-dialog-blocked-${room.roomId}`} className="block text-xs text-red-700">
                    {t('homeDesigns.bulk.preview.blocked', { reason: t(`apiErrors.${row.block!.code}`, { defaultValue: '' }) || t('homeDesigns.bulk.blockedReason') })}
                  </span>
                )}
                {row && state === 'same' && <span data-testid={`bulk-dialog-same-${room.roomId}`} className="block text-xs text-ink-500">{t('homeDesigns.bulk.preview.same')}</span>}
                {row && state === 'changes' && <span data-testid={`bulk-dialog-changes-${room.roomId}`} className="block text-xs text-emerald-700">{t('homeDesigns.bulk.preview.changes')}</span>}
                {row && state !== 'blocked' && keptTotal(row.kept) > 0 && (
                  <span data-testid={`bulk-dialog-kept-${room.roomId}`} className="block text-xs text-ink-500">{t('homeDesigns.bulk.preview.kept', { parts: parts.join(', ') })}</span>
                )}
                {row?.created && <span data-testid={`bulk-dialog-new-${room.roomId}`} className="block text-xs text-ink-500">{t('homeDesigns.bulk.newDesign')}</span>}
              </li>
            );
          })}
        </ul>
        {opHasZones(op) && <p data-testid="bulk-dialog-zones-note" className="text-xs text-ink-500">{t(`homeDesigns.bulk.zonesNote.${op}`)}</p>}
        <p className="text-xs text-ink-500">{t('homeDesigns.bulk.undoNote')}</p>
        <div className="flex justify-end gap-2.5">
          <Button ref={cancel} variant="secondary" data-testid="bulk-cancel" onClick={onCancel} disabled={pending}>{t('homeDesigns.cancel')}</Button>
          <Button data-testid="bulk-confirm" loading={pending} disabled={preview.status !== 'ready' || !canApply(preview.rooms)} onClick={onConfirm}>{t('homeDesigns.bulk.confirm')}</Button>
        </div>
      </div>
    </div>
  );
}
