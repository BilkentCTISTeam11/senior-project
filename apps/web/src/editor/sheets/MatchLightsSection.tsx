import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { placeLightRows } from '../match/matchActions';
import { useEditorStore } from '../editor.store';
import { useDefaultSpotCount } from '../defaultSpotsUi';
import { ceilingLightCounts, type LightRow } from '../match/lightRows';
import { FOCUS_HEADING, PRIMARY, SECONDARY } from './matchSheetStyles';
import { cn } from '../../lib/cn';

/**
 * M9-4 P3 (spec section 5): "Işıklar", the scan's lights as counts. The detector may find fewer lights than there are, so the section says so and
 * points to the light tool. Once a scanned ceiling light (spot, ceiling, chandelier, track) is placed and default spots still stand, "Varsayılan spotları kaldır" is offered: it removes only
 * unchanged default spots (the editor's own action, one undo step) and runs on this tap alone, never by itself. Read-only while stale.
 */
export function MatchLightsSection({ rows, readOnly, onSummary }: { rows: readonly LightRow[]; readOnly: boolean; onSummary: (text: string, undoSteps?: number) => void }) {
  const { t } = useTranslation();
  const defaults = useDefaultSpotCount();
  const ceiling = ceilingLightCounts(rows);
  const offer = ceiling.placed > 0 && defaults > 0;
  const [busy, setBusy] = useState<string | null>(null);
  const place = async (row: LightRow) => {
    if (readOnly || busy) return;
    setBusy(row.cls);
    try {
      const before = useEditorStore.getState().scene?.items.length ?? 0;
      const notes = await placeLightRows(row.choosable);
      const placed = Math.max(0, (useEditorStore.getState().scene?.items.length ?? 0) - before);
      const skipped = Object.keys(notes).length;
      onSummary(skipped > 0 ? t('editor.match.lights.placedSkipped', { placed, skipped }) : t('editor.match.lights.placed', { count: placed }), placed > 0 ? 1 : 0);
    } finally {
      setBusy(null);
    }
  };
  const remove = () => {
    const count = defaults;
    useEditorStore.getState().removeDefaultSpots();
    onSummary(t('editor.match.lights.removed', { count }));
    requestAnimationFrame(() => document.getElementById('match-lights-h')?.focus());
  };
  return (
    <section aria-labelledby="match-lights-h" data-testid="match-lights" className="flex flex-col gap-2">
      <h2 id="match-lights-h" tabIndex={-1} className={cn('text-sm font-semibold text-ink-950', FOCUS_HEADING)}>{t('editor.match.lights.heading')}</h2>
      <ul className="flex flex-col gap-1" aria-label={t('editor.match.lights.list')}>
        {rows.map((r) => (
          <li key={r.cls} data-testid="match-light-row" data-light-class={r.cls} className="flex flex-col items-start gap-1 text-sm text-ink-950">
            <span data-testid="match-light-line">{t(`editor.match.lights.line.${r.cls}`, { n: r.scanned, m: r.placed })}</span>
            {r.choosable.length > 0 ? (
              <button type="button" data-testid="match-light-place" disabled={readOnly} aria-disabled={busy !== null || undefined} className={PRIMARY} onClick={() => void place(r)}>{t('editor.match.lights.place', { count: r.choosable.reduce((n, row) => n + row.entries.filter((e) => !e.mergedInto).length, 0) })}</button>
            ) : r.placed < r.scanned && r.offered === 0 ? (
              <span data-testid="match-light-why" className="text-xs text-ink-700">{t('editor.match.lights.noProduct')}</span>
            ) : null}
          </li>
        ))}
      </ul>
      <p data-testid="match-lights-note" className="text-xs text-ink-700">{t('editor.match.lights.note')}</p>
      {offer && (
        <div className="flex flex-col items-start gap-1">
          <p id="match-lights-remove-why" className="text-xs text-ink-700">{t('editor.match.lights.removeHint', { n: ceiling.scanned, m: ceiling.placed })}</p>
          <button type="button" data-testid="match-lights-remove-defaults" disabled={readOnly} aria-describedby="match-lights-remove-why" className={SECONDARY} onClick={remove}>{t('editor.match.lights.removeSpots')}</button>
        </div>
      )}
    </section>
  );
}
