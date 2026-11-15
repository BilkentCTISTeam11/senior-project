import type { Vec2 } from '@keyif/scene-schema';
import { CEILING_MAX, CEILING_VERTEX_BUDGET, RAISED_MAX, RAISED_VERTEX_BUDGET, normalizeHoleWinding } from '@keyif/scene-engine';

/**
 * LV-8a step 2: the server side of the area lists of a room PATCH. Pure functions (no I/O), used by `RoomsService`.
 *
 * Two kinds of clients send these lists:
 *  - MARKED clients (`UpdateRoomDto.shapes` >= 2) know `polygon, holes, split, bandSplit, groupId, preset, transition` and send the
 *    FULL list: the payload is the list (membership and key-restore guards are off).
 *  - UNMARKED clients (older web tabs, the shipped phone build) hold at most one area per list and drop keys they do not know:
 *    the guards below restore what they would otherwise destroy (LV-8a §9 table).
 */

export type AreaKind = 'raised' | 'ceiling';

/** The part of a stored area the guards read. Stored documents satisfy it (zod output). */
export interface StoredArea {
  id: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  polygon?: Vec2[];
  holes?: Vec2[][];
  split?: unknown;
  bandSplit?: unknown;
  groupId?: string;
  preset?: unknown;
}

/** True when `a` is a number within 1 mm of `b`. */
export const nearMm = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) <= 0.001 + 1e-9;

/** True when `a` is within 1 mm of the stored `b`, or equals `b` rounded to the centimetre (the web draft's precision). */
export const nearStored = (a: unknown, b: number) =>
  nearMm(a, b) || (typeof a === 'number' && Math.abs(a - Math.round(b * 100) / 100) <= 1e-6);

/** Deep equality at centimetre precision (numbers by `nearStored`, `null` equals `undefined`), for outlines, holes and lines. */
export function looseEqual(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (typeof a === 'number') return typeof b === 'number' && (nearStored(a, b) || nearStored(b, a));
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => looseEqual(v, b[i]));
  if (typeof a === 'object') {
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => looseEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

const isPair = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n));
const isHoleList = (h: unknown) => Array.isArray(h) && h.every((ring) => Array.isArray(ring) && ring.every(isPair));

const holesEqual = (a: unknown, b: unknown): boolean =>
  // Malformed holes are "not equal" (the schema parse answers 400); normalising them would throw.
  (a == null || isHoleList(a)) && (b == null || isHoleList(b)) &&
  looseEqual(
    Array.isArray(a) ? normalizeHoleWinding(a as Vec2[][]) : a,
    Array.isArray(b) ? normalizeHoleWinding(b as Vec2[][]) : b,
  );

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const rectNear = (a: Record<string, unknown>, s: StoredArea) =>
  nearStored(a.x, s.x) && nearStored(a.z, s.z) && nearStored(a.width, s.width) && nearStored(a.depth, s.depth);

export interface AreaListContext {
  kind: AreaKind;
  /** The payload carries the `shapes` marker: it is the full list. */
  marked: boolean;
  /** The areas of the stored document, as stored. */
  stored: readonly StoredArea[];
  /**
   * The stored areas in every coordinate frame a client may have used, in priority order: as stored (the client edited in place)
   * and shifted by the incoming polygon's minimum corner (the client translated everything). One entry when no polygon is sent.
   * The LAST entry is the frame the kept areas are taken from (the same one the "list not sent" path uses).
   */
  frames: readonly (readonly StoredArea[])[];
  /**
   * Ceiling only: an unmarked payload with an EMPTY list keeps every stored area (old web in frame mode sends `ceilingAreas: []`
   * with a frame object, or with `ceilingFrame: null` while a frame is stored).
   */
  emptyKeepsAll?: boolean;
  /** Called for an unmarked list of more than one item with several stored areas (a list-aware client forgot the marker). */
  onUnmarkedFullList?: () => void;
}

/** `split: null` means "plain rectangle". See `resolveSplitNull`. */
function resolveSplitNull(item: unknown, stored: readonly StoredArea[]): unknown {
  if (!isObject(item) || item.split !== null) return item;
  const match = stored.find((s) => s.id === item.id);
  // Only a stored same-id area WITHOUT `split` (a free polygon, ring, band or rectangle) keeps its outline: the null is then the
  // old web's "no line" on an unchanged row. With a stored split, or no stored match, `stripNullSplit` removes `split` and `polygon`.
  if (!match || match.split !== undefined) return item;
  const { split: _cleared, ...rest } = item;
  return rest;
}

const DISPLAY_KEYS = ['groupId', 'preset'] as const;

function withoutDisplayKeys(a: Record<string, unknown>): Record<string, unknown> {
  if (!DISPLAY_KEYS.some((k) => k in a)) return a;
  const copy = { ...a };
  for (const k of DISPLAY_KEYS) delete copy[k];
  return copy;
}

/** Fills in the keys an older client dropped; the payload's own values (elevation above all) always win. */
function fillFrom(a: Record<string, unknown>, m: StoredArea, keys: readonly (keyof StoredArea)[]): Record<string, unknown> {
  const copy = { ...a };
  for (const k of keys) if (m[k] !== undefined && copy[k] === undefined) copy[k] = m[k];
  return copy;
}

/**
 * The key-restore rows of the §9 table, for ONE unmarked item.
 *  - no outline key: the rectangle equals a stored same-id area's bounding rectangle at cm precision (and `split` is undefined, or
 *    null while the stored area has none): restore polygon, holes, split, bandSplit, groupId, preset (a ring re-sent as its bounding
 *    rectangle; an old client that rounds to centimetres).
 *  - `polygon` equal to the stored one at cm precision: restore holes, bandSplit, groupId, preset it dropped.
 *  - geometry differs from the stored same-id area (a user edit): nothing restored, `groupId` / `preset` dropped (detach).
 */
function restoreKeys(item: unknown, ctx: AreaListContext): unknown {
  if (!isObject(item)) return item;
  const sameId = ctx.frames.flatMap((frame) => frame.filter((s) => s.id === item.id));
  if (sameId.length === 0) return item; // a new area from an old client: nothing to restore, nothing to compare
  const hasLine = isObject(item.split) || item.bandSplit !== undefined;
  const hasOutline = item.polygon !== undefined || item.holes !== undefined || hasLine;
  if (!hasOutline) {
    // `split: null` here means the stored same-id area has a split: the user turned it into a plain rectangle.
    if (item.split === null) return withoutDisplayKeys(item);
    for (const frame of ctx.frames) {
      const m = frame.find((s) => s.id === item.id && rectNear(item, s));
      if (!m) continue;
      // Before LV-8a only stepped areas were restored. A stored free ceiling polygon of a one-area room keeps its old behaviour
      // (a stale rectangle replaces it); a raised free polygon never existed before, and with several areas the old rule is moot.
      const withOutline = m.split !== undefined || m.bandSplit !== undefined || m.holes !== undefined || ctx.kind === 'raised' || ctx.stored.length > 1;
      const restored = fillFrom(item, m, ['holes', 'split', 'bandSplit', 'groupId', 'preset']);
      // The restored outline brings its own bounding rectangle (a cm-rounded one would not match the polygon of a free shape).
      return withOutline && m.polygon !== undefined
        ? { ...restored, polygon: m.polygon, x: m.x, z: m.z, width: m.width, depth: m.depth }
        : restored;
    }
    return withoutDisplayKeys(item);
  }
  if (item.polygon !== undefined) {
    for (const frame of ctx.frames) {
      const m = frame.find((s) => s.id === item.id && looseEqual(item.polygon, s.polygon));
      if (!m) continue;
      const unchanged =
        (item.holes === undefined || holesEqual(item.holes, m.holes)) &&
        (item.bandSplit === undefined || looseEqual(item.bandSplit, m.bandSplit)) &&
        (!isObject(item.split) || looseEqual(item.split, m.split));
      if (!unchanged) return withoutDisplayKeys(item);
      // Never restore a second shape description next to one the payload carries (that would be RAISED_SHAPE_CONFLICT).
      const keys: (keyof StoredArea)[] = ['groupId', 'preset'];
      if (!hasLine) keys.push('holes', 'bandSplit');
      return fillFrom(item, m, keys);
    }
    return withoutDisplayKeys(item);
  }
  return item;
}

/**
 * The list a PATCH stores for `raisedAreas` / `ceilingAreas`, from the payload and the stored areas (§9 of LV-8a-many-zones-editors).
 *
 *  1. `split: null` (marked or not): see `resolveSplitNull`; holes, bandSplit, groupId, preset, origin are never stripped by it.
 *  2. Marked: the payload is the full list; nothing else here.
 *  3. Unmarked and the room stores at most one area: today's behaviour (the payload is the list), plus the key restore.
 *  4. Unmarked, the room stores several areas, and the payload has at most one item: the item replaces the stored area with the same
 *     id in place (else `stored[0]`, an old client holds `raisedAreas[0]`); the other stored areas are kept in order. With `emptyKeepsAll` an empty payload keeps all.
 *  5. Unmarked, more than one item: the payload is the full list (`onUnmarkedFullList` is told).
 */
export function resolveAreaList(incoming: unknown, ctx: AreaListContext): unknown {
  if (!Array.isArray(incoming)) return incoming;
  const items = incoming.map((item: unknown) => resolveSplitNull(item, ctx.stored));
  if (ctx.marked) return items;
  const kept = ctx.frames[ctx.frames.length - 1] ?? ctx.stored;
  if (ctx.stored.length > 1) {
    if (items.length > 1) ctx.onUnmarkedFullList?.();
    else if (items.length === 0 && ctx.emptyKeepsAll) return [...kept];
    else if (items.length === 0) return kept.slice(1);
    else {
      // One item: it replaces the stored area with its id, in place; an unknown id (a new area) replaces stored[0].
      const restored = restoreKeys(items[0], ctx);
      const sentId = isObject(restored) ? restored.id : undefined;
      const found = kept.findIndex((s) => s.id === sentId);
      const index = found < 0 ? 0 : found;
      return kept.map((s, i) => (i === index ? restored : s));
    }
  }
  return items.map((item) => restoreKeys(item, ctx));
}

/** The `shapes` marker value that means "this client knows ceiling `holes`" (LV-8b §7). */
export const CEILING_HOLES_SHAPES = 3;

export interface CeilingHolesGuard {
  /** The ceiling list to store: an unchanged ring restored by id, a ring whose outline changed stripped of its holes. */
  list: unknown;
  /** Set when a client below `shapes: 3` tried to create or change a ring: the id of the first such area. */
  refusedAreaId?: string;
}

/**
 * LV-8b §7: the ceiling `holes` rule for a client that does NOT send `shapes: 3` (an unmarked old client, or an 8a client with
 * `shapes: 2`). Runs after `resolveAreaList`, on the resolved list, trying both frames of the stored areas.
 *  - holes equal to the stored same-id holes (cm precision, either winding): an unchanged ring. Kept when the outline is unchanged,
 *    dropped when the outline changed (a user edit: the ring is no longer valid for that client);
 *  - no holes, same id, the stored area is a ring and the outline is unchanged (`polygon` equal at 1 cm, or the rectangle equals the
 *    bounding rectangle): the holes (and the outline of a rectangle re-send) are restored from the stored area;
 *  - any other holes (new or changed): refused (`refusedAreaId`), the client cannot make a ring.
 * A client with `shapes >= 3` is never touched: the list is the full list and holes pass through.
 */
export function guardCeilingHoles(
  list: unknown,
  ctx: { shapes?: number; frames: readonly (readonly StoredArea[])[] },
): CeilingHolesGuard {
  if (!Array.isArray(list) || (ctx.shapes !== undefined && ctx.shapes >= CEILING_HOLES_SHAPES)) return { list };
  let refusedAreaId: string | undefined;
  const items = list.map((item: unknown) => {
    if (!isObject(item)) return item;
    const sameId = ctx.frames.flatMap((frame) => frame.filter((s) => s.id === item.id));
    const sent = Array.isArray(item.holes) && item.holes.length > 0;
    if (sent) {
      const unchanged = sameId.find((s) => (s.holes?.length ?? 0) > 0 && holesEqual(item.holes, s.holes));
      if (!unchanged) {
        refusedAreaId ??= typeof item.id === 'string' ? item.id : '';
        return item;
      }
      if (item.polygon === undefined || looseEqual(item.polygon, unchanged.polygon)) return item;
      const { holes: _dropped, ...rest } = item; // the outline changed: a user edit drops the ring's holes
      return rest;
    }
    const ring = sameId.find(
      (s) => (s.holes?.length ?? 0) > 0 && (item.polygon !== undefined ? looseEqual(item.polygon, s.polygon) : item.split === undefined && rectNear(item, s)),
    );
    if (!ring) {
      if (item.holes === undefined) return item;
      const { holes: _empty, ...rest } = item; // `holes: []` is "none"
      return rest;
    }
    const restored = { ...item, holes: ring.holes };
    return item.polygon === undefined && ring.polygon !== undefined
      ? { ...restored, polygon: ring.polygon, x: ring.x, z: ring.z, width: ring.width, depth: ring.depth }
      : restored;
  });
  return { list: items, ...(refusedAreaId !== undefined ? { refusedAreaId } : {}) };
}

/** LV-4m-2: `split: null` on an incoming area means "plain rectangle": drops it and any `polygon`. Runs after `resolveAreaList`. */
export function stripNullSplit(input: unknown): unknown {
  if (!Array.isArray(input)) return input;
  return input.map((item: unknown) => {
    if (!isObject(item) || item.split !== null) return item;
    const { split: _cleared, polygon: _polygon, ...rest } = item;
    return rest;
  });
}

/** LV-8a: `groupId: null` / `preset: null` mean "detach" (stripped like `transition: null`; the schema accepts neither null). */
export function stripNullDisplay(input: unknown): unknown {
  if (!Array.isArray(input)) return input;
  return input.map((item: unknown) => {
    if (!isObject(item) || (item.groupId !== null && item.preset !== null)) return item;
    const copy = { ...item };
    if (copy.groupId === null) delete copy.groupId;
    if (copy.preset === null) delete copy.preset;
    return copy;
  });
}

export interface AreaCapIssue {
  code: 'TOO_MANY_RAISED_AREAS' | 'TOO_MANY_CEILING_AREAS' | 'AREA_ID_DUPLICATE';
  message: string;
}

/**
 * The cap check on the list as SENT, before any parse or derive (a 32/64-area list must not cost a derive per area when it is
 * refused): the area count, then the corner total of every outline and hole sent (a rectangle counts 4).
 * Same codes and texts as the engine validators, which recount the stored shapes afterwards.
 */
export function areaCapIssue(kind: AreaKind, input: unknown): AreaCapIssue | null {
  if (!Array.isArray(input)) return null;
  const raised = kind === 'raised';
  const max: number = raised ? RAISED_MAX : CEILING_MAX;
  const code = raised ? 'TOO_MANY_RAISED_AREAS' : 'TOO_MANY_CEILING_AREAS';
  const what = raised ? 'raised floor' : 'dropped ceiling';
  if (input.length > max) {
    return { code, message: max === 1 ? `Only one ${what} area is supported.` : `At most ${max} ${what} areas are supported.` };
  }
  const budget = raised ? RAISED_VERTEX_BUDGET : CEILING_VERTEX_BUDGET;
  let corners = 0;
  for (const item of input as unknown[]) {
    if (!isObject(item)) continue;
    corners += Array.isArray(item.polygon) ? item.polygon.length : 4;
    // LV-8b: a ceiling ring's holes count in the 2048 budget too (the engine recounts the stored shapes).
    if (Array.isArray(item.holes)) {
      for (const hole of item.holes) corners += Array.isArray(hole) ? hole.length : 0;
    }
  }
  if (corners > budget) {
    return {
      code,
      message: `The ${raised ? 'raised' : 'dropped ceiling'} areas have ${corners} corners in total; at most ${budget} are supported.`,
    };
  }
  const seen = new Set<unknown>();
  for (const item of input as unknown[]) {
    if (!isObject(item) || typeof item.id !== 'string') continue;
    if (seen.has(item.id)) return { code: 'AREA_ID_DUPLICATE', message: `Two ${what} areas share the id ${item.id}.` };
    seen.add(item.id);
  }
  return null;
}

/**
 * The capture routes (`POST /rooms/capture`, `POST /homes/capture/rooms`) take at most this many raised and ceiling areas: the phone
 * review (`HomeRoomOpenings`) still reads `ceilingAreas[0]` only. Raise with LV-3 / LV-5b-d once the phone readers are per area.
 * The editor routes keep `RAISED_MAX` / `CEILING_MAX` (32 / 64).
 */
export const CAPTURE_AREA_MAX = 1;

/** Why a capture payload's area lists are refused (named `CAPTURE_AREAS_UNSUPPORTED`), or null. No holes, no preset, no group, no slab thickness. */
export function captureAreaIssue(raised: unknown, ceiling: unknown, frame?: unknown): string | null {
  // LV-3s §5: a frame is the ceiling concept of a capture; it does not come with a ceiling area.
  if (frame !== undefined && frame !== null && Array.isArray(ceiling) && ceiling.length > 0)
    return 'A capture carries either a ceiling frame or a ceiling area, not both.';
  for (const [name, list] of [['raisedAreas', raised], ['ceilingAreas', ceiling]] as const) {
    if (!Array.isArray(list)) continue;
    if (list.length > CAPTURE_AREA_MAX) return `A capture carries at most ${CAPTURE_AREA_MAX} area in ${name}.`;
    for (const item of list) {
      if (isObject(item) && (item.holes !== undefined || item.preset !== undefined || item.groupId !== undefined))
        return `A capture area in ${name} cannot carry holes, a preset or a group.`;
      // LV-8d-3: a scan cannot observe a slab's thickness (a cloud or a cove lip is a design choice).
      if (isObject(item) && item.thickness !== undefined) return `A capture area in ${name} cannot carry a slab thickness.`;
    }
  }
  if (isObject(frame) && Array.isArray(frame.profile) && frame.profile.some((e: unknown) => isObject(e) && e.thickness !== undefined))
    return 'A capture ceiling frame cannot carry a slab thickness.';
  return null;
}

// ───────────────────────── LV-3s: provenance (`origin`) ─────────────────────────

/** LV-3s §4.0: a client never sets `origin` on the create and PATCH routes. Applied to every incoming area before the schema parse. */
export function stripAreaOrigin(input: unknown): unknown {
  if (!Array.isArray(input)) return input;
  return input.map((item: unknown) => {
    if (!isObject(item) || !('origin' in item)) return item;
    const { origin: _origin, ...rest } = item;
    return rest;
  });
}

/** The same strip for the ceiling frame (one object, `null` or absent). */
export function stripFrameOrigin(input: unknown): unknown {
  if (!isObject(input) || !('origin' in input)) return input;
  const { origin: _origin, ...rest } = input;
  return rest;
}

const hasDerivedShape = (a: Record<string, unknown>) => isObject(a.split) || isObject(a.bandSplit);

/**
 * LV-3s §4.4: the geometry of two areas, each value rounded to the centimetre. Compared: x, z, width, depth, elevation, split,
 * bandSplit, a free polygon's vertices, holes (winding normalised), transition kind and run, LV-8d-3 `thickness`. A polygon or rectangle the server
 * derives from a split or band line is not compared (the lines are). `split: null` counts as no split.
 */
export function sameAreaGeometry(incoming: Record<string, unknown>, stored: Record<string, unknown>): boolean {
  const derived = hasDerivedShape(incoming) || hasDerivedShape(stored);
  // Malformed holes are a change (the schema parse answers 400); normalising them would throw.
  const wellFormed = (a: Record<string, unknown>) => a.holes === undefined || a.holes === null || isHoleList(a.holes);
  if (!wellFormed(incoming) || !wellFormed(stored)) return false;
  const holesOf = (a: Record<string, unknown>) => (Array.isArray(a.holes) && a.holes.length > 0 ? normalizeHoleWinding(a.holes as Vec2[][]) : undefined);
  const transitionOf = (a: Record<string, unknown>) => (isObject(a.transition) ? a.transition : undefined);
  if (!looseEqual(incoming.elevation, stored.elevation)) return false;
  if (!looseEqual(incoming.split, stored.split) || !looseEqual(incoming.bandSplit, stored.bandSplit)) return false;
  if (!looseEqual(transitionOf(incoming), transitionOf(stored))) return false;
  if (!looseEqual(holesOf(incoming), holesOf(stored))) return false;
  // LV-8d-3: a thickness-only change is a geometry edit (the slab is a different shape); `null` equals absent.
  if (!looseEqual(incoming.thickness, stored.thickness)) return false;
  if (derived) return true;
  return (
    looseEqual(incoming.x, stored.x) && looseEqual(incoming.z, stored.z) && looseEqual(incoming.width, stored.width) &&
    looseEqual(incoming.depth, stored.depth) && looseEqual(incoming.polygon, stored.polygon)
  );
}

/**
 * LV-3s §4.4: the frame's geometry (`width`, `elevation`, `transition`) at centimetre precision. LV-8d: and the `profile` (each
 * entry's `run`, `drop` and (LV-8d-3) `thickness`, `null` equal to absent; an unknown key of a loose entry is not geometry).
 */
export function sameFrameGeometry(incoming: Record<string, unknown>, stored: Record<string, unknown>): boolean {
  const transitionOf = (a: Record<string, unknown>) => (isObject(a.transition) ? a.transition : undefined);
  const profileOf = (a: Record<string, unknown>) =>
    Array.isArray(a.profile) ? a.profile.map((e) => (isObject(e) ? { run: e.run, drop: e.drop, thickness: e.thickness } : e)) : undefined;
  // Both sides carry a profile: width and elevation are derived from it (the server sets them), so only the profile is geometry. A
  // cm-rounded re-send of [{0.434, ..}] must not turn the origin because its derived sum rounds differently.
  if (Array.isArray(incoming.profile) && Array.isArray(stored.profile)) return looseEqual(profileOf(incoming), profileOf(stored));
  return looseEqual(incoming.width, stored.width) && looseEqual(incoming.elevation, stored.elevation) &&
    looseEqual(transitionOf(incoming), transitionOf(stored)) && looseEqual(profileOf(incoming), profileOf(stored));
}

type Origin = { source: 'SCAN' | 'USER' } & Record<string, unknown>;
const turned = (origin: Origin, unchanged: boolean): Origin => (unchanged ? origin : { ...origin, source: 'USER' });

/**
 * LV-3s §4.3, for the list a PATCH is about to store (after the stale-client guards, so a restored `split` is not a change): the
 * stored same-id area's `origin` is kept; `source` becomes USER when the geometry differs from the stored area in ANY of `frames`
 * (as stored, or shifted into a new polygon's frame: a moved origin is not an edit). A new id gets no `origin`. Incoming `origin`
 * values were stripped before the guards; this sets the key from the stored area only.
 */
export function keepAreaOrigin(list: unknown, ctx: { stored: readonly StoredArea[]; frames: readonly (readonly StoredArea[])[] }): unknown {
  if (!Array.isArray(list)) return list;
  const originOf = (s: StoredArea): Origin | undefined => (s as { origin?: Origin }).origin;
  return list.map((item: unknown) => {
    if (!isObject(item)) return item;
    const { origin: _client, ...rest } = item;
    const stored = ctx.stored.find((s) => s.id === item.id);
    const origin = stored ? originOf(stored) : undefined;
    if (!stored || !origin) return rest;
    const unchanged = ctx.frames.some((frame) =>
      frame.some((s) => s.id === item.id && sameAreaGeometry(rest, s as unknown as Record<string, unknown>)),
    );
    return { ...rest, origin: turned(origin, unchanged) };
  });
}

/** LV-3s §4.3 for the ceiling frame (no id: compared with the stored frame). `incoming` is the frame after `keepStoredFrameTransition`. */
export function keepFrameOrigin(incoming: unknown, stored: { origin?: Origin } | undefined): unknown {
  if (!isObject(incoming)) return incoming;
  const { origin: _client, ...rest } = incoming;
  if (!stored?.origin) return rest;
  return { ...rest, origin: turned(stored.origin, sameFrameGeometry(rest, stored as unknown as Record<string, unknown>)) };
}


// ───────────────────────── LV-8d: the ceiling frame profile ─────────────────────────

/** The part of a stored frame the profile guard reads. Stored documents satisfy it (zod output). */
export interface StoredFrame {
  width: number;
  elevation: number;
  transition?: unknown;
  profile?: unknown[];
}

/** First `shapes` value of a client that knows frame profiles (`UpdateRoomDto.shapes` doc). */
export const FRAME_PROFILE_SHAPES = 4;

/**
 * LV-8d §10.11: the profile guard of a frame object a PATCH sends, for EVERY client. Runs after `keepStoredFrameTransition` and
 * before `deriveFrameFromProfile`.
 *  - `profile: null` clears the profile (any client): the frame is the simple frame it sent.
 *  - `profile` sent as an array: kept as sent.
 *  - `profile` key absent and the stored frame has one: the stored profile is kept, UNLESS the client is below `shapes: 4` and
 *    changed `width` or `elevation` (centimetre precision, against the stored derived values) or sent a non-null `transition`: it
 *    edited the simple fields, so the profile is dropped and the frame is what it sent. A marked client (`shapes >= 4`) that omits
 *    the key keeps the profile whatever width and elevation it sends (they are derived anyway). `transition: null` is not a
 *    transition.
 * Anything that is not a frame object, and a frame with no stored profile, passes through.
 */
export function guardFrameProfile(incoming: unknown, stored: StoredFrame | undefined, shapes: number | undefined): unknown {
  if (!isObject(incoming)) return incoming;
  if ('profile' in incoming) {
    if (incoming.profile !== null) return incoming;
    const { profile: _cleared, ...rest } = incoming;
    return rest;
  }
  if (!stored || !Array.isArray(stored.profile)) return incoming;
  const marked = typeof shapes === 'number' && shapes >= FRAME_PROFILE_SHAPES;
  if (!marked) {
    const editedSimple =
      !nearStored(incoming.width, stored.width) || !nearStored(incoming.elevation, stored.elevation) ||
      (incoming.transition !== undefined && incoming.transition !== null);
    if (editedSimple) return incoming;
  }
  return { ...incoming, profile: stored.profile };
}

/**
 * A stand-in for a derived value that would be 0 (an empty or all-zero profile): the schema wants width and elevation > 0, and
 * the typed `CEILING_FRAME_PROFILE_INVALID` (NO_WIDTH / NO_DROP / EMPTY) must reach the client instead of a generic schema 400.
 * validateCeilingAreas reads the profile alone, and the room is refused, so the stand-in is never stored.
 */
const DERIVED_PLACEHOLDER = 0.01;
const micro = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * LV-8d §10.10: a frame with a `profile` carries `width` = the sum of the runs and `elevation` = the largest drop, set by the
 * server (the client's values are ignored). Runs before the Zod parse, and before `keepFrameOrigin` so a client's dummy width
 * does not turn the origin. `profile: null` is removed; a frame without a profile and anything that is not a frame object pass
 * through unchanged. Garbage entries are left for the schema (CEILING_FRAME_SCHEMA 400).
 */
export function deriveFrameFromProfile(input: unknown): unknown {
  if (!isObject(input) || !('profile' in input)) return input;
  if (input.profile === null) {
    const { profile: _cleared, ...rest } = input;
    return rest;
  }
  if (!Array.isArray(input.profile)) return input;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const run = input.profile.reduce((sum: number, e: unknown) => sum + (isObject(e) ? num(e.run) : 0), 0);
  const drop = input.profile.reduce((max: number, e: unknown) => Math.max(max, isObject(e) ? num(e.drop) : 0), 0);
  // The stand-in applies whenever the rounded value is not positive (a 1e-9 run rounds to 0 and would be a generic schema 400).
  const width = micro(run);
  const elevation = micro(drop);
  return { ...input, width: width > 0 ? width : DERIVED_PLACEHOLDER, elevation: elevation > 0 ? elevation : DERIVED_PLACEHOLDER };
}


// ───────────────────────── LV-8d-3: the slab `thickness` ─────────────────────────

/** First `shapes` value of a client that knows the slab `thickness` (`UpdateRoomDto.shapes` doc). */
export const SLAB_THICKNESS_SHAPES = 5;

const knowsThickness = (shapes: number | undefined) => typeof shapes === 'number' && shapes >= SLAB_THICKNESS_SHAPES;

/**
 * LV-8d-3 stale-client guard for areas (mirrors `keepStoredCeilingTransitions`; runs next to it, before `keepAreaOrigin` so a kept
 * thickness is no geometry change). A client below `shapes: 5` does not know `thickness`: an incoming area WITHOUT the key keeps the
 * stored same-id area's thickness. Any `thickness` key, `null` included, is the client speaking for itself (a marked client's
 * omission means "solid"). `null` clears and is stripped by {@link stripNullThickness} before the parse. Nothing else is compared.
 */
export function keepStoredCeilingThickness(incoming: unknown, stored: readonly { id: string; thickness?: number }[], shapes: number | undefined): unknown {
  if (!Array.isArray(incoming) || knowsThickness(shapes)) return incoming;
  return incoming.map((item: unknown) => {
    if (!isObject(item) || 'thickness' in item) return item;
    const match = stored.find((s) => s.thickness !== undefined && s.id === item.id);
    return match ? { ...item, thickness: match.thickness } : item;
  });
}

/**
 * The same guard for the frame profile's entries: below `shapes: 5`, an entry WITHOUT `thickness` keeps the stored entry's thickness
 * when the stored entry at the same index has the same `run` and `drop` (centimetre precision; the web draft rounds). Only while that entry is still the LAST of the sent profile (a step appended after the cove drops it: the lip would be a SLAB_NOT_LAST). Runs after
 * `guardFrameProfile` (which has put the stored profile back when the client omitted it) and before `deriveFrameFromProfile`.
 * An edited entry (different run or drop) keeps nothing: the lip was changed by a client that does not know it.
 */
export function keepStoredFrameThickness(incoming: unknown, stored: { profile?: unknown[] } | undefined, shapes: number | undefined): unknown {
  if (!isObject(incoming) || knowsThickness(shapes) || !Array.isArray(incoming.profile) || !Array.isArray(stored?.profile)) return incoming;
  const storedProfile = stored.profile;
  const sentProfile = incoming.profile;
  return {
    ...incoming,
    profile: incoming.profile.map((entry: unknown, index: number) => {
      if (!isObject(entry) || 'thickness' in entry) return entry;
      // Only while the entry is still the LAST of the sent profile: a step appended after a cove would make the kept lip a SLAB_NOT_LAST.
      if (index !== sentProfile.length - 1) return entry;
      const was = storedProfile[index];
      if (!isObject(was) || was.thickness === undefined || was.thickness === null) return entry;
      return nearStored(entry.run, was.run as number) && nearStored(entry.drop, was.drop as number) ? { ...entry, thickness: was.thickness } : entry;
    }),
  };
}

/**
 * LV-8d-3: `thickness: null` means "solid" (like `transition: null`; the schema accepts only a number or absence). Strips the key from
 * one area or frame object, from every item of an array, and from the entries of a frame's `profile`; anything else passes through.
 */
export function stripNullThickness(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(stripNullThickness);
  if (!isObject(input)) return input;
  let out = input;
  if (out.thickness === null) {
    const { thickness: _cleared, ...rest } = out;
    out = rest;
  }
  if (Array.isArray(out.profile)) out = { ...out, profile: out.profile.map((e: unknown) => (isObject(e) && e.thickness === null ? (({ thickness: _c, ...rest }) => rest)(e) : e)) };
  return out;
}
