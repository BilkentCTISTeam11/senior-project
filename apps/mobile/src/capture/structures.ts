import {
  distancePointToSegment, ensureCounterClockwise, footprintCorners, footprintInsidePolygon,
  MIN_HEADROOM, HEADROOM_EPSILON, MAX_STRUCTURES, floorElevationAt, doorSwingPolygon, openingCollisionVolumes, polygonDistance, structureCorners, pointInPolygon, validateCeilingAreas, validateStructures, wallsOf,
  clipConvex, polygonArea, validateStructureOpenings,
} from '@keyif/scene-engine';
import { type RoomDocument, type RoomStructure, type StructureOpening, type Vec2, toCaptureKey } from '@keyif/scene-schema';
import { axisAlignedFootprint } from './footprints';
import type { CapturedObjectMeta, CaptureMeta, CaptureRoomInput } from './types';

type CeilingArea = RoomDocument['ceilingAreas'][number];
export type StructureReason = 'confirm' | 'off' | 'height' | 'size' | 'outside' | 'opening' | 'headroom' | 'drop' | 'rotation' | 'limit' | 'bulkhead' | 'duplicate' | 'wall';
export interface StructureCandidate {
  index: number;
  enabled: boolean;
  converted: boolean;
  reason?: StructureReason;
}
export interface DerivedRoomStructure {
  structures: RoomStructure[];
  ceilingAreas: CeilingArea[];
  /** Original object indices, never raw RoomPlan identifiers. */
  convertedIds: number[];
  /** P3-2g-h A3/R4: the converted bulkheads (in `convertedIds`); saved as hidden objects, never removed. */
  bulkheadIds: number[];
  candidates: StructureCandidate[];
}

/** Only small survey errors are corrected. Nudge the whole footprint, preserving size and yaw.
 * The 2 mm clearance also survives the API's mm polygon/ceiling-area rounding. Concave rooms
 * still use the full footprint validator; a corner-only containment check is insufficient. */
function insetFootprint(input: CaptureRoomInput, x: number, z: number, width: number, depth: number, rotationY: number): Vec2 | null {
  const polygon = ensureCounterClockwise(input.floorPolygon);
  const walls = wallsOf(polygon);
  let dx = 0, dz = 0;
  for (let attempt = 0; attempt < 16; attempt++) {
    const corners = footprintCorners({ cx: x + dx, cz: z + dz, width, depth, rotationY });
    let moved = false;
    for (const corner of corners) {
      const nearest = walls.reduce((best, wall) => distancePointToSegment(corner, wall.start, wall.end)
        < distancePointToSegment(corner, best.start, best.end) ? wall : best, walls[0]!);
      const distance = distancePointToSegment(corner, nearest.start, nearest.end);
      if (pointInPolygon(corner, polygon) && distance >= 0.002 - 1e-8) continue;
      const along = Math.max(0, Math.min(nearest.length,
        (corner[0] - nearest.start[0]) * nearest.dir[0] + (corner[1] - nearest.start[1]) * nearest.dir[1]));
      const correctionX = nearest.start[0] + nearest.dir[0] * along + nearest.inwardNormal[0] * 0.002 - corner[0];
      const correctionZ = nearest.start[1] + nearest.dir[1] * along + nearest.inwardNormal[1] * 0.002 - corner[1];
      if (Math.max(Math.abs(correctionX), Math.abs(correctionZ)) > 0.032 + 1e-8) return null;
      dx += correctionX; dz += correctionZ;
      if (Math.max(Math.abs(dx), Math.abs(dz)) > 0.032 + 1e-8) return null;
      moved = true;
      break; // Recompute every corner after moving the footprint.
    }
    if (!moved) return footprintInsidePolygon(corners, polygon) ? [x + dx, z + dz] : null;
  }
  return null;
}

/** Visibility/size corrections are deliberately not type confirmations. */
export function isStructureTrusted(object: CaptureRoomInput['capturedObjects'][number], meta?: CapturedObjectMeta, typeConfirmed = false): boolean {
  return object.source === 'MANUAL' || typeConfirmed || (toCaptureKey(object.category, undefined, object.rawCategory) === 'structure.bulkhead'
    && meta?.classification?.ruleId === 'S2' && meta.classification.confidence === 'high');
}

/** P3-2g-h R3: a ceiling area crosses a wall when it reaches more than 2 cm into it. */
const CROSSING = 0.02;
/**
 * P3-2g-h R3: how far a ceiling area reaches into a structure, measured perpendicular to a WALL (across its thickness);
 * for a column, the smaller of the two directions. 0 when they only touch.
 */
export function wallPenetration(area: CeilingArea, structure: RoomStructure): number {
  const corners: Vec2[] = [[area.x, area.z], [area.x + area.width, area.z], [area.x + area.width, area.z + area.depth], [area.x, area.z + area.depth]];
  const shared = clipConvex(corners, structureCorners(structure));
  if (shared.length < 3 || Math.abs(polygonArea(shared)) < 1e-9) return 0;
  const cos = Math.cos(structure.rotationY), sin = Math.sin(structure.rotationY);
  const extent = ([ax, az]: Vec2) => {
    const along = shared.map(([x, z]) => x * ax + z * az);
    return Math.max(...along) - Math.min(...along);
  };
  const across = extent([sin, cos]);
  return structure.kind === 'WALL' ? across : Math.min(across, extent([cos, -sin]));
}

/** P3-2g §6.1: the share of `a`'s footprint that `b` covers. */
function coveredShare(a: RoomStructure, b: RoomStructure): number {
  const area = Math.abs(polygonArea(structureCorners(a)));
  const shared = clipConvex(structureCorners(a), structureCorners(b));
  return area > 0 && shared.length >= 3 ? Math.abs(polygonArea(shared)) / area : 0;
}

/**
 * Shared by live review and save. No mutations, disk data, raw wall segments or raw scan ids.
 *
 * P3-2g §6.1: the scanned interior walls in `input.structures` (hosts, from `normalizeCapture`) count as already
 * accepted: an object structure is validated against them, may not reach into one of their openings (`'opening'`),
 * counts after them against the cap, and a wall object that mostly covers one is `'duplicate'`. `structures` in the
 * result never includes the hosts.
 */
export function deriveRoomStructure(
  input: CaptureRoomInput, meta: CaptureMeta | null, typeConfirmed: readonly boolean[] = [], optOut: readonly boolean[] = [], raisedArea?: RoomDocument['raisedAreas'][number],
): DerivedRoomStructure {
  const result: DerivedRoomStructure = { structures: [], ceilingAreas: [], convertedIds: [], bulkheadIds: [], candidates: [] };
  const hosts = (input.structures ?? []) as RoomStructure[];
  const hostOpenings: StructureOpening[] = (input.structureOpenings ?? []).map((opening, i) => ({
    ...opening, id: `so-check-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
  }));
  const failingHostOpenings = (structures: RoomStructure[]) => new Set(hostOpenings.length
    ? validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures, structureOpenings: hostOpenings }).map((issue) => issue.openingId) : []);
  // Match buildDocument before containment, volumes and door arcs are evaluated.
  const roundedInput: CaptureRoomInput = { ...input, floorPolygon: input.floorPolygon.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000]) };
  const openings = input.openings.map((opening, i) => ({ ...opening, id: `o-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' }));
  const walls = wallsOf(ensureCounterClockwise(roundedInput.floorPolygon));
  const openingFootprints = openings.flatMap((opening) => {
    const wall = walls[opening.wallIndex];
    return wall ? openingCollisionVolumes(wall, opening).map((volume) => volume.corners) : [];
  });
  const doorArcs = openings.flatMap((opening) => {
    const arc = opening.type === 'DOOR' ? doorSwingPolygon(roundedInput.floorPolygon, opening) : null;
    return arc ? [arc] : [];
  });
  const objects = input.capturedObjects;
  // Suggestions are never structure; DETECTOR boxes stay untrusted even after they are added.
  const ordered = objects.map((object, index) => ({ object, index,
    confirmed: object.source === 'MANUAL' || !!typeConfirmed[index],
  })).filter(({ object, index }) => object.visible && !meta?.objects[index]?.suggested && ['structure.column', 'structure.wall', 'structure.bulkhead']
    .includes(toCaptureKey(object.category, undefined, object.rawCategory)))
    .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.object.width * b.object.depth - a.object.width * a.object.depth || a.index - b.index);
  // Bulkheads compete by area, independently of confirmation priority for solid structures.
  const bulkheads: { area: CeilingArea; candidate: StructureCandidate }[] = [];
  for (const { object, index } of ordered) {
    const key = toCaptureKey(object.category, undefined, object.rawCategory);
    const bulkhead = key === 'structure.bulkhead';
    const trusted = isStructureTrusted(object, meta?.objects[index], !!typeConfirmed[index]);
    const candidate: StructureCandidate = { index, enabled: !optOut[index] && trusted, converted: false };
    result.candidates.push(candidate);
    // Still evaluate geometry when off so invalid candidates always explain the fallback.
    let reason: StructureReason | undefined;
    if (bulkhead) {
      const footprint = axisAlignedFootprint(object);
      const { width, depth } = footprint ?? object;
      const elevation = input.ceilingHeight - object.position.y;
      if (object.position.y < MIN_HEADROOM - HEADROOM_EPSILON) reason = 'headroom';
      else if (!footprint) reason = 'rotation';
      else if (elevation < 0.02 || elevation > 1) reason = 'drop';
      const centre = reason ? null : insetFootprint(roundedInput, object.position.x, object.position.z, width, depth, 0);
      if (!reason && !centre) reason = 'outside';
      if (!reason && centre) {
        const area: CeilingArea = { id: 'c-0', x: centre[0] - width / 2, z: centre[1] - depth / 2, width, depth, elevation };
        const issues = validateCeilingAreas({ ...roundedInput, ceilingAreas: [area], raisedAreas: raisedArea ? [raisedArea] : [], ceilingFrame: undefined });
        if (issues.length) reason = issues[0]!.code === 'CEILING_AREA_OUTSIDE' ? 'outside' : 'headroom';
        else if (candidate.enabled) bulkheads.push({ area, candidate });
      }
    } else {
      if (object.source !== 'MANUAL' && (object.position.y - floorElevationAt({ raisedAreas: raisedArea ? [raisedArea] : [] }, object.position.x, object.position.z) > 0.10 + 1e-9 || object.position.y + object.height < input.ceilingHeight - 0.10 - 1e-9)) reason = 'height';
      const structure: RoomStructure = { id: `s-${index}`, kind: key === 'structure.column' ? 'COLUMN' : 'WALL', shape: 'RECT',
        x: object.position.x, z: object.position.z, width: object.width, depth: object.depth, rotationY: object.rotationY };
      if (structure.kind === 'WALL' && structure.depth > structure.width) {
        [structure.width, structure.depth] = [structure.depth, structure.width];
        structure.rotationY += Math.PI / 2;
      }
      const centre = reason ? null : insetFootprint(roundedInput, structure.x, structure.z, structure.width, structure.depth, structure.rotationY);
      if (!reason && !centre) reason = 'outside';
      if (!reason && centre) {
        structure.x = centre[0]; structure.z = centre[1];
        const others = [...hosts, ...(candidate.enabled ? result.structures : [])];
        // Issues are filtered to this candidate (P3-2g §6.1); a hosts' own issue is not the object's.
        const issues = validateStructures({ floorPolygon: roundedInput.floorPolygon, ceilingHeight: input.ceilingHeight, raisedAreas: raisedArea ? [raisedArea] : [], ceilingAreas: [], openings, structures: [...others, structure] })
          .filter((issue) => !issue.structureId || issue.structureId === structure.id);
        const before = failingHostOpenings(others);
        if (structure.kind === 'WALL' && hosts.some((host) => coveredShare(structure, host) >= 0.5 - 1e-9)) reason = 'duplicate';
        else if (issues.length) reason = issues[0]!.code === 'STRUCTURE_SIZE_RANGE' ? 'size'
          : issues[0]!.code === 'TOO_MANY_STRUCTURES' ? 'limit'
          : issues[0]!.code === 'STRUCTURE_OUTSIDE' ? 'outside' : 'opening';
        else if ([...openingFootprints, ...doorArcs].some((volume) => polygonDistance(structureCorners(structure), volume) < 0.002 - 1e-8)) reason = 'opening';
        // A column or wall where it would meet a scanned interior wall's door (a junction there).
        else if ([...failingHostOpenings([...others, structure])].some((id) => !before.has(id))) reason = 'opening';
        else if (candidate.enabled && hosts.length + result.structures.length < MAX_STRUCTURES) {
          result.structures.push(structure); candidate.converted = true; result.convertedIds.push(index);
        }
      }
    }
    candidate.reason = reason ?? (!trusted ? 'confirm' : optOut[index] ? 'off' : undefined);
  }
  // P3-2g-h A2/R3: before the largest is picked, an area crossing a kept interior wall (scanned, or made from an object)
  // stays an object. Columns are left out: a column standing under a dropped ceiling is ordinary.
  const solids = [...hosts, ...result.structures].filter((structure) => structure.kind === 'WALL');
  const free = bulkheads.filter(({ area, candidate }) => {
    if (!solids.some((structure) => wallPenetration(area, structure) > CROSSING + 1e-9)) return true;
    candidate.reason = 'wall';
    return false;
  });
  free.sort((a, b) => b.area.width * b.area.depth - a.area.width * a.area.depth || a.candidate.index - b.candidate.index);
  free.forEach(({ area, candidate }, index) => {
    if (index === 0) {
      result.ceilingAreas.push(area); candidate.converted = true; result.convertedIds.push(candidate.index); result.bulkheadIds.push(candidate.index);
    } else candidate.reason = 'bulkhead';
  });
  result.candidates.sort((a, b) => a.index - b.index);
  return result;
}
