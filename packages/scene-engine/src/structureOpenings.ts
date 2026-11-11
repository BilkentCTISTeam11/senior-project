import {
  type RoomDocument,
  type RoomStructure,
  type StructureOpening,
  type Vec2,
} from '@keyif/scene-schema';
import { apertureRectanglesOverlap } from './openings';
import { type WallSegment } from './polygon';
import { isHangingWall, structureBottom, structureCorners } from './structures';

/**
 * Task 50-E: an interior wall's centre line, the frame its doors/windows are measured in. `start` is
 * the local −X end of the footprint, `dir` its local +X (`footprintCorners` maps that to world
 * (cos r, −sin r)), and `normal` its local +Z, the side the first face looks toward.
 */
export interface InteriorWallAxis {
  start: Vec2;
  dir: Vec2;
  normal: Vec2;
  length: number;
  thickness: number;
}

export function interiorWallAxis(s: Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>): InteriorWallAxis {
  const dir: Vec2 = [Math.cos(s.rotationY), -Math.sin(s.rotationY)];
  const normal: Vec2 = [Math.sin(s.rotationY), Math.cos(s.rotationY)];
  return {
    start: [s.x - (dir[0] * s.width) / 2, s.z - (dir[1] * s.width) / 2],
    dir,
    normal,
    length: s.width,
    thickness: s.depth,
  };
}

/** The point `along` metres from the axis start, `side` metres off it along the normal. */
export function axisPoint(axis: InteriorWallAxis, along: number, side = 0): Vec2 {
  return [
    axis.start[0] + axis.dir[0] * along + axis.normal[0] * side,
    axis.start[1] + axis.dir[1] * along + axis.normal[1] * side,
  ];
}

/**
 * An interior wall's two long faces as wall segments, each with its own side's normal as
 * `inwardNormal` and running the same way as the axis, so an opening's `offset` lands on the same
 * spot on both. Their indices are negative (like `structureFaces`) so they never match a room
 * wall's `wallIndex`.
 */
export function interiorWallFaces(s: RoomStructure, key = 0): [WallSegment, WallSegment] {
  const axis = interiorWallAxis(s);
  const face = (side: 1 | -1, index: number): WallSegment => {
    const start = axisPoint(axis, 0, (side * axis.thickness) / 2);
    return {
      index,
      start,
      end: axisPoint(axis, axis.length, (side * axis.thickness) / 2),
      length: axis.length,
      dir: axis.dir,
      inwardNormal: [axis.normal[0] * side, axis.normal[1] * side],
    };
  };
  return [face(1, -1000 - 2 * key), face(-1, -1001 - 2 * key)];
}

/** Clips convex polygon `subject` to convex polygon `clip` (both counter-clockwise). */
export function clipConvex(subject: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  let output: Vec2[] = [...subject];
  for (let i = 0; i < clip.length && output.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const inside = (p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9;
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j]!;
      const q = input[(j + 1) % input.length]!;
      const pIn = inside(p);
      const qIn = inside(q);
      if (pIn) output.push(p);
      if (pIn !== qIn) {
        const dx = q[0] - p[0];
        const dz = q[1] - p[1];
        const ex = b[0] - a[0];
        const ez = b[1] - a[1];
        const denom = ex * dz - ez * dx;
        if (Math.abs(denom) < 1e-12) continue;
        // p + t·(q − p) lies on the line a→b: cross(b − a, p + t·d − a) = 0.
        const t = (ex * (a[1] - p[1]) - ez * (a[0] - p[0])) / denom;
        output.push([p[0] + dx * t, p[1] + dz * t]);
      }
    }
  }
  return output;
}

/**
 * Where along an interior wall other structures meet it: an interior wall joining it in an L, T
 * or cross, or a column built into it. A door/window may not reach into such a junction; there
 * is no wall face there to cut. Spans are metres along the axis, sorted, and may overlap.
 *
 * P3-2g-i R7: a hanging wall meeting a full-height wall is a junction only for an opening whose `top`
 * reaches above the hanging wall's underside (`ceilingHeight − drop`). Without `opening` every hanging
 * wall counts, which is the conservative reading for a span listing.
 */
export function interiorWallJunctions(
  wall: RoomStructure,
  others: readonly RoomStructure[],
  opening?: { top: number; ceilingHeight: number },
): { from: number; to: number }[] {
  const axis = interiorWallAxis(wall);
  const own = structureCorners(wall);
  return others
    .filter((o) => o.id !== wall.id)
    .filter(
      (o) =>
        !opening ||
        !isHangingWall(o) ||
        isHangingWall(wall) ||
        opening.top > structureBottom(o, opening.ceilingHeight) + 1e-6,
    )
    .flatMap((o) => {
      const shared = clipConvex(structureCorners(o), own);
      if (shared.length < 3) return [];
      const along = shared.map(
        ([x, z]) => (x - axis.start[0]) * axis.dir[0] + (z - axis.start[1]) * axis.dir[1],
      );
      const from = Math.max(0, Math.min(...along));
      const to = Math.min(axis.length, Math.max(...along));
      return to - from > 1e-6 ? [{ from, to }] : [];
    })
    .sort((a, b) => a.from - b.from);
}

export type StructureOpeningIssueCode =
  | 'STRUCTURE_OPENING_HOST'
  | 'STRUCTURE_OPENING_FIT'
  | 'STRUCTURE_OPENING_OVERLAP'
  | 'STRUCTURE_OPENING_JUNCTION';

export interface StructureOpeningIssue {
  code: StructureOpeningIssueCode;
  message: string;
  openingId: string;
}

/**
 * The rules doors/windows in interior walls must satisfy; the editor checks them before sending and
 * the API rejects a room that breaks any. A column is never a host: a door through a column has
 * nothing to open into.
 */
export function validateStructureOpenings(
  room: Pick<RoomDocument, 'ceilingHeight'> & Partial<Pick<RoomDocument, 'structures' | 'structureOpenings'>>,
): StructureOpeningIssue[] {
  const structures = room.structures ?? [];
  const openings = room.structureOpenings ?? [];
  const issues: StructureOpeningIssue[] = [];
  for (const o of openings) {
    const host = structures.find((s) => s.id === o.structureId);
    if (!host || host.kind !== 'WALL') {
      issues.push({
        code: 'STRUCTURE_OPENING_HOST',
        message: 'A door or window can only go in an interior wall.',
        openingId: o.id,
      });
      continue;
    }
    if (isHangingWall(host)) {
      issues.push({
        code: 'STRUCTURE_OPENING_HOST',
        message: 'A door or window cannot go in a wall hanging from the ceiling.',
        openingId: o.id,
      });
      continue;
    }
    if (o.offset + o.width > host.width + 1e-6 || o.sillHeight + o.height > room.ceilingHeight + 1e-6) {
      issues.push({
        code: 'STRUCTURE_OPENING_FIT',
        message: 'A door or window does not fit in its interior wall.',
        openingId: o.id,
      });
      continue;
    }
    const blocked = interiorWallJunctions(host, structures, {
      top: o.sillHeight + o.height,
      ceilingHeight: room.ceilingHeight,
    }).some(
      (j) => o.offset < j.to - 1e-6 && j.from < o.offset + o.width - 1e-6,
    );
    if (blocked)
      issues.push({
        code: 'STRUCTURE_OPENING_JUNCTION',
        message: 'A door or window cannot sit where another wall or a column meets this interior wall.',
        openingId: o.id,
      });
  }
  for (let i = 0; i < openings.length; i++)
    for (let j = i + 1; j < openings.length; j++) {
      const a = openings[i]!;
      const b = openings[j]!;
      if (a.structureId === b.structureId && apertureRectanglesOverlap(a, b))
        issues.push({
          code: 'STRUCTURE_OPENING_OVERLAP',
          message: 'Two doors or windows in the same interior wall overlap each other.',
          openingId: b.id,
        });
    }
  return issues;
}

/** The doors/windows of one interior wall. */
export function structureOpeningsOf(
  room: Partial<Pick<RoomDocument, 'structureOpenings'>>,
  structureId: string,
): StructureOpening[] {
  return (room.structureOpenings ?? []).filter((o) => o.structureId === structureId);
}
