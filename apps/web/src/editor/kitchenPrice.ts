/**
 * CV3-05a5b — the indicative ("tahmini") price of a scene for the option pickers, and the display rules.
 * Sums stay in integer kuruş excluding KDV (scene-engine `referencePrice`); the KDV factor and the display rounding
 * (₺100 totals, ₺50 deltas) are applied here, once, to the final figure only (spec §5.1, owner decisions 2026-11-07).
 */
import { referencePrice, type ReferencePrice } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, type RateCardV1, type SceneDocument } from '@keyif/scene-schema';
import { dimsOf, type EditorState } from './editor.store';
import { runPartsFor } from './runs';

export type PriceState = Pick<EditorState, 'room' | 'products' | 'templates' | 'customFurnitureBaseline'>;

/** The standard furniture KDV rate shown to consumers ("KDV dahil", market doc §4). */
export const KDV_FACTOR = 1.2;
export const TOTAL_STEP_TRY = 100;
export const DELTA_STEP_TRY = 50;

/** The reference price of `scene` (the scene may be a preview that was never written). */
export function priceOfScene(state: PriceState, scene: SceneDocument, card: RateCardV1 = RENODA_REFERENCE_CARD_V1): ReferencePrice {
  const templates = state.customFurnitureBaseline.templates ?? state.templates;
  const runLines = runPartsFor(state.room, scene, templates, dimsOf(state.products), state.customFurnitureBaseline.runPoses).runLines;
  return referencePrice(scene, state.templates, runLines, card);
}

/** Kuruş excluding KDV → whole lira including KDV, rounded to `step`. Display only. */
export function displayTry(kurus: number, step: number): number {
  const steps = Math.round(Math.abs(kurus * KDV_FACTOR) / 100 / step);
  // Sign-symmetric: +₺25 and −₺25 show equal and opposite figures.
  return Math.sign(kurus) * steps * step + 0;
}

/** The lines of a price that belong to `scope`'s modules and runs (for the picker header total). */
export function scopedTotal(price: ReferencePrice, scene: SceneDocument, scope: { runId?: string; moduleId?: string }, spreadBp: number) {
  const inScope = price.lines.filter((l) => {
    if (scope.moduleId) return l.itemId === scope.moduleId;
    if (scope.runId) return l.runId === scope.runId || (l.itemId !== undefined && scene.items.find((i) => i.id === l.itemId)?.runId === scope.runId);
    return true;
  });
  const mid = inScope.reduce((sum, l) => sum + l.kurus, 0);
  const spread = Math.round((mid * spreadBp) / 10_000);
  return { low: mid - spread, mid, high: mid + spread };
}

/**
 * A whole number as a screen reader should hear it, in the UI language (a Turkish "3.400" is read "three point four" by an
 * English voice). The VISIBLE price keeps `formatPrice`'s tr-TR lira format for every language (one product rule, `aria-hidden`).
 */
export const spokenNumber = (language: string, value: number): string =>
  new Intl.NumberFormat(language.startsWith('tr') ? 'tr-TR' : 'en-US', { maximumFractionDigits: 0 }).format(value);
