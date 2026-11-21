import { createHash } from 'node:crypto';
import type { BuildingFacadeBody, BuildingFacadeOpening, BuildingFacadeRoom, BuildingFacadeUnit, BuildingLevelInput, UnitPlacement } from '@keyif/scene-engine';
import { ExteriorDoorAnswerSchema, type ExteriorDoorAnswer, type Vec2 } from '@keyif/scene-schema';
import { SizeCappedCache } from './buildings.cache';
import type { EtagLevel, EtagUnit } from './buildings.rules';

/**
 * P3-8e S3 (docs/tasks/mobile/P3-8e-building-exterior.md section 4.2 + Rev 2 items 1, 11, 12): `GET /buildings/:id/facade`, the `BuildingFacadeBody` of the engine
 * (`buildBuildingEnvelope`) assembled from plain columns only: the placed indoor rooms of each live placed unit (pose, ceiling height, floor polygon) and the
 * slim opening slice of WINDOW / DOOR / OPENING (id, wallIndex, type, kind, width, height, sill, offset). Pure assembly; the queries live in the service.
 *
 * Never in the body: names of rooms, homes or units, items, captured objects, photos, the document, deed data, unit numbers. The two kinds of data that
 * come from a home are the unit's own door answers (`homes.exterior.doors`, an opening id to an answer) and nothing else.
 */

/** Keys that must never appear in a facade body (KVKK / CON-12: geometry only). */
export const FACADE_VIEW_FORBIDDEN_KEYS = ['document', 'name', 'bbNo', 'deedGrossArea', 'unitNo', 'items', 'objects', 'photos', 'image', 'mesh', 'texture', 'captureKey', 'blockName'] as const;

const mm = (n: number): number => Math.round(n * 1000) / 1000;
/** Rotations are rounded to 1e-6 rad (0.005 mm over 5 m); a millimetre would turn a 5 m wall by 0.2 mrad. */
const rad = (n: number): number => Math.round(n * 1e6) / 1e6;

/** What the cache holds per `(homeId, home.updatedAt)`: the home's levels (home-frame elevation) and its placed indoor rooms with the opening slice. */
export interface FacadeHome {
  levels: { id: string; elevation: number }[];
  rooms: BuildingFacadeRoom[];
}

export class FacadeCache extends SizeCappedCache<FacadeHome> {
  constructor(max = 200) {
    super(max);
  }

  static key(homeId: string, homeUpdatedAt: Date): string {
    return `${homeId}|${homeUpdatedAt.getTime()}`;
  }
}

/** A room row as the slim SQL returns it (`document` itself never leaves the query: only the opening slice). */
export interface FacadeRoomRow {
  id: string;
  homeLevelId: string;
  kind: string;
  roomType: string | null;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  ceilingHeight: number;
  floorPolygon: unknown;
  openings: unknown;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const OPENING_TYPES = new Set(['WINDOW', 'DOOR', 'OPENING']);

function polygonOf(raw: unknown): Vec2[] {
  if (!Array.isArray(raw)) return [];
  const out: Vec2[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || !finite(p[0]) || !finite(p[1])) return [];
    out.push([mm(p[0]), mm(p[1])]);
  }
  return out;
}

function openingOf(raw: unknown): BuildingFacadeOpening | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || !OPENING_TYPES.has(o.type as string)) return null;
  if (!Number.isInteger(o.wallIndex) || !finite(o.width) || !finite(o.height) || !finite(o.sillHeight) || !finite(o.offset)) return null;
  return {
    id: o.id,
    wallIndex: o.wallIndex as number,
    type: o.type as BuildingFacadeOpening['type'],
    kind: typeof o.kind === 'string' ? o.kind : null,
    width: mm(o.width),
    height: mm(o.height),
    sillHeight: mm(o.sillHeight),
    offset: mm(o.offset),
  };
}

/** A room row as a facade room: only the plain columns, numbers rounded to a millimetre, a malformed opening dropped, a room with no usable polygon left out. */
export function facadeRoomOf(row: FacadeRoomRow): BuildingFacadeRoom | null {
  // P3-2m: a garden is a yard piece, not part of the building: left out of the facade (it would otherwise read as a balcony).
  if (row.roomType === 'GARDEN') return null;
  const floorPolygon = polygonOf(row.floorPolygon);
  if (floorPolygon.length < 3 || ![row.x, row.z, row.rotationY, row.elevation, row.ceilingHeight].every(finite)) return null;
  const openings = (Array.isArray(row.openings) ? row.openings : []).map(openingOf).filter((o): o is BuildingFacadeOpening => o !== null);
  return {
    id: row.id,
    homeLevelId: row.homeLevelId,
    kind: row.kind,
    roomType: row.roomType === 'OUTDOOR' || row.roomType === 'TERRACE' ? 'OUTDOOR' : null,
    x: mm(row.x),
    z: mm(row.z),
    rotationY: rad(row.rotationY),
    elevation: mm(row.elevation),
    ceilingHeight: mm(row.ceilingHeight),
    floorPolygon,
    openings,
  };
}

/** The unit's own door answers from `homes.exterior.doors` (already validated by `HomeExteriorSchema`); anything else is dropped. */
export function homeDoorAnswersOf(stored: unknown): Record<string, ExteriorDoorAnswer> | undefined {
  const doors = stored !== null && typeof stored === 'object' ? (stored as { doors?: unknown }).doors : undefined;
  if (doors === null || typeof doors !== 'object') return undefined;
  const out: Record<string, ExteriorDoorAnswer> = {};
  for (const [id, answer] of Object.entries(doors)) {
    const parsed = ExteriorDoorAnswerSchema.safeParse(answer);
    if (parsed.success) out[id] = parsed.data;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface FacadeUnitSource {
  homeId: string;
  kind: string;
  placement: UnitPlacement;
  by: number;
  mappings: readonly { homeLevelId: string; buildingLevelId: string }[];
  homeExterior: unknown;
}

/** The body: levels sorted like the massing, units by home id (a stable order), each home level with its building level (null = unmapped). */
export function facadeBody(levels: readonly BuildingLevelInput[], units: readonly FacadeUnitSource[], homes: ReadonlyMap<string, FacadeHome>): BuildingFacadeBody {
  const sorted = [...levels].sort((a, b) => a.sortOrder - b.sortOrder || a.elevation - b.elevation || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: BuildingFacadeUnit[] = [];
  for (const u of [...units].sort((a, b) => (a.homeId < b.homeId ? -1 : a.homeId > b.homeId ? 1 : 0))) {
    const home = homes.get(u.homeId) ?? { levels: [], rooms: [] };
    const mapped = new Map(u.mappings.map((m) => [m.homeLevelId, m.buildingLevelId]));
    const answers = homeDoorAnswersOf(u.homeExterior);
    out.push({
      homeId: u.homeId,
      kind: u.kind,
      placement: { bx: mm(u.placement.bx), bz: mm(u.placement.bz), bRotationY: rad(u.placement.bRotationY) },
      by: mm(u.by),
      homeLevels: home.levels.map((l) => ({ id: l.id, elevation: mm(l.elevation), buildingLevelId: mapped.get(l.id) ?? null })),
      rooms: home.rooms,
      ...(answers ? { homeDoorAnswers: answers } : {}),
    });
  }
  return { levels: sorted.map((l) => ({ id: l.id, kind: l.kind, sortOrder: l.sortOrder, elevation: l.elevation })), units: out };
}

/** Bump when the facade body changes so that tags issued before it stop matching. */
export const FACADE_ETAG_VERSION = 'v1';

/**
 * The ETag of `GET /buildings/:id/facade` (Rev 2 item 12): the massing's inputs, namely every building level (id, KIND, sortOrder, elevation) and, per placed
 * unit sorted by home id, its home's `updatedAt` (it moves with the home's rooms, openings, levels and `exterior.doors`), the unit row's `updatedAt` and the
 * sorted mapping tuples. NOT the building's own `exterior`: the client computes the envelope from this body plus the settings, so a roof pitch refetches
 * nothing heavy. Strong, quoted; its own prefix so a facade tag never equals a massing tag.
 */
export function facadeEtag(levels: readonly EtagLevel[], units: readonly EtagUnit[]): string {
  const hash = createHash('sha256');
  hash.update(`facade:${FACADE_ETAG_VERSION}\n`);
  for (const l of [...levels].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) hash.update(`level:${l.id}|${l.kind}|${l.sortOrder}|${l.elevation}\n`);
  for (const u of [...units].sort((a, b) => (a.homeId < b.homeId ? -1 : a.homeId > b.homeId ? 1 : 0))) {
    const maps = u.mappings.map((m) => `${m.homeLevelId}>${m.buildingLevelId}`).sort().join(',');
    hash.update(`${u.homeId}|${u.homeUpdatedAt.getTime()}|${u.unitUpdatedAt.getTime()}|${maps}\n`);
  }
  return `"${hash.digest('hex').slice(0, 32)}"`;
}
