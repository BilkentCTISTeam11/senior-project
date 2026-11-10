import type { Me } from '@keyif/api-client';
import { catalogCategoryForCaptureKey, getCaptureKeyDef } from '@keyif/scene-schema';
import {
  DETECTOR_CLASSES,
  DETECTOR_LABEL_ONLY_KEYS,
  DETECTOR_SURFACE_LANE_CLASSES,
  DETECTOR_SURFACE_NO_COUNT_CLASSES,
  DETECTOR_SURFACE_ROW_LIMIT,
} from './detectorClasses';
import type { CaptureMeta, SurfaceSuggestion, SurfaceSuggestionItem } from './types';

/**
 * M9-1f B2: validation and selectors for the surface lane's "Masa/raf üstü" rows. The native rows are keys, counts and sizes only; JS
 * never treats them as a placement. Pure and import-light (no store, no API client) so the normaliser and the screens share it.
 */

/** The most class picks handed to the editor in one go (the hand-off of part 2 caps the product list at 8 with the incoming `place`). */
export const SURFACE_PICK_MAX = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

/**
 * Rows the user may see: allowlisted classes whose key is the resolved SURFACE-first key of the JS class table, no label-only keys, no
 * non-finite numbers, at most 12 classes and at most the class limit of items (a class listed twice keeps its first row).
 */
export function normalizeSurfaceSuggestions(raw: unknown): SurfaceSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const rows: SurfaceSuggestion[] = [];
  for (const entry of raw as unknown[]) {
    if (rows.length >= DETECTOR_SURFACE_ROW_LIMIT) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Record<string, unknown>;
    const cls = row.cls;
    if (typeof cls !== 'string' || !own(DETECTOR_SURFACE_LANE_CLASSES, cls) || rows.some((r) => r.cls === cls)) continue;
    const key = DETECTOR_CLASSES[cls];
    if (!key || row.key !== key || DETECTOR_LABEL_ONLY_KEYS.includes(key) || getCaptureKeyDef(key)?.key !== key) continue;
    if (typeof row.approx !== 'boolean' || !finite(row.score) || row.score < 0 || row.score > 1) continue;
    const limit = DETECTOR_SURFACE_LANE_CLASSES[cls]!;
    const items: SurfaceSuggestionItem[] = [];
    for (const raw of Array.isArray(row.items) ? (row.items as unknown[]) : []) {
      if (items.length >= limit) break;
      const item = raw as Record<string, unknown> | null;
      const size = item?.size;
      if (!item || typeof item.id !== 'string' || !UUID.test(item.id) || !finite(item.score) || item.score < 0 || item.score > 1
        || !finite(item.observations) || !Number.isInteger(item.observations) || item.observations < 0
        || !Array.isArray(size) || size.length !== 2 || !size.every((n) => finite(n) && n > 0 && n <= 10)) continue;
      if (items.some((other) => other.id === item.id)) continue;
      items.push({ id: item.id.toLowerCase(), score: item.score, observations: item.observations, size: [size[0] as number, size[1] as number] });
    }
    if (row.approx ? items.length > 0 : items.length === 0) continue; // an exact row has items; a count-only row has none
    // An exact count is the number of listed items; a count-only row keeps its own (0 means "no number").
    const count = row.approx ? (finite(row.count) && Number.isInteger(row.count) && row.count >= 0 && row.count <= 99 ? row.count : 0) : items.length;
    rows.push({ cls, key, count: row.approx && DETECTOR_SURFACE_NO_COUNT_CLASSES.includes(cls) ? 0 : count, approx: row.approx, score: row.score, items });
  }
  return rows;
}

/** The catalogue category of a row, or undefined when its key has none (cushion, small appliance): such a row is not shown. */
export function surfaceRowSlug(row: Pick<SurfaceSuggestion, 'key'>): string | undefined {
  return catalogCategoryForCaptureKey(row.key);
}

export interface SurfacePick { productId: string; name: string }
export interface SurfaceState {
  meta: Pick<CaptureMeta, 'surfaceSuggestions'> | null;
  surfacePicks: Readonly<Record<string, SurfacePick>>;
  surfaceDismissed: readonly string[];
}
/** Rows not dismissed, in native (best-first) order. Catalogue availability is applied by the card, which knows the product counts. */
export function surfaceRows(state: Pick<SurfaceState, 'meta' | 'surfaceDismissed'>): SurfaceSuggestion[] {
  return (state.meta?.surfaceSuggestions ?? []).filter((row) => !state.surfaceDismissed.includes(row.cls));
}
/**
 * The class picks in row order, at most 8, as the hand-off of part 2 consumes them (it prepends the incoming `place` product, dedups, and
 * caps the whole list at 8). A pick whose row was dismissed or is gone is never listed.
 */
export function surfacePickList(state: SurfaceState): { cls: string; productId: string; name: string }[] {
  return surfaceRows(state).flatMap((row) => {
    const pick = state.surfacePicks[row.cls];
    return pick ? [{ cls: row.cls, ...pick }] : [];
  }).slice(0, SURFACE_PICK_MAX);
}

/**
 * OBJECT_PHOTOS is current for the account: the ROOM_DETECTOR flag and capture entitlement (the crop gate of `cropsFlagged`) and an active
 * DETECTOR then OBJECT_PHOTOS consent at the server's required text version (the chain of the server gate). Lane thumbnails are recorded
 * only then; native gets no `surfaceCrops` otherwise.
 */
export function objectPhotosGranted(me: Pick<Me, 'entitlements' | 'consents' | 'consentRequirements'> & { features?: readonly string[] } | undefined): boolean {
  if (!me?.features?.includes('ROOM_DETECTOR') || !me.entitlements?.captureEnabled) return false;
  const current = (type: 'DETECTOR' | 'OBJECT_PHOTOS') => {
    const required = me.consentRequirements?.[type];
    return typeof required === 'number' && (me.consents ?? []).some((c) => c.type === type && !c.withdrawnAt && c.textVersion === required);
  };
  return current('DETECTOR') && current('OBJECT_PHOTOS');
}
