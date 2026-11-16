import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { homeStairs } from '@keyif/scene-engine';
import { StairParamsSchema } from '@keyif/scene-schema';
import { Button } from '../components/ui/Button';
import type { HomeDetail } from './homes.api';

/** P3-6c: the "Merdivenler" card — one row per stair, "Merdiven ekle" disabled with its reason. */
export function stairCardVisible(home: HomeDetail): boolean {
  return home.levels.length >= 2 || home.connections.some((c) => c.kind === 'STAIR');
}

/** Two different levels hold placed, valid rooms. */
export function canAddStair(home: HomeDetail): boolean {
  const levels = new Set(home.spaces.filter((s) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3).map((s) => s.levelId));
  return levels.size >= 2;
}

/** A stair the scan layout seeded (`source` CAPTURE) with measurements is an estimate until the user saves it (a PATCH turns it USER). */
export function isEstimatedStair(c: Pick<HomeDetail['connections'][number], 'kind' | 'source' | 'params'>): boolean {
  return c.kind === 'STAIR' && c.source === 'CAPTURE' && c.params !== null;
}

export function StairsCard({ home, onAdd, onEdit }: { home: HomeDetail; onAdd: () => void; onEdit: (connectionId: string) => void }) {
  const { t } = useTranslation();
  const allowed = canAddStair(home);
  // Sorted by id so the order does not change when a PATCH reorders A/B.
  const stairs = home.connections.filter((c) => c.kind === 'STAIR' && !c.stale).sort((a, b) => a.id.localeCompare(b.id));
  // P3-6h h2.8: the count is HomeStair.warnings (comfort, overlap, ...) without the info notes (floor mismatch).
  const derived = useMemo(() => new Map(homeStairs(home).map((s) => [s.connectionId, s])), [home]);
  const name = (id: string | null) => home.spaces.find((s) => s.id === id)?.room.name ?? t('homes.stairs.unknownSpace');
  return (
    <section aria-labelledby="home-stairs-heading" data-testid="home-stairs" className="mt-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="home-stairs-heading" className="text-sm font-semibold">{t('homes.stairs.heading')}</h2>
        <Button size="sm" variant="secondary" disabled={!allowed} aria-describedby={allowed ? undefined : 'home-stairs-reason'} data-testid="stair-add" onClick={onAdd}>{t('homes.stairs.add')}</Button>
      </div>
      {!allowed && <p id="home-stairs-reason" data-testid="stair-add-reason" className="mt-1 text-xs text-ink-500">{t('homes.stairs.addNeedsLevels')}</p>}
      {stairs.length > 0 && (
        <ul className="mt-2 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
          {stairs.map((c) => {
            const from = name(c.spaceAId), to = name(c.spaceBId);
            const parsed = c.params ? StairParamsSchema.safeParse(c.params) : null;
            const count = parsed?.success ? (derived.get(c.id)?.warnings.filter((w) => w.severity !== 'info').length ?? 0) : 0;
            const rowLabel = t('homes.stairs.rowTitle', { from, to });
            return (
              <li key={c.id} data-testid={`stair-row-${c.id}`} className="flex items-center gap-3 p-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{rowLabel}</span>
                  <span className="block text-xs text-ink-500">
                    {parsed?.success
                      ? [t(`homes.stairs.type.${parsed.data.type}`), t('homes.stairs.summary', { count: parsed.data.steps?.length ?? parsed.data.riserCount, width: Math.round(parsed.data.width * 100) }), count > 0 ? t('homes.stairs.warningCount', { count }) : '', isEstimatedStair(c) ? t('homes.stairs.estimated') : ''].filter(Boolean).join(' · ')
                      : t('homes.stairs.noParams')}
                  </span>
                </span>
                <Button size="sm" variant="secondary" aria-label={t('homes.stairs.editNamed', { from, to })} data-testid={`stair-edit-${c.id}`} onClick={() => onEdit(c.id)}>
                  {parsed?.success ? t('homes.stairs.edit') : t('homes.stairs.enterParams')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
