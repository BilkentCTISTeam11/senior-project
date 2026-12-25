import { planSheetToSvg, type PlanFurnitureInput } from '@keyif/scene-engine';
import type { HomeDetail } from '../rooms/homes.api';
import { buildPlanSheets, defaultZeroLevel } from '../rooms/planExport';

export interface PresentationPlans {
  plans: { level: string; svg: string }[];
  /** Levels that fit neither A3 1/50 nor A3 1/100: left out, and the form names them. */
  skipped: string[];
}

/**
 * PRO-V1-5 (D5): the furniture plan sheet of each level of the set's home, built with the v1-4 code (A3 at 1/50, else 1/100)
 * and turned into SVG, so the client sees the sheet the designer would print. Fully vector; the API checks the files again.
 */
export function buildPresentationPlans(
  home: HomeDetail,
  furniture: PlanFurnitureInput,
  fields: { project: string; client: string; drawnBy: string; date: Date },
): PresentationPlans {
  const levels = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const zero = defaultZeroLevel(home);
  const plans: PresentationPlans['plans'] = [];
  const skipped: string[] = [];
  for (const level of levels) {
    let svg: string | null = null;
    for (const scale of [50, 100] as const) {
      const built = buildPlanSheets(
        home,
        [level.id],
        zero,
        home.outerWallThickness ?? null,
        { kind: 'furniture', paper: 'A3', scale, ...fields, revision: '' },
        { furniture },
      );
      if (built.ok && built.sheets[0]) {
        svg = planSheetToSvg(built.sheets[0]);
        break;
      }
    }
    if (svg) plans.push({ level: level.name, svg });
    else skipped.push(level.name);
  }
  return { plans: plans.slice(0, 8), skipped: [...skipped, ...plans.slice(8).map((p) => p.level)] };
}
