import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';

/** "Bölge: Salon tezgâh önü" under a cost line that includes design zones (spec §2.4 point 4). Mounted only with the zone editor flag on. */
export function ZoneCostLabel({ zoneIds }: { zoneIds: readonly string[] }) {
  const { t } = useTranslation();
  const layer = useEditorStore((s) => s.scene?.designZones);
  const names = zoneIds.map((id) => {
    const zones = (layer ?? []).filter((z) => z.kind === (layer?.find((q) => q.id === id)?.kind ?? ''));
    const zone = zones.find((z) => z.id === id);
    return zone ? ((zone as { name?: string }).name ?? t('editor.design.zone.defaultName', { n: zones.indexOf(zone) + 1 })) : null;
  });
  const known = names.filter((n): n is string => n !== null);
  if (known.length === 0) return null;
  return (
    <p className="text-xs text-ink-600" data-testid="surface-cost-zone">
      {t('editor.design.cost.zoneLabel', { names: known.join(', ') })}
    </p>
  );
}
