import { captureKeyLabel } from '@keyif/scene-schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { capturedLabel } from '../capturedEdits';
import { addSurfaceToTray, keepSurface, placeSurfaceRow, reopenSurface, splitByCarrier } from '../match/surfaceActions';
import { openSurfaceRows, type SurfaceItemLine, type SurfaceItemState, type SurfaceRow } from '../match/surfaceRows';
import { FOCUS_HEADING, PRIMARY, SECONDARY } from './matchSheetStyles';

const focusRow = (cls: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="match-surface-row"][data-surface-cls="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(cls) : cls}"] h3`)?.focus());

const STATE_KEY: Record<Exclude<SurfaceItemState, 'open'>, string> = { chipped: 'inTray', placed: 'placed', kept: 'kept' };

/** One line per equal `where + size + state` ("kanepenin üstünde · 40 × 40 cm · 6 adet"): six cushions are not six identical lines on a phone. */
function groupLines(lines: readonly SurfaceItemLine[], round: (n: number) => number) {
  const groups = new Map<string, { line: SurfaceItemLine; w: number; d: number; count: number }>();
  for (const line of lines) {
    const w = round(line.item.sizeCm[0]);
    const d = round(line.item.sizeCm[1]);
    const id = `${line.where}|${w}|${d}|${line.state}`;
    const found = groups.get(id);
    if (found) found.count++;
    else groups.set(id, { line, w, d, count: 1 });
  }
  return [...groups.entries()];
}

/** The status line names the row: two rows with the same outcome still change the text, so a screen reader says it again. */
const statusFor = (t: (key: string, options?: Record<string, unknown>) => string, name: string, text: string) => t('editor.match.surface.rowStatus', { name, text });

/**
 * M9-4 P3 (spec section 5): "Masa ve raf üstü", the small items the phone saw on tables and shelves. One row per class. A tap on "Yerleştirilecekler'e
 * ekle" fills the tray with keyed chips (the user places each one, on the carrier's replacement when it has one); "Gerek yok" records `kept`.
 * Nothing here changes the scene. Read-only while the proposal is stale.
 */
export function MatchSurfaceSection({ rows, readOnly, onSummary }: { rows: readonly SurfaceRow[]; readOnly: boolean; onSummary: (text: string, undoable?: boolean) => void }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const open = openSurfaceRows(rows).length;
  return (
    <section aria-labelledby="match-surface-h" data-testid="match-surface" className="flex flex-col gap-3">
      <h2 id="match-surface-h" className="text-sm font-semibold text-ink-950">{t('editor.match.surface.heading')}</h2>
      <p data-testid="match-surface-summary" className="text-sm text-ink-700">{open > 0 ? t('editor.match.surface.summary', { count: open }) : t('editor.match.surface.summaryNone')}</p>
      <ul className="flex flex-col gap-3" aria-label={t('editor.match.surface.list')}>
        {rows.map((row) => (
          <SurfaceRowView key={row.key} row={row} readOnly={readOnly} chosen={chosen[row.cls]} onChoose={(id) => setChosen((prev) => ({ ...prev, [row.cls]: id }))} onSummary={onSummary} />
        ))}
      </ul>
    </section>
  );
}

function SurfaceRowView({ row, readOnly, chosen, onChoose, onSummary }: { row: SurfaceRow; readOnly: boolean; chosen: string | undefined; onChoose: (productId: string) => void; onSummary: (text: string, undoable?: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const [busy, setBusy] = useState(false);
  const titleId = `match-surface-${row.cls}`;
  const name = t('editor.match.surface.rowName', { name: captureKeyLabel(row.captureKey, i18n.language.startsWith('tr') ? 'tr' : 'en') || row.cls, count: row.items.length });
  const named = (key: string) => `${t(key)}: ${name}`;
  const cm = (n: number) => Math.round(n * 100);
  const round = (n: number) => Math.round(n * 10) / 10;
  const isOpen = row.state === 'open';
  const whyId = isOpen ? `${titleId}-why` : undefined;
  const candidates = isOpen ? row.showcase.filter((c) => products[c.productId]) : [];
  const selected = candidates.find((c) => c.productId === chosen)?.productId ?? candidates[0]?.productId;

  // One tap places what can be placed now (the carrier is already a product); the rest waits for its carrier and the row says which one.
  const { ready, waiting } = splitByCarrier(row, scene);
  const waitingNames = [...new Set(waiting.flatMap((item) => {
    const carrier = item.carrier && room?.capturedObjects.find((o) => o.id === item.carrier!.carrierId);
    return carrier ? [capturedLabel(carrier, i18n.language).toLocaleLowerCase(i18n.language)] : [];
  }))];
  const waitingUnknown = waiting.some((item) => !item.carrier);
  const place = async () => {
    if (readOnly || busy) return;
    setBusy(true);
    try {
      const r = await placeSurfaceRow(row, selected);
      const parts = [
        r.placed > 0 ? t('editor.match.surface.placedN', { count: r.placed }) : '',
        r.failed > 0 ? t('editor.match.surface.placeFailed', { count: r.failed }) : '',
      ].filter(Boolean);
      onSummary(parts.length > 0 ? statusFor(t, name, parts.join('. ')) : '', r.placed > 0);
    } finally {
      setBusy(false);
      focusRow(row.cls);
    }
  };
  const add = async () => {
    if (readOnly || busy) return;
    setBusy(true);
    focusRow(row.cls);
    try {
      const result = await addSurfaceToTray(row, selected);
      const parts = [
        result.added > 0 ? t('editor.match.surface.added', { count: result.added }) : '',
        result.covered > 0 ? t('editor.match.surface.covered', { count: result.covered }) : '',
        result.failed > 0 ? t('editor.match.surface.failed', { count: result.failed }) : '',
      ].filter(Boolean);
      if (result.added + result.covered > 0 && waitingNames.length > 0) parts.push(t('editor.match.surface.carrierHint', { carrier: waitingNames.join(', ') }));
      onSummary(parts.length > 0 ? statusFor(t, name, parts.join('. ')) : '');
    } finally {
      setBusy(false);
      focusRow(row.cls);
    }
  };
  const run = (fn: () => void, status: string) => { fn(); onSummary(statusFor(t, name, status)); focusRow(row.cls); };

  return (
    <li data-testid="match-surface-row" data-surface-cls={row.cls} data-row-state={row.state} aria-labelledby={titleId} aria-busy={busy || undefined} className="rounded-xl border border-ink-200 p-3">
      <h3 id={titleId} tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', FOCUS_HEADING)}>{name}</h3>
      {row.state === 'kept' ? (
        <p className="mt-1 flex flex-wrap gap-1" data-testid="match-surface-chips">
          <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t('editor.match.surface.state.kept')}</span>
        </p>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5" data-testid="match-surface-items">
          {groupLines(row.items, round).map(([id, { line: { state, where }, w, d, count }]) => (
            <li key={id} data-testid="match-surface-item" data-item-state={state} className="flex flex-wrap items-center gap-x-2 text-xs text-ink-700">
              <span>{t(count > 1 ? 'editor.match.surface.itemLineMany' : 'editor.match.surface.itemLine', { where: t(`editor.match.surface.on.${where}`), w, d, count })}</span>
              {state !== 'open' && <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t(`editor.match.surface.state.${STATE_KEY[state]}`)}</span>}
            </li>
          ))}
        </ul>
      )}
      {isOpen && <p id={whyId} className="mt-1 text-xs text-ink-700">{t(`editor.match.surface.reason.${row.reasonCode}`)}</p>}
      {isOpen && waiting.length > 0 && (
        <p data-testid="match-surface-waiting" className="mt-1 text-xs font-semibold text-ink-950">
          {waitingNames.length > 0 ? t('editor.match.surface.waitingFor', { carrier: waitingNames.join(', '), count: waiting.length }) : t('editor.match.surface.waitingUnknown', { count: waiting.length })}
          {waitingNames.length > 0 && waitingUnknown ? ` ${t('editor.match.surface.waitingUnknown', { count: waiting.filter((i) => !i.carrier).length })}` : ''}
        </p>
      )}

      {candidates.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2" aria-label={`${t('editor.match.surface.candidates')}: ${name}`}>
          {candidates.map((c) => {
            const p = products[c.productId]!;
            const d = c.sizeDeltaCm;
            const big = Math.abs(d.w) >= Math.abs(d.d) ? d.w : d.d;
            const on = c.productId === selected;
            return (
              <li key={c.productId} data-testid="match-surface-candidate" data-selected={on} className="flex items-center gap-3">
                {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-lg bg-ink-100" aria-hidden="true" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="line-clamp-2 font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-700">
                    {t('editor.match.surface.size', { w: cm(p.width), d: cm(p.depth) })}
                    {Math.abs(big) >= 2 ? ` · ${t(big > 0 ? 'editor.match.bigger' : 'editor.match.smaller', { n: Math.round(Math.abs(big)) })}` : ''}
                    {!c.fits ? ` · ${t('editor.match.mayNotFit')}` : ''}
                  </span>
                  <span className="mt-0.5 inline-block rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t('editor.match.chip.approximate')}</span>
                </span>
                <button
                  type="button"
                  aria-pressed={on}
                  disabled={readOnly}
                  className={cn(SECONDARY, 'shrink-0', on && 'border-emerald-600')}
                  aria-label={`${t('editor.match.surface.choose')}: ${p.name} (${name})`}
                  onClick={() => onChoose(c.productId)}
                >
                  {on ? t('editor.match.surface.chosen') : t('editor.match.surface.choose')}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {isOpen && ready.length > 0 && (
          <button type="button" data-testid="match-surface-place" disabled={readOnly} aria-disabled={busy || undefined} aria-describedby={whyId} className={cn(PRIMARY, 'aria-disabled:cursor-wait aria-disabled:opacity-50')} aria-label={named('editor.match.surface.place')} onClick={() => void place()}>
            {t('editor.match.surface.place')}
          </button>
        )}
        {isOpen && row.addable && waiting.length > 0 && (
          <button type="button" data-testid="match-surface-add" disabled={readOnly} aria-disabled={busy || undefined} aria-describedby={whyId} className={cn(ready.length > 0 ? SECONDARY : PRIMARY, 'aria-disabled:cursor-wait aria-disabled:opacity-50')} aria-label={named('editor.match.surface.add')} onClick={() => void add()}>
            {t('editor.match.surface.add')}
          </button>
        )}
        {isOpen && (
          <button type="button" data-testid="match-surface-keep" disabled={readOnly} aria-describedby={whyId} className={SECONDARY} aria-label={named('editor.match.surface.keep')} onClick={() => run(() => keepSurface(row), t('editor.match.surface.kept_status'))}>
            {t('editor.match.surface.keep')}
          </button>
        )}
        {row.keptItems.length > 0 && (
          <button type="button" data-testid="match-surface-reopen" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.surface.reopen')} onClick={() => run(() => reopenSurface(row), t('editor.match.surface.reopened_status'))}>
            {t('editor.match.surface.reopen')}
          </button>
        )}
      </div>
    </li>
  );
}
