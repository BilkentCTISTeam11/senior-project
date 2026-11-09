import { type RoomOpening } from '@keyif/scene-schema';
import { type MeshData } from './extrude';
import { OPENING_FRAME_DEPTH } from './geometry';
import { type WallSegment } from './polygon';

/** Width of a door/window frame's jambs, head and window sill bar; mirrors `OpeningMesh`'s `F`. */
export const OPENING_FRAME_WIDTH = 0.06;

type Box = { center: [number, number, number]; size: [number, number, number] };

/** A rectangle in the opening's local frame: x along the wall and y up, both from the opening's centre. */
export interface OpeningRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Smallest glazed hole (m) a leaf caster keeps; below it the leaf is solid. */
const MIN_HOLE = 0.02;

/**
 * Task 57-B: the sun shadow of a door or window product fitted into an opening, built like the
 * procedural frame `OpeningMesh` draws for an opening of that size: jambs and head (and the
 * bottom bar of a window), `OPENING_FRAME_DEPTH` deep into the room from the wall plane. The
 * product's own GLB meshes cast no shadow, because seed window models carry a solid box over the
 * whole opening that would block every ray through the glass. With `fullLeaf` (a shut door) one
 * solid box fills the opening instead; `glassHole` (a shut door product with a glass pane, the
 * union bounds of its glass meshes) cuts a rectangular hole into that leaf, so only the pane's
 * share of the sunlight comes through. CV2-16g1b-1b-render: `bare` (an OPEN SURFACE or POCKET sliding door: the hole is frame-less, the leaf stands
 * aside) casts nothing when the leaf is not full.
 *
 * Returned in world space, for a shadow-only caster that does not fade with its wall.
 */
export function openingFrameCaster(
  opening: Pick<RoomOpening, 'type' | 'offset' | 'width' | 'height' | 'sillHeight'>,
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>,
  options: { fullLeaf?: boolean; glassHole?: OpeningRect | null; bare?: boolean } = {},
): MeshData {
  const w = opening.width;
  const h = opening.height;
  const F = Math.min(OPENING_FRAME_WIDTH, w / 2, h / 2);
  const D = OPENING_FRAME_DEPTH;
  // Local frame (as OpeningMesh): x along the wall from the opening's centre, y up from its
  // centre, z into the room from the wall plane.
  const boxes: Box[] = options.fullLeaf
    ? leafBoxes(w, h, D, options.glassHole ?? null)
    : options.bare
      ? []
      : [
        { center: [-(w / 2 - F / 2), 0, D / 2], size: [F, h, D] },
        { center: [w / 2 - F / 2, 0, D / 2], size: [F, h, D] },
        { center: [0, h / 2 - F / 2, D / 2], size: [w, F, D] },
        ...(opening.type === 'WINDOW'
          ? [{ center: [0, -(h / 2 - F / 2), D / 2], size: [w, F, D] } as Box]
          : []),
      ];
  return boxesToWorld(boxes, opening, wall);
}

/** A leaf filling the w×h opening, D deep, with an optional rectangular hole (clamped to the leaf). */
function leafBoxes(w: number, h: number, D: number, hole: OpeningRect | null): Box[] {
  const solid: Box[] = [{ center: [0, 0, D / 2], size: [w, h, D] }];
  if (!hole) return solid;
  const x0 = Math.max(-w / 2, Math.min(hole.minX, hole.maxX));
  const x1 = Math.min(w / 2, Math.max(hole.minX, hole.maxX));
  const y0 = Math.max(-h / 2, Math.min(hole.minY, hole.maxY));
  const y1 = Math.min(h / 2, Math.max(hole.minY, hole.maxY));
  if (x1 - x0 < MIN_HOLE || y1 - y0 < MIN_HOLE) return solid;
  const box = (ax: number, bx: number, ay: number, by: number): Box[] =>
    bx - ax > 1e-6 && by - ay > 1e-6
      ? [{ center: [(ax + bx) / 2, (ay + by) / 2, D / 2], size: [bx - ax, by - ay, D] }]
      : [];
  return [
    ...box(-w / 2, x0, -h / 2, h / 2), // left of the hole, full height
    ...box(x1, w / 2, -h / 2, h / 2), // right of the hole, full height
    ...box(x0, x1, -h / 2, y0), // below it
    ...box(x0, x1, y1, h / 2), // above it
  ];
}

function boxesToWorld(
  boxes: Box[],
  opening: Pick<RoomOpening, 'offset' | 'width' | 'height' | 'sillHeight'>,
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>,
): MeshData {
  const w = opening.width;
  const h = opening.height;
  const along = opening.offset + w / 2;
  const cy = opening.sillHeight + h / 2;
  const toWorld = (x: number, y: number, z: number): [number, number, number] => [
    wall.start[0] + wall.dir[0] * (along + x) + wall.inwardNormal[0] * z,
    cy + y,
    wall.start[1] + wall.dir[1] * (along + x) + wall.inwardNormal[1] * z,
  ];
  const dirToWorld = (x: number, y: number, z: number): [number, number, number] => [
    wall.dir[0] * x + wall.inwardNormal[0] * z,
    y,
    wall.dir[1] * x + wall.inwardNormal[1] * z,
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  // Each face: its normal axis and sign, and the two in-face axes.
  const faces: { axis: 0 | 1 | 2; sign: 1 | -1 }[] = [
    { axis: 0, sign: 1 },
    { axis: 0, sign: -1 },
    { axis: 1, sign: 1 },
    { axis: 1, sign: -1 },
    { axis: 2, sign: 1 },
    { axis: 2, sign: -1 },
  ];
  for (const box of boxes) {
    for (const { axis, sign } of faces) {
      const u = ((axis + 1) % 3) as 0 | 1 | 2;
      const v = ((axis + 2) % 3) as 0 | 1 | 2;
      const base = positions.length / 3;
      const corners: [number, number][] = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const [cu, cv] of corners) {
        const local: [number, number, number] = [0, 0, 0];
        local[axis] = box.center[axis] + (sign * box.size[axis]) / 2;
        local[u] = box.center[u] + (cu * box.size[u]) / 2;
        local[v] = box.center[v] + (cv * box.size[v]) / 2;
        positions.push(...toWorld(local[0], local[1], local[2]));
        const n: [number, number, number] = [0, 0, 0];
        n[axis] = sign;
        normals.push(...dirToWorld(n[0], n[1], n[2]));
        uvs.push((cu + 1) / 2, (cv + 1) / 2);
      }
      // Casters are drawn double-sided in the shadow pass, so winding only matters for tidiness.
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}
