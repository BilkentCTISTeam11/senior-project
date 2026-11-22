/**
 * CV3-09 §4.7 and §4.11 — fitting a storage module under the ceiling (`fitToCeiling`) and the auto-fill plan (`planStorage`,
 * below). Pure; the plan reuses the kitchen planner's chain, span and corner helpers from `runs/plan.ts` (R7), never a copy.
 */
import { isStorageModuleType, type ConfigStorageInteriorDeclaration, type PlacedItemConfig } from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig } from '../config';
import { localCeilingOver } from '../ceilingFit';
import { fitInterior, storageClearOf } from './interior';
import type { TemplateCatalogEntry } from '../templateCatalog';

/** §4.7: the module top stands this far under the lowest ceiling over its footprint (the validation tolerates 1 µm). */
export const CEILING_FIT_GAP = 0.004;

export type CeilingFitRefusal = 'not-storage' | 'revision' | 'height-range' | 'top-box';

/** What `fitToCeiling` reads of a template. */
export type FitEntry = Pick<TemplateCatalogEntry, 'moduleType' | 'revisions' | 'lineCarcass' | 'lineOptions'>;

const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;
const EPS = 1e-6;

/**
 * §4.7: `config` with its height set to `headroom - CEILING_FIT_GAP`, on the template's step (the next lower step), and, when
 * the door (or sliding panel) of that height would exceed its maximum, the smallest declared `topBox` that brings it within
 * (the config's own top box is kept when it already works); the interior is fitted to the new clear height (`fitInterior`).
 * Every candidate must pass `resolveConfig`, so the result is always a buildable config. Refusal when the template has no such
 * revision (`revision`), the module is not a storage module (`not-storage`), the height leaves the template's range
 * (`height-range`: too low a ceiling, or a template that cannot reach it) or no declared top box makes the config buildable (`top-box`).
 * `headroom` is the lowest clear height over the module footprint (`localCeilingOver` less the floor under it).
 */
export function fitToCeiling(
  entry: FitEntry,
  config: PlacedItemConfig,
  headroom: number,
): { config: PlacedItemConfig } | { refusal: CeilingFitRefusal } {
  if (!isStorageModuleType(entry.moduleType)) return { refusal: 'not-storage' };
  const payload = entry.revisions.get(config.templateRev);
  if (!payload) return { refusal: 'revision' };
  const range = payload.params.height;
  const target = headroom - CEILING_FIT_GAP;
  if (!Number.isFinite(target)) return { refusal: 'height-range' };
  const step = range.step !== undefined && range.step > 0 ? range.step : 0.001;
  const height = round4(range.min + Math.floor((target - range.min) / step + 1e-9) * step);
  if (height < range.min - EPS || height > range.max + EPS) return { refusal: 'height-range' };

  const declared: ConfigStorageInteriorDeclaration | undefined = 'interior' in payload ? payload.interior : undefined;
  const topBoxDecl = Object.hasOwn(payload.options, 'topBox') ? payload.options.topBox : undefined;
  const topBoxValues = (topBoxDecl && 'values' in topBoxDecl ? topBoxDecl.values : [0]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
  const current = typeof config.options.topBox === 'number' ? config.options.topBox : typeof topBoxDecl?.default === 'number' ? topBoxDecl.default : 0;
  const candidates = [current, ...topBoxValues.filter((v) => v !== current)];
  const finishes = allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: true });
  const carries = declared !== undefined && entry.moduleType !== 'STORAGE_FILLER' && entry.moduleType !== 'STORAGE_END_PANEL';
  const from = storageClearOf(config, entry.lineCarcass, current);
  const productId = 'fit';

  for (const topBox of candidates) {
    const options = topBoxDecl ? { ...config.options, topBox } : config.options;
    const next: PlacedItemConfig = { ...config, height, options };
    if (carries) {
      const to = storageClearOf(next, entry.lineCarcass, topBox);
      next.interior = fitInterior(config.interior ?? declared.default, { clearW: from.clearW, clearH: from.clearH }, { clearW: to.clearW, clearH: to.clearH }, declared);
    }
    const resolved = resolveConfig(
      { productId, rev: config.templateRev, payload, finishes, carcass: { moduleType: entry.moduleType, line: entry.lineCarcass } },
      next,
      productId,
    );
    if (resolved.ok) return { config: resolved.config };
  }
  return { refusal: 'top-box' };
}

/**
 * The clear height over a floor module's footprint (`localCeilingOver`, review R11: the footprint minimum, slopes and steps
 * included) above the floor under it: `room` ceilings and the module's pose give `headroom` for `fitToCeiling`.
 */
export function storageHeadroom(
  room: Parameters<typeof localCeilingOver>[0],
  pose: { position: { x: number; y: number; z: number }; rotationY: number },
  size: { width: number; depth: number },
): number {
  return localCeilingOver(room, { position: pose.position, rotationY: pose.rotationY, anchor: 'FLOOR' }, size) - pose.position.y;
}
