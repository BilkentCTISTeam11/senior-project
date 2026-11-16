import {
  capRings,
  closeFootprint,
  combineLevelHeights,
  homeFramePolygons,
  MASSING_MAX_VERTICES,
  MASSING_TOLERANCE,
  unionOutlines,
  unitLevelHeights,
  type BuildingChecks,
  type BuildingLevelInput,
  type ClosedFootprint,
  type LevelHeights,
  type MassingUnit,
  type MassingUnitLevel,
  type UnitPlacement,
  type UnitWarning,
} from '@keyif/scene-engine';

/**
 * P3-8a Rev 3 R3-3: the building massing as the API serves it (pure assembly; the queries live in the service).
 *
 * A cached per-home-level entry is the closed outline of `/footprints` plus the level's heights (R3.2 decision 4). The response
 * restates them per BUILDING level: outlines stay in each unit's HOME frame (the client applies `placement`, as for footprints) and
 * the heights are building-frame heights (`by` is added here, at response time).
 */

/** What the cache holds per `(homeId, home.updatedAt, homeLevelId)`: the footprint outline and the level's heights (null: nothing usable). */
export interface LevelFootprint extends ClosedFootprint {
  heights: LevelHeights | null;
}

/** One placed indoor room of a home level as the level query returns it: columns only, never a document. */
export interface LevelRoomRow {
  floorPolygon: unknown;
  x: number;
  z: number;
  rotationY: number;
  /** `home_levels.elevation + home_spaces.elevation` (home frame). */
  floor: number;
  /** `rooms.ceiling_height`. */
  ceilingHeight: number;
  /** `home_spaces.kind`; a STAIR_HALL does not set the level's floor. */
  kind: string;
}

/**
 * The cache entry of one home level: the closed outline (exactly what `/footprints` returns) and the heights of the rooms that
 * contribute an outline (`unitLevelHeights`: lower median floor, largest ceiling, STAIR_HALL apart).
 */
export function levelFootprintOf(rows: readonly LevelRoomRow[]): LevelFootprint {
  const withPolygon = rows.filter((r) => homeFramePolygons([r]).length > 0);
  const closed = closeFootprint(homeFramePolygons(withPolygon));
  const heights = unitLevelHeights(withPolygon.map((r) => ({ floor: r.floor, ceilingHeight: r.ceilingHeight, kind: r.kind })));
  return { ...closed, heights };
}

/** The light read of one live unit, as the massing needs it. */
export interface UnitSource {
  homeId: string;
  kind: string;
  unitNo: string | null;
  /** The home's name (the unit's display name); never a room list. */
  name: string;
  placement: UnitPlacement | null;
  by: number;
  mappings: readonly { homeLevelId: string; buildingLevelId: string }[];
}

/**
 * The engine's input for one unit: per BUILDING level the union of its mapped home levels' outlines and their combined heights
 * (a level without an outline or without usable heights is skipped: no prism, no warning), and the home levels that have placed
 * rooms but no mapping (`unmappedHomeLevelIds`).
 */
export function massingUnitOf(src: UnitSource, footprints: ReadonlyMap<string, LevelFootprint>, placedHomeLevelIds: readonly string[]): MassingUnit {
  const byBuildingLevel = new Map<string, LevelFootprint[]>();
  const mapped = new Set<string>();
  for (const m of src.mappings) {
    mapped.add(m.homeLevelId);
    const entry = footprints.get(m.homeLevelId);
    if (!entry || entry.outline.length === 0 || entry.heights === null) continue;
    const list = byBuildingLevel.get(m.buildingLevelId) ?? [];
    list.push(entry);
    byBuildingLevel.set(m.buildingLevelId, list);
  }
  const levels: MassingUnitLevel[] = [];
  for (const [levelId, parts] of byBuildingLevel) {
    const heights = combineLevelHeights(parts.map((p) => p.heights!));
    const outline = unionOutlines(parts).outline;
    if (heights === null || outline.length === 0) continue;
    levels.push({ levelId, outline, floorY: heights.floorY, maxCeiling: heights.maxCeiling });
  }
  return {
    homeId: src.homeId,
    kind: src.kind,
    unitNo: src.unitNo,
    name: src.name,
    placement: src.placement,
    by: src.by,
    levels,
    unmappedHomeLevelIds: placedHomeLevelIds.filter((id) => !mapped.has(id)),
  };
}

export interface MassingUnitLevelView {
  levelId: string;
  /** Multi-polygon in the unit's HOME frame (inner face, at most 32 vertices per ring); the client applies the placement. */
  outline: number[][][][];
  /** Building-frame heights: `by` + the home-frame floor, and that plus the level's largest ceiling height. */
  floorY: number;
  topY: number;
}
export interface MassingUnitView {
  homeId: string;
  kind: string;
  unitNo: string | null;
  name: string;
  placement: { bx: number; bz: number; bRotationY: number };
  by: number;
  levels: MassingUnitLevelView[];
  warnings: UnitWarning[];
}
export interface MassingView {
  levels: { id: string; elevation: number; kind: string; sortOrder: number }[];
  units: MassingUnitView[];
}

/** Millimetres: the massing is a display value, and full doubles would push the 50 x 8 worst case (262 kB measured) over the 250 kB gate (R3.7). `+ 0` drops a negative zero. */
const mm = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/** Keys that must never appear in a massing body (R3.4: no document, no deed data, no bağımsız bölüm number). */
export const MASSING_VIEW_FORBIDDEN_KEYS = ['document', 'bbNo', 'deedGrossArea'] as const;

/**
 * GET /buildings/:id/massing: the building levels and the PLACED units with their outlines (coarsened to `MASSING_TOLERANCE` and
 * `MASSING_MAX_VERTICES`, R3.2 decision 8), building-frame heights and the unit's warnings from `buildingChecks`.
 */
export function massingBody(levels: readonly BuildingLevelInput[], units: readonly MassingUnit[], checks: BuildingChecks): MassingView {
  const sorted = [...levels].sort((a, b) => a.sortOrder - b.sortOrder || a.elevation - b.elevation || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    levels: sorted.map((l) => ({ id: l.id, elevation: l.elevation, kind: l.kind, sortOrder: l.sortOrder })),
    units: units.flatMap((u): MassingUnitView[] => {
      if (u.placement === null) return [];
      return [{
        homeId: u.homeId,
        kind: u.kind,
        unitNo: u.unitNo ?? null,
        name: u.name ?? '',
        placement: { bx: u.placement.bx, bz: u.placement.bz, bRotationY: u.placement.bRotationY },
        by: u.by,
        levels: u.levels.map((l) => ({
          levelId: l.levelId,
          outline: capRings(l.outline, MASSING_TOLERANCE, MASSING_MAX_VERTICES).map((poly) => poly.map((ring) => ring.map((p) => [mm(p[0]), mm(p[1])]))),
          floorY: mm(u.by + l.floorY),
          topY: mm(u.by + l.floorY + l.maxCeiling),
        })),
        warnings: checks.byUnit[u.homeId] ?? [],
      }];
    }),
  };
}
