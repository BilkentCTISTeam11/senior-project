import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../capturedEdits';
import { itemDims } from '../itemDims';
import { defaultWallMountHeight } from '../mountRules';
import { aabbOf, convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon, placedItemRotationY } from '../geometry';
import { pointInPolygon, signedArea, validatePolygon, wallsOf, type WallSegment } from '../polygon';
import { footprintOf, isCapturedFloorObstacle, slidingDoorIds, validateScene, type ProductDims } from '../validation';
import { createWalkwayGrid } from '../walkway';
import { detectGroups } from './groups';
import { POPULATIONS } from './graph/registry';
import { LayoutRelationsSchema } from './relations';
import { structureCorners } from '../structures';
import { seatViewCost, SEAT_VIEW_CAP_DEG, SEAT_VIEW_COST_PER_DEG } from './rules/allSeatsView';
import { screenGlare, GLARE_COST_PER_FRACTION, type GlareWindow } from './rules/tv';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS, degToRad, tvScreenWidthM, tvViewingDistance } from './designStandards';

/*
 * AI-29 step 1b: pure seating-group generator (no pipeline wiring).
 *
 * Candidate family (no fixed compactness): focal wall x archetype (U, U-open, L, facing, single) x seat order x table turn
 * x seat-to-table gap {0.35, 0.7, 1.2 m or "back 8 cm off the wall"} per seat x lateral shift of the group against the focal axis
 * x table distance from the focal wall. The guideline cost decides per room; nothing is hard-coded to compact or wide.
 *
 * Feasibility = geometric pre-filter in the group's local frame, then the real `validateScene` and the real walkway raster.
 * Door/window rules are never copied: the validator rejects; the cost only ranks (door-back, window-front are soft terms).
 *
 * Cost (all terms additive, lower is better, units = points; 1 point is a mild defect, >= 5 a serious one):
 *   facing      seat-to-seat conversation distance (facing pairs: front-to-front ideal 2.1-3.0 m, soft to 3.6 m, large beyond;
 *               perpendicular pairs: centre distance 1.6-3.0 m; group diameter <= 3.6 m)
 *   deadFloor   unused free width beside the group (beyond 1.5 m, 0.5 point per m), capped at 2 points; never stretches the group
 *   tvDistance  main seat to TV: ideal 1.5-2.5 x diagonal (diagonal = TV product width / 0.87), soft 1.2-3.5 x
 *   tvAngle     best seat-to-TV angle error beyond 10 deg; the intended viewing seat beyond 15 deg (heavy beyond 45); seats with their back to the TV
 *   tvGap       path between TV unit and table below 0.6 m
 *   coffee      seat front to table gap: ideal 0.35-0.5 m, soft to 0.9 m when facing seats are more than 3 m apart
 *   axis        table off the focal axis beyond 5 cm
 *   balance     visual-weight centroid off the focal axis beyond 10 cm
 *   rug         uncovered front legs of seats, table not on the rug, excess overhang/deep overlap
 *   rug (no table) AI-31 C2a, ONLY with `options.designRules.rugNoTable` and a rug but no coffee table: generation costs 0 (the rug is emitted only when one pose covers every
 *               front leg within the hard limits, else it is left out as before); an existing rug pays 0.35 per uncovered leg only when the best generated candidate carries a rug (no `rugRule`).
 *   rugRule     existing rug more than RUG_PAST_GROUP_M (0.5 m) past the group on a side, or body overlap without covering both front legs (3 points). Generation (capture
 *               013a8fe84f86bf93): a wall whose every proposal died on the table rug alone is generated again with the rug soft: placed at the
 *               least-bad pose near the table (`softTableRug`), rugRule 3 + 10 per metre past each hard limit in `rug`.
 *   diningZone  ONLY with `options.diningZone` (MIXED_GROUPS rearrange): seats, coffee table and TV unit keep `clearanceM` to fixed dining
 *               furniture and no fixed dining table/chair crosses a seat-to-screen line (hard in generation; `sightLine` 3 points on a judged layout).
 *   placement   float-vs-wall: a sofa floating 0.2-0.9 m off a wall, or floating in a room under 3.6 m
 *   focalWall   TV on a window wall (glare) or on the door wall
 *   formation   which seat faces the focal wall (smaller sofa at the far end); archetype and hint nudges
 *   doorBack    a seat back toward the entrance door within 1.5 m, or an enlarged door swing touched
 *   window      items in the window opening zone, rulebook 2.3 (soft; the validator owns the hard rules)
 *   windowBlock window front (+0.1 m margin, 0.5 m deep) covered by items taller than the sill - 10 cm: <= 15% up to 1 point, beyond 3-6 points
 *   windowBlock window front (+0.1 m margin, 0.5 m deep) covered by items taller than the sill - 10 cm: <= 15% up to 1 point, beyond 3-6 points
 *   path        (0.9 - walkway width) * 10 from the real walkway raster; 0.6 m is the hard minimum
 *   tvGlare     AI-31 T4, ONLY with `options.designRules.screenGlare`: 2.5 x the share of window light that mirrors off the screen into the
 *               main seat's eyes (rules/tv.ts `screenGlare`; windows on the TV wall excluded, `focalWall` covers them). Absent = no key.
 *   seatView    AI-31 C5, ONLY with `options.designRules.allSeatsView` and a TV focal with intent tv: wTv x 0.03 x (angle error of every seat, capped at 60,
 *               beyond 30 deg), the `errs[]` angle (rules/allSeatsView.ts `seatViewCost`, shared with the `seating.allSeatsView` report). Absent = no key.
 *   armchairView  design review (c), ONLY with `options.designRules.aimArmchairs`, TV focal, intent tv: 0.03 per degree of an armchair's (berjer/koltuk)
 *               view error between 20 and 60 deg; a candidate is also tried with each such armchair turned about its centre toward the screen
 *               (to 20 deg residual, at most 35 deg, in 5 deg steps down to 10) when it still fits, keeps 0.30 m to the table and no narrower walkway.
 *   tvWallCentre  design review (a), ONLY with `designRules.centreTvWall`: 0.5 per metre a generated TV unit at a 0.3 / 0.7 wall spot stands off the wall centre.
 *   seatEndClear  design review (a)/(b), ONLY with `designRules.seatEndClear`: 3 per metre a seat side (not back, not front) is closer than 0.30 m to a wall.
 *   coffeeComfort design review (d), ONLY with `designRules.coffeeComfort` and no `compactCoffeeGapM`: 6 per metre a sofa-to-table gap is under 0.40 m
 *               (the far seat and side sofas are also generated at 0.42 m).
 *   tvWallChange AI-31 T6, ONLY with `options.designRules.screenGlare` and only on candidates whose TV left its current wall: 1.5 points.
 * LONE SOFA (owner capture e7b3b1a5d66e0ff8, 2026-11-30): one sofa and nothing else of the group (no TV or fireplace focal, no coffee
 * table, rug, side table or second seat). There is no focal to watch or partner to talk to, so the bare-wall "focal" and every term
 * measured against it (tvDistance, balance, deadFloor, formation, placement, facing) are 0; the candidates are the sofa with its back
 * LONE_WALL_AIR_M off a wall (swept along it), facing into the room. Hard in generation, LONE_RULE points (+ per metre) on a judged layout:
 *   loneWall    back more than LONE_BACK_MAX_M off the wall behind it (worst of three points along the back: also not parallel)
 *   loneFront   less than LONE_FRONT_MIN_M free floor in front of it (facing a wall or a window at arm's length)
 *   zoneClear   less than LONE_ZONE_CLEAR_M to a fixed dining table or chair (circulation between the two zones)
 *   loneCentre  0.25 per metre the sofa stands off the centre of its wall (a mild tie-break, never a defect)
 * `metrics.loneSeat = 1` marks such a candidate; NEEDS_SECOND_ZONE is never reported for it.
 * Keeping the TV wall is LEXICOGRAPHIC, not a cost: candidates on the TV's current wall (it may slide along it) are generated and ranked
 * first; other walls are only tried when none is feasible there, and are then marked `moved` with reason TV_WALL_MOVED.
 * Exception (AI-31 T6, owner D6, ONLY with `designRules.screenGlare`): when the best candidate on the current wall has a glare share
 * >= GLARE_MOVE_THRESHOLD (0.4), the other walls are generated too and everything is ranked together by total cost, the moved ones
 * carrying `tvWallChange` and `metrics.tvWallMoved = 1`. The TV only moves when the glare saved (2.5 x share) plus the other terms
 * beat 1.5. Below the threshold nothing extra is generated, so the common case costs nothing.
 *
 * NEEDS_SECOND_ZONE: reported (instead of stretching) when the best candidate leaves more than 4.5 m of free width beside the
 * group or more than 4.5 m of free depth behind it (one whole conversation diameter of 3.6 m plus a 0.9 m path would fit).
 */

export type SeatingArchetype = 'U' | 'U-open' | 'L' | 'facing' | 'single';
export interface SeatingCandidate {
  archetype: SeatingArchetype;
  items: PlacedItem[];
  focal: Vec2;
  wallIndex: number;
  walkwayWidthM: number;
  /** Lower is better. Stable enumeration breaks ties; no random or model-generated poses. */
  score: number;
  /** Cost components are additive and lower is better (they sum to `score`). */
  costs: Record<string, number>;
  /** Preference for the existing focal wall; used only when scores tie. Not part of the cost. */
  movementTie?: number;
  /** True when the TV had to leave its current wall (no feasible candidate there; reason TV_WALL_MOVED). */
  moved?: boolean;
  /** Measured quantities behind the cost (metres / degrees), for the sketch sheet. */
  metrics?: Record<string, number>;
}
export interface SeatingOptions {
  hint?: SeatingArchetype;
  intent?: 'auto' | 'tv' | 'conversation';
  /** Compact seat-to-coffee gap for a living group sharing the floor with dining and a kitchen run. */
  compactCoffeeGapM?: number;
  /** Additional footprint constraint for the group, applied before expensive validation. */
  candidateAllowed?: (items: readonly PlacedItem[]) => boolean;
  /** Require a real focal instead of falling back to a free wall or window view. */
  requireFocal?: boolean;
  /** How many distinct candidates to return (default 16). */
  limit?: number;
  /**
   * Capture 013a8fe84f86bf93 (rearrange of a living group next to a FIXED dining group): every generated seat, coffee table and floor TV
   * unit keeps at least `clearanceM` of floor to a fixed dining table or chair (`diningZoneClear`), and no fixed dining table or chair
   * crosses a seat's line of sight to the TV (`diningInSightLine`); a judged layout pays `sightLine` for the latter. Absent = unchanged.
   */
  diningZone?: { clearanceM: number };
  /** AI-31 T4: opt-in design-rule cost terms. Absent (or every flag false) = byte-identical to the generator without it. */
  designRules?: {
    screenGlare: boolean; rugNoTable?: boolean; allSeatsView?: boolean;
    /** Design-quality review 2026-11-29 (c): armchairs of a TV group may turn toward the screen (`armchairView` cost, turned variants). */
    aimArmchairs?: boolean;
    /** (a): a generated TV unit at a 0.3 / 0.7 spot of its wall pays `tvWallCentre` per metre off the wall centre. */
    centreTvWall?: boolean;
    /** (a)/(b): a seat side (not its back) closer than 0.30 m to a wall pays `seatEndClear`. */
    seatEndClear?: boolean;
    /** (d): a sofa-to-coffee-table gap of 0.42 m is generated and a sofa gap under 0.40 m pays `coffeeComfort`. */
    coffeeComfort?: boolean;
  };
}
export type SeatingReason =
  | 'INVALID_RELATIONS' | 'INVALID_ROOM' | 'INVALID_INPUT' | 'NO_SEATING' | 'LOCKED_OR_UNSUPPORTED' | 'TOO_MANY_SEATS'
  | 'NO_FOCAL' | 'NO_FEASIBLE_CANDIDATE' | 'NEEDS_SECOND_ZONE' | 'TV_WALL_MOVED';
export interface SeatingGeneration {
  candidates: SeatingCandidate[];
  reasons: SeatingReason[];
  /** Why enumerated proposals were dropped (counts per reason), so an empty result is never unexplained. */
  rejected: Record<string, number>;
  /** Number of group proposals that survived the cheap geometric filter. */
  proposals: number;
}
export interface SeatingLayoutEvaluation {
  valid: boolean;
  score: number;
  costs: Record<string, number>;
  metrics: Record<string, number>;
  archetype: SeatingArchetype;
  walkwayWidthM: number;
  /** 1-based rank among the distinct returned candidates; `null` when it is worse than all of them. */
  rank: number | null;
  distinctCandidates: number;
}

interface Member { id: string; dims: ProductDims; item: PlacedItem }
interface Focal {
  wall: WallSegment; point: Vec2; angle: number; items: PlacedItem[]; preference: number;
  /** On the TV's current wall (a movable TV may still slide along it). Lexicographic: moved-wall candidates only when none is feasible here. */
  current: boolean;
  /** Distance of the unit front from the wall plane, and the focal position along the wall. */
  front: number; u0: number;
  /** End-wall TV shift in a shallow room; permits a balanced group to remain slightly off the TV axis. */
  edgeShift?: boolean;
  /** TV diagonal (m) when the focal is a TV. */
  diag?: number; isTv: boolean; halfWidth?: number;
  /** D4 (owner decision 2026-12-01): `tvAvailableDepthM` of the TV focal before the seat depth is taken off (TV focals only). */
  depthAhead?: number;
  /** Distance (m) of a generated 0.3 / 0.7 wall spot from the wall centre (design review (a), `tvWallCentre`); absent for the centre and the saved spot. */
  sideSpot?: number;
  /** No real focal: a free wall span or a window centre the group was merely aimed at. */
  bare?: true;
}

/** AI-31 T6: glare share of the best current-wall candidate from which the other TV walls are also generated. */
export const GLARE_MOVE_THRESHOLD = 0.4;
/** AI-31 T6: points a candidate pays when its TV unit leaves the current wall (only with `designRules.screenGlare`). */
export const TV_WALL_CHANGE_COST = 1.5;

// AI-33 B2: role registry populations (graph/registry.ts; parity pinned in graph/roles.parity.test.ts).
const SEAT_SLUGS = POPULATIONS.seatingAll;
const SOFA_SLUGS = POPULATIONS.sofa;
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const angleOf = (v: Vec2) => Math.atan2(v[0], v[1]);
const at = (wall: WallSegment, along: number, depth: number): Vec2 => [
  wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * depth,
  wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * depth,
];
const pose = (member: Member, point: Vec2, angle: number): PlacedItem => ({
  ...member.item, origin: 'AI', position: { x: point[0], y: 0, z: point[1] }, rotationY: angle,
});
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const corners = (input: LayoutInput, item: PlacedItem) =>
  footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));

function freeWallSpans(input: LayoutInput, wall: WallSegment): [number, number][] {
  const spans: [number, number][] = [];
  let cursor = 0;
  for (const opening of input.room.openings.filter((o) => o.wallIndex === wall.index).sort((a, b) => a.offset - b.offset)) {
    if (opening.offset > cursor) spans.push([cursor, opening.offset]);
    cursor = Math.max(cursor, opening.offset + opening.width);
  }
  if (cursor < wall.length) spans.push([cursor, wall.length]);
  return spans;
}

function membersOf(input: LayoutInput): Member[] {
  const members = new Map(input.scene.items.map((item) => [item.id, item]));
  for (const r of input.requests) {
    const old = members.get(r.itemId);
    members.set(r.itemId, old?.productId === r.productId ? { ...old, anchor: r.anchor, variantId: r.variantId, assetVersion: r.assetVersion } : {
      id: r.itemId, productId: r.productId, variantId: r.variantId, assetVersion: r.assetVersion,
      anchor: r.anchor, origin: 'AI', position: { x: 0, y: 0, z: 0 }, rotationY: 0,
    });
  }
  return [...members.values()].flatMap((item) => {
    const dims = input.products.get(item.productId);
    return dims ? [{ id: item.id, item, dims }] : [];
  }).sort((a, b) => lexical(a.id, b.id));
}

/** Wall-supported focals; a saved, non-requested focal is never moved. Non-cardinal walls use the general solver. */
function focalCandidates(input: LayoutInput, members: Member[], options: SeatingOptions): Focal[] {
  const all = focalCandidatesRaw(input, members, options);
  // A TV that stands on no cardinal wall has no 'current wall': then every wall is equal.
  if (!all.some((f) => f.current)) for (const f of all) f.current = true;
  return all;
}
function focalCandidatesRaw(input: LayoutInput, members: Member[], options: SeatingOptions): Focal[] {
  const requests = new Set(input.requests.map((r) => r.itemId));
  const walls = wallsOf(input.room.floorPolygon).filter((w) => Math.min(Math.abs(w.dir[0]), Math.abs(w.dir[1])) < 1e-6);
  const focals = members.filter((m) => (m.item.anchor === 'FLOOR' || m.item.anchor === 'WALL') && ['tv-unitesi', 'televizyon'].includes(m.dims.categorySlug ?? ''));
  const result: Focal[] = [];
  for (const m of focals) {
    if (requests.has(m.id) && m.item.origin === 'MANUAL' && !input.allowMoveManual) continue;
    const movable = requests.has(m.id) && (m.item.origin !== 'MANUAL' || input.allowMoveManual);
    if (movable && (m.item.config || m.item.runId || m.item.compositionId || m.item.host)) continue;
    const children = members.filter((child) => child.item.parentItemId === m.id);
    // Saved surface groups are indivisible, just like the ordinary solver's transactions.
    if (movable && children.some((child) => !requests.has(child.id) || (child.item.origin === 'MANUAL' && !input.allowMoveManual))) continue;
    // TV product width when there is one; else a typical unit carries a screen of unit width / 1.5.
    const tvWidth = tvScreenWidthM([m, ...children].find((child) => child.dims.categorySlug === 'televizyon')?.dims.width, m.dims.width)!;
    const diag = tvWidth / DS.tvViewing.distanceInDiagonals.widthPerDiagonal;
    for (const wall of walls) {
      const angle = angleOf(wall.inwardNormal);
      const old: Vec2 = [m.item.position.x, m.item.position.z];
      const along = dot([old[0] - wall.start[0], old[1] - wall.start[1]], wall.dir);
      const depth = dot([old[0] - wall.start[0], old[1] - wall.start[1]], wall.inwardNormal);
      if (!movable && (Math.abs(depth - m.dims.depth / 2) > 0.15 || Math.cos(placedItemRotationY(m.item, input.room.floorPolygon) - angle) < 0.999)) continue;
      const onWall = Math.abs(depth - m.dims.depth / 2) < 0.15 && along >= 0 && along <= wall.length;
      // A movable unit: centred on every wall, plus its current spot on its current wall (keeps an off-centre unit where it is).
      const crossDepth = rayDistance(input.room.floorPolygon, at(wall, wall.length / 2, 0.01), wall.inwardNormal);
      const shallow = crossDepth < 3 && wall.length > crossDepth * 1.5;
      const endInset = m.dims.width / 2 + 0.35;
      const spots: { along: number; preference: number; current?: boolean; edgeShift?: boolean; side?: boolean }[] = movable
        ? [{ along: wall.length / 2, preference: onWall ? 0.2 : 8 }, ...(onWall && Math.abs(along - wall.length / 2) > 0.05 ? [{ along, preference: 0 }] : []),
          // Off-centre spots keep the group clear of a window or door that faces the centred group (narrow rooms).
          ...(wall.length > m.dims.width + 2.2 ? [0.3, 0.7].map((k) => ({ along: wall.length * k, preference: 8.1, side: true })) : []),
          // Preserve a saved TV's current wall/spot; new groups may use either end of a long wall in a shallow room.
          ...(shallow && !onWall && wall.length > 2 * endInset ? [endInset, wall.length - endInset].map((along) => ({ along, preference: 8.1, edgeShift: true })) : [])]
        : [{ along, preference: 0 }];
      for (const spot of spots) {
        const point = movable ? at(wall, spot.along, m.dims.depth / 2 + 0.03) : old;
        const focal = movable ? pose(m, point, angle) : m.item;
        if (movable && m.item.anchor === 'WALL') {
          focal.wallIndex = wall.index;
          focal.position.y = m.item.position.y > 0 ? m.item.position.y : defaultWallMountHeight(m.dims.categorySlug, m.dims.height, input.room.ceilingHeight);
        }
        const items = movable ? [focal] : [];
        for (const child of children) {
          if (!movable) continue;
          // Keep the rigid host/guest transform (including the catalogue height), not an old world-space TV pose.
          const delta = angle - placedItemRotationY(m.item, input.room.floorPolygon);
          const dx = child.item.position.x - old[0], dz = child.item.position.z - old[1];
          items.push({ ...child.item, origin: 'AI', position: {
            x: point[0] + dx * Math.cos(delta) + dz * Math.sin(delta),
            y: child.item.position.y,
            z: point[1] - dx * Math.sin(delta) + dz * Math.cos(delta),
          }, rotationY: placedItemRotationY(child.item, input.room.floorPolygon) + delta });
        }
        const front = movable ? m.dims.depth + 0.03 : depth + m.dims.depth / 2;
        const screenPoint = at(wall, movable ? spot.along : along, front);
        result.push({ wall, point, angle, items, front, depthAhead: tvAvailableDepthM(input.room.floorPolygon, screenPoint, wall.inwardNormal, m.dims.depth, 0),
          u0: dot([point[0] - wall.start[0], point[1] - wall.start[1]], wall.dir), diag, isTv: true, halfWidth: m.dims.width / 2, preference: spot.preference, current: !movable || onWall, ...(shallow && Math.min(spot.along, wall.length - spot.along) <= endInset + 1e-6 ? { edgeShift: true } : {}),
          ...(spot.side ? { sideSpot: Math.abs(spot.along - wall.length / 2) } : {}) });
      }
    }
  }
  // Captured fireplaces remain obstacles, and their centre supplies the axis. No fabricated catalogue category.
  for (const captured of effectiveCapturedObjects(input.room, input.scene).filter((c) => c.category === 'climate.fireplace' || c.category === 'fireplace')) {
    const wall = [...walls].sort((a, b) => Math.abs(dot([captured.position.x - a.start[0], captured.position.z - a.start[1]], a.inwardNormal))
      - Math.abs(dot([captured.position.x - b.start[0], captured.position.z - b.start[1]], b.inwardNormal)))[0];
    if (wall) {
      const point: Vec2 = [captured.position.x, captured.position.z];
      result.push({ wall, point, angle: angleOf(wall.inwardNormal), items: [], preference: -0.5, isTv: false, current: true,
        front: Math.max(0.3, dot([point[0] - wall.start[0], point[1] - wall.start[1]], wall.inwardNormal) + captured.depth / 2),
        u0: dot([point[0] - wall.start[0], point[1] - wall.start[1]], wall.dir) });
    }
  }
  if (result.length || focals.length || options.requireFocal) return result;
  const longest = Math.max(0, ...walls.flatMap((w) => freeWallSpans(input, w).map(([a, b]) => b - a)));
  for (const wall of walls) {
    const windows = input.room.openings.filter((o) => o.wallIndex === wall.index && o.type === 'WINDOW');
    for (const [a, b] of freeWallSpans(input, wall)) result.push({ wall, point: at(wall, (a + b) / 2, 0), angle: angleOf(wall.inwardNormal), items: [], preference: longest - (b - a), isTv: false, current: true, front: 0, u0: (a + b) / 2, bare: true });
    for (const window of windows) result.push({ wall, point: at(wall, window.offset + window.width / 2, 0), angle: angleOf(wall.inwardNormal), items: [], preference: 0.25, isTv: false, current: true, front: 0, u0: window.offset + window.width / 2, bare: true });
  }
  return result;
}

interface Formation { archetype: SeatingArchetype; far?: Member; left?: Member; right?: Member }
function formations(seats: Member[]): Formation[] {
  if (seats.length === 1) return [{ archetype: 'single', far: seats[0] }];
  if (seats.length === 2) return [
    ...seats.flatMap((far, i): Formation[] => [
      { archetype: 'L', far, left: seats[1 - i] }, { archetype: 'L', far, right: seats[1 - i] },
    ]),
    { archetype: 'facing', left: seats[0], right: seats[1] },
    { archetype: 'facing', left: seats[1], right: seats[0] },
  ];
  if (seats.length === 3) return seats.flatMap((far, i) => {
    const sides = seats.filter((s) => s !== far);
    const archetype = i === 0 ? 'U' : 'U-open';
    return [
      { archetype, far, left: sides[0], right: sides[1] },
      { archetype, far, left: sides[1], right: sides[0] },
    ];
  });
  return [];
}

/** The shared walkway raster only checks other openings. Also require a path from a lone entrance into the room. */
function entranceReachesInterior(input: LayoutInput, mask: Uint8Array, width: number): boolean {
  const entry = input.room.openings.find((o) => o.type === 'DOOR');
  if (!entry) return true;
  const wall = wallsOf(input.room.floorPolygon)[entry.wallIndex];
  if (!wall) return false;
  const box = aabbOf(input.room.floorPolygon), cell = 0.1;
  const cols = Math.max(1, Math.ceil((box.maxX - box.minX) / cell));
  const rows = Math.max(1, Math.ceil((box.maxZ - box.minZ) / cell));
  const x = wall.start[0] + wall.dir[0] * (entry.offset + entry.width / 2) + wall.inwardNormal[0] * width / 2;
  const z = wall.start[1] + wall.dir[1] * (entry.offset + entry.width / 2) + wall.inwardNormal[1] * width / 2;
  const ci = Math.floor((x - box.minX) / cell), cj = Math.floor((z - box.minZ) / cell);
  let start = -1, best = Infinity;
  const radius = Math.ceil((width / 2 + cell) / cell) + 1;
  for (let dj = -radius; dj <= radius; dj++) for (let di = -radius; di <= radius; di++) {
    const i = ci + di, j = cj + dj, k = j * cols + i, distance = di * di + dj * dj;
    if (i >= 0 && j >= 0 && i < cols && j < rows && mask[k] && distance < best) { start = k; best = distance; }
  }
  if (start < 0) return false;
  const seen = new Uint8Array(mask.length), queue = [start]; seen[start] = 1;
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head]!, i = k % cols, j = (k - i) / cols;
    const px = box.minX + (i + 0.5) * cell, pz = box.minZ + (j + 0.5) * cell;
    if ((px - wall.start[0]) * wall.inwardNormal[0] + (pz - wall.start[1]) * wall.inwardNormal[1] >= 1.2) return true;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj, next = nj * cols + ni;
      if (ni >= 0 && nj >= 0 && ni < cols && nj < rows && mask[next] && !seen[next]) { seen[next] = 1; queue.push(next); }
    }
  }
  return false;
}

/** Distance from an interior point to the polygon boundary along a unit direction. */
/** Distance along the ray o + t d (unit d) to the first crossing of the polygon's boundary (Infinity when none). */
export function rayDistance(poly: readonly Vec2[], o: Vec2, d: Vec2): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1], denom = d[0] * ez - d[1] * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const t = ((a[0] - o[0]) * ez - (a[1] - o[1]) * ex) / denom;
    const s = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / denom;
    if (t > 1e-9 && s >= -1e-9 && s <= 1 + 1e-9 && t < best) best = t;
  }
  return best;
}

/**
 * Phase 3 owner decision 2 (concave rooms): distance along the ray o + t d (unit d) to where the ray first LEAVES the floor polygon
 * (Infinity when it never does). Unlike `rayDistance` (first boundary contact), a contact that does not exit is ignored: the ray grazing
 * a reflex (inner) corner of an L / U / notched room, or running along a wall collinear with it, continues across the floor. Every
 * boundary contact is a candidate; the ray exits at the first candidate after which the floor stops (probed between consecutive
 * candidates; `pointInPolygon` counts the boundary as floor). On a convex room this equals `rayDistance`.
 */
export function rayExitDistance(poly: readonly Vec2[], o: Vec2, d: Vec2): number {
  const ts: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1], denom = d[0] * ez - d[1] * ex;
    if (Math.abs(denom) < 1e-9) {
      // Parallel: collinear with the ray -> both ends are candidates (the ray runs along this wall between them).
      if (Math.abs((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) < 1e-9) {
        for (const p of [a, b]) { const t = (p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1]; if (t > 1e-9) ts.push(t); }
      }
      continue;
    }
    const t = ((a[0] - o[0]) * ez - (a[1] - o[1]) * ex) / denom;
    const s = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / denom;
    if (t > 1e-9 && s >= -1e-9 && s <= 1 + 1e-9) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!;
    const next = ts.slice(i + 1).find((u) => u > t + 1e-7);
    const probe = next === undefined ? t + 1e-4 : (t + next) / 2;
    if (!pointInPolygon([o[0] + d[0] * probe, o[1] + d[1] * probe], poly)) return t;
  }
  return Infinity;
}

/**
 * D4 (owner decision 2026-12-01): the seat-to-screen distance a room can offer along a TV focal's axis, for `tvViewingDistance`'s
 * `availableDepthM`: the room's extent through the screen front along the TV's facing (boundary behind the focal to the boundary in
 * front), minus the focal's own depth (it may stand against the wall behind it) and the viewing seat's depth. Independent of where the
 * focal stands now, so a TV unit pulled into the room does not shrink its own band.
 *
 * Phase 3 owner decision 2 (concave rooms): the extent is measured with `rayExitDistance` along the viewer's path (the TV axis from the
 * screen across the seating area), so an L / U room whose inner corner the axis only grazes, or whose wall the axis runs along, is not
 * cut short there; a wall the axis really meets (the near leg of an L) still bounds it. Identical to the D4 value on convex rooms. It
 * only clips the PREFERRED band (`tvViewingDistance`); the floor band is never clipped.
 */
export function tvAvailableDepthM(polygon: readonly Vec2[], screen: Vec2, facing: Vec2, focalDepthM: number, seatDepthM: number): number {
  return rayExitDistance(polygon, screen, facing) + rayExitDistance(polygon, screen, [-facing[0], -facing[1]]) - focalDepthM - seatDepthM;
}

// ---- group geometry in the focal frame: u along the focal wall (0 = focal axis), v away from the wall --------------------
interface Rect { u: number; v: number; hu: number; hv: number }
interface SeatRect extends Rect {
  id: string; fu: number; fv: number; w: number; d: number; sofa: boolean; area: number; weight: number; rot: number;
  /** The real facing in the focal frame when an armchair stands turned off the axes (judged layouts with `designRules.aimArmchairs`); fu/fv are then the snapped axis. */
  aim?: [number, number];
}
interface TableRect extends Rect { turn: 0 | 1 }
interface Geom {
  seats: SeatRect[]; table?: TableRect; existingRug?: Rect; rugTurn: 0 | 1; archetype: SeatingArchetype;
  /** AI-31 C2a: the rug a GENERATED group without a coffee table carries (only with `designRules.rugNoTable`; covers every front leg); absent = the rug is left out. */
  noTableRug?: { rect: Rect; turn: 0 | 1 };
  /** Oversized table rug (capture 013a8fe84f86bf93, `Ctx.rugSoft` pass only): the rug pose, shifted off the table centre to sit under the front legs. */
  rugRect?: Rect;
}

const overlapRect = (a: Rect, b: Rect, margin: number) => Math.abs(a.u - b.u) < a.hu + b.hu + margin && Math.abs(a.v - b.v) < a.hv + b.hv + margin;
const gapRects = (a: Rect, b: Rect) => Math.hypot(Math.max(0, Math.abs(a.u - b.u) - a.hu - b.hu), Math.max(0, Math.abs(a.v - b.v) - a.hv - b.hv));
/**
 * Intent weight sets (AI-29 1c). tv: TV distance/angle terms at full weight, seat-to-seat terms at base weight; every seat must
 * look at the TV within 30 deg. conversation: TV terms (and the table-to-unit path and TV-axis alignment) weigh 0.3-0.5, facing distance and mutual (perpendicular) facing are heavier,
 * and the main seat only needs the TV inside 60 deg.
 */
export const INTENT_WEIGHTS = {
  tv: { tv: 1, facing: 1, perp: 0.5, axis: 1, tvGap: 1, tvConeDeg: DS.tvViewing.angleDeg.floor },
  conversation: { tv: 0.2, facing: 2, perp: 1, axis: 0.2, tvGap: 0.2, tvConeDeg: DS.tvViewing.angleDeg.conversationFloor },
} as const;
/** Cost per diagonal of deviation from the preferred main-seat TV distance (AI-29 1c r5; the target is `tvViewingDistance(...).target`). */
const TV_MID_SLOPE = DS.tvViewing.distanceInDiagonals.targetSlope;
/** Depth centring applies in rooms whose free depth behind the TV wall is below this (m): a huge room keeps the group tight. */
/** Points for an existing seat that faces neither the table nor the focal (same size as a seat with its back to the TV). */
const FACES_AWAY = 2.5;
/** Hard seat-to-table gap of a GENERATED group, and the lower bound for an existing layout (below it: `seatTableTight`, 1 + 10/m points). */
const SEAT_TABLE_MIN_M = DS.coffeeTable.gapM.hard[0], SEAT_TABLE_EXISTING_MIN_M = DS.coffeeTable.existingHardMinM;
/** Points for an existing rug that reaches more than RUG_PAST_GROUP_M past the group on a side or lies on a seat body beyond its front legs. */
const RUG_RULE = 3;
const CENTRE_MAX_DEPTH_M = 6.5, CENTRE_SLOPE = 0.8;
/** Design review 2026-11-29 (a, b, d): seat side clearance to a wall, TV unit off its wall centre, comfortable sofa-to-coffee gap. */
export const SEAT_END_CLEAR_M = DS.wall.seatEndClearM, SEAT_END_CLEAR_PER_M = 3, TV_WALL_CENTRE_PER_M = 0.5;
export const COFFEE_COMFORT_GAP_M = DS.coffeeTable.comfortTargetM, COFFEE_COMFORT_MIN_M = DS.coffeeTable.comfortMinM, COFFEE_COMFORT_PER_M = 6;
/**
 * Lone sofa (header): its back at most 5 cm off the wall (generated at 2 cm), at least 1.5 m of free floor in front, at least 0.9 m
 * (a comfortable walkway) to a dining table or chair; LONE_RULE points (a clear defect) plus a slope on a judged layout. Positions
 * along the wall step by LONE_STEP_M from the wall centre.
 */
export const LONE_WALL_AIR_M = DS.wall.loneWallAirM, LONE_BACK_MAX_M = DS.wall.loneBackMaxM, LONE_FRONT_MIN_M = DS.zones.loneSofaFrontMinM,
  LONE_ZONE_CLEAR_M = DS.zones.separationM.preferred, LONE_RULE = 3, LONE_STEP_M = 0.25, LONE_CENTRE_PER_M = 0.25;
// B2 kept (not a registry population): a mixed table + chair list (the dining obstacles); diningTable / diningSeatApi are wider.
const DINING_SLUGS = ['yemek-masasi', 'sandalye'];
/** Design review (c): an armchair sees the screen comfortably within 20 deg; it turns at most 35 deg, to 20 deg residual, in 5 deg steps down to 10. */
export const ARMCHAIR_VIEW_FREE_DEG = DS.tvViewing.angleDeg.armchairFree, ARMCHAIR_TURN_MAX_DEG = 35, ARMCHAIR_TURN_MIN_DEG = 10, ARMCHAIR_TURN_STEP_DEG = 5;
/** The compact mixed-kitchen gap keeps its own geometry: the comfort gap only applies without `compactCoffeeGapM`. */
const coffeeComfortOn = (ctx: Pick<Ctx, 'options'>) => !!ctx.options.designRules?.coffeeComfort && ctx.options.compactCoffeeGapM === undefined;
const facingPenalty = (d: number) => d < 1.5 ? 0.6 * 2 + (1.5 - d) * 8 : d < 2.1 ? (2.1 - d) * 2 : d <= 3 ? 0 : d <= 3.6 ? (d - 3) * 2 : 1.2 + (d - 3.6) * 10;
const perpPenalty = (d: number) => d < 1.6 ? (1.6 - d) * 3 : d <= 3 ? 0 : d <= 3.6 ? (d - 3) * 2 : 1.2 + (d - 3.6) * 10;

interface Ctx {
  input: LayoutInput; options: SeatingOptions; members: Member[]; seats: Member[]; table?: Member; rug?: Member; sides: Member[];
  focals: Focal[]; fixed: PlacedItem[]; polygon: Vec2[]; walls: WallSegment[]; roomBox: ReturnType<typeof aabbOf>;
  intent: 'tv' | 'conversation'; preferredFar?: Member; minDim: number;
  /** Lone sofa (header): one sofa, no focal, table, rug or side table; the focals are then one per cardinal wall (the wall it faces). */
  lone?: boolean;
  shapeOf: (item: PlacedItem) => Vec2[]; fits: (items: PlacedItem[]) => boolean; isSolid: (item: PlacedItem) => boolean;
  stationary: Vec2[][]; grids: ReturnType<typeof createWalkwayGrid>[]; widths: number[]; doorArcs: Vec2[][]; sliding: Set<string>;
  /** AI-31 T4: the room's windows as plan segments with their wall index; only built when `options.designRules.screenGlare`. */
  glareWindows?: (GlareWindow & { wallIndex: number })[];
  /** AI-31 C2a, existing-layout path only: the best generated candidate carries the rug, so an existing no-table rug is charged for uncovered legs. */
  chargeNoTableRug?: boolean;
  /**
   * Oversized table rug (capture 013a8fe84f86bf93): set only for a second pass when the strict pass found no candidate and at least one
   * proposal died on `rugOversizeOrOnSeat`. A rug past the hard limits then no longer rejects the group: it is placed at the least-bad
   * pose (`softTableRug`) and pays `rugRule` (RUG_RULE) plus RUG_SOFT_PER_M per metre past each limit.
   */
  rugSoft?: boolean;
}
interface Scored { costs: Record<string, number>; metrics: Record<string, number> }

function prepare(input: LayoutInput, options: SeatingOptions): { ctx?: Ctx; reasons: SeatingReason[] } {
  const polygon = input.room.floorPolygon as Vec2[];
  if (polygon.length > 64 || validatePolygon(polygon).length || signedArea(polygon) <= 0) return { reasons: ['INVALID_ROOM'] };
  if (input.requests.length > 64 || new Set(input.requests.map((r) => r.itemId)).size !== input.requests.length) return { reasons: ['INVALID_INPUT'] };
  if ([...input.products.values()].some((d) => ![d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0))) return { reasons: ['INVALID_INPUT'] };
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return { reasons: ['INVALID_RELATIONS'] };
  const roomBox = aabbOf(polygon);
  if (Math.ceil((roomBox.maxX - roomBox.minX) / 0.1) * Math.ceil((roomBox.maxZ - roomBox.minZ) / 0.1) > 250_000) return { reasons: ['INVALID_ROOM'] };
  const members = membersOf(input);
  const group = detectGroups(members.map((m) => ({ id: m.id, productId: m.item.productId, anchor: m.item.anchor })), input.products, parsed.data.items)
    .find((g) => g.type === 'seating');
  const seats = members.filter((m) => SEAT_SLUGS.includes(m.dims.categorySlug ?? ''))
    .sort((a, b) => b.dims.width * b.dims.depth - a.dims.width * a.dims.depth || lexical(a.id, b.id));
  if (!group || !seats.length) return { reasons: ['NO_SEATING'] };
  const table = members.find((m) => m.dims.categorySlug === 'sehpa');
  const rug = members.find((m) => m.dims.categorySlug === 'hali');
  const sides = members.filter((m) => m.item.anchor === 'FLOOR' && m.dims.categorySlug === 'yan-sehpa');
  const moving = [...seats, ...(table ? [table] : []), ...(rug ? [rug] : []), ...sides];
  const requests = new Set(input.requests.map((r) => r.itemId));
  if (moving.some((m) => !requests.has(m.id) || (m.item.origin === 'MANUAL' && !input.allowMoveManual)
    || m.item.anchor !== 'FLOOR' || !(m.dims.allowedAnchors ?? [m.dims.anchorType]).includes('FLOOR')
    || m.item.config || m.item.runId || m.item.compositionId || m.item.host
    || input.scene.items.some((child) => child.parentItemId === m.id))) return { reasons: ['LOCKED_OR_UNSUPPORTED'] };
  if (seats.length > 3) return { reasons: ['TOO_MANY_SEATS'] };
  const fixed = input.scene.items.filter((i) => !requests.has(i.id));
  if (fixed.some((item) => !input.products.has(item.productId))) return { reasons: ['INVALID_INPUT'] };
  let focals = focalCandidates(input, members, options);
  if (!focals.length) return { reasons: ['NO_FOCAL'] };
  const lone = seats.length === 1 && SOFA_SLUGS.includes(seats[0]!.dims.categorySlug ?? '') && !table && !rug && !sides.length && focals.every((f) => f.bare);
  if (lone) {
    focals = wallsOf(polygon).filter((w) => Math.min(Math.abs(w.dir[0]), Math.abs(w.dir[1])) < 1e-6).map((wall): Focal => ({
      wall, point: at(wall, wall.length / 2, 0), angle: angleOf(wall.inwardNormal), items: [], preference: 0, isTv: false, current: true, front: 0, u0: wall.length / 2, bare: true }));
  }
  const widths = [...DS.circulation.walkwayLadderM];
  const walls = wallsOf(polygon);
  const sliding = slidingDoorIds(input.room, input.scene, input.products);
  const doorArcs = input.room.openings.filter((o) => o.type === 'DOOR' && !sliding.has(o.id)).flatMap((opening) => {
    const arc = doorSwingPolygon(polygon, opening, 16);
    if (!arc) return [];
    const hinge = arc[0]!, factor = (opening.width + 0.05) / opening.width;
    return [arc.map((p): Vec2 => [hinge[0] + (p[0] - hinge[0]) * factor, hinge[1] + (p[1] - hinge[1]) * factor])];
  });
  const shapes = new Map<string, Vec2[]>();
  const shapeOf = (item: PlacedItem): Vec2[] => {
    const key = `${item.id}:${item.position.x}:${item.position.z}:${item.rotationY}`;
    let shape = shapes.get(key);
    if (!shape) { shape = corners(input, item); shapes.set(key, shape); }
    return shape;
  };
  const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== 'hali';
  const stationary = [
    ...fixed.filter(isSolid).map(shapeOf),
    ...effectiveCapturedObjects(input.room, input.scene).filter(isCapturedFloorObstacle).map((c) => footprintCorners({
      cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY,
    })),
    ...(input.room.structures ?? []).map(structureCorners),
  ];
  const fits = (items: PlacedItem[]) => {
    if (items.some((item) => !footprintInsidePolygon(shapeOf(item), polygon))) return false;
    const solid = items.filter(isSolid).map(shapeOf);
    return solid.every((shape, i) => !stationary.some((other) => convexPolygonsOverlap(shape, other))
      && !solid.slice(i + 1).some((other) => convexPolygonsOverlap(shape, other)));
  };
  const hasTv = focals.some((f) => f.isTv);
  const intent = options.intent === 'conversation' ? 'conversation' : options.intent === 'tv' || hasTv ? 'tv' : 'conversation';
  // Two sofas plus a chair: keep the main sofa and chair opposite each other, with the smaller sofa at the far end (the owner's U-open).
  const sofas = seats.filter((seat) => SOFA_SLUGS.includes(seat.dims.categorySlug ?? ''));
  const preferredFar = seats.length === 3 && sofas.length === 2 ? sofas[1] : seats[0];
  return { reasons: [], ctx: {
    input, options, members, seats, table, rug, sides, focals, fixed, polygon, walls, roomBox, intent, preferredFar, ...(lone ? { lone } : {}),
    minDim: Math.min(roomBox.maxX - roomBox.minX, roomBox.maxZ - roomBox.minZ),
    shapeOf, fits, isSolid, stationary, widths, doorArcs, sliding,
    grids: widths.map((width) => createWalkwayGrid(polygon, input.room.openings, width)),
    ...(options.designRules?.screenGlare ? { glareWindows: input.room.openings.flatMap((o) => {
      const wall = walls[o.wallIndex];
      return o.type === 'WINDOW' && wall ? [{ a: at(wall, o.offset, 0), b: at(wall, o.offset + o.width, 0), width: o.width, wallIndex: o.wallIndex }] : [];
    }) } : {}),
  } };
}

const seatRect = (m: Member, u: number, v: number, f: [number, number], rot: number): SeatRect => {
  const { width: w, depth: d, height } = m.dims, alongV = f[1] !== 0;
  return { id: m.id, u, v, fu: f[0], fv: f[1], w, d, hu: alongV ? w / 2 : d / 2, hv: alongV ? d / 2 : w / 2, sofa: SOFA_SLUGS.includes(m.dims.categorySlug ?? ''),
    area: w * d, weight: w * d * (0.6 + Math.min(height, 2) / 2), rot };
};

/** Local-frame group from placed items (used for the owner variant); `null` when something is not on an axis. */
function geomOfItems(ctx: Ctx, F: Focal, items: PlacedItem[]): Geom | null {
  const dir = F.wall.dir, nrm = F.wall.inwardNormal;
  const local = (item: PlacedItem): [number, number] => {
    const p: Vec2 = [item.position.x - F.wall.start[0], item.position.z - F.wall.start[1]];
    return [dot(p, dir) - F.u0, dot(p, nrm)];
  };
  const seats: SeatRect[] = [];
  for (const seat of ctx.seats) {
    const item = items.find((i) => i.id === seat.id);
    if (!item) return null;
    const rot = placedItemRotationY(item, ctx.input.room.floorPolygon), fw: Vec2 = [Math.sin(rot), Math.cos(rot)];
    const f: [number, number] = [dot(fw, dir), dot(fw, nrm)];
    const turned = Math.min(Math.abs(f[0]), Math.abs(f[1])) > 0.05;
    // Design review (c): an armchair turned toward the screen (at most 45 deg) is judged on its snapped axis, its view on the real facing.
    if (turned && !(ctx.options.designRules?.aimArmchairs && !SOFA_SLUGS.includes(seat.dims.categorySlug ?? '') && Math.min(Math.abs(f[0]), Math.abs(f[1])) < Math.SQRT1_2 - 1e-6)) return null;
    const [u, v] = local(item);
    const snapped: [number, number] = Math.abs(f[0]) > Math.abs(f[1]) ? [Math.sign(f[0]), 0] : [0, Math.sign(f[1])];
    seats.push({ ...seatRect(seat, u, v, snapped, rot), ...(turned ? { aim: f } : {}) });
  }
  let table: TableRect | undefined;
  if (ctx.table) {
    const item = items.find((i) => i.id === ctx.table!.id);
    if (!item) return null;
    const rot = placedItemRotationY(item, ctx.input.room.floorPolygon), turn: 0 | 1 = Math.abs(Math.cos(rot - F.angle)) > 0.5 ? 0 : 1;
    if (Math.abs(Math.sin((rot - F.angle) * 2)) > 0.05) return null;
    const [u, v] = local(item);
    table = { u, v, turn, hu: (turn ? ctx.table.dims.depth : ctx.table.dims.width) / 2, hv: (turn ? ctx.table.dims.width : ctx.table.dims.depth) / 2 };
  }
  let rugTurn: 0 | 1 = 0;
  let existingRug: Rect | undefined;
  if (ctx.rug) {
    const item = items.find((i) => i.id === ctx.rug!.id);
    if (!item) return null;
    rugTurn = Math.abs(Math.cos(placedItemRotationY(item, ctx.input.room.floorPolygon) - F.angle)) > 0.5 ? 0 : 1;
    const [u, v] = local(item);
    existingRug = { u, v, hu: (rugTurn ? ctx.rug.dims.depth : ctx.rug.dims.width) / 2, hv: (rugTurn ? ctx.rug.dims.width : ctx.rug.dims.depth) / 2 };
  }
  const far = seats.find((s) => s.fv < 0), left = seats.find((s) => s.fu > 0), right = seats.find((s) => s.fu < 0);
  const archetype: SeatingArchetype = far && left && right ? (far.id === ctx.seats[0]!.id ? 'U' : 'U-open') : far && (left || right) ? 'L' : far ? 'single' : 'facing';
  return { seats, table, existingRug, rugTurn, archetype };
}

/** Rug rectangle by turn: turn 0 puts the catalogue width along the wall. */
const rugRect = (ctx: Ctx, table: Rect, turn: 0 | 1): Rect => ({
  u: table.u, v: table.v, hu: (turn ? ctx.rug!.dims.depth : ctx.rug!.dims.width) / 2, hv: (turn ? ctx.rug!.dims.width : ctx.rug!.dims.depth) / 2,
});

const inRect = (r: Rect, u: number, v: number) => Math.abs(u - r.u) <= r.hu + 1e-9 && Math.abs(v - r.v) <= r.hv + 1e-9;

/** How far the rug reaches into a seat from its front edge (m); the front legs are about 0.1-0.3 m in. */
const RUG_ON_SEAT_M = DS.rug.onSeatMaxM;
function rugDepthOnSeat(rug: Rect, s: SeatRect): number {
  const u0 = Math.max(rug.u - rug.hu, s.u - s.hu), u1 = Math.min(rug.u + rug.hu, s.u + s.hu);
  const v0 = Math.max(rug.v - rug.hv, s.v - s.hv), v1 = Math.min(rug.v + rug.hv, s.v + s.hv);
  if (u1 <= u0 || v1 <= v0) return 0;
  const front = s.fu * s.u + s.fv * s.v + s.d / 2;
  const sMin = Math.min(s.fu * u0 + s.fv * v0, s.fu * u0 + s.fv * v1, s.fu * u1 + s.fv * v0, s.fu * u1 + s.fv * v1);
  return Math.max(0, front - sMin);
}

/** AI-31 C2a: the rug search grid and reach around the leg bounding-box centre, the pull toward that centre (pose tie-break only) and the cost per uncovered leg of an existing rug. */
const RUG_GRID_M = 0.05, RUG_SEARCH_M = 0.6, RUG_LEG_COST = 0.35;
const RUG_STEPS = Math.round(RUG_SEARCH_M / RUG_GRID_M);
/**
 * How far (m) a rug may reach past the group footprint (seats and coffee table) on EACH side: owner decision 2026-11-30 (a normal 2.44 m
 * rug under a 1.99 m sofa). It caps the rug size (group + 2 x this per axis) and the overhang of any one side. Before: group + 0.3 m in
 * total and 0.45 m on one side. The depth a rug may run onto a seat body (RUG_ON_SEAT_M) is unchanged.
 */
export const RUG_PAST_GROUP_M = DS.rug.pastGroupPerSideM;
const RUG_MAX_EXTRA_M = 2 * RUG_PAST_GROUP_M;

/**
 * AI-31 C2a: the hard limits a no-table rug has to meet, in generation and for an existing rug alike: not larger than the group footprint (seats)
 * + 2 x RUG_PAST_GROUP_M, at most RUG_PAST_GROUP_M past the group on a side, at most `RUG_ON_SEAT_M` onto a seat body, and inside the room.
 */
function rugWithinLimits(ctx: Ctx, F: Focal, seats: SeatRect[], b: { minU: number; maxU: number; minV: number; maxV: number }, rect: Rect): boolean {
  if (rect.hu * 2 > b.maxU - b.minU + RUG_MAX_EXTRA_M + 1e-6 || rect.hv * 2 > b.maxV - b.minV + RUG_MAX_EXTRA_M + 1e-6) return false;
  const overhang = Math.max(b.minU - (rect.u - rect.hu), rect.u + rect.hu - b.maxU, b.minV - (rect.v - rect.hv), rect.v + rect.hv - b.maxV);
  if (overhang > RUG_PAST_GROUP_M + 1e-6 || seats.some((s) => rugDepthOnSeat(rect, s) > RUG_ON_SEAT_M + 1e-6)) return false;
  const world = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([x, z]): Vec2 => at(F.wall, F.u0 + rect.u + x! * rect.hu, rect.v + z! * rect.hv));
  return footprintInsidePolygon(world, ctx.polygon);
}

/**
 * AI-31 C2a: the rug term of a group WITHOUT a coffee table (only with `designRules.rugNoTable`). Front legs as in the table case
 * (+-0.35 w lateral, d/2 - 0.1 forward).
 *
 * Generation (returns 0 always): searches both turns (a square rug has one) on a 0.05 m grid within +-0.6 m of the leg bounding-box centre for
 * the pose that covers EVERY front leg, meets `rugWithinLimits` and lies nearest that centre (ties: first in row-major order). It goes to
 * `g.noTableRug`. Anything else (oversized, a leg left uncovered, on a seat body, outside the room) leaves the rug out, which is today's
 * behaviour, so a candidate is never worse than without the option and never rejected for the rug.
 *
 * Existing layout (gate parity): the input's rug is charged 0.35 per uncovered front leg only when `ctx.chargeNoTableRug` (the best generated
 * candidate carries a rug); otherwise a kept input would not keep that rug either and it costs 0. An existing rug that breaks `rugWithinLimits`
 * counts as left out (cost 0). There is no `rugRule` signal either way.
 */
function scoreNoTableRug(ctx: Ctx, F: Focal, g: Geom, existing: boolean, b: { minU: number; maxU: number; minV: number; maxV: number }): number {
  const rugDims = ctx.rug!.dims;
  if (existing) {
    const r = g.existingRug;
    if (!r || !ctx.chargeNoTableRug || !rugWithinLimits(ctx, F, g.seats, b, r)) return 0;
    let uncovered = 0;
    for (const s of g.seats) for (const arm of [-0.35, 0.35]) {
      const side = arm * s.w, along = s.d / 2 - 0.1;
      if (!inRect(r, s.u + s.fu * along - s.fv * side, s.v + s.fv * along + s.fu * side)) uncovered++;
    }
    return RUG_LEG_COST * uncovered;
  }
  // The cheap oversize test comes first: no turn that can fit means no legs or grid to build.
  const groupW = b.maxU - b.minU, groupH = b.maxV - b.minV;
  const square = Math.abs(rugDims.width - rugDims.depth) < 1e-9;
  const turns = ([0, 1] as const).filter((turn) => {
    if (turn === 1 && square) return false;
    const hu = (turn ? rugDims.depth : rugDims.width) / 2, hv = (turn ? rugDims.width : rugDims.depth) / 2;
    return hu * 2 <= groupW + RUG_MAX_EXTRA_M + 1e-6 && hv * 2 <= groupH + RUG_MAX_EXTRA_M + 1e-6;
  });
  if (!turns.length) return 0;
  let minLu = Infinity, maxLu = -Infinity, minLv = Infinity, maxLv = -Infinity;
  for (const s of g.seats) for (const arm of [-0.35, 0.35]) {
    const side = arm * s.w, along = s.d / 2 - 0.1, lu = s.u + s.fu * along - s.fv * side, lv = s.v + s.fv * along + s.fu * side;
    minLu = Math.min(minLu, lu); maxLu = Math.max(maxLu, lu); minLv = Math.min(minLv, lv); maxLv = Math.max(maxLv, lv);
  }
  const cu = (minLu + maxLu) / 2, cv = (minLv + maxLv) / 2;
  let best = Infinity;
  let pick: Geom['noTableRug'];
  for (const turn of turns) {
    const hu = (turn ? rugDims.depth : rugDims.width) / 2, hv = (turn ? rugDims.width : rugDims.depth) / 2;
    // A rug covers every front leg exactly when it covers the leg bounding box, which bounds each axis of the centre to an interval of grid steps.
    const kuLo = Math.max(-RUG_STEPS, Math.ceil((maxLu - hu - cu - 1e-9) / RUG_GRID_M - 1e-9)), kuHi = Math.min(RUG_STEPS, Math.floor((minLu + hu - cu + 1e-9) / RUG_GRID_M + 1e-9));
    const kvLo = Math.max(-RUG_STEPS, Math.ceil((maxLv - hv - cv - 1e-9) / RUG_GRID_M - 1e-9)), kvHi = Math.min(RUG_STEPS, Math.floor((minLv + hv - cv + 1e-9) / RUG_GRID_M + 1e-9));
    for (let ku = kuLo; ku <= kuHi; ku++) for (let kv = kvLo; kv <= kvHi; kv++) {
      const pull = Math.hypot(ku, kv);
      if (pull >= best - 1e-9) continue;
      const rect: Rect = { u: cu + ku * RUG_GRID_M, v: cv + kv * RUG_GRID_M, hu, hv };
      if (!rugWithinLimits(ctx, F, g.seats, b, rect)) continue;
      best = pull; pick = { rect, turn };
    }
  }
  g.noTableRug = pick;
  return 0;
}

/** Oversized table rug: points per metre past a hard limit (size, overhang, depth onto a seat) and the search reach around the table centre. */
const RUG_SOFT_PER_M = 10, RUG_SOFT_SEARCH_M = 0.3;
/**
 * Capture 013a8fe84f86bf93: the least-bad pose of a table rug that breaks the hard limits in every turn (under the old group + 0.3 m limit a
 * 2.44 x 1.53 m rug with one 1.99 m sofa and a coffee table broke it in both turns; since RUG_PAST_GROUP_M it fits). Both turns, the centre
 * on a 0.05 m grid within RUG_SOFT_SEARCH_M of the table centre; cost = RUG_SOFT_PER_M x (size excess + overhang excess + depth onto a
 * seat body past RUG_ON_SEAT_M) + 0.35 per uncovered front leg + 2 when the table is not wholly on the rug; ties to the centre nearest the table.
 * The returned `cost` excludes the RUG_RULE the caller charges as `rugRule`.
 */
function softTableRug(ctx: Ctx, seats: SeatRect[], T: TableRect, b: { minU: number; maxU: number; minV: number; maxV: number }): { rect: Rect; turn: 0 | 1; cost: number } {
  const steps = Math.round(RUG_SOFT_SEARCH_M / RUG_GRID_M);
  let best: { rect: Rect; turn: 0 | 1; cost: number } | undefined;
  let bestPull = Infinity;
  for (const turn of [0, 1] as const) {
    const base = rugRect(ctx, T, turn);
    const sizeExcess = Math.max(0, base.hu * 2 - (b.maxU - b.minU) - RUG_MAX_EXTRA_M) + Math.max(0, base.hv * 2 - (b.maxV - b.minV) - RUG_MAX_EXTRA_M);
    for (let ku = -steps; ku <= steps; ku++) for (let kv = -steps; kv <= steps; kv++) {
      const rect: Rect = { ...base, u: base.u + ku * RUG_GRID_M, v: base.v + kv * RUG_GRID_M };
      const overhang = Math.max(b.minU - (rect.u - rect.hu), rect.u + rect.hu - b.maxU, b.minV - (rect.v - rect.hv), rect.v + rect.hv - b.maxV);
      let cost = RUG_SOFT_PER_M * (sizeExcess + Math.max(0, overhang - RUG_PAST_GROUP_M) + seats.reduce((sum, s) => sum + Math.max(0, rugDepthOnSeat(rect, s) - RUG_ON_SEAT_M), 0));
      for (const s of seats) for (const arm of [-0.35, 0.35]) {
        const side = arm * s.w, along = s.d / 2 - 0.1;
        if (!inRect(rect, s.u + s.fu * along - s.fv * side, s.v + s.fv * along + s.fu * side)) cost += 0.35;
      }
      if (![[-1, -1], [-1, 1], [1, -1], [1, 1]].every(([x, z]) => inRect(rect, T.u + x! * T.hu, T.v + z! * T.hv))) cost += 2;
      // Ties (within 1e-9) go to the centre nearest the table centre, then to the earlier turn/grid position.
      const pull = Math.hypot(ku, kv);
      if (!best || cost < best.cost - 1e-9 || (cost <= best.cost + 1e-9 && pull < bestPull - 1e-9)) { best = { rect, turn, cost }; bestPull = pull; }
    }
  }
  return best!;
}

/** Closed-form guideline cost of one group; a string is a hard rejection reason. */
function scoreGroup(ctx: Ctx, F: Focal, g: Geom, existing = false): Scored | string {
  const { seats, table } = g, T = table;
  const conversation = ctx.intent === 'conversation';
  for (let i = 0; i < seats.length; i++) for (let j = i + 1; j < seats.length; j++) if (overlapRect(seats[i]!, seats[j]!, 0.03)) return 'seatOverlap';
  // Generation keeps 0.30 m; an EXISTING layout is judged down to 0.25 m (a tight gap there costs `seatTableTight`, see below).
  if (T) for (const s of seats) if (gapRects(s, T) < (existing ? SEAT_TABLE_EXISTING_MIN_M : SEAT_TABLE_MIN_M) || overlapRect(s, T, 0)) return 'seatTooCloseToTable';
  // Every seat must face the table or the focal: a seat turned away from both is never a designed group.
  const toFocal = (s: SeatRect) => Math.acos(Math.max(-1, Math.min(1, ((s.aim?.[0] ?? s.fu) * (0 - s.u) + (s.aim?.[1] ?? s.fv) * (F.front - s.v)) / (Math.hypot(s.u, F.front - s.v) || 1))));
  const toTable = (s: SeatRect) => T ? Math.acos(Math.max(-1, Math.min(1, (s.fu * (T.u - s.u) + s.fv * (T.v - s.v)) / (Math.hypot(T.u - s.u, T.v - s.v) || 1)))) : Infinity;
  // A generated group never contains such a seat. An EXISTING layout is judged, not rejected, for it (the owner rates some such
  // rooms direct-use): one seat turned away from table and focal costs FACES_AWAY points.
  let facesAway = 0;
  // A lone sofa has no focal to face (header): it faces into the room, judged by `loneFront`.
  for (const s of seats) if (!ctx.lone && Math.min(toTable(s), toFocal(s)) > degToRad(DS.tvViewing.angleDeg.facesAwayDeg) + 1e-6) { if (!existing) return 'seatFacesAway'; facesAway += FACES_AWAY; }
  const errs = seats.map(toFocal);
  const deg = (r: number) => r * 180 / Math.PI;
  let bestIdx = 0;
  seats.forEach((s, i) => { if (errs[i]! < errs[bestIdx]! - 1e-9 || (Math.abs(errs[i]! - errs[bestIdx]!) <= 1e-9 && s.area > seats[bestIdx]!.area)) bestIdx = i; });
  const mainSofa = seats.find((s) => s.id === ctx.seats[0]!.id)!;
  const metrics: Record<string, number> = {};
  const costs: Record<string, number> = {};
  const W = INTENT_WEIGHTS[ctx.intent];
  const wTv = W.tv;
  // ---- TV / focal
  const diag = F.diag ?? DS.tvViewing.distanceInDiagonals.defaultDiagonalM;
  const plain = DS.tvViewing.nonTvDistanceM;
  // ---- viewer (needed first: the room depth left in front of the TV depends on the viewing seat's depth)
  const viewer0 = seats.find((s) => s.id === ctx.preferredFar?.id) ?? mainSofa;
  // Owner decision 2026-12-01 (D4): the screen-size-aware band (`tvViewingDistance`): floor = the soft band, preferred = the zero-cost
  // band (clipped to the depth the room offers along the TV axis, minus the viewing seat), target = the mid-band pull.
  const tvBand = F.isTv ? tvViewingDistance(diag * DS.tvViewing.distanceInDiagonals.widthPerDiagonal,
    F.depthAhead === undefined ? undefined : F.depthAhead - viewer0.d) : undefined;
  const lo = tvBand ? tvBand.preferred[0] : plain.preferred[0], hi = tvBand ? tvBand.preferred[1] : plain.preferred[1];
  const softLo = tvBand ? tvBand.floor[0] : plain.soft[0], softHi = tvBand ? tvBand.floor[1] : plain.soft[1];
  const unit = F.isTv ? diag : 1;
  // The seat that is meant to watch the TV: the far-seat taste pick (the smaller sofa of a 2-sofa U, else the largest seat).
  const viewer = viewer0;
  const viewerIdx = seats.indexOf(viewer);
  const mainView = deg(errs[viewerIdx]!) <= DS.tvViewing.angleDeg.floor + 1e-6 ? viewerIdx : bestIdx;
  const ms = seats[mainView]!;
  const tvDist = Math.hypot(ms.u + ms.fu * ms.d / 2, ms.v + ms.fv * ms.d / 2 - F.front);
  if (F.isTv) {
    if (!conversation && deg(errs[bestIdx]!) > DS.tvViewing.angleDeg.floor + 1e-6) return 'noSeatFacesTv';
    if (conversation && deg(errs[seats.indexOf(mainSofa)]!) > DS.tvViewing.angleDeg.conversationFloor + 1e-6) return 'mainSeatNoTvView';
  }
  metrics.tvDistanceM = tvDist; metrics.tvAngleDeg = deg(errs[mainView]!); metrics.tvDiagonalM = diag;
  // Within the rulebook band the cost is not flat: the main seat sits near the middle (about 2.0 x diagonal), not at the minimum,
  // so the group does not hug the TV wall by default (AI-29 1c r5).
  const midBand = tvBand ? TV_MID_SLOPE * Math.abs(tvDist - tvBand.target) / unit : 0;
  costs.tvDistance = wTv * midBand + wTv * (tvDist < softLo ? (lo - softLo) / unit * 2 + (softLo - tvDist) / unit * 6 : tvDist < lo ? (lo - tvDist) / unit * 2
    : tvDist <= hi ? 0 : tvDist <= softHi ? (tvDist - hi) / unit * 2 : (softHi - hi) / unit * 2 + (tvDist - softHi) / unit * 6);
  const viewerErr = deg(errs[viewerIdx]!);
  costs.tvAngle = F.isTv ? wTv * (0.08 * Math.max(0, deg(errs[bestIdx]!) - 10)
    + (viewerErr <= 15 ? 0 : viewerErr <= 45 ? (viewerErr - 15) * 0.05 : 1.5 + (viewerErr - 45) * 0.1)
    + seats.reduce((sum, s, i) => sum + (deg(errs[i]!) > 100 ? 2.5 : deg(errs[i]!) > 60 ? 0.4 : 0), 0)) : 0;
  // AI-31 C5 (option-gated, no key without it): every seat sees the screen within about 30 degrees, not only the best seat and the viewer.
  if (F.isTv && !conversation && ctx.options.designRules?.allSeatsView) costs.seatView = wTv * seats.reduce((sum, _s, i) => sum + seatViewCost(deg(errs[i]!)), 0);
  // ---- seat-to-seat (conversation) distance
  let facing = 0, diameter = 0, maxFacing = 0;
  for (let i = 0; i < seats.length; i++) for (let j = i + 1; j < seats.length; j++) {
    const a = seats[i]!, b = seats[j]!, centre = Math.hypot(a.u - b.u, a.v - b.v);
    diameter = Math.max(diameter, centre);
    if (a.fu * b.fu + a.fv * b.fv < -0.9) {
      // facing pair: needs a lateral overlap, else the two seats are merely offset
      const lateral = a.fu !== 0 ? Math.abs(a.v - b.v) - a.hv - b.hv : Math.abs(a.u - b.u) - a.hu - b.hu;
      if (lateral < -0.3) { const d = gapRects(a, b); maxFacing = Math.max(maxFacing, d); facing += facingPenalty(d); metrics.facingSeatsM = d; continue; }
    }
    if (Math.abs(a.fu * b.fu + a.fv * b.fv) < 0.1) facing += W.perp * perpPenalty(centre);
  }
  if (diameter > 3.6) facing += (diameter - 3.6) * 10;
  metrics.groupDiameterM = diameter;
  costs.facing = W.facing * facing + facesAway;
  // ---- group width against the free width; free depth for the second-zone hint
  const centre: Vec2 = T ? [T.u, T.v] : [0, seats[0]!.v];
  const world = (u: number, v: number): Vec2 => at(F.wall, F.u0 + u, v);
  const dirW = F.wall.dir, nrm = F.wall.inwardNormal;
  const origin = world(centre[0], centre[1]);
  const left = rayDistance(ctx.polygon, origin, [-dirW[0], -dirW[1]]), right = rayDistance(ctx.polygon, origin, dirW);
  const all: Rect[] = T ? [...seats, T] : [...seats];
  const minU = Math.min(...all.map((r) => r.u - r.hu)), maxU = Math.max(...all.map((r) => r.u + r.hu));
  const maxV = Math.max(...all.map((r) => r.v + r.hv));
  const freeW = left + right, groupW = maxU - minU, dead = Math.max(0, freeW - groupW - 1.5);
  const freeD = rayDistance(ctx.polygon, origin, nrm) + centre[1] - F.front, groupD = maxV - F.front;
  metrics.groupWidthM = groupW; metrics.freeWidthM = freeW; metrics.unusedWidthM = freeW - groupW; metrics.freeDepthM = freeD; metrics.unusedDepthM = freeD - groupD;
  costs.deadFloor = Math.min(2, 0.5 * dead);
  // Centre the group on the free floor between the TV wall and the far wall (not in huge rooms): air in front of the group
  // (TV unit front to its nearest member) against air behind it (farthest member to the far wall).
  const minV = Math.min(...all.map((r) => r.v - r.hv));
  const airBehind = freeD - groupD;
  const airFront = minV - F.front;
  metrics.airFrontM = airFront; metrics.airBehindM = airBehind;
  costs.centring = F.isTv && freeD <= CENTRE_MAX_DEPTH_M ? Math.min(2, CENTRE_SLOPE * Math.max(0, Math.abs(airFront - airBehind) - 0.5)) : 0;
  // ---- table path to the TV unit, coffee gap, axis
  costs.tvGap = 0; costs.coffee = 0; costs.axis = 0; costs.rug = 0; costs.rugRule = 0;
  if (T) {
    const tvGap = T.v - T.hv - F.front;
    if (tvGap < DS.tvViewing.tableToUnitM.hardMin - 1e-6) return 'tableTooCloseToFocal';
    costs.tvGap = Math.max(0, DS.tvViewing.tableToUnitM.preferredMin - tvGap) * 5;
    // A seat squeezed beside the TV unit looks cramped: under 0.5 m of air to the unit costs points.
    if (F.halfWidth) {
      const unit: Rect = { u: 0, v: F.front / 2, hu: F.halfWidth, hv: F.front / 2 };
      for (const s of seats) costs.tvGap += Math.max(0, DS.tvViewing.seatToUnitMinM - gapRects(s, unit)) * 6;
    }
    costs.tvGap *= W.tvGap;
    const wide = maxFacing > 3 || diameter > 3.6;
    const gaps: number[] = [];
    for (const s of seats) {
      if (toTable(s) > degToRad(DS.tvViewing.angleDeg.facesAwayDeg)) continue;
      const gap = gapRects(s, T); gaps.push(gap);
      const [cLo, cHi] = DS.coffeeTable.gapM.preferred, cWide = DS.coffeeTable.wideGapM;
      costs.coffee += gap < cLo - 1e-6 ? (cLo - gap) * 8 : gap <= cHi ? 0 : wide ? (gap <= cWide ? (gap - cHi) : 0.4 + (gap - cWide) * 6) : (gap - cHi) * 2.5 + (gap > cWide ? (gap - cWide) * 3 : 0);
      // Design review (d): a sofa a little further than the bare 0.35 m minimum (0.40-0.45 m) where the room allows it.
      if (coffeeComfortOn(ctx) && s.sofa) costs.coffeeComfort = (costs.coffeeComfort ?? 0) + Math.max(0, COFFEE_COMFORT_MIN_M - gap - 1e-9) * COFFEE_COMFORT_PER_M;
    }
    // AI-31 T7 (owner 2026-11-24): an existing layout with a seat 0.25..0.30 m from the table (a generated one never has it) is not
    // rejected but pays 1 point plus 10 per metre under 0.30 m, per seat: 0.289 m = 1.1 points, well inside the ALREADY_GOOD margin.
    if (existing) for (const s of seats) {
      const gap = gapRects(s, T);
      if (gap < SEAT_TABLE_MIN_M - 1e-9) costs.seatTableTight = (costs.seatTableTight ?? 0) + 1 + (SEAT_TABLE_MIN_M - gap) * 10;
    }
    metrics.coffeeGapMinM = gaps.length ? Math.min(...gaps) : 0; metrics.coffeeGapMaxM = gaps.length ? Math.max(...gaps) : 0;
    const axisWeight = F.edgeShift && freeD < 3 && groupD / freeD > 0.8 ? 0.25 : 1;
    costs.axis = axisWeight * W.axis * 5 * Math.max(0, Math.abs(T.u) - 0.05);
    // ---- rug: the best of the two turns; front legs of every seat, whole table, never more than RUG_PAST_GROUP_M past the group on a side
    if (ctx.rug) {
      let best = Infinity, bestTurn: 0 | 1 = 0, bestRule = 0;
      let bestShift: Rect | undefined;
      const groupH = maxV - minV;
      // Hard: never larger than the group footprint + 2 x RUG_PAST_GROUP_M, never on a seat body beyond its front legs.
      // Per side: the rug may stick out of the seats-and-table bounding box by at most RUG_PAST_GROUP_M (never a rug that overhangs one side).
      const overhangOf = (rect: Rect) => Math.max(minU - (rect.u - rect.hu), rect.u + rect.hu - maxU, minV - (rect.v - rect.hv), rect.v + rect.hv - maxV);
      const oversizedOf = (rect: Rect) => rect.hu * 2 > groupW + RUG_MAX_EXTRA_M + 1e-6 || rect.hv * 2 > groupH + RUG_MAX_EXTRA_M + 1e-6;
      const violatesOf = (rect: Rect) => oversizedOf(rect) || overhangOf(rect) > RUG_PAST_GROUP_M + 1e-6 || seats.some((s) => rugDepthOnSeat(rect, s) > RUG_ON_SEAT_M + 1e-6);
      const softCost = (rect: Rect) => {
        let cost = 0;
        for (const s of seats) for (const arm of [-0.35, 0.35]) {
          const s0 = arm * s.w, along = s.d / 2 - 0.1;
          if (!inRect(rect, s.u + s.fu * along - s.fv * s0, s.v + s.fv * along + s.fu * s0)) cost += 0.35;
        }
        if (![[-1, -1], [-1, 1], [1, -1], [1, 1]].every(([a, b]) => inRect(rect, T.u + a! * T.hu, T.v + b! * T.hv))) cost += 2;
        return cost;
      };
      // Generation, second pass: when no turn fits centred on the table, the rug may slide along the focal axis (0.05 m grid within
      // RUG_SOFT_SEARCH_M, never sideways off the TV axis) to the pose within the limits with the fewest uncovered front legs / table corners,
      // ties to the pose nearest the table centre (RUG_PAST_GROUP_M change 2026-11-30: a 2.44 x 1.53 m rug under a 1.99 m sofa overhung the
      // coffee table front by 2.5 cm when centred, yet fits 5 cm toward the sofa). A group that fits centred is unchanged.
      for (const shift of existing ? [false] : [false, true]) {
        if (shift && best < Infinity) break;
        for (const turn of (existing ? [g.rugTurn] : [0, 1]) as (0 | 1)[]) {
          // Judge saved geometry as-is; only generation may move/rotate the rug.
          let rect = existing && g.existingRug ? g.existingRug : rugRect(ctx, T, turn);
          if (shift) {
            const steps = Math.round(RUG_SOFT_SEARCH_M / RUG_GRID_M);
            let pick: { rect: Rect; cost: number; pull: number } | undefined;
            for (let kv = -steps; kv <= steps; kv++) {
              const r: Rect = { ...rect, v: rect.v + kv * RUG_GRID_M };
              if (violatesOf(r)) continue;
              const cost = softCost(r), pull = Math.abs(kv);
              if (!pick || cost < pick.cost - 1e-9 || (cost <= pick.cost + 1e-9 && pull < pick.pull - 1e-9)) pick = { rect: r, cost, pull };
            }
            if (!pick) continue;
            rect = pick.rect;
          }
          const violates = violatesOf(rect);
          // Generation never keeps a rug past the limits; existing layouts receive a soft cost and a specific gate signal.
          if (violates && !existing) continue;
          const bodyWithoutFrontLegs = seats.some((s) => rugDepthOnSeat(rect, s) > 1e-6 && ![-0.35, 0.35].every((arm) => {
            const side = arm * s.w, along = s.d / 2 - 0.1;
            return inRect(rect, s.u + s.fu * along - s.fv * side, s.v + s.fv * along + s.fu * side);
          }));
          const gateDefect = oversizedOf(rect) || bodyWithoutFrontLegs;
          const rule = existing && gateDefect ? RUG_RULE : 0;
          const rug = (violates || (existing && gateDefect) ? RUG_RULE : 0) + softCost(rect);
          if (rug < best - 1e-9) { best = rug; bestTurn = turn; bestRule = rule; bestShift = shift ? rect : undefined; }
        }
      }
      if (best === Infinity) {
        if (existing || !ctx.rugSoft) return 'rugOversizeOrOnSeat';
        const soft = softTableRug(ctx, seats, T, { minU, maxU, minV, maxV });
        costs.rug = soft.cost; costs.rugRule = RUG_RULE; g.rugTurn = soft.turn; g.rugRect = soft.rect;
      } else { costs.rug = best - bestRule; costs.rugRule = bestRule; g.rugTurn = bestTurn; g.rugRect = bestShift; }
    }
  }
  // AI-31 C2a: a rug without a coffee table (flag-gated; absent = the rug is not part of the group, as before).
  else if (ctx.rug && ctx.options.designRules?.rugNoTable) {
    costs.rug = scoreNoTableRug(ctx, F, g, existing, { minU, maxU, minV, maxV });
  }
  // ---- balance about the focal axis (visual weight = area * (0.6 + H/2))
  const wTotal = seats.reduce((s, r) => s + r.weight, 0) + (T ? T.hu * T.hv * 4 : 0), wU = seats.reduce((s, r) => s + r.weight * r.u, 0) + (T ? T.hu * T.hv * 4 * T.u : 0);
  // In a shallow end-shifted group, balance around the group centre rather than requiring the TV to bisect it.
  const balanceAxis = F.edgeShift && freeD < 3 && groupD / freeD > 0.8 ? centre[0] : 0;
  costs.balance = 2 * Math.max(0, Math.abs(wU / (wTotal || 1) - balanceAxis) - 0.1);
  // ---- float-vs-wall
  let placement = 0;
  const backGaps: number[] = [];
  for (const s of seats) {
    const back: Vec2 = [-s.fu * dirW[0] - s.fv * nrm[0], -s.fu * dirW[1] - s.fv * nrm[1]];
    const gap = rayDistance(ctx.polygon, world(s.u - s.fu * s.hu, s.v - s.fv * s.hv), back);
    backGaps.push(gap);
    if (s.sofa) placement += gap <= DS.wall.sofaAgainstMaxM ? 0 : gap < DS.wall.sofaFloatMinM ? 2.5 : ctx.minDim >= 3.6 ? 0 : 1.5;
    else if (ctx.minDim < 3 && gap > DS.wall.sofaAgainstMaxM) placement += 0.5;
  }
  metrics.seatBackGapMinM = Math.min(...backGaps);
  costs.placement = placement;
  // ---- design review (a)/(b): seat sides (arms; not the back, not the front) keep 0.30 m to a wall (option-gated, no key without it)
  if (ctx.options.designRules?.seatEndClear) {
    let clear = 0, sideMin = Infinity;
    for (const s of seats) for (const sign of [-1, 1]) {
      const lu = -s.fv * sign, lv = s.fu * sign, half = s.fu !== 0 ? s.hv : s.hu, depth = s.fu !== 0 ? s.hu : s.hv;
      const out: Vec2 = [lu * dirW[0] + lv * nrm[0], lu * dirW[1] + lv * nrm[1]];
      // From 5 cm inside the side edge (a flush seat would start on the wall), at the front, middle and back of the side.
      const d = Math.min(...[-1, 0, 1].map((k) => rayDistance(ctx.polygon, world(s.u + lu * (half - 0.05) + s.fu * k * (depth - 0.02), s.v + lv * (half - 0.05) + s.fv * k * (depth - 0.02)), out) - 0.05));
      sideMin = Math.min(sideMin, d);
      clear += Math.max(0, SEAT_END_CLEAR_M - d) * SEAT_END_CLEAR_PER_M;
    }
    costs.seatEndClear = clear; metrics.seatSideGapMinM = sideMin;
  }
  // ---- design review (a): a generated TV unit centred on its wall rather than at a 0.3 / 0.7 spot
  if (ctx.options.designRules?.centreTvWall && F.sideSpot !== undefined) costs.tvWallCentre = TV_WALL_CENTRE_PER_M * F.sideSpot;
  // ---- focal wall: glare on a window wall; an entrance on the focal wall
  const opens = ctx.input.room.openings.filter((o) => o.wallIndex === F.wall.index);
  costs.focalWall = F.isTv ? (opens.some((o) => o.type === 'WINDOW') ? 1.5 : 0) + (opens.some((o) => o.type === 'DOOR') ? 0.8 : 0) : 0;
  // ---- AI-31 T4 (flag-gated, no key without it): reflection of window light off the screen toward the main seat's eyes
  if (ctx.glareWindows && F.isTv && F.diag) {
    const glare = screenGlare({
      screenCentre: world(0, F.front), wallNormal: nrm, wallDir: dirW, halfWidth: F.diag * DS.tvViewing.distanceInDiagonals.widthPerDiagonal / 2,
      eye: world(ms.u + ms.fu * ms.d / 2, ms.v + ms.fv * ms.d / 2),
      windows: ctx.glareWindows.filter((w) => w.wallIndex !== F.wall.index),
    });
    costs.tvGlare = GLARE_COST_PER_FRACTION * glare.hitFraction;
    metrics.tvGlareFraction = glare.hitFraction;
  }
  // ---- formation taste: the seat that faces the focal wall, plus archetype/hint nudges
  const far = seats.find((s) => s.fv < 0);
  costs.formation = (far && far.id !== ctx.preferredFar?.id ? 0.5 : 0) + (g.archetype === 'facing' ? 0.1 : 0) + (ctx.options.hint && ctx.options.hint !== g.archetype ? 0.05 : 0);
  if (ctx.lone) {
    const lone = scoreLone(ctx, F, g, existing);
    if (typeof lone === 'string') return lone;
    // No TV, no partner seat, no table: nothing is measured against the bare-wall focal (keys kept at 0 for a stable trace shape).
    for (const key of ['tvDistance', 'tvAngle', 'facing', 'deadFloor', 'centring', 'balance', 'placement', 'formation', 'focalWall']) costs[key] = 0;
    Object.assign(costs, lone.costs);
    Object.assign(metrics, lone.metrics);
  }
  return { costs, metrics };
}

/** Lone sofa terms (header). The seat is the only member; `F` only supplies the frame (u along the wall it faces, 0 = wall centre). */
function scoreLone(ctx: Ctx, F: Focal, g: Geom, existing: boolean): Scored | string {
  const s = g.seats[0]!;
  const dirW = F.wall.dir, nrm = F.wall.inwardNormal;
  const toWorld = (lu: number, lv: number): Vec2 => [lu * dirW[0] + lv * nrm[0], lu * dirW[1] + lv * nrm[1]];
  const local = (along: number, side: number): Vec2 => at(F.wall, F.u0 + s.u + s.fu * along - s.fv * side, s.v + s.fv * along + s.fu * side);
  const fwd = toWorld(s.fu, s.fv), back: Vec2 = [-fwd[0], -fwd[1]];
  const sides = [-1, 0, 1].map((k) => k * (s.w / 2 - 0.1));
  // Rays start 1 cm inside the footprint so a flush edge does not start on the wall itself.
  const backGap = Math.max(...sides.map((k) => rayDistance(ctx.polygon, local(-s.d / 2 + 0.01, k), back) - 0.01));
  const frontFree = Math.min(...sides.map((k) => rayDistance(ctx.polygon, local(s.d / 2 - 0.01, k), fwd) - 0.01));
  const member = ctx.seats[0]!;
  const shape = ctx.shapeOf(pose(member, at(F.wall, F.u0 + s.u, s.v), s.rot));
  const dining = ctx.fixed.filter((i) => i.anchor === 'FLOOR' && !i.parentItemId && DINING_SLUGS.includes(itemDims(i, ctx.input.products)?.categorySlug ?? ''));
  const zone = dining.length ? Math.min(...dining.map((i) => polygonGap(shape, ctx.shapeOf(i)))) : Infinity;
  if (!existing) {
    if (backGap > LONE_BACK_MAX_M + 1e-6) return 'loneOffWall';
    if (frontFree < LONE_FRONT_MIN_M - 1e-6) return 'loneFacesWall';
    if (zone < LONE_ZONE_CLEAR_M - 1e-6) return 'loneZoneClear';
  }
  return {
    costs: {
      loneWall: backGap > LONE_BACK_MAX_M + 1e-6 ? LONE_RULE + 2 * Math.min(backGap, 2) : 0,
      loneFront: frontFree < LONE_FRONT_MIN_M - 1e-6 ? LONE_RULE + 2 * (LONE_FRONT_MIN_M - frontFree) : 0,
      zoneClear: zone < LONE_ZONE_CLEAR_M - 1e-6 ? LONE_RULE + 5 * (LONE_ZONE_CLEAR_M - zone) : 0,
      loneCentre: LONE_CENTRE_PER_M * Math.abs(s.u),
    },
    metrics: { loneSeat: 1, seatBackGapM: backGap, seatFrontFreeM: frontFree, ...(Number.isFinite(zone) ? { diningGapM: zone } : {}) },
  };
}

/** Materialise one group in world space (focal items, seats, table, rug). */
function materialise(ctx: Ctx, F: Focal, g: Geom): PlacedItem[] {
  const items = [...F.items];
  const w = (r: Rect) => at(F.wall, F.u0 + r.u, r.v);
  for (const s of g.seats) items.push(pose(ctx.seats.find((m) => m.id === s.id)!, w(s), s.rot));
  if (g.table && ctx.table) {
    items.push(pose(ctx.table, w(g.table), F.angle + (g.table.turn ? Math.PI / 2 : 0)));
    if (ctx.rug) items.push(pose(ctx.rug, w(g.rugRect ?? g.table), F.angle + (g.rugTurn ? Math.PI / 2 : 0)));
  } else if (g.noTableRug && ctx.rug) {
    items.push(pose(ctx.rug, w(g.noTableRug.rect), F.angle + (g.noTableRug.turn ? Math.PI / 2 : 0)));
  }
  return items;
}

const SHIFTS = [0, -0.6, 0.6];
const GAPS: (number | 'wall')[] = [0.35, 0.7, 1.2, 'wall'];
const WALL_AIR = 0.08;

interface Param { fi: number; mi: number; turn: 0 | 1; slide: number; shift: number }

/** The candidate family. `visit` gets every geometrically plausible group; a string result counts a rejection. */
function enumerate(ctx: Ctx, visit: (F: Focal, g: Geom, param: Param) => void, skip: (reason: string) => void = () => undefined, only: (F: Focal) => boolean = () => true): void {
  if (ctx.lone) { enumerateLone(ctx, visit, only); return; }
  const forms = formations(ctx.seats);
  const gaps = ctx.table && ctx.options.compactCoffeeGapM !== undefined ? [ctx.options.compactCoffeeGapM, ...GAPS.slice(1)] : GAPS;
  // Design review (d): the far seat and side sofas are also tried at the comfortable 0.42 m (armchairs keep the plain list: bounded enumeration).
  const comfort = ctx.table && coffeeComfortOn(ctx) ? [gaps[0]!, COFFEE_COMFORT_GAP_M, ...gaps.slice(1)] : gaps;
  const gapsOf = (member: Member) => SOFA_SLUGS.includes(member.dims.categorySlug ?? '') ? comfort : gaps;
  const tw = ctx.table?.dims.width ?? 0.9, td = ctx.table?.dims.depth ?? 0.5;
  const dir = (F: Focal): Vec2 => F.wall.dir;
  ctx.focals.forEach((F, fi) => only(F) && forms.forEach((form, mi) => {
    const nrm = F.wall.inwardNormal, d = dir(F);
    const roomDepth = rayDistance(ctx.polygon, at(F.wall, F.u0, 0.01), nrm);
    for (const turn of ctx.table ? [0, 1] as const : [0] as const) {
      const hx = (turn ? td : tw) / 2, hz = (turn ? tw : td) / 2;
      for (let slide = F.front + 0.35 + hz; slide + hz <= roomDepth; slide += 0.25) for (const shift of SHIFTS) {
        const t = at(F.wall, F.u0 + shift, slide);
        const L = rayDistance(ctx.polygon, t, [-d[0], -d[1]]), R = rayDistance(ctx.polygon, t, d), D = rayDistance(ctx.polygon, t, nrm);
        const table: TableRect | undefined = ctx.table ? { u: shift, v: slide, hu: hx, hv: hz, turn } : undefined;
        for (const far of form.far ? gapsOf(form.far) : [0]) {
          let farSeat: SeatRect | undefined;
          if (form.far) {
            const dp = form.far.dims.depth;
            const v = far === 'wall' ? slide + D - WALL_AIR - dp / 2 : slide + hz + far + dp / 2;
            farSeat = seatRect(form.far, shift, v, [0, -1], F.angle + Math.PI);
            if (farSeat.u - farSeat.hu < shift - L + 0.02 || farSeat.u + farSeat.hu > shift + R - 0.02 || v + dp / 2 > slide + D - 0.02) { skip('outsideRoom'); continue; }
          }
          // Side seats: one per side, each at a gap from the table or with its back 8 cm off the side wall.
          const sideOptions = (member: Member | undefined, sign: -1 | 1): (SeatRect | null)[] => {
            if (!member) return [null];
            return gapsOf(member).flatMap((gap) => {
              const dp = member.dims.depth;
              const u = gap === 'wall' ? (sign < 0 ? shift - L + WALL_AIR + dp / 2 : shift + R - WALL_AIR - dp / 2) : shift + sign * (hx + gap + dp / 2);
              const probe = seatRect(member, u, slide, [-sign, 0], sign < 0 ? Math.atan2(d[0], d[1]) : Math.atan2(-d[0], -d[1]));
              // Keep a side seat on the table line unless it would clip the far seat; then push it toward the focal wall.
              if (farSeat && overlapRect(probe, farSeat, 0.05)) probe.v = farSeat.v - farSeat.hv - 0.05 - probe.hv;
              if (u - probe.hu < shift - L + 0.02 || u + probe.hu > shift + R - 0.02) { skip('outsideRoom'); return []; }
              return [probe];
            });
          };
          const lefts = sideOptions(form.left, -1), rights = sideOptions(form.right, 1);
          for (const left of lefts) for (const right of rights) {
            const seats = [farSeat, left, right].filter((x): x is SeatRect => !!x);
            visit(F, { seats, table, rugTurn: 0, archetype: form.archetype }, { fi, mi, turn, slide, shift });
          }
        }
      }
    }
  }));
}

/** Lone sofa (header): F is the wall the sofa faces; its back stands LONE_WALL_AIR_M off the opposite wall, stepped along it from the centre. */
function enumerateLone(ctx: Ctx, visit: (F: Focal, g: Geom, param: Param) => void, only: (F: Focal) => boolean): void {
  const seat = ctx.seats[0]!, w = seat.dims.width, dp = seat.dims.depth;
  ctx.focals.forEach((F, fi) => {
    if (!only(F)) return;
    const reach = (F.wall.length - w) / 2;
    const steps = Math.floor((reach + 1e-9) / LONE_STEP_M);
    for (let k = -steps; k <= steps; k++) {
      const u = k * LONE_STEP_M;
      const depth = rayDistance(ctx.polygon, at(F.wall, F.u0 + u, 0.01), F.wall.inwardNormal) + 0.01;
      if (!Number.isFinite(depth)) continue;
      const v = depth - LONE_WALL_AIR_M - dp / 2;
      visit(F, { seats: [seatRect(seat, u, v, [0, -1], F.angle + Math.PI)], rugTurn: 0, archetype: 'single' }, { fi, mi: 0, turn: 0, slide: v, shift: u });
    }
  });
}

/**
 * Same layout: every item of `a` is within `tolerance` / 15 deg of its twin in `b`. Equal lengths need the same ids. With different lengths only the ids
 * present in both are compared (AI-31 C2a: a candidate that carries the no-table rug merges with its rug-less near-twin).
 */
const similarItems = (a: PlacedItem[], b: PlacedItem[], symmetric: (id: string) => boolean, tolerance = 0.3) => a.every((x) => {
  const y = b.find((i) => i.id === x.id);
  if (!y) return a.length !== b.length;
  const turn = Math.abs(wrap(x.rotationY - y.rotationY));
  return Math.hypot(x.position.x - y.position.x, x.position.z - y.position.z) <= tolerance + 1e-6
    && (turn <= 15 * Math.PI / 180 + 1e-6 || (symmetric(x.id) && Math.abs(turn - Math.PI) <= 15 * Math.PI / 180 + 1e-6));
});

/** Soft, world-space terms that need the materialised items: entrance door, door swing and window light. */
function worldCosts(ctx: Ctx, items: PlacedItem[]): Record<string, number> {
  const input = ctx.input, scene = [...ctx.fixed, ...items];
  let doorBack = 0, window = 0;
  const entries = input.room.openings.filter((o) => o.type === 'DOOR');
  for (const seat of items.filter((i) => SEAT_SLUGS.includes(input.products.get(i.productId)?.categorySlug ?? ''))) {
    for (const door of entries) {
      const wall = ctx.walls[door.wallIndex];
      if (!wall) continue;
      const p = at(wall, door.offset + door.width / 2, 0), dx = p[0] - seat.position.x, dz = p[1] - seat.position.z, dist = Math.hypot(dx, dz);
      const back: Vec2 = [-Math.sin(seat.rotationY), -Math.cos(seat.rotationY)];
      if (dist < 1.5 && dist > 1e-6 && (dx * back[0] + dz * back[1]) / dist > 0.7) doorBack += 1;
    }
  }
  const solids = scene.filter((i) => ctx.isSolid(i));
  if (solids.some((item) => ctx.doorArcs.some((arc) => convexPolygonsOverlap(ctx.shapeOf(item), arc)))) doorBack += 4;
  for (const opening of input.room.openings.filter((o) => o.type === 'WINDOW')) {
    const wall = ctx.walls[opening.wallIndex];
    if (!wall) continue;
    const zone = (depth: number, extra: number) => {
      const point = at(wall, opening.offset + opening.width / 2, depth / 2);
      return footprintCorners({ cx: point[0], cz: point[1], width: opening.width + extra, depth, rotationY: angleOf(wall.inwardNormal) });
    };
    // Rulebook 2.3: keep the opening zone (width + 15 cm each side, 30 cm deep) free; tall items never stand in front of a window;
    // low items and a sofa no taller than sill + 5 cm may. The validator owns the hard rules, these are soft points only.
    const access = zone(0.3, 0.3), light = zone(0.9, 0.3);
    for (const item of solids) {
      const dims = input.products.get(item.productId)!, shape = ctx.shapeOf(item);
      if (convexPolygonsOverlap(shape, access)) {
        window += dims.height >= 1.4 ? 4 : SEAT_SLUGS.includes(dims.categorySlug ?? '') && dims.height <= opening.sillHeight + 0.05 ? 0.3
          : dims.height > opening.sillHeight - 0.1 ? 1.5 : 0;
      } else if (dims.height >= 1.4 && convexPolygonsOverlap(shape, light)) window += 3;
    }
  }
  return { doorBack, window, windowBlock: windowBlockCost(ctx, items) };
}

/** Window-front share a seat/table may cover before it is a clear defect (AI-29 step 2 r2, owner feedback on b-narrow). */
export const WINDOW_BLOCK_FREE_SHARE = 0.15;
const WINDOW_BLOCK_DEPTH_M = 0.5, WINDOW_BLOCK_MARGIN_M = 0.1, WINDOW_BLOCK_CELLS = 24;

/**
 * Window front kept open: share of each window's width (+0.1 m margin each side, 0.5 m deep from the wall) that the moving items
 * cover. Items lower than the sill (minus 10 cm) are fine. Zero when clear; up to 1 point while the covered share stays within 15%;
 * 3 points plus up to 3 more (share 15% -> 100%) beyond that. Soft: a room where every candidate blocks only ranks them.
 */
export function windowBlockCost(ctx: Pick<Ctx, 'input' | 'walls' | 'isSolid' | 'shapeOf'>, items: PlacedItem[]): number {
  let total = 0;
  for (const opening of ctx.input.room.openings.filter((o) => o.type === 'WINDOW')) {
    const wall = ctx.walls[opening.wallIndex];
    if (!wall) continue;
    const blockers = items.filter((i) => ctx.isSolid(i) && (ctx.input.products.get(i.productId)?.height ?? 0) > opening.sillHeight - 0.1);
    if (!blockers.length) continue;
    const shapes = blockers.map((i) => ctx.shapeOf(i));
    const span = opening.width + 2 * WINDOW_BLOCK_MARGIN_M, cell = span / WINDOW_BLOCK_CELLS;
    let covered = 0;
    for (let k = 0; k < WINDOW_BLOCK_CELLS; k++) {
      const point = at(wall, opening.offset - WINDOW_BLOCK_MARGIN_M + (k + 0.5) * cell, WINDOW_BLOCK_DEPTH_M / 2);
      const box = footprintCorners({ cx: point[0], cz: point[1], width: cell, depth: WINDOW_BLOCK_DEPTH_M, rotationY: angleOf(wall.inwardNormal) });
      if (shapes.some((shape) => convexPolygonsOverlap(shape, box))) covered++;
    }
    const share = Math.min(1, covered * cell / opening.width);
    total += share <= 0 ? 0 : share <= WINDOW_BLOCK_FREE_SHARE ? share / WINDOW_BLOCK_FREE_SHARE : 3 + 3 * (share - WINDOW_BLOCK_FREE_SHARE) / (1 - WINDOW_BLOCK_FREE_SHARE);
  }
  return total;
}

/** Side tables: 5 cm from a seat arm; try both arms. `null` when one cannot be placed. */
function withSideTables(ctx: Ctx, items: PlacedItem[]): PlacedItem[] | null {
  const seatItems = items.filter((i) => SEAT_SLUGS.includes(ctx.input.products.get(i.productId)?.categorySlug ?? ''));
  for (const side of ctx.sides) {
    let chosen: PlacedItem | undefined;
    for (const seat of seatItems) for (const sign of [-1, 1]) {
      if (chosen) continue;
      const d = ctx.input.products.get(seat.productId)!, angle = seat.rotationY;
      const offset = (d.width + side.dims.width) / 2 + 0.05;
      const candidate = pose(side, [seat.position.x + sign * Math.cos(angle) * offset, seat.position.z - sign * Math.sin(angle) * offset], angle);
      if (ctx.fits([...items, candidate])) chosen = candidate;
    }
    if (!chosen) return null;
    items = [...items, chosen];
  }
  return items;
}

interface Pooled { score: number; tie: number; F: Focal; g: Geom; scored: Scored; param: Param }

/** Screen centre (unit front, on the focal axis) in world space: the point `toFocal` measures against. */
const screenPoint = (F: Focal): Vec2 => at(F.wall, F.u0, F.front);
/** View error (deg) of a placed seat toward the screen centre: the angle between its facing and the direction to the screen. */
function viewErrDeg(F: Focal, item: PlacedItem): number {
  const p = screenPoint(F), dx = p[0] - item.position.x, dz = p[1] - item.position.z, len = Math.hypot(dx, dz) || 1;
  return Math.acos(Math.max(-1, Math.min(1, (Math.sin(item.rotationY) * dx + Math.cos(item.rotationY) * dz) / len))) * 180 / Math.PI;
}
const isArmchair = (ctx: Pick<Ctx, 'input'>, item: PlacedItem) => ['koltuk', 'berjer'].includes(ctx.input.products.get(item.productId)?.categorySlug ?? '');
/** Design review (c): applies to a TV focal of a tv-intent group, only with `designRules.aimArmchairs`. */
const aimOn = (ctx: Ctx, F: Focal) => !!ctx.options.designRules?.aimArmchairs && F.isTv && ctx.intent === 'tv';
/** `armchairView` of placed items: 0.03 per degree of each armchair's view error between 20 and 60 deg. */
function armchairViewCost(ctx: Ctx, F: Focal, items: readonly PlacedItem[]): number {
  return items.filter((i) => isArmchair(ctx, i)).reduce((sum, i) => sum + SEAT_VIEW_COST_PER_DEG * Math.max(0, Math.min(viewErrDeg(F, i), SEAT_VIEW_CAP_DEG) - ARMCHAIR_VIEW_FREE_DEG), 0);
}

/**
 * Design review (c): the same candidate with every armchair whose view error exceeds 20 deg turned about its own centre toward the screen
 * (to 20 deg residual, at most 35 deg; when that does not fit, 5 deg less, down to 10 deg). A turn must keep the group inside the room and
 * free of overlaps (`fits`) and keep 0.30 m between the armchair and the coffee table. `null` when no armchair turns.
 */
function aimArmchairs(ctx: Ctx, F: Focal, items: PlacedItem[]): PlacedItem[] | null {
  let out = items, turned = false;
  const tableItem = ctx.table ? items.find((i) => i.id === ctx.table!.id) : undefined;
  const deg = Math.PI / 180;
  for (const seat of items.filter((i) => isArmchair(ctx, i))) {
    const err = viewErrDeg(F, seat);
    if (err <= ARMCHAIR_VIEW_FREE_DEG + 1e-6) continue;
    const p = screenPoint(F), toward = wrap(Math.atan2(p[0] - seat.position.x, p[1] - seat.position.z) - seat.rotationY);
    for (let turn = Math.min(ARMCHAIR_TURN_MAX_DEG, err - ARMCHAIR_VIEW_FREE_DEG); turn >= ARMCHAIR_TURN_MIN_DEG - 1e-6; turn -= ARMCHAIR_TURN_STEP_DEG) {
      let next: PlacedItem = { ...seat, rotationY: seat.rotationY + Math.sign(toward) * turn * deg };
      // A turned back corner swings toward the wall behind: keep it 8 cm (or the seat's old clearance, if less) off, moving the seat forward.
      const need = Math.min(WALL_AIR, wallClearance(ctx, ctx.shapeOf(seat))) - wallClearance(ctx, ctx.shapeOf(next));
      if (need > 1e-6) next = { ...next, position: { ...next.position, x: next.position.x + Math.sin(seat.rotationY) * (need + 0.01), z: next.position.z + Math.cos(seat.rotationY) * (need + 0.01) } };
      const trial = out.map((i) => i.id === seat.id ? next : i);
      if (!ctx.fits(trial)) continue;
      if (tableItem && polygonGap(ctx.shapeOf(next), ctx.shapeOf(tableItem)) < SEAT_TABLE_MIN_M - 1e-6) continue;
      out = trial; turned = true;
      break;
    }
  }
  return turned ? out : null;
}
/** Smallest distance from a footprint's corners to the room boundary (m). */
function wallClearance(ctx: Pick<Ctx, 'polygon'>, shape: Vec2[]): number {
  let best = Infinity;
  for (const p of shape) for (let i = 0; i < ctx.polygon.length; i++) {
    const s0 = ctx.polygon[i]!, s1 = ctx.polygon[(i + 1) % ctx.polygon.length]!, ex = s1[0] - s0[0], ez = s1[1] - s0[1], len2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - s0[0]) * ex + (p[1] - s0[1]) * ez) / len2));
    best = Math.min(best, Math.hypot(p[0] - s0[0] - t * ex, p[1] - s0[1] - t * ez));
  }
  return best;
}
/** Smallest distance between two convex polygons that do not overlap (vertex-to-edge both ways); 0 when they overlap. */
function polygonGap(a: Vec2[], b: Vec2[]): number {
  if (convexPolygonsOverlap(a, b)) return 0;
  const pointSeg = (p: Vec2, s0: Vec2, s1: Vec2) => {
    const ex = s1[0] - s0[0], ez = s1[1] - s0[1], len2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - s0[0]) * ex + (p[1] - s0[1]) * ez) / len2));
    return Math.hypot(p[0] - s0[0] - t * ex, p[1] - s0[1] - t * ez);
  };
  let best = Infinity;
  for (const [P, Q] of [[a, b], [b, a]] as const) for (const p of P) for (let i = 0; i < Q.length; i++) best = Math.min(best, pointSeg(p, Q[i]!, Q[(i + 1) % Q.length]!));
  return best;
}

/** Points an EXISTING layout pays (`sightLine`) when a fixed dining table or chair stands in a seat's line of sight to the TV (generation rejects it). */
export const SIGHT_LINE_RULE = 3;
/** Segment p-q meets the convex polygon `poly` (inside or crossing an edge). */
function segmentHitsConvex(p: Vec2, q: Vec2, poly: Vec2[]): boolean {
  const sign = signedArea(poly) >= 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  const d: Vec2 = [q[0] - p[0], q[1] - p[1]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    // Inward normal of edge a-b; p + t d is inside the half-plane where n . (x - a) >= 0.
    const n: Vec2 = [-(b[1] - a[1]) * sign, (b[0] - a[0]) * sign];
    const num = n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]), den = n[0] * d[0] + n[1] * d[1];
    if (Math.abs(den) < 1e-12) { if (num < 0) return false; continue; }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}
/**
 * Capture 013a8fe84f86bf93: a fixed dining table or chair (floor, not a child) crosses the line from a seat's front-edge centre to the TV
 * screen centre. Only for a TV focal; the dining group of a mixed room is fixed while the living group is planned.
 */
const fixedDiningShapes = (ctx: Ctx) => ctx.fixed
  .filter((i) => i.anchor === 'FLOOR' && !i.parentItemId && DINING_SLUGS.includes(itemDims(i, ctx.input.products)?.categorySlug ?? '')).map(ctx.shapeOf);
function diningBlocksView(ctx: Ctx, F: Focal, items: readonly PlacedItem[]): boolean {
  if (!F.isTv || !ctx.options.diningZone) return false;
  const shapes = fixedDiningShapes(ctx);
  if (!shapes.length) return false;
  const screen = screenPoint(F);
  return items.filter((i) => ctx.seats.some((m) => m.id === i.id)).some((seat) => {
    const d = itemDims(seat, ctx.input.products)!, rot = seat.rotationY;
    const front: Vec2 = [seat.position.x + Math.sin(rot) * d.depth / 2, seat.position.z + Math.cos(rot) * d.depth / 2];
    return shapes.some((shape) => segmentHitsConvex(front, screen, shape));
  });
}
/** Smallest floor gap (m) between the solid floor members of a group (not the rug, not a child) and a fixed dining table or chair. */
function diningGap(ctx: Ctx, items: readonly PlacedItem[]): number {
  const shapes = fixedDiningShapes(ctx);
  if (!shapes.length) return Infinity;
  return Math.min(Infinity, ...items.filter((i) => ctx.isSolid(i) && !i.parentItemId).map(ctx.shapeOf).flatMap((a) => shapes.map((b) => polygonGap(a, b))));
}

/** A staged candidate; `plain` is the unturned twin of a candidate with turned armchairs (design review (c)). */
type StagedCandidate = SeatingCandidate & { plain?: PlacedItem[] };

/** Full generation: reasons and rejection counts included, so an empty result is always explained. */
export function seatingArchetypesWithReasons(input: LayoutInput, options: SeatingOptions = {}): SeatingGeneration {
  const prepared = prepare(input, options);
  const rejected: Record<string, number> = {};
  const count = (reason: string) => { rejected[reason] = (rejected[reason] ?? 0) + 1; };
  if (!prepared.ctx) return { candidates: [], reasons: prepared.reasons, rejected, proposals: 0 };
  const ctx = prepared.ctx;
  let proposals = 0;
  const limit = options.limit ?? 16;
  const keep = Math.max(1200, 40 * limit);
  const symmetric = (id: string) => [ctx.table?.id, ctx.rug?.id].includes(id);
  const cellCaches = ctx.grids.map(() => new Map<Vec2[], Int32Array>());
  const pass = (current: boolean): SeatingCandidate[] => {
    let pool: Pooled[] = [];
    const trim = () => { pool.sort((a, b) => a.score - b.score); pool = pool.slice(0, keep); };
    enumerate(ctx, (F, g, param) => {
      const scored = scoreGroup(ctx, F, g);
      if (typeof scored === 'string') { count(scored); return; }
      proposals++;
      const score = Object.values(scored.costs).reduce((a, b) => a + b, 0);
      pool.push({ score, tie: F.preference, F, g, scored, param });
      if (pool.length > 5 * keep) trim();
    }, count, (F) => F.current === current);
    trim();
    // Stage B: world geometry, fixed obstacles, soft door/window terms. Then the real walkway raster and the real validator.
    const staged: StagedCandidate[] = [];
    for (const entry of pool) {
      let grown = materialise(ctx, entry.F, entry.g);
      // AI-31 C2a: a candidate is never lost for the no-table rug; if the group does not fit with it, the same candidate stands without it.
      if (entry.g.noTableRug && !ctx.fits(grown)) grown = grown.filter((i) => i.id !== ctx.rug!.id);
      if (!ctx.fits(grown)) { count('outsideOrBlocked'); continue; }
      if (ctx.options.diningZone && diningGap(ctx, grown) < ctx.options.diningZone.clearanceM - 1e-6) { count('diningZoneClear'); continue; }
      if (diningBlocksView(ctx, entry.F, grown)) { count('diningInSightLine'); continue; }
      const items = withSideTables(ctx, grown);
      if (!items) { count('sideTable'); continue; }
      if (options.candidateAllowed && !options.candidateAllowed(items)) { count('kitchenWorkZone'); continue; }
      if (items.some((item) => Math.abs(Math.sin(placedItemRotationY(item, input.room.floorPolygon) * 2)) > 1e-6)) { count('notQuarterTurn'); continue; }
      const stage = (variant: PlacedItem[], extra: Record<string, number>, plain?: PlacedItem[]) => {
        const costs = { ...entry.scored.costs, ...extra, ...worldCosts(ctx, variant), path: 0 };
        const candidate: StagedCandidate = { archetype: entry.g.archetype, items: variant, focal: entry.F.point, wallIndex: entry.F.wall.index, walkwayWidthM: 0, costs,
          score: Object.values(costs).reduce((a, b) => a + b, 0), movementTie: entry.tie, metrics: entry.scored.metrics, ...(current ? {} : { moved: true }) };
        if (plain) candidate.plain = plain;
        staged.push(candidate);
      };
      if (!aimOn(ctx, entry.F)) { stage(items, {}); continue; }
      stage(items, { armchairView: armchairViewCost(ctx, entry.F, items) });
      // Design review (c): the turned twin re-prices the armchairs' view (`seatView` per seat as in scoreGroup, `armchairView`).
      const turned = aimArmchairs(ctx, entry.F, items);
      if (turned) {
        const before = items.filter((i) => isArmchair(ctx, i)), after = turned.filter((i) => isArmchair(ctx, i));
        const seatView = (entry.scored.costs.seatView ?? 0) + INTENT_WEIGHTS.tv.tv * (after.reduce((a, i) => a + seatViewCost(viewErrDeg(entry.F, i)), 0) - before.reduce((a, i) => a + seatViewCost(viewErrDeg(entry.F, i)), 0));
        stage(turned, { ...(entry.scored.costs.seatView !== undefined ? { seatView } : {}), armchairView: armchairViewCost(ctx, entry.F, turned) }, items);
      }
    }
    staged.sort((a, b) => a.score - b.score || (a.movementTie ?? 0) - (b.movementTie ?? 0) || b.items.length - a.items.length);
    const accepted: SeatingCandidate[] = [];
    let validations = 0;
    for (const candidate of staged) {
      if (accepted.length === limit || validations > 12 * limit) break;
      if (accepted.some((a) => a.wallIndex === candidate.wallIndex && similarItems(a.items, candidate.items, symmetric, DISTINCT_M))) continue;
      validations++;
      const width = pathWidth(ctx, candidate.items, cellCaches);
      if (width === undefined) { count('walkway'); continue; }
      // Design review (c): a turned armchair never narrows the walkway of the same candidate unturned.
      if (candidate.plain) {
        const plainWidth = pathWidth(ctx, candidate.plain, cellCaches);
        if (plainWidth !== undefined && width < plainWidth - 1e-9) { count('aimNarrowsWalkway'); continue; }
      }
      const path = (DS.circulation.walkwayM.generous - width) * 10;
      const { plain: _plain, ...kept } = candidate;
      const scored: SeatingCandidate = { ...kept, walkwayWidthM: width, costs: { ...candidate.costs, path }, score: candidate.score + path };
      const scene = { ...input.scene, items: [...ctx.fixed, ...candidate.items] };
      if (!validateScene(input.room, scene, input.products, { skipWalkway: true }).ok) { count('validateScene'); continue; }
      accepted.push(scored);
    }
    return accepted.sort((a, b) => a.score - b.score || (a.movementTie ?? 0) - (b.movementTie ?? 0) || b.items.length - a.items.length);
  };
  // AI-31 T6: with the option, a candidate that moves the TV wall pays `tvWallChange` (forced or glare-driven alike).
  const glareOn = !!ctx.glareWindows;
  const charge = (c: SeatingCandidate): SeatingCandidate => glareOn
    ? { ...c, costs: { ...c.costs, tvWallChange: TV_WALL_CHANGE_COST }, score: c.score + TV_WALL_CHANGE_COST } : c;
  // `metrics.tvWallMoved` marks ONLY a glare-driven move (the current wall was feasible but glared); a forced move (no feasible candidate on
  // the current wall) stays a TV_WALL_MOVED fallback for the planner.
  const markGlare = (c: SeatingCandidate): SeatingCandidate => ({ ...c, metrics: { ...c.metrics, tvWallMoved: 1 } });
  const hasOtherWall = ctx.focals.some((F) => !F.current);
  // Oversized table rug (capture 013a8fe84f86bf93): a wall where every proposal died on the rug alone is tried once more with the rug
  // soft (`Ctx.rugSoft`); a wall with any strict candidate is unchanged.
  const run = (current: boolean): SeatingCandidate[] => {
    const before = rejected.rugOversizeOrOnSeat ?? 0;
    const strict = pass(current);
    if (strict.length || !ctx.table || !ctx.rug || (rejected.rugOversizeOrOnSeat ?? 0) === before) return strict;
    ctx.rugSoft = true;
    try { return pass(current); } finally { ctx.rugSoft = false; }
  };
  let accepted = run(true);
  if (!accepted.length && hasOtherWall) accepted = run(false).map(charge);
  else if (glareOn && hasOtherWall && (accepted[0]?.metrics?.tvGlareFraction ?? 0) >= GLARE_MOVE_THRESHOLD - 1e-9) {
    accepted = [...accepted, ...pass(false).map(charge).map(markGlare)]
      .sort((a, b) => a.score - b.score || (a.movementTie ?? 0) - (b.movementTie ?? 0) || b.items.length - a.items.length).slice(0, limit);
  }
  const moved = !!accepted[0]?.moved;
  if (!accepted.length) return { candidates: [], reasons: ['NO_FEASIBLE_CANDIDATE'], rejected, proposals };
  const m = accepted[0]!.metrics ?? {};
  // A lone sofa against a wall is not a stretched group: the free floor beside it is the room, not a second zone.
  const second = !ctx.lone && Math.max(m.unusedWidthM ?? 0, m.unusedDepthM ?? 0) > SECOND_ZONE_UNUSED_M;
  return { candidates: accepted, reasons: [...(moved ? ['TV_WALL_MOVED' as const] : []), ...(second ? ['NEEDS_SECOND_ZONE' as const] : [])], rejected, proposals };
}
/** One whole conversation diameter (3.6 m) plus a 0.9 m path fits in the unused width or depth beside/behind the group. */
export const SECOND_ZONE_UNUSED_M = 4.5;
/** Two candidates count as the same layout when every item is within this distance and 15 deg (the family test uses 0.3 m). */
const DISTINCT_M = 0.6;

export function pathWidth(ctx: Pick<Ctx, 'input' | 'stationary' | 'isSolid' | 'shapeOf' | 'widths' | 'grids'>, items: PlacedItem[], caches: Map<Vec2[], Int32Array>[]): number | undefined {
  const obstacles = [...ctx.stationary, ...items.filter(ctx.isSolid).map(ctx.shapeOf)];
  return ctx.widths.find((_, i) => {
    const grid = ctx.grids[i]!, mask = grid.freeMask(), cache = caches[i]!;
    for (const obstacle of obstacles) {
      let cells = cache.get(obstacle);
      if (!cells) { cells = grid.obstacleCells(obstacle); cache.set(obstacle, cells); }
      for (const cell of cells) mask[cell] = 0;
    }
    return grid.unreachable(mask).length === 0 && entranceReachesInterior(ctx.input, mask, ctx.widths[i]!);
  });
}

/** Pure, bounded enumeration of the best 16 distinct candidates. Never edits input, resizes SKUs or calls the general solver. */
export function seatingArchetypes(input: LayoutInput, options: SeatingOptions = {}): SeatingCandidate[] {
  return seatingArchetypesWithReasons(input, options).candidates;
}

/** True when some member of the candidate family places every moving item within 0.3 m / 15 deg of `items` (rug and table modulo a half turn). */
export function seatingFamilyContains(input: LayoutInput, items: PlacedItem[], options: SeatingOptions = {}): boolean {
  const prepared = prepare(input, options);
  if (!prepared.ctx) return false;
  const ctx = prepared.ctx;
  const focalFor = new Map<Focal, Geom | null>();
  for (const F of ctx.focals) {
    const focalItems = F.items.map((f) => items.find((i) => i.id === f.id));
    if (focalItems.some((f) => !f)) { focalFor.set(F, null); continue; }
    if (!similarItems(F.items, focalItems as PlacedItem[], () => false)) { focalFor.set(F, null); continue; }
    focalFor.set(F, geomOfItems(ctx, F, items));
  }
  let found = false;
  enumerate(ctx, (F, g) => {
    const target = focalFor.get(F);
    if (found || !target) return;
    if (target.seats.some((t) => {
      const s = g.seats.find((x) => x.id === t.id);
      return !s || s.fu !== t.fu || s.fv !== t.fv || Math.hypot(s.u - t.u, s.v - t.v) > 0.3 + 1e-6;
    })) return;
    if (g.table && target.table && (g.table.turn !== target.table.turn || Math.hypot(g.table.u - target.table.u, g.table.v - target.table.v) > 0.3 + 1e-6)) return;
    found = true;
  });
  return found;
}

/** Score an arbitrary layout (the owner variant) with the same cost, path raster and validator; reports its rank among `candidates`. */
export function evaluateSeatingLayout(input: LayoutInput, items: PlacedItem[], options: SeatingOptions = {}, candidates?: SeatingCandidate[]): SeatingLayoutEvaluation | null {
  // The focal (a movable TV unit) is read from the layout being judged, so a TV that stands off the centre keeps its own spot.
  const byId = new Map(items.map((i) => [i.id, i]));
  const judged: LayoutInput = { ...input, scene: { ...input.scene, items: input.scene.items.map((i) => byId.get(i.id) ?? i) } };
  const prepared = prepare(judged, options);
  if (!prepared.ctx) return null;
  const ctx = prepared.ctx;
  // AI-31 C2a gate parity: an existing no-table rug is charged only when the best generated candidate carries one (a kept input would not keep it otherwise).
  let generated = candidates;
  if (ctx.options.designRules?.rugNoTable && ctx.rug && !ctx.table) {
    generated ??= seatingArchetypesWithReasons(input, options).candidates;
    ctx.chargeNoTableRug = !!generated[0]?.items.some((i) => i.id === ctx.rug!.id);
  }
  let best: { F: Focal; g: Geom; scored: Scored } | undefined;
  for (const F of ctx.focals) {
    const focalItems = F.items.map((f) => items.find((i) => i.id === f.id));
    if (focalItems.some((f) => !f) || !similarItems(F.items, focalItems as PlacedItem[], () => false)) continue;
    const g = geomOfItems(ctx, F, items);
    if (!g) continue;
    // Lone sofa: judge it in the frame of the wall it faces (as generated), so `loneCentre` measures along the wall behind it.
    if (ctx.lone && g.seats[0]!.fv >= 0) continue;
    const scored = scoreGroup(ctx, F, g, true);
    if (typeof scored === 'string') continue;
    best = { F, g, scored };
    break;
  }
  if (!best) return null;
  const moving = items.filter((i) => ctx.input.requests.some((r) => r.itemId === i.id));
  const world = worldCosts(ctx, moving);
  const width = pathWidth(ctx, moving, ctx.grids.map(() => new Map()));
  const path = width === undefined ? 9 : (DS.circulation.walkwayM.generous - width) * 10;
  const costs: Record<string, number> = { ...best.scored.costs, ...(aimOn(ctx, best.F) ? { armchairView: armchairViewCost(ctx, best.F, moving) } : {}), ...world, path,
    // Capture 013a8fe84f86bf93: generation never sees the TV past a dining table or chair; a judged layout pays for it (key only when charged).
    ...(diningBlocksView(ctx, best.F, moving) ? { sightLine: SIGHT_LINE_RULE } : {}) };
  const metrics = { ...best.scored.metrics };
  // AI-31 T6 gate parity: the TV unit of the judged layout left the wall the input had it on, so it pays what the generator charges.
  if (ctx.glareWindows && best.F.isTv) {
    const home = prepare(input, options).ctx?.focals.filter((F) => F.isTv && F.current);
    if (home?.length && !home.some((F) => F.wall.index === best!.F.wall.index)) {
      costs.tvWallChange = TV_WALL_CHANGE_COST;
      metrics.tvWallMoved = 1;
    }
  }
  const score = Object.values(costs).reduce((a, b) => a + b, 0);
  const scene = { ...input.scene, items: [...ctx.fixed, ...moving] };
  const list = generated ?? seatingArchetypesWithReasons(input, options).candidates;
  const better = list.filter((c) => c.score < score - 1e-9).length;
  return {
    valid: width !== undefined && (options.candidateAllowed?.(moving) ?? true) && validateScene(input.room, scene, input.products, { skipWalkway: true }).ok,
    score, costs, metrics, archetype: best.g.archetype, walkwayWidthM: width ?? 0,
    rank: better < list.length ? better + 1 : null, distinctCandidates: list.length,
  };
}


/**
 * First `n` candidates that differ from every one already shown: a candidate is skipped when it has the same archetype and TV wall,
 * its cost differs by at most 0.3 points, and either every item is within 0.5 m or its table (group centre) moves less than 0.5 m
 * (mirror and slide variants only count when the cost differs or the group really moves). Fewer than `n` is fine.
 */
export function diverseCandidates(candidates: SeatingCandidate[], n: number): SeatingCandidate[] {
  const centre = (c: SeatingCandidate): Vec2 => {
    const anchor = c.items.find((i) => i.id === 'coffee' || (i.anchor === 'FLOOR' && c.metrics?.coffeeGapMaxM === undefined)) ?? c.items.find((i) => i.anchor === 'FLOOR')!;
    return [anchor.position.x, anchor.position.z];
  };
  const shown: SeatingCandidate[] = [];
  for (const c of candidates) {
    if (shown.length === n) break;
    const same = shown.some((o) => {
      if (o.archetype !== c.archetype || o.wallIndex !== c.wallIndex || Math.abs(o.score - c.score) > 0.3) return false;
      const allNear = c.items.every((i) => { const j = o.items.find((x) => x.id === i.id); return !!j && Math.hypot(i.position.x - j.position.x, i.position.z - j.position.z) <= 0.5; });
      const a = centre(o), b = centre(c);
      return allNear || Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;
    });
    if (!same) shown.push(c);
  }
  return shown;
}
