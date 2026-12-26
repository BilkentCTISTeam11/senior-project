import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { homeRetry, useHome } from '../../rooms/homes.api';
import { PlanExportAck } from '../../rooms/PlanExportAck';
import { downloadBytesFile, downloadTextFile, usePlanExportAck, type SheetPaper, type SheetScale } from '../../rooms/planExport';
import { fitSuggestion, painted, SheetFields, useDialogFocus, useTitleBlock } from '../../rooms/planSheetForm';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { unfoldingDxf, unfoldingInputOf, unfoldingSheet } from '../unfolding';
import { unfoldingBlockReason } from '../unfoldingGate';
import { useEditorHomeStairs } from '../useEditorHomeStairs';
import { isLoadFailure, retrying } from './importAgain';

const SELECT = 'h-12 w-full rounded-xl border border-ink-200 bg-white px-3';
// The writer, pdf-lib, fontkit and the font load only for a PDF.
const loadWriter = retrying(() => import('../../rooms/planPdf'));
type Refusal = Extract<ReturnType<typeof unfoldingSheet>, { ok: false }>;

/** PRO-V2-13 §7: exports the unfolding of one wall as DXF or as a PDF sheet. Opened from the "Kamera" menu, over the whole page. */
export function UnfoldingDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const acknowledged = usePlanExportAck();
  const walls = useEditorStore((s) => s.room?.floorPolygon.length ?? 0);
  const dirty = useEditorStore((s) => s.dirty);
  const interiorRun = useEditorStore((s) => s.scene?.kitchenRuns?.some((r) => 'structureId' in r.wall) ?? false);
  const [chosen, setWall] = useState(() => useEditorStore.getState().elevationWall);
  // The room can lose a wall while the dialog is open.
  const wall = Math.max(0, Math.min(chosen, walls - 1));
  const [format, setFormat] = useState<'dxf' | 'pdf'>('dxf');
  const [paper, setPaper] = useState<SheetPaper>('A3');
  const [scale, setScale] = useState<SheetScale>(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFit, setNotFit] = useState<Refusal | null>(null);
  const pdf = format === 'pdf';
  const room = useRoom(useEditorStore((s) => s.roomId) ?? undefined).data;
  const home = useHome(room?.homeId ?? undefined, true, { retry: homeRetry }).data;
  const stairs = useEditorHomeStairs();
  const roomName = room?.name ?? '';
  const title = useTitleBlock({ enabled: pdf, project: home?.name ?? roomName, projectId: home?.project?.id ?? undefined });
  const { dialogRef, headingRef } = useDialogFocus(onClose);
  const wallName = t('editor.wallN', { n: wall + 1 });

  /** Another choice: what was said about the last one no longer holds. */
  const choose = (change: () => void) => { change(); setNotFit(null); setError(null); };
  const download = async () => {
    setNotFit(null);
    setError(null);
    setBusy(true);
    try {
      // Many narrow parts can take seconds, and the page stands still meanwhile: first show that it is busy.
      await painted();
      // A proposal asked for earlier can come while the dialog is open.
      const blocked = unfoldingBlockReason();
      if (blocked) { setError(blocked); return; }
      const input = unfoldingInputOf(useEditorStore.getState(), roomName, stairs);
      if (!input) { setError('editor.unfolding.failed'); return; }
      if (!pdf) {
        const file = unfoldingDxf(input, wall);
        downloadTextFile(file.name, file.content, 'application/dxf');
        return;
      }
      const date = new Date(), built = unfoldingSheet(input, wall, { paper, scale, title: title.values, date });
      if (!built.ok) { setNotFit(built); return; }
      const writer = await loadWriter(), font = await writer.loadPlanFont().catch(() => null);
      if (!font) { setError('editor.unfolding.writerFailed'); return; }
      downloadBytesFile(built.name, await writer.planSheetsToPdf([built.sheet], font, { title: built.title, date }), 'application/pdf');
    } catch (error) {
      setError(isLoadFailure(error) ? 'editor.unfolding.writerFailed' : 'editor.unfolding.failed');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4 outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unfolding-title"
      aria-describedby="unfolding-hint"
      // A click beside the controls keeps the focus in the dialog, so that no key reaches the design behind it.
      tabIndex={-1}
      ref={dialogRef}
    >
      <Card className="max-h-full w-full max-w-md overflow-y-auto rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="unfolding-title" ref={headingRef} tabIndex={-1} className="text-[17px] font-semibold outline-none">{t('editor.unfolding.title')}</h2>
        <p id="unfolding-hint" className="mt-1 text-sm text-ink-500">{t('editor.unfolding.hint')}</p>
        <div className="mt-4 space-y-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('editor.unfolding.wall')}</span>
            <select className={SELECT} value={wall} onChange={(event) => choose(() => setWall(Number(event.target.value)))}>
              {Array.from({ length: walls }, (_, i) => <option key={i} value={i}>{t('editor.wallN', { n: i + 1 })}</option>)}
            </select>
          </label>
          {interiorRun && <p className="text-sm text-ink-500">{t('editor.unfolding.interiorRun')}</p>}
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.format')}</span>
            <select className={SELECT} value={format} onChange={(event) => choose(() => setFormat(event.target.value as 'dxf' | 'pdf'))}>
              <option value="dxf">{t('editor.unfolding.formatDxf')}</option>
              <option value="pdf">{t('editor.unfolding.formatPdf')}</option>
            </select>
          </label>
          {pdf && <SheetFields paper={paper} scale={scale} onPaper={(v) => choose(() => setPaper(v))} onScale={(v) => choose(() => setScale(v))} title={title} />}
          {dirty && <p className="text-sm text-ink-500">{t('editor.unfolding.unsaved')}</p>}
          <PlanExportAck />
        </div>
        {notFit && (
          <Alert tone="danger" className="mt-3">
            {notFit.part === 'blocks' ? t('editor.unfolding.doesNotFitBlocks', { wall: wallName }) : t('editor.unfolding.doesNotFit', {
              wall: wallName,
              needW: Math.ceil(notFit.need.w), needH: Math.ceil(notFit.need.h),
              haveW: Math.floor(notFit.have.w), haveH: Math.floor(notFit.have.h),
            })}{' '}
            {/* A smaller scale seldom helps on A4: the legend and the notes keep their size. */}
            {t(`homes.export.${paper === 'A4' ? 'fitTryA3' : fitSuggestion(paper, scale)}`)}
          </Alert>
        )}
        {error && <Alert tone="danger" className="mt-3">{t(error)}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          <Button size="sm" loading={busy} disabled={!acknowledged} onClick={() => void download()}>{pdf ? t('homes.export.pdf') : t('homes.export.dxf')}</Button>
        </div>
      </Card>
    </div>,
    document.body,
  );
}
