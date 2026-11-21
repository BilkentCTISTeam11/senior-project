import { useQuery } from '@tanstack/react-query';
import type { SceneDocument } from '@keyif/scene-schema';
import { useEffect, useMemo, useRef, useState } from 'react';
import { candidateOrientation, matchYawClass, matchYawContexts, placedSize, type MatchYawContexts } from '@keyif/scene-engine';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';
import type { RoomView } from '../../rooms/rooms.api';
import { capturedLabel } from '../capturedEdits';
import { useEditorStore } from '../editor.store';
import { FloorQuestionRow } from '../floorQuestion/FloorQuestionRow';
import { acceptRows, answerQuestion, boxBack, ensureCandidateProducts, keepBox, placeAll, placeRow, previewRevertAll, reopenCatalogue, reopenKept, reopenQuestion, revertAll, showRow, skipReasonText, undoRevertAll, type RowNotes } from '../match/matchActions';
import { reasonText } from '../match/matchCopy';
import { useMatchStore } from '../match/match.store';
import { designWallOpeningsAvailable } from '../designWallOpenings/designWallOpeningActions';
import { applyFrontVeto, CURTAIN_YES, entryAxisMask, facingQuestionItemIds, isCurtainQuestion, type MatchRow } from '../match/matchPlan';
import { applyOpeningStyles, ensureOpeningProducts } from '../match/openingActions';
import { bulkStyleRows, openOpeningRows } from '../match/openingRows';
import { ensureSurfaceProducts } from '../match/surfaceActions';
import { useMatchModel } from '../match/useMatchModel';
import { refreshMatch } from '../match/useMatchProposal';
import { useApplyOpeningProduct } from '../useOpeningsPersist';
import { MatchLightsSection } from './MatchLightsSection';
import { MatchOpeningRow } from './MatchOpeningRow';
import { MatchSurfaceSection } from './MatchSurfaceSection';
import { DANGER, FOCUS_HEADING, PRIMARY, SECONDARY } from './matchSheetStyles';
import { Sheet } from './Sheet';
import { fullRatioOf, halfRatioOf } from './sheetSnap';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { isCompactRow } from './matchSheetFocus';

export const MATCH_PANEL_ID = 'match-panel';

/** The three bulk buttons share one row on a phone: equal widths, a smaller label that may take two lines instead of pushing a button onto the next row. */
const BULK = 'flex-1 px-1.5 text-[13px] leading-tight md:flex-none md:px-3 md:text-sm md:leading-normal';

/** The scanned box as a footprint rectangle (no photo in P1c): scaled into a 56 px square. */
function Silhouette({ w, d, size = 56 }: { w: number; d: number; size?: number }) {
  const max = Math.max(w, d, 0.01);
  const sw = Math.max(8, (w / max) * 52);
  const sd = Math.max(8, (d / max) * 52);
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 56 56" className="shrink-0 text-ink-400">
      <rect x={(56 - sw) / 2} y={(56 - sd) / 2} width={sw} height={sd} rx="3" fill="currentColor" opacity="0.25" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** After a row action the focused control may be gone or disabled: focus moves to the row's heading (rows keep their key while they re-sort). */
const focusRow = (capturedId: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="match-row"][data-captured-id="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(capturedId) : capturedId}"] h3`)?.focus());

/** The result line under the summary: what the last bulk action did, and, while the scene is still the one it made, a "Geri al" for it. */
interface ResultLine {
  text: string;
  scene: SceneDocument | null;
  undo: (() => void) | null;
}
const NO_RESULT: ResultLine = { text: '', scene: null, undo: null };

/**
 * M9-4 P1c (spec 5.2-5.3): "Taranan eşyalar", the review of the matcher's proposal. Non-modal (the canvas stays live). One row per group of
 * scanned objects; a candidate tap places it over the scanned boxes (one commit, origin MATCH), the bulk buttons act on the whole list.
 * While the proposal is stale (the room changed after the run) placing is off, but taking items back to their boxes keeps working (M9-5).
 */
export function MatchSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const stale = useMatchStore((s) => s.stale);
  const gaveUp = useMatchStore((s) => s.gaveUp);
  const status = useMatchStore((s) => s.status);
  const errorCode = useMatchStore((s) => s.errorCode);
  const notice = useMatchStore((s) => s.notice);
  const proposal = useMatchStore((s) => s.proposal);
  const matchRoomId = useMatchStore((s) => s.roomId);
  const { rows, openingRows, surfaceRows, lightRows, kitchen, counts, hasRows, floorShown } = useMatchModel();
  // One batch of front-direction contexts per render of the sheet (the effective room and every box pose are shared by all rows).
  const yawContexts = useMemo(() => (room && scene ? matchYawContexts(room, scene) : undefined), [room, scene]);
  const [notes, setNotes] = useState<RowNotes>({});
  const [result, setResult] = useState<ResultLine>(NO_RESULT);
  const [confirming, setConfirming] = useState(false);
  const [productsFailed, setProductsFailed] = useState(false);
  const confirmHeading = useRef<HTMLParagraphElement>(null);
  const revertButton = useRef<HTMLButtonElement>(null);
  // Phone review: the row the user pointed at stays in focus (highlighted in the view, expanded in the list) until another row or the close.
  const phone = !useMediaQuery('(min-width: 768px)');
  const sheetSnap = useEditorStore((s) => s.sheetSnap);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const focusedKeyRef = useRef<string | null>(null);
  /** The selection the last row focus made: closing clears it only while it is still the selection (a placement or the user's own pick since then stays). */
  const focusSelection = useRef<{ item: string | null; captured: string | null } | null>(null);
  const phoneRef = useRef(phone);
  const compact = phone && sheetSnap === 'half';
  const compactList = compact;

  // P2: doors and windows (their own section below the object rows).
  const applyProduct = useApplyOpeningProduct();
  const [openingNotes, setOpeningNotes] = useState<Record<string, string>>({});
  const pickBusy = useMatchStore((s) => s.pickBusy);
  const roomId = useEditorStore((s) => s.roomId);
  // Read from the cache only (as the opening sheet does): the room's other designs follow a resize too.
  const roomQuery = useQuery({ queryKey: ['room', roomId], queryFn: () => api<RoomView>(`/rooms/${roomId}`), enabled: false });
  const otherDesigns = Math.max(0, (roomQuery.data?.designCount ?? 1) - 1);
  const retryProducts = () => {
    setProductsFailed(false);
    void Promise.all([ensureCandidateProducts(rows), ensureOpeningProducts(openingRows), ensureSurfaceProducts(surfaceRows)]).catch(() => setProductsFailed(true));
  };
  useEffect(() => {
    if (rows.length > 0) void ensureCandidateProducts(rows).catch(() => setProductsFailed(true));
    if (openingRows.length > 0) void ensureOpeningProducts(openingRows).catch(() => setProductsFailed(true));
    if (surfaceRows.length > 0) void ensureSurfaceProducts(surfaceRows).catch(() => setProductsFailed(true));
    // Candidate products are fetched once per proposal, not per scene change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposal]);
  useEffect(
    () => () => {
      const state = useEditorStore.getState();
      state.setHoveredCaptured(null);
      state.setHoveredItem(null);
      // Closing the phone sheet clears the highlight the review made (desktop keeps the selection, as before).
      const made = focusSelection.current;
      if (phoneRef.current && made && state.selectedId === made.item && state.selectedCapturedId === made.captured) state.select(null);
      // The opener (the banner's "İncele" or the entry chip) is unmounted while the sheet is open: focus returns to it once it is back, if nothing took the focus.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-match-opener]')?.focus();
      });
    },
    [],
  );
  // The sheet settled at another height: the camera frames the focused item into what the new height leaves visible.
  const rowsRef = useRef(rows);
  useEffect(() => { focusedKeyRef.current = focusedKey; rowsRef.current = rows; phoneRef.current = phone; });
  useEffect(() => {
    const key = focusedKeyRef.current;
    const row = key ? rowsRef.current.find((r) => r.key === key) : undefined;
    if (row) showRow(row);
  }, [sheetSnap]);
  useEffect(() => {
    if (confirming) confirmHeading.current?.focus();
  }, [confirming]);

  // The sheet's count is the banner's: what is still open (`useMatchModel`), then what awaits an OK.
  // LV-8f-4: a curtain question answered "Evet" is a choice too while this design may get its own window / balcony door.
  const openingsEnabled = useEditorStore((s) => s.designWallOpeningsEnabled);
  const designOpenings = designWallOpeningsAvailable(openingsEnabled);
  const answers = useMatchStore((s) => s.design?.entries);
  const choices = rows.filter((r) => r.entry.candidates.some((c) => products[c.productId]) && ((r.state === 'open' && r.kind === 'choose') || (designOpenings && r.state === 'answered' && isCurtainQuestion(r.entry) && CURTAIN_YES.includes(answers?.[r.entry.capturedId]?.answer ?? ''))));
  const unreviewed = rows.filter((r) => r.state === 'placed');
  const removable = previewRevertAll();
  /** Placing is off while the proposal is stale; taking items back to their boxes never is. */
  const readOnly = stale;
  const kept = removable.keptGuests + removable.keptSurface;
  const openingOpen = openOpeningRows(openingRows).length;
  const bulkStyles = scene ? bulkStyleRows(openingRows, scene) : [];

  /** Notes of a finished action replace the old ones of the rows it touched (a success clears a stale "Yerleştirilemedi"). */
  const merge = (n: RowNotes, touched: readonly MatchRow[]) =>
    setNotes((prev) => {
      const next = { ...prev };
      for (const r of touched) delete next[r.key];
      return { ...next, ...n };
    });
  const closeConfirm = () => {
    setConfirming(false);
    requestAnimationFrame(() => revertButton.current?.focus());
  };
  const label = (row: MatchRow) => {
    if (isCurtainQuestion(row.entry)) return t('editor.match.curtainBehind');
    if (row.kind === 'question') {
      const names = (row.entry.conflict?.alternatives ?? row.entry.question?.options ?? []).filter((o) => o !== 'none').map((o) => t(`editor.match.options.${o}`, { defaultValue: o }).toLocaleLowerCase(i18n.language));
      return t('editor.match.questionTitle', { options: names.join(t('editor.match.or')) });
    }
    const object = room?.capturedObjects.find((o) => o.id === row.entry.capturedId);
    const name = object ? capturedLabel(object, i18n.language) : row.entry.capturedId;
    const members = row.entries.filter((e) => !e.mergedInto).length;
    return members > 1 ? t('editor.match.group', { name, count: members }) : name;
  };
  /** A line for the result area; `undoSteps` (the commits the action made) offers "Geri al" while the scene is still the one the action produced. */
  const say = (text: string, undoSteps = 0) =>
    setResult(undoSteps > 0 ? { text, scene: useEditorStore.getState().scene, undo: () => { for (let i = 0; i < undoSteps; i++) useEditorStore.getState().undo(); } } : { text, scene: null, undo: null });
  /** A pick finished: say so in the live status; a pick that changed the room starts a new run, so the rows go away: focus the status, not the vanished row. */
  const donePick = (roomEdited: boolean) => {
    say(t(roomEdited ? 'editor.match.openings.pickedRecalc' : 'editor.match.openings.picked'));
    if (roomEdited) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="match-live"]')?.focus());
  };
  const doPlaceAll = () => {
    const before = useEditorStore.getState().scene?.items.length ?? 0;
    const n = placeAll(choices);
    merge(n, choices);
    const placed = Math.max(0, (useEditorStore.getState().scene?.items.length ?? 0) - before);
    const skippedRows = choices.filter((r) => n[r.key]);
    if (skippedRows.length === 0) return say(t('editor.match.placedOnly', { placed }), placed > 0 ? 1 : 0);
    // Every skipped item is named with the reason that blocked it (the rows carry the same reason).
    const shown = skippedRows.slice(0, 3).map((r) => `${label(r)}: ${skipReasonText(t, n[r.key]!)}`);
    const more = skippedRows.length - shown.length;
    say(t('editor.match.placedSkipped', { placed, skipped: skippedRows.length, list: shown.join('; ') + (more > 0 ? t('editor.match.andMore', { count: more }) : '') }), placed > 0 ? 1 : 0);
  };
  const doRevertAll = () => {
    const r = revertAll();
    closeConfirm();
    if (r.count === 0) return say('');
    setNotes({});
    setResult({ text: t('editor.match.reverted', { count: r.count }), scene: r.scene, undo: () => void undoRevertAll(r) });
  };
  const undoResult = () => {
    result.undo?.();
    setResult({ text: t('editor.match.undone'), scene: null, undo: null });
  };
  const canUndo = !!result.undo && result.scene === scene;
  const again = () => { if (matchRoomId) refreshMatch(matchRoomId); };

  return (
    <Sheet id={MATCH_PANEL_ID} title={t('editor.match.title')} onClose={onClose} focusTitle halfRatio={halfRatioOf('match')} fullRatio={fullRatioOf('match')}>
      <div data-testid="match-panel" className="flex flex-col gap-3">
        {notice === 'saveFailed' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-ink-950">{t('editor.match.saveFailed')}</p>}
        {stale && (
          <p className="flex flex-wrap items-center gap-x-2 rounded-lg bg-ink-100 p-3 text-sm text-ink-700" data-testid="match-stale">
            {gaveUp ? t('editor.match.staleGaveUp') : t('editor.match.stale')}
            {gaveUp && <button type="button" className={SECONDARY} data-testid="match-stale-retry" onClick={again}>{t('editor.match.retry')}</button>}
          </p>
        )}
        {status === 'FAILED' && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-700" data-testid="match-failed">
            {t(errorCode === 'DEADLINE' ? 'editor.match.failedDeadline' : 'editor.match.failed')}
            <button type="button" className={SECONDARY} onClick={again}>{t(errorCode === 'DEADLINE' ? 'editor.match.retry' : 'editor.match.refresh')}</button>
          </p>
        )}
        {!hasRows ? (
          // M9-9: the floor question shows in every run state; the "nothing to review" line is not said next to it.
          <p className="text-sm text-ink-700">{status === 'QUEUED' || status === 'RUNNING' ? t(gaveUp ? (status === 'QUEUED' ? 'editor.match.notStarted' : 'editor.match.stillRunning') : 'editor.match.running') : status === 'FAILED' || floorShown ? '' : t('editor.match.empty')}</p>
        ) : (
          <>
            <div role="status" data-testid="match-live" tabIndex={-1} className="outline-none">
              <p data-testid="match-summary" className={cn('text-sm text-ink-700', compactList && 'sr-only')}>
                {counts.open > 0 ? t('editor.match.summary', { count: counts.open }) : counts.unreviewed > 0 ? t('editor.match.summaryReview', { count: counts.unreviewed }) : t('editor.match.summaryNone')}
                {counts.placed > 0 && ` · ${t('editor.match.summaryPlaced', { count: counts.placed })}`}
              </p>
              {result.text && (
                <p data-testid="match-result" className="flex flex-wrap items-center gap-x-1 text-sm font-semibold text-ink-950">
                  <span>{result.text}</span>
                  {canUndo && <button type="button" data-testid="match-result-undo" className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500" onClick={undoResult}>{t('editor.match.undoLast')}</button>}
                </p>
              )}
            </div>
            {productsFailed && (
              <p className="flex flex-wrap items-center gap-2 text-sm text-ink-950">
                {t('editor.match.productsFailed')}
                <button type="button" className={SECONDARY} onClick={retryProducts}>{t('editor.match.retry')}</button>
              </p>
            )}
            {rows.length > 0 && <div className="flex gap-1.5 md:gap-2" data-testid="match-bulk">
              <button type="button" data-testid="match-place-all" className={cn(PRIMARY, BULK)} disabled={readOnly || choices.length === 0} onClick={doPlaceAll}>{t('editor.match.placeAll')}</button>
              <button type="button" data-testid="match-accept-all" className={cn(SECONDARY, BULK)} disabled={readOnly || unreviewed.length === 0} onClick={() => { acceptRows(unreviewed); say(''); }}>{t('editor.match.acceptAll')}</button>
              <button ref={revertButton} type="button" data-testid="match-revert-all" className={cn(SECONDARY, BULK)} disabled={removable.removed.length === 0} title={removable.removed.length === 0 ? t('editor.match.revertNone') : undefined} onClick={() => setConfirming(true)}>{t('editor.match.revertAll')}</button>
            </div>}
            {confirming && (
              <div
                role="alertdialog"
                aria-labelledby="match-revert-q"
                aria-describedby="match-revert-d"
                className="rounded-xl border border-ink-200 p-3"
                data-testid="match-revert-confirm"
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeConfirm(); } }}
              >
                <p id="match-revert-q" ref={confirmHeading} tabIndex={-1} className={cn('text-sm font-semibold', FOCUS_HEADING)}>{t('editor.match.revertConfirm', { count: removable.removed.length })}</p>
                <p id="match-revert-d" className="mt-1 text-sm text-ink-700">
                  {removable.chosen > 0 && <>{t('editor.match.revertChosen', { count: removable.chosen })} </>}
                  {kept > 0 && <>{t('editor.match.revertKept', { count: kept })} </>}
                  {t('editor.match.revertHint')}
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={DANGER} data-testid="match-revert-yes" onClick={doRevertAll}>{t('editor.match.revertYes')}</button>
                  <button type="button" className={SECONDARY} onClick={closeConfirm}>{t('editor.match.cancel')}</button>
                </div>
              </div>
            )}
            {rows.length > 0 && (
              <ul className="flex flex-col gap-3" aria-label={t('editor.match.itemList')}>
                {rows.map((row) => (
                  <MatchRowView key={row.key} row={row} focused={focusedKey === row.key} compact={isCompactRow(compact, focusedKey === row.key)} onFocusRow={() => { setFocusedKey(row.key); const s = useEditorStore.getState(); focusSelection.current = { item: s.selectedId, captured: s.selectedCapturedId }; }} label={label(row)} note={notes[row.key]} readOnly={readOnly} yawContexts={yawContexts} onNotes={(n) => merge(n, [row])} />
                ))}
              </ul>
            )}
            {openingRows.length > 0 && (
              <section aria-labelledby="match-openings-h" data-testid="match-openings" className="flex flex-col gap-3">
                <h2 id="match-openings-h" className="text-sm font-semibold text-ink-950">{t('editor.match.openings.heading')}</h2>
                <p data-testid="match-openings-summary" className="text-sm text-ink-700">{t('editor.match.openings.summary', { count: openingOpen })}</p>
                <div>
                  <button type="button" data-testid="match-openings-apply-all" className={SECONDARY} disabled={readOnly || pickBusy || bulkStyles.length === 0} onClick={() => { const n = applyOpeningStyles(openingRows); say(t('editor.match.openings.appliedCount', { count: n })); }}>
                    {t('editor.match.openings.applyAll')}
                  </button>
                </div>
                <ul className="flex flex-col gap-3" aria-label={t('editor.match.openings.list')}>
                  {openingRows.map((row) => (
                    <MatchOpeningRow key={row.key} row={row} readOnly={readOnly} note={openingNotes[row.key]} onNote={(n) => setOpeningNotes((prev) => { const next = { ...prev }; if (n) next[row.key] = n; else delete next[row.key]; return next; })} apply={applyProduct} otherDesigns={otherDesigns} onPicked={donePick} />
                  ))}
                </ul>
              </section>
            )}
            {surfaceRows.length > 0 && <MatchSurfaceSection rows={surfaceRows} readOnly={readOnly} onSummary={say} />}
            {lightRows.length > 0 && <MatchLightsSection rows={lightRows} readOnly={readOnly} onSummary={say} />}
            {kitchen.length > 0 && <p data-testid="match-kitchen" className="rounded-lg bg-ink-100 p-3 text-sm text-ink-700">{t('editor.match.kitchen', { count: kitchen.length })}</p>}
            {status === 'PARTIAL' && <p className="text-xs text-ink-700">{t('editor.match.partial')}</p>}
          </>
        )}
        {/* M9-9 "Zemin ne?": "Diğer" opens the floor tab (no surface picker inside this sheet). */}
        {floorShown && <FloorQuestionRow host="sheet" onOther={() => useEditorStore.getState().openSheet('floor')} />}
      </div>
    </Sheet>
  );
}

function MatchRowView({ row, focused, compact, onFocusRow, label, note, readOnly, yawContexts, onNotes }: { row: MatchRow; focused: boolean; compact: boolean; onFocusRow: () => void; label: string; note: string | undefined; readOnly: boolean; yawContexts: MatchYawContexts | undefined; onNotes: (n: RowNotes) => void }) {
  const { t } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const setHoveredCaptured = useEditorStore((s) => s.setHoveredCaptured);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const answer = useMatchStore((s) => s.design?.entries[row.entry.capturedId]?.answer);
  const object = room?.capturedObjects.find((o) => o.id === row.entry.capturedId);
  const entry = row.entry;
  // The measured axes: the entry's own mask, or (a stale run without one) the one inferred from a detector box.
  const axisMask = room ? entryAxisMask(entry, room) : entry.axisMask;
  const titleId = `match-row-${row.key}`;
  const reasonId = `${titleId}-why`;
  const choosing = row.state === 'open' || row.state === 'answered' || row.state === 'placed' || row.state === 'reviewed';
  // S1c: a curtain question never offers a curtain while it is open or answered. After a "yes" the editor still cannot hang a curtain here: a rail belongs to a window or a
  // door and the room has none on this wall (adding one to the design is not supported yet, see the spec), so the row says what is needed instead of a dead-end placement.
  const curtainAsk = isCurtainQuestion(entry);
  const curtainYes = curtainAsk && row.state === 'answered' && answer !== undefined && CURTAIN_YES.includes(answer);
  // LV-8f-4: when this design may get its own window / balcony door, a "yes" offers the curtain (the apply adds the opening, rail and curtain in one commit).
  const designOpenings = designWallOpeningsAvailable(useEditorStore((s) => s.designWallOpeningsEnabled));
  const curtainOpen = curtainAsk && row.state !== 'placed' && row.state !== 'reviewed' && !(curtainYes && designOpenings);
  const candidates = choosing && !curtainOpen ? entry.candidates.filter((c) => products[c.productId]) : [];
  // M9-7a: the size a row shows is the product as it will be PLACED (a fronted product the matcher scored sideways is placed direct), so the delta and
  // "Sığmayabilir" are recomputed for that orientation. A front-less or direct candidate keeps the matcher's numbers.
  const yawCtx = yawContexts?.(entry.capturedId);
  const placedOf = (c: (typeof entry.candidates)[number]) => {
    const p = products[c.productId];
    return yawCtx && p ? placedSize(matchYawClass(yawCtx.box, p), candidateOrientation(yawCtx.box, c.sizeDeltaCm, p, axisMask), yawCtx.box, c, p, axisMask) : { sizeDeltaCm: c.sizeDeltaCm, fits: c.fits };
  };
  // M9-7a: a placed fronted item the scan could not vouch for gets "Yönü doğru mu?" with a one-tap turn (only the items that qualify, one undo step).
  const facing = useMemo(() => (room && scene ? facingQuestionItemIds(row, { room, scene, products, ...(yawContexts ? { yawContexts } : {}) }) : []), [row, room, scene, products, yawContexts]);
  // An AUTO row says it was placed by itself only when the automatic apply really placed it: a row the front veto (R7) kept open, and a placed row that came from
  // a tap or "Tümünü yerleştir", is a proposal like any other. The automatic apply's items are remembered for the session (`auto`); in another session the stored claim
  // (`design.applied`, written when the automatic apply was claimed) says an automatic apply happened for this design, and the veto still tells which AUTO rows it
  // could not have placed. No claim: nothing was placed by itself.
  const auto = useMatchStore((s) => s.auto);
  const frontVetoed = useMemo(() => {
    if (entry.tier !== 'AUTO' || !room || !scene) return false;
    const picks = row.entries.flatMap((e) => (!e.mergedInto && e.candidates[0] ? [{ entry: e, productId: e.candidates[0].productId }] : []));
    return applyFrontVeto(picks, { room, scene, products, ...(yawContexts ? { yawContexts } : {}) }).length < picks.length;
  }, [entry.tier, row.entries, room, scene, products, yawContexts]);
  const applied = useMatchStore((s) => s.design?.applied);
  const autoPlaced = entry.tier === 'AUTO' && (auto ? row.itemIds.some((id) => auto.itemIds.includes(id)) : applied !== undefined && !frontVetoed);
  // A box with no measured axis says nothing about its size: "Sığmayabilir" would be a claim (the LOW row shows the "Yaklaşık" card instead).
  const allMasked = axisMask?.every((measured) => !measured) === true;
  const top = entry.candidates[0];
  const reason = reasonText(t, top ? { ...entry, ...(axisMask ? { axisMask } : {}), candidates: [{ sizeDeltaCm: placedOf(top).sizeDeltaCm }] } : entry);
  // An AUTO entry that was not placed (the design was not fresh, or it is approximate) must not say it was placed by itself.
  const showReason = !!reason && !(entry.tier === 'AUTO' && (row.state === 'open' || !autoPlaced)) && (row.state === 'open' || row.state === 'placed' || row.state === 'reviewed');
  const highlight = (on: boolean) => {
    if (!on) { setHoveredCaptured(null); setHoveredItem(null); return; }
    if (row.itemIds[0]) setHoveredItem(row.itemIds[0]);
    else setHoveredCaptured(entry.capturedId);
  };
  /** Runs a row action, drops the 3D highlight and moves focus to the row's heading (the focused button may be gone). */
  const act = (fn: () => void) => { fn(); highlight(false); focusRow(entry.capturedId); };
  /** The row is the one in focus: it is highlighted in the view (the existing selection), the camera frames it above the sheet, the list marks it. */
  const pick = () => { showRow(row); onFocusRow(); };
  // A placed row shows the product that stands in the view, so "which selection is where" reads from the list.
  const placedItem = row.itemIds[0] ? scene?.items.find((i) => i.id === row.itemIds[0]) : undefined;
  const placedProduct = placedItem ? products[placedItem.productId] : undefined;
  const chips: string[] = [];
  if (row.state === 'placed') chips.push(autoPlaced ? t(`editor.match.chip.autoPlaced_${entry.autoBasis ?? 'photo'}`) : t('editor.match.chip.proposed'));
  if (row.state === 'reviewed') chips.push(t('editor.match.chip.reviewed'));
  if (row.state === 'userPlaced') chips.push(t('editor.match.chip.userPlaced'));
  if (row.state === 'hidden') chips.push(t('editor.match.chip.hidden'));
  const optionText = (o: string) => (curtainAsk && o === 'none' ? t('editor.match.curtainNo') : t(`editor.match.options.${o}`, { defaultValue: o }));
  if (row.state === 'answered' && answer) chips.push(t('editor.match.answered', { answer: optionText(answer) }));
  if (row.kind === 'generic' && row.state === 'open') chips.push(t('editor.match.chip.generic'));
  if ((row.kind === 'keep' && row.state === 'open') || row.state === 'kept') chips.push(t('editor.match.chip.keep'));
  if (note) chips.push(t('editor.match.chip.failed', { reason: skipReasonText(t, note) }));
  const options = entry.conflict?.alternatives ?? entry.question?.options ?? [];
  const asking = row.kind === 'question' && row.state === 'open';
  const cm = (n: number) => Math.round(n * 100);
  const named = (key: string) => `${t(key)}: ${label}`;

  return (
    <li
      data-testid="match-row"
      data-row-state={row.state}
      data-row-kind={row.kind}
      data-captured-id={entry.capturedId}
      aria-labelledby={titleId}
      data-focused={focused ? 'true' : undefined}
      data-compact={compact ? 'true' : undefined}
      className={cn('rounded-xl border border-ink-200', compact ? 'p-2' : 'p-3', asking && 'border-emerald-600', focused && 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-600')}
      // A tap on the row (not on one of its buttons) does what "Göster" does: the object is selected and the camera frames it above the sheet.
      onClick={(event) => { if (!(event.target as Element).closest('button, a, input, select, textarea')) pick(); }}
      onMouseEnter={() => highlight(true)}
      onMouseLeave={() => highlight(false)}
      onFocus={() => highlight(true)}
      onBlur={() => highlight(false)}
    >
      <div className="flex items-start gap-3">
        {placedProduct?.thumbnailUrl ? <img src={placedProduct.thumbnailUrl} alt="" data-testid="match-row-thumb" className={cn('shrink-0 rounded-lg object-cover', compact ? 'size-10' : 'size-14')} /> : <Silhouette w={object?.width ?? 0.5} d={object?.depth ?? 0.5} size={compact ? 40 : 56} />}
        <div className="min-w-0 flex-1">
          {asking && <p className={cn('text-xs font-semibold text-emerald-700', compact && 'truncate')}>{t('editor.match.which')}</p>}
          <h3 id={titleId} tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', compact && 'truncate', FOCUS_HEADING)}>{label}</h3>
          {placedProduct && <p data-testid="match-row-placed" className="line-clamp-1 text-xs font-semibold text-emerald-700">{t('editor.match.placedAs', { name: placedProduct.name })}</p>}
          {!compact && object && <p className="text-xs text-ink-700">{t('editor.match.size', { w: cm(object.width), d: cm(object.depth), h: cm(object.height) })}</p>}
          {chips.length > 0 && (
            <p className={cn('mt-1 flex gap-1', compact ? 'flex-nowrap overflow-hidden' : 'flex-wrap')} data-testid="match-chips">
              {chips.map((c) => <span key={c} className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{c}</span>)}
            </p>
          )}
          {showReason && !compact && <p id={reasonId} className="mt-1 text-xs text-ink-700">{reason}</p>}
        </div>
        <button type="button" className={SECONDARY} aria-label={named('editor.match.show')} onClick={pick}>{t('editor.match.show')}</button>
      </div>

      {compact && <p className="sr-only">{t('editor.match.tapForOptions')}</p>}
      {!compact && <>
      {asking && (
        <div role="group" aria-labelledby={titleId} className="mt-2 flex flex-wrap gap-2" data-testid="match-question">
          {options.map((o) => (
            <button key={o} type="button" disabled={readOnly} aria-describedby={reason ? reasonId : undefined} data-answer={o} className={SECONDARY} onClick={() => act(() => answerQuestion(row, o))}>
              {optionText(o)}
            </button>
          ))}
        </div>
      )}
      {row.kind === 'question' && (row.state === 'answered' || row.state === 'hidden') && (
        <div className="mt-2 flex flex-wrap gap-2">
          {row.state === 'answered' && entry.conflict?.rule === 'R1' && candidates.length === 0 && (
            <button type="button" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.pickProduct')} onClick={() => reopenCatalogue(row)}>{t('editor.match.pickProduct')}</button>
          )}
          <button type="button" disabled={readOnly} className={SECONDARY} aria-label={named(row.state === 'hidden' ? 'editor.match.showBox' : 'editor.match.changeAnswer')} onClick={() => act(() => reopenQuestion(row))}>
            {row.state === 'hidden' ? t('editor.match.showBox') : t('editor.match.changeAnswer')}
          </button>
        </div>
      )}

      {curtainYes && !designOpenings && <p data-testid="match-curtain-needs" className="mt-2 text-sm text-ink-700">{t(answer === 'balcony-door' ? 'editor.match.curtainNeedsDoor' : 'editor.match.curtainNeedsWindow')}</p>}

      {facing.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="match-facing">
          <span className="text-sm text-ink-700">{t('editor.match.facingQuestion')}</span>
          <button type="button" className={SECONDARY} aria-label={named('editor.match.turn180')} onClick={() => act(() => void useEditorStore.getState().turnItems(facing, Math.PI))}>
            {t('editor.match.turn180')}
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {candidates.map((c) => {
            const p = products[c.productId]!;
            const placed = placedOf(c);
            const d = placed.sizeDeltaCm;
            // The biggest difference over the axes the scan measured (an unmeasured default depth says nothing).
            const mask = axisMask;
            const big = [mask?.[0] === false ? 0 : d.w, mask?.[2] === false ? 0 : d.d, mask?.[1] === false ? 0 : d.h].reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
            const placedNow = row.itemIds.some((id) => scene?.items.find((i) => i.id === id)?.productId === p.id);
            return (
              <li key={c.productId} data-testid="match-candidate" className="flex items-center gap-3">
                {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-lg bg-ink-100" aria-hidden="true" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="line-clamp-2 font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-700">
                    {t('editor.match.size', { w: cm(p.width), d: cm(p.depth), h: cm(p.height) })}
                    {Math.abs(big) >= 2 ? ` · ${t(big > 0 ? 'editor.match.bigger' : 'editor.match.smaller', { n: Math.round(Math.abs(big)) })}` : ''}
                    {!placed.fits && !allMasked ? ` · ${t('editor.match.mayNotFit')}` : ''}
                  </span>
                  {entry.approximate && <span className="mt-0.5 inline-block rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t('editor.match.chip.approximate')}</span>}
                </span>
                {placedNow ? (
                  <span className="text-sm font-semibold text-emerald-700" data-testid="match-current">{t('editor.match.current')}</span>
                ) : (
                  <button
                    type="button"
                    disabled={readOnly}
                    className={SECONDARY}
                    aria-label={`${row.itemIds.length > 0 ? t('editor.match.choose') : t('editor.match.place')}: ${p.name}`}
                    onClick={() => act(() => onNotes(placeRow(row, c.productId)))}
                  >
                    {row.itemIds.length > 0 ? t('editor.match.choose') : t('editor.match.place')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {row.state === 'placed' && <button type="button" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.accept')} onClick={() => act(() => acceptRows([row]))}>{t('editor.match.accept')}</button>}
        {(row.state === 'placed' || row.state === 'reviewed') && <button type="button" className={SECONDARY} aria-label={named('editor.match.boxBack')} onClick={() => act(() => onNotes(boxBack(row)))}>{t('editor.match.boxBack')}</button>}
        {(row.kind === 'choose' || row.kind === 'generic') && row.state === 'open' && <button type="button" className={SECONDARY} aria-label={named('editor.match.keepBox')} onClick={() => act(() => onNotes(keepBox(row)))}>{t('editor.match.keepBox')}</button>}
        {row.state === 'kept' && row.kind !== 'keep' && <button type="button" data-testid="match-reopen-kept" className={SECONDARY} aria-label={named('editor.match.reopenKept')} onClick={() => act(() => reopenKept(row))}>{t('editor.match.reopenKept')}</button>}
      </div>
      </>}
    </li>
  );
}
