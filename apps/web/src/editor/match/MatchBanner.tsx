import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { undoAutoApply } from './matchActions';
import { useMatchStore } from './match.store';
import { buildRows, openRows } from './matchPlan';
import { buildOpeningRows, openOpeningRows } from './openingRows';
import { buildSurfaceRows, openSurfaceRows } from './surfaceRows';
import { placedKeySet } from '../pendingPlacements';

const LINK = 'inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';

/**
 * M9-4 P1c (spec 5.1): the one-line status under the top bar. Running, ready with open work, items awaiting the user's OK, or the result of
 * the automatic apply. One persistent screen-reader status node (mounted whenever the match UI is on, so a new text is announced) carries the
 * text; the visible banner has no live role of its own. Its text changes only with the state, never per poll. The "×" never hides the
 * automatic apply's "Geri al" or items that still await an OK.
 */
export function MatchBanner() {
  const { t } = useTranslation();
  const disabled = useMatchStore((s) => s.disabled);
  const status = useMatchStore((s) => s.status);
  const stale = useMatchStore((s) => s.stale);
  const gaveUp = useMatchStore((s) => s.gaveUp);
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
  const rows = useMemo(() => (proposal && room && scene ? buildRows(proposal, room, scene, design) : []), [proposal, room, scene, design]);
  const products = useEditorStore((s) => s.products);
  const openingRows = useMemo(() => (proposal && room && scene ? buildOpeningRows(proposal.openings, room, scene, products, design) : []), [proposal, room, scene, products, design]);
  // P3: items on tables and shelves with a product to add are open work too (a row with no product is information, not work).
  const designId = useEditorStore((s) => s.designId);
  const tray = useEditorStore((s) => s.pendingPlacements);
  const surfaceRows = useMemo(
    () => (proposal ? buildSurfaceRows(proposal.surface, { decisions: design, trayKeys: new Set(tray.flatMap((e) => (e.key ? [e.key] : []))), isPlaced: ((placed) => (key: string) => placed.has(key))(designId ? placedKeySet(designId) : new Set<string>()) }) : []),
    [proposal, design, tray, designId],
  );
  // P2: a door or window with a style to apply or products to fit is open work too.
  const openObjects = openRows(rows).length;
  const openOpenings = openOpeningRows(openingRows).length;
  const openSurface = openSurfaceRows(surfaceRows).length;
  const open = openObjects + openOpenings + openSurface;
  const unreviewed = rows.filter((r) => r.state === 'placed').length;
  if (disabled || readOnly || walking || status === 'NONE' || status === 'FAILED') return null;
  const openSheet = () => useEditorStore.getState().openSheet('match');
  const sticky = !!auto || unreviewed > 0;

  let text: string | null = null;
  let live: string | null = null;
  let actions = null;
  if (stale) text = live = t('editor.match.stale');
  else if (status === 'QUEUED' || status === 'RUNNING') text = live = gaveUp ? t('editor.match.stillRunning') : t('editor.match.running');
  else if (auto) {
    text = live = t('editor.match.autoApplied', { count: auto.itemIds.length });
    actions = (
      <>
        <button type="button" className={LINK} onClick={openSheet}>{t('editor.match.review')}</button>
        <button type="button" className={LINK} data-testid="match-auto-undo" onClick={undoAutoApply}>{t('editor.match.undo')}</button>
      </>
    );
  } else if (open > 0) {
    text = notice === 'saveFailed' ? t('editor.match.saveFailed') : t(rows.length > 0 ? 'editor.match.ready' : openSurface > 0 ? 'editor.match.readyMore' : 'editor.match.readyOpenings', { count: open });
    live = notice === 'saveFailed' ? text : t('editor.match.readyLive');
    actions = <button type="button" className={LINK} data-testid="match-review" onClick={openSheet}>{t('editor.match.review')}</button>;
  } else if (unreviewed > 0) {
    text = t('editor.match.pendingReview', { count: unreviewed });
    live = t('editor.match.pendingLive');
    actions = <button type="button" className={LINK} data-testid="match-review" onClick={openSheet}>{t('editor.match.review')}</button>;
  }
  const visible = !!text && sheet === null && (sticky || !dismissed);
  return (
    <>
      <div className="sr-only" role="status" data-testid="match-banner-live">{visible ? live : ''}</div>
      {visible && (
        <div className="pointer-events-auto flex w-full flex-wrap items-center gap-x-2 rounded-xl border border-ink-200 bg-ink-100 px-4 py-3 text-sm text-ink-900" data-testid="match-banner-box">
          <span data-testid="match-banner">{text}</span>
          {actions}
          {!sticky && (
            <button type="button" className={`${LINK} ml-auto min-w-11 justify-center`} aria-label={t('editor.match.dismissBanner')} onClick={() => useMatchStore.getState().dismissBanner()}>×</button>
          )}
        </div>
      )}
    </>
  );
}
