import {
  type CurtainRail,
  type CurtainRailMount,
  type RoomDocument,
  type RoomOpening,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt, ceilingFrameOpenPolygon } from './ceilingAreas';
import { WINDOW_SILL_INWARD_REACH } from './geometry';
import { type WallSegment, wallsOf } from './polygon';

/**
 * 54-C: how far in front of the wall face a curtain rail's rod runs. A curtain hangs centred on
 * it, so with this clearance its back stays in front of a window's frame (6 cm) and sill
 * (`WINDOW_SILL_INWARD_REACH`, 12 cm) instead of passing through the glass.
 */
export const CURTAIN_RAIL_STANDOFF = WINDOW_SILL_INWARD_REACH + 0.1;
/** How far a rail added over a window reaches past it on each side, and above its head. */
export const CURTAIN_RAIL_OVERHANG = 0.15;
/** A wall rail stays this far below the local ceiling, so the rod and its brackets fit. */
export const RAIL_CEILING_CLEARANCE = 0.05;
/** 57-D: a ceiling korniş's rod (the track the curtain hooks run in) sits this far under the ceiling. */
export const ROD_DROP = 0.04;
/** 57-D: the lowest a wall rail goes when no window is under it. */
export const RAIL_MIN_HEIGHT = 0.5;

type RailRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame' | 'openings'>;

/** 57-D: what holds a rail; designs saved before 57-D have none and are wall rails. */
export function railMount(rail: Pick<CurtainRail, 'mount'>): CurtainRailMount {
  return rail.mount ?? 'WALL';
}

/** Where along [0, 1] the segment p0→p1 crosses the segment a→b, if it does. */
function crossing(p0: Vec2, p1: Vec2, a: Vec2, b: Vec2): number | null {
  const rx = p1[0] - p0[0];
  const rz = p1[1] - p0[1];
  const sx = b[0] - a[0];
  const sz = b[1] - a[1];
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const qx = a[0] - p0[0];
  const qz = a[1] - p0[1];
  const t = (qx * sz - qz * sx) / denom;
  const u = (qx * rz - qz * rx) / denom;
  return t >= 0 && t <= 1 && u >= -1e-9 && u <= 1 + 1e-9 ? t : null;
}

/**
 * 57-D: the lowest local ceiling over a rail's rod line (at the rail standoff in front of its
 * wall), counting dropped ceiling areas and the whole-room ceiling frame. The local ceiling is
 * constant between area and frame edges, so sampling the ends, the midpoint and just either side
 * of every edge the rod crosses finds the exact minimum.
 */
export function railLocalCeiling(rail: Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'>, room: RailRoom): number {
  const wall = wallsOf(room.floorPolygon)[rail.wallIndex];
  if (!wall) return room.ceilingHeight;
  const at = (a: number): Vec2 => [
    wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * CURTAIN_RAIL_STANDOFF,
    wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * CURTAIN_RAIL_STANDOFF,
  ];
  const p0 = at(rail.offset);
  const p1 = at(rail.offset + rail.length);
  const edges: [Vec2, Vec2][] = [];
  for (const area of room.ceilingAreas ?? []) {
    const c: Vec2[] = [
      [area.x, area.z],
      [area.x + area.width, area.z],
      [area.x + area.width, area.z + area.depth],
      [area.x, area.z + area.depth],
    ];
    for (let i = 0; i < 4; i++) edges.push([c[i]!, c[(i + 1) % 4]!]);
  }
  const open = room.ceilingFrame ? ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame) : null;
  if (open) for (let i = 0; i < open.length; i++) edges.push([open[i]!, open[(i + 1) % open.length]!]);
  const ts = [0, 0.5, 1];
  const eps = Math.min(0.25, 1e-4 / Math.max(rail.length, 1e-6));
  for (const [a, b] of edges) {
    const t = crossing(p0, p1, a, b);
    if (t !== null) ts.push(Math.max(0, t - eps), Math.min(1, t + eps));
  }
  let lowest = Infinity;
  for (const t of ts) {
    const x = p0[0] + (p1[0] - p0[0]) * t;
    const z = p0[1] + (p1[1] - p0[1]) * t;
    lowest = Math.min(lowest, ceilingElevationAt(room, x, z));
  }
  return lowest;
}

/**
 * CV2-16g1b-3: whether an outer-wall opening can carry a curtain rail: a window always, and a door (a glazed balcony door or any
 * other outer-wall door; interior-wall openings are not in `room.openings` and are never offered one). A plain OPENING never.
 * One place for the rule, so G1b-1 adds its SURFACE exclusion here and every caller follows.
 * TODO(CV2-16g1b G1b-1a-i): a door whose fitted product has `slideMode === 'SURFACE'` (a barn leaf slides in front of the wall where
 * the rail would hang) must return false; `product` is the hook for it. `slide_mode` does not exist yet, so every door qualifies.
 */
export function openingTakesCurtainRail(
  opening: Pick<RoomOpening, 'type'>,
  product?: { slideMode?: string | null } | null,
): boolean {
  void product;
  return opening.type === 'WINDOW' || opening.type === 'DOOR';
}

type SpanOpening = Pick<RoomOpening, 'wallIndex' | 'offset' | 'width'>;
type RailSpan = Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'>;

const overlapOf = (o: Pick<RoomOpening, 'offset' | 'width'>, r: Pick<CurtainRail, 'offset' | 'length'>): number =>
  Math.min(o.offset + o.width, r.offset + r.length) - Math.max(o.offset, r.offset);
/** Whether the opening's centre lies within the rail: the test for a DOOR to own (or be under) a rail. */
const centreInRail = (o: Pick<RoomOpening, 'offset' | 'width'>, r: Pick<CurtainRail, 'offset' | 'length'>): boolean => {
  const c = o.offset + o.width / 2;
  return c >= r.offset - 1e-6 && c <= r.offset + r.length + 1e-6;
};

/**
 * CV2-16g1b-3: the window or outer-wall door a rail belongs to, or null with none (an orphan, or a free-standing rail).
 * A WINDOW owns a rail it overlaps (the longest overlap, ties to the earlier: the rule rails always had); a DOOR owns one only when its
 * centre lies within the rail, so a door standing near a window's overhang never takes the window's rail. With both, the window wins
 * when its own centre is on the rail, else the door.
 */
export function openingOfRail(rail: RailSpan, openings: readonly RoomOpening[]): RoomOpening | null {
  let window: RoomOpening | null = null;
  let windowOverlap = 1e-6;
  let door: RoomOpening | null = null;
  let doorOverlap = 1e-6;
  for (const o of openings) {
    if (o.wallIndex !== rail.wallIndex) continue;
    const overlap = overlapOf(o, rail);
    if (o.type === 'WINDOW' && overlap > windowOverlap) {
      windowOverlap = overlap;
      window = o;
    } else if (o.type === 'DOOR' && openingTakesCurtainRail(o) && overlap > doorOverlap && centreInRail(o, rail)) {
      doorOverlap = overlap;
      door = o;
    }
  }
  return window && door ? (centreInRail(window, rail) ? window : door) : (window ?? door);
}

/**
 * 57-D: the top of the highest window under a rail's span on its wall, or null with none. CV2-16g1b-3: the head of a DOOR counts only
 * when the rail is over that door (it owns the rail, or the rail's centre lies within its span), so a rod never runs through the head
 * of the door it hangs over while a window rail beside a door stays exactly as it always was.
 */
export function openingHeadUnder(rail: RailSpan, room: RailRoom): number | null {
  let head: number | null = null;
  let owner: RoomOpening | null | undefined;
  for (const o of room.openings) {
    if (o.wallIndex !== rail.wallIndex) continue;
    if (o.type === 'WINDOW') {
      if (o.offset >= rail.offset + rail.length || o.offset + o.width <= rail.offset) continue;
    } else if (o.type === 'DOOR' && openingTakesCurtainRail(o)) {
      if (o.offset >= rail.offset + rail.length || o.offset + o.width <= rail.offset) continue;
      const railCentre = rail.offset + rail.length / 2;
      const under = railCentre >= o.offset - 1e-6 && railCentre <= o.offset + o.width + 1e-6;
      if (!under && (owner === undefined ? (owner = openingOfRail(rail, room.openings)) : owner)?.id !== o.id) continue;
    } else continue;
    head = Math.max(head ?? 0, o.sillHeight + o.height);
  }
  return head;
}

/**
 * 57-D: where a rail's rod really is. A ceiling korniş hangs `ROD_DROP` under the lowest local
 * ceiling along it, whatever height is stored. A wall rail keeps its stored height, but never
 * lower than the head of a window under it (0.5 m with none) and never closer than
 * `RAIL_CEILING_CLEARANCE` to the local ceiling; the ceiling wins.
 */
export function railHeight(rail: CurtainRail, room: RailRoom): number {
  const ceiling = railLocalCeiling(rail, room);
  if (railMount(rail) === 'CEILING') return Math.max(0.01, ceiling - ROD_DROP);
  const floor = openingHeadUnder(rail, room) ?? RAIL_MIN_HEIGHT;
  return Math.max(0.01, Math.min(ceiling - RAIL_CEILING_CLEARANCE, Math.max(floor, rail.height)));
}

/**
 * A rail for a window or an outer-wall door: a bit wider than it (opening plus `CURTAIN_RAIL_OVERHANG` each side) and, for a window on a
 * wall, a bit above its head, kept on its wall. A DOOR's wall rail starts at the room's ceiling height, which `railHeight` clamps to
 * the local ceiling minus `RAIL_CEILING_CLEARANCE`, so a 250 cm curtain hangs with its top at the rod (head + 0.15 would leave it 15 cm
 * above the rod). `type` is optional: a caller that passes none (the AI code) gets the window rule.
 */
export function railForOpening(
  opening: Pick<RoomOpening, 'wallIndex' | 'offset' | 'width' | 'sillHeight' | 'height'> & { type?: RoomOpening['type'] },
  wall: Pick<WallSegment, 'length'>,
  room: RailRoom,
  id: string,
  mount: CurtainRailMount = 'WALL',
  others: readonly CurtainRail[] = [],
): CurtainRail {
  let start = Math.max(0, opening.offset - CURTAIN_RAIL_OVERHANG);
  let end = Math.min(wall.length, opening.offset + opening.width + CURTAIN_RAIL_OVERHANG);
  // 57-D review: the overhang is trimmed where it would run into a neighbouring window's rail on
  // the same wall (windows closer than twice the overhang), so rails never overlap.
  for (const r of others) {
    if (r.wallIndex !== opening.wallIndex) continue;
    if (r.offset + r.length <= opening.offset + 1e-6) start = Math.max(start, r.offset + r.length);
    else if (r.offset >= opening.offset + opening.width - 1e-6) end = Math.min(end, r.offset);
  }
  if (opening.type === 'DOOR') {
    // A neighbouring rail that reaches into the door's own span (a window less than 0.15 m away) is not run into either: the door's
    // rail starts at its end (or stops at its start). The caller checks the door's centre is still on the rail.
    for (const r of others) {
      if (r.wallIndex !== opening.wallIndex || r.offset + r.length <= start + 1e-6 || r.offset >= end - 1e-6) continue;
      if (r.offset + r.length / 2 < opening.offset + opening.width / 2) start = Math.max(start, r.offset + r.length);
      else end = Math.min(end, r.offset);
    }
  }
  const rail: CurtainRail = {
    id,
    wallIndex: opening.wallIndex,
    offset: start,
    length: Math.max(0.3, end - start),
    height: opening.type === 'DOOR' ? room.ceilingHeight : opening.sillHeight + opening.height + CURTAIN_RAIL_OVERHANG,
    mount,
  };
  return { ...rail, height: railHeight(rail, room) };
}

/** The window alias of `railForOpening`, kept so the AI code (window-only) is untouched. */
export const railForWindow = railForOpening;

/**
 * 57-D: the rail over a window or door (an opening has at most one), if any. A window has the rail it overlaps; CV2-16g1b-3: a DOOR
 * has one only when its centre lies within it. With `siblings` (the room's openings) a rail that belongs to a neighbour of the other
 * type is not this opening's, so a door beside a window never shows, removes or blocks the window's rail, nor the other way round.
 */
export function railOverOpening(
  rails: readonly CurtainRail[] | undefined,
  opening: SpanOpening & { id?: string; type?: RoomOpening['type'] },
  siblings?: readonly RoomOpening[],
): CurtainRail | null {
  return (
    (rails ?? []).find((r) => {
      if (r.wallIndex !== opening.wallIndex) return false;
      if (opening.type === 'DOOR' ? !centreInRail(opening, r) : !(r.offset < opening.offset + opening.width - 1e-6 && r.offset + r.length > opening.offset + 1e-6)) return false;
      if (!siblings) return true;
      const owner = openingOfRail(r, siblings);
      return !owner || owner.id === opening.id || owner.type === (opening.type ?? 'WINDOW');
    }) ?? null
  );
}

/** The window-named alias of `railOverOpening` (a window keeps its overlap rule). */
export const railOverWindow = railOverOpening;

/**
 * 57-D: writes every rail's effective height (`railHeight`) back to `height`, so the stored
 * value always matches what is drawn and a reader that ignores `mount` still sees it there.
 * Returns the same scene object when nothing changes.
 */
export function normaliseCurtainRails<S extends { curtainRails?: CurtainRail[] }>(room: RailRoom, scene: S): S {
  if (!scene.curtainRails?.length) return scene;
  let changed = false;
  const rails = scene.curtainRails.map((r) => {
    const height = railHeight(r, room);
    if (Math.abs(height - r.height) < 1e-9) return r;
    changed = true;
    return { ...r, height };
  });
  return changed ? { ...scene, curtainRails: rails } : scene;
}

/**
 * AI-07 E6c: the part of `rail` that belongs to `opening` (the window plus `CURTAIN_RAIL_OVERHANG` on each side, as
 * `railForWindow` would make it), clamped to the rail. A rail the user lengthened, or one over several windows, therefore
 * gives each window only its own span: curtains of a pair are sized and aligned to it, not to the rail's ends.
 */
export function windowRailSpan(
  rail: Pick<CurtainRail, 'offset' | 'length'>,
  opening: Pick<RoomOpening, 'offset' | 'width'>,
): { start: number; end: number } {
  const start = Math.max(rail.offset, opening.offset - CURTAIN_RAIL_OVERHANG);
  const end = Math.min(rail.offset + rail.length, opening.offset + opening.width + CURTAIN_RAIL_OVERHANG);
  return end > start ? { start, end } : { start: rail.offset, end: rail.offset + rail.length };
}

/** The rail on `wallIndex` that a curtain centred `along` the wall hangs from, if any. */
export function railAt(
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number | undefined,
  along: number,
): CurtainRail | null {
  if (wallIndex === undefined) return null;
  return (
    (rails ?? []).find(
      (r) => r.wallIndex === wallIndex && along >= r.offset - 1e-6 && along <= r.offset + r.length + 1e-6,
    ) ?? null
  );
}

/** The rail on `wallIndex` nearest to `along` (for snapping a dragged curtain), if the wall has any. */
export function nearestRail(
  rails: readonly CurtainRail[] | undefined,
  wallIndex: number | undefined,
  along: number,
): CurtainRail | null {
  let best: CurtainRail | null = null;
  let gap = Infinity;
  for (const r of rails ?? []) {
    if (r.wallIndex !== wallIndex) continue;
    const d = along < r.offset ? r.offset - along : along > r.offset + r.length ? along - r.offset - r.length : 0;
    if (d < gap) {
      gap = d;
      best = r;
    }
  }
  return best;
}

/** 57-D review: whether two rails on the same wall overlap along it (touching ends do not). */
export function railsOverlap(a: CurtainRail, b: CurtainRail): boolean {
  return (
    a.wallIndex === b.wallIndex && a.offset < b.offset + b.length - 1e-6 && b.offset < a.offset + a.length - 1e-6
  );
}

/**
 * 57-D review: where along its wall a curtain `width` wide is centred on `rail` when asked for
 * `along`: within [offset + width/2, offset + length - width/2] so the whole curtain stays on the
 * rail, or the rail's middle when the rail is shorter than the curtain.
 */
export function curtainCentreOnRail(rail: Pick<CurtainRail, 'offset' | 'length'>, along: number, width = 0): number {
  const lo = rail.offset + width / 2;
  const hi = rail.offset + rail.length - width / 2;
  if (lo > hi) return rail.offset + rail.length / 2;
  return Math.max(lo, Math.min(hi, along));
}

/**
 * Where a curtain hangs on `rail`: centred on its rod, at `along` kept so the whole curtain
 * (`width`) stays on the rail (`curtainCentreOnRail`), its top at the rod (`rod`, the rail's
 * effective height from `railHeight`; products are never scaled, so a curtain longer than the rod
 * is high stands on the floor). Returns the world position of the item's origin (bottom centre).
 */
export function curtainOnRail(
  rail: CurtainRail,
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>,
  along: number,
  height: number,
  rod: number = rail.height,
  width = 0,
): { x: number; y: number; z: number; along: number } {
  const a = curtainCentreOnRail(rail, along, width);
  const p: Vec2 = [
    wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * CURTAIN_RAIL_STANDOFF,
    wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * CURTAIN_RAIL_STANDOFF,
  ];
  return { x: p[0], y: Math.max(0, rod - height), z: p[1], along: a };
}
