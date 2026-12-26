import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { handleHomeChanged, homeKey, invalidateAfterHomeRename, updateHomePlanSettings, type HomeDetail } from './homes.api';
import { PlanExportAck } from './PlanExportAck';
import { fitSuggestion, painted, SheetFields, useDialogFocus, useTitleBlock } from './planSheetForm';
import { CeilingPlanError, type CeilingPlanRooms, type PlanFurnitureInput } from '@keyif/scene-engine';
import {
  buildDxfFiles,
  buildPlanSheets,
  defaultZeroLevel,
  downloadBytesFile,
  downloadTextFiles,
  OUTER_WALL_MAX_M,
  OUTER_WALL_MIN_M,
  usePlanExportAck,
  type SheetData,
  type SheetKind,
  type SheetPaper,
  type SheetScale,
} from './planExport';

interface Props {
  home: HomeDetail;
  /** The level marked ±0,00; null = the default (entrance level). Shared with the area table on the page. */
  zeroLevelId: string | null;
  onZeroLevelChange: (levelId: string | null) => void;
  onClose: () => void;
  /** PRO-V1-3: opened from a home design: its placed products, fetched fresh on each download and drawn with a legend. */
  loadFurniture?: () => Promise<PlanFurnitureInput>;
  /** PRO-V2-11: the rooms of the ceiling plan, fetched fresh on each download; without it (`VITE_CEILING_PLAN` off) there is no such sheet. */
  loadCeiling?: () => Promise<CeilingPlanRooms>;
  /** PRO-V1-4: the title block's "Proje" prefill (the design set's name); falls back to the linked client project's name, then the home's name. */
  projectName?: string;
}

const SHEET_LABEL: Readonly<Record<SheetKind, string>> = { furniture: 'homes.export.sheetFurniture', survey: 'homes.export.sheetSurvey', ceiling: 'homes.export.sheetCeiling' };

/** The dialog's title and hint for each sheet; the survey needs no hint. */
const SHEET_TEXT: Readonly<Record<SheetKind, { title: string; hint?: string }>> = {
  furniture: { title: 'homeDesigns.furniturePlan.title', hint: 'homeDesigns.furniturePlan.hint' },
  survey: { title: 'homes.export.title' },
  ceiling: { title: 'homes.export.ceilingTitle', hint: 'homes.export.ceilingHint' },
};

const cmText = (m: number | null | undefined): string => (m == null ? '' : String(Math.round(m * 1000) / 10));

/** P3-8c-1: the export dialog: levels, ±0,00, outer wall thickness, the acknowledgement and the DXF download. */
export function PlanExportDialog({ home, zeroLevelId, onZeroLevelChange, onClose, loadFurniture, loadCeiling, projectName }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const acknowledged = usePlanExportAck();
  const levels = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const [choice, setChoice] = useState<'all' | string>('all');
  const [thickness, setThickness] = useState(cmText(home.outerWallThickness));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [warning, setWarning] = useState(false);
  // PRO-V1-4: the PDF sheet. DXF stays the default, so the dialog opens as before.
  const [format, setFormat] = useState<'dxf' | 'pdf'>('dxf');
  const [kind, setKind] = useState<SheetKind>(loadFurniture ? 'furniture' : 'survey');
  const [paper, setPaper] = useState<SheetPaper>('A3');
  const [scale, setScale] = useState<SheetScale>(50);
  const [notFit, setNotFit] = useState<{ level: string; part: 'plan' | 'blocks'; need: { w: number; h: number }; have: { w: number; h: number } } | null>(null);
  const pdf = format === 'pdf';
  const kinds: SheetKind[] = [...(loadFurniture ? ['furniture' as const] : []), 'survey', ...(loadCeiling ? ['ceiling' as const] : [])];
  // With the ceiling plan the sheet is chosen for the DXF too; without it a design's DXF is always the furniture plan.
  const chooseKind = loadCeiling !== undefined || (pdf && kinds.length > 1);
  const sheet: SheetKind = chooseKind ? kind : kinds[0]!;
  // Without the ceiling plan the dialog keeps the title it opened with.
  const texts = SHEET_TEXT[loadCeiling ? sheet : kinds[0]!];
  const title = useTitleBlock({
    enabled: pdf,
    project: projectName ?? home.project?.name ?? home.name,
    projectId: home.project?.id ?? undefined,
  });
  const { dialogRef, headingRef } = useDialogFocus(onClose);
  const effectiveZero = zeroLevelId ?? defaultZeroLevel(home) ?? '';

  const download = async () => {
    setError(undefined);
    setWarning(false);
    const trimmed = thickness.trim().replace(',', '.');
    let metres: number | null = null;
    if (trimmed !== '') {
      const raw = Number(trimmed);
      if (!Number.isFinite(raw) || raw / 100 < OUTER_WALL_MIN_M - 1e-9 || raw / 100 > OUTER_WALL_MAX_M + 1e-9) {
        setError('thickness');
        return;
      }
      metres = Math.round(raw * 10) / 1000;
    }
    setNotFit(null);
    setBusy(true);
    try {
      // Every file is built before anything is written or downloaded, so the clicks below follow each other without work in between.
      const ids = choice === 'all' ? levels.map((l) => l.id) : [choice];
      const data: SheetData = {};
      if (sheet === 'furniture' && loadFurniture) data.furniture = await loadFurniture();
      if (sheet === 'ceiling' && loadCeiling) {
        try {
          data.ceiling = await loadCeiling();
        } catch {
          setError('ceilingLoad');
          return;
        }
        // The borders and labels of many ceiling areas can take seconds, and the page stands still meanwhile: first show that it is busy.
        await painted();
      }
      let save: () => Promise<void>;
      if (pdf) {
        const built = buildPlanSheets(home, ids, zeroLevelId, metres, {
          kind: sheet, paper, scale, date: new Date(),
          ...title.values,
        }, data);
        if (!built.ok) { setNotFit(built); return; }
        // The writer, pdf-lib, fontkit and the font load only here.
        const { loadPlanFont, planSheetsToPdf } = await import('./planPdf');
        const bytes = await planSheetsToPdf(built.sheets, await loadPlanFont(), { title: built.title, date: new Date() });
        save = async () => downloadBytesFile(built.name, bytes, 'application/pdf');
      } else {
        const files = buildDxfFiles(home, ids, zeroLevelId, metres, data);
        save = () => downloadTextFiles(files, 'application/dxf');
      }
      const stored = home.outerWallThickness ?? null;
      if (metres !== stored) {
        try {
          await updateHomePlanSettings(home.id, { outerWallThickness: metres }, home.updatedAt);
          await invalidateAfterHomeRename(queryClient);
        } catch (e) {
          // The home changed elsewhere: reload it and download nothing. Any other failure only costs the saved thickness.
          if (handleHomeChanged(queryClient, home.id, e)) { setError('changed'); return; }
          setWarning(true);
        }
      }
      await save();
    } catch (e) {
      // The rooms of the answer are not those of this home: the home changed after it was read.
      if (e instanceof CeilingPlanError && e.code === 'CHANGED') {
        void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
        setError('changed');
      } else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const errorText = (): string => {
    if (error === 'changed') return t('homes.changed');
    if (error === 'ceilingLoad') return t('homes.export.ceilingLoadFailed');
    if (error instanceof CeilingPlanError) {
      if (error.code === 'FORMAT') return t('homes.export.ceilingLoadFailed');
      return t(error.code === 'DRAW' ? 'homes.export.ceilingDrawFailed' : 'homes.export.ceilingRoomInvalid', { room: error.roomName?.trim() || t('homes.kind.ROOM') });
    }
    return toErrorText(t, error);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="plan-export-title"
      ref={dialogRef}
    >
      <Card className="max-h-full w-full max-w-md overflow-y-auto rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="plan-export-title" ref={headingRef} tabIndex={-1} className="text-[17px] font-semibold outline-none">{t(texts.title)}</h2>
        {texts.hint && <p id="plan-export-hint" className="mt-1 text-sm text-ink-500">{t(texts.hint)}</p>}
        <div className="mt-4 space-y-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.levels')}</span>
            <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={choice} onChange={(event) => { setChoice(event.target.value); setNotFit(null); }}>
              <option value="all">{t('homes.export.allLevels')}</option>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.zeroLevel')}</span>
            <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={effectiveZero} onChange={(event) => onZeroLevelChange(event.target.value)}>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <Field
            label={t('homes.export.outerWall')}
            hint={t('homes.export.outerWallHint', { min: OUTER_WALL_MIN_M * 100, max: OUTER_WALL_MAX_M * 100 })}
            inputMode="decimal"
            value={thickness}
            onChange={(event) => { setThickness(event.target.value); setNotFit(null); }}
            error={error === 'thickness' ? t('homes.export.outerWallInvalid', { min: OUTER_WALL_MIN_M * 100, max: OUTER_WALL_MAX_M * 100 }) : undefined}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.format')}</span>
            <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={format} onChange={(event) => { setFormat(event.target.value as 'dxf' | 'pdf'); setNotFit(null); }}>
              <option value="dxf">{t('homes.export.formatDxf')}</option>
              <option value="pdf">{t('homes.export.formatPdf')}</option>
            </select>
          </label>
          {chooseKind && (
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{t('homes.export.sheetKind')}</span>
              <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={kind} aria-describedby={loadCeiling && texts.hint ? 'plan-export-hint' : undefined} onChange={(event) => { setKind(event.target.value as SheetKind); setNotFit(null); }}>
                {kinds.map((k) => <option key={k} value={k}>{t(SHEET_LABEL[k])}</option>)}
              </select>
            </label>
          )}
          {pdf && (
            <SheetFields
              paper={paper}
              scale={scale}
              scales={[{ value: 50 }, { value: 100 }]}
              onPaper={(value) => { setPaper(value); setNotFit(null); }}
              onScale={(value) => { setScale(value); setNotFit(null); }}
              title={title}
            />
          )}
          <PlanExportAck />
        </div>
        {notFit && (
          <Alert tone="danger" className="mt-3">
            {notFit.part === 'blocks' ? t('homes.export.doesNotFitBlocks', { level: notFit.level }) : t('homes.export.doesNotFit', {
              level: notFit.level,
              needW: Math.ceil(notFit.need.w), needH: Math.ceil(notFit.need.h),
              haveW: Math.floor(notFit.have.w), haveH: Math.floor(notFit.have.h),
            })}{' '}
            {t(`homes.export.${fitSuggestion(paper, scale)}`)}
          </Alert>
        )}
        {warning && <Alert tone="warning" className="mt-3">{t('homes.export.saveFailed')}</Alert>}
        {Boolean(error) && error !== 'thickness' && <Alert tone="danger" className="mt-3">{errorText()}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          <Button size="sm" loading={busy} disabled={!acknowledged} onClick={() => void download()}>{pdf ? t('homes.export.pdf') : t('homes.export.dxf')}</Button>
        </div>
      </Card>
    </div>
  );
}
