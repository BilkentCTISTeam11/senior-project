import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { api } from '../api/client';
import { useMe } from '../auth/auth.api';
import { professionalQueryKey, type OwnProfessionalProfile } from '../professional/professional.api';
import { useProject } from '../projects/projects.api';
import { handleHomeChanged, homeKey, invalidateAfterHomeRename, updateHomePlanSettings, type HomeDetail } from './homes.api';
import { PlanExportAck } from './PlanExportAck';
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
  /** PRO-V1-4: the title block's "Proje" prefill (the design set's name); the home's name when absent. */
  projectName?: string;
}

/** What to try after a refusal, from the current choice: a smaller scale, a larger paper, both, or the DXF when neither is left. */
const fitSuggestion = (paper: SheetPaper, scale: SheetScale): 'fitTryBoth' | 'fitTryA3' | 'fitTry100' | 'fitTryDxf' =>
  paper === 'A4' ? (scale === 50 ? 'fitTryBoth' : 'fitTryA3') : scale === 50 ? 'fitTry100' : 'fitTryDxf';

const SHEET_LABEL: Readonly<Record<SheetKind, string>> = { furniture: 'homes.export.sheetFurniture', survey: 'homes.export.sheetSurvey', ceiling: 'homes.export.sheetCeiling' };

/** The dialog's title and hint for each sheet; the survey needs no hint. */
const SHEET_TEXT: Readonly<Record<SheetKind, { title: string; hint?: string }>> = {
  furniture: { title: 'homeDesigns.furniturePlan.title', hint: 'homeDesigns.furniturePlan.hint' },
  survey: { title: 'homes.export.title' },
  ceiling: { title: 'homes.export.ceilingTitle', hint: 'homes.export.ceilingHint' },
};

/** Longest value of a title-block field the dialog accepts (the sheet also clips it to its cell). */
const TITLE_FIELD_MAX = 60;
type TitleField = 'project' | 'client' | 'drawnBy' | 'revision';
const TITLE_FIELDS: readonly TitleField[] = ['project', 'client', 'drawnBy', 'revision'];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const cmText = (m: number | null | undefined): string => (m == null ? '' : String(Math.round(m * 1000) / 10));

/** Until the browser has painted what React just rendered; a tab in the background gets no frames, so there it goes on by itself. */
const painted = () => new Promise<void>((done) => {
  const timer = setTimeout(done, 250);
  requestAnimationFrame(() => { clearTimeout(timer); setTimeout(done, 0); });
});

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
  const [edited, setEdited] = useState<Partial<Record<TitleField, string>>>({});
  const [notFit, setNotFit] = useState<{ level: string; part: 'plan' | 'blocks'; need: { w: number; h: number }; have: { w: number; h: number } } | null>(null);
  const pdf = format === 'pdf';
  const kinds: SheetKind[] = [...(loadFurniture ? ['furniture' as const] : []), 'survey', ...(loadCeiling ? ['ceiling' as const] : [])];
  // With the ceiling plan the sheet is chosen for the DXF too; without it a design's DXF is always the furniture plan.
  const chooseKind = loadCeiling !== undefined || (pdf && kinds.length > 1);
  const sheet: SheetKind = chooseKind ? kind : kinds[0]!;
  // Without the ceiling plan the dialog keeps the title it opened with.
  const texts = SHEET_TEXT[loadCeiling ? sheet : kinds[0]!];
  // Title-block prefills, fetched only once the PDF is chosen: the linked project's client, the office name or the user's name.
  const me = useMe(pdf);
  const professional = useQuery({
    queryKey: professionalQueryKey,
    queryFn: async () => (await api<{ profile: OwnProfessionalProfile | null }>('/users/me/professional')).profile,
    enabled: pdf,
  });
  const project = useProject(pdf ? home.project?.id ?? undefined : undefined);
  const prefill: Record<TitleField, string> = {
    project: projectName ?? home.name,
    client: project.data?.client?.name ?? '',
    drawnBy: professional.data?.officeName || me.data?.name || '',
    revision: '0',
  };
  const titleValue = (f: TitleField) => edited[f] ?? prefill[f];
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // Focus: into the dialog on open, back to the opener on close; Tab stays inside; Escape from anywhere closes it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    headingRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const root = dialogRef.current;
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !root) return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0], last = items[items.length - 1];
      const active = document.activeElement;
      if (!first || !last) { event.preventDefault(); headingRef.current?.focus(); return; }
      if (!root.contains(active) || active === headingRef.current) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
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
          project: titleValue('project'), client: titleValue('client'), drawnBy: titleValue('drawnBy'), revision: titleValue('revision'),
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
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm">
                  <span className="mb-1 block font-medium">{t('homes.export.paper')}</span>
                  <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={paper} onChange={(event) => { setPaper(event.target.value as SheetPaper); setNotFit(null); }}>
                    <option value="A3">A3</option>
                    <option value="A4">A4</option>
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block font-medium">{t('homes.export.scale')}</span>
                  <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={scale} onChange={(event) => { setScale(Number(event.target.value) as SheetScale); setNotFit(null); }}>
                    <option value={50}>1/50</option>
                    <option value={100}>1/100</option>
                  </select>
                </label>
              </div>
              {TITLE_FIELDS.map((f) => (
                <Field
                  key={f}
                  label={t(`homes.export.${f}`)}
                  hint={f === 'revision' ? t('homes.export.titleHint') : undefined}
                  maxLength={TITLE_FIELD_MAX}
                  value={titleValue(f)}
                  onChange={(event) => { const value = event.target.value; setEdited((e) => ({ ...e, [f]: value })); }}
                />
              ))}
              <p className="text-sm text-ink-500">{t('homes.export.printHint')}</p>
            </>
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
