import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { useMatchStore } from '../match/match.store';
import { applyOpeningStyle, keepOpening, placeOpeningProduct, reopenOpening, showOpening, type OpeningNote } from '../match/openingActions';
import type { OpeningRow } from '../match/openingRows';
import type { ApplyOpeningProduct } from '../newRoomDefaults';
import { openingPickErrorText } from '../useOpeningsPersist';
import { FOCUS_HEADING, SECONDARY } from './matchSheetStyles';

/** The door or window as a front-view rectangle (width x height, scaled into a 56 px square). */
function OpeningSilhouette({ w, h }: { w: number; h: number }) {
  const max = Math.max(w, h, 1);
  const sw = Math.max(8, (w / max) * 52);
  const sh = Math.max(8, (h / max) * 52);
  return (
    <svg aria-hidden="true" width="56" height="56" viewBox="0 0 56 56" className="shrink-0 text-ink-400">
      <rect x={(56 - sw) / 2} y={(56 - sh) / 2} width={sw} height={sh} rx="2" fill="currentColor" opacity="0.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

const focusRow = (key: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="match-opening-row"][data-opening-key="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key}"] h3`)?.focus());

/**
 * M9-4 P2 (spec section 4): one door or window of the proposal. Its cards are suggestions: nothing changes until a button is pressed. A product that
 * is not exactly the scanned size says what its pick changes in the room (the existing atomic pick resizes the opening on the user's tap).
 */
export function MatchOpeningRow({ row, readOnly, note, onNote, apply, otherDesigns, onPicked }: { row: OpeningRow; readOnly: boolean; note: string | undefined; onNote: (note: string | undefined) => void; apply: ApplyOpeningProduct; otherDesigns: number; onPicked: (roomEdited: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const busy = useMatchStore((s) => s.pickBusy);
  const off = readOnly || busy;
  const products = useEditorStore((s) => s.products);
  const o = row.opening;
  const titleId = `match-opening-${row.key}`;
  const reasonId = `${titleId}-why`;
  const label = t(o.type === 'DOOR' ? 'editor.match.openings.door' : 'editor.match.openings.window', { w: row.widthCm, h: row.heightCm });
  const named = (key: string, extra = '') => `${t(key)}${extra}: ${label}`;
  // The same words as the opening sheet (`editor.doorStyles`, `editor.windowStyles`).
  const styleName = (style: string) => t(`editor.${o.type === 'DOOR' ? 'doorStyles' : 'windowStyles'}.${style}`, { defaultValue: style });
  const formatCm = (n: number) => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(Math.round(n * 10) / 10);
  const chips: string[] = [];
  chips.push(t('editor.match.openings.currentStyle', { style: styleName(row.currentStyle) }));
  if (row.currentProductId && products[row.currentProductId]) chips.push(t('editor.match.openings.currentProduct', { name: products[row.currentProductId]!.name }));
  if (row.state === 'applied') chips.push(t('editor.match.openings.applied'));
  if (row.state === 'kept') chips.push(t('editor.match.openings.kept'));
  const visible = row.state === 'open' || row.state === 'fitted' || row.state === 'applied';
  const candidates = visible ? row.candidates.filter((c) => products[c.productId]) : [];

  const run = (fn: () => void) => { onNote(undefined); fn(); focusRow(row.key); };
  const pick = async (productId: string, roomEdited: boolean) => {
    if (off) return;
    onNote(undefined);
    // The pressed button stays focusable (aria-disabled, not disabled) and focus moves to the row first: a disabled control would drop focus to the page.
    focusRow(row.key);
    try {
      const result: OpeningNote | null = await placeOpeningProduct(row, productId, apply);
      if (result) onNote(t(`editor.match.openings.note.${result}`));
      else onPicked(roomEdited);
    } catch (e) {
      onNote(openingPickErrorText(t, e));
    }
  };

  return (
    <li
      data-testid="match-opening-row"
      data-opening-key={row.key}
      data-row-state={row.state}
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      className="rounded-xl border border-ink-200 p-3"
    >
      <div className="flex items-start gap-3">
        <OpeningSilhouette w={row.widthCm} h={row.heightCm} />
        <div className="min-w-0 flex-1">
          <h3 id={titleId} tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', FOCUS_HEADING)}>{label}</h3>
          {o.type === 'WINDOW' && <p className="text-xs text-ink-700">{t('editor.match.openings.sill', { n: row.sillCm })}</p>}
          <p className="mt-1 flex flex-wrap gap-1" data-testid="match-opening-chips">
            {chips.map((c) => <span key={c} className="rounded-full bg-ink-100 px-2 py-0.5 text-xs text-ink-700">{c}</span>)}
          </p>
          {visible && o.reasonTr && <p id={reasonId} className="mt-1 text-xs text-ink-700">{o.reasonTr}</p>}
          {note && <p role="alert" className="mt-1 text-xs font-semibold text-danger-600" data-testid="match-opening-note">{note}</p>}
        </div>
        <button type="button" className={SECONDARY} aria-label={named('editor.match.show')} onClick={() => showOpening(row)}>{t('editor.match.show')}</button>
      </div>

      {visible && row.suggestStyle && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" disabled={off} data-testid="match-opening-style" className={SECONDARY} aria-describedby={o.finish?.reasonTr ? `${titleId}-style-why` : undefined} aria-label={`${t('editor.match.openings.applyStyle', { style: styleName(row.suggestStyle) })}: ${label}`} onClick={() => run(() => applyOpeningStyle(row))}>
            {t('editor.match.openings.applyStyle', { style: styleName(row.suggestStyle) })}
          </button>
          {o.finish?.reasonTr && <span id={`${titleId}-style-why`} className="text-xs text-ink-700">{o.finish.reasonTr}</span>}
        </div>
      )}

      {candidates.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {candidates.map((c) => {
            const p = products[c.productId]!;
            const current = row.currentProductId === c.productId;
            const whyId = `${titleId}-${c.productId}-edit`;
            // What picking changes in the room, and for whom (the picker's own wording about the room's other designs).
            const edit = c.edits.length === 0 ? '' : [...c.edits.map((e) => t(`editor.match.openings.edits.${e}`)), ...(otherDesigns > 0 ? [t('editor.match.openings.otherDesigns', { count: otherDesigns })] : []), t('editor.match.openings.rerun')].join('. ');
            const delta = Math.max(Math.abs(c.dWidthCm), Math.abs(c.dHeightCm));
            return (
              <li key={c.productId} data-testid="match-opening-candidate" className="flex items-center gap-3">
                {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-lg bg-ink-100" aria-hidden="true" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="line-clamp-2 font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-700">
                    {[t(`editor.match.openings.operation.${c.operation}`, { defaultValue: '' }), c.fit === 'EXACT' ? t('editor.match.openings.exact') : t('editor.match.openings.fit', { n: formatCm(delta) })].filter(Boolean).join(' · ')}
                  </span>
                  {edit && <span id={whyId} className="block text-xs font-semibold text-ink-950">{edit}</span>}
                </span>
                {current ? (
                  <span className="text-sm font-semibold text-emerald-700" data-testid="match-opening-current">{t('editor.match.current')}</span>
                ) : (
                  <button
                    type="button"
                    aria-disabled={off || undefined}
                    className={cn(SECONDARY, 'shrink-0', off && 'opacity-50')}
                    aria-describedby={edit ? whyId : undefined}
                    aria-label={`${row.currentProductId ? t('editor.match.choose') : t('editor.match.place')}: ${p.name} (${label})`}
                    onClick={() => void pick(c.productId, c.edits.length > 0)}
                  >
                    {row.currentProductId ? t('editor.match.choose') : t('editor.match.place')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {(row.state === 'open' || row.state === 'fitted') && <button type="button" disabled={off} className={SECONDARY} aria-label={named('editor.match.openings.keep')} onClick={() => run(() => keepOpening(row))}>{t('editor.match.openings.keep')}</button>}
        {row.state === 'kept' && <button type="button" disabled={off} className={SECONDARY} aria-label={named('editor.match.openings.reopen')} onClick={() => run(() => reopenOpening(row))}>{t('editor.match.openings.reopen')}</button>}
      </div>
    </li>
  );
}
