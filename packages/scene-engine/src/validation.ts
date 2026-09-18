/**
 * FR-DSN-26 — deterministic placement validation. Pure and side-effect free so the
 * editor runs it on every drag and the server re-runs it on save with identical results.
 * Also validates AI proposals (FR-AIX-04) — same rules, same engine.
 */
import {
  type AnchorType,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import {
  clearanceToWalls,
  convexPolygonsOverlap,
  doorSwingPolygon,
  footprintCorners,
  footprintInsidePolygon,
  polygonDistance,
  placedItemRotationY,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, wallsOf } from './polygon';
import { walkwayClearance } from './walkway';

/** What the engine needs to know about a product; comes from the catalog, never from the client scene. */
export interface ProductDims {
  productId: string;
  width: number;
  depth: number;
  height: number;
  anchorType: AnchorType;
}

export type Severity = 'BLOCK' | 'WARNING';

export type IssueCode =
  | 'ROOM_BOUNDARY'
  | 'ANCHOR_SURFACE'
  | 'DOOR_SWING'
  | 'WALKWAY_CLEARANCE'
  | 'ITEM_OVERLAP'
  | 'CAPTURED_OVERLAP'
  | 'WALL_PENETRATION'
  | 'UNKNOWN_PRODUCT';

export interface PlacementIssue {
  code: IssueCode;
  severity: Severity;
  /** Placed item id(s) involved. */
  itemIds: string[];
  message: string;
}

export interface ItemClearance {
  itemId: string;
  /** Distance to each wall, index = wall index. */
  walls: number[];
  nearestWall: { wallIndex: number; distance: number } | null;
  /** Distance to every other item / captured object on the floor. */
  neighbours: { id: string; kind: 'item' | 'captured'; distance: number }[];
}

export interface ValidationResult {
  ok: boolean; // no BLOCKs
  issues: PlacementIssue[];
  clearances: ItemClearance[];
}

export interface ValidationOptions {
  /** FR-DSN-26 walkway width; SRS placeholder 0.60 m (OI-30). */
  walkwayWidth?: number;
  /** Tolerance for wall-anchored items sinking into the wall (metres). */
  wallTolerance?: number;
  /** Skip the walkway search (expensive) — e.g. while dragging; run it on drop/save. */
  skipWalkway?: boolean;
}

const DEFAULTS: Required<ValidationOptions> = {
  walkwayWidth: 0.6,
  wallTolerance: 0.05,
  skipWalkway: false,
};

function footprintOf(
  item: SceneDocument['items'][number],
  dims: ProductDims,
  polygon: readonly Vec2[],
): Footprint {
  return {
    cx: item.position.x,
    cz: item.position.z,
    width: dims.width,
    depth: dims.depth,
    rotationY: placedItemRotationY(item, polygon),
  };
}

export function validateScene(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, ProductDims>,
  options: ValidationOptions = {},
): ValidationResult {
  const opt = { ...DEFAULTS, ...options };
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  const issues: PlacementIssue[] = [];
  const clearances: ItemClearance[] = [];

  // Resolve footprints once.
  const placed: {
    id: string;
    dims: ProductDims;
    fp: Footprint;
    corners: Vec2[];
    anchor: AnchorType;
    item: SceneDocument['items'][number];
  }[] = [];
  for (const item of scene.items) {
    const dims = products.get(item.productId);
    if (!dims) {
      issues.push({
        code: 'UNKNOWN_PRODUCT',
        severity: 'BLOCK',
        itemIds: [item.id],
        message: 'This product is no longer available.',
      });
      continue;
    }
    const fp = footprintOf(item, dims, polygon);
    placed.push({
      id: item.id,
      dims,
      fp,
      corners: footprintCorners(fp),
      anchor: item.anchor,
      item,
    });
  }

  const captured = room.capturedObjects
    .filter((c) => c.visible)
    .map((c) => ({
      id: c.id,
      corners: footprintCorners({
        cx: c.position.x,
        cz: c.position.z,
        width: c.width,
        depth: c.depth,
        rotationY: c.rotationY,
      }),
    }));

  const doorArcs = room.openings
    .filter((o) => o.type === 'DOOR')
    .map((o) => ({ id: o.id, poly: doorSwingPolygon(polygon, o) }))
    .filter((d): d is { id: string; poly: Vec2[] } => d.poly !== null);

  for (const p of placed) {
    // Anchor surface (FR-DSN-04): the stored anchor must match the product's anchor type; SURFACE needs a host.
    if (p.anchor !== p.dims.anchorType) {
      issues.push({
        code: 'ANCHOR_SURFACE',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: `This item must be placed on a ${label(p.dims.anchorType)}.`,
      });
    } else if (p.anchor === 'SURFACE') {
      const host = p.item.parentItemId
        ? placed.find((h) => h.id === p.item.parentItemId)
        : undefined;
      if (!host) {
        issues.push({
          code: 'ANCHOR_SURFACE',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'This item needs a surface (e.g. a table) to sit on.',
        });
      } else if (!convexPolygonsOverlap(p.corners, host.corners)) {
        issues.push({
          code: 'ANCHOR_SURFACE',
          severity: 'BLOCK',
          itemIds: [p.id, host.id],
          message: 'This item is not on top of its supporting surface.',
        });
      }
    }

    // Room boundary.
    if (!footprintInsidePolygon(p.corners, polygon)) {
      issues.push({
        code: 'ROOM_BOUNDARY',
        severity: 'BLOCK',
        itemIds: [p.id],
        message: 'Part of this item is outside the room.',
      });
    }

    // Wall penetration: floor items must not sink into walls beyond the tolerance; wall items may touch.
    if (p.anchor === 'FLOOR' || p.anchor === 'SURFACE') {
      const wallDist = clearanceToWalls(p.corners, polygon);
      // A corner outside is already a boundary block; a corner inside but closer than −tolerance cannot happen,
      // so penetration reduces to "footprint crosses a wall": covered by footprintInsidePolygon. Nothing extra here.
      void wallDist;
    } else if (p.anchor === 'WALL') {
      const wall = p.item.wallIndex !== undefined ? walls[p.item.wallIndex] : undefined;
      if (!wall) {
        issues.push({
          code: 'WALL_PENETRATION',
          severity: 'BLOCK',
          itemIds: [p.id],
          message: 'Choose a wall for this item.',
        });
      } else {
        // The item's back face must sit on the wall line: centre depth/2 from the wall, within tolerance, and not through it.
        const d = signedDistanceToWall(p.fp.cx, p.fp.cz, wall.start, wall.inwardNormal);
        const expected = p.dims.depth / 2;
        if (d < expected - opt.wallTolerance) {
          issues.push({
            code: 'WALL_PENETRATION',
            severity: 'BLOCK',
            itemIds: [p.id],
            message: 'This item goes through the wall.',
          });
        }
      }
    }

    // Door swing (BLOCK) — floor items only; wall/ceiling items above the arc are fine.
    if (p.anchor === 'FLOOR') {
      for (const arc of doorArcs) {
        if (convexPolygonsOverlap(p.corners, arc.poly)) {
          issues.push({
            code: 'DOOR_SWING',
            severity: 'BLOCK',
            itemIds: [p.id],
            message: 'This item blocks a door from opening.',
          });
          break;
        }
      }
    }
  }

  // Pairwise overlaps (WARNING) — floor-anchored items only (a chandelier above a table is not an overlap).
  const floorItems = placed.filter((p) => p.anchor === 'FLOOR');
  for (let i = 0; i < floorItems.length; i++) {
    for (let j = i + 1; j < floorItems.length; j++) {
      const a = floorItems[i]!,
        b = floorItems[j]!;
      if (convexPolygonsOverlap(a.corners, b.corners)) {
        issues.push({
          code: 'ITEM_OVERLAP',
          severity: 'WARNING',
          itemIds: [a.id, b.id],
          message: 'Two items overlap.',
        });
      }
    }
    for (const c of captured) {
      if (convexPolygonsOverlap(floorItems[i]!.corners, c.corners)) {
        issues.push({
          code: 'CAPTURED_OVERLAP',
          severity: 'WARNING',
          itemIds: [floorItems[i]!.id],
          message: 'This item overlaps furniture you already own.',
        });
      }
    }
  }

  // Clearances (FR-DSN-19) for every placed item, incl. distance to captured objects.
  for (const p of placed) {
    const wallsD = clearanceToWalls(p.corners, polygon);
    let nearest: ItemClearance['nearestWall'] = null;
    wallsD.forEach((d, wi) => {
      if (!nearest || d < nearest.distance) nearest = { wallIndex: wi, distance: d };
    });
    const neighbours: ItemClearance['neighbours'] = [];
    for (const o of placed)
      if (o.id !== p.id && o.anchor === 'FLOOR' && p.anchor === 'FLOOR')
        neighbours.push({
          id: o.id,
          kind: 'item',
          distance: polygonDistance(p.corners, o.corners),
        });
    for (const c of captured)
      if (p.anchor === 'FLOOR')
        neighbours.push({
          id: c.id,
          kind: 'captured',
          distance: polygonDistance(p.corners, c.corners),
        });
    neighbours.sort((a, b) => a.distance - b.distance);
    clearances.push({ itemId: p.id, walls: wallsD, nearestWall: nearest, neighbours });
  }

  // Walkway (WARNING): a continuous path ≥ walkwayWidth from the entrance door to every other opening.
  if (!opt.skipWalkway) {
    const obstacles = [...floorItems.map((p) => p.corners), ...captured.map((c) => c.corners)];
    const blocked = walkwayClearance(polygon, room.openings, obstacles, opt.walkwayWidth);
    if (blocked.length > 0) {
      issues.push({
        code: 'WALKWAY_CLEARANCE',
        severity: 'WARNING',
        itemIds: [],
        message: `The path from the entrance to ${blocked.length === 1 ? 'an opening' : `${blocked.length} openings`} is narrower than ${opt.walkwayWidth.toFixed(2)} m.`,
      });
    }
  }

  return { ok: !issues.some((i) => i.severity === 'BLOCK'), issues, clearances };
}

function signedDistanceToWall(x: number, z: number, start: Vec2, inward: Vec2): number {
  return (x - start[0]) * inward[0] + (z - start[1]) * inward[1];
}

function label(anchor: AnchorType): string {
  return { FLOOR: 'floor', WALL: 'wall', CEILING: 'ceiling', SURFACE: 'surface' }[anchor];
}
