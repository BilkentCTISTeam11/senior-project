import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { unfoldingWalls, type UnfoldingWall } from '@keyif/scene-engine';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { homeRetry, useHome } from '../../rooms/homes.api';
import { PlanExportAck } from '../../rooms/PlanExportAck';
import { downloadBytesFile, downloadTextFile, usePlanExportAck, type SheetPaper } from '../../rooms/planExport';
import { painted, SheetFields, useDialogFocus, useTitleBlock } from '../../rooms/planSheetForm';
import { useRoom } from '../editor.api';
import { selectEffectiveRoom, useEditorStore } from '../editor.store';
import { UNFOLDING_SCALES, unfoldingDxf, unfoldingInputOf, unfoldingSheet, type UnfoldingGroup, type UnfoldingScale } from '../unfolding';
import { unfoldingBlockReason } from '../unfoldingGate';
import { useEditorHomeStairs } from '../useEditorHomeStairs';
import { isLoadFailure, retrying } from './importAgain';

const SELECT = 'h-12 w-full rounded-xl border border-ink-200 bg-white px-3';
// The writer, pdf-lib, fontkit and the font load only for a PDF.
const loadWriter = retrying(() => import('../../rooms/planPdf'));
type Scale = 'auto' | UnfoldingScale;
/** What to try after a refusal. A smaller scale seldom helps on A4: the legend and the notes keep their size. */
const suggestion = (paper: SheetPaper, scale: Scale): string =>
  paper === 'A4' ? 'homes.export.fitTryA3' : scale === 20 ? 'editor.unfolding.fitTry50' : scale === 50 ? 'homes.export.fitTry100' : 'homes.export.fitTryDxf';
/** The value of a wall in the select. */
const keyOf = (wall: UnfoldingWall): string => (typeof wall === 'number' ? String(wall) : `${wall.side}:${wall.structureId}`);
/** The value of a group in the select: no wall has it. */
const groupKey = (group: UnfoldingGroup['group']): string => `group:${group}`;
const GROUP_LABEL = { cabinets: 'editor.unfolding.cabinetWalls', all: 'editor.unfolding.everyWall' } as const;
/** With the name of the wall that does not fit. */
type Refusal = Extract<ReturnType<typeof unfoldingSheet>, { ok: false }> & { name: string };

/** PRO-V2-13 §7, §14.7: exports the unfolding of one wall, or of several in one file, as DXF or as a PDF sheet. Opened from the "Kamera" menu, over the whole page. */
export function UnfoldingDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const acknowledged = usePlanExportAck();
  const drawnRoom = useEditorStore(selectEffectiveRoom);
  const scene = useEditorStore((s) => s.scene);
  const walls = useMemo(() => (drawnRoom && scene ? unfoldingWalls(drawnRoom, scene) : []), [drawnRoom, scene]);
  const dirty = useEditorStore((s) => s.dirty);
  const [chosen, setWall] = useState(() => keyOf(useEditorStore.getState().elevationWall));
  const groups = useMemo((): UnfoldingGroup[] => [
    { group: 'cabinets' as const, walls: walls.filter((w) => w.cabinets).map((w) => w.wall) }, { group: 'all' as const, walls: walls.map((w) => w.wall) },
  ].filter((g) => g.walls.length > 1), [walls]);
  // The room can lose a wall while the dialog is open, and with it a group.
  const group = groups.find((g) => groupKey(g.group) === chosen);
  const wall = walls.find((w) => keyOf(w.wall) === chosen) ?? walls[0];
  const [format, setFormat] = useState<'dxf' | 'pdf'>('dxf');
  const [paper, setPaper] = useState<SheetPaper>('A3');
  const [scale, setScale] = useState<Scale>('auto');
  const [made, setMade] = useState<{ scale: UnfoldingScale; pages: number } | null>(null);
  // The openings are only on the doors of modules, and only at 1/20.
  const modules = useEditorStore((s) => s.scene?.items?.some((i) => i.config) ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFit, setNotFit] = useState<Refusal | null>(null);
  const pdf = format === 'pdf';
  const room = useRoom(useEditorStore((s) => s.roomId) ?? undefined).data;
  const home = useHome(room?.homeId ?? undefined, true, { retry: homeRetry }).data;
  const stairs = useEditorHomeStairs();
  const roomName = room?.name ?? '';
  const title = useTitleBlock({
    enabled: pdf,
    project: home?.project?.name ?? home?.name ?? roomName,
    projectId: home?.project?.id ?? undefined,
  });
  const { dialogRef, headingRef } = useDialogFocus(onClose);
  const nameOf = (w: (typeof walls)[number]) => (w.side ? t('editor.kitchen.pick.face', { n: w.number, side: w.side }) : t('editor.wallN', { n: w.number }));

  const failed = group ? 'editor.unfolding.failedSeveral' : 'editor.unfolding.failed';
  /** Another choice: what was said about the last one no longer holds. */
  const choices = useRef(0);
  const choose = (change: () => void) => { choices.current += 1; change(); setNotFit(null); setError(null); setMade(null); };
  const download = async () => {
    setNotFit(null);
    setError(null);
    setMade(null);
    setBusy(true);
    // Whoever chooses something else meanwhile is not told about the earlier sheet.
    const asked = choices.current, still = () => choices.current === asked;
    try {
      // Many narrow parts can take seconds, and the page stands still meanwhile: first show that it is busy.
      await painted();
      // A proposal asked for earlier can come while the dialog is open.
      const blocked = unfoldingBlockReason();
      if (blocked) { setError(blocked); return; }
      const input = unfoldingInputOf(useEditorStore.getState(), roomName, stairs);
      if (!input || !wall) { setError(failed); return; }
      if (!pdf) {
        const file = unfoldingDxf(input, group ?? wall.wall);
        downloadTextFile(file.name, file.content, 'application/dxf');
        return;
      }
      const date = new Date(), built = unfoldingSheet(input, group ?? wall.wall, { paper, scale, title: title.values, date });
      if (!built.ok) { if (still()) setNotFit({ ...built, name: nameOf(walls.find((w) => keyOf(w.wall) === keyOf(built.wall))!) }); return; }
      const writer = await loadWriter(), font = await writer.loadPlanFont().catch(() => null);
      if (!font) { if (still()) setError('editor.unfolding.writerFailed'); return; }
      downloadBytesFile(built.name, await writer.planSheetsToPdf(built.sheets, font, { title: built.title, date }), 'application/pdf');
      if (still()) setMade({ scale: built.scale, pages: built.sheets.length });
    } catch (error) {
      if (still()) setError(isLoadFailure(error) ? 'editor.unfolding.writerFailed' : failed);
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
        <p id="unfolding-hint" className="mt-1 text-sm text-ink-500">{t(group ? 'editor.unfolding.hintSeveral' : 'editor.unfolding.hint')}</p>
        <div className="mt-4 space-y-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('editor.unfolding.wall')}</span>
            <select className={SELECT} value={group ? groupKey(group.group) : wall && keyOf(wall.wall)} onChange={(event) => choose(() => setWall(event.target.value))}>
              {groups.map((g) => <option key={g.group} value={groupKey(g.group)}>{t(GROUP_LABEL[g.group], { n: g.walls.length })}</option>)}
              {walls.map((w) => <option key={keyOf(w.wall)} value={keyOf(w.wall)}>{w.cabinets ? t('editor.unfolding.withCabinets', { wall: nameOf(w) }) : nameOf(w)}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.format')}</span>
            <select className={SELECT} value={format} onChange={(event) => choose(() => setFormat(event.target.value as 'dxf' | 'pdf'))}>
              <option value="dxf">{t('editor.unfolding.formatDxf')}</option>
              <option value="pdf">{t('editor.unfolding.formatPdf')}</option>
            </select>
          </label>
          {pdf && <SheetFields
            paper={paper} scale={scale}
            scales={[{ value: 'auto', label: t('editor.unfolding.scaleAuto') }, ...UNFOLDING_SCALES.map((value) => ({ value }))]}
            scaleNote={modules && (scale === 50 || scale === 100) ? t(group ? 'editor.unfolding.severalNoMarks' : 'editor.unfolding.scaleNoMarks') : undefined}
            onPaper={(v) => choose(() => setPaper(v))} onScale={(v) => choose(() => setScale(v))} title={title}
          />}
          {dirty && <p className="text-sm text-ink-500">{t('editor.unfolding.unsaved')}</p>}
          <PlanExportAck />
        </div>
        {notFit && (
          <Alert tone="danger" className="mt-3">
            {notFit.part === 'blocks' ? t('editor.unfolding.doesNotFitBlocks', { wall: notFit.name }) : t('editor.unfolding.doesNotFit', {
              wall: notFit.name,
              needW: Math.ceil(notFit.need.w), needH: Math.ceil(notFit.need.h),
              haveW: Math.floor(notFit.have.w), haveH: Math.floor(notFit.have.h),
            })}{' '}
            {t(suggestion(paper, scale))}
            {notFit.alone && ` ${t('editor.unfolding.mayFitAlone')}`}
          </Alert>
        )}
        {error && <Alert tone="danger" className="mt-3">{t(error)}</Alert>}
        <div role="status" className={made ? 'mt-3 text-sm text-ink-700' : undefined}>
          {/* Under a scale that is chosen by hand it is said already. */}
          {made && (group
            ? [t('editor.unfolding.pagesUsed', { count: made.pages, scale: made.scale }), ...(modules && scale === 'auto' && made.scale !== 20 ? [t('editor.unfolding.severalNoMarks')] : [])].join(' ')
            : t(modules && made.scale !== 20 ? 'editor.unfolding.scaleUsedNoMarks' : 'editor.unfolding.scaleUsed', { scale: made.scale }))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          <Button size="sm" loading={busy} disabled={!acknowledged} onClick={() => void download()}>{pdf ? t('homes.export.pdf') : t('homes.export.dxf')}</Button>
        </div>
      </Card>
    </div>,
    document.body,
  );
}
