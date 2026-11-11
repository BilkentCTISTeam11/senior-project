import type { Me } from '@keyif/api-client';
import { catalogCategoryForCaptureKey, getCaptureKeyDef } from '@keyif/scene-schema';
import type { RoomDocument } from '@keyif/scene-schema';
import {
  DETECTOR_CLASSES,
  DETECTOR_LABEL_ONLY_KEYS,
  DETECTOR_SURFACE_LANE_CLASSES,
  DETECTOR_SURFACE_NO_COUNT_CLASSES,
  DETECTOR_SURFACE_ROW_LIMIT,
} from './detectorClasses';
import type { CaptureMeta, SurfaceSuggestion, SurfaceSuggestionItem } from './types';

/**
 * M9-1f B2: validation and selectors for the surface lane's "Masa/raf üstü" rows. The native rows are keys, counts, sizes and a room-local x/z per item; JS
 * never treats them as a placement (the position only tells the user where an item stood). Pure and import-light (no store, no API client) so the normaliser and the screens share it.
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
      const at = item.at;
      // A room-local x/z in metres, rounded to the centimetre; anything else (old scans, a malformed or session-frame-looking value) is dropped and the item stays.
      const local = Array.isArray(at) && at.length === 2 && at.every((n) => finite(n) && Math.abs(n) <= 200) ? [Math.round((at[0] as number) * 100) / 100, Math.round((at[1] as number) * 100) / 100] as [number, number] : undefined;
      items.push({ id: item.id.toLowerCase(), score: item.score, observations: item.observations, size: [size[0] as number, size[1] as number], ...(local ? { at: local } : {}) });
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

/** The catalogue slug for cushions that stand on a bed (pillows). TODO(CV2-22 W0b): `yastik` (under dekorasyon) does not exist in this branch's catalogue data, so cushions keep `kirlent`; set it when the slug ships. */
export const CUSHION_BED_SLUG: string | null = null;

/** The RoomPlan objects a lane item can be placed against (the review plan's `capturedObjects`, room-local metres). */
export type SurfaceObject = Pick<RoomDocument['capturedObjects'][number], 'position' | 'width' | 'depth' | 'rotationY' | 'visible'> & { rawCategory?: string | undefined };
export type SurfaceRelation = 'on' | 'beside' | 'room' | 'unknown';
export interface SurfaceItemPlace {
  /** 1-based, the number of the dot on the plan. */
  n: number;
  id: string;
  at?: [number, number];
  relation: SurfaceRelation;
  /** The RoomPlan category of the nearest object (`sofa`, `table`, ...), for `on` and `beside`. */
  object?: string;
  /** Cushions only: the carrier family, `bed` or `seat` (sofa, chair). */
  carrier?: 'bed' | 'seat';
}
/** Distance from a room-local point to an object's footprint (0 inside), using the plan's `footprintCorners` convention. */
function footprintDistance(at: [number, number], object: SurfaceObject): number {
  const dx = at[0] - object.position.x, dz = at[1] - object.position.z;
  const c = Math.cos(object.rotationY), s = Math.sin(object.rotationY);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(lx) - object.width / 2, 0), Math.max(Math.abs(lz) - object.depth / 2, 0));
}
const ON_TOLERANCE = 0.1;
const BESIDE_MAX = 0.6;
const CUSHION_CARRIER_MAX = 0.3;
const carrierFamily = (rawCategory: string | undefined): 'bed' | 'seat' | undefined => rawCategory === 'bed' ? 'bed' : rawCategory === 'sofa' || rawCategory === 'chair' ? 'seat' : undefined;
/**
 * Where each item of a row stood, against the RoomPlan objects: on one (its footprint, 10 cm tolerance), beside one (within 60 cm), or in
 * the room. A cushion only looks at beds, sofas and chairs (30 cm) and names the carrier family. An item without a position is `unknown`
 * ("konumu bulunamadı"); a count-only row has no items and so no places.
 */
export function surfaceItemPlaces(row: Pick<SurfaceSuggestion, 'cls' | 'items'>, objects: readonly SurfaceObject[]): SurfaceItemPlace[] {
  const cushion = row.cls === 'cushion';
  const candidates = objects.filter((o) => o.visible !== false && (!cushion || carrierFamily(o.rawCategory)));
  return row.items.map((item, i): SurfaceItemPlace => {
    const base = { n: i + 1, id: item.id };
    if (!item.at) return { ...base, relation: 'unknown' };
    let best: { object: SurfaceObject; distance: number; area: number } | undefined;
    for (const object of candidates) {
      const distance = footprintDistance(item.at, object), area = object.width * object.depth;
      if (!best || distance < best.distance - 1e-9 || (Math.abs(distance - best.distance) <= 1e-9 && area < best.area)) best = { object, distance, area };
    }
    const limit = cushion ? CUSHION_CARRIER_MAX : BESIDE_MAX;
    if (!best || best.distance > limit) return { ...base, at: item.at, relation: 'room' };
    const category = best.object.rawCategory?.trim() || undefined;
    const family = carrierFamily(category);
    return { ...base, at: item.at, relation: best.distance <= ON_TOLERANCE ? 'on' : 'beside', ...(category ? { object: category } : {}), ...(cushion && family ? { carrier: family } : {}) };
  });
}
/** The catalogue slug of a row given where its items stood: cushions that all stand on a bed use the pillow slug when it exists, else the row's own slug. */
export function surfaceRowSlugFor(row: SurfaceSuggestion, objects: readonly SurfaceObject[], bedSlug: string | null = CUSHION_BED_SLUG): string | undefined {
  const base = surfaceRowSlug(row);
  if (row.cls !== 'cushion' || !bedSlug || !row.items.length) return base;
  const places = surfaceItemPlaces(row, objects);
  return places.every((p) => p.carrier === 'bed') ? bedSlug : base;
}
/** The dots the plan draws for a row: only items with a position, numbered like their lines. */
export function surfaceMarkers(row: Pick<SurfaceSuggestion, 'items'> | undefined): { n: number; x: number; z: number }[] {
  return (row?.items ?? []).flatMap((item, i) => item.at ? [{ n: i + 1, x: item.at[0], z: item.at[1] }] : []);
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
