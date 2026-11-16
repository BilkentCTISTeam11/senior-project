import type { Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from './extrude';
import { isDollhouseDrawable, type DollhouseInput } from './homeDollhouse';
import { homeStairs, type HomeStair } from './homeStairs';
import { hasFootprint, isOutdoorSpace, lowerMedian, roomInfo, SHELL_CAP_THICKNESS, TALL_MARGIN } from './homeShell';
import {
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
import { finite, levelOutlineAt, meanWidth, SLAB_UNDER_FLOOR } from './envelopeGeometry';
import { differenceMulti, offsetMulti, type MultiPoly2 } from './offsetRing';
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
    const out = levelOutlineAt(indoor.map((r) => r.poly), t);
    if (out.closed.length === 0) continue;
    const reference = indoor.filter((r) => r.space.kind !== 'STAIR_HALL');
    const floors = (reference.length > 0 ? reference : indoor).map((r) => r.y0);
    work.push({
      levelId: level.id,
      sortOrder: level.sortOrder,
      indoor,
      out,
      floorY: lowerMedian(floors),
      baseY: Math.min(...indoor.map((r) => r.y0)) - SLAB_UNDER_FLOOR,
      maxTop: Math.max(...indoor.map((r) => r.top)),
    });
  }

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
      baseY: w.baseY,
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
