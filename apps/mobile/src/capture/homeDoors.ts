import { pointInPolygon } from '@keyif/scene-engine';
import { rotateY, type SpaceKind, type Vec2 } from '@keyif/scene-schema';
import type { CaptureLayoutBody } from './homeCapture.api';
import type { SpacePlacement } from './homePlacement';

/** P3-2 §4.3: capture connections from the placed rooms. Pure. Thresholds from P3-1 (median 8 cm, max 31 cm). */
export const DOOR_MATCH = {
  /** Same level: home-frame floor heights within this, metres. */
  level: 0.5,
  /** Wall directions parallel or anti-parallel: |cos| above this. */
  parallel: 0.9,
  /** Centre distance, metres (wall thickness included). */
  centre: 0.6,
  /** Offset along the wall, metres. */
  tangential: 0.35,
  /** Stair → upper space fallback: nearest polygon edge within this, metres. */
  stairNearest: 1,
} as const;
/** P3-2h §2: a linked pair whose widths differ by more than this (metres) is one door measured at two widths. */
export const WIDTH_MISMATCH = 0.15;

interface DoorOpeningBase {
  id: string;
  type: string;
  offset: number;
  width: number;
}
/** An opening on an outer wall of the polygon (`host` absent = this, as before P3-2g-d). */
export interface WallDoorOpening extends DoorOpeningBase {
  host?: 'wall';
  wallIndex: number;
}
/** P3-2g-d: an opening kept on an interior wall; its host axis (`interiorWallAxis`) is in the room frame. */
export interface StructureDoorOpening extends DoorOpeningBase {
  host: 'structure';
  start: Vec2;
  dir: Vec2;
  length: number;
}
export type DoorOpening = WallDoorOpening | StructureDoorOpening;
export interface DoorSpace {
  captureKey: string;
  kind: SpaceKind;
  /** The level's elevation (datum-relative), for the stair rule. */
  levelElevation: number;
  /** Home-frame floor height (levelElevation + space elevation). */
  floorY: number;
  /** Placement of `polygon` (the stored, server-anchored polygon). */
  placement: SpacePlacement;
  polygon: Vec2[];
  openings: DoorOpening[];
}
export type CaptureConnection = CaptureLayoutBody['connections'][number];

interface Candidate {
  space: DoorSpace;
  opening: DoorOpening;
  centre: Vec2;
  dir: Vec2;
}

const toHome = (placement: SpacePlacement, local: Vec2): Vec2 => {
  const [x, z] = rotateY(local, placement.rotationY);
  return [x + placement.x, z + placement.z];
};
const toLocal = (placement: SpacePlacement, home: Vec2): Vec2 => rotateY([home[0] - placement.x, home[1] - placement.z], -placement.rotationY);

/** Opening centre and wall direction in the home frame; null for a wall index outside the polygon. */
function openingFrame(space: DoorSpace, opening: DoorOpening): Omit<Candidate, 'space' | 'opening'> | null {
  if (opening.host === 'structure') {
    const { start, dir } = opening;
    if (!(opening.length > 0) || ![...start, ...dir].every(Number.isFinite)) return null;
    const along = opening.offset + opening.width / 2;
    return {
      centre: toHome(space.placement, [start[0] + dir[0] * along, start[1] + dir[1] * along]),
      dir: rotateY(dir, space.placement.rotationY),
    };
  }
  const n = space.polygon.length;
  if (!Number.isInteger(opening.wallIndex) || opening.wallIndex < 0 || opening.wallIndex >= n) return null;
  const start = space.polygon[opening.wallIndex]!;
  const end = space.polygon[(opening.wallIndex + 1) % n]!;
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (!(length > 0)) return null;
  const dir: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
  const along = opening.offset + opening.width / 2;
  const centre = toHome(space.placement, [start[0] + dir[0] * along, start[1] + dir[1] * along]);
  return { centre, dir: rotateY(dir, space.placement.rotationY) };
}

/** Whether two openings may form one connection (§4.3); returns their centre distance, else null. */
function pairDistance(a: Candidate, b: Candidate): number | null {
  if (a.space.captureKey === b.space.captureKey) return null;
  if (Math.abs(a.space.floorY - b.space.floorY) > DOOR_MATCH.level) return null;
  if (a.opening.type !== 'DOOR' && b.opening.type !== 'DOOR') return null;
  if (Math.abs(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1]) <= DOOR_MATCH.parallel) return null;
  const dx = b.centre[0] - a.centre[0];
  const dz = b.centre[1] - a.centre[1];
  const distance = Math.hypot(dx, dz);
  if (distance > DOOR_MATCH.centre) return null;
  if (Math.abs(dx * a.dir[0] + dz * a.dir[1]) > DOOR_MATCH.tangential) return null;
  return distance;
}

function centroid(polygon: readonly Vec2[]): Vec2 {
  let area = 0, cx = 0, cz = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const cross = p[0] * q[1] - q[0] * p[1];
    area += cross;
    cx += (p[0] + q[0]) * cross;
    cz += (p[1] + q[1]) * cross;
  });
  if (Math.abs(area) < 1e-12) {
    const n = polygon.length || 1;
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * area), cz / (3 * area)];
}
function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / lengthSq)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
}
function polygonDistance(point: Vec2, polygon: readonly Vec2[]): number {
  return Math.min(...polygon.map((a, i) => segmentDistance(point, a, polygon[(i + 1) % polygon.length]!)));
}

/**
 * DOOR/OPENING pairs: mutual nearest across different spaces on one level, parallel walls, centre ≤ 0.6 m,
 * tangential ≤ 0.35 m, at least one DOOR; windows and `heldOpenings` (`<captureKey>:<openingId>` used by USER
 * connections) are left out; each opening is in at most one connection. Plus one STAIR per STAIR_HALL space.
 */
export function captureConnections(spaces: readonly DoorSpace[], heldOpenings: ReadonlySet<string> = new Set()): CaptureConnection[] {
  const candidates: Candidate[] = spaces.flatMap((space) =>
    space.openings.flatMap((opening) => {
      if (opening.type !== 'DOOR' && opening.type !== 'OPENING') return [];
      if (heldOpenings.has(`${space.captureKey}:${opening.id}`)) return [];
      const frame = openingFrame(space, opening);
      return frame ? [{ space, opening, ...frame }] : [];
    }),
  );
  const nearest = candidates.map((a) => {
    let best: number | null = null, bestDistance = Infinity;
    candidates.forEach((b, j) => {
      const distance = pairDistance(a, b);
      if (distance !== null && distance < bestDistance) {
        best = j;
        bestDistance = distance;
      }
    });
    return best as number | null;
  });
  const connections: CaptureConnection[] = [];
  nearest.forEach((j, i) => {
    if (j === null || j <= i || nearest[j] !== i) return;
    const a = candidates[i]!, b = candidates[j]!;
    connections.push({
      kind: a.opening.type === 'DOOR' || b.opening.type === 'DOOR' ? 'DOOR' : 'OPENING',
      a: { captureKey: a.space.captureKey, openingId: a.opening.id },
      b: { captureKey: b.space.captureKey, openingId: b.opening.id },
    });
  });
  for (const stair of spaces.filter((space) => space.kind === 'STAIR_HALL')) {
    const target = stairTarget(stair, spaces);
    if (target) connections.push({ kind: 'STAIR', a: { captureKey: stair.captureKey }, b: { captureKey: target.captureKey } });
  }
  return connections;
}

/** The space on the next level up that contains the stair hall's centroid, else the nearest within 1 m. */
function stairTarget(stair: DoorSpace, spaces: readonly DoorSpace[]): DoorSpace | null {
  if (stair.polygon.length < 3) return null;
  const upper = spaces
    .map((space) => space.levelElevation)
    .filter((elevation) => elevation > stair.levelElevation + DOOR_MATCH.level)
    .sort((a, b) => a - b)[0];
  if (upper === undefined) return null;
  const centre = toHome(stair.placement, centroid(stair.polygon));
  const level = spaces.filter((space) => space !== stair && space.polygon.length >= 3
    && Math.abs(space.levelElevation - upper) <= DOOR_MATCH.level);
  const containing = level.find((space) => pointInPolygon(toLocal(space.placement, centre), space.polygon));
  if (containing) return containing;
  let best: DoorSpace | null = null;
  let bestDistance: number = DOOR_MATCH.stairNearest;
  for (const space of level) {
    const distance = polygonDistance(toLocal(space.placement, centre), space.polygon);
    if (distance <= bestDistance) {
      best = space;
      bestDistance = distance;
    }
  }
  return best;
}
