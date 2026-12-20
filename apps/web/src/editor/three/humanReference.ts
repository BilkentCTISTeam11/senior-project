import { type AnchorType, type Vec2 } from '@keyif/scene-schema';
import { pointInPolygon } from '@keyif/scene-engine';

/**
 * HUMAN-01: where the 165 cm human scale reference stands. Pure (no three.js, no store) so it is unit tested on its own.
 * Metres on the XZ plane (CON-07).
 */

/** The figure's height, floor to the top of the head. */
export const HUMAN_HEIGHT = 1.65;
/** The figure's floor radius: a spot is used only when a disc this wide around it lies inside the floor outline. */
export const HUMAN_RADIUS = 0.25;
/** The gap between the item's footprint and the figure's disc. */
const GAP = 0.05;

export interface HumanTarget {
  x: number;
  z: number;
  /** The item's effective rotation about +Y (`placedItemRotationY`). */
  rotationY: number;
  anchor: AnchorType;
  /** The item's geometric footprint (local X, local Z). */
  width: number;
  depth: number;
  /** A kitchen run or slot member: its sides touch the neighbouring modules, so the front is tried first. */
  inRow?: boolean;
}

export interface HumanSpot {
  x: number;
  z: number;
  /** Rotation about +Y that turns the figure's front (+Z) toward the item (0 with no item; the item's own rotation when it stands under it). */
  rotationY: number;
}

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** True when a disc of `radius` around `p` lies inside the polygon (centre inside, no edge closer than the radius). */
export function fitsInside(p: Vec2, polygon: readonly Vec2[], radius = HUMAN_RADIUS): boolean {
  if (polygon.length < 3 || !pointInPolygon(p, polygon)) return false;
  for (let i = 0; i < polygon.length; i++) {
    if (distanceToSegment(p, polygon[i]!, polygon[(i + 1) % polygon.length]!) < radius)
      return false;
  }
  return true;
}

/** The figure's spot with nothing selected: the floor's centre, or for a concave room the fitting point nearest to it. */
export function roomSpot(polygon: readonly Vec2[]): Vec2 | null {
  if (polygon.length < 3) return null;
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const [x, z] of polygon) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const centre: Vec2 = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  if (fitsInside(centre, polygon)) return centre;
  // A coarse grid is enough: the figure only has to stand somewhere sensible.
  const step = Math.max(0.1, Math.max(maxX - minX, maxZ - minZ) / 40);
  let best: Vec2 | null = null;
  let bestDistance = Infinity;
  for (let x = minX; x <= maxX; x += step) {
    for (let z = minZ; z <= maxZ; z += step) {
      const p: Vec2 = [x, z];
      const d = Math.hypot(x - centre[0], z - centre[1]);
      if (d < bestDistance && fitsInside(p, polygon)) {
        best = p;
        bestDistance = d;
      }
    }
  }
  return best;
}

/** The candidate offsets in the item's local frame (+Z is its front), in the order they are tried. */
function candidates(target: HumanTarget): Vec2[] {
  const side = target.width / 2 + GAP + HUMAN_RADIUS;
  const front = target.depth / 2 + GAP + HUMAN_RADIUS;
  const around: Vec2[] = [
    [side, 0],
    [-side, 0],
    [0, front],
    [0, -front],
  ];
  if (target.anchor === 'CEILING') return [[0, 0], ...around];
  if (target.anchor === 'WALL' || target.inRow)
    return [
      [0, front],
      [side, front],
      [-side, front],
      [side, 0],
      [-side, 0],
    ];
  return around;
}

/**
 * Where the figure stands: next to (or, for a ceiling item, under) the selected item when a spot fits inside the floor,
 * otherwise at the room's spot. Null only for a degenerate floor.
 */
export function humanSpot(polygon: readonly Vec2[], target: HumanTarget | null): HumanSpot | null {
  if (target) {
    const c = Math.cos(target.rotationY);
    const s = Math.sin(target.rotationY);
    for (const [lx, lz] of candidates(target)) {
      // The same local-to-world rotation as `footprintCorners`.
      const p: Vec2 = [target.x + lx * c + lz * s, target.z - lx * s + lz * c];
      if (!fitsInside(p, polygon)) continue;
      const toItemX = target.x - p[0];
      const toItemZ = target.z - p[1];
      const facing =
        Math.hypot(toItemX, toItemZ) < 1e-6 ? target.rotationY : Math.atan2(toItemX, toItemZ);
      return { x: p[0], z: p[1], rotationY: facing };
    }
  }
  const spot = roomSpot(polygon);
  return spot ? { x: spot[0], z: spot[1], rotationY: 0 } : null;
}
