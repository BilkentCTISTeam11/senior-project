import { Paintbrush, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { toErrorText } from '../lib/errorText';
import { BULK_OPS, buildApplyBody, buildUndoBody, bulkErrorText, keptParts, productMaterial, sumKept, undoPossible, type BulkErrorText, type BulkTarget } from './bulkFinishOps';
import { BulkFinishDialog, type BulkPreview } from './BulkFinishDialog';
import { BulkFinishPicker } from './BulkFinishPicker';
import { useApplyHomeDesign, useApplyPreview, type HomeDesignApplyOp, type HomeDesignApplyResult, type HomeDesignMember } from './homeDesigns.api';
import { showToast } from '../components/ui/Toast';

/**
 * P3-7 S6: "Toplu kaplama" on the set page — one floor, wall, ceiling or baseboard finish on the rooms of the current scope at once.
 * Pick the op and a catalogue material, review the rooms in the dialog, apply (one request, all or nothing); the bar that follows offers
 * "Geri al", the inverse op against the versions the apply produced; it is disabled as soon as one of those designs has another version.
 * Cross-tab case (out of scope here): an editor tab open on one of the targets must flush its save first, else its next autosave is a 409.
 */
export function BulkFinish({ setId, target, rooms, members, roomName }: { setId: string; target: BulkTarget; rooms: { roomId: string; name: string }[]; members: readonly HomeDesignMember[]; roomName: (roomId: string) => string }) {
  const { t } = useTranslation();
  const apply = useApplyHomeDesign(setId);
  const [open, setOpen] = useState(false);
  const [op, setOp] = useState<HomeDesignApplyOp>('SET_FLOOR');
  const [material, setMaterial] = useState<{ id: string; name: string } | null>(null);
  // The dialog remembers the rooms it listed: if the scope changes underneath, it is simply not shown (a stale list is never confirmed).
  const [dialogFor, setDialogFor] = useState<string | null>(null);
  const [error, setError] = useState<BulkErrorText | null>(null);
  const [done, setDone] = useState<HomeDesignApplyResult | null>(null);
  const [undoing, setUndoing] = useState(false);

  const scopeKey = rooms.map((r) => r.roomId).join(',');
  const dialog = dialogFor === scopeKey;
  const setDialog = (on: boolean) => setDialogFor(on ? scopeKey : null);

  // The dry run runs when the dialog opens (same body as the apply, `dryRun: true`): nothing is written, no lock beyond reads.
  const previewBody = dialog && material ? buildApplyBody(op, productMaterial(op, material.id), target, members) : null;
  const previewQuery = useApplyPreview(setId, previewBody);
  const preview: BulkPreview = previewQuery.isError
    ? { status: 'error', message: bulkErrorText(t, previewQuery.error, roomName, (err) => toErrorText(t, err, 'homeDesigns')).message }
    : previewQuery.data?.preview
      ? { status: 'ready', rooms: previewQuery.data.preview }
      : { status: 'loading' };

  const fail = (e: unknown) => setError(bulkErrorText(t, e, roomName, (err) => toErrorText(t, err, 'homeDesigns')));

  const confirm = async () => {
    if (!material || apply.isPending) return;
    setError(null);
    try {
      const result = await apply.mutateAsync(buildApplyBody(op, productMaterial(op, material.id), target, members));
      setDialog(false);
      if (result.rooms.length === 0) showToast(t('homeDesigns.bulk.nothingChanged'));
      else setDone(result);
    } catch (e) {
      setDialog(false);
      fail(e);
    }
  };

  const undo = async () => {
    if (!done || undoing || !undoPossible(done, members)) return;
    setUndoing(true);
    setError(null);
    try {
      await apply.mutateAsync(buildUndoBody(done));
      setDone(null);
      showToast(t('homeDesigns.bulk.undone'));
    } catch (e) {
      fail(e);
    } finally {
      setUndoing(false);
    }
  };

  const chip = (active: boolean) => `inline-flex min-h-9 items-center rounded-full border px-3 text-sm font-medium ${active ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100'}`;
  const canReview = material !== null && rooms.length > 0;

  return (
    <section data-testid="bulk-finish" aria-labelledby="bulk-finish-title" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="bulk-finish-title" className="text-base font-semibold">{t('homeDesigns.bulk.title')}</h2>
        <Button size="sm" variant="secondary" data-testid="bulk-start" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Paintbrush className="size-4" aria-hidden />{t('homeDesigns.bulk.title')}
        </Button>
      </div>
      {open && (
        <div className="space-y-3">
          <p className="text-sm text-ink-500">{t('homeDesigns.bulk.hint', { count: rooms.length })}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('homeDesigns.bulk.opLabel')}>
            {BULK_OPS.map((value) => (
              <button key={value} type="button" data-testid={`bulk-op-${value}`} aria-pressed={op === value} className={chip(op === value)} onClick={() => { if (value !== op) { setOp(value); setMaterial(null); } }}>
                {t(`homeDesigns.bulk.ops.${value}`)}
              </button>
            ))}
          </div>
          <BulkFinishPicker op={op} selectedId={material?.id ?? null} onPick={setMaterial} />
          <div className="flex flex-wrap items-center gap-3">
            <Button data-testid="bulk-review" disabled={!canReview} onClick={() => { setError(null); setDialog(true); }}>{t('homeDesigns.bulk.review')}</Button>
            {material && <span className="text-sm text-ink-700">{t('homeDesigns.bulk.chosen', { name: material.name })}</span>}
          </div>
        </div>
      )}
      {error && (
        <div data-testid="bulk-error" role="alert">
          <Alert tone="danger">
            <p>{error.message}</p>
            {error.lines.length > 0 && <ul className="mt-1 list-disc pl-5">{error.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
          </Alert>
        </div>
      )}
      {dialog && material && (
        <BulkFinishDialog
          op={op}
          materialName={material.name}
          rooms={rooms.map((r) => ({ roomId: r.roomId, name: r.name }))}
          preview={preview}
          pending={apply.isPending}
          onConfirm={() => void confirm()}
          onCancel={() => setDialog(false)}
        />
      )}
      {done && (
        <div data-testid="bulk-toast" role="status" className="fixed inset-x-4 bottom-20 z-50 mx-auto flex max-w-[480px] items-center gap-3 rounded-xl bg-ink-950/90 px-4 py-3 text-sm text-ink-50 shadow-lg md:bottom-6">
          <span className="min-w-0 flex-1">
            {t('homeDesigns.bulk.applied')}
            {done.zonesKept > 0 && <span className="block text-xs text-ink-300">{t('homeDesigns.bulk.zonesKept', { parts: keptParts(t, sumKept(done.rooms)).join(', ') })}</span>}
          </span>
          <Button size="sm" variant="secondary" data-testid="bulk-undo" disabled={!undoPossible(done, members)} title={undoPossible(done, members) ? undefined : t('homeDesigns.bulk.undoBlocked')} loading={undoing} onClick={() => void undo()}>{t('homeDesigns.bulk.undo')}</Button>
          <button type="button" aria-label={t('homeDesigns.bulk.dismiss')} className="rounded p-1 hover:bg-ink-800" onClick={() => setDone(null)}><X className="size-4" aria-hidden /></button>
        </div>
      )}
    </section>
  );
}
