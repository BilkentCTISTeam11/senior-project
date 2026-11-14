import type { Me } from '@keyif/api-client';
import { DetectionSummaryInputSchema, getCaptureKeyDef, LANE_CANDIDATE_CLASSES, LANE_CARRIER_CATEGORIES, matchCategoryForCaptureKey } from '@keyif/scene-schema';
import type { DetectionSummaryInput, RoomDocument } from '@keyif/scene-schema';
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

/**
 * The catalogue category of a row (the suggestion table: lane rows only suggest, they never replace), or undefined when its key has none: such a
 * row is not shown. M9-1f B1: this is the match lookup, so a cushion row suggests `kirlent` (the editor table has no entry for it).
 */
export function surfaceRowSlug(row: Pick<SurfaceSuggestion, 'key'>): string | undefined {
  return matchCategoryForCaptureKey(row.key);
}

/** The catalogue slug for cushions that stand on a bed (pillows). TODO(CV2-22 W0b): `yastik` (under dekorasyon) does not exist in this branch's catalogue data, so cushions keep `kirlent`; set it when the slug ships. */
export const CUSHION_BED_SLUG: string | null = null;

/** The RoomPlan objects a lane item can be placed against (the review plan's `capturedObjects`, room-local metres). */
export type SurfaceObject = Pick<RoomDocument['capturedObjects'][number], 'position' | 'width' | 'depth' | 'rotationY' | 'visible'> & { rawCategory?: string | undefined };
export type SurfaceRelation = 'on' | 'beside' | 'room' | 'unknown';
/** RoomPlan categories (`rawCategory`) a lane class may rest on (shared with the API and the matcher). Classes not listed never get a carrier. */
export const SURFACE_CARRIER_CATEGORIES: Readonly<Record<string, readonly string[]>> = LANE_CARRIER_CATEGORIES;
/** M9-1f B1: an item resting on a RoomPlan carrier: its index in the review `capturedObjects`, the carrier's category and the item in the carrier's own frame. */
export interface SurfaceCarrierLink {
  index: number;
  category: string;
  /** Metres, whole centimetres: `[dx cos - dz sin, dx sin + dz cos]` with `dx,dz` the offset from the carrier centre and the angle the carrier's `rotationY`. */
  local: [number, number];
}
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
  /** The carrier this item rests on (only when the caller says which objects survive into the payload). */
  link?: SurfaceCarrierLink;
}
/** Distance from a room-local point to an object's footprint (0 inside), using the plan's `footprintCorners` convention. */
function footprintDistance(at: [number, number], object: SurfaceObject): number {
  const dx = at[0] - object.position.x, dz = at[1] - object.position.z;
  const c = Math.cos(object.rotationY), s = Math.sin(object.rotationY);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(lx) - object.width / 2, 0), Math.max(Math.abs(lz) - object.depth / 2, 0));
}
const ON_TOLERANCE = 0.1;
const LINK_TOLERANCE = 0.1;
const BESIDE_MAX = 0.6;
const CUSHION_CARRIER_MAX = 0.3;
const carrierFamily = (rawCategory: string | undefined): 'bed' | 'seat' | undefined => rawCategory === 'bed' ? 'bed' : rawCategory === 'sofa' || rawCategory === 'chair' ? 'seat' : undefined;
/**
 * Where each item of a row stood, against the RoomPlan objects: on one (its footprint, 10 cm tolerance), beside one (within 60 cm), or in
 * the room. A cushion only looks at beds, sofas and chairs (30 cm) and names the carrier family. An item without a position is `unknown`
 * ("konumu bulunamadı"); a count-only row has no items and so no places.
 */
export function surfaceItemPlaces(row: Pick<SurfaceSuggestion, 'cls' | 'items'>, objects: readonly SurfaceObject[], options: { carriers?: { has(index: number): boolean } } = {}): SurfaceItemPlace[] {
  const cushion = row.cls === 'cushion';
  const candidates = objects.filter((o) => o.visible !== false && (!cushion || carrierFamily(o.rawCategory)));
  const carrierClasses = own(SURFACE_CARRIER_CATEGORIES, row.cls) ? SURFACE_CARRIER_CATEGORIES[row.cls] : undefined;
  return row.items.map((item, i): SurfaceItemPlace => {
    const base = { n: i + 1, id: item.id };
    if (!item.at) return { ...base, relation: 'unknown' };
    let best: { object: SurfaceObject; distance: number; area: number } | undefined;
    for (const object of candidates) {
      const distance = footprintDistance(item.at, object), area = object.width * object.depth;
      if (!best || distance < best.distance - 1e-9 || (Math.abs(distance - best.distance) <= 1e-9 && area < best.area)) best = { object, distance, area };
    }
    const link = options.carriers && carrierClasses ? carrierLink(item.at, objects, options.carriers, carrierClasses) : undefined;
    const limit = cushion ? CUSHION_CARRIER_MAX : BESIDE_MAX;
    if (!best || best.distance > limit) return { ...base, at: item.at, relation: 'room', ...(link ? { link } : {}) };
    const category = best.object.rawCategory?.trim() || undefined;
    const family = carrierFamily(category);
    return { ...base, at: item.at, relation: best.distance <= ON_TOLERANCE ? 'on' : 'beside', ...(category ? { object: category } : {}), ...(cushion && family ? { carrier: family } : {}), ...(link ? { link } : {}) };
  });
}
/**
 * M9-1f B1: the carrier of one lane item. Candidates are only the objects that survive into the payload (`carriers`: review indices that are
 * visible, not converted, not suggested and not a bulkhead) of a carrier category for the class; the nearest within 10 cm of its footprint
 * wins (ties: the smaller). `rawCategory` is read as saved (it survives a user retype). Items beside or away from any carrier get none.
 */
function carrierLink(at: [number, number], objects: readonly SurfaceObject[], carriers: { has(index: number): boolean }, categories: readonly string[]): SurfaceCarrierLink | undefined {
  let best: { index: number; distance: number; area: number } | undefined;
  for (const [index, object] of objects.entries()) {
    if (!carriers.has(index) || object.visible === false || !object.rawCategory || !categories.includes(object.rawCategory)) continue;
    const distance = footprintDistance(at, object), area = object.width * object.depth;
    if (distance > LINK_TOLERANCE + 1e-9) continue;
    if (!best || distance < best.distance - 1e-9 || (Math.abs(distance - best.distance) <= 1e-9 && area < best.area)) best = { index, distance, area };
  }
  if (!best) return undefined;
  const object = objects[best.index]!;
  const dx = at[0] - object.position.x, dz = at[1] - object.position.z;
  const c = Math.cos(object.rotationY), s = Math.sin(object.rotationY);
  const round = (n: number) => Math.round(n * 100) / 100 || 0;
  return { index: best.index, category: object.rawCategory!, local: [round(dx * c - dz * s), round(dx * s + dz * c)] };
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
  /** M9-1f B1: the classes the card actually showed (after the slug and catalogue checks); recorded by the card. */
  surfaceShown?: readonly string[];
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

/**
 * M9-1f B1: the account may send a `detectionSummary`: the ROOM_DETECTOR flag and an active DETECTOR consent at the server's required text
 * version. Weaker than `objectPhotosGranted` (no photos are involved) and the same chain as the server's DETECTOR gate.
 */
export function detectionSummaryAllowed(me: Pick<Me, 'consents' | 'consentRequirements'> & { features?: readonly string[] } | undefined): boolean {
  if (!me?.features?.includes('ROOM_DETECTOR')) return false;
  const required = me.consentRequirements?.DETECTOR;
  return typeof required === 'number' && (me.consents ?? []).some((c) => c.type === 'DETECTOR' && !c.withdrawnAt && c.textVersion === required);
}

/** The rows the user saw and kept: shown by the card (`surfaceShown`) and not dismissed, in native order. */
export function shownSurfaceRows(state: Pick<SurfaceState, 'meta' | 'surfaceDismissed' | 'surfaceShown'>): SurfaceSuggestion[] {
  const shown = state.surfaceShown ?? [];
  return surfaceRows(state).filter((row) => shown.includes(row.cls));
}

/** Review S3: a row is described in the summary only when the matcher consumes its class and it has items. */
const summaryRow = (row: Pick<SurfaceSuggestion, 'cls' | 'items'>): boolean => LANE_CANDIDATE_CLASSES.includes(row.cls) && row.items.length > 0;

/**
 * The capture body's `detectionSummary` (input form): for each shown, not dismissed row its key, count and items (id, size) and, for an
 * item on a carrier that survives into the payload, `carrierIndex` (the carrier's index in the PAYLOAD `capturedObjects`, via `carriers`:
 * review index -> payload index) and the carrier-local offset. Keys and numbers only. Each row is validated on its own: a row that fails
 * the shared schema is retried without its carrier links, then dropped (one console.warn with the issue path); undefined when nothing is left
 * or the whole still fails (never throws: a summary is a courtesy of the scan). Review S3 (minimisation): only rows of a matcher candidate class
 * (`LANE_CANDIDATE_CLASSES`) that have items are sent; count-only rows and the classes nothing consumes (box, trash_can, hob, security_camera,
 * smoke_detector) never leave the phone.
 */
export function buildDetectionSummary(allRows: readonly SurfaceSuggestion[], objects: readonly SurfaceObject[], carriers: ReadonlyMap<number, number>): DetectionSummaryInput | undefined {
  const rows = allRows.filter(summaryRow);
  if (!rows.length) return undefined;
  const lane = rows.map((row) => {
    const places = surfaceItemPlaces(row, objects, { carriers });
    return {
      cls: row.cls, key: row.key, count: row.count, approx: row.approx,
      items: row.items.map((item, i) => {
        const link = places[i]?.link;
        const carrierIndex = link ? carriers.get(link.index) : undefined;
        return { id: item.id, size: [item.size[0], item.size[1]] as [number, number], ...(link && carrierIndex !== undefined ? { carrierIndex, local: link.local } : {}) };
      }),
    };
  });
  // Per row: one long `storage` run (a `local` over 5 m) or one row that fails its class limit must not take every other row (and every
  // chip key) with it. A failing row is retried without its carrier links, then dropped; one console.warn names the first issue path.
  const issues: string[] = [];
  const failure = (cls: string, error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }) => {
    const issue = error.issues[0];
    issues.push(`${cls}: ${issue ? `${issue.path.slice(2).map(String).join('.') || 'row'} ${issue.message}` : 'invalid'}`);
  };
  const kept: (typeof lane)[number][] = [];
  for (const candidate of lane) {
    const first = DetectionSummaryInputSchema.safeParse({ version: 1, lane: [candidate] });
    if (first.success) { kept.push(candidate); continue; }
    failure(candidate.cls, first.error);
    const plain = { ...candidate, items: candidate.items.map(({ id, size }) => ({ id, size })) };
    if (DetectionSummaryInputSchema.safeParse({ version: 1, lane: [plain] }).success) kept.push(plain);
  }
  const parsed = kept.length ? DetectionSummaryInputSchema.safeParse({ version: 1, lane: kept }) : undefined;
  if (parsed && !parsed.success) failure('summary', parsed.error);
  if (issues.length) console.warn(`[detectionSummary] dropped: ${issues.join('; ')}`);
  return parsed?.success ? parsed.data : undefined;
}

export interface SurfaceHandoffItem { productId: string; key?: string }
/** At most this many linked items of one class become keyed chips. */
export const SURFACE_LINKED_PER_CLASS = 3;
/**
 * The class picks as hand-off items (M9-1f B1): a picked class with items resting on a carrier becomes one keyed chip per linked item
 * (`s-<cluster id>`, at most 3 per class); a class with no linked item stays one unkeyed entry (the B2 rule). `keyed: false` (no summary
 * reached the server) keeps every class unkeyed. At most 8 entries in total, in row order; every picked class keeps at least one entry and the
 * extra linked items are dealt round-robin (so four classes with three linked items each give two chips each, not three, three, two and none).
 */
export function surfaceHandoffItems(state: SurfaceState, objects: readonly SurfaceObject[], carriers: { has(index: number): boolean }, keyed = true): SurfaceHandoffItem[] {
  const classes = surfacePickList(state).map((pick) => {
    const row = surfaceRows(state).find((r) => r.cls === pick.cls);
    const linked = keyed && row && summaryRow(row) ? surfaceItemPlaces(row, objects, { carriers }).filter((place) => place.link).slice(0, SURFACE_LINKED_PER_CLASS) : [];
    const entries: SurfaceHandoffItem[] = linked.length ? linked.map((place) => ({ productId: pick.productId, key: `s-${place.id}` })) : [{ productId: pick.productId }];
    return entries;
  });
  // Every picked class keeps at least one entry (at most 8 classes); the extras of the linked classes are dealt round-robin, in row order, up to 8 in total.
  const taken = classes.map(() => 1);
  let spare = SURFACE_PICK_MAX - classes.length;
  for (let progressed = true; progressed && spare > 0;) {
    progressed = false;
    for (let i = 0; i < classes.length && spare > 0; i += 1) {
      if (taken[i]! < classes[i]!.length) { taken[i] = taken[i]! + 1; spare -= 1; progressed = true; }
    }
  }
  return classes.flatMap((entries, i) => entries.slice(0, taken[i]));
}
