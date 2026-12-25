import { homeToSpace, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { ceilingAreaOutline, ceilingFrameOpenPolygon } from './ceilingAreas';
import { isDollhouseDrawable, type DollhouseInput } from './homeDollhouse';
import type { HomeStair } from './homeStairs';
import { hasFootprint, levelOutline, lowerMedian, roomInfo, TALL_MARGIN, type RoomInfo } from './homeShell';
import { closeRings, differenceMulti, intersectMulti, normalisePoly, offsetMulti, polyArea, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';
import { ensureCounterClockwise, minAreaRect } from './polygon';
import { stairwellRingsFor, type StairwellSpace } from './roomStairwell';
import { stairwellWarn } from './stairwell';

/**
 * P3-6q S1: the gallery voids of a home, derived from the rooms alone (pure; no stairs, no stored data).
 *
 * A tall room R (its ceiling reaches into the next level) leaves the floor of that level N open above it. `spaceVoids` returns, per
 * (tall room, upper level) with something to show, one `SpaceVoid` in the home frame: the part of R's footprint that lies inside N's
 * closed outline and where N has no floor, plus the parts of N's rooms that R's ceiling reaches over (`cuts`, one per upper room;
 * the room's floor is to be cut there, like a stairwell). Rules (P3-6q §5 as revised by §16):
 * - Candidates: placed, drawable, indoor rooms with a ceiling height on a level that has a level above it (the shell's rule: a level
 *   whose floor is more than 5 cm higher). A STAIR_HALL and the lower room of a STAIR connection are never candidates: their hole is
 *   the stairwell. A room with captured stairs but no connection is still a candidate (`stairRoomEligible` also admits it, so it is
 *   not the right set).
 * - Tallness is tested per upper room at that room's own floor; the free part (under no upper room) at N's floor, which is the shell's
 *   lower median of the level's indoor rooms (stair halls apart).
 * - The footprint is clipped to the outer outline of N's closed outline (`LevelOutline.closed` with its holes filled: a gallery
 *   enclosed by upper rooms is a hole of the outline, a tall wing beside the block is outside it).
 * - Slivers (scan misalignment) are not cut and not a void: see `VOID_THRESHOLDS`.
 * Heights are never corrected: a wrong `ceilingHeight` makes a wrong void (the info codes are the only mitigation).
 *
 * Third-party geometry: `polygon-clipping` (MIT) through `offsetRing`.
 */

/** One upper room's part of a void: the floor of `spaceId` to remove, in the home frame. */
export interface SpaceVoidCut {
  spaceId: string;
  /** Outer rings, CCW, millimetres, home frame. */
  rings: Vec2[][];
  /** m2 of `rings`. */
  area: number;
}

export interface SpaceVoid {
  /** `SPACE:${spaceId}:${levelId}`. */
  id: string;
  /** The UPPER level whose floor has the hole. */
  levelId: string;
  /** The level of the tall room. */
  lowerLevelId: string;
  /** The tall room. */
  spaceId: string;
  /** Home frame, [x, z] metres, CCW, no holes (a polygon with holes comes as hole-free pieces), millimetres, deterministic order. */
  rings: Vec2[][];
  /** Per upper room: the part of its floor that is removed, by space id. */
  cuts: SpaceVoidCut[];
}

export interface VoidInfo {
  code: 'VOID_NEAR_STOREY' | 'VOID_HEIGHT_INCONSISTENT';
  /** The tall room. */
  spaceId: string;
  /** The upper room the info is about; absent for a free part (no upper room over the tall room). */
  upperSpaceId?: string;
  /** NEAR_STOREY: metres the ceiling is over the floor; INCONSISTENT: the share (0..1) of the upper floor a cut would remove. */
  value?: number;
}

/** The bands of the derivation, metres, m2 or share; one comment per band. */
export const VOID_THRESHOLDS = {
  /**
   * The shell's `TALL_MARGIN`: a ceiling this far over the floor above is "barely tall" (info only); under it the room is not tall.
   * A getter: `homeDollhouse` imports this module (S2) and `homeShell` imports `homeDollhouse`, so, depending on which module loads
   * first, the constant may not be initialised yet when this table is built.
   */
  get shellTallMargin(): number {
    return TALL_MARGIN;
  },
  /** A ceiling at least this far over the floor above (per upper room, or at the level's floor for the free part) opens the floor. */
  void: 0.3,
  /** A cut (or a free part) smaller than this (m2) is scan misalignment, not a gallery. */
  cutMinArea: 0.5,
  /** A cut (or a free part) with a short side under this (m; minimum-area rectangle, or an inscribed disc for a free part) is a sliver. */
  cutMinDepth: 0.5,
  /** An upper room that would lose at least this share of its floor is a stack with inconsistent heights, not a gallery: not cut. */
  cutMaxShare: 0.9,
} as const;

/**
 * Parts of a tall room under a lowered ceiling (plain `ceilingAreas` and the whole-room frame without a transition) that stay
 * under the upper floor plus `VOID_THRESHOLDS.void` are taken out of the footprint. Sloped (`transition`) areas and frames are not
 * handled: they count as the full ceiling height (no slope geometry is invented).
 */
export const VOID_LOWERED_CEILING_HANDLED = true;

const EPS = 1e-9;
/** Hole-splitting depth guard (each level removes at least one hole). */
const MAX_SPLIT_DEPTH = 12;

type Ring = Vec2[];
type Box = [number, number, number, number];

const boxOfRing = (r: readonly Vec2[]): Box => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of r) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < z0) z0 = p[1];
    if (p[1] > z1) z1 = p[1];
  }
  return [x0, z0, x1, z1];
};
const boxOfMulti = (mp: MultiPoly2): Box => boxOfRing(mp.flatMap((p) => p[0] ?? []));
const boxesOverlap = (a: Box, b: Box): boolean => a[0] < b[2] + EPS && b[0] < a[2] + EPS && a[1] < b[3] + EPS && b[1] < a[3] + EPS;

const area = (mp: MultiPoly2): number => mp.reduce((s, p) => s + polyArea(p), 0);
const multiOf = (ring: readonly Vec2[]): MultiPoly2 => [[ring.map((p) => [p[0], p[1]] as Vec2)]];
const rectMulti = (x0: number, z0: number, x1: number, z1: number): MultiPoly2 => [[[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]]];

/**
 * Structures thinner than twice this (m, 0.2 mm) are float noise, not geometry: the piece of a void (hairs, cracks, a hole that touches the
 * outline) is opened by it. Far below the millimetre the rings are rounded to.
 */
const NOISE_WIDTH = 1e-4;

/** A piece of a void that polygon-clipping left with a hole or a ring that visits a vertex twice (a spike): the marks of near-coincident edges. */
function hasNoise(mp: MultiPoly2): boolean {
  return mp.some((poly) => {
    if (poly.length > 1) return true;
    const seen = new Set<string>();
    return poly.some((ring) => ring.some((p) => {
      const k = `${Math.round(p[0] / 1e-7)},${Math.round(p[1] / 1e-7)}`;
      if (seen.has(k)) return true;
      seen.add(k);
      return false;
    }));
  });
}

/**
 * The library's own intersection. It was `a - (a - b)` before, which computes the shared edges twice: where an edge of `a` coincides with an
 * edge of `b` only up to float noise (a gallery cut shares the upper room's edges, and every turned home has such noise), the second difference
 * left spikes in the ring, a line out along the edge and back, up to metres long. Review 2: a result can still have a hole that touches the
 * outline or a ring that visits a vertex twice, and the ring count then depended on the frame. Such a result is opened by `NOISE_WIDTH`
 * (eroded and grown back: a crack or hair vanishes, a real shape is restored), the plain result is kept when it has none of those marks.
 */
function intersect(a: MultiPoly2, b: MultiPoly2): MultiPoly2 {
  if (a.length === 0 || b.length === 0) return [];
  const plain = intersectMulti(a, b);
  if (!hasNoise(plain)) return plain;
  try {
    return offsetMulti(offsetMulti(plain, -NOISE_WIDTH), NOISE_WIDTH);
  } catch {
    return plain;
  }
}

/** A polygon with holes as hole-free pieces: a horizontal line through the middle of each hole's box opens it into a notch. */
function holeFree(poly: Poly2, depth = 0): Ring[] {
  const outer = poly[0];
  if (!outer) return [];
  if (poly.length === 1 || depth >= MAX_SPLIT_DEPTH) return [outer];
  const [x0, z0, x1, z1] = boxOfRing(outer);
  const [, hz0, , hz1] = boxOfRing(poly[1]!);
  const zc = (hz0 + hz1) / 2;
  const out: Ring[] = [];
  for (const half of [rectMulti(x0 - 1, z0 - 1, x1 + 1, zc), rectMulti(x0 - 1, zc, x1 + 1, z1 + 1)]) {
    for (const piece of intersect([poly], half)) out.push(...holeFree(piece, depth + 1));
  }
  return out;
}

/**
 * Positions are saved in whole or tenth millimetres, so edges that lie on one line in the home can end up to about a millimetre apart, and the
 * exact result then has a gap or a sliver of that width along them, metres long. Both are taken away by a closing (gaps) and an opening
 * (slivers) by this distance (m): gaps and parts narrower than 2 mm go, every other corner comes back where it was.
 */
const SAVED_STEP = 1e-3;

/** What is thinner than this (m) counts as a sliver: twice `SAVED_STEP`, and the millimetre the rings are rounded to. */
const SLIVER_WIDTH = 3e-3;

/** A closing or an opening by `SAVED_STEP` changes the area by far less than this (m2); one that does not has lost or gained a whole piece. */
const SAVED_STEP_MAX_AREA = 0.1;

/** `changed()` when it is the same shape as `mp` but for hairs; `mp` when it is not, or when it fails. */
function ifSameShape(mp: MultiPoly2, changed: () => MultiPoly2): MultiPoly2 {
  try {
    const next = changed();
    return Math.abs(area(next) - area(mp)) < SAVED_STEP_MAX_AREA ? next : mp;
  } catch {
    return mp;
  }
}

/** The union of the pieces of a void, closed over the gaps between them. */
function unitePieces(parts: readonly MultiPoly2[]): MultiPoly2 {
  const united = unionMulti(parts);
  return ifSameShape(united, () => closeRings(united, SAVED_STEP));
}

/** Whether a ring turns back over (nearly) its own edge: the end of a part thinner than `SLIVER_WIDTH`, whose own short edge is passed over. */
function hasSliver(ring: Ring): boolean {
  const corners = ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return Math.hypot(q[0] - p[0], q[1] - p[1]) > SLIVER_WIDTH;
  });
  const n = corners.length;
  return corners.some((p, i) => {
    const a = corners[(i + n - 1) % n]!, b = corners[(i + 1) % n]!;
    const ux = p[0] - a[0], uz = p[1] - a[1], vx = b[0] - p[0], vz = b[1] - p[1];
    return ux * vx + uz * vz < 0 && Math.abs(ux * vz - uz * vx) < SLIVER_WIDTH * Math.max(Math.hypot(ux, uz), Math.hypot(vx, vz));
  });
}

/** `mp` without its slivers; `mp` itself when it has none. */
const withoutSlivers = (mp: MultiPoly2): MultiPoly2 =>
  mp.some((poly) => poly.some(hasSliver)) ? ifSameShape(mp, () => offsetMulti(offsetMulti(mp, -SAVED_STEP), SAVED_STEP)) : mp;

/** Millimetres; `+ 0` turns -0 into 0. */
const roundMm = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/** A ring rotated to start at its smallest vertex (x, then z); the ring keeps its direction. */
function rotateToStart(ring: Ring): Ring {
  let at = 0;
  ring.forEach((p, i) => {
    const q = ring[at]!;
    if (p[0] < q[0] || (p[0] === q[0] && p[1] < q[1])) at = i;
  });
  return [...ring.slice(at), ...ring.slice(0, at)];
}

const byFirstVertex = (a: Ring, b: Ring): number => a[0]![0] - b[0]![0] || a[0]![1] - b[0]![1] || a.length - b.length;

/** A home-frame multi-polygon as output rings: without slivers, hole-free pieces, millimetres, CCW, deterministic order. */
function ringsOf(mp: MultiPoly2): Ring[] {
  const out: Ring[] = [];
  for (const poly of withoutSlivers(mp)) {
    for (const piece of holeFree(poly)) {
      const rounded = piece.map((p): Vec2 => [roundMm(p[0]), roundMm(p[1])]);
      const clean = normalisePoly([ensureCounterClockwise(rounded)]);
      if (clean[0]) out.push(rotateToStart(clean[0]));
    }
  }
  return out.sort(byFirstVertex);
}
const ringsArea = (rings: readonly Ring[]): number =>
  rings.reduce((s, r) => s + Math.abs(r.reduce((a, p, i) => a + p[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * p[1], 0)) / 2, 0);

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A piece of a cut: the short side of its minimum-area rectangle is at least `cutMinDepth`. */
const deepEnough = (poly: Poly2): boolean => minAreaRect(poly[0]!).width >= VOID_THRESHOLDS.cutMinDepth - EPS;

/** A piece of a free part: big enough, and a disc of half the minimum depth fits in it (a frame of a few centimetres does not). */
function freePieceOk(poly: Poly2): boolean {
  if (polyArea(poly) < VOID_THRESHOLDS.cutMinArea - EPS) return false;
  try {
    return offsetMulti([poly], -VOID_THRESHOLDS.cutMinDepth / 2 + EPS).length > 0;
  } catch {
    return deepEnough(poly);
  }
}

interface LevelData {
  id: string;
  rank: number;
  indoor: RoomInfo[];
  outdoors: RoomInfo[];
  /** The shell's reference floor of the level: the lower median of its indoor rooms' floors, stair halls apart. */
  floorY: number;
  /** The outer outline of the level's closed outline (holes filled). */
  envelope: MultiPoly2;
  envelopeBox: Box;
}

interface Drop {
  /** Absolute y of the lowered ceiling. */
  top: number;
  poly: MultiPoly2;
}

/** The lowered parts of a room's ceiling (home frame) that are flat: dropped areas and the whole-room frame. */
function dropsOf(r: RoomInfo): Drop[] {
  const room = r.space.room;
  const toHome = (ring: readonly Vec2[]): Vec2[] => ring.map((p) => {
    const h = spaceToHome(r.space, 0, [p[0], p[1]]);
    return [h.x, h.z] as Vec2;
  });
  const out: Drop[] = [];
  for (const a of room.ceilingAreas ?? []) {
    if (a.transition) continue;
    const poly = normalisePoly([ensureCounterClockwise(toHome(ceilingAreaOutline(a)))]);
    if (poly.length > 0) out.push({ top: r.y0 + room.ceilingHeight - a.elevation, poly: [poly] });
  }
  const frame = room.ceilingFrame;
  if (frame && !frame.transition) {
    const open = ceilingFrameOpenPolygon(room.floorPolygon, frame);
    const top = r.y0 + room.ceilingHeight - frame.elevation;
    out.push({ top, poly: open ? differenceMulti(multiOf(r.poly), multiOf(toHome(open))) : multiOf(r.poly) });
  }
  return out;
}

/** The union of the `drops` whose ceiling is under `floorY + void` (home frame); empty when none or when the union fails. */
function loweredAt(drops: readonly Drop[], floorY: number): MultiPoly2 {
  const low = drops.filter((d) => d.top - floorY < VOID_THRESHOLDS.void - EPS).map((d) => d.poly);
  if (low.length === 0) return [];
  try {
    return unionMulti(low);
  } catch (e) {
    stairwellWarn('lowered ceiling union failed; the room counts as full height', e);
    return [];
  }
}

/** The levels with a finite elevation in floor order (the order `spaceVoids` and `homeVoids` rank by). */
const sortedLevels = (input: DollhouseInput) =>
  input.levels.filter((l) => Number.isFinite(l.elevation)).sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder);

/**
 * The derived gallery voids of the home and the infos that explain a missing one. Independent of the stairs (it never calls
 * `homeStairs`). Ordered by upper level (floor order), then tall space id. Pure and deterministic: the result does not depend on
 * the order of `input.spaces`.
 */
export function spaceVoids(input: DollhouseInput): { voids: SpaceVoid[]; infos: VoidInfo[] } {
  const spaces = [...input.spaces].sort((a, b) => cmp(a.id, b.id));
  const levelsSorted = sortedLevels(input);

  const data: LevelData[] = [];
  levelsSorted.forEach((level, rank) => {
    const all = spaces
      .filter((s) => s.levelId === level.id && isDollhouseDrawable(s, input.levels))
      .map((s) => roomInfo(s, level.elevation))
      .filter(hasFootprint);
    const indoor = all.filter((r) => !r.outdoor);
    if (indoor.length === 0) return;
    const closed = levelOutline(input, level.id).closed;
    if (closed.length === 0) return;
    const envelope: MultiPoly2 = closed.map((p) => [p[0]!]);
    const reference = indoor.filter((r) => r.space.kind !== 'STAIR_HALL');
    data.push({
      id: level.id,
      rank,
      indoor,
      outdoors: all.filter((r) => r.outdoor),
      floorY: lowerMedian((reference.length > 0 ? reference : indoor).map((r) => r.y0)),
      envelope,
      envelopeBox: boxOfMulti(envelope),
    });
  });

  // The lower end of a STAIR connection has its hole from the stair, not from its height.
  const stairLower = new Set(input.connections.filter((c) => c.kind === 'STAIR').map((c) => c.spaceAId));

  const voids: { rank: number; void: SpaceVoid }[] = [];
  const infos: { rank: number; info: VoidInfo }[] = [];
  for (const lower of data) {
    for (const r of lower.indoor) {
      if (r.space.kind === 'STAIR_HALL' || stairLower.has(r.space.id)) continue;
      const rBox = boxOfRing(r.poly);
      let drops: Drop[] | null = null;
      for (const up of data) {
        if (!(up.floorY > lower.floorY + TALL_MARGIN) || !boxesOverlap(rBox, up.envelopeBox)) continue;
        try {
          drops ??= dropsOf(r);
          const found = voidOn(r, up, rBox, drops);
          if (found.void) voids.push({ rank: up.rank, void: found.void });
          for (const info of found.infos) infos.push({ rank: up.rank, info });
        } catch (e) {
          stairwellWarn(`void of ${r.space.id} on ${up.id} failed; no void`, e);
        }
      }
    }
  }
  return {
    voids: voids.sort((a, b) => a.rank - b.rank || cmp(a.void.spaceId, b.void.spaceId)).map((v) => v.void),
    infos: infos
      .sort((a, b) => a.rank - b.rank || cmp(a.info.spaceId, b.info.spaceId) || cmp(a.info.upperSpaceId ?? '', b.info.upperSpaceId ?? '') || cmp(a.info.code, b.info.code))
      .map((i) => i.info),
  };
}

/** One tall room on one upper level. */
function voidOn(r: RoomInfo, up: LevelData, rBox: Box, drops: readonly Drop[]): { void: SpaceVoid | null; infos: VoidInfo[] } {
  const infos: VoidInfo[] = [];
  const footprint = intersect(multiOf(r.poly), up.envelope);
  if (area(footprint) < 1e-6) return { void: null, infos };

  const t = VOID_THRESHOLDS;
  const over = up.indoor
    .map((u) => ({ u, overlap: boxesOverlap(rBox, boxOfRing(u.poly)) ? intersect(footprint, multiOf(u.poly)) : [] }))
    .filter((o) => area(o.overlap) > 1e-6);
  const cuts: { spaceId: string; multi: MultiPoly2 }[] = [];
  for (const { u, overlap } of over) {
    const d = r.top - u.y0;
    if (d < t.shellTallMargin - EPS) continue;
    if (d < t.void - EPS) {
      infos.push({ code: 'VOID_NEAR_STOREY', spaceId: r.space.id, upperSpaceId: u.space.id, value: round3(d) });
      continue;
    }
    // A lowered ceiling that stays under this room's floor plus the margin does not open it; slivers are scan misalignment.
    const low = loweredAt(drops, u.y0);
    const part = (low.length > 0 ? differenceMulti(overlap, low) : overlap).filter(deepEnough);
    const removed = area(part);
    if (removed < t.cutMinArea - EPS) continue;
    const share = removed / polyArea([u.poly]);
    if (share >= t.cutMaxShare - EPS) {
      infos.push({ code: 'VOID_HEIGHT_INCONSISTENT', spaceId: r.space.id, upperSpaceId: u.space.id, value: round3(share) });
      continue;
    }
    cuts.push({ spaceId: u.space.id, multi: part });
  }

  // The part under no upper room, at the level's own floor. Outdoor spaces are no floor to cut and no void by themselves.
  const dLevel = r.top - up.floorY;
  const tallHere = dLevel >= t.void - EPS;
  const outdoors = up.outdoors.filter((o) => boxesOverlap(rBox, boxOfRing(o.poly))).map((o) => multiOf(o.poly));
  const lowered = tallHere ? loweredAt(drops, up.floorY) : [];
  const free = differenceMulti(footprint, ...over.map((o) => multiOf(o.u.poly)), ...outdoors, lowered).filter(freePieceOk);
  if (free.length > 0 && !tallHere && over.length === 0 && dLevel >= t.shellTallMargin - EPS) {
    infos.push({ code: 'VOID_NEAR_STOREY', spaceId: r.space.id, value: round3(dLevel) });
  }

  const parts: MultiPoly2[] = cuts.map((c) => c.multi);
  if (tallHere && free.length > 0) parts.push(free);
  if (parts.length === 0) return { void: null, infos };
  const rings = ringsOf(unitePieces(parts));
  if (rings.length === 0) return { void: null, infos };
  return {
    void: {
      id: `SPACE:${r.space.id}:${up.id}`,
      levelId: up.id,
      lowerLevelId: r.space.levelId,
      spaceId: r.space.id,
      rings,
      cuts: cuts
        .map((c) => {
          const cutRings = ringsOf(c.multi);
          return { spaceId: c.spaceId, rings: cutRings, area: ringsArea(cutRings) };
        })
        .sort((a, b) => cmp(a.spaceId, b.spaceId)),
    },
    infos,
  };
}

/** What opens a floor: a tall room (`spaceVoids`) or a stair's stairwell (`HomeStair.stairwell`). */
export type HomeVoidCause = { kind: 'SPACE'; spaceId: string } | { kind: 'STAIR'; connectionId: string };

/** P3-6q S2: one opening in the floor of `levelId`, whatever causes it. The list every consumer reads is `homeVoids`. */
export interface HomeVoid {
  /** `SPACE:${spaceId}:${levelId}` (as `SpaceVoid.id`) or `STAIR:${connectionId}:${levelId}`. */
  id: string;
  /** The UPPER level whose floor has the hole. */
  levelId: string;
  lowerLevelId: string;
  cause: HomeVoidCause;
  /** Home frame, [x, z] metres, CCW. A STAIR void holds `HomeStair.stairwell` as it is (not recomputed); a SPACE void the `SpaceVoid.rings`. */
  rings: Vec2[][];
}

/**
 * The merged void list of a home: the space voids of `spaceVoids(input)` (pass a memoised result as `space` to skip the derivation)
 * plus one STAIR void per stair with a layout, params and a stairwell on its upper level. A stair void and a space void that overlap
 * stay two entries; the floor is cut once because `voidRingsFor` hands both to `cutRoomFloor`, which unions its rings.
 * Ordered by upper level (floor order), then SPACE before STAIR, then id.
 */
export function homeVoids(
  input: DollhouseInput,
  stairs: readonly HomeStair[],
  space: { voids: readonly SpaceVoid[]; infos: VoidInfo[] } = spaceVoids(input),
): { voids: HomeVoid[]; infos: VoidInfo[] } {
  const rank = new Map(sortedLevels(input).map((l, i) => [l.id, i]));
  const all: HomeVoid[] = space.voids.map((v) => ({
    id: v.id,
    levelId: v.levelId,
    lowerLevelId: v.lowerLevelId,
    cause: { kind: 'SPACE', spaceId: v.spaceId },
    rings: v.rings,
  }));
  for (const s of stairs) {
    if (!s.layout || !s.params || s.upperLevelId === null || s.lowerLevelId === null || s.stairwell.length === 0) continue;
    all.push({
      id: `STAIR:${s.connectionId}:${s.upperLevelId}`,
      levelId: s.upperLevelId,
      lowerLevelId: s.lowerLevelId,
      cause: { kind: 'STAIR', connectionId: s.connectionId },
      rings: s.stairwell,
    });
  }
  const order = (v: HomeVoid): number => (v.cause.kind === 'SPACE' ? 0 : 1);
  const at = (v: HomeVoid): number => rank.get(v.levelId) ?? Infinity;
  all.sort((a, b) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1) || order(a) - order(b) || cmp(a.id, b.id));
  return { voids: all, infos: [...space.infos] };
}

/** A room as the cuts see it: its frame (`StairwellSpace`) and its id. */
export type VoidRoom = StairwellSpace & { id: string };

/** The space-void cuts of one upper room, in its own frame (`rings` are not clipped to the room: `cutRoomFloor` does that). */
export function spaceCutRingsFor(space: VoidRoom, voids: readonly SpaceVoid[]): Vec2[][] {
  const rings: Vec2[][] = [];
  for (const v of voids) {
    if (v.levelId !== space.levelId) continue;
    for (const c of v.cuts) {
      if (c.spaceId !== space.id) continue;
      for (const ring of c.rings) rings.push(ring.map((p) => homeToSpace(space, p) as Vec2));
    }
  }
  return rings;
}

/**
 * The rings to cut out of one upper room's floor, in the room frame: the stair part is `stairwellRingsFor` itself (measured at the
 * room's own `floorY`, so every stair cut stays byte-identical) followed by this room's space-void cuts. The two may overlap; hand
 * them to `cutRoomFloor` in one call, which unions its rings (one hole, nothing removed twice). With no `voids` the result is exactly
 * `stairwellRingsFor(space, floorY, stairs)`.
 */
export function voidRingsFor(space: VoidRoom, floorY: number, stairs: readonly HomeStair[], voids: readonly SpaceVoid[]): Vec2[][] {
  const stairRings = stairwellRingsFor(space, floorY, stairs);
  return voids.length === 0 ? stairRings : [...stairRings, ...spaceCutRingsFor(space, voids)];
}
