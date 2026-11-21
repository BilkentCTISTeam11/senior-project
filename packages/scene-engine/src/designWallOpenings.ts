/**
 * LV-8f-4: the M9-facing helpers of the designed wall opening (a frame-only window or balcony door that exists in ONE design). Pure: nothing here
 * mutates, renders, saves or touches a store; the opening lives in `scene.designZones` as a `WALL_OPENING` zone and shows up in the effective room as the
 * `RoomOpening` `dz:<zoneId>`. The room document is never written.
 *
 * One commit = one undo step: a caller composes `addDesignWallOpening` and its own rail / curtain change purely and commits once.
 */
import {
  DESIGN_ID_PREFIX,
  DESIGN_LIMITS,
  WALL_OPENING_LIMITS,
  isDesignZoneOfKind,
  type DesignZone,
  type OpeningKind,
  type OpeningStyle,
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
  type WallOpening,
} from '@keyif/scene-schema';
import { designLayerIssues, snapDesignZones, type DesignIssueCode } from './designZones';
import { designOf, effectiveRoom, factsOf, type DesignRoom } from './effectiveRoom';
import { railLocalCeiling, railOverOpening } from './curtainRails';

export interface DesignWallOpeningInput {
  /** Exactly one of `wallIndex` (edge index of `room.floorPolygon`, M9's key; converted through `room.walls`) and `wallId`. */
  wallIndex?: number;
  wallId?: string;
  /** The CENTRE, metres from the wall start (M9: the middle of the curtain run). The 1 cm snap keeps the centre on the wall: it is moved inward to `[width/2, length - width/2]`. */
  along: number;
  width: number;
  /** `DOOR` = balcony door (sill 0). */
  type: 'WINDOW' | 'DOOR';
  openingKind?: OpeningKind;
  /** Defaults: window sill 0.9 / height 1.2, door 0 / 2.1 (`WALL_OPENING_LIMITS`), clamped under the ceiling. */
  sillHeight?: number;
  height?: number;
  /** Written as a `scene.openings` finish; M9 passes 'GLAZED' for a balcony door (a door admits daylight only when glazed). */
  style?: OpeningStyle;
  createdByItemId?: string;
}

export type DesignWallOpeningIssueCode = DesignIssueCode | 'WALL_IDS_MISSING' | 'WALL_NOT_FOUND' | 'WALL_SHARED';
export type DesignWallOpeningIssue = { code: DesignWallOpeningIssueCode; zoneIds?: string[]; details?: Record<string, string | number> };

export type AddDesignWallOpeningResult =
  | {
      ok: true;
      scene: SceneDocument;
      zoneId: string;
      /** `dz:<zoneId>` */
      openingId: string;
      /** The EFFECTIVE room of the returned scene, ready for `railForOpening` / `hangMatchedCurtain`. */
      room: DesignRoom;
      opening: RoomOpening;
    }
  | { ok: false; issue: DesignWallOpeningIssue };

let counter = 0;
/** A zone id: schema-valid (`[A-Za-z0-9_-]{1,64}`), unique within the layer. */
function newZoneId(taken: ReadonlySet<string>): string {
  for (;;) {
    const id = `w${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    if (!taken.has(id)) return id;
  }
}

const fail = (code: DesignWallOpeningIssueCode, extra: Omit<DesignWallOpeningIssue, 'code'> = {}): { ok: false; issue: DesignWallOpeningIssue } => ({ ok: false, issue: { code, ...extra } });

/** The room's wall ids when they match the polygon edge for edge (the `resolveDesign` trust rule), else null. */
function wallIdsOf(room: RoomDocument): readonly string[] | null {
  const walls = room.walls;
  return walls && walls.length === room.floorPolygon.length && walls.every((w) => typeof w.id === 'string' && w.id.length > 0) ? walls.map((w) => w.id) : null;
}

/**
 * Adds a frame-only window or balcony door to THIS design. `room` is the RAW room (an effective one is reduced to its facts first). Refuses with a code
 * (never throws, never mutates): wall key missing/unknown (`WALL_IDS_MISSING`, `WALL_NOT_FOUND`), shared wall (`WALL_SHARED`, `opts.sharedWallIds`), and the
 * layer's own BLOCKs (outside the wall, above the ceiling, overlapping a scanned or another designed opening, over a lining / niche / joinery / new wall,
 * cap, bytes), and a zone the layer would drop silently.
 */
export function addDesignWallOpening(
  room: RoomDocument,
  scene: SceneDocument,
  input: DesignWallOpeningInput,
  opts: { newId?: () => string; sharedWallIds?: ReadonlySet<string> } = {},
): AddDesignWallOpeningResult {
  const facts = factsOf(room);
  const hasIndex = input.wallIndex !== undefined;
  const hasId = input.wallId !== undefined;
  if (hasIndex === hasId) return fail('WALL_NOT_FOUND', { details: { reason: 'wall-key' } });
  const ids = wallIdsOf(facts);
  if (!ids) return fail('WALL_IDS_MISSING');
  const wallId = hasIndex ? ids[input.wallIndex!] : ids.includes(input.wallId!) ? input.wallId! : undefined;
  if (wallId === undefined) return fail('WALL_NOT_FOUND', hasIndex ? { details: { wallIndex: input.wallIndex! } } : { details: { wallId: input.wallId! } });
  if (opts.sharedWallIds?.has(wallId)) return fail('WALL_SHARED', { details: { wallId } });

  const defaults = input.type === 'DOOR' ? WALL_OPENING_LIMITS.door : WALL_OPENING_LIMITS.window;
  const sillHeight = input.sillHeight ?? defaults.sillHeight;
  // Defaults are clamped under the ceiling (a low room); an explicit height that does not fit is refused by the layer (`DESIGN_ZONE_GEOMETRY`).
  // N4: ...and under a lowered ceiling area (or frame) over the opening's span on that wall (the rod-line rule rails use), designed areas included.
  const existing = scene.designZones ?? [];
  const wallIndex = ids.indexOf(wallId);
  const localCeiling = Number.isFinite(input.along) && Number.isFinite(input.width) && input.width > 0
    ? railLocalCeiling({ wallIndex, offset: Math.max(0, input.along - input.width / 2), length: input.width }, effectiveRoom(facts, { designZones: existing }))
    : facts.ceilingHeight;
  const height = input.height ?? Math.min(defaults.height, Math.max(0, Math.min(facts.ceilingHeight, localCeiling) - sillHeight));

  const zoneId = opts.newId ? opts.newId() : newZoneId(new Set(existing.map((z) => z.id)));
  const zone: WallOpening = {
    id: zoneId,
    kind: 'WALL_OPENING',
    wallId,
    type: input.type,
    ...(input.openingKind !== undefined ? { openingKind: input.openingKind } : {}),
    along: input.along,
    width: input.width,
    height,
    sillHeight,
    ...(input.createdByItemId !== undefined ? { createdByItemId: input.createdByItemId } : {}),
  };
  // Snap the NEW zone only (1 cm, centre kept on the wall); stored zones stay as they are.
  const snapped = (snapDesignZones([zone as DesignZone], facts.floorPolygon, facts.walls) ?? [zone as DesignZone])[0]!;
  const layer: DesignZone[] = [...existing, snapped];

  const eff = effectiveRoom(facts, { designZones: layer });
  const design = designOf(eff);
  const issues = designLayerIssues(layer, design, existing);
  const block = issues.find((i) => i.severity === 'BLOCK');
  if (block) return fail(block.code, { zoneIds: block.zoneIds, ...(block.details ? { details: block.details } : {}) });
  // A zone the layer drops silently (no conflict entry) must not be committed either.
  const openingId = `${DESIGN_ID_PREFIX}${zoneId}`;
  const opening = design.wallOpenings.some((w) => w.zoneId === zoneId) ? eff.openings.find((o) => o.id === openingId) : undefined;
  if (!opening) return fail('DESIGN_ZONE_GEOMETRY', { zoneIds: [zoneId] });

  const finishes = (scene.openings ?? []).filter((f) => f.openingId !== openingId);
  const next: SceneDocument = {
    ...scene,
    designZones: layer,
    ...(input.style !== undefined ? { openings: [...finishes, { openingId, style: input.style }] } : {}),
  };
  return { ok: true, scene: next, zoneId, openingId, room: eff, opening };
}

/** Removes the designed opening `openingId` (`dz:<zoneId>`): its zone, its `scene.openings` finish, and the `host` of items bound to it. The same object when absent; rails are untouched. */
export function removeDesignWallOpening(scene: SceneDocument, openingId: string): SceneDocument {
  if (!openingId.startsWith(DESIGN_ID_PREFIX)) return scene;
  const zoneId = openingId.slice(DESIGN_ID_PREFIX.length);
  const zones = scene.designZones ?? [];
  if (!zones.some((z) => z.id === zoneId && isDesignZoneOfKind(z, 'WALL_OPENING'))) return scene;
  const rest = zones.filter((z) => z.id !== zoneId);
  const finishes = (scene.openings ?? []).filter((f) => f.openingId !== openingId);
  const { designZones: _gone, ...without } = scene;
  // N6: no empty `openings` key on a scene that had none; items bound to the opening are unbound (never a dangling `dz:` host).
  const hasHosted = scene.items.some((it) => it.host?.kind === 'OPENING' && it.host.openingId === openingId);
  const items = hasHosted ? scene.items.map((it) => (it.host?.kind === 'OPENING' && it.host.openingId === openingId ? (({ host: _h, ...plain }) => plain)(it) : it)) : scene.items;
  return {
    ...without,
    ...(rest.length ? { designZones: rest } : {}),
    items,
    ...(scene.openings ? { openings: finishes } : {}),
  } as SceneDocument;
}

/**
 * For the owner of an opening going away (M9's `withoutItems`, AFTER its own rail prune): every designed opening whose `createdByItemId` is in
 * `removedItemIds` goes too, unless a curtain rail still lies over it or an item is still bound to it (a user-added rail or fitting keeps it).
 * Without a `room` nothing can be told, so the scene is returned unchanged.
 */
export function removeDesignWallOpeningsCreatedBy(room: RoomDocument | null | undefined, scene: SceneDocument, removedItemIds: ReadonlySet<string>): SceneDocument {
  if (!room || removedItemIds.size === 0) return scene;
  const owned = (scene.designZones ?? []).filter(
    (z): z is WallOpening => isDesignZoneOfKind(z, 'WALL_OPENING') && z.createdByItemId !== undefined && removedItemIds.has(z.createdByItemId),
  );
  if (!owned.length) return scene;
  const eff = effectiveRoom(factsOf(room), scene);
  let next = scene;
  for (const zone of owned) {
    const openingId = `${DESIGN_ID_PREFIX}${zone.id}`;
    const opening = eff.openings.find((o) => o.id === openingId);
    if (opening) {
      if (railOverOpening(scene.curtainRails, opening, eff.openings)) continue;
      if (scene.items.some((it) => it.host?.kind === 'OPENING' && it.host.openingId === openingId)) continue;
    }
    next = removeDesignWallOpening(next, openingId);
  }
  return next;
}

/** The raw room with ONLY the designed wall openings of `eff` added (the same object when it has none): for readers that must not see the other designed entries. */
export function withDesignedOpenings(room: RoomDocument, eff: RoomDocument): RoomDocument {
  return eff.openings === room.openings ? room : { ...room, openings: eff.openings };
}

/** True for the id of a designed wall opening in an effective room (`dz:<zoneId>`); such an opening is never a room fact and never written to the room. */
export const isDesignedOpeningId = (id: string): boolean => id.startsWith(DESIGN_ID_PREFIX);

/** The designed openings of a scene's layer (for UI lists). */
export function designWallOpeningZones(scene: Pick<SceneDocument, 'designZones'>): WallOpening[] {
  return (scene.designZones ?? []).filter((z): z is WallOpening => isDesignZoneOfKind(z, 'WALL_OPENING'));
}

/** Re-exported so callers need not import the limits table separately. */
export const DESIGN_WALL_OPENINGS_MAX = DESIGN_LIMITS.wallOpenings;
