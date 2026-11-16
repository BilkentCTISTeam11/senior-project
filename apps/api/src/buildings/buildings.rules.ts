import { createHash } from 'node:crypto';

/** P3-8a §4 limits. */
export const BUILDING_LIMITS = { units: 50, levels: 40 } as const;
/** Generous bound on a rotation, radians (as in the home DTOs). */
export const MAX_ROTATION = 1000;
/** Sanity bound on the user-typed deed area, m². */
export const MAX_DEED_AREA = 1_000_000;
/** A building level and a home level farther apart than this (metres) get a warning in the view, never an error. */
export const LEVEL_ELEVATION_TOLERANCE = 0.1;

export interface Problem {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** True when `proposed` lists exactly the ids of `current`, each once (any order). */
export function isPermutation(current: readonly string[], proposed: readonly string[]): boolean {
  if (current.length !== proposed.length) return false;
  const want = new Set(current);
  if (want.size !== current.length) return false;
  const seen = new Set<string>();
  for (const id of proposed) {
    if (!want.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

/** sortOrder 0..n-1 for `ids` in the given order (the whole-order rewrite of §4). */
export const contiguousOrder = (ids: readonly string[]): { id: string; sortOrder: number }[] => ids.map((id, i) => ({ id, sortOrder: i }));

/**
 * Where a new level goes: after every existing level whose elevation is not higher (the list is in sortOrder order), so
 * a level typed in elevation order lands in its place. Returns the index to insert at.
 */
export function insertIndexByElevation(levels: readonly { elevation: number }[], elevation: number): number {
  let at = 0;
  levels.forEach((l, i) => {
    if (l.elevation <= elevation) at = i + 1;
  });
  return at;
}

export interface MappingPair {
  homeLevelId: string;
  buildingLevelId: string;
}

/**
 * The mapping is monotone: walking the home levels from the lowest, the building levels never go down. Home levels with
 * the same sortOrder impose no order between themselves. Returns the offending pair of home level ids, or null.
 */
export function monotoneViolation(
  pairs: readonly MappingPair[],
  homeSort: ReadonlyMap<string, number>,
  buildingSort: ReadonlyMap<string, number>,
): [string, string] | null {
  const rows = pairs
    .map((p) => ({ id: p.homeLevelId, h: homeSort.get(p.homeLevelId), b: buildingSort.get(p.buildingLevelId) }))
    .filter((r): r is { id: string; h: number; b: number } => r.h !== undefined && r.b !== undefined)
    .sort((a, b) => a.h - b.h || a.b - b.b);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.b < rows[i - 1]!.b) return [rows[i - 1]!.id, rows[i]!.id];
  }
  return null;
}

/**
 * Shape and ownership of a replace-all mapping (pure): each home level once, each one a level of the unit's home, each
 * building level one of this building, monotone. The composite foreign key checks the first half in the database as well
 * (the home level of a unit level must be of the unit's home); that the building level belongs to THIS building it never checks.
 */
export function mappingProblem(
  mappings: readonly MappingPair[],
  homeLevels: readonly { id: string; sortOrder: number }[],
  buildingLevels: readonly { id: string; sortOrder: number }[],
): Problem | null {
  const homeSort = new Map(homeLevels.map((l) => [l.id, l.sortOrder]));
  const buildingSort = new Map(buildingLevels.map((l) => [l.id, l.sortOrder]));
  const seen = new Set<string>();
  for (const m of mappings) {
    if (seen.has(m.homeLevelId))
      return { code: 'MAPPING_INVALID', message: 'A home level can be mapped once.', details: { homeLevelId: m.homeLevelId } };
    seen.add(m.homeLevelId);
    if (!homeSort.has(m.homeLevelId))
      return { code: 'MAPPING_INVALID', message: 'The home level is not a level of this unit’s home.', details: { homeLevelId: m.homeLevelId } };
    if (!buildingSort.has(m.buildingLevelId))
      return { code: 'MAPPING_INVALID', message: 'The building level is not a level of this building.', details: { buildingLevelId: m.buildingLevelId } };
  }
  const bad = monotoneViolation(mappings, homeSort, buildingSort);
  if (bad) return { code: 'MAPPING_INVALID', message: 'The level mapping must keep the order of the levels.', details: { homeLevelIds: bad } };
  return null;
}

/** Units whose existing mapping would stop being monotone under a new building-level order (`order` lists level ids lowest first). */
export function unitsBrokenByOrder(
  order: readonly string[],
  units: readonly { homeId: string; mappings: readonly (MappingPair & { homeSortOrder: number })[] }[],
): string[] {
  const buildingSort = new Map(order.map((id, i) => [id, i]));
  const broken: string[] = [];
  for (const u of units) {
    const homeSort = new Map(u.mappings.map((m) => [m.homeLevelId, m.homeSortOrder]));
    if (monotoneViolation(u.mappings, homeSort, buildingSort)) broken.push(u.homeId);
  }
  return broken;
}

/** The placement triple is all or nothing (mirrors the CHECK). */
export const placementColumns = (p: { bx: number; bz: number; bRotationY: number } | null) =>
  p ? { bx: p.bx, bz: p.bz, bRotationY: p.bRotationY } : { bx: null, bz: null, bRotationY: null };

export type DbErrorKind = 'UNIQUE' | 'FOREIGN_KEY' | 'CHECK';

/**
 * The database error class a thrown error stands for, or null. Walks the error, its `cause` and the Prisma wrappers
 * (`meta.driverAdapterError`): the Prisma 7 pg adapter reports SQLSTATE (and not always the constraint name), so the
 * mapping goes by class only: 23505 / P2002 unique, 23503 / P2003 foreign key, 23514 check.
 */
export function dbErrorKind(error: unknown): DbErrorKind | null {
  const seen = new Set<object>();
  const queue: unknown[] = [error];
  while (queue.length > 0 && seen.size < 12) {
    const node = queue.shift();
    if (typeof node !== 'object' || node === null || seen.has(node)) continue;
    seen.add(node);
    const e = node as Record<string, unknown>;
    for (const c of [e.code, e.originalCode]) {
      if (c === 'P2002' || c === '23505') return 'UNIQUE';
      if (c === 'P2003' || c === '23503') return 'FOREIGN_KEY';
      if (c === '23514') return 'CHECK';
    }
    const meta = e.meta;
    queue.push(e.cause, e.driverAdapterError, e.originalError, typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).driverAdapterError : undefined);
  }
  return null;
}

/** One unit's contribution to the footprint ETag. */
export interface EtagUnit {
  homeId: string;
  homeUpdatedAt: Date;
  unitUpdatedAt: Date;
  /** The unit's (homeLevelId, buildingLevelId) rows; mapping rows have no updatedAt of their own. */
  mappings: readonly MappingPair[];
}

/**
 * P3-8a §5.1: the footprint ETag of one building level: a hash of the level id and, per unit (sorted by home id), the
 * home's updatedAt, the unit row's updatedAt and the sorted mapping tuples. Every unit PATCH touches the unit row, so a
 * mapping-only change changes the tag too. Strong, quoted.
 */
/** Bump when the footprint algorithm changes so that tags issued before it stop matching. */
export const FOOTPRINT_ETAG_VERSION = 'v1';

export function footprintEtag(levelId: string, units: readonly EtagUnit[]): string {
  const hash = createHash('sha256');
  hash.update(`${FOOTPRINT_ETAG_VERSION}\nlevel:${levelId}\n`);
  for (const u of [...units].sort((a, b) => (a.homeId < b.homeId ? -1 : a.homeId > b.homeId ? 1 : 0))) {
    const maps = u.mappings.map((m) => `${m.homeLevelId}>${m.buildingLevelId}`).sort().join(',');
    hash.update(`${u.homeId}|${u.homeUpdatedAt.getTime()}|${u.unitUpdatedAt.getTime()}|${maps}\n`);
  }
  return `"${hash.digest('hex').slice(0, 32)}"`;
}

/** True when an `If-None-Match` header (a list, weak validators allowed) names `etag`. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}

/** One building level's contribution to the massing ETag (levels have no `updatedAt`, so every field the body carries is hashed). */
export interface EtagLevel {
  id: string;
  kind: string;
  sortOrder: number;
  elevation: number;
}

/** Bump when the massing algorithm or its body changes so that tags issued before it stop matching. */
export const MASSING_ETAG_VERSION = 'v1';

/**
 * P3-8a Rev 3 R3.4: the ETag of `GET /buildings/:id/massing`: a hash of the version, every building level (id, kind, sortOrder,
 * elevation), and, per placed unit sorted by home id, its home's `updatedAt` (every writer of an outline or a height takes the home
 * lock and bumps it), the unit row's `updatedAt` (every unit PATCH, mappings included, touches it) and the sorted mapping tuples.
 * Strong, quoted.
 */
export function massingEtag(levels: readonly EtagLevel[], units: readonly EtagUnit[]): string {
  const hash = createHash('sha256');
  hash.update(`massing:${MASSING_ETAG_VERSION}\n`);
  for (const l of [...levels].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) hash.update(`level:${l.id}|${l.kind}|${l.sortOrder}|${l.elevation}\n`);
  for (const u of [...units].sort((a, b) => (a.homeId < b.homeId ? -1 : a.homeId > b.homeId ? 1 : 0))) {
    const maps = u.mappings.map((m) => `${m.homeLevelId}>${m.buildingLevelId}`).sort().join(',');
    hash.update(`${u.homeId}|${u.homeUpdatedAt.getTime()}|${u.unitUpdatedAt.getTime()}|${maps}\n`);
  }
  return `"${hash.digest('hex').slice(0, 32)}"`;
}

/**
 * `PATCH /buildings/:id/placements`: against the units as they are under the building lock, the items that name a home that is no
 * unit of this building (`unknown`, which also covers a unit removed by the cleanup) and those whose `baseUpdatedAt` is not the
 * unit's current `updatedAt` (`stale`), each in the order of the items.
 */
export function placementBatchCheck(
  items: readonly { homeId: string; baseUpdatedAt: Date }[],
  current: ReadonlyMap<string, Date>,
): { unknown: string[]; stale: string[] } {
  const unknown: string[] = [];
  const stale: string[] = [];
  for (const item of items) {
    const at = current.get(item.homeId);
    if (!at) unknown.push(item.homeId);
    else if (at.getTime() !== item.baseUpdatedAt.getTime()) stale.push(item.homeId);
  }
  return { unknown, stale };
}
