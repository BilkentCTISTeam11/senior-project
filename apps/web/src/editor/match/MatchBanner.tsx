import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { undoAutoApply } from './matchActions';
import { useMatchStore, retryDecisions } from './match.store';
import { useMatchModel } from './useMatchModel';
import { refreshMatch } from './useMatchProposal';

export const LINK = 'inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';

/** What the one-line status says right now; null = nothing to say. Shared with the entry chip so it never repeats the banner. */
export function useMatchBannerState() {
  const disabled = useMatchStore((s) => s.disabled);
  const status = useMatchStore((s) => s.status);
  const stale = useMatchStore((s) => s.stale);
  const errorCode = useMatchStore((s) => s.errorCode);
  const gaveUp = useMatchStore((s) => s.gaveUp);
  const auto = useMatchStore((s) => s.auto);
  const notice = useMatchStore((s) => s.notice);
  const dismissed = useMatchStore((s) => s.bannerDismissed);
  const readOnly = useEditorStore((s) => s.readOnly);
  const walking = useEditorStore((s) => s.cameraMode === 'WALKTHROUGH');
  const sheet = useEditorStore((s) => s.sheet);
  const { counts, rows } = useMatchModel();
  const off = disabled || readOnly || walking || status === 'NONE';
  /** Which text; `sticky` ones (the automatic apply's "Geri al", items awaiting an OK, a failure) are not hidden by the "×". */
  let kind: 'failed' | 'staleGaveUp' | 'stale' | 'notStarted' | 'stillRunning' | 'running' | 'auto' | 'ready' | 'pending' | null = null;
  if (off) kind = null;
  else if (status === 'FAILED') kind = 'failed';
  else if (stale) kind = gaveUp ? 'staleGaveUp' : 'stale';
  else if (status === 'QUEUED' || status === 'RUNNING') kind = gaveUp ? (status === 'QUEUED' ? 'notStarted' : 'stillRunning') : 'running';
  else if (auto) kind = 'auto';
  else if (counts.open > 0) kind = 'ready';
  else if (counts.unreviewed > 0) kind = 'pending';
  const sticky = (kind === 'ready' && counts.unreviewed > 0) || kind === 'auto' || kind === 'pending' || kind === 'failed' || kind === 'staleGaveUp' || kind === 'notStarted' || kind === 'stillRunning';
  const visible = kind !== null && sheet === null && (sticky || !dismissed);
  return { kind, visible, sticky, counts, notice, auto, off, errorCode, objectRows: rows.length > 0 };
}

/**
 * M9-4 P1c (spec 5.1): the one-line status under the top bar. Running, ready with open work, items awaiting the user's OK, or the result of
 * the automatic apply. One persistent screen-reader status node (mounted whenever the match UI is on, so a new text is announced) carries the
 * text; the visible banner has no live role of its own. Its text changes only with the state, never per poll. The "×" never hides the
 * automatic apply's "Geri al", items that still await an OK or a failure. On a phone the column ends before the tool rail, so nothing sits
 * under a floating button (M9-5 W2). The count is the one `useMatchModel` defines (the chip and the sheet say the same number).
 */
export function MatchBanner() {
  const { t } = useTranslation();
  const { kind, visible, sticky, counts, notice, auto, off, errorCode, objectRows } = useMatchBannerState();
  const roomId = useMatchStore((s) => s.roomId);
  const unsaved = useMatchStore((s) => s.decisionsUnsaved);
  const openSheet = () => useEditorStore.getState().openSheet('match');
  const again = () => { if (roomId) refreshMatch(roomId); };

  let text: string | null = null;
  let live: string | null = null;
  let actions = null;
  const review = <button type="button" className={LINK} data-testid="match-review" data-match-opener onClick={() => { openSheet(); useMatchStore.getState().setAuto(null); }}>{t('editor.match.review')}</button>;
  const retry = <button type="button" className={LINK} data-testid="match-refresh" onClick={again}>{t('editor.match.retry')}</button>;
  switch (kind) {
    case 'failed': text = live = t(errorCode === 'DEADLINE' ? 'editor.match.failedDeadline' : 'editor.match.failed'); actions = <button type="button" className={LINK} data-testid="match-refresh" onClick={again}>{t(errorCode === 'DEADLINE' ? 'editor.match.retry' : 'editor.match.refresh')}</button>; break;
    case 'staleGaveUp': text = live = t('editor.match.staleGaveUp'); actions = retry; break;
    case 'stale': text = live = t('editor.match.stale'); break;
    case 'notStarted': text = live = t('editor.match.notStarted'); actions = retry; break;
    case 'stillRunning': text = live = t('editor.match.stillRunning'); actions = retry; break;
    case 'running': text = live = t('editor.match.running'); break;
    case 'auto':
      // The same number the entry chip and the sheet's header say ("N öneri sizi bekliyor"): what is still open, whatever was placed by itself.
      text = live = `${t('editor.match.autoApplied', { count: auto?.itemIds.length ?? 0 })}${counts.open > 0 ? ` · ${t('editor.match.summary', { count: counts.open })}` : ''}`;
      // One "Geri al": it comes first, then "İncele".
      actions = (
        <>
          <button type="button" className={LINK} data-testid="match-auto-undo" onClick={undoAutoApply}>{t('editor.match.undo')}</button>
          {review}
        </>
      );
      break;
    case 'ready':
      text = notice === 'saveFailed' ? t('editor.match.saveFailed') : counts.floor > 0 && counts.open === counts.floor ? t('editor.match.readyFloor') : t(objectRows || counts.floor > 0 ? 'editor.match.ready' : counts.surface > 0 ? 'editor.match.readyMore' : 'editor.match.readyOpenings', { count: counts.open });
      live = notice === 'saveFailed' ? text : t('editor.match.readyLive');
      actions = review;
      break;
    case 'pending':
      text = t('editor.match.pendingReview', { count: counts.unreviewed });
      live = t('editor.match.pendingLive');
      actions = review;
      break;
    default:
  }
  // Shown with the sheet open too (the column is above the sheet): a scrolled sheet would hide a line inside it.
  const showUnsaved = unsaved && !off;
  return (
    <>
      <div className="sr-only" role="status" data-testid="match-banner-live">{visible ? live : ''}</div>
      {visible && text && (
        <div className="pointer-events-auto flex w-full flex-wrap items-center gap-x-2 max-md:w-[calc(100%-3.75rem)] max-md:self-start rounded-xl border border-ink-200 bg-ink-100 py-1 pl-4 pr-1 text-sm text-ink-900" data-testid="match-banner-box">
          <span data-testid="match-banner" className="py-2">{text}</span>
          {actions}
          {!sticky && (
            <button type="button" className={`${LINK} ml-auto min-w-11 justify-center text-xl`} data-testid="match-banner-dismiss" aria-label={t('editor.match.dismissBanner')} onClick={() => useMatchStore.getState().dismissBanner()}>×</button>
          )}
        </div>
      )}
      {showUnsaved && <UnsavedLine />}
    </>
  );
}

/** The quiet line for decisions that could not be sent yet: they are kept on the device and retried; this is the manual retry. */
export function UnsavedLine({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <p role="status" className={`pointer-events-auto flex flex-wrap items-center gap-x-1 rounded-xl bg-ink-100 py-0.5 pl-3 pr-1 text-sm text-ink-700 max-md:w-[calc(100%-3.75rem)] max-md:self-start ${className}`} data-testid="match-unsaved">
      <span>{t('editor.match.unsaved')}<span aria-hidden> ·</span></span>
      <button type="button" className={`${LINK} text-xs`} data-testid="match-unsaved-retry" onClick={retryDecisions}>{t('editor.match.retry')}</button>
    </p>
  );
}
