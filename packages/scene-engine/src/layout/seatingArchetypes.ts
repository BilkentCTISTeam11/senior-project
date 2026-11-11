import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../capturedEdits';
import { defaultWallMountHeight } from '../mountRules';
import { aabbOf, convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon, placedItemRotationY } from '../geometry';
import { pointInPolygon, signedArea, validatePolygon, wallsOf, type WallSegment } from '../polygon';
import { footprintOf, isCapturedFloorObstacle, slidingDoorIds, validateScene, type ProductDims } from '../validation';
import { createWalkwayGrid } from '../walkway';
import { detectGroups } from './groups';
import { LayoutRelationsSchema } from './relations';
import { structureCorners } from '../structures';
import type { LayoutInput } from './types';

export type SeatingArchetype = 'U' | 'U-open' | 'L' | 'facing' | 'single';
export interface SeatingCandidate {
  archetype: SeatingArchetype;
  items: PlacedItem[];
  focal: Vec2;
  wallIndex: number;
  walkwayWidthM: number;
  /** Lower is better. Stable enumeration breaks ties; no random or model-generated poses. */
  score: number;
}
export interface SeatingOptions {
  hint?: SeatingArchetype;
  /** Require a real focal instead of falling back to a free wall or window view. */
  requireFocal?: boolean;
}
interface Member { id: string; dims: ProductDims; item: PlacedItem }
interface Focal { wall: WallSegment; point: Vec2; angle: number; items: PlacedItem[]; preference: number; screen?: number }

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const angleOf = (v: Vec2) => Math.atan2(v[0], v[1]);
const at = (wall: WallSegment, along: number, depth: number): Vec2 => [
  wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * depth,
  wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * depth,
];
const pose = (member: Member, point: Vec2, angle: number): PlacedItem => ({
  ...member.item, origin: 'AI', position: { x: point[0], y: 0, z: point[1] }, rotationY: angle,
});
const corners = (input: LayoutInput, item: PlacedItem) =>
  footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));

function freeWallSpans(input: LayoutInput, wall: WallSegment): [number, number][] {
  const spans: [number, number][] = [];
  let cursor = 0;
  for (const opening of input.room.openings.filter((o) => o.wallIndex === wall.index).sort((a, b) => a.offset - b.offset)) {
    if (opening.offset > cursor) spans.push([cursor, opening.offset]);
    cursor = Math.max(cursor, opening.offset + opening.width);
  }
  if (cursor < wall.length) spans.push([cursor, wall.length]);
  return spans;
}

function membersOf(input: LayoutInput): Member[] {
  const members = new Map(input.scene.items.map((item) => [item.id, item]));
  for (const r of input.requests) {
    const old = members.get(r.itemId);
    members.set(r.itemId, old?.productId === r.productId ? { ...old, anchor: r.anchor, variantId: r.variantId, assetVersion: r.assetVersion } : {
      id: r.itemId, productId: r.productId, variantId: r.variantId, assetVersion: r.assetVersion,
      anchor: r.anchor, origin: 'AI', position: { x: 0, y: 0, z: 0 }, rotationY: 0,
    });
  }
  return [...members.values()].flatMap((item) => {
    const dims = input.products.get(item.productId);
    return dims ? [{ id: item.id, item, dims }] : [];
  }).sort((a, b) => lexical(a.id, b.id));
}

/** Wall-supported focals; a saved, non-requested focal is never moved. Non-cardinal walls use the general solver. */
function focalCandidates(input: LayoutInput, members: Member[], options: SeatingOptions): Focal[] {
  const requests = new Set(input.requests.map((r) => r.itemId));
  const walls = wallsOf(input.room.floorPolygon).filter((w) => Math.min(Math.abs(w.dir[0]), Math.abs(w.dir[1])) < 1e-6);
  const focals = members.filter((m) => (m.item.anchor === 'FLOOR' || m.item.anchor === 'WALL') && ['tv-unitesi', 'televizyon'].includes(m.dims.categorySlug ?? ''));
  const result: Focal[] = [];
  for (const m of focals) {
    if (requests.has(m.id) && m.item.origin === 'MANUAL' && !input.allowMoveManual) continue;
    const movable = requests.has(m.id) && (m.item.origin !== 'MANUAL' || input.allowMoveManual);
    if (movable && (m.item.config || m.item.runId || m.item.compositionId || m.item.host)) continue;
    const children = members.filter((child) => child.item.parentItemId === m.id);
    // Saved surface groups are indivisible, just like the ordinary solver's transactions.
    if (movable && children.some((child) => !requests.has(child.id) || (child.item.origin === 'MANUAL' && !input.allowMoveManual))) continue;
    const screen = [m, ...children].find((child) => child.dims.categorySlug === 'televizyon')?.dims.width;
    for (const wall of walls) {
      const angle = angleOf(wall.inwardNormal);
      const old: Vec2 = [m.item.position.x, m.item.position.z];
      const along = dot([old[0] - wall.start[0], old[1] - wall.start[1]], wall.dir);
      const depth = dot([old[0] - wall.start[0], old[1] - wall.start[1]], wall.inwardNormal);
      if (!movable && (Math.abs(depth - m.dims.depth / 2) > 0.15 || Math.cos(placedItemRotationY(m.item, input.room.floorPolygon) - angle) < 0.999)) continue;
      const point = movable ? at(wall, wall.length / 2, m.dims.depth / 2 + 0.03) : old;
      const focal = movable ? pose(m, point, angle) : m.item;
      if (movable && m.item.anchor === 'WALL') {
        focal.wallIndex = wall.index;
        focal.position.y = m.item.position.y > 0 ? m.item.position.y : defaultWallMountHeight(m.dims.categorySlug, m.dims.height, input.room.ceilingHeight);
      }
      const items = movable ? [focal] : [];
      for (const child of children) {
        if (!movable) continue;
        // Keep the rigid host/guest transform (including the catalogue height), not an old world-space TV pose.
        const delta = angle - placedItemRotationY(m.item, input.room.floorPolygon);
        const dx = child.item.position.x - old[0], dz = child.item.position.z - old[1];
        items.push({ ...child.item, origin: 'AI', position: {
          x: point[0] + dx * Math.cos(delta) + dz * Math.sin(delta),
          y: child.item.position.y,
          z: point[1] - dx * Math.sin(delta) + dz * Math.cos(delta),
        }, rotationY: placedItemRotationY(child.item, input.room.floorPolygon) + delta });
      }
      result.push({ wall, point, angle, items, screen: screen === undefined ? undefined : screen / 0.87,
        preference: Math.abs(depth - m.dims.depth / 2) < 0.15 && along >= 0 && along <= wall.length ? 0 : 8 });
    }
  }
  // Captured fireplaces remain obstacles, and their centre supplies the axis. No fabricated catalogue category.
  for (const captured of effectiveCapturedObjects(input.room, input.scene).filter((c) => c.category === 'climate.fireplace' || c.category === 'fireplace')) {
    const wall = [...walls].sort((a, b) => Math.abs(dot([captured.position.x - a.start[0], captured.position.z - a.start[1]], a.inwardNormal))
      - Math.abs(dot([captured.position.x - b.start[0], captured.position.z - b.start[1]], b.inwardNormal)))[0];
    if (wall) result.push({ wall, point: [captured.position.x, captured.position.z], angle: angleOf(wall.inwardNormal), items: [], preference: -0.5 });
  }
  if (result.length || focals.length || options.requireFocal) return result;
  const longest = Math.max(0, ...walls.flatMap((w) => freeWallSpans(input, w).map(([a, b]) => b - a)));
  for (const wall of walls) {
    const windows = input.room.openings.filter((o) => o.wallIndex === wall.index && o.type === 'WINDOW');
    for (const [a, b] of freeWallSpans(input, wall)) result.push({ wall, point: at(wall, (a + b) / 2, 0), angle: angleOf(wall.inwardNormal), items: [], preference: longest - (b - a) });
    for (const window of windows) result.push({ wall, point: at(wall, window.offset + window.width / 2, 0), angle: angleOf(wall.inwardNormal), items: [], preference: 0.25 });
  }
  return result;
}

interface Formation { archetype: SeatingArchetype; far?: Member; left?: Member; right?: Member }
function formations(seats: Member[]): Formation[] {
  if (seats.length === 1) return [{ archetype: 'single', far: seats[0] }];
  if (seats.length === 2) return [
    ...seats.flatMap((far, i): Formation[] => [
      { archetype: 'L', far, left: seats[1 - i] }, { archetype: 'L', far, right: seats[1 - i] },
    ]),
    { archetype: 'facing', left: seats[0], right: seats[1] },
    { archetype: 'facing', left: seats[1], right: seats[0] },
  ];
  if (seats.length === 3) return seats.flatMap((far, i) => {
    const sides = seats.filter((s) => s !== far);
    const archetype = i === 0 ? 'U' : 'U-open';
    return [
      { archetype, far, left: sides[0], right: sides[1] },
      { archetype, far, left: sides[1], right: sides[0] },
    ];
  });
  return [];
}

/** Pure, bounded enumeration of the best 16 candidates. Never edits input, resizes SKUs or calls the general solver. */
export function seatingArchetypes(input: LayoutInput, options: SeatingOptions = {}): SeatingCandidate[] {
  if (input.room.floorPolygon.length > 64 || validatePolygon(input.room.floorPolygon).length || signedArea(input.room.floorPolygon) <= 0) return [];
  if (input.requests.length > 64 || new Set(input.requests.map((r) => r.itemId)).size !== input.requests.length) return [];
  if ([...input.products.values()].some((d) => ![d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0))) return [];
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return [];
  const members = membersOf(input), byId = new Map(members.map((m) => [m.id, m]));
  const group = detectGroups(members.map((m) => ({ id: m.id, productId: m.item.productId, anchor: m.item.anchor })), input.products, parsed.data.items)
    .find((g) => g.type === 'seating');
  if (!group) return [];
  const seats = members.filter((m) => m.item.anchor === 'FLOOR' && ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk'].includes(m.dims.categorySlug ?? ''))
    .sort((a, b) => b.dims.width * b.dims.depth - a.dims.width * a.dims.depth || lexical(a.id, b.id));
  const table = members.find((m) => m.dims.categorySlug === 'sehpa');
  const rug = members.find((m) => m.dims.categorySlug === 'hali');
  const sides = members.filter((m) => m.item.anchor === 'FLOOR' && m.dims.categorySlug === 'yan-sehpa');
  const moving = [...seats, ...(table ? [table] : []), ...(rug ? [rug] : []), ...sides];
  const requests = new Set(input.requests.map((r) => r.itemId));
  if (moving.some((m) => !requests.has(m.id) || (m.item.origin === 'MANUAL' && !input.allowMoveManual))) return [];
  if (moving.some((m) => m.item.anchor !== 'FLOOR' || !(m.dims.allowedAnchors ?? [m.dims.anchorType]).includes('FLOOR'))) return [];
  if (moving.some((m) => m.item.config || m.item.runId || m.item.compositionId || m.item.host)) return [];
  if (moving.some((m) => input.scene.items.some((child) => child.parentItemId === m.id))) return [];
  const fixed = input.scene.items.filter((i) => !requests.has(i.id));
  const widths = [0.9, 0.8, 0.7, 0.6];
  // The main path must reach beyond the door swing into the room, not just connect nearby openings.
  const grids = widths.map((width) => createWalkwayGrid(input.room.floorPolygon, input.room.openings, width));
  const proposed: SeatingCandidate[] = [];
  const roomBox = aabbOf(input.room.floorPolygon);
  if (Math.ceil((roomBox.maxX - roomBox.minX) / 0.1) * Math.ceil((roomBox.maxZ - roomBox.minZ) / 0.1) > 250_000) return [];
  const walls = wallsOf(input.room.floorPolygon);
  const sliding = slidingDoorIds(input.room, input.scene, input.products);
  const doorArcs = input.room.openings.filter((o) => o.type === 'DOOR' && !sliding.has(o.id)).flatMap((opening) => {
    const arc = doorSwingPolygon(input.room.floorPolygon, opening, 16);
    if (!arc) return [];
    const hinge = arc[0]!, factor = (opening.width + 0.05) / opening.width;
    return [arc.map((p): Vec2 => [hinge[0] + (p[0] - hinge[0]) * factor, hinge[1] + (p[1] - hinge[1]) * factor])];
  });
  // Share geometry across mirrored formations and slides. Full scene validation and raster work
  // happen only after cheap geometric rejection and score ordering, never in the enumeration loop.
  const shapes = new Map<string, Vec2[]>();
  const shapeOf = (item: PlacedItem): Vec2[] => {
    const key = `${item.id}:${item.position.x}:${item.position.z}:${item.rotationY}`;
    let shape = shapes.get(key);
    if (!shape) { shape = corners(input, item); shapes.set(key, shape); }
    return shape;
  };
  const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== 'hali';
  if (fixed.some((item) => !input.products.has(item.productId))) return [];
  const stationary = [
    ...fixed.filter(isSolid).map(shapeOf),
    ...effectiveCapturedObjects(input.room, input.scene).filter(isCapturedFloorObstacle).map((c) => footprintCorners({
      cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY,
    })),
    ...(input.room.structures ?? []).map(structureCorners),
  ];
  const fits = (items: PlacedItem[]) => {
    if (items.some((item) => !footprintInsidePolygon(shapeOf(item), input.room.floorPolygon))) return false;
    const solid = items.filter(isSolid).map(shapeOf);
    return solid.every((shape, i) => !stationary.some((other) => convexPolygonsOverlap(shape, other))
      && !solid.slice(i + 1).some((other) => convexPolygonsOverlap(shape, other)));
  };
  const maxSlide = Math.min(8, Math.hypot(roomBox.maxX - roomBox.minX, roomBox.maxZ - roomBox.minZ));
  for (const focal of focalCandidates(input, members, options)) for (const formation of formations(seats)) {
    // Rotate the catalogue table/rug independently by quarter turns: the owner's narrow rug needs its long side along the axis.
    for (const tableTurn of [0, Math.PI / 2]) for (const rugTurn of rug ? [0, Math.PI / 2] : [0]) {
      const tw = table?.dims.width ?? 0.9, td = table?.dims.depth ?? 0.5;
      const hx = (tableTurn ? td : tw) / 2, hz = (tableTurn ? tw : td) / 2;
      for (const gap of [0.4, 0.45]) for (let slide = 1.4; slide <= maxSlide; slide += 0.2) {
        const origin: Vec2 = [focal.point[0] + focal.wall.inwardNormal[0] * slide, focal.point[1] + focal.wall.inwardNormal[1] * slide];
        const local = (x: number, z: number): Vec2 => [
          origin[0] + focal.wall.dir[0] * x + focal.wall.inwardNormal[0] * z,
          origin[1] + focal.wall.dir[1] * x + focal.wall.inwardNormal[1] * z,
        ];
        // Keep both side seats on one conversation line. Long sofas would clip the
        // far sofa's corners if all three centres were aligned exactly with the table.
        const sideWidth = Math.max(formation.left?.dims.width ?? 0, formation.right?.dims.width ?? 0);
        const sideZ = formation.far ? Math.min(0, hz + gap - sideWidth / 2 - 0.05) : 0;
        const placedSeats: PlacedItem[] = [];
        if (formation.far) placedSeats.push(pose(formation.far, local(0, hz + gap + formation.far.dims.depth / 2), focal.angle + Math.PI));
        if (formation.left) placedSeats.push(pose(formation.left, local(-hx - gap - formation.left.dims.depth / 2, sideZ), angleOf(focal.wall.dir)));
        if (formation.right) placedSeats.push(pose(formation.right, local(hx + gap + formation.right.dims.depth / 2, sideZ), angleOf([-focal.wall.dir[0], -focal.wall.dir[1]])));
        const items = [...focal.items, ...placedSeats];
        if (table) items.push(pose(table, origin, focal.angle + tableTurn));
        let rugPenalty = 0;
        if (rug) {
          const rugItem = pose(rug, origin, focal.angle + rugTurn);
          const rugShape = shapeOf(rugItem);
          // Front leg points, inset 10 cm from the seat front and 15% from each arm. No catalogue resizing.
          const allFrontLegsCovered = placedSeats.every((seat) => {
            const d = input.products.get(seat.productId)!, angle = seat.rotationY;
            return [-0.35, 0.35].every((arm) => pointInPolygon([
              seat.position.x + Math.sin(angle) * (d.depth / 2 - 0.1) + Math.cos(angle) * d.width * arm,
              seat.position.z + Math.cos(angle) * (d.depth / 2 - 0.1) - Math.sin(angle) * d.width * arm,
            ], rugShape));
          });
          if (!allFrontLegsCovered) rugPenalty += 1;
          const footprint = aabbOf([...placedSeats.flatMap((s) => shapeOf(s)), ...(table ? shapeOf(items.find((i) => i.id === table.id)!) : [])]);
          const rb = aabbOf(rugShape);
          rugPenalty += Math.max(0, rb.maxX - rb.minX - (footprint.maxX - footprint.minX + 0.3));
          rugPenalty += Math.max(0, rb.maxZ - rb.minZ - (footprint.maxZ - footprint.minZ + 0.3));
          items.push(rugItem);
        }
        // End tables stay by arms, at 5 cm. Try both arms before rejecting a formation.
        let sideFailed = false;
        for (const side of sides) {
          let chosen: PlacedItem | undefined;
          for (const seat of placedSeats) for (const sign of [-1, 1]) {
            if (chosen) continue;
            const d = input.products.get(seat.productId)!, angle = seat.rotationY;
            const offset = (d.width + side.dims.width) / 2 + 0.05;
            const candidate = pose(side, [seat.position.x + sign * Math.cos(angle) * offset, seat.position.z - sign * Math.sin(angle) * offset], angle);
            if (fits([...items, candidate])) chosen = candidate;
          }
          if (!chosen) { sideFailed = true; break; }
          items.push(chosen);
        }
        if (sideFailed) continue;
        const scene: SceneDocument = { ...input.scene, items: [...fixed, ...items] };
        if (items.some((item) => Math.abs(Math.sin(placedItemRotationY(item, input.room.floorPolygon) * 2)) > 1e-6)) continue;
        if (!fits(items)) continue;
        if (scene.items.some((item) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== 'hali'
          && doorArcs.some((arc) => convexPolygonsOverlap(shapeOf(item), arc)))) continue;
        let windowPenalty = 0, windowBlocked = false;
        for (const opening of input.room.openings.filter((o) => o.type === 'WINDOW')) {
          const wall = walls[opening.wallIndex];
          if (!wall) { windowBlocked = true; break; }
          const windowZone = (depth: number, extra: number) => {
            const point = at(wall, opening.offset + opening.width / 2, depth / 2);
            return footprintCorners({ cx: point[0], cz: point[1], width: opening.width + extra, depth, rotationY: angleOf(wall.inwardNormal) });
          };
          const access = windowZone(0.3, 0.2), light = windowZone(0.9, 0.3);
          for (const item of scene.items.filter((i) => i.anchor === 'FLOOR' && input.products.get(i.productId)?.categorySlug !== 'hali')) {
            const shape = shapeOf(item);
            const dims = input.products.get(item.productId)!;
            if (convexPolygonsOverlap(shape, access)) windowBlocked = true;
            if (!convexPolygonsOverlap(shape, light)) continue;
            if (dims.height >= 1.4) windowBlocked = true;
            else if (dims.height > opening.sillHeight - 0.1) windowPenalty += 0.3;
          }
        }
        if (windowBlocked) continue;
        const far = formation.far && placedSeats.find((i) => i.id === formation.far!.id);
        const distance = far ? Math.hypot(far.position.x - focal.point[0], far.position.z - focal.point[1]) : slide;
        if (focal.screen && (distance < 1.2 * focal.screen || distance > 3.5 * focal.screen)) continue;
        const min = focal.screen ? 1.5 * focal.screen : 2, max = focal.screen ? 2.5 * focal.screen : 3;
        const distancePenalty = Math.max(0, min - distance, distance - max);
        const symmetry = placedSeats.reduce((sum, item) => {
          const d = input.products.get(item.productId)!;
          return sum + dot([item.position.x - origin[0], item.position.z - origin[1]], focal.wall.dir) * d.width * d.depth;
        }, 0);
        // Two sofas plus a chair: keep the main sofa and chair opposite each other,
        // with the smaller sofa at the far end (the owner's U-open composition).
        const sofas = seats.filter((seat) => ['kanepe', 'moduler-kanepe'].includes(seat.dims.categorySlug ?? ''));
        const preferredFar = seats.length === 3 && sofas.length === 2 ? sofas[1] : seats[0];
        const centre: Vec2 = [(roomBox.minX + roomBox.maxX) / 2, (roomBox.minZ + roomBox.maxZ) / 2];
        const centreDistance = Math.hypot(origin[0] - centre[0], origin[1] - centre[1]);
        proposed.push({ archetype: formation.archetype, items, focal: focal.point, wallIndex: focal.wall.index, walkwayWidthM: 0,
          score: centreDistance * 2 + distancePenalty + Math.abs(symmetry) * 0.1 + windowPenalty + focal.preference + rugPenalty
            + (formation.far === preferredFar ? 0 : 3)
            + (seats.length === 3 && formation.right === seats[0] ? 1.5 : 0)
            + (formation.archetype === 'facing' ? 0.1 : 0) + (options.hint && options.hint !== formation.archetype ? 0.05 : 0) });
      }
    }
  }
  // A score without the nonnegative path penalty is a lower bound. Once it exceeds
  // the retained worst score, no later proposal can enter the top 16.
  const accepted: SeatingCandidate[] = [];
  const cellCaches = grids.map(() => new Map<Vec2[], Int32Array>());
  for (const candidate of proposed.sort((a, b) => a.score - b.score)) {
    if (accepted.length === 16 && candidate.score > accepted[15]!.score) break;
    const obstacles = [...stationary, ...candidate.items.filter(isSolid).map(shapeOf)];
    const width = widths.find((_, i) => {
      const grid = grids[i]!, mask = grid.freeMask(), cache = cellCaches[i]!;
      for (const obstacle of obstacles) {
        let cells = cache.get(obstacle);
        if (!cells) { cells = grid.obstacleCells(obstacle); cache.set(obstacle, cells); }
        for (const cell of cells) mask[cell] = 0;
      }
      return grid.unreachable(mask).length === 0;
    });
    if (width === undefined) continue;
    const scored = { ...candidate, walkwayWidthM: width, score: candidate.score + (0.9 - width) * 10 };
    if (accepted.length === 16 && scored.score >= accepted[15]!.score) continue;
    const scene = { ...input.scene, items: [...fixed, ...candidate.items] };
    if (!validateScene(input.room, scene, input.products, { skipWalkway: true }).ok) continue;
    accepted.push(scored);
    accepted.sort((a, b) => a.score - b.score);
    if (accepted.length > 16) accepted.pop();
  }
  return accepted;
}

