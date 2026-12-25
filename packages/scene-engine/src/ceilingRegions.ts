import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { ceilingFaces, faceHeightAt, type CeilingFace } from './ceilingSurface';
import { differenceMulti, dropSmallHoles, intersectMulti, polyArea, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';
import { ensureCounterClockwise } from './polygon';

/**
 * PRO-V2-11 D3: the ceiling of a room as the regions that are visible from below, for the ceiling plan. Pure; room frame, metres.
 *
 * The regions come from `ceilingFaces`, the faces `extrudeRoom` makes the 3D ceiling of, and their heights are those faces' own: there is no
 * height arithmetic here. Where faces overlap the lower one is visible, as in 3D. A frame without an open centre has no mesh in 3D
 * (`wholeRoom`), so it is no region either, unlike in `ceilingElevationAt`. An error of the polygon library is passed on.
 */
export interface CeilingRegion {
  /** One connected polygon: the outline counter-clockwise, then its holes. */
  polygon: Poly2;
  /** Lowest and highest point of the region, metres above the room's floor; equal on a flat region. */
  yMin: number;
  yMax: number;
  /** Height above the floor: `a·x + b·z + c`. */
  plane: readonly [a: number, b: number, c: number];
  /** On a slope: the unit direction that goes down. */
  down?: Vec2;
  /**
   * Which regions carry a height label: every flat region and a sloped area its `own`, the slopes of one step of a frame one for the `group`,
   * and the narrow slopes of a chamfer `none`, because the flat regions on both sides have it.
   */
  label: 'own' | 'group' | 'none';
  /** The same for all slopes of one step of the frame. */
  group?: string;
}

/** Smaller remainders come from rounding (m²). */
export const CEILING_REGION_MIN_AREA = 0.001;
/** Heights this near are one height (m). */
const SAME_HEIGHT = 1e-6;
const LEVEL = 1e-9;
/** Half the side of the square that stands for a half-plane (m). */
const FAR = 1000;

type Plane = CeilingRegion['plane'];
type Room = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'ceilingFrame'>;
interface Surface extends Pick<CeilingRegion, 'plane' | 'label' | 'group'> { area: MultiPoly2; box: Box }
type Box = [minX: number, minZ: number, maxX: number, maxZ: number];

const heightOn = (p: Plane, [x, z]: Vec2): number => p[0] * x + p[1] * z + p[2];
export const regionHeightAt = (r: Pick<CeilingRegion, 'plane'>, x: number, z: number): number => heightOn(r.plane, [x, z]);

function planeOf(face: CeilingFace): Plane {
  if (face.kind === 'FLAT') return [0, 0, face.y[0]!];
  const c = faceHeightAt(face, 0, 0);
  return [faceHeightAt(face, 1, 0) - c, faceHeightAt(face, 0, 1) - c, c];
}

function boxOf(area: MultiPoly2): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [ring] of area) for (const [x, z] of ring!) {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], z); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], z);
  }
  return box;
}
const boxesMeet = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** The part of `g` that hangs under `f`; where the two are at one height, `g` counts when it comes `first`. */
function partUnder(g: Surface, f: Surface, first: boolean): MultiPoly2 {
  const a = g.plane[0] - f.plane[0], b = g.plane[1] - f.plane[1], c = g.plane[2] - f.plane[2];
  const slope = Math.hypot(a, b);
  if (slope < LEVEL) return c < -LEVEL || (first && c <= LEVEL) ? g.area : [];
  // The half-plane a·x + b·z + c < 0: a large square on that side of the line where the planes meet.
  const n: Vec2 = [-a / slope, -b / slope], t: Vec2 = [-n[1], n[0]];
  const on: Vec2 = [(n[0] * c) / slope, (n[1] * c) / slope];
  const at = (along: number, down: number): Vec2 => [on[0] + t[0] * along + n[0] * down, on[1] + t[1] * along + n[1] * down];
  return intersectMulti(g.area, [[[at(-FAR, 0), at(FAR, 0), at(FAR, FAR), at(-FAR, FAR)]]]);
}

/**
 * The visible regions of the room's ceiling, the main ceiling first. `openings` (room frame) are cut out of them: the ceiling has a hole
 * there, for example over a stair.
 */
export function ceilingRegions(room: Room, openings: readonly (readonly Vec2[])[] = []): CeilingRegion[] {
  const floor: MultiPoly2 = [[ensureCounterClockwise(room.floorPolygon)]];
  const faces = ceilingFaces({ floorPolygon: room.floorPolygon, ceilingHeight: room.ceilingHeight, ceilingAreas: room.ceilingAreas, ceilingFrame: room.ceilingFrame }).filter((f) => !f.wholeRoom);
  const chamfered = new Set<string | undefined>(room.ceilingAreas.filter((a) => a.transition?.kind === 'CHAMFER').map((a) => a.id));

  // Flat faces of one height are one surface, the main ceiling the first of them; every slope is its own.
  const flat = new Map<number, { plane: Plane; parts: MultiPoly2[] }>([[Math.round(room.ceilingHeight / SAME_HEIGHT), { plane: [0, 0, room.ceilingHeight], parts: [floor] }]]);
  const slopes: Surface[] = [];
  for (const face of faces) {
    const area: MultiPoly2 = [[ensureCounterClockwise(face.outline)]], plane = planeOf(face);
    if (face.kind === 'FLAT') {
      const key = Math.round(plane[2] / SAME_HEIGHT), same = flat.get(key);
      if (same) same.parts.push(area);
      else flat.set(key, { plane, parts: [area] });
    } else if (face.source === 'FRAME') {
      const chamfer = face.ring === undefined && room.ceilingFrame?.transition?.kind === 'CHAMFER';
      slopes.push({ area, box: boxOf(area), plane, label: chamfer ? 'none' : 'group', group: face.ring === undefined ? 'frame' : `frame:${face.ring}` });
    } else slopes.push({ area, box: boxOf(area), plane, label: chamfered.has(face.areaId) ? 'none' : 'own' });
  }
  const surfaces: Surface[] = [
    ...[...flat.values()].map(({ plane, parts }): Surface => { const area = unionMulti(parts); return { area, box: boxOf(area), plane, label: 'own' }; }),
    ...slopes,
  ];

  return surfaces.flatMap((f, i) => {
    const under = surfaces.map((g, j) => (j === i || !boxesMeet(f.box, g.box) ? [] : partUnder(g, f, j < i)));
    let visible = differenceMulti(f.area, ...under, ...openings.map((ring): MultiPoly2 => [[ensureCounterClockwise(ring)]]));
    // Every surface but the main ceiling could reach past the walls in a stored room that does not validate.
    if (i > 0) visible = intersectMulti(visible, floor);
    return dropSmallHoles(visible.filter((p) => polyArea(p) >= CEILING_REGION_MIN_AREA), CEILING_REGION_MIN_AREA).map((polygon): CeilingRegion => {
      const slope = Math.hypot(f.plane[0], f.plane[1]);
      const ys = polygon[0]!.map((p) => heightOn(f.plane, p));
      return {
        polygon, plane: f.plane, label: f.label, ...(f.group === undefined ? {} : { group: f.group }),
        yMin: slope < LEVEL ? f.plane[2] : Math.min(...ys),
        yMax: slope < LEVEL ? f.plane[2] : Math.max(...ys),
        ...(slope < LEVEL ? {} : { down: [-f.plane[0] / slope, -f.plane[1] / slope] as Vec2 }),
      };
    });
  });
}

export interface CeilingBorder { points: Vec2[]; closed: boolean }

/** Lines this near are the same line (m). */
const SAME_LINE = 1e-3;

/** The parts of a–b, as metres from `a`, that lie on none of the segments. */
function uncovered(a: Vec2, b: Vec2, segments: readonly (readonly [Vec2, Vec2])[]): [number, number][] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  let free: [number, number][] = [[0, length]];
  for (const [p, q] of segments) {
    const at = (v: Vec2): Vec2 => [(v[0] - a[0]) * u[0] + (v[1] - a[1]) * u[1], (v[1] - a[1]) * u[0] - (v[0] - a[0]) * u[1]];
    const [s, e] = [at(p), at(q)].sort((x, y) => x[0] - y[0]) as [Vec2, Vec2];
    const from = Math.max(0, s[0]), to = Math.min(length, e[0]);
    if (to - from <= SAME_LINE) continue;
    const off = (t: number): number => Math.abs(s[1] + ((e[1] - s[1]) * (t - s[0])) / (e[0] - s[0]));
    if (off(from) > SAME_LINE || off(to) > SAME_LINE) continue;
    free = free.flatMap(([x, y]): [number, number][] => [[x, Math.min(y, from)], [Math.max(x, to), y]]).filter(([x, y]) => y - x > SAME_LINE);
  }
  return free;
}

/**
 * The lines between the regions, each once although two regions share it, and none along the `outlines` (the walls and the rims of the
 * openings, which the plan draws anyway).
 */
export function ceilingBorders(regions: readonly CeilingRegion[], outlines: readonly (readonly Vec2[])[]): CeilingBorder[] {
  const edgesOf = (ring: readonly Vec2[]): [Vec2, Vec2][] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]!]);
  const drawn = outlines.flatMap(edgesOf);
  const out: CeilingBorder[] = [];
  for (const ring of regions.flatMap((r) => r.polygon)) {
    const chains: Vec2[][] = [];
    const mine: [Vec2, Vec2][] = [];
    let open = false;
    for (const [a, b] of edgesOf(ring)) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!(length > 0)) continue;
      const at = (t: number): Vec2 => (t === 0 ? a : t === length ? b : [a[0] + ((b[0] - a[0]) * t) / length, a[1] + ((b[1] - a[1]) * t) / length]);
      for (const [from, to] of uncovered(a, b, drawn)) {
        // `open`: the line before this one ended at `a`.
        if (open && from === 0) chains[chains.length - 1]!.push(at(to));
        else chains.push([at(from), at(to)]);
        mine.push([at(from), at(to)]);
        open = to === length;
      }
      if (mine.length === 0 || mine[mine.length - 1]![1] !== b) open = false;
    }
    drawn.push(...mine);
    const first = chains[0], last = chains[chains.length - 1];
    const joins = first !== undefined && last![last!.length - 1] === ring[0] && first[0] === ring[0];
    if (joins && chains.length === 1) { out.push({ points: first.slice(0, -1), closed: true }); continue; }
    if (joins) first.unshift(...chains.pop()!.slice(0, -1));
    out.push(...chains.map((points) => ({ points, closed: false })));
  }
  return out;
}
