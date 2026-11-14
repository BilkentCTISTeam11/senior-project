import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { useDefaultSpotCount } from '../defaultSpotsUi';
import { ceilingLightCounts, type LightRow } from '../match/lightRows';
import { FOCUS_HEADING, SECONDARY } from './matchSheetStyles';
import { cn } from '../../lib/cn';

/**
 * M9-4 P3 (spec section 5): "Işıklar", the scan's lights as counts. The detector may find fewer lights than there are, so the section says so and
 * points to the light tool. Once a scanned ceiling light (spot, ceiling, chandelier, track) is placed and default spots still stand, "Varsayılan spotları kaldır" is offered: it removes only
 * unchanged default spots (the editor's own action, one undo step) and runs on this tap alone, never by itself. Read-only while stale.
 */
export function MatchLightsSection({ rows, readOnly, onSummary }: { rows: readonly LightRow[]; readOnly: boolean; onSummary: (text: string) => void }) {
  const { t } = useTranslation();
  const defaults = useDefaultSpotCount();
  const ceiling = ceilingLightCounts(rows);
  const offer = ceiling.placed > 0 && defaults > 0;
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
          <li key={r.cls} data-testid="match-light-row" data-light-class={r.cls} className="text-sm text-ink-950">{t(`editor.match.lights.line.${r.cls}`, { n: r.scanned, m: r.placed })}</li>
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
