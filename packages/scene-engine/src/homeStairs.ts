import { spaceToHome, StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanLevel, HomePlanSpace } from './homePlan';
import { stairFloorMismatches } from './levelFloor';
import { stairContactWalls, stairWallContact, type StairContactRoom } from './stairWalls';
import { stairOverlaps, type StairOverlapEntry } from './stairOverlap';
import { stairRoomEligible } from './stairRoom';
import { stairwellObstruction, stairwellOpening, stairwellWarn } from './stairwell';
import { stairRailings, type StairRailingsGeometry } from './stairRailings';
import { railingsInWall } from './stairRailingWall';
import { stairWellGeometry, type StairWellGeometry } from './stairWellGeometry';
import { stairLayout, stairWarnings, type StairLayout, type StairWarning } from './stairs';

/**
 * P3-6b: the STAIR connections of a home resolved to a layout in the home frame (pure).
 *
 * Stairs drawn from params are a DESIGN representation, not a survey, until the scan seeds them: the plan and the
 * dollhouse show what the owner (or the editor) entered, never measured geometry.
 *
 * Heights (P3-6 R3): lowerY = level(A).elevation + A.elevation, upperY likewise for B. Space A is the lower space,
 * B the upper one. `layout` is null (never a throw) when a space or level is missing, B is null, an elevation is not
 * finite, both spaces share a level, the space is not drawable under the caller's rule, the params do not parse as
 * `StairParams`, or the rise is invalid (the empty layout comes back, `RISE_INVALID`).
 */
export interface HomeStair {
  connectionId: string;
  /** P3-6i: the two spaces of the connection (A = lower, B = upper); null when missing. A reversed pair has no layout. */
  lowerSpaceId: string | null;
  upperSpaceId: string | null;
  lowerLevelId: string | null;
  upperLevelId: string | null;
  lowerY: number | null;
  upperY: number | null;
  /** Parsed params; null when missing or invalid. */
  params: StairParams | null;
  layout: StairLayout | null;
  /** P3-6d: the opening this stair makes in the upper floor at `upperY` (home frame rings, derived); empty without a layout. */
  stairwell: Vec2[][];
  /** P3-6e: the well of a U stair (region, mode geometry, derived); absent without a layout or a well (not a U with a gap). */
  well?: StairWellGeometry;
  /** P3-6e e3: railings, newels, wall handrail and the upper stairwell guard (derived); null without railings. */
  railings: StairRailingsGeometry | null;
  warnings: StairWarning[];
}

export interface HomeStairsInput<S extends HomePlanSpace = HomePlanSpace> {
  levels: readonly HomePlanLevel[];
  spaces: readonly S[];
  connections: readonly HomePlanConnection[];
}

const finite = (n: number) => Number.isFinite(n);

/** Plan rule (P3-6 R4): placed, with a finite space elevation; its level must be known with a finite elevation. */
export const planStairDrawable = (s: HomePlanSpace): boolean => s.placed && finite(s.elevation);

/**
 * A room opening that a wall handrail cannot pass (door, passage, floor-level window): its sill is below the handrail
 * height. A window with a high sill leaves the wall face free. `wallIndex` / `offset` / `width` as stored.
 */
const CONTACT_OPENING_MAX_SILL = 0.9;

const level = (levels: readonly HomePlanLevel[], id: string) => levels.find((l) => l.id === id);

/**
 * @param drawable decides whether a space may host a stair end; defaults to the plan rule. The dollhouse passes
 * `isDollhouseDrawable`.
 */
export function homeStairs<S extends HomePlanSpace>(
  input: HomeStairsInput<S>,
  drawable: (space: S) => boolean = planStairDrawable,
): HomeStair[] {
  const out: HomeStair[] = [];
  const overlapEntries: StairOverlapEntry[] = [];
  const usable = (sp: S, levelId: string) =>
    sp.levelId === levelId && sp.placed && !sp.room.invalid && finite(sp.elevation) && finite(sp.x) && finite(sp.z) && finite(sp.rotationY) && sp.room.floorPolygon.length >= 3 && drawable(sp);
  for (const c of input.connections) {
    // STAIR rows ignore `stale` on purpose: stale concerns openings, which a stair does not use.
    if (c.kind !== 'STAIR') continue;
    const a = input.spaces.find((s) => s.id === c.spaceAId);
    const b = c.spaceBId === null ? undefined : input.spaces.find((s) => s.id === c.spaceBId);
    const la = a && level(input.levels, a.levelId);
    const lb = b && level(input.levels, b.levelId);
    const stair: HomeStair = {
      connectionId: c.id,
      lowerSpaceId: a?.id ?? null,
      upperSpaceId: b?.id ?? null,
      lowerLevelId: a?.levelId ?? null,
      upperLevelId: b?.levelId ?? null,
      lowerY: null,
      upperY: null,
      params: null,
      layout: null,
      stairwell: [],
      railings: null,
      warnings: [],
    };
    out.push(stair);
    try {
      if (!a || !b || !la || !lb || a.levelId === b.levelId) continue;
      if (!finite(la.elevation) || !finite(lb.elevation) || !drawable(a) || !drawable(b)) continue;
      const parsed = StairParamsSchema.safeParse(c.params);
      if (!parsed.success) continue;
      const lowerY = la.elevation + a.elevation;
      const upperY = lb.elevation + b.elevation;
      if (!finite(lowerY) || !finite(upperY)) continue;
      stair.lowerY = lowerY;
      stair.upperY = upperY;
      const layout = stairLayout(parsed.data, lowerY, upperY);
      stair.warnings = stairWarnings(parsed.data, lowerY, upperY);
      if (layout.flights.length === 0 && !layout.radial) continue; // P3-6f R7: radial layouts have no flights
      // P3-6h h1.8: an end of the stair recorded off the floor of its level is reported, never moved.
      stair.warnings.push(...stairFloorMismatches(input, a, b));
      // P3-6k: the lower space must be a stair room (an error: the server refuses to save such a stair).
      if (!stairRoomEligible(a)) stair.warnings.push({ code: 'STAIR_ROOM_NOT_ELIGIBLE', value: 0, severity: 'error', side: 'lower', spaceId: a.id });
      const ok = [...layout.footprint, ...layout.arrow].every((p) => finite(p[0]) && finite(p[1]));
      if (!ok) continue;
      stair.params = parsed.data;
      stair.layout = layout;
      stair.well = stairWellGeometry(layout, parsed.data, lowerY, upperY) ?? undefined;
      const exclude = stair.well?.exclude ?? [];
      stair.stairwell = stairwellOpening(layout, upperY, { exclude });
      // R5: each upper room measures the opening at its own floor height.
      let under = 0;
      const byY = new Map<number, Vec2[][]>();
      for (const sp of input.spaces) {
        if (sp.levelId !== lb.id || !sp.placed || sp.room.invalid || !finite(sp.elevation) || !finite(sp.x) || !finite(sp.z) || !finite(sp.rotationY)) continue;
        if (sp.room.floorPolygon.length < 3 || !drawable(sp)) continue;
        const y = lb.elevation + sp.elevation;
        let o = byY.get(y);
        if (!o) byY.set(y, (o = y === upperY ? stair.stairwell : stairwellOpening(layout, y, { exclude })));
        under += stairwellObstruction(o, sp);
      }
      try {
        const upperWalls: [Vec2, Vec2][] = [];
        const upperPolygons: Vec2[][] = [];
        for (const sp of input.spaces) {
          if (!usable(sp, lb.id)) continue;
          const poly = sp.room.floorPolygon.map((q): Vec2 => {
            const hp = spaceToHome(sp, lb.elevation, [q[0], q[1]]);
            return [hp.x, hp.z];
          });
          upperPolygons.push(poly);
          poly.forEach((q, i) => upperWalls.push([q, poly[(i + 1) % poly.length]!]));
        }
        // P3-6h h1.1: the walls the stair may stand against are those of the lower level and of every level strictly between.
        const contactRooms: StairContactRoom[] = [];
        const contactLevelIds: string[] = [];
        for (const sp of input.spaces) {
          const sl = level(input.levels, sp.levelId);
          if (!sl || !(sl.sortOrder >= la.sortOrder && sl.sortOrder < lb.sortOrder) || !usable(sp, sp.levelId)) continue;
          contactLevelIds.push(sp.levelId);
          contactRooms.push({
            spaceId: sp.id,
            polygon: sp.room.floorPolygon.map((q): Vec2 => {
              const hp = spaceToHome(sp, sl.elevation, [q[0], q[1]]);
              return [hp.x, hp.z];
            }),
            openings: sp.room.openings.filter((o) => (o.sillHeight ?? 0) < CONTACT_OPENING_MAX_SILL).map((o) => ({ wallIndex: o.wallIndex, offset: o.offset, width: o.width })),
          });
        }
        const wallContact = stairWallContact(layout, parsed.data, stairContactWalls(contactRooms));
        stair.railings = stairRailings({ layout, params: parsed.data, lowerY, upperY, well: stair.well ?? null, stairwell: stair.stairwell, upperWalls, upperPolygons, wallContact });
        // P3-6h: a side railing, baluster or newel outside the rooms of the lower level runs into (or behind) a wall.
        try {
          const lowerPolygons = contactRooms.filter((_r, i) => contactLevelIds[i] === la.id).map((r) => r.polygon);
          const hit = railingsInWall(stair.railings, lowerPolygons, upperY);
          if (hit) stair.warnings.push({ code: 'RAILING_IN_WALL', value: hit.value, ...(hit.side ? { side: hit.side } : {}) });
        } catch (e) {
          stairwellWarn('railing wall check failed; no warning', e);
        }
      } catch (e) {
        stairwellWarn('railings failed; the stair keeps none', e);
        stair.railings = null;
      }
      if (under > 0) stair.warnings.push({ code: 'STAIRWELL_UNDER_WALL', value: under });
      overlapEntries.push({ id: c.id, lowerSpaceId: a.id, upperSpaceId: b.id, lowerLevelId: a.levelId, upperLevelId: b.levelId, lowerY, upperY, layout, stairwell: stair.stairwell });
    } catch {
      stair.layout = null;
      stair.params = null;
      stair.stairwell = [];
      delete stair.well;
      stair.railings = null;
    }
  }
  // P3-6h h1.7: stairs that hit each other (both get the warning).
  try {
    const hits = stairOverlaps(overlapEntries);
    if (hits.size > 0) {
      for (const st of out) {
        const h = hits.get(st.connectionId);
        if (h && st.layout) st.warnings.push({ code: 'STAIR_OVERLAP', value: h.area, severity: 'error', otherConnectionId: h.otherId });
      }
    }
  } catch (e) {
    stairwellWarn('overlap check failed; no overlap warnings', e);
  }
  return out;
}

// ---- plan drawing --------------------------------------------------------------------------------------------------

/** Height above the lower floor where the plan cuts the flight (ISO 128 / common plan convention), metres. */
export const STAIR_BREAK_HEIGHT = 1.2;

export interface PlanStairLine {
  a: Vec2;
  b: Vec2;
  /** True for treads beyond the break line (above the cut). */
  dashed: boolean;
}
export type PlanStair =
  | {
      connectionId: string;
      role: 'up';
      footprint: Vec2[];
      /** Front edge of every tread (nosing included), in walking order. */
      treadLines: PlanStairLine[];
      /** Where the plan cuts the stair, across its width; null when no step reaches 1.20 m. */
      breakLine: [Vec2, Vec2] | null;
      /** Polyline along the walking line, from the bottom upward. */
      arrow: Vec2[];
      /** The arrow's tail, where the "Yukarı" label goes. */
      labelPoint: Vec2;
      /** P3-6e: the column / low wall / full infill in the well (outline rings, home frame); absent for OPEN or no well. */
      well?: PlanStairWell;
      /** P3-6e e3: plan lines of the side railings and a low-wall handrail (home frame polylines); empty without railings. */
      railings: Vec2[][];
      /** P3-6m: plan lines of the wall handrails that have a wall behind them (kept apart from `railings`); empty without any. */
      wallRails?: Vec2[][];
    }
  | {
      connectionId: string;
      role: 'down';
      /** Draw dashed: the stair seen from above through the opening. */
      footprint: Vec2[];
      /** P3-6d: the opening in this floor (home frame rings); draw its outline solid, the footprint outside it dashed. */
      stairwell: Vec2[][];
      /** Where the stair meets this floor; draw solid. */
      topEdge: [Vec2, Vec2] | null;
      /** Reversed: from the top edge down. */
      arrow: Vec2[];
      /** The arrow's tail (the top edge), where the "Aşağı" label goes. */
      labelPoint: Vec2;
      /** P3-6e: only COLUMN and FULL, which pass through this floor (a low wall stops below it). */
      well?: PlanStairWell;
      /** P3-6e e3: plan lines of the stairwell guard on this level (home frame polylines); empty without a guard. */
      railings: Vec2[][];
      wallRails?: Vec2[][];
    };

export interface PlanStairWell {
  mode: 'COLUMN' | 'LOW_WALL' | 'FULL';
  outline: Vec2[][];
}
const planWell = (s: HomeStair, upper: boolean): PlanStairWell | undefined => {
  const w = s.well;
  if (!w || w.kind === 'OPEN' || w.outline.length === 0 || (upper && w.kind === 'LOW_WALL')) return undefined;
  return { mode: w.kind, outline: w.outline };
};

/** The stair as drawn on its lower level. The break follows P3-6b R1: first step at or above 1.20 m. */
function lowerPlanStair(s: HomeStair): PlanStair | null {
  const layout = s.layout!;
  if (layout.radial) {
    // P3-6f R12: radial tread lines are the riser edges; the break is the first riser reaching 1.20 m (solid up to it).
    const limit = s.lowerY! + STAIR_BREAK_HEIGHT - 1e-9;
    const treadLines: PlanStairLine[] = [];
    let breakLine: [Vec2, Vec2] | null = null;
    for (const wd of layout.winders) {
      const [a, b] = wd.riser;
      const dashed = breakLine !== null;
      if (breakLine === null && wd.y >= limit) breakLine = [a, b];
      treadLines.push({ a, b, dashed });
    }
    return {
      connectionId: s.connectionId,
      role: 'up',
      footprint: layout.footprint,
      treadLines,
      breakLine,
      arrow: layout.arrow,
      labelPoint: layout.arrow[0]!,
      railings: s.railings?.planLines.lower ?? [],
      wallRails: s.railings?.planLines.wall.lower ?? [],
    };
  }
  const nosing = s.params!.nosing ?? 0;
  const hw = s.params!.width / 2;
  const edge = (f: StairLayout['flights'][number], u: number): [Vec2, Vec2] => [
    [f.start[0] + u * f.dir[0] - hw * f.perp[0], f.start[1] + u * f.dir[1] - hw * f.perp[1]],
    [f.start[0] + u * f.dir[0] + hw * f.perp[0], f.start[1] + u * f.dir[1] + hw * f.perp[1]],
  ];
  const limit = s.lowerY! + STAIR_BREAK_HEIGHT - 1e-9;
  const treadLines: PlanStairLine[] = [];
  let breakLine: [Vec2, Vec2] | null = null;
  layout.flights.forEach((f, fi) => {
    // Between two flights sits the mid landing, at the height flight 1 ends on.
    if (fi > 0 && layout.winders.length > 0) {
      // P3-6e: the winders sit between the flights; each one's front riser is a tread line (the first is flight 1's last riser, full width).
      const prev = layout.flights[fi - 1]!;
      layout.winders.forEach((wd, j) => {
        const dashed = breakLine !== null;
        const [a, b] = j === 0 ? edge(prev, prev.risers[prev.risers.length - 1]!.u) : wd.riser;
        if (breakLine === null && wd.y >= limit) breakLine = [a, b];
        treadLines.push({ a, b, dashed });
      });
    } else if (fi > 0 && breakLine === null) {
      const prev = layout.flights[fi - 1]!;
      const last = prev.risers[prev.risers.length - 1]!;
      if (last.y1 >= limit) breakLine = edge(prev, last.u);
    }
    for (const t of f.treads) {
      // The tread whose front is the break line stays solid; only treads after it are dashed.
      const dashed = breakLine !== null;
      const [a, b] = edge(f, t.u0 - nosing);
      if (breakLine === null && t.y >= limit) breakLine = [a, b];
      treadLines.push({ a, b, dashed });
    }
  });
  return {
    connectionId: s.connectionId,
    role: 'up',
    footprint: layout.footprint,
    treadLines,
    breakLine,
    arrow: layout.arrow,
    labelPoint: layout.arrow[0]!,
    railings: s.railings?.planLines.lower ?? [],
    wallRails: s.railings?.planLines.wall.lower ?? [],
    ...(planWell(s, false) ? { well: planWell(s, false)! } : {}),
  };
}

function upperPlanStair(s: HomeStair): PlanStair {
  const layout = s.layout!;
  const arrow = [...layout.arrow].reverse();
  return {
    connectionId: s.connectionId,
    role: 'down',
    footprint: layout.footprint,
    stairwell: s.stairwell,
    topEdge: layout.topEdge,
    arrow,
    labelPoint: arrow[0]!,
    railings: s.railings?.planLines.upper ?? [],
    wallRails: s.railings?.planLines.wall.upper ?? [],
    ...(planWell(s, true) ? { well: planWell(s, true)! } : {}),
  };
}

/** The stairs drawn on `levelId`: 'up' on the lower level, 'down' on the upper one, nothing in between. */
export function planStairsFor(stairs: readonly HomeStair[], levelId: string): PlanStair[] {
  const out: PlanStair[] = [];
  for (const s of stairs) {
    if (!s.layout || !s.params) continue;
    if (s.lowerLevelId === levelId) {
      const p = lowerPlanStair(s);
      if (p) out.push(p);
    } else if (s.upperLevelId === levelId) out.push(upperPlanStair(s));
  }
  return out;
}
