import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useMe } from '../auth/auth.api';
import { Field } from '../components/ui/Field';
import { professionalQueryKey, type OwnProfessionalProfile } from '../professional/professional.api';
import { useProject } from '../projects/projects.api';
import type { SheetPaper, SheetScale } from './planExport';

/** PRO-V2-13 §7: what the export dialogs of the plans and of a wall unfolding share: focus, paper and scale, and the title block. */

/** Longest value of a title-block field the dialog accepts (the sheet also clips it to its cell). */
const TITLE_FIELD_MAX = 60;
const TITLE_FIELDS = ['project', 'client', 'drawnBy', 'revision'] as const;
type TitleField = (typeof TITLE_FIELDS)[number];
export type TitleBlock = Record<TitleField, string>;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** What to try after a refusal, from the current choice: a smaller scale, a larger paper, both, or the DXF when neither is left. */
export const fitSuggestion = (paper: SheetPaper, scale: SheetScale): 'fitTryBoth' | 'fitTryA3' | 'fitTry100' | 'fitTryDxf' =>
  paper === 'A4' ? (scale === 50 ? 'fitTryBoth' : 'fitTryA3') : scale === 50 ? 'fitTry100' : 'fitTryDxf';

/** Until the browser has painted what React just rendered; a tab in the background gets no frames, so there it goes on by itself. */
export const painted = () => new Promise<void>((done) => {
  const timer = setTimeout(done, 250);
  requestAnimationFrame(() => { clearTimeout(timer); setTimeout(done, 0); });
});

/** Focus: into the dialog on open, back to the opener on close; Tab stays inside; Escape from anywhere closes it. */
export function useDialogFocus(onClose: () => void): { dialogRef: RefObject<HTMLDivElement | null>; headingRef: RefObject<HTMLHeadingElement | null> } {
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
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
      if (!root.contains(active) || active === headingRef.current || active === root) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return { dialogRef, headingRef };
}

/**
 * The title block's values. The prefills are fetched only once a sheet is chosen (`enabled`): the linked project's client, the office name or the
 * user's name. What the user writes stays in the dialog.
 */
export function useTitleBlock({ enabled, project, projectId }: { enabled: boolean; project: string; projectId: string | undefined }): { values: TitleBlock; edit: (field: TitleField, value: string) => void } {
  const [edited, setEdited] = useState<Partial<TitleBlock>>({});
  const me = useMe(enabled);
  const professional = useQuery({
    queryKey: professionalQueryKey,
    queryFn: async () => (await api<{ profile: OwnProfessionalProfile | null }>('/users/me/professional')).profile,
    enabled,
  });
  const linked = useProject(enabled ? projectId : undefined);
  const values: TitleBlock = {
    project,
    client: linked.data?.client?.name ?? '',
    drawnBy: professional.data?.officeName || me.data?.name || '',
    revision: '0',
    ...edited,
  };
  return { values, edit: (field, value) => setEdited((e) => ({ ...e, [field]: value })) };
}

/** Paper, scale and the title block of a PDF sheet. `scales`: what the sheet can be made at, with a name where it is not one scale. */
export function SheetFields<S extends number | string>({ paper, scale, scales, scaleNote, onPaper, onScale, title }: {
  paper: SheetPaper;
  scale: S;
  scales: readonly { value: S; label?: string }[];
  scaleNote?: string | undefined;
  onPaper: (paper: SheetPaper) => void;
  onScale: (scale: S) => void;
  title: ReturnType<typeof useTitleBlock>;
}) {
  const { t } = useTranslation();
  return (
    <>
      {/* A named scale is longer than A3 and must be readable on a phone. */}
      <div className={`grid gap-3 ${scales.some((s) => s.label) ? 'grid-cols-[2fr_3fr]' : 'grid-cols-2'}`}>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('homes.export.paper')}</span>
          <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={paper} onChange={(event) => onPaper(event.target.value as SheetPaper)}>
            <option value="A3">A3</option>
            <option value="A4">A4</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('homes.export.scale')}</span>
          <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={scale} onChange={(event) => onScale(scales[event.target.selectedIndex]!.value)}>
            {scales.map(({ value, label }) => <option key={value} value={value}>{label ?? `1/${value}`}</option>)}
          </select>
        </label>
      </div>
      {scaleNote && <p className="text-sm text-ink-500">{scaleNote}</p>}
      {TITLE_FIELDS.map((f) => (
        <Field
          key={f}
          label={t(`homes.export.${f}`)}
          hint={f === 'revision' ? t('homes.export.titleHint') : undefined}
          maxLength={TITLE_FIELD_MAX}
          value={title.values[f]}
          onChange={(event) => title.edit(f, event.target.value)}
        />
      ))}
      <p className="text-sm text-ink-500">{t('homes.export.printHint')}</p>
    </>
  );
}
