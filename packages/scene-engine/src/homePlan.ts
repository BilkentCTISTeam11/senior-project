import {
  spaceToHome,
  type OpeningKind,
  type OpeningType,
  type RoomOpening,
  type RaisedArea,
  type CeilingArea,
  type CeilingFrame,
  type RoomStructure,
  type RoomZone,
  type StairEvidence,
  type StructureOpening,
  type SwingDirection,
  type Vec2,
} from '@keyif/scene-schema';
import { pointInPolygon, polygonArea, signedArea } from './polygon';
import { NESTED_OVERLAP_SHARE, nestedPairsOfPolygons } from './nestedPairs';
import { interiorWallAxis } from './structureOpenings';
import { structureCorners } from './structures';
import { roomNetArea } from './roomNetArea';
import { homeStairs, planStairsFor, type PlanStair } from './homeStairs';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { spaceVoids, type SpaceVoid } from './homeVoids';
import type { StairScanObject } from './stairFromScan';
import { validateZones, zoneAreas } from './zones';

/**
 * P3-3a home plan geometry (pure). Everything is in the home frame, metres; x maps straight to SVG x and z to SVG y.
 * The input is structural, so API, api-client and mobile shapes all satisfy it without this module importing them.
 */
export interface HomePlanLevel {
  id: string;
  sortOrder: number;
  /** Used for the placed rooms' home-frame height (spaceToHome); kept for 3D, not drawn in the plan. */
  elevation: number;
  /** P3-8c: the level's name, for export labels and room numbers; optional so older callers still satisfy the shape. */
  name?: string;
}
export interface HomePlanRoom {
  id: string;
  name: string;
  floorPolygon: readonly Vec2[];
  openings: readonly RoomOpening[];
  structureOpenings: readonly StructureOpening[];
  structures: readonly RoomStructure[];
  /** P3-3c: used by the dollhouse only, not by the plan. */
  raisedAreas?: readonly RaisedArea[];
  /** P3-6k: RoomPlan saw a stair in this room (a visible captured `structure.stairs` object); derived by the server, absent = no. */
  hasCapturedStairs?: boolean;
  /** P3-6l: the room's scanned stairs boxes (geometry and category only, room frame); absent = none. */
  stairObjects?: readonly StairScanObject[];
  /** P3-8c: metres; the export labels the room's net height with it. Absent = unknown. */
  ceilingHeight?: number;
  /** P3-8c: dropped ceilings and the tray frame, read only for the "below 1.80 m" figure of the area table. */
  ceilingAreas?: readonly CeilingArea[];
  ceilingFrame?: CeilingFrame;
  /** LV-6: the scan evidence of the room's stairs (at most two, `StairEvidence`); absent = none. */
  stairEvidence?: readonly StairEvidence[];
  /** P3-4: the zones of an open-plan room (room frame, metres); absent = none. Invalid sets are ignored, never thrown on. */
  zones?: readonly RoomZone[];
  invalid: boolean;
}
export interface HomePlanSpace {
  id: string;
  levelId: string;
  kind: string;
  roomType: string | null;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  placed: boolean;
  room: HomePlanRoom;
}
export interface HomePlanConnection {
  id: string;
  spaceAId: string;
  spaceBId: string | null;
  openingAId: string | null;
  openingBId: string | null;
  stale: boolean;
  /** P3-6b: 'STAIR' connections are drawn as stairs, never as links. */
  kind?: string;
  /** P3-6b: parsed inside the engine with `StairParamsSchema.safeParse`; invalid params omit the stair. */
  params?: unknown;
}
export interface HomePlanInput {
  levels: readonly HomePlanLevel[];
  spaces: readonly HomePlanSpace[];
  connections: readonly HomePlanConnection[];
}

export interface PlanBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}
/** P3-4: a zone of an open-plan room in the home frame, drawn inside its room; zones need not tile the room. */
export interface PlanZone {
  id: string;
  name: string;
  roomType: string | null;
  /** Home-frame corners: the room-frame polygon through the same transform as the room's own polygon. */
  polygon: Vec2[];
  /** m², the zone's net area (`zoneAreas`): the polygon minus the structure footprints standing in it. */
  area: number;
  /** A point inside the zone's polygon for its label. */
  labelPoint: Vec2;
}
export interface PlanRoom {
  spaceId: string;
  roomId: string;
  name: string;
  kind: string;
  roomType: string | null;
  /** Home-frame corners; for an unplaced room, its own frame moved into the strip. Empty for an invalid room. */
  polygon: Vec2[];
  /** A point inside the polygon for the label; null when there is no polygon. */
  labelPoint: Vec2 | null;
  /** m², the geometric polygon area. Geometry (nested pick, placement) reads this; it is never reduced by walls. */
  area: number;
  /**
   * P3-8c "taramadan net alan", m²: the polygon minus the floor footprints of interior walls (hanging walls excluded: they
   * do not stand on the floor) and columns standing inside it. Equals `area` when the room has none.
   */
  netArea: number;
  invalid: boolean;
  placed: boolean;
  /** Placed rooms only: overlaps another placed room by more than 30 % of the smaller one's area. */
  overlaps: boolean;
  /** P3-4: the room's valid zones in array order (the rest of the room is its own remainder); empty when none or invalid. */
  zones: PlanZone[];
}
/**
 * P3-6q S4: one ring of a gallery void (a tall room's ceiling reaches over this level's floor) on the UPPER level, home frame. A stair
 * opening is not a `PlanVoid`: it stays `PlanStair.stairwell`. Nothing is drawn on the lower level.
 */
export interface PlanVoid {
  /** `${SpaceVoid.id}:${ring index}`: unique per ring. */
  id: string;
  cause: 'SPACE';
  /** The tall room (its space id). */
  spaceId: string;
  /** Home-frame corners, counter-clockwise, no holes (a void with holes comes as several entries). */
  polygon: Vec2[];
  /** A point inside the polygon for its label. */
  labelPoint: Vec2;
}
export interface PlanWall {
  spaceId: string;
  structureId: string;
  a: Vec2;
  b: Vec2;
  thickness: number;
  hanging: boolean;
}
/** P3-8c: a column standing in a placed room (home-frame outline, counter-clockwise). */
export interface PlanColumn {
  spaceId: string;
  structureId: string;
  polygon: Vec2[];
  round: boolean;
}
export interface PlanDoor {
  spaceId: string;
  openingId: string;
  /** P3-8c: the interior wall's structure id for host 'interior'; null for a room wall. */
  structureId: string | null;
  /** 'outer' = room wall (`openings`), 'interior' = interior wall (`structureOpenings`). */
  host: 'outer' | 'interior';
  type: OpeningType;
  kind: OpeningKind | undefined;
  a: Vec2;
  b: Vec2;
  centre: Vec2;
  width: number;
  /** P3-8c: metres, from the room document. */
  height: number;
  /** P3-8c: bottom edge above the floor, metres (0 for doors). */
  sillHeight: number;
  /** P3-8c: seen from inside the room; 'NONE' for windows, openings and unknown. */
  swing: SwingDirection;
  /**
   * P3-8c: unit normal, home frame, on the room side of the opening: into the room for a room wall, the wall's local +Z
   * side for an interior wall (that is the side an INWARD swing opens toward, as in `validateScene`).
   */
  inward: Vec2;
}
export type PlanLink =
  | { id: string; kind: 'link'; a: Vec2; b: Vec2 }
  | { id: string; kind: 'entrance'; point: Vec2 };
export interface HomePlan {
  rooms: PlanRoom[];
  walls: PlanWall[];
  /** P3-8c: columns of the placed rooms of this level (additive). */
  columns: PlanColumn[];
  doors: PlanDoor[];
  links: PlanLink[];
  /** P3-6b: stairs of this level (up on the lower level, down on the upper one; none in between). */
  stairs: PlanStair[];
  /** P3-6q S4: the gallery voids whose floor opening is on this level, one entry per ring (additive; stair openings are in `stairs`). */
  voids: PlanVoid[];
  /** Placed, valid rooms and this level's stair footprints; null when there are none. */
  bounds: PlanBounds | null;
  /** Bounds of the unplaced strip; null when no unplaced room is drawn. */
  stripBounds: PlanBounds | null;
  /** bounds and stripBounds together, for fitting a view; null when both are null. */
  extent: PlanBounds | null;
}

/** Gap between the placed bounds and the strip, and between rooms stacked in it, metres. */
export const STRIP_GAP = 1;
/** Share of the smaller room's area that must overlap for the `overlaps` flag. */
export const OVERLAP_SHARE = NESTED_OVERLAP_SHARE;
const GRID = 32;

function boundsOf(points: readonly Vec2[]): PlanBounds | null {
  if (points.length === 0) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}
function mergeBounds(a: PlanBounds | null, b: PlanBounds | null): PlanBounds | null {
  if (!a || !b) return a ?? b;
  return { minX: Math.min(a.minX, b.minX), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxZ: Math.max(a.maxZ, b.maxZ) };
}

/** Area centroid of a simple polygon; the vertex mean for a degenerate one. */
function areaCentroid(polygon: readonly Vec2[]): Vec2 {
  const a = signedArea(polygon);
  if (Math.abs(a) < 1e-12) {
    const n = polygon.length || 1;
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0, cz = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const cross = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * cross;
    cz += (p[1] + q[1]) * cross;
  });
  return [cx / (6 * a), cz / (6 * a)];
}

/** The centroid when inside; otherwise the grid sample inside the polygon closest to it. */
function labelPointOf(polygon: readonly Vec2[]): Vec2 {
  const c = areaCentroid(polygon);
  if (pointInPolygon(c, polygon)) return c;
  const b = boundsOf(polygon)!;
  let best: Vec2 | null = null;
  let bestD = Infinity;
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const p: Vec2 = [b.minX + ((i + 0.5) / GRID) * (b.maxX - b.minX), b.minZ + ((j + 0.5) / GRID) * (b.maxZ - b.minZ)];
      if (!pointInPolygon(p, polygon)) continue;
      const d = Math.hypot(p[0] - c[0], p[1] - c[1]);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best ?? polygon[0]!;
}

/** The valid zones of a room in the home frame (`move` maps a room-frame point); none for an invalid stored set. */
function planZonesOf(room: HomePlanRoom, move: (p: Vec2) => Vec2): PlanZone[] {
  if (!room.zones || room.zones.length === 0) return [];
  try {
    const checked = validateZones(room.floorPolygon, room.zones);
    if (!checked.ok) return [];
    const { zones: areas } = zoneAreas({ floorPolygon: room.floorPolygon as Vec2[], structures: room.structures as RoomStructure[], zones: checked.zones });
    return checked.zones.map((z, i) => {
      const polygon = z.polygon.map(move);
      return { id: z.id, name: z.name, roomType: z.roomType, polygon, area: areas[i]!.area, labelPoint: labelPointOf(polygon) };
    });
  } catch {
    return [];
  }
}

/** A room is drawable when valid, with >= 3 finite vertices and, if placed, a finite position and rotation. */
const hasPolygon = (s: HomePlanSpace) =>
  !s.room.invalid &&
  s.room.floorPolygon.length >= 3 &&
  s.room.floorPolygon.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) &&
  (!s.placed || (Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.rotationY)));

export interface HomePlanOptions {
  /** `spaceVoids(...).voids` of the home, to skip the derivation (memoised by the caller); `[]` switches the voids off. */
  voids?: readonly SpaceVoid[];
}

/** Ceiling height given to a space that has none (or a non-positive one): it still counts as a floor, but its ceiling can never open a void. */
const NO_CEILING_HEIGHT = 0.01;

/**
 * The input of the void derivation (`spaceVoids` needs a `DollhouseInput`: every space with a ceiling height). A space without a usable
 * ceiling height keeps a placeholder instead of being dropped: as a tall room it makes no void (its ceiling is under every floor), as an
 * upper room it is still a floor that a tall room below can be cut out of, and is not mistaken for a gap.
 */
export function homeVoidInput(input: HomePlanInput): DollhouseInput {
  return {
    ...input,
    spaces: input.spaces.map((s): DollhouseSpace => {
      const h = s.room.ceilingHeight;
      return typeof h === 'number' && Number.isFinite(h) && h > 0 ? (s as DollhouseSpace) : { ...s, room: { ...s.room, ceilingHeight: NO_CEILING_HEIGHT } };
    }),
  };
}

/** The gallery voids of the home (`[]` when the derivation throws); one call per home, not per level. */
export function homeSpaceVoids(input: HomePlanInput): SpaceVoid[] {
  try {
    return spaceVoids(homeVoidInput(input)).voids;
  } catch {
    return [];
  }
}

/**
 * The plan of one level. Rooms of other levels, and links not wholly on this level, are left out.
 *
 * Unplaced rooms (`placed: false`) keep their own room frame and are laid out in a strip to the right of the placed
 * bounds: strip x starts STRIP_GAP (1 m) right of `bounds.maxX` (at x = 0 when nothing is placed), rooms are stacked
 * top to bottom in input order with STRIP_GAP between them, each moved so its bounding box starts at the strip x and
 * the running z. They are not part of `bounds` (see `stripBounds` / `extent`) and carry no walls, doors or links.
 */
export function homePlan(input: HomePlanInput, levelId: string, options: HomePlanOptions = {}): HomePlan {
  const level = input.levels.find((l) => l.id === levelId);
  const levelElevation = level?.elevation ?? 0;
  const spaces = input.spaces.filter((s) => s.levelId === levelId);

  // Placed, valid rooms in the home frame.
  const toHome = (s: HomePlanSpace, local: Vec2): Vec2 => {
    const p = spaceToHome(s, levelElevation, local);
    return [p.x, p.z];
  };
  const placedPolys = new Map<string, Vec2[]>();
  for (const s of spaces) {
    if (s.placed && hasPolygon(s)) placedPolys.set(s.id, s.room.floorPolygon.map((p) => toHome(s, p)));
  }
  const stairs = planStairsFor(homeStairs(input), levelId);
  // P3-2m: a garden does not set the plan extent (a long yard would shrink the house on the sheet); it is drawn where it lies. Only when it is the sole
  // placed space does it give the bounds, so the plan still has a frame.
  const framePolys = [...placedPolys].filter(([id]) => spaces.find((s) => s.id === id)?.roomType !== 'GARDEN').map(([, poly]) => poly);
  const bounds = boundsOf([...(framePolys.length > 0 || stairs.length > 0 ? framePolys : [...placedPolys.values()]), ...stairs.map((s) => s.footprint)].flat());

  // Overlap flags between placed rooms.
  const overlaps = new Set<string>();
  const spaceLevel = new Map(spaces.map((s) => [s.id, s.levelId]));
  for (const pair of nestedPairsOfPolygons([...placedPolys].map(([id, poly]) => ({ id, levelId: spaceLevel.get(id)!, poly })))) {
    overlaps.add(pair.aId);
    overlaps.add(pair.bId);
  }

  // Rooms, with the strip layout for unplaced ones.
  const stripX = (bounds ? bounds.maxX : 0) + (bounds ? STRIP_GAP : 0);
  let stripZ = bounds ? bounds.minZ : 0;
  const stripPoints: Vec2[] = [];
  const rooms: PlanRoom[] = spaces.map((s) => {
    const base = { spaceId: s.id, roomId: s.room.id, name: s.room.name, kind: s.kind, roomType: s.roomType, invalid: s.room.invalid };
    if (!hasPolygon(s)) return { ...base, polygon: [], labelPoint: null, area: 0, netArea: 0, placed: s.placed, overlaps: false, zones: [] };
    let polygon: Vec2[];
    let move: (p: Vec2) => Vec2;
    if (s.placed) {
      polygon = placedPolys.get(s.id)!;
      move = (p) => toHome(s, p);
    } else {
      const b = boundsOf(s.room.floorPolygon)!;
      const dx = stripX - b.minX, dz = stripZ - b.minZ;
      move = ([x, z]) => [x + dx, z + dz];
      polygon = s.room.floorPolygon.map(move);
      stripZ += b.maxZ - b.minZ + STRIP_GAP;
      stripPoints.push(...polygon);
    }
    const area = polygonArea(polygon);
    return { ...base, polygon, labelPoint: labelPointOf(polygon), area, netArea: roomNetArea(s.room.floorPolygon, s.room.structures, area), placed: s.placed, overlaps: overlaps.has(s.id), zones: planZonesOf(s.room, move) };
  });
  const stripBounds = boundsOf(stripPoints);

  const walls: PlanWall[] = [];
  const columns: PlanColumn[] = [];
  const doors: PlanDoor[] = [];
  // The room-side direction of a local unit vector, in the home frame (the transform is a rigid motion).
  const homeDir = (s: HomePlanSpace, at: Vec2, local: Vec2): Vec2 => {
    const p = toHome(s, at), q = toHome(s, [at[0] + local[0], at[1] + local[1]]);
    return [q[0] - p[0], q[1] - p[1]];
  };
  const centres = new Map<string, Vec2>(); // `${spaceId}:${openingId}`
  for (const s of spaces) {
    if (!s.placed || !hasPolygon(s)) continue;
    const poly = s.room.floorPolygon;
    const n = poly.length;
    // Outer openings: edge wallIndex → wallIndex + 1, offset from its start.
    for (const o of s.room.openings) {
      if (!Number.isInteger(o.wallIndex) || o.wallIndex < 0 || o.wallIndex >= n) continue;
      const start = poly[o.wallIndex]!, end = poly[(o.wallIndex + 1) % n]!;
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      if (!(length > 0)) continue;
      const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
      const at = (t: number): Vec2 => toHome(s, [start[0] + dir[0] * t, start[1] + dir[1] * t]);
      const door: PlanDoor = {
        spaceId: s.id, openingId: o.id, structureId: null, host: 'outer', type: o.type, kind: o.kind,
        a: at(o.offset), b: at(o.offset + o.width), centre: at(o.offset + o.width / 2), width: o.width,
        height: o.height, sillHeight: o.sillHeight ?? 0, swing: o.swing ?? 'NONE',
        inward: homeDir(s, start, [-dir[1], dir[0]]),
      };
      doors.push(door);
      centres.set(`${s.id}:${o.id}`, door.centre);
    }
    // Interior walls and the openings in them.
    const hosts = new Map<string, RoomStructure>();
    for (const st of s.room.structures) {
      if (st.kind === 'COLUMN') {
        columns.push({ spaceId: s.id, structureId: st.id, polygon: structureCorners(st).map((p) => toHome(s, p)), round: st.shape === 'ROUND' });
        continue;
      }
      if (st.kind !== 'WALL') continue;
      hosts.set(st.id, st);
      const axis = interiorWallAxis(st);
      walls.push({
        spaceId: s.id, structureId: st.id, a: toHome(s, axis.start),
        b: toHome(s, [axis.start[0] + axis.dir[0] * axis.length, axis.start[1] + axis.dir[1] * axis.length]),
        thickness: axis.thickness, hanging: st.drop !== undefined,
      });
    }
    for (const o of s.room.structureOpenings) {
      const host = hosts.get(o.structureId);
      if (!host) continue;
      const axis = interiorWallAxis(host);
      const at = (t: number): Vec2 => toHome(s, [axis.start[0] + axis.dir[0] * t, axis.start[1] + axis.dir[1] * t]);
      const door: PlanDoor = {
        spaceId: s.id, openingId: o.id, structureId: host.id, host: 'interior', type: o.type, kind: o.kind,
        a: at(o.offset), b: at(o.offset + o.width), centre: at(o.offset + o.width / 2), width: o.width,
        height: o.height, sillHeight: o.sillHeight ?? 0, swing: o.swing ?? 'NONE',
        inward: homeDir(s, axis.start, axis.normal),
      };
      doors.push(door);
      centres.set(`${s.id}:${o.id}`, door.centre);
    }
  }

  // Links: non-stale connections wholly on this level between drawn openings (or an entrance marker).
  const onLevel = new Set(spaces.map((s) => s.id));
  const links: PlanLink[] = [];
  for (const c of input.connections) {
    if (c.kind === 'STAIR' || c.stale || !onLevel.has(c.spaceAId) || c.openingAId === null) continue;
    const a = centres.get(`${c.spaceAId}:${c.openingAId}`);
    if (!a) continue;
    if (c.spaceBId === null) {
      links.push({ id: c.id, kind: 'entrance', point: a });
      continue;
    }
    if (!onLevel.has(c.spaceBId) || c.openingBId === null) continue;
    const b = centres.get(`${c.spaceBId}:${c.openingBId}`);
    if (b) links.push({ id: c.id, kind: 'link', a, b });
  }

  // Gallery voids of this (upper) level: the rings are already in the home frame, as the placed rooms' polygons are.
  const voids: PlanVoid[] = (options.voids ?? homeSpaceVoids(input))
    .filter((v) => v.levelId === levelId)
    .flatMap((v) => v.rings.map((r, i): PlanVoid => {
      const polygon = r.map((p): Vec2 => [p[0], p[1]]);
      return { id: `${v.id}:${i}`, cause: 'SPACE', spaceId: v.spaceId, polygon, labelPoint: labelPointOf(polygon) };
    }));

  return { rooms, walls, columns, doors, links, stairs, voids, bounds, stripBounds, extent: mergeBounds(bounds, stripBounds) };
}

/**
 * The room under `point` (home-frame metres): the smallest containing polygon, placed or in the strip; invalid rooms
 * have no polygon and are never hit.
 */
export function planHitTest(plan: Pick<HomePlan, 'rooms'>, point: Vec2): string | null {
  let best: PlanRoom | null = null;
  for (const r of plan.rooms) {
    if (r.invalid || r.polygon.length < 3 || !pointInPolygon(point, r.polygon)) continue;
    if (!best || r.area < best.area) best = r;
  }
  return best ? best.spaceId : null;
}

/** The lowest level (by sortOrder) that has any valid room, placed or not; null when none. */
export function defaultPlanLevel(input: Pick<HomePlanInput, 'levels' | 'spaces'>): string | null {
  const withRooms = new Set(input.spaces.filter(hasPolygon).map((s) => s.levelId));
  const level = [...input.levels].sort((a, b) => a.sortOrder - b.sortOrder).find((l) => withRooms.has(l.id));
  return level ? level.id : null;
}
