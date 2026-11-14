import { captureKeyLabel } from '@keyif/scene-schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { addSurfaceToTray, keepSurface, reopenSurface } from '../match/surfaceActions';
import { openSurfaceRows, type SurfaceItemState, type SurfaceRow } from '../match/surfaceRows';
import { FOCUS_HEADING, PRIMARY, SECONDARY } from './matchSheetStyles';

const focusRow = (cls: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="match-surface-row"][data-surface-cls="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(cls) : cls}"] h3`)?.focus());

const STATE_KEY: Record<Exclude<SurfaceItemState, 'open'>, string> = { chipped: 'inTray', placed: 'placed', kept: 'kept' };

/**
 * M9-4 P3 (spec section 5): "Masa ve raf üstü", the small items the phone saw on tables and shelves. One row per class. A tap on "Yerleştirilecekler'e
 * ekle" fills the tray with keyed chips (the user places each one, on the carrier's replacement when it has one); "Gerek yok" records `kept`.
 * Nothing here changes the scene. Read-only while the proposal is stale.
 */
export function MatchSurfaceSection({ rows, readOnly, onSummary }: { rows: readonly SurfaceRow[]; readOnly: boolean; onSummary: (text: string) => void }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const open = openSurfaceRows(rows).length;
  return (
    <section aria-labelledby="match-surface-h" data-testid="match-surface" className="flex flex-col gap-3">
      <h2 id="match-surface-h" className="text-sm font-semibold text-ink-950">{t('editor.match.surface.heading')}</h2>
      <p data-testid="match-surface-summary" className="text-sm text-ink-700">{t('editor.match.surface.summary', { count: open })}</p>
      <ul className="flex flex-col gap-3" aria-label={t('editor.match.surface.list')}>
        {rows.map((row) => (
          <SurfaceRowView key={row.key} row={row} readOnly={readOnly} chosen={chosen[row.cls]} onChoose={(id) => setChosen((prev) => ({ ...prev, [row.cls]: id }))} onSummary={onSummary} />
        ))}
      </ul>
    </section>
  );
}

function SurfaceRowView({ row, readOnly, chosen, onChoose, onSummary }: { row: SurfaceRow; readOnly: boolean; chosen: string | undefined; onChoose: (productId: string) => void; onSummary: (text: string) => void }) {
  const { t, i18n } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const [busy, setBusy] = useState(false);
  const titleId = `match-surface-${row.cls}`;
  const name = t('editor.match.surface.rowName', { name: captureKeyLabel(row.captureKey, i18n.language.startsWith('tr') ? 'tr' : 'en') || row.cls, count: row.items.length });
  const named = (key: string) => `${t(key)}: ${name}`;
  const cm = (n: number) => Math.round(n * 100);
  const round = (n: number) => Math.round(n * 10) / 10;
  const isOpen = row.state === 'open';
  const candidates = isOpen ? row.showcase.filter((c) => products[c.productId]) : [];
  const selected = candidates.find((c) => c.productId === chosen)?.productId ?? candidates[0]?.productId;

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
      onSummary(parts.join('. '));
    } finally {
      setBusy(false);
      focusRow(row.cls);
    }
  };
  const run = (fn: () => void, status: string) => { fn(); onSummary(status); focusRow(row.cls); };

  return (
    <li data-testid="match-surface-row" data-surface-cls={row.cls} data-row-state={row.state} aria-labelledby={titleId} aria-busy={busy || undefined} className="rounded-xl border border-ink-200 p-3">
      <h3 id={titleId} tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', FOCUS_HEADING)}>{name}</h3>
      {row.state === 'kept' ? (
        <p className="mt-1 flex flex-wrap gap-1" data-testid="match-surface-chips">
          <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t('editor.match.surface.state.kept')}</span>
        </p>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5" data-testid="match-surface-items">
          {row.items.map(({ item, state, where }) => (
            <li key={item.key} data-testid="match-surface-item" data-item-state={state} className="flex flex-wrap items-center gap-x-2 text-xs text-ink-700">
              <span>{t('editor.match.surface.itemLine', { where: t(`editor.match.surface.on.${where}`), w: round(item.sizeCm[0]), d: round(item.sizeCm[1]) })}</span>
              {state !== 'open' && <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{t(`editor.match.surface.state.${STATE_KEY[state]}`)}</span>}
            </li>
          ))}
        </ul>
      )}
      {isOpen && <p id={`${titleId}-why`} className="mt-1 text-xs text-ink-700">{t(`editor.match.surface.reason.${row.reasonCode}`)}</p>}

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
        {isOpen && row.addable && (
          <button type="button" data-testid="match-surface-add" disabled={readOnly} aria-disabled={busy || undefined} className={PRIMARY} aria-label={named('editor.match.surface.add')} onClick={() => void add()}>
            {t('editor.match.surface.add')}
          </button>
        )}
        {isOpen && (
          <button type="button" data-testid="match-surface-keep" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.surface.keep')} onClick={() => run(() => keepSurface(row), t('editor.match.surface.kept_status'))}>
            {t('editor.match.surface.keep')}
          </button>
        )}
        {row.state === 'kept' && (
          <button type="button" data-testid="match-surface-reopen" disabled={readOnly} className={SECONDARY} aria-label={named('editor.match.surface.reopen')} onClick={() => run(() => reopenSurface(row), t('editor.match.surface.reopened_status'))}>
            {t('editor.match.surface.reopen')}
          </button>
        )}
      </div>
    </li>
  );
}
