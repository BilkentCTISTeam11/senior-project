import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Card, SectionLabel } from '../components/ui/Card';
import { Chip } from '../components/ui/Chip';
import { useFootprints, type BuildingLevel, type BuildingUnit } from './buildings.api';
import { boundsOf, footprintPolygons, labelPoint, type PlanPolygon } from './footprint';
import { NorthArrow } from './NorthArrow';
import { northToDegrees } from './northAngle';

const PAD = 1;
export const ringPath = (ring: readonly (readonly [number, number])[]) => `M${ring.map(([x, z]) => `${x.toFixed(3)} ${z.toFixed(3)}`).join('L')}Z`;

/** Read-only plan of one building level: each placed unit's footprint (home frame -> building frame) fitted to the view. */
export function BuildingPlan({ buildingId, levels, units, northAngle }: { buildingId: string; levels: BuildingLevel[]; units: BuildingUnit[]; northAngle: number | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sorted = useMemo(() => [...levels].sort((a, b) => a.sortOrder - b.sortOrder), [levels]);
  const [picked, setLevelId] = useState<string | undefined>();
  const levelId = sorted.some((l) => l.id === picked) ? picked : sorted[0]?.id; // a deleted level falls back to the lowest
  const footprints = useFootprints(buildingId, levelId);

  const byUnit = useMemo(() => {
    const groups = new Map<string, PlanPolygon[]>();
    for (const p of footprintPolygons(footprints.data?.units ?? [])) groups.set(p.homeId, [...(groups.get(p.homeId) ?? []), p]);
    return groups;
  }, [footprints.data]);
  const all = useMemo(() => [...byUnit.values()].flat(), [byUnit]);
  const bounds = boundsOf(all);
  const unitOf = (homeId: string) => units.find((u) => u.homeId === homeId);
  const labelOf = (homeId: string) => {
    const u = unitOf(homeId);
    return u?.unitNo || u?.name || homeId.slice(0, 6);
  };
  const unplaced = units.filter((u) => !u.removed && u.placement === null);
  const level = sorted.find((l) => l.id === levelId);

  const baseWidth = bounds ? bounds.maxX - bounds.minX + 2 * PAD : 0;
  const baseHeight = bounds ? bounds.maxZ - bounds.minZ + 2 * PAD : 0;
  const fontSize = Math.max(baseWidth, baseHeight) / 30;
  // The north arrow (Rev 3 R3-5a, convention in northAngle.ts) sits in a margin to the right of the plan, top-aligned, so it never covers a unit.
  const arrowRadius = northAngle === null ? 0 : Math.max(baseWidth, baseHeight) / 14;
  const arrowSpace = northAngle === null ? 0 : arrowRadius * 3;
  const arrowCentreZ = (bounds?.minZ ?? 0) - PAD + arrowRadius * 1.8; // room above for the letter at the tip
  const width = baseWidth + arrowSpace;
  const height = Math.max(baseHeight, northAngle === null ? 0 : arrowRadius * 3.6);

  return (
    <Card className="space-y-3 p-4" aria-labelledby="plan-title">
      <SectionLabel id="plan-title">{t('buildings.plan.title')}</SectionLabel>
      {sorted.length === 0 ? (
        <p className="text-sm text-ink-500">{t('buildings.plan.noLevels')}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('buildings.plan.levels')}>
            {sorted.map((l) => (
              <Chip key={l.id} active={l.id === levelId} onClick={() => setLevelId(l.id)}>{l.name}</Chip>
            ))}
          </div>
          {footprints.isError && <Alert tone="danger">{t('common.error')}</Alert>}
          {footprints.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {footprints.isSuccess && !bounds && <p className="text-sm text-ink-500" data-testid="plan-empty">{t('buildings.plan.empty')}</p>}
          {bounds && (
            <svg
              role="group"
              aria-labelledby="plan-svg-title plan-svg-desc"
              viewBox={`${bounds.minX - PAD} ${bounds.minZ - PAD} ${width} ${height}`}
              className="max-h-[32rem] w-full rounded-xl border border-ink-200 bg-white"
              data-testid="building-plan"
            >
              <title id="plan-svg-title">{t('buildings.plan.svgTitle', { level: level?.name ?? '' })}</title>
              <desc id="plan-svg-desc">{t('buildings.plan.svgDesc', { count: byUnit.size })}</desc>
              {[...byUnit.entries()].map(([homeId, polys]) => {
                const at = labelPoint(polys);
                const label = labelOf(homeId);
                const open = () => void navigate(`/homes/${homeId}`);
                return (
                  <g
                    key={homeId}
                    role="link"
                    tabIndex={0}
                    aria-label={t('buildings.plan.openUnit', { name: label })}
                    data-testid={`plan-unit-${homeId}`}
                    className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                    onClick={open}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
                  >
                    {polys.map((p, i) => (
                      <path key={i} d={p.rings.map(ringPath).join('')} fillRule="evenodd" className="fill-emerald-500/25 stroke-emerald-600" strokeWidth={fontSize / 12} />
                    ))}
                    {at && (
                      <text x={at[0]} y={at[1]} fontSize={fontSize} textAnchor="middle" dominantBaseline="central" className="fill-ink-950 select-none">{label}</text>
                    )}
                  </g>
                );
              })}
              {bounds && northAngle !== null && (
                <g
                  role="img"
                  aria-label={t('buildings.north.preview', { deg: northToDegrees(northAngle) })}
                  data-testid="plan-north"
                  transform={`translate(${bounds.maxX + PAD + arrowRadius * 1.5} ${arrowCentreZ})`}
                >
                  <NorthArrow radians={northAngle} radius={arrowRadius} fontSize={fontSize * 1.2} />
                </g>
              )}
            </svg>
          )}
          <p className="text-xs text-ink-500">{t('buildings.plan.caption')}</p>
        </>
      )}
      {unplaced.length > 0 && (
        <div data-testid="plan-unplaced">
          <h3 className="text-sm font-medium">{t('buildings.plan.unplacedTitle')}</h3>
          <ul className="mt-1 flex flex-wrap gap-2 text-sm">
            {unplaced.map((u) => (
              <li key={u.homeId} className="rounded-full border border-ink-200 bg-white px-3 py-1">
                <Link className="underline" to={`/homes/${u.homeId}`}>{u.unitNo || u.name}</Link>{' '}
                <span className="text-ink-500">({t('buildings.plan.unplaced')})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
