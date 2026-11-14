import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { useEditorStore } from '../editor.store';
import { undoAutoApply } from './matchActions';
import { useMatchStore } from './match.store';
import { buildRows, openRows } from './matchPlan';
import { useMemo } from 'react';

const LINK = 'inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';

/**
 * M9-4 P1c (spec 5.1): the one-line status under the top bar. Running, ready with open work, or the result of the automatic apply. Its text is
 * a status region that changes only when the state does (never per poll); counts are plain text. Hidden when another sheet is open, in the
 * walkthrough, when read-only, when the web flag or the server says no, and once dismissed.
 */
export function MatchBanner() {
  const { t } = useTranslation();
  const disabled = useMatchStore((s) => s.disabled);
  const status = useMatchStore((s) => s.status);
  const stale = useMatchStore((s) => s.stale);
  const proposal = useMatchStore((s) => s.proposal);
  const design = useMatchStore((s) => s.design);
  const auto = useMatchStore((s) => s.auto);
  const notice = useMatchStore((s) => s.notice);
  const dismissed = useMatchStore((s) => s.bannerDismissed);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const sheet = useEditorStore((s) => s.sheet);
  const readOnly = useEditorStore((s) => s.readOnly);
  const walking = useEditorStore((s) => s.cameraMode === 'WALKTHROUGH');
  const open = useMemo(() => (proposal && room && scene ? openRows(buildRows(proposal, room, scene, design)).length : 0), [proposal, room, scene, design]);
  if (disabled || dismissed || readOnly || walking || sheet !== null || status === 'NONE' || status === 'FAILED') return null;
  const openSheet = () => useEditorStore.getState().openSheet('match');

  let text: string | null = null;
  let actions = null;
  if (stale) text = t('editor.match.stale');
  else if (status === 'QUEUED' || status === 'RUNNING') text = t('editor.match.running');
  else if (auto) {
    text = t('editor.match.autoApplied', { count: auto.itemIds.length });
    actions = (
      <>
        <button type="button" className={LINK} onClick={openSheet}>{t('editor.match.review')}</button>
        <button type="button" className={LINK} data-testid="match-auto-undo" onClick={undoAutoApply}>{t('editor.match.undo')}</button>
      </>
    );
  } else if (open > 0) {
    text = notice === 'saveFailed' ? t('editor.match.saveFailed') : t('editor.match.ready', { count: open });
    actions = <button type="button" className={LINK} data-testid="match-review" onClick={openSheet}>{t('editor.match.review')}</button>;
  }
  if (!text) return null;
  return (
    <Alert tone="info" className="pointer-events-auto flex w-full flex-wrap items-center gap-x-2">
      <span data-testid="match-banner" role="status" aria-live="polite">{text}</span>
      {actions}
      <button type="button" className={`${LINK} ml-auto`} aria-label={t('editor.match.dismiss')} onClick={() => useMatchStore.getState().dismissBanner()}>×</button>
    </Alert>
  );
}
