import earcut from 'earcut';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from './extrude';
import { capRings, FOOTPRINT_CLOSE } from './homeFootprint';
import { lowerMedian } from './homeShell';
import { offsetPolygon } from './offset';
import { closeRings, differenceMulti, intersectMulti, multiArea, normalisePoly, offsetMulti, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';

/**
 * P3-8a Rev 3, slice R3-1: the building massing (pure, no DOM, no three, no network types).
 *
 * A building view draws one extruded PRISM per unit level (never the home shell and never a room document, R3.2 decisions 1-6):
 * the unit's closed footprint outline (home frame, inner face of the walls, as `closeFootprint` returns it) is grown by
 * `WALL_THICKNESS` (the walls' outer face, so units 0.20 m apart touch and the block reads as one building) and extruded from
 * `by + floorY` up to `by + floorY + maxCeiling`: the unit's OWN height, never snapped to the building level, so a mismatch is
 * visible and warned. Each building level also gets a slab (`SLAB_THICKNESS`, `[E - 0.20, E]`) from `buildingLevelOutline`,
 * and the highest level that has a footprint a roof slab (an empty level above it has none). Plan and picking outlines stay inner-face.
 *
 * Frames: an outline arrives in its HOME frame; `placement` (`bx, bz, bRotationY`, the same `rotateY` convention as a space pose
 * and `spaceToHome`) maps it into the BUILDING frame. Growing and triangulating happen in the home frame and the finished
 * vertices are moved rigidly, so a moved unit is exactly congruent (earcut is not rotation invariant).
 *
 * Face convention for P3-9: outer face = closed floor outline + `WALL_THICKNESS`. `buildingLevelOutline` is the one owner of
 * "the building's outline per level"; P3-9 adds an optional exterior input that wins as the shell outline.
 */

// ───────────────────────────── constants ─────────────────────────────

/** Massing outlines are coarsened to this Douglas-Peucker tolerance (m) and vertex cap (R3.2 decision 8). */
export const MASSING_TOLERANCE = 0.1;
export const MASSING_MAX_VERTICES = 32;
/** Building level slab thickness (m): the slab occupies `[E - SLAB_THICKNESS, E]`; also the roof slab. */
export const SLAB_THICKNESS = 0.2;
/** A mapped home level farther than this (m) from its building level's elevation warns ELEVATION_MISMATCH; the limit itself is silent. */
export const ELEVATION_TOLERANCE = 0.1;
/** Slab allowance of the clear-height check: a clear height above `storey - 0.20` warns CLEAR_HEIGHT; the limit itself is silent. */
export const CLEAR_HEIGHT_SLAB = 0.2;
/** Two units overlapping on one building level by MORE than this (m2) warn OVERLAP. */
export const OVERLAP_MIN_AREA = 0.05;
/** Slack for boundary comparisons: a sum like 5.7 - 2.7 is 3.0000000000000004, and the limit must stay silent. */
const EPS = 1e-9;

// ───────────────────────────── types ─────────────────────────────

export type BuildingLevelKind = 'BASEMENT' | 'SEMI_BASEMENT' | 'GROUND' | 'NORMAL' | 'MEZZANINE' | 'ROOF_FLOOR' | 'TERRACE' | 'ATTIC';

export interface BuildingLevelInput {
  id: string;
  kind: BuildingLevelKind | string;
  /** 0 = lowest. Not unique in the database; ties are broken by elevation then id. */
  sortOrder: number;
  /** Finished floor, building frame, metres. */
  elevation: number;
}

/** home frame -> building frame: `building = rotateY(home, bRotationY) + (bx, bz)`. */
export interface UnitPlacement {
  bx: number;
  bz: number;
  bRotationY: number;
}

/** One building level of one unit: the union of the unit's home levels mapped to it (see `combineLevelHeights`). */
export interface MassingUnitLevel {
  /** The BUILDING level id. */
  levelId: string;
  /** Closed outline, HOME frame, inner face (`ClosedFootprint.outline`, then `capRings(…, MASSING_TOLERANCE, MASSING_MAX_VERTICES)`). */
  outline: MultiPoly2;
  /** Floor height in the home frame (without `by`). */
  floorY: number;
  /** Largest room ceiling height of the level (m). */
  maxCeiling: number;
}

export interface MassingUnit {
  homeId: string;
  kind: string;
  unitNo?: string | null;
  name?: string | null;
  /** `null` = not placed: no prism, no overlap. */
  placement: UnitPlacement | null;
  /** Vertical offset: building elevation of home-frame y = 0. */
  by: number;
  levels: readonly MassingUnitLevel[];
  /** Home levels that have placed rooms but no building level mapping (UNMAPPED_LEVEL). */
  unmappedHomeLevelIds?: readonly string[];
}

export interface BuildingMassingInput {
  levels: readonly BuildingLevelInput[];
  units: readonly MassingUnit[];
}

export interface MassingOptions {
  /** Outer-face growth (m). Default `WALL_THICKNESS`. */
  grow?: number;
  /** Closing distance of `buildingLevelOutline` (m). Default `FOOTPRINT_CLOSE`; 0 = no closing. */
  close?: number;
  /** Vertex cap and Douglas-Peucker tolerance of the building level outline. */
  vertexCap?: number;
  tolerance?: number;
}

// ───────────────────────────── storeys ─────────────────────────────

export interface BuildingStorey {
  id: string;
  kind: string;
  sortOrder: number;
  elevation: number;
  /** The next level up (by `sortOrder`), if any. */
  nextId: string | null;
  nextKind: string | null;
  nextElevation: number | null;
  /** `nextElevation - elevation`; null for the top level and when the next level is not above this one. */
  storey: number | null;
}

/** The levels ordered bottom to top with the derived storey height (not stored: `elevation[i+1] - elevation[i]`, §4 "Height"). */
export function buildingStoreys(levels: readonly BuildingLevelInput[]): BuildingStorey[] {
  const sorted = levels.filter((l) => Number.isFinite(l.elevation)).slice().sort((a, b) =>
    a.sortOrder - b.sortOrder || a.elevation - b.elevation || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted.map((l, i) => {
    const next = sorted[i + 1];
    const storey = next && next.elevation - l.elevation > 0 ? next.elevation - l.elevation : null;
    return {
      id: l.id,
      kind: l.kind,
      sortOrder: l.sortOrder,
      elevation: l.elevation,
      nextId: next?.id ?? null,
      nextKind: next?.kind ?? null,
      nextElevation: next?.elevation ?? null,
      storey,
    };
  });
}

// ───────────────────────────── heights ─────────────────────────────

/** One indoor placed room of a home level, as the cached outline entry's heights need it. */
export interface UnitRoomHeight {
  /** `homeLevel.elevation + space.elevation` (home frame). */
  floor: number;
  /** `rooms.ceiling_height`. */
  ceilingHeight: number;
  /** `STAIR_HALL` rooms do not set the level's floor (they may sit half a storey off). */
  kind?: string | null;
}

export interface LevelHeights {
  floorY: number;
  maxCeiling: number;
}

/**
 * `floorY` and `maxCeiling` of one home level (R3.2 decision 4): the lower median of the room floors and the largest ceiling
 * height over the level's indoor, non-STAIR_HALL, placed rooms (all of them when every room is a STAIR_HALL, as in
 * `homeShellMeshes`). Non-finite or non-positive entries are ignored; null when nothing usable is left.
 */
export function unitLevelHeights(rooms: readonly UnitRoomHeight[]): LevelHeights | null {
  const usable = rooms.filter((r) => Number.isFinite(r.floor) && Number.isFinite(r.ceilingHeight) && r.ceilingHeight > 0);
  if (usable.length === 0) return null;
  const reference = usable.filter((r) => r.kind !== 'STAIR_HALL');
  const used = reference.length > 0 ? reference : usable;
  return { floorY: lowerMedian(used.map((r) => r.floor)), maxCeiling: Math.max(...used.map((r) => r.ceilingHeight)) };
}

/**
 * Several home levels mapped to one building level (split levels, a raised area): the prism starts at the lowest floor and
 * reaches the highest top. Null for no parts.
 */
export function combineLevelHeights(parts: readonly LevelHeights[]): LevelHeights | null {
  if (parts.length === 0) return null;
  const floorY = Math.min(...parts.map((p) => p.floorY));
  const top = Math.max(...parts.map((p) => p.floorY + p.maxCeiling));
  return { floorY, maxCeiling: top - floorY };
}

// ───────────────────────────── outline helpers ─────────────────────────────

const mapMulti = (mp: MultiPoly2, f: (p: Vec2) => Vec2): MultiPoly2 => mp.map((poly) => poly.map((ring) => ring.map(f)));

/** home frame -> building frame (a proper rotation then a translation; orientation of every ring is kept). */
export function placeOutline(mp: MultiPoly2, placement: UnitPlacement): MultiPoly2 {
  return mapMulti(mp, (p) => {
    const [x, z] = rotateY(p, placement.bRotationY);
    return [x + placement.bx, z + placement.bz] as Vec2;
  });
}

function placementFinite(p: UnitPlacement | null): p is UnitPlacement {
  return p !== null && Number.isFinite(p.bx) && Number.isFinite(p.bz) && Number.isFinite(p.bRotationY);
}

/** True when no two non-adjacent edges of the ring properly cross (O(n^2); rings here have at most a few dozen vertices). */
function ringIsSimple(ring: readonly Vec2[]): boolean {
  const n = ring.length;
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const p = ring[i]!, q = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const r = ring[j]!, t = ring[(j + 1) % n]!;
      if (side(p, q, r) * side(p, q, t) < 0 && side(r, t, p) * side(r, t, q) < 0) return false;
    }
  }
  return true;
}

export interface GrownOutline {
  outline: MultiPoly2;
  /** True when a clipping step threw and the un-grown outline was used. */
  fallback: boolean;
}

/**
 * The outline grown by `d` (the walls' outer face). A hole-free ring whose plain mitre offset is a simple ring with every edge
 * still pointing the same way is offset directly (the common case and far cheaper); anything else goes through `offsetMulti`,
 * which is exact for notches, necks and holes. A clipping failure falls back to the un-grown outline and never throws.
 */
export function growOutline(mp: MultiPoly2, d: number = WALL_THICKNESS): GrownOutline {
  const base = mp.map((p) => normalisePoly(p)).filter((p) => p.length > 0);
  if (d === 0 || base.length === 0) return { outline: base, fallback: false };
  const out: MultiPoly2 = [];
  let fallback = false;
  for (const poly of base) {
    const fast = poly.length === 1 ? growSimpleRing(poly[0]!, d) : null;
    if (fast) {
      out.push([fast]);
      continue;
    }
    try {
      out.push(...offsetMulti([poly], d));
    } catch {
      out.push(poly);
      fallback = true;
    }
  }
  return { outline: out, fallback };
}

function growSimpleRing(ring: Vec2[], d: number): Vec2[] | null {
  const n = ring.length;
  if (n > 120) return null;
  const mitre = offsetPolygon(ring, d);
  const forward = ring.every((p, i) => {
    const q = ring[(i + 1) % n]!, a = mitre[i]!, b = mitre[(i + 1) % n]!;
    return (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) > 1e-9;
  });
  if (!forward || !mitre.every((v) => Number.isFinite(v[0]) && Number.isFinite(v[1])) || !ringIsSimple(mitre)) return null;
  const clean = normalisePoly([mitre]);
  return clean.length === 1 ? clean[0]! : null;
}

// ───────────────────────────── the level outline ─────────────────────────────

/** `'UNITS'`: the union of the placed units' outlines. P3-9 adds the scanned facade footprint as a second source that wins as the shell. */
export type BuildingOutlineSource = 'UNITS';

export interface BuildingLevelOutline {
  /** Building frame, inner face, closed and capped: polygons of rings (outer first, holes after), open rings. */
  outline: MultiPoly2;
  source: BuildingOutlineSource;
  /** True when a clipping step threw and the union (or the raw outlines) were used instead of the closed union. */
  fallback: boolean;
}

/**
 * THE owner of "the building's outline per level" (R3.2 decision 2): the union of the placed units' outlines (building frame),
 * closed over party-wall gaps narrower than `2 * close` (0.15-0.40 m gaps fill in; larger yards stay) and coarsened with
 * `capRings`. Like `closeFootprint`, a clipping failure falls back (to the union alone, and to the raw outlines when even the
 * union throws) and never throws. Empty input gives an empty outline. API, web 3D, phone and P3-9 all call this.
 */
export function buildingLevelOutline(outlines: readonly MultiPoly2[], opts: MassingOptions = {}): BuildingLevelOutline {
  const close = opts.close ?? FOOTPRINT_CLOSE;
  const tolerance = opts.tolerance ?? MASSING_TOLERANCE;
  const cap = opts.vertexCap ?? MASSING_MAX_VERTICES;
  const live = outlines.filter((o) => o.length > 0);
  if (live.length === 0) return { outline: [], source: 'UNITS', fallback: false };
  let union: MultiPoly2;
  try {
    union = unionMulti(live);
  } catch {
    return { outline: capRings(live.flat(), tolerance, cap), source: 'UNITS', fallback: true };
  }
  if (!(close > 0)) return { outline: capRings(union, tolerance, cap), source: 'UNITS', fallback: false };
  try {
    return { outline: capRings(closeRings(union, close), tolerance, cap), source: 'UNITS', fallback: false };
  } catch {
    return { outline: capRings(union, tolerance, cap), source: 'UNITS', fallback: true };
  }
}

// ───────────────────────────── prisms ─────────────────────────────

export interface UnitPrism {
  homeId: string;
  kind: string;
  /** The BUILDING level. */
  levelId: string;
  /** Building frame, INNER face: what the plan draws, what overlaps and picking use. */
  outline: MultiPoly2;
  /** Building frame, OUTER face (`outline` grown by `WALL_THICKNESS`): what is extruded. */
  grown: MultiPoly2;
  /** `by + floorY` and `by + floorY + maxCeiling`. */
  y0: number;
  y1: number;
  /** True when growing fell back to the un-grown outline. */
  fallback: boolean;
}

/**
 * The prism of one unit on one building level, or null when the unit is not placed, has no outline on that level or has a
 * non-finite or non-positive height. Heights: `by + floorY` to `by + floorY + maxCeiling` (the unit's own, never snapped).
 */
export function unitLevelPrism(unit: MassingUnit, level: MassingUnitLevel, opts: MassingOptions = {}): UnitPrism | null {
  const placement = unit.placement;
  if (!placementFinite(placement) || level.outline.length === 0) return null;
  if (![unit.by, level.floorY, level.maxCeiling].every(Number.isFinite) || !(level.maxCeiling > 0)) return null;
  const grown = growOutline(level.outline, opts.grow ?? WALL_THICKNESS);
  if (grown.outline.length === 0) return null;
  const y0 = unit.by + level.floorY;
  return {
    homeId: unit.homeId,
    kind: unit.kind,
    levelId: level.levelId,
    outline: placeOutline(level.outline, placement),
    grown: placeOutline(grown.outline, placement),
    y0,
    y1: y0 + level.maxCeiling,
    fallback: grown.fallback,
  };
}

// ───────────────────────────── the massing value ─────────────────────────────

export interface MassingLevel {
  id: string;
  kind: string;
  sortOrder: number;
  elevation: number;
  /** Derived storey height; null for the top level. */
  storey: number | null;
  /** The level's floor and its top: `elevation + storey`, or the highest prism top when the storey is unknown. */
  y0: number;
  y1: number;
  /** Slab occupying `[elevation - SLAB_THICKNESS, elevation]`. */
  slab: { y0: number; y1: number };
  /** Roof slab on the highest level with a footprint (`[topY, topY + SLAB_THICKNESS]`; an empty level above it has none), null elsewhere. */
  roof: { y0: number; y1: number } | null;
  /** Union of the placed units' inner outlines (building frame). */
  outline: BuildingLevelOutline;
  /** `outline` grown by `WALL_THICKNESS` (the slab's plan). */
  shell: MultiPoly2;
  prisms: UnitPrism[];
}

/** What the building view consumes (never the API shape): a different outline source changes nothing in the renderer. */
export interface BuildingMassing {
  levels: MassingLevel[];
  /** True when any outline step fell back. */
  fallback: boolean;
}

const byHomeId = (a: UnitPrism, b: UnitPrism): number => (a.homeId < b.homeId ? -1 : a.homeId > b.homeId ? 1 : a.levelId < b.levelId ? -1 : a.levelId > b.levelId ? 1 : 0);

/** The massing of a building: per level (bottom to top) the prisms of the placed units, the level outline, slab and roof heights. Deterministic. */
export function buildingMassing(input: BuildingMassingInput, opts: MassingOptions = {}): BuildingMassing {
  const storeys = buildingStoreys(input.levels);
  const known = new Set(storeys.map((s) => s.id));
  const prismsByLevel = new Map<string, UnitPrism[]>();
  let fallback = false;
  for (const unit of input.units) {
    for (const level of unit.levels) {
      if (!known.has(level.levelId)) continue;
      const prism = unitLevelPrism(unit, level, opts);
      if (!prism) continue;
      fallback ||= prism.fallback;
      const list = prismsByLevel.get(level.levelId);
      if (list) list.push(prism);
      else prismsByLevel.set(level.levelId, [prism]);
    }
  }
  const parts = storeys.map((s) => {
    const prisms = (prismsByLevel.get(s.id) ?? []).sort(byHomeId);
    const outline = buildingLevelOutline(prisms.map((p) => p.outline), opts);
    const grown = growOutline(outline.outline, opts.grow ?? WALL_THICKNESS);
    fallback ||= outline.fallback || grown.fallback;
    return { s, prisms, outline, grown };
  });
  // The roof sits on the highest level that has a footprint: a top level with no placed unit (an empty storey above the last occupied one)
  // contributes nothing, so the building is not left without a roof.
  const roofLevelId = [...parts].reverse().find((x) => x.grown.outline.length > 0)?.s.id ?? null;
  const levels: MassingLevel[] = parts.map(({ s, prisms, outline, grown }) => {
    const highest = prisms.length > 0 ? Math.max(...prisms.map((p) => p.y1)) : s.elevation;
    const y1 = s.storey !== null ? s.elevation + s.storey : highest;
    const roofY = Math.max(highest, s.elevation);
    return {
      id: s.id,
      kind: s.kind,
      sortOrder: s.sortOrder,
      elevation: s.elevation,
      storey: s.storey,
      y0: s.elevation,
      y1,
      slab: { y0: s.elevation - SLAB_THICKNESS, y1: s.elevation },
      roof: s.id === roofLevelId ? { y0: roofY, y1: roofY + SLAB_THICKNESS } : null,
      outline,
      shell: grown.outline,
      prisms,
    };
  });
  return { levels, fallback };
}

// ───────────────────────────── warnings ─────────────────────────────

export type UnitWarningCode = 'ELEVATION_MISMATCH' | 'CLEAR_HEIGHT' | 'UNMAPPED_LEVEL' | 'OVERLAP';

export interface UnitWarning {
  code: UnitWarningCode;
  /** The building level concerned (absent for an unmapped HOME level). */
  levelId?: string;
  /** UNMAPPED_LEVEL: the home level without a mapping. */
  homeLevelId?: string;
  /** ELEVATION_MISMATCH: `by + floorY - E` (signed, m). CLEAR_HEIGHT: the clear height (m). OVERLAP: the overlap area (m2). */
  value?: number;
  /** CLEAR_HEIGHT: the limit `storey - 0.20`. ELEVATION_MISMATCH: the tolerance. */
  limit?: number;
  /** OVERLAP: the other unit. */
  otherHomeId?: string;
}

/**
 * The per-unit warnings that need no other unit (R3.2 decision 9); never blocks a save:
 * - ELEVATION_MISMATCH: `|by + floorY - E| > 0.10` for a mapped level (0.10 itself is silent);
 * - CLEAR_HEIGHT: `maxCeiling > storey - 0.20` (0.20 m slab; the limit itself is silent), skipped for the top level, for a level whose
 *   storey is unknown, and when the next level is a MEZZANINE (a mezzanine may overlap the storey below, §4);
 * - UNMAPPED_LEVEL: a home level with placed rooms but no building level, or a mapping to a building level that does not exist.
 */
export function unitLevelChecks(unit: MassingUnit, levels: readonly BuildingLevelInput[] | readonly BuildingStorey[]): UnitWarning[] {
  const storeys = isStoreyList(levels) ? levels : buildingStoreys(levels);
  const byId = new Map(storeys.map((s) => [s.id, s]));
  const out: UnitWarning[] = [];
  for (const level of unit.levels) {
    const s = byId.get(level.levelId);
    if (!s) {
      out.push({ code: 'UNMAPPED_LEVEL', levelId: level.levelId });
      continue;
    }
    if (!Number.isFinite(unit.by) || !Number.isFinite(level.floorY)) continue;
    const diff = unit.by + level.floorY - s.elevation;
    if (Math.abs(diff) > ELEVATION_TOLERANCE + EPS) out.push({ code: 'ELEVATION_MISMATCH', levelId: s.id, value: diff, limit: ELEVATION_TOLERANCE });
    if (s.storey !== null && s.nextKind !== 'MEZZANINE' && Number.isFinite(level.maxCeiling)) {
      const limit = s.storey - CLEAR_HEIGHT_SLAB;
      if (level.maxCeiling > limit + EPS) out.push({ code: 'CLEAR_HEIGHT', levelId: s.id, value: level.maxCeiling, limit });
    }
  }
  for (const homeLevelId of unit.unmappedHomeLevelIds ?? []) out.push({ code: 'UNMAPPED_LEVEL', homeLevelId });
  return out;
}

const isStoreyList = (l: readonly BuildingLevelInput[] | readonly BuildingStorey[]): l is readonly BuildingStorey[] => l.length > 0 && 'nextId' in l[0]!;

/** One placed unit outline on one building level (building frame, inner face), the input of `unitOverlaps`. */
export interface PlacedUnitOutline {
  homeId: string;
  levelId: string;
  outline: MultiPoly2;
}

export interface UnitOverlap {
  levelId: string;
  a: string;
  b: string;
  /** m2 after the double-height voids are removed. */
  area: number;
}

type Box = { x0: number; z0: number; x1: number; z1: number };
function boxOf(mp: MultiPoly2): Box {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const poly of mp) for (const [x, z] of poly[0] ?? []) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return { x0, z0, x1, z1 };
}
const boxesMeet = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;

/**
 * Pairs of units overlapping on one building level by MORE than `OVERLAP_MIN_AREA` (R3.2 decision 10): polygon-clipping
 * `intersection` behind a bounding-box prefilter. `voids` (per building level) are subtracted from every overlap first: the
 * footprint of a unit taller than its storey is void on the level above (§4 "Mezzanine and double height"). Overlap between
 * units is a placement warning, never an area deduction. A pair whose clipping throws is skipped (never a false alarm, never a
 * throw). Result order: level, then pair, in the order of `items`.
 */
export function unitOverlaps(items: readonly PlacedUnitOutline[], voids?: ReadonlyMap<string, MultiPoly2>): UnitOverlap[] {
  const perLevel = new Map<string, { item: PlacedUnitOutline; box: Box }[]>();
  for (const item of items) {
    if (item.outline.length === 0) continue;
    const list = perLevel.get(item.levelId) ?? [];
    list.push({ item, box: boxOf(item.outline) });
    perLevel.set(item.levelId, list);
  }
  const out: UnitOverlap[] = [];
  for (const [levelId, list] of perLevel) {
    const levelVoid = voids?.get(levelId);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!, b = list[j]!;
        if (a.item.homeId === b.item.homeId || !boxesMeet(a.box, b.box)) continue;
        try {
          let region = intersectMulti(a.item.outline, b.item.outline);
          if (region.length > 0 && levelVoid && levelVoid.length > 0) region = differenceMulti(region, levelVoid);
          const area = multiArea(region);
          if (area > OVERLAP_MIN_AREA + EPS) out.push({ levelId, a: a.item.homeId, b: b.item.homeId, area });
        } catch {
          /* clipping failed on every grid: no verdict for this pair */
        }
      }
    }
  }
  return out;
}

export interface BuildingChecks {
  /** Every unit of the input has an entry (empty when nothing is wrong), in input order of `units`. */
  byUnit: Record<string, UnitWarning[]>;
}

/**
 * The part of a tall unit's footprint (`placed`, building frame) that is open on the level above: the footprint minus the unit's OWN outline on that
 * level. A duplex has a floor of its own upstairs, which is no void; a unit with no outline there (it stands under another unit's floor) is open over
 * its whole footprint, as is the footprint when the clipping fails (never a false alarm).
 */
function openAbove(placed: MultiPoly2, unit: MassingUnit, upperLevelId: string): MultiPoly2 {
  const own = unit.levels.find((l) => l.levelId === upperLevelId);
  if (!own || own.outline.length === 0) return placed;
  try {
    return differenceMulti(placed, placeOutline(own.outline, unit.placement as UnitPlacement));
  } catch {
    return placed;
  }
}

/**
 * All warnings of a building at once (`unitLevelChecks` per unit plus OVERLAP between units, added to both units). A unit taller
 * than its storey (its top more than 0.10 m above the next level's floor) voids its footprint on the level above for the overlap
 * check only, except where the unit has a floor of its own there (`openAbove`): a duplex's overlaps over its own upstairs are real.
 */
export function buildingChecks(input: BuildingMassingInput): BuildingChecks {
  const storeys = buildingStoreys(input.levels);
  const byId = new Map(storeys.map((s) => [s.id, s]));
  const byUnit: Record<string, UnitWarning[]> = {};
  const items: PlacedUnitOutline[] = [];
  const voidParts = new Map<string, MultiPoly2[]>();
  for (const unit of input.units) {
    byUnit[unit.homeId] = unitLevelChecks(unit, storeys);
    if (!placementFinite(unit.placement)) continue;
    for (const level of unit.levels) {
      const s = byId.get(level.levelId);
      if (!s || level.outline.length === 0) continue;
      const placed = placeOutline(level.outline, unit.placement);
      items.push({ homeId: unit.homeId, levelId: level.levelId, outline: placed });
      if (s.nextId !== null && s.nextElevation !== null && Number.isFinite(unit.by + level.floorY + level.maxCeiling)
        && unit.by + level.floorY + level.maxCeiling > s.nextElevation + ELEVATION_TOLERANCE + EPS) {
        const list = voidParts.get(s.nextId) ?? [];
        list.push(openAbove(placed, unit, s.nextId));
        voidParts.set(s.nextId, list);
      }
    }
  }
  const voids = new Map<string, MultiPoly2>();
  for (const [levelId, parts] of voidParts) {
    try {
      voids.set(levelId, unionMulti(parts));
    } catch {
      voids.set(levelId, parts.flat());
    }
  }
  for (const o of unitOverlaps(items, voids)) {
    byUnit[o.a]?.push({ code: 'OVERLAP', levelId: o.levelId, value: o.area, otherHomeId: o.b });
    byUnit[o.b]?.push({ code: 'OVERLAP', levelId: o.levelId, value: o.area, otherHomeId: o.a });
  }
  return { byUnit };
}

// ───────────────────────────── summaries ─────────────────────────────

export interface RoomSummary {
  rooms: number;
  salons: number;
  /** "3+1": plain text; the "(tahmini)" suffix is UI wording, and the value never goes into a deed field. */
  label: string;
}

/**
 * The "3+1" hint (R3.2 decision 12, owner question Q1): rooms = BEDROOM + KIDS, salons = LIVING; every other type (STUDY, DINING,
 * KITCHEN, bathrooms, ...) and null are ignored. Null when there is neither a room nor a salon. A scan with a LIVING and no bedroom
 * reads "0+1" (the hint cannot know it is a studio; Q1 offers no override in v1).
 */
export function roomSummary(roomTypes: readonly (string | null | undefined)[]): RoomSummary | null {
  let rooms = 0, salons = 0;
  for (const t of roomTypes) {
    if (t === 'BEDROOM' || t === 'KIDS') rooms++;
    else if (t === 'LIVING') salons++;
  }
  if (rooms === 0 && salons === 0) return null;
  return { rooms, salons, label: `${rooms}+${salons}` };
}

// ───────────────────────────── geometry helpers for placement ─────────────────────────────

/** Area centroid of a multi-polygon (holes subtract); null when its area is zero. Orientation of the rings does not matter (outer first). */
export function outlineCentroid(mp: MultiPoly2): Vec2 | null {
  let a = 0, cx = 0, cz = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      const n = ring.length;
      if (n < 3) return;
      let ra = 0, rx = 0, rz = 0;
      for (let k = 0; k < n; k++) {
        const p = ring[k]!, q = ring[(k + 1) % n]!;
        const cr = p[0] * q[1] - q[0] * p[1];
        ra += cr;
        rx += (p[0] + q[0]) * cr;
        rz += (p[1] + q[1]) * cr;
      }
      if (Math.abs(ra) < 1e-12) return;
      // Weight = |area| of the ring, negative for a hole; the ring centroid is rx / (3 ra) either way.
      const w = (i === 0 ? 1 : -1) * Math.abs(ra / 2);
      cx += (rx / (3 * ra)) * w;
      cz += (rz / (3 * ra)) * w;
      a += w;
    });
  }
  return a > 1e-12 ? [cx / a, cz / a] : null;
}

/**
 * The north angle to draw (R3.2 decision 16; P3-8c-2 reads it through here): `building.northAngle ?? home.northAngle`, radians,
 * counter-clockwise in plan view from plan-up (-z) to north (§7). Null when neither is set or finite.
 *
 * `building.northAngle` lives in the BUILDING frame. A sheet drawn in the HOME frame passes `unitRotationY` (the unit's
 * `bRotationY`): the building's angle becomes `building - bRotationY` (normalised to (-pi, pi]; `northDirection` pins the sign),
 * and the home's own angle is already in the home frame and passes through unchanged.
 */
export function effectiveNorthAngle(
  building: { northAngle?: number | null } | null | undefined,
  home?: { northAngle?: number | null } | null,
  opts: { unitRotationY?: number | null } = {},
): number | null {
  const b = building?.northAngle;
  if (typeof b === 'number' && Number.isFinite(b)) {
    const r = opts.unitRotationY;
    if (typeof r === 'number' && Number.isFinite(r)) return normaliseAngle(b - r);
    return b;
  }
  const h = home?.northAngle;
  return typeof h === 'number' && Number.isFinite(h) ? h : null;
}

/** Unit vector of north in plan coordinates (x right, z down) for a north angle: `[-sin a, -cos a]` (0 = plan-up = -z, counter-clockwise on screen). */
export function northDirection(angle: number): Vec2 {
  return [-Math.sin(angle), -Math.cos(angle)];
}

function normaliseAngle(a: number): number {
  let r = a % (2 * Math.PI);
  if (r > Math.PI) r -= 2 * Math.PI;
  else if (r <= -Math.PI) r += 2 * Math.PI;
  return r;
}

// ───────────────────────────── meshes ─────────────────────────────

/** Triangle mesh in the shape of the engine's `MeshData` (xyz, normals, uv in metres, 32-bit indices). */
export interface BuildingMeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/** The merged prisms of one level: vertex colour by unit kind (rgb 0..1), one range per prism in `ranges`. */
export interface BuildingUnitsMesh extends BuildingMeshData {
  colors: Float32Array;
}

/** Triangle `[triStart, triStart + triCount)` of the units mesh belongs to `homeId` (the picking table; ranges partition the mesh). */
export interface UnitFaceRange {
  homeId: string;
  levelId: string;
  triStart: number;
  triCount: number;
}

export interface BuildingLevelMeshes {
  levelId: string;
  sortOrder: number;
  units: BuildingUnitsMesh;
  ranges: UnitFaceRange[];
  /** Level slab (and the roof slab on the top level): top, bottom and sides. */
  slab: BuildingMeshData;
  /** Line-segment pairs (xyz, xyz) along the top and bottom rings of every prism, for a `LineSegments` draw. */
  edges: Float32Array;
}

export interface BuildingMeshStats {
  triangles: number;
  /** Non-empty draws: per level the units mesh, the slab and the edge lines (ground and compass are the view's own). */
  meshes: number;
  vertices: number;
  /** Bytes of every typed array. */
  bytes: number;
}

export interface BuildingMeshes {
  levels: BuildingLevelMeshes[];
  stats: BuildingMeshStats;
}

/** Neutral per-kind colours (rgb 0..1) of the prisms. */
export const UNIT_KIND_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  FLAT: [0.8, 0.78, 0.74],
  SHOP: [0.86, 0.74, 0.56],
  OFFICE: [0.66, 0.74, 0.82],
  STORAGE: [0.7, 0.68, 0.64],
  PARKING: [0.62, 0.64, 0.68],
  COMMON: [0.78, 0.82, 0.76],
  TECHNICAL: [0.72, 0.66, 0.66],
  OTHER: [0.76, 0.76, 0.76],
};
export const unitKindColor = (kind: string): readonly [number, number, number] => UNIT_KIND_COLORS[kind] ?? UNIT_KIND_COLORS.OTHER!;

class Acc {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly idx: number[] = [];
  readonly col: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c?: readonly number[]): number {
    const i = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    if (c) this.col.push(c[0]!, c[1]!, c[2]!);
    return i;
  }

  /** A vertical face over the ring edges, facing out of the region (outer rings outward, hole rings into the hole). */
  sides(poly: Poly2, y0: number, y1: number, c?: readonly number[]): void {
    for (const ring of poly) {
      let s = 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (!(len > 1e-9)) continue;
        const nx = dz / len, nz = -dx / len;
        const a0 = this.vertex(a[0], y0, a[1], nx, 0, nz, s, y0, c);
        const b0 = this.vertex(b[0], y0, b[1], nx, 0, nz, s + len, y0, c);
        const b1 = this.vertex(b[0], y1, b[1], nx, 0, nz, s + len, y1, c);
        const a1 = this.vertex(a[0], y1, a[1], nx, 0, nz, s, y1, c);
        this.idx.push(a0, b1, b0, a0, a1, b1);
        s += len;
      }
    }
  }

  /** The horizontal cap of a polygon with holes at height `y`; `up` = facing +y. Shared ring vertices, earcut triangulation. */
  cap(poly: Poly2, y: number, up: boolean, c?: readonly number[]): void {
    const flat: number[] = [];
    const pts: Vec2[] = [];
    const holes: number[] = [];
    poly.forEach((ring, i) => {
      if (i > 0) holes.push(pts.length);
      for (const p of ring) {
        flat.push(p[0], p[1]);
        pts.push(p);
      }
    });
    if (pts.length < 3) return;
    const base = this.pos.length / 3;
    for (const p of pts) this.vertex(p[0], y, p[1], 0, up ? 1 : -1, 0, p[0], p[1], c);
    const tri = earcut(flat, holes.length > 0 ? holes : undefined, 2);
    for (let t = 0; t + 2 < tri.length; t += 3) {
      const a = tri[t]!, b = tri[t + 1]!, d = tri[t + 2]!;
      const pa = pts[a]!, pb = pts[b]!, pd = pts[d]!;
      const cross = (pb[0] - pa[0]) * (pd[1] - pa[1]) - (pb[1] - pa[1]) * (pd[0] - pa[0]);
      // 2D cross > 0 (counter-clockwise in x,z) means a -y normal in this right-handed frame, so flip for the top.
      const flip = up ? cross > 0 : cross < 0;
      this.idx.push(base + a, base + (flip ? d : b), base + (flip ? b : d));
    }
  }

  data(): BuildingMeshData {
    return { positions: new Float32Array(this.pos), normals: new Float32Array(this.nor), uvs: new Float32Array(this.uv), indices: new Uint32Array(this.idx) };
  }
}

/** Number of triangles of a prism: `2 * V` side triangles plus the top cap (`V + 2h - 2` with `V` ring vertices and `h` holes); the bottom is hidden by the slab. */
export function prismTriangleCount(poly: Poly2): number {
  const total = poly.reduce((s, r) => s + r.length, 0);
  return 2 * total + (total + 2 * (poly.length - 1) - 2);
}

const pushEdges = (out: number[], poly: Poly2, y0: number, y1: number): void => {
  for (const ring of poly) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      out.push(a[0], y1, a[1], b[0], y1, b[1], a[0], y0, a[1], b[0], y0, b[1]);
    }
  }
};

const EMPTY_MESH = (): BuildingMeshData => ({ positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) });

/**
 * One merged geometry per building level (R3.2 decision 17): the prisms (vertex colour by unit kind, a triangle range per
 * prism), one slab mesh (with the roof slab on the top level) and one edge-line buffer: three draws per level, so 50 units on 8
 * levels stay far below 30 draws and 90k triangles even at the vertex cap. Deterministic.
 */
export function buildingMeshes(massing: BuildingMassing): BuildingMeshes {
  let triangles = 0, meshes = 0, vertices = 0, bytes = 0;
  const levels: BuildingLevelMeshes[] = massing.levels.map((level) => {
    const units = new Acc();
    const ranges: UnitFaceRange[] = [];
    const edges: number[] = [];
    for (const prism of level.prisms) {
      const start = units.triangles;
      const c = unitKindColor(prism.kind);
      for (const poly of prism.grown) {
        units.sides(poly, prism.y0, prism.y1, c);
        units.cap(poly, prism.y1, true, c);
        pushEdges(edges, poly, prism.y0, prism.y1);
      }
      ranges.push({ homeId: prism.homeId, levelId: prism.levelId, triStart: start, triCount: units.triangles - start });
    }
    const slab = new Acc();
    for (const poly of level.shell) {
      slab.sides(poly, level.slab.y0, level.slab.y1);
      slab.cap(poly, level.slab.y1, true);
      slab.cap(poly, level.slab.y0, false);
      if (level.roof) {
        slab.sides(poly, level.roof.y0, level.roof.y1);
        slab.cap(poly, level.roof.y1, true);
        slab.cap(poly, level.roof.y0, false);
      }
    }
    const unitsMesh: BuildingUnitsMesh = { ...units.data(), colors: new Float32Array(units.col) };
    const slabMesh = slab.idx.length > 0 ? slab.data() : EMPTY_MESH();
    const edgeBuf = new Float32Array(edges);
    for (const m of [unitsMesh, slabMesh]) {
      triangles += m.indices.length / 3;
      vertices += m.positions.length / 3;
      bytes += m.positions.byteLength + m.normals.byteLength + m.uvs.byteLength + m.indices.byteLength;
      if (m.indices.length > 0) meshes++;
    }
    bytes += unitsMesh.colors.byteLength + edgeBuf.byteLength;
    if (edgeBuf.length > 0) meshes++;
    return { levelId: level.id, sortOrder: level.sortOrder, units: unitsMesh, ranges, slab: slabMesh, edges: edgeBuf };
  });
  return { levels, stats: { triangles, meshes, vertices, bytes } };
}

/** The unit owning triangle `faceIndex` of a level's units mesh (binary search of the range table), or null (outside every range). */
export function unitAtFace(ranges: readonly UnitFaceRange[], faceIndex: number): string | null {
  if (!Number.isInteger(faceIndex) || faceIndex < 0) return null;
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (faceIndex < r.triStart) hi = mid - 1;
    else if (faceIndex >= r.triStart + r.triCount) lo = mid + 1;
    else return r.homeId;
  }
  return null;
}

// ───────────────────────────── synthetic fixture ─────────────────────────────

export interface SyntheticBuildingOptions {
  /** Vertices of the typical outline; default 12-20 per unit (a few L shapes with a hole). Use 32 or 64 for the vertex-cap profiles. */
  vertices?: number;
  /** Every unit on EVERY level (the `units * levels` worst case of R3.3) instead of spread over the levels (R3.7: 5-7 per level for 50 x 8). */
  stacked?: boolean;
}

export interface SyntheticBuilding extends BuildingMassingInput {
  levels: BuildingLevelInput[];
  units: MassingUnit[];
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** A rounded-rectangle ring of exactly `n` non-collinear vertices inside `[0, w] x [0, h]` (a superellipse, counter-clockwise). */
function roundedRing(n: number, w: number, h: number): Vec2[] {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    const c = Math.cos(t), s = Math.sin(t);
    const e = 2 / 6;
    return [w / 2 + (w / 2) * Math.sign(c) * Math.abs(c) ** e, h / 2 + (h / 2) * Math.sign(s) * Math.abs(s) ** e] as Vec2;
  });
}

/**
 * A deterministic building for tests and the perf gate (no API, no database): `unitCount` units over `levelCount` building levels
 * (3.00 m apart, level 0 GROUND), each unit a 10 x 8 m cell of a grid with 0.20 m party walls, its home frame offset and sometimes
 * turned by a half turn so the placement is non-trivial, heights matching the level (no warnings by default), ceilings 2.60-2.75 m.
 * Every seventh unit is an L shape with a courtyard hole. Same arguments, same output.
 */
export function syntheticBuilding(unitCount: number, levelCount: number, seed = 1, opts: SyntheticBuildingOptions = {}): SyntheticBuilding {
  const rnd = lcg(seed * 2654435761 + 12345);
  const levels: BuildingLevelInput[] = Array.from({ length: levelCount }, (_, i) => ({ id: `L${i}`, kind: i === 0 ? 'GROUND' : 'NORMAL', sortOrder: i, elevation: i * 3 }));
  const cols = Math.max(1, Math.ceil(Math.sqrt(opts.stacked ? unitCount : Math.ceil(unitCount / Math.max(1, levelCount)))));
  const units: MassingUnit[] = [];
  for (let i = 0; i < unitCount; i++) {
    const cell = opts.stacked ? i : Math.floor(i / Math.max(1, levelCount));
    const cx = (cell % cols) * 10.2 + 5, cz = Math.floor(cell / cols) * 8.2 + 4;
    const ring: Poly2 = i % 7 === 3
      ? [[[0, 0], [10, 0], [10, 8], [5, 8], [5, 5], [0, 5]], [[2, 1.5], [2, 3.5], [4, 3.5], [4, 1.5]]]
      : [roundedRing(opts.vertices ?? 12 + Math.floor(rnd() * 9), 10, 8)];
    // A half turn keeps the 10 x 8 cell; a quarter turn would not fit it.
    const rot = rnd() < 0.5 ? 0 : Math.PI;
    const [rx, rz] = rotateY([5, 4], rot);
    const outline: MultiPoly2 = [normalisePoly(ring)];
    const onLevels = opts.stacked ? levels : [levels[i % levelCount]!];
    units.push({
      homeId: `H${String(i).padStart(3, '0')}`,
      kind: i % 9 === 0 ? 'SHOP' : 'FLAT',
      unitNo: String(i + 1),
      name: `Daire ${i + 1}`,
      placement: { bx: cx - rx, bz: cz - rz, bRotationY: rot },
      // The home's level elevations equal the building's, so `by + floorY` is the level elevation on the dot.
      by: 0,
      levels: onLevels.map((l) => ({ levelId: l.id, outline, floorY: l.elevation, maxCeiling: 2.6 + Math.round(rnd() * 15) / 100 })),
    });
  }
  return { levels, units };
}
