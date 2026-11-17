import { rotateY, type ExteriorDoorAnswer, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { isOutdoorSpace } from './outdoorSpaces';
import { buildEnvelope } from './envelopeFacade';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { intersectMulti, multiArea, type MultiPoly2 } from './offsetRing';
import { surroundingsGroundFromEnvelope, buildingEntranceAt, type SurroundingsEntrance, type SurroundingsGround } from './surroundings';
import type { BuildingLevelInput, UnitPlacement } from './buildingMassing';
import type { Envelope, EnvelopeOptions, UndecidedDoor } from './envelopeTypes';

/**
 * P3-8e S1 (docs/tasks/mobile/P3-8e-building-exterior.md, Rev 2): the engine adapter of the building exterior. A building is exterior and surroundings
 * only; every flat is its own home scan. This file turns the placed units' rooms (the `BuildingFacadeBody` the API will serve in S3) into ONE
 * building-frame `DollhouseInput` and runs the unchanged P3-9 chain on it (`buildEnvelope`, `balconies`, the roofs, `envelopeMeshes`, the surroundings).
 *
 * Nothing here is stored or measured: the whole result is derived, approximate and display only (not a survey, an elevation or a permit drawing).
 * Pure, deterministic, never throws for bad geometry (a degraded room is left out by the engine; a body that cannot be composed fails closed).
 *
 * Frames. A unit's rooms are in its HOME frame; `placement` maps home -> building: `rotateY(home, bRotationY) + (bx, bz)` (the convention of
 * `placeOutline`, `buildingMassing.ts`), so a room's pose becomes `rotationY + bRotationY`, `(x, z)` rotated then shifted. Heights: a room's floor is
 * `by + homeLevel.elevation + room.elevation` (`by` = the building elevation of home y = 0); the composed space gets the elevation that makes
 * `roomInfo`'s `y0 = buildingLevel.elevation + elevation` equal that exactly.
 */

// ───────────────────────────── the body ─────────────────────────────

/** The slice of a scanned opening the facade needs (`room.document.openings`; the id is the document id, equal to `room_openings.id`). */
export interface BuildingFacadeOpening {
  id: string;
  wallIndex: number;
  type: 'WINDOW' | 'DOOR' | 'OPENING';
  /** The finer kind (`OpeningKind`), when set. */
  kind?: string | null;
  width: number;
  height: number;
  sillHeight: number;
  offset: number;
  captureConfidence?: 'high' | 'medium' | 'low' | null;
}

/** One placed indoor or OUTDOOR room of a unit, in the unit's home frame: plain columns and the openings slice, nothing else (no name, no document). */
export interface BuildingFacadeRoom {
  /** The space id (unique across the building). */
  id: string;
  homeLevelId: string;
  kind: string;
  roomType: string | null;
  x: number;
  z: number;
  rotationY: number;
  /** The room's own floor offset in its home level (m). */
  elevation: number;
  ceilingHeight: number;
  /** Room frame, metres. */
  floorPolygon: Vec2[];
  openings: BuildingFacadeOpening[];
}

export interface BuildingFacadeHomeLevel {
  id: string;
  /** In the home frame (without `by`). */
  elevation: number;
  /** The building level this home level is mapped to; null = unmapped (contributes nothing, noted). */
  buildingLevelId: string | null;
}

export interface BuildingFacadeUnit {
  homeId: string;
  kind: string;
  /** null = not placed: contributes nothing. */
  placement: UnitPlacement | null;
  /** Building elevation of home-frame y = 0. */
  by: number;
  homeLevels: BuildingFacadeHomeLevel[];
  rooms: BuildingFacadeRoom[];
  /** The unit's own `homes.exterior.doors`: the fallback for an opening the building has not answered. */
  homeDoorAnswers?: Record<string, ExteriorDoorAnswer>;
}

export interface BuildingFacadeBody {
  /** The building levels with their kinds. */
  levels: BuildingLevelInput[];
  units: BuildingFacadeUnit[];
}

// ───────────────────────────── level kinds ─────────────────────────────

/**
 * What a building level kind does to the envelope (v1). `SKIP`: the level's rooms are left out (they stay in the prisms of the massing).
 * - BASEMENT, SEMI_BASEMENT (= BASEMENT in v1): below ground, no skin; the ground plane is the GROUND level.
 * - MEZZANINE: a floor inside a double-height storey, not a storey of the stack: it never becomes the level above a storey, so it never caps a
 *   double-height storey at its own floor; its windows are the storey's windows.
 * - GROUND, NORMAL, ATTIC, ROOF_FLOOR, TERRACE: skinned like any level; ATTIC and ROOF_FLOOR are top levels and carry the roof (a setback in front of
 *   them is a terrace), TERRACE holds OUTDOOR spaces (balconies), no indoor room.
 * An unknown kind is skinned.
 */
export const BUILDING_LEVEL_RULES: Readonly<Record<string, 'SKIN' | 'SKIP'>> = {
  BASEMENT: 'SKIP',
  SEMI_BASEMENT: 'SKIP',
  MEZZANINE: 'SKIP',
  GROUND: 'SKIN',
  NORMAL: 'SKIN',
  ATTIC: 'SKIN',
  ROOF_FLOOR: 'SKIN',
  TERRACE: 'SKIN',
};

// ───────────────────────────── notes ─────────────────────────────

export type BuildingNoteCode =
  /** A space id or an opening id is used twice: the whole envelope fails closed (the door answers are keyed by opening id alone). `id` = the id. */
  | 'ID_COLLISION'
  /** A level kind that the skin leaves out (basement, semi-basement, mezzanine) had rooms. `kind`. */
  | 'LEVEL_SKIPPED'
  /** A home level of a unit has no building level (or an unknown one): its rooms contribute nothing. `homeId`, `id` = the home level id. */
  | 'LEVEL_UNMAPPED'
  /** A unit has no placement: nothing of it is drawn. */
  | 'UNIT_UNPLACED'
  /** A level stands over nothing scanned (the level below it has no unit, or hardly overlaps it): it floats. Banner "Bina eksik taranmış olabilir". */
  | 'LEVEL_UNSUPPORTED'
  /** An enclosed hole (the unscanned stair / lift / corridor core, or a real courtyard) was filled: "tahmini". `value` = the number of holes. */
  | 'BUILDING_HOLE_FILLED'
  /** A clipping step failed on this level and the units' own outlines stand side by side instead (see `envelopeLevels`). */
  | 'LEVEL_APPROXIMATE'
  /** The stored entrance point lies more than `BUILDING_ENTRANCE_SNAP` from any facade of the lowest level: ignored. */
  | 'ENTRANCE_STALE'
  /** No unit has a drawable indoor room: nothing to build. */
  | 'NO_LEVELS';

export interface BuildingNote {
  code: BuildingNoteCode;
  levelId?: string;
  homeId?: string;
  kind?: string;
  id?: string;
  value?: number;
}

// ───────────────────────────── the adapter ─────────────────────────────

export interface BuildingDollhouse {
  /** False when the body could not be composed (an id collision): `input` is empty and no envelope may be built. */
  ok: boolean;
  /** The building-frame input: every placed room of every unit on a skinned level, `connections: []`. */
  input: DollhouseInput;
  /** The envelope options the composition implies: `stairs: []`, `entrance: 'NONE'`, `levelFloors`, building mode with the unit of every space. */
  options: EnvelopeOptions;
  notes: BuildingNote[];
  /** Elevation of the GROUND level (else the lowest level with an indoor room); null when there is no indoor room. */
  groundElevation: number | null;
  /** The lowest indoor floor of the composed input (m); `Infinity` when there is none. */
  lowestFloor: number;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const placementFinite = (p: UnitPlacement | null): p is UnitPlacement => p !== null && finite(p.bx) && finite(p.bz) && finite(p.bRotationY);
const isOutdoor = (r: Pick<BuildingFacadeRoom, 'kind' | 'roomType'>): boolean => isOutdoorSpace(r);
const ruleOf = (kind: string): 'SKIN' | 'SKIP' => BUILDING_LEVEL_RULES[kind] ?? 'SKIN';

/**
 * Composes the building-frame `DollhouseInput` of 2.1 / 2.2: the rooms of every placed unit on a skinned building level, moved by the placement, with
 * `connections: []` (a block has no scanned stairs and no exterior connection data) and the heights above. Unplaced units, unmapped home levels and
 * levels the kind rules skip contribute nothing and are listed in `notes`. A space id or an opening id that occurs twice FAILS CLOSED (`ok: false`, an
 * empty input, `ID_COLLISION`): nothing is dropped silently, because a dropped unit would be a wrong facade and the door answers could not tell two openings apart.
 */
export function buildingDollhouse(body: BuildingFacadeBody): BuildingDollhouse {
  const notes: BuildingNote[] = [];
  const levels = body.levels.filter((l) => finite(l.elevation));
  const levelById = new Map(levels.map((l) => [l.id, l]));
  const included = levels.filter((l) => ruleOf(l.kind) === 'SKIN');
  const spaces: DollhouseSpace[] = [];
  const unitOf: Record<string, string> = {};
  const seenSpace = new Set<string>();
  const seenOpening = new Set<string>();
  const collided = new Set<string>();
  const skipped = new Map<string, string>();
  const unmapped = new Set<string>();

  for (const u of body.units) {
    if (!placementFinite(u.placement)) {
      notes.push({ code: 'UNIT_UNPLACED', homeId: u.homeId });
      continue;
    }
    const p = u.placement;
    const homeLevel = new Map(u.homeLevels.map((l) => [l.id, l]));
    for (const room of u.rooms) {
      const hl = homeLevel.get(room.homeLevelId);
      const bl = hl && hl.buildingLevelId !== null ? levelById.get(hl.buildingLevelId) : undefined;
      if (!hl || !bl || !finite(hl.elevation) || !finite(u.by)) {
        const key = `${u.homeId}|${room.homeLevelId}`;
        if (!unmapped.has(key)) {
          unmapped.add(key);
          notes.push({ code: 'LEVEL_UNMAPPED', homeId: u.homeId, id: room.homeLevelId });
        }
        continue;
      }
      if (ruleOf(bl.kind) === 'SKIP') {
        skipped.set(bl.id, bl.kind);
        continue;
      }
      if (seenSpace.has(room.id)) collided.add(room.id);
      seenSpace.add(room.id);
      for (const o of room.openings) {
        if (seenOpening.has(o.id)) collided.add(o.id);
        seenOpening.add(o.id);
      }
      const [rx, rz] = rotateY([room.x, room.z], p.bRotationY);
      const openings = room.openings.map(
        (o) => ({ id: o.id, wallIndex: o.wallIndex, type: o.type, width: o.width, height: o.height, sillHeight: o.sillHeight, offset: o.offset, swing: 'NONE', ...(o.kind ? { kind: o.kind } : {}), ...(o.captureConfidence ? { captureConfidence: o.captureConfidence } : {}) }) as RoomOpening,
      );
      spaces.push({
        id: room.id,
        levelId: bl.id,
        kind: room.kind,
        roomType: room.roomType,
        x: rx + p.bx,
        z: rz + p.bz,
        rotationY: room.rotationY + p.bRotationY,
        elevation: u.by + hl.elevation + room.elevation - bl.elevation,
        placed: true,
        room: { id: room.id, name: '', floorPolygon: room.floorPolygon, openings, structureOpenings: [], structures: [], invalid: false, ceilingHeight: room.ceilingHeight },
      });
      unitOf[room.id] = u.homeId;
    }
  }
  for (const [levelId, kind] of skipped) notes.push({ code: 'LEVEL_SKIPPED', levelId, kind });
  for (const id of [...collided].sort()) notes.push({ code: 'ID_COLLISION', id });

  const options: EnvelopeOptions = { stairs: [], entrance: 'NONE', levelFloors: Object.fromEntries(included.map((l) => [l.id, l.elevation])), building: { unitOf, unitOutlines: new Map() } };
  if (collided.size > 0) return { ok: false, input: { levels: [], spaces: [], connections: [] }, options, notes, groundElevation: null, lowestFloor: Infinity };

  const used = new Set(spaces.map((s) => s.levelId));
  const usedLevels = included.filter((l) => used.has(l.id) || l.kind === 'GROUND');
  const input: DollhouseInput = { levels: usedLevels.map((l) => ({ id: l.id, sortOrder: l.sortOrder, elevation: l.elevation })), spaces, connections: [] };
  const indoor = spaces.filter((s) => !isOutdoor(s));
  const lowestFloor = indoor.length > 0 ? Math.min(...indoor.map((s) => levelById.get(s.levelId)!.elevation + s.elevation)) : Infinity;
  const ground = included.find((l) => l.kind === 'GROUND');
  const lowestLevel = indoor.length > 0 ? included.filter((l) => indoor.some((s) => s.levelId === l.id)).reduce((a, l) => (l.elevation < a.elevation ? l : a)) : undefined;
  const groundElevation = indoor.length === 0 ? null : (ground ?? lowestLevel)!.elevation;
  return { ok: true, input, options, notes, groundElevation, lowestFloor };
}

// ───────────────────────────── door answers ─────────────────────────────

/**
 * The "make all balcony guards" button: every undecided door gets `BALCONY` (a French guard across it and the hint "Balkonu tara", no slab invented);
 * an answer already given (any value) is kept. The envelope is built once to learn the undecided doors and again with the answers
 * (`applyDoorAnswers` mutates and drops openings, so it cannot be re-applied to a built envelope): `BuildingEnvelopeResult.passes` is 2 then.
 */
export function balconyGuardAnswers(undecided: readonly Pick<UndecidedDoor, 'openingId'>[], existing?: Readonly<Record<string, ExteriorDoorAnswer>> | null): Record<string, ExteriorDoorAnswer> {
  const out: Record<string, ExteriorDoorAnswer> = { ...(existing ?? {}) };
  for (const d of undecided) if (!Object.prototype.hasOwnProperty.call(out, d.openingId)) out[d.openingId] = 'BALCONY';
  return out;
}

// ───────────────────────────── the envelope ─────────────────────────────

/** The building's own exterior settings the envelope reads (`BuildingExterior`, S3); every field optional. */
export interface BuildingExteriorSettings {
  /** One value for the whole building (m); default the engine's 0.30 estimate. */
  wallThickness?: number | null;
  /** `ground.floorAboveGround` (m, 0..60): the ground lies this far under the GROUND level's floor. Default 0. */
  floorAboveGround?: number;
  /** Door answers per scanned opening id, building wide; they win over the units' own. */
  doors?: Readonly<Record<string, ExteriorDoorAnswer>> | null;
  /** `'BALCONY'`: every door still undecided gets `BALCONY` (explicit answers kept). Default `'ASK'`. */
  doorsDefault?: 'BALCONY' | 'ASK';
  /** The entrance the user marked, a point in the BUILDING frame; snapped to the lowest facade within 3 m. Absent = no entrance and no path are drawn. */
  entrancePoint?: Vec2 | null;
}

export interface BuildingEnvelopeResult {
  ok: boolean;
  dollhouse: BuildingDollhouse;
  /** null when `ok` is false. */
  envelope: Envelope | null;
  /**
   * The ground for `surroundingsInputFor` (from the built envelope, no second pass), with the stored entrance applied; null without a level.
   * CALLER: pass `buildingFloorAboveGround(result)` (the envelope's, derived from the lowest skinned floor) as `floorAboveGround` to `surroundingsInputFor`,
   * NEVER the typed `settings.floorAboveGround`: with a skipped semi-basement or a ground level without rooms they differ and the lawn would float or sink.
   */
  ground: SurroundingsGround | null;
  /** The stored entrance after snapping (the one in `ground`); null when none was given or it is stale. */
  entrance: SurroundingsEntrance | null;
  undecidedDoors: UndecidedDoor[];
  /** Keys of `settings.doors` that no longer apply. */
  staleDoorAnswers: string[];
  notes: BuildingNote[];
  /** How many times the envelope was built (2 when `doorsDefault` needed the undecided doors first). */
  passes: number;
}

/**
 * The `floorAboveGround` the surroundings must use for this building: the envelope's own value (m from the lowest skinned floor to the ground plane,
 * after skipped basement levels), 0 for a result without an envelope. Use it instead of the typed value in `surroundingsInputFor`.
 */
export const buildingFloorAboveGround = (r: Pick<BuildingEnvelopeResult, 'envelope'>): number => r.envelope?.floorAboveGround ?? 0;

const holeCount = (mp: MultiPoly2): number => mp.reduce((s, poly) => s + Math.max(0, poly.length - 1), 0);

/**
 * The envelope of a building from its placed units: `buildingDollhouse`, then `buildEnvelope` in building mode (every enclosed hole filled, slots under
 * 0.5 m closed, the entrance NONE, the level floors the building's, no stairs), the door answers of the building over the units' own, the
 * `doorsDefault` expansion, the stored entrance point and the ground. Pure; never throws.
 */
export function buildBuildingEnvelope(body: BuildingFacadeBody, settings: BuildingExteriorSettings = {}): BuildingEnvelopeResult {
  const dollhouse = buildingDollhouse(body);
  const notes: BuildingNote[] = [...dollhouse.notes];
  const failed: BuildingEnvelopeResult = { ok: false, dollhouse, envelope: null, ground: null, entrance: null, undecidedDoors: [], staleDoorAnswers: [], notes, passes: 0 };
  if (!dollhouse.ok) return failed;
  try {
    if (dollhouse.groundElevation === null) {
      notes.push({ code: 'NO_LEVELS' });
      return { ...failed, ok: true, envelope: buildEnvelope(dollhouse.input, { ...dollhouse.options }), passes: 1 };
    }
    const typed = Math.min(60, Math.max(0, finite(settings.floorAboveGround) ? settings.floorAboveGround : 0));
    const floorAboveGround = Math.max(0, dollhouse.lowestFloor - (dollhouse.groundElevation - typed));
    const homeAnswers: Record<string, ExteriorDoorAnswer> = {};
    for (const u of body.units) Object.assign(homeAnswers, u.homeDoorAnswers ?? {});
    const own = settings.doors ?? {};
    const merged: Record<string, ExteriorDoorAnswer> = { ...homeAnswers, ...own };
    const options: EnvelopeOptions = { ...dollhouse.options, wallThickness: settings.wallThickness ?? null, floorAboveGround, doorAnswers: merged };
    let envelope = buildEnvelope(dollhouse.input, options);
    let passes = 1;
    if (settings.doorsDefault === 'BALCONY' && envelope.undecidedDoors.length > 0) {
      envelope = buildEnvelope(dollhouse.input, { ...options, doorAnswers: balconyGuardAnswers(envelope.undecidedDoors, merged) });
      passes = 2;
    }

    // notes derived from the built levels
    const order = body.levels.filter((l) => finite(l.elevation) && ruleOf(l.kind) === 'SKIN').slice().sort((a, b) => a.sortOrder - b.sortOrder || a.elevation - b.elevation);
    envelope.levels.forEach((lv) => {
      if (lv.approximate) notes.push({ code: 'LEVEL_APPROXIMATE', levelId: lv.levelId });
      const filled = holeCount(lv.outline) - holeCount(lv.outer);
      if (filled > 0) notes.push({ code: 'BUILDING_HOLE_FILLED', levelId: lv.levelId, value: filled });
      const at = order.findIndex((l) => l.id === lv.levelId);
      const below = at > 0 ? order[at - 1] : undefined;
      if (!below) return;
      const belowEnv = envelope.levels.find((l) => l.levelId === below.id);
      let unsupported = !belowEnv;
      if (belowEnv) {
        try {
          unsupported = multiArea(intersectMulti(lv.outer, belowEnv.outer)) < 0.2 * multiArea(lv.outer);
        } catch {
          unsupported = false;
        }
      }
      if (unsupported) notes.push({ code: 'LEVEL_UNSUPPORTED', levelId: lv.levelId });
    });

    let ground = surroundingsGroundFromEnvelope(envelope);
    let entrance: SurroundingsEntrance | null = null;
    if (settings.entrancePoint) {
      entrance = buildingEntranceAt(envelope, settings.entrancePoint);
      if (entrance) ground = ground ? { ...ground, entrance } : ground;
      else notes.push({ code: 'ENTRANCE_STALE' });
    }
    const stale = envelope.staleDoorAnswers.filter((k) => Object.prototype.hasOwnProperty.call(own, k));
    return { ok: true, dollhouse, envelope, ground, entrance, undecidedDoors: envelope.undecidedDoors, staleDoorAnswers: stale, notes, passes };
  } catch {
    return failed;
  }
}
