import type { Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from './extrude';
import { isDollhouseDrawable, type DollhouseInput } from './homeDollhouse';
import { homeStairs, type HomeStair } from './homeStairs';
import { hasFootprint, isOutdoorSpace, lowerMedian, roomInfo, SHELL_CAP_THICKNESS, TALL_MARGIN } from './homeShell';
import {
  ENVELOPE_BUILDING_SLOT_CLOSE,
  ENVELOPE_DEFAULT_WALL,
  ENVELOPE_STEP_MIN,
  ENVELOPE_WALL_MAX,
  ENVELOPE_WALL_MIN,
  type EnvelopeLevel,
  type EnvelopeNote,
  type EnvelopeOptions,
  type EnvelopeRoom,
  type EnvelopeThickness,
} from './envelopeTypes';
import { CLOSE_MARGIN, finite, levelOutlineAt, meanWidth, SLAB_UNDER_FLOOR, type OutlineAt, type OutlineClose } from './envelopeGeometry';
import { closeFootprint } from './homeFootprint';
import { closeWithGaps, differenceMulti, offsetMulti, unionMulti, type MultiPoly2 } from './offsetRing';
import { signedArea } from './polygon';

/** The cap tucks this far under the upper walls (the shell's `UPPER_OVERLAP`). */
const UPPER_OVERLAP = 0.05;

/**
 * `homes.outer_wall_thickness` when it is a usable value (0.05..1.0 m), else the default estimate (`ENVELOPE_DEFAULT_WALL`).
 * The thickness is an estimate in either case and never changes an area on the plan; `source` says where it came from.
 */
export function resolveWallThickness(value: number | null | undefined): EnvelopeThickness {
  if (typeof value === 'number' && finite(value) && value >= ENVELOPE_WALL_MIN && value <= ENVELOPE_WALL_MAX) return { value, source: 'HOME' };
  return { value: ENVELOPE_DEFAULT_WALL, source: 'DEFAULT' };
}

function safeStairs(input: DollhouseInput): HomeStair[] {
  try {
    return homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
  } catch {
    return [];
  }
}

/** Does a stair from `lowerId` to `upperId` pass through the level of rank `here` (from the lower level up to below the upper one)? */
const levelCrosses = (rank: ReadonlyMap<string, number>, lowerId: string, upperId: string, levelId: string): boolean => {
  const lo = rank.get(lowerId), up = rank.get(upperId), here = rank.get(levelId);
  return lo !== undefined && up !== undefined && here !== undefined && lo <= here && here < up;
};

/** The steps of `diff` that are wider than scan misalignment (`ENVELOPE_STEP_MIN`). */
const realSteps = (diff: MultiPoly2): MultiPoly2 => diff.filter((poly) => meanWidth(poly) >= ENVELOPE_STEP_MIN);

/**
 * P3-8e building mode, a failed union of a level: the units' own outlines side by side (each unit's rooms unioned on their own, the results simply
 * listed, so they may overlap), the level flagged approximate. A level of one unit has nothing to split and keeps the plain fallback of `levelOutlineAt`.
 */
function unitsSideBySide(indoor: readonly ReturnType<typeof roomInfo>[], t: number, close: OutlineClose, unitOf: Readonly<Record<string, string>>, failed: OutlineAt): OutlineAt {
  const groups = new Map<string, Vec2[][]>();
  for (const r of indoor) {
    const key = unitOf[r.space.id] ?? `#${r.space.id}`;
    const list = groups.get(key) ?? [];
    list.push(r.poly);
    groups.set(key, list);
  }
  if (groups.size < 2) return failed;
  const parts = [...groups.values()].map((polys) => levelOutlineAt(polys, t, close));
  return { outline: parts.flatMap((p) => p.outline), closed: parts.flatMap((p) => p.closed), fallback: true };
}

/**
 * P3-8e building level outline, built UNIT BY UNIT: each unit's rooms are closed over their partition gaps and simplified (`closeFootprint`, the
 * outline of a home: at most 64 vertices, so a flat of six rooms is one polygon of a handful of vertices), that outline is grown by the wall
 * thickness `t` and cached per unit and level, and only these few polygons are unioned and closed over the slots between the units. The cost no
 * longer grows with rooms x noise (a rotated room leaves many tiny edges in a plain union of all rooms). Returns null on any clipping failure: the
 * caller then takes the per-room union and its units-side-by-side fallback.
 */
function unitwiseOutline(indoor: readonly ReturnType<typeof roomInfo>[], t: number, close: OutlineClose, b: NonNullable<EnvelopeOptions['building']>, levelId: string): OutlineAt | null {
  const snap = (v: number) => Math.round(v * 1e9) / 1e9;
  const groups = new Map<string, Vec2[][]>();
  for (const r of indoor) {
    const key = b.unitOf[r.space.id] ?? `#${r.space.id}`;
    const list = groups.get(key) ?? [];
    list.push(r.poly.map((q) => [snap(q[0]), snap(q[1])] as Vec2));
    groups.set(key, list);
  }
  try {
    const parts: MultiPoly2[] = [];
    for (const [unit, polys] of groups) {
      const key = `${levelId}|${unit}|${t}`;
      let grown = b.unitOutlines?.get(key);
      if (!grown) {
        const closed = closeFootprint(polys);
        if (closed.fallback) return null;
        grown = offsetMulti(closed.outline, t);
        b.unitOutlines?.set(key, grown);
      }
      if (grown.length > 0) parts.push(grown);
    }
    if (parts.length === 0) return null;
    const outline = unionMulti(parts);
    const { closed } = closeWithGaps(outline, close.slotClose / 2 + CLOSE_MARGIN, close.fillHoles ? Infinity : undefined);
    return closed.length > 0 ? { outline, closed, fallback: false } : null;
  } catch {
    return null;
  }
}

/**
 * P3-8e building mode: every flat of every storey is a separate scan, so the outline of a storey differs from the one below by scan noise (a few
 * cm of placement and a fraction of a degree of rotation). A sliver thinner than this (mean width, m) between a storey and the one below is noise, not
 * architecture: it must not become a parapeted terrace strip at the slab line or a sliver of overhang. Real setbacks (balcony-wide, >= 1 m) are far above it;
 * a cornice or a setback thinner than 15 cm is not drawn in a building (the home path is untouched: this runs in building mode only).
 */
export const BUILDING_STOREY_SNAP = 0.15;

/**
 * Snaps each storey's closed outline to the one below it, bottom up: the thin parts of `upper - lower` are cut off (they would overhang the lower
 * storey) and the thin parts of `lower - upper` are added (they would be a setback strip). Thin = mean width under `BUILDING_STOREY_SNAP`. A clipping
 * failure leaves that storey as it is.
 */
function snapStoreysToBelow<W extends { floorY: number; out: OutlineAt }>(work: W[], tol = BUILDING_STOREY_SNAP): void {
  const thin = (mp: MultiPoly2): MultiPoly2 => mp.filter((poly) => meanWidth(poly) < tol);
  const byFloor = [...work].sort((a, b) => a.floorY - b.floorY);
  for (const w of byFloor) {
    const below = byFloor.filter((x) => x !== w && x.floorY < w.floorY - 0.05).reduce<W | undefined>((a, x) => (!a || x.floorY > a.floorY ? x : a), undefined);
    if (!below) continue;
    try {
      const a = w.out.closed, b = below.out.closed;
      const over = thin(differenceMulti(a, b));
      const under = thin(differenceMulti(b, a));
      if (over.length === 0 && under.length === 0) continue;
      let c = a;
      if (over.length > 0) c = differenceMulti(c, over);
      if (under.length > 0) c = unionMulti([c, under]);
      if (c.length > 0) w.out = { ...w.out, closed: c };
    } catch {
      /* this storey keeps its own outline */
    }
  }
}

/**
 * P3-9 S1: the levels of the home with the CLOSED OUTLINE AT THE REAL OUTER FACE of the walls: each room's scanned inner face grown
 * by the outer wall thickness `t`, unioned per level and closed over gaps by the same method as the home shell (`homeShellMeshes`),
 * so at `t = 0.10` the `outer` is the shell's `closed` outline exactly (tested to 1e-6). Heights, terrace rule and cap region follow the
 * shell too. Pure and deterministic; never throws for bad geometry (a degraded room is left out, a failed clipping step falls back and
 * sets `approximate` with the note `LEVEL_APPROXIMATE`). Levels without a drawable indoor room are left out.
 *
 * Which outline: the spec test and the shell agree on grow-then-close; `buildingLevelOutline` / `closeFootprint` (close-then-grow with a
 * 0.05 simplification, for units in a building frame) differ from it by 0.015-0.15 m2 on the Evim levels, so they are not used here (see
 * the slice report); v1 covers standalone homes only.
 */
export function envelopeLevels(input: DollhouseInput, o: EnvelopeOptions = {}): EnvelopeLevel[] {
  const th = resolveWallThickness(o.wallThickness);
  const t = th.value;
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const levelsSorted = [...input.levels].filter((l) => finite(l.elevation)).sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder);
  const rankOf = new Map(levelsSorted.map((l, i) => [l.id, i]));

  const closeOpts: OutlineClose | undefined = o.building ? { slotClose: o.building.slotClose ?? ENVELOPE_BUILDING_SLOT_CLOSE, fillHoles: true } : undefined;

  const infos = new Map<string, ReturnType<typeof roomInfo>[]>();
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels) || isOutdoorSpace(s)) continue;
    let info: ReturnType<typeof roomInfo>;
    try {
      info = roomInfo(s, elevationOf.get(s.levelId)!);
    } catch {
      continue;
    }
    if (!hasFootprint(info) || !info.poly.every((p) => finite(p[0]) && finite(p[1]))) continue;
    const list = infos.get(s.levelId) ?? [];
    list.push(info);
    infos.set(s.levelId, list);
  }

  interface Work {
    levelId: string;
    sortOrder: number;
    indoor: NonNullable<ReturnType<typeof infos.get>>;
    out: ReturnType<typeof levelOutlineAt>;
    floorY: number;
    baseY: number;
    maxTop: number;
  }
  const work: Work[] = [];
  for (const level of levelsSorted) {
    const indoor = infos.get(level.id) ?? [];
    if (indoor.length === 0) continue;
    let out = (closeOpts && o.building && unitwiseOutline(indoor, t, closeOpts, o.building, level.id)) || levelOutlineAt(indoor.map((r) => r.poly), t, closeOpts);
    if (closeOpts && o.building && out.fallback) out = unitsSideBySide(indoor, t, closeOpts, o.building.unitOf, out);
    if (out.closed.length === 0) continue;
    const reference = indoor.filter((r) => r.space.kind !== 'STAIR_HALL');
    const floors = (reference.length > 0 ? reference : indoor).map((r) => r.y0);
    const fixed = o.levelFloors?.[level.id];
    const lowestRoom = Math.min(...indoor.map((r) => r.y0));
    work.push({
      levelId: level.id,
      sortOrder: level.sortOrder,
      indoor,
      out,
      floorY: typeof fixed === 'number' && finite(fixed) ? fixed : lowerMedian(floors),
      baseY: (typeof fixed === 'number' && finite(fixed) ? Math.min(fixed, lowestRoom) : lowestRoom) - SLAB_UNDER_FLOOR,
      maxTop: Math.max(...indoor.map((r) => r.top)),
    });
  }

  // Building mode: the lowest skin reaches down to the ground plane (the surroundings put it `floorAboveGround` under the slab), so a skipped
  // semi-basement or a raised ground level does not leave the building floating. Homes keep today's behaviour (no plinth).
  const plinth = o.building && work.length > 0 ? Math.max(0, finite(o.floorAboveGround ?? 0) ? (o.floorAboveGround ?? 0) : 0) : 0;
  if (o.building) snapStoreysToBelow(work);

  let stairsCache: readonly HomeStair[] | undefined = o.stairs;
  const stairs = (): readonly HomeStair[] => (stairsCache ??= safeStairs(input));

  const levels: EnvelopeLevel[] = [];
  work.forEach((w, rank) => {
    // The level that stands on this one: the lowest level with a floor clearly above this floor; the one this stands on likewise below.
    const next = work.filter((x) => x !== w && x.floorY > w.floorY + 0.05).reduce<Work | undefined>((a, x) => (!a || x.floorY < a.floorY ? x : a), undefined);
    const below = work.filter((x) => x !== w && x.floorY < w.floorY - 0.05).reduce<Work | undefined>((a, x) => (!a || x.floorY > a.floorY ? x : a), undefined);
    const notes: EnvelopeNote[] = [];
    let approximate = w.out.fallback;

    let capTop = w.maxTop;
    let terrace = false;
    if (next && next.floorY - WALL_THICKNESS - SHELL_CAP_THICKNESS >= w.floorY + 0.5) {
      const total = w.indoor.reduce((sum, r) => sum + Math.abs(signedArea(r.poly)), 0);
      const low = w.indoor.filter((r) => r.top <= next.floorY + TALL_MARGIN).reduce((sum, r) => sum + Math.abs(signedArea(r.poly)), 0);
      if (low >= total * 0.5 - 1e-9) {
        capTop = next.floorY - WALL_THICKNESS;
        terrace = true;
      }
    }

    let capRegion: MultiPoly2 = w.out.closed;
    if (terrace && next) {
      try {
        const tall: MultiPoly2 = w.indoor.filter((r) => r.top > next.floorY + TALL_MARGIN).map((r) => [r.poly]);
        const rings: MultiPoly2 = stairs()
          .filter((s) => s.layout && s.params && s.lowerLevelId !== null && s.upperLevelId !== null && levelCrosses(rankOf, s.lowerLevelId, s.upperLevelId, w.levelId))
          .flatMap((s) => s.stairwell.map((r) => [r]));
        const upper = offsetMulti(next.out.closed, -UPPER_OVERLAP);
        capRegion = differenceMulti(w.out.closed, upper, tall, rings);
      } catch {
        capRegion = w.out.closed;
        approximate = true;
      }
    }

    let setback: MultiPoly2 = [];
    let overhang: MultiPoly2 = [];
    try {
      if (next) setback = realSteps(differenceMulti(w.out.closed, next.out.closed));
      if (below) overhang = realSteps(differenceMulti(w.out.closed, below.out.closed));
    } catch {
      approximate = true;
    }

    if (th.source === 'DEFAULT') notes.push({ code: 'WALL_THICKNESS_DEFAULT', levelId: w.levelId, value: t });
    if (approximate) notes.push({ code: 'LEVEL_APPROXIMATE', levelId: w.levelId });

    const rooms: EnvelopeRoom[] = w.indoor.map((r) => ({
      spaceId: r.space.id,
      kind: r.space.kind,
      roomType: r.space.roomType,
      poly: r.poly.map((p) => [p[0], p[1]] as Vec2),
      y0: r.y0,
      top: r.top,
    }));

    levels.push({
      levelId: w.levelId,
      sortOrder: w.sortOrder,
      rank,
      floorY: w.floorY,
      baseY: rank === 0 && plinth > 0 ? w.baseY - plinth : w.baseY,
      ...(rank === 0 && plinth > 0 ? { plinthDrop: plinth } : {}),
      capTopY: capTop,
      capBottomY: capTop - SHELL_CAP_THICKNESS,
      topY: w.maxTop,
      terrace,
      thickness: t,
      outline: w.out.outline,
      outer: w.out.closed,
      capRegion,
      overhang,
      setback,
      rooms,
      nextFloorY: next ? next.floorY : null,
      aboveLevelId: next ? next.levelId : null,
      belowLevelId: below ? below.levelId : null,
      approximate,
      notes,
    });
  });
  return levels;
}
