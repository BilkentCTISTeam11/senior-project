import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { BuildingLevel, BuildingUnit, RoomSummary, UnitWarning } from './buildings.api';

/**
 * R3-5b: the unit warnings of `GET /buildings/:id` in words, with the numbers the API gives (they are computed once, in the engine's
 * `unitLevelChecks` / `unitOverlaps`, and never block anything), and the "3+1 (tahmini)" hint.
 */

type T = (key: string, options?: Record<string, unknown>) => string;

const nf = (lng: string, digits: number) => new Intl.NumberFormat(lng, { maximumFractionDigits: digits });

/** The numbers of a warning as text, rounded in ONE place (the units table and the 3D card both read it): cm / limit to 0.1 cm, metres and m² to 0.01. */
export function warningNumbers(lng: string, w: Pick<UnitWarning, 'value' | 'limit'>): { cm: string; limitCm: string; value: string; limit: string; area: string } {
  return {
    cm: nf(lng, 1).format(Math.abs((w.value ?? 0) * 100)),
    limitCm: nf(lng, 1).format((w.limit ?? 0.1) * 100),
    value: nf(lng, 2).format(w.value ?? 0),
    limit: nf(lng, 2).format(w.limit ?? 0),
    area: nf(lng, 2).format(w.value ?? 0),
  };
}

/** The text of one warning; an unknown level or unit reads as "a level" / "another unit" instead of an id. */
export function warningText(t: T, lng: string, w: UnitWarning, levels: readonly BuildingLevel[], units: readonly Pick<BuildingUnit, 'homeId' | 'unitNo' | 'name'>[]): string {
  const level = levels.find((l) => l.id === w.levelId)?.name ?? t('buildings.warnings.unknownLevel');
  switch (w.code) {
    case 'ELEVATION_MISMATCH': {
      const n = warningNumbers(lng, w);
      return t((w.value ?? 0) >= 0 ? 'buildings.warnings.elevationHigh' : 'buildings.warnings.elevationLow', { level, cm: n.cm, limit: n.limitCm });
    }
    case 'CLEAR_HEIGHT': {
      const n = warningNumbers(lng, w);
      return t('buildings.warnings.clearHeight', { level, value: n.value, limit: n.limit });
    }
    case 'UNMAPPED_LEVEL':
      return t(w.homeLevelId ? 'buildings.warnings.unmappedHomeLevel' : 'buildings.warnings.unmappedLevel');
    case 'OVERLAP': {
      const other = units.find((u) => u.homeId === w.otherHomeId);
      return t('buildings.warnings.overlap', { level, other: other ? other.unitNo || other.name : t('buildings.warnings.otherUnit'), area: warningNumbers(lng, w).area });
    }
  }
}

/** "3+1 (tahmini)"; the label is the API's own text of the hint. */
export const summaryText = (t: T, summary: RoomSummary): string => t('buildings.warnings.summary', { label: summary.label });

/** The warnings of one unit as a list of chips (nothing when there are none). */
export function UnitWarnings({ warnings, levels, units }: { warnings: readonly UnitWarning[] | undefined; levels: readonly BuildingLevel[]; units: readonly BuildingUnit[] }) {
  const { t, i18n } = useTranslation();
  if (!warnings || warnings.length === 0) return null; // `undefined`: an answer from before the warnings existed
  const lng = i18n.resolvedLanguage ?? 'tr';
  return (
    <ul className="mt-1 space-y-1" aria-label={t('buildings.warnings.title')} data-testid="unit-warnings">
      {warnings.map((w, i) => (
        <li key={`${w.code}-${w.levelId ?? w.homeLevelId ?? ''}-${w.otherHomeId ?? ''}-${i}`} data-warning={w.code}
          className="flex items-start gap-1.5 rounded-lg border border-warning-600/30 bg-warning-600/10 px-2 py-1 text-xs text-warning-600">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{warningText(t, lng, w, levels, units)}</span>
        </li>
      ))}
    </ul>
  );
}
