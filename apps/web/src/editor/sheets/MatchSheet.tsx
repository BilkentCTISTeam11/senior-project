import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';
import type { RoomView } from '../../rooms/rooms.api';
import { capturedLabel } from '../capturedEdits';
import { useEditorStore } from '../editor.store';
import { acceptRows, answerQuestion, boxBack, ensureCandidateProducts, keepBox, placeAll, placeRow, previewRevertAll, reopenCatalogue, reopenQuestion, revertAll, showRow, type RowNotes } from '../match/matchActions';
import { useMatchStore } from '../match/match.store';
import { buildRows, openRows, type MatchRow } from '../match/matchPlan';
import { buildLightRows } from '../match/lightRows';
import { applyOpeningStyles, ensureOpeningProducts } from '../match/openingActions';
import { bulkStyleRows, buildOpeningRows, openOpeningRows } from '../match/openingRows';
import { ensureSurfaceProducts } from '../match/surfaceActions';
import { buildSurfaceRows } from '../match/surfaceRows';
import { placedKeySet } from '../pendingPlacements';
import { useApplyOpeningProduct } from '../useOpeningsPersist';
import { MatchLightsSection } from './MatchLightsSection';
import { MatchOpeningRow } from './MatchOpeningRow';
import { MatchSurfaceSection } from './MatchSurfaceSection';
import { DANGER, FOCUS_HEADING, PRIMARY, SECONDARY } from './matchSheetStyles';
import { Sheet } from './Sheet';

export const MATCH_PANEL_ID = 'match-panel';

/** The scanned box as a footprint rectangle (no photo in P1c): scaled into a 56 px square. */
function Silhouette({ w, d }: { w: number; d: number }) {
  const max = Math.max(w, d, 0.01);
  const sw = Math.max(8, (w / max) * 52);
  const sd = Math.max(8, (d / max) * 52);
  return (
    <svg aria-hidden="true" width="56" height="56" viewBox="0 0 56 56" className="shrink-0 text-ink-400">
      <rect x={(56 - sw) / 2} y={(56 - sd) / 2} width={sw} height={sd} rx="3" fill="currentColor" opacity="0.25" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** After a row action the focused control may be gone or disabled: focus moves to the row's heading (rows keep their key while they re-sort). */
const focusRow = (capturedId: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="match-row"][data-captured-id="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(capturedId) : capturedId}"] h3`)?.focus());

/**
 * M9-4 P1c (spec 5.2-5.3): "Taranan eşyalar", the review of the matcher's proposal. Non-modal (the canvas stays live). One row per group of
 * scanned objects; a candidate tap places it over the scanned boxes (one commit, origin MATCH), the bulk buttons act on the whole list.
 * While the proposal is stale (the room changed after the run) the rows are read-only.
 */
export function MatchSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const proposal = useMatchStore((s) => s.proposal);
  const design = useMatchStore((s) => s.design);
  const stale = useMatchStore((s) => s.stale);
  const status = useMatchStore((s) => s.status);
  const notice = useMatchStore((s) => s.notice);
  const [notes, setNotes] = useState<RowNotes>({});
  const [summary, setSummary] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [productsFailed, setProductsFailed] = useState(false);
  const confirmHeading = useRef<HTMLParagraphElement>(null);
  const revertButton = useRef<HTMLButtonElement>(null);

  const rows = useMemo(() => (proposal && room && scene ? buildRows(proposal, room, scene, design) : []), [proposal, room, scene, design]);
  // P2: doors and windows (their own section below the object rows).
  const applyProduct = useApplyOpeningProduct();
  const [openingNotes, setOpeningNotes] = useState<Record<string, string>>({});
  const pickBusy = useMatchStore((s) => s.pickBusy);
  const roomId = useEditorStore((s) => s.roomId);
  // Read from the cache only (as the opening sheet does): the room's other designs follow a resize too.
  const roomQuery = useQuery({ queryKey: ['room', roomId], queryFn: () => api<RoomView>(`/rooms/${roomId}`), enabled: false });
  const otherDesigns = Math.max(0, (roomQuery.data?.designCount ?? 1) - 1);
  const openingRows = useMemo(
    () => (proposal && room && scene ? buildOpeningRows(proposal.openings, room, scene, products, design) : []),
    [proposal, room, scene, products, design],
  );
  // P3: small items on tables and shelves (a section of their own) and the scan's lights (counts). The tray is read so a chip made here updates the rows.
  const designId = useEditorStore((s) => s.designId);
  const tray = useEditorStore((s) => s.pendingPlacements);
  const surfaceRows = useMemo(
    () => (proposal ? buildSurfaceRows(proposal.surface, { decisions: design, trayKeys: new Set(tray.flatMap((e) => (e.key ? [e.key] : []))), isPlaced: ((placed) => (key: string) => placed.has(key))(designId ? placedKeySet(designId) : new Set<string>()) }) : []),
    [proposal, design, tray, designId],
  );
  const lightRows = useMemo(() => (proposal && room && scene ? buildLightRows(room, proposal, scene) : []), [proposal, room, scene]);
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
      // The banner's "İncele" (the opener) is unmounted while the sheet is open: focus returns to it once it is back, if nothing took the focus.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-testid="match-review"]')?.focus();
      });
    },
    [],
  );
  useEffect(() => {
    if (confirming) confirmHeading.current?.focus();
  }, [confirming]);

  const open = openRows(rows);
  const placed = rows.filter((r) => r.state === 'placed' || r.state === 'reviewed').length;
  const questions = rows.filter((r) => r.kind === 'question' && r.state === 'open').length;
  const choices = open.filter((r) => r.kind === 'choose' && r.entry.candidates.some((c) => products[c.productId]));
  const unreviewed = rows.filter((r) => r.state === 'placed');
  const removable = previewRevertAll();
  const readOnly = stale;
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
    const object = room?.capturedObjects.find((o) => o.id === row.entry.capturedId);
    const name = object ? capturedLabel(object, i18n.language) : row.entry.capturedId;
    const members = row.entries.filter((e) => !e.mergedInto).length;
    return members > 1 ? t('editor.match.group', { name, count: members }) : name;
  };
  /** A pick finished: say so in the live status; a pick that changed the room starts a new run, so the rows go away: focus the status, not the vanished row. */
  const donePick = (roomEdited: boolean) => {
    setSummary(t(roomEdited ? 'editor.match.openings.pickedRecalc' : 'editor.match.openings.picked'));
    if (roomEdited) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="match-live"]')?.focus());
  };
  const doPlaceAll = () => {
    const before = useEditorStore.getState().scene?.items.length ?? 0;
    const n = placeAll(choices);
    merge(n, choices);
    const after = useEditorStore.getState().scene?.items.length ?? 0;
    const skipped = Object.keys(n).length;
    setSummary(skipped > 0 ? t('editor.match.placedSkipped', { placed: Math.max(0, after - before), skipped }) : t('editor.match.placedOnly', { placed: Math.max(0, after - before) }));
  };

  return (
    <Sheet id={MATCH_PANEL_ID} title={t('editor.match.title')} onClose={onClose} focusTitle>
      <div data-testid="match-panel" className="flex flex-col gap-3">
        {notice === 'saveFailed' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-ink-950">{t('editor.match.saveFailed')}</p>}
        {stale && <p className="rounded-lg bg-ink-100 p-3 text-sm text-ink-700">{t('editor.match.stale')}</p>}
        {rows.length === 0 && openingRows.length === 0 && surfaceRows.length === 0 && lightRows.length === 0 ? (
          <p className="text-sm text-ink-700">{status === 'QUEUED' || status === 'RUNNING' ? t('editor.match.running') : t('editor.match.empty')}</p>
        ) : (
          <>
            <div role="status" data-testid="match-live" tabIndex={-1} className="outline-none">
              {rows.length > 0 && <p data-testid="match-summary" className="text-sm text-ink-700">{t('editor.match.summary', { placed, open: choices.length, questions })}</p>}
              {summary && <p data-testid="match-result" className="text-sm font-semibold text-ink-950">{summary}</p>}
            </div>
            {productsFailed && (
              <p className="flex flex-wrap items-center gap-2 text-sm text-ink-950">
                {t('editor.match.productsFailed')}
                <button type="button" className={SECONDARY} onClick={retryProducts}>{t('editor.match.retry')}</button>
              </p>
            )}
            {rows.length > 0 && <div className="flex flex-wrap gap-2">
              <button type="button" data-testid="match-place-all" className={PRIMARY} disabled={readOnly || choices.length === 0} onClick={doPlaceAll}>{t('editor.match.placeAll')}</button>
              <button type="button" data-testid="match-accept-all" className={SECONDARY} disabled={readOnly || unreviewed.length === 0} onClick={() => { acceptRows(unreviewed); setSummary(''); }}>{t('editor.match.acceptAll')}</button>
              <button ref={revertButton} type="button" data-testid="match-revert-all" className={SECONDARY} disabled={readOnly || removable.removed.length === 0} title={removable.removed.length === 0 ? t('editor.match.revertNone') : undefined} onClick={() => setConfirming(true)}>{t('editor.match.revertAll')}</button>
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
                <p id="match-revert-q" ref={confirmHeading} tabIndex={-1} className={cn('text-sm font-semibold', FOCUS_HEADING)}>{t('editor.match.revertConfirm')}</p>
                <p id="match-revert-d" className="mt-1 text-sm text-ink-700">
                  {t('editor.match.revertRemoves', { count: removable.removed.length })}
                  {removable.keptAccepted + removable.keptGuests > 0 && <> {t('editor.match.revertKept', { count: removable.keptAccepted + removable.keptGuests })}</>}
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={DANGER} data-testid="match-revert-yes" onClick={() => { revertAll(); setSummary(''); closeConfirm(); }}>{t('editor.match.revertYes')}</button>
                  <button type="button" className={SECONDARY} onClick={closeConfirm}>{t('editor.match.cancel')}</button>
                </div>
              </div>
            )}
            {rows.length > 0 && (
              <ul className="flex flex-col gap-3" aria-label={t('editor.match.itemList')}>
                {rows.map((row) => (
                  <MatchRowView key={row.key} row={row} label={label(row)} note={notes[row.key]} readOnly={readOnly} onNotes={(n) => merge(n, [row])} />
                ))}
              </ul>
            )}
            {openingRows.length > 0 && (
              <section aria-labelledby="match-openings-h" data-testid="match-openings" className="flex flex-col gap-3">
                <h2 id="match-openings-h" className="text-sm font-semibold text-ink-950">{t('editor.match.openings.heading')}</h2>
                <p data-testid="match-openings-summary" className="text-sm text-ink-700">{t('editor.match.openings.summary', { count: openingOpen })}</p>
                <div>
                  <button type="button" data-testid="match-openings-apply-all" className={SECONDARY} disabled={readOnly || pickBusy || bulkStyles.length === 0} onClick={() => { const n = applyOpeningStyles(openingRows); setSummary(t('editor.match.openings.appliedCount', { count: n })); }}>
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
            {surfaceRows.length > 0 && <MatchSurfaceSection rows={surfaceRows} readOnly={readOnly} onSummary={setSummary} />}
            {lightRows.length > 0 && <MatchLightsSection rows={lightRows} readOnly={readOnly} onSummary={setSummary} />}
            {status === 'PARTIAL' && <p className="text-xs text-ink-700">{t('editor.match.partial')}</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}

function MatchRowView({ row, label, note, readOnly, onNotes }: { row: MatchRow; label: string; note: string | undefined; readOnly: boolean; onNotes: (n: RowNotes) => void }) {
  const { t } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const setHoveredCaptured = useEditorStore((s) => s.setHoveredCaptured);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const answer = useMatchStore((s) => s.design?.entries[row.entry.capturedId]?.answer);
  const object = room?.capturedObjects.find((o) => o.id === row.entry.capturedId);
  const entry = row.entry;
  const titleId = `match-row-${row.key}`;
  const reasonId = `${titleId}-why`;
  const choosing = row.state === 'open' || row.state === 'answered' || row.state === 'placed' || row.state === 'reviewed';
  const candidates = choosing ? entry.candidates.filter((c) => products[c.productId]) : [];
  const showReason = !!entry.reasonTr && (row.state === 'open' || row.state === 'placed' || row.state === 'reviewed');
  const highlight = (on: boolean) => {
    if (!on) { setHoveredCaptured(null); setHoveredItem(null); return; }
    if (row.itemIds[0]) setHoveredItem(row.itemIds[0]);
    else setHoveredCaptured(entry.capturedId);
  };
  /** Runs a row action, drops the 3D highlight and moves focus to the row's heading (the focused button may be gone). */
  const act = (fn: () => void) => { fn(); highlight(false); focusRow(entry.capturedId); };
  const chips: string[] = [];
  if (row.state === 'placed') chips.push(t('editor.match.chip.proposed'));
  if (row.state === 'reviewed') chips.push(t('editor.match.chip.reviewed'));
  if (row.state === 'userPlaced') chips.push(t('editor.match.chip.userPlaced'));
  if (row.state === 'hidden') chips.push(t('editor.match.chip.hidden'));
  if (row.state === 'answered' && answer) chips.push(t('editor.match.answered', { answer: t(`editor.match.options.${answer}`, { defaultValue: answer }) }));
  if (row.kind === 'generic' && row.state === 'open') chips.push(t('editor.match.chip.generic'));
  if ((row.kind === 'keep' && row.state === 'open') || row.state === 'kept') chips.push(t('editor.match.chip.keep'));
  if (note) chips.push(t('editor.match.chip.failed', { reason: t(`editor.match.reason.${note}`) }));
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
      className={cn('rounded-xl border border-ink-200 p-3', asking && 'border-emerald-600')}
      onMouseEnter={() => highlight(true)}
      onMouseLeave={() => highlight(false)}
      onFocus={() => highlight(true)}
      onBlur={() => highlight(false)}
    >
      <div className="flex items-start gap-3">
        <Silhouette w={object?.width ?? 0.5} d={object?.depth ?? 0.5} />
        <div className="min-w-0 flex-1">
          {asking && <p className="text-xs font-semibold text-emerald-700">{t('editor.match.which')}</p>}
          <h3 id={titleId} tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', FOCUS_HEADING)}>{label}</h3>
          {object && <p className="text-xs text-ink-700">{t('editor.match.size', { w: cm(object.width), d: cm(object.depth), h: cm(object.height) })}</p>}
          {chips.length > 0 && (
            <p className="mt-1 flex flex-wrap gap-1" data-testid="match-chips">
              {chips.map((c) => <span key={c} className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{c}</span>)}
            </p>
          )}
          {showReason && <p id={reasonId} className="mt-1 text-xs text-ink-700">{entry.reasonTr}</p>}
        </div>
        <button type="button" className={SECONDARY} aria-label={named('editor.match.show')} onClick={() => showRow(row)}>{t('editor.match.show')}</button>
      </div>

      {asking && (
        <div role="group" aria-labelledby={titleId} className="mt-2 flex flex-wrap gap-2" data-testid="match-question">
          {options.map((o) => (
            <button key={o} type="button" disabled={readOnly} aria-describedby={entry.reasonTr ? reasonId : undefined} data-answer={o} className={SECONDARY} onClick={() => act(() => answerQuestion(row, o))}>
              {t(`editor.match.options.${o}`, { defaultValue: o })}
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

      {candidates.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {candidates.map((c) => {
            const p = products[c.productId]!;
            const d = c.sizeDeltaCm;
            const big = [d.w, d.d, d.h].reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
            const placedNow = row.itemIds.some((id) => scene?.items.find((i) => i.id === id)?.productId === p.id);
            return (
              <li key={c.productId} data-testid="match-candidate" className="flex items-center gap-3">
                {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-lg bg-ink-100" aria-hidden="true" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="line-clamp-2 font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-700">
                    {t('editor.match.size', { w: cm(p.width), d: cm(p.depth), h: cm(p.height) })}
                    {Math.abs(big) >= 2 ? ` · ${t(big > 0 ? 'editor.match.bigger' : 'editor.match.smaller', { n: Math.round(Math.abs(big)) })}` : ''}
                    {!c.fits ? ` · ${t('editor.match.mayNotFit')}` : ''}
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
        {(row.state === 'placed' || row.state === 'reviewed') && <button type="button" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.boxBack')} onClick={() => act(() => onNotes(boxBack(row)))}>{t('editor.match.boxBack')}</button>}
        {(row.kind === 'choose' || row.kind === 'generic') && row.state === 'open' && <button type="button" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.keepBox')} onClick={() => act(() => onNotes(keepBox(row)))}>{t('editor.match.keepBox')}</button>}
      </div>
    </li>
  );
}
