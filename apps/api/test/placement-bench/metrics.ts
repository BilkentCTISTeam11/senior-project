import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import {
  aabbOf, wallsOf, COHESION_LIMITS, convexPolygonsOverlap, createWalkwayGrid, productKind, footprintCorners, footprintOf, groupCohesion, layoutFloorObstacles, layoutQuality,
  placedItemRotationY, polygonDistance, validateScene, type CohesionTrace, type LayoutInput, type ProductDims,
} from '@keyif/scene-engine';
import type { BenchScene } from './scenes';

const seats = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'puf', 'armut-koltuk']);
const issueKey = (i: { code: string; itemIds: string[] }) => `${i.code}:${[...i.itemIds].sort().join(',')}`;
const counts = (items: PlacedItem[]) => JSON.stringify([...items.reduce((m, i) => m.set(i.productId, (m.get(i.productId) ?? 0) + 1), new Map<string, number>())].sort());
const pose = (i: PlacedItem) => JSON.stringify([i.productId, i.anchor, i.position, i.rotationY, i.parentItemId ?? null, i.wallIndex ?? null]);
export const THRESHOLDS = {
  hard: { newValidatorBlocks: 0, fixedMovementM: 0, requiredAccessM: 0.6, preserveRearrangeProductsAndCounts: true, unplacedNeedsReason: true },
  comfort: { walkwayM: 0.9, coffeeGapM: [0.35, 0.5], focalGapM: [1.5, 3.5], focalAngleDeg: 30, unnecessaryMovementM: 0.5, useZoneIntrusionM2: 0.05 },
  caveats: ['Existing validator treats windows as hard reachability targets; F0 reports this unchanged.', 'The 10 cm walkway raster measures entrance-to-interior (1.2 m depth) as well as every opening.', 'Comfort scores are diagnostic and never reject a proposal.'],
};

/** Measurement-only extension: the production raster normally returns early for a lone entry.
 * Reuse its free mask and test a connected cell >=1.2 m inside the entry wall, without changing walkway.ts.
 */
function entryReachesInterior(room: BenchScene['room'], mask: Uint8Array, width: number): boolean {
  const entry = room.openings.find((o) => o.type === 'DOOR');
  if (!entry) return true;
  const wall = wallsOf(room.floorPolygon)[entry.wallIndex]!, box = aabbOf(room.floorPolygon), cell = 0.1;
  const cols = Math.max(1, Math.ceil((box.maxX - box.minX) / cell)), rows = Math.max(1, Math.ceil((box.maxZ - box.minZ) / cell));
  const x = wall.start[0] + wall.dir[0] * (entry.offset + entry.width / 2) + wall.inwardNormal[0] * width / 2;
  const z = wall.start[1] + wall.dir[1] * (entry.offset + entry.width / 2) + wall.inwardNormal[1] * width / 2;
  const ci = Math.floor((x - box.minX) / cell), cj = Math.floor((z - box.minZ) / cell);
  let start = -1, best = Infinity;
  const radius = Math.ceil((width / 2 + cell) / cell) + 1;
  for (let dj = -radius; dj <= radius; dj++) for (let di = -radius; di <= radius; di++) {
    const i = ci + di, j = cj + dj, k = j * cols + i, distance = di * di + dj * dj;
    if (i >= 0 && j >= 0 && i < cols && j < rows && mask[k] && distance < best) { start = k; best = distance; }
  }
  if (start < 0) return false;
  const seen = new Uint8Array(mask.length), queue = [start]; seen[start] = 1;
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head]!, i = k % cols, j = (k - i) / cols;
    const px = box.minX + (i + .5) * cell, pz = box.minZ + (j + .5) * cell;
    if ((px - wall.start[0]) * wall.inwardNormal[0] + (pz - wall.start[1]) * wall.inwardNormal[1] >= 1.2) return true;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj, next = nj * cols + ni;
      if (ni >= 0 && nj >= 0 && ni < cols && nj < rows && mask[next] && !seen[next]) { seen[next] = 1; queue.push(next); }
    }
  }
  return false;
}

export function measure(
  scene: BenchScene, before: SceneDocument, after: SceneDocument, products: Map<string, ProductDims>,
  relations: unknown, unplaced: { itemId?: string | null; reason: string }[], completed: boolean, placedIds?: ReadonlySet<string>,
) {
  const input: LayoutInput = { room: scene.room, scene: before, products, fixtures: new Map(), requests: [], relations };
  const initial = validateScene(scene.room, before, products), validation = validateScene(scene.room, after, products);
  const initialIssues = new Set(initial.issues.map(issueKey));
  const newBoundary = validation.issues.filter((i) => ['ROOM_BOUNDARY', 'VERTICAL_BOUNDARY'].includes(i.code) && !initialIssues.has(issueKey(i)));
  const initialBlocks = new Set(initial.issues.filter((i) => i.severity === 'BLOCK').map(issueKey));
  const newBlocks = validation.issues.filter((i) => i.severity === 'BLOCK' && !initialBlocks.has(issueKey(i)));
  const physical = (value: SceneDocument) => {
    const issues = validateScene(scene.room, value, products).issues.filter((i) => /OVERLAP|COLLISION|CLASH/.test(i.code)).map(issueKey);
    // The validator's floor/rug/tucked-chair exceptions remain authoritative. Check other anchor pairs in 3D too.
    for (let a = 0; a < value.items.length; a++) for (let b = a + 1; b < value.items.length; b++) {
      const first = value.items[a]!, second = value.items[b]!, ad = products.get(first.productId), bd = products.get(second.productId);
      if (!ad || !bd || first.anchor === 'FLOOR' && second.anchor === 'FLOOR' || first.parentItemId === second.id || second.parentItemId === first.id) continue;
      if (productKind(ad, first.anchor) === 'rug' || productKind(bd, second.anchor) === 'rug') continue;
      if (Math.min(first.position.y + ad.height, second.position.y + bd.height) - Math.max(first.position.y, second.position.y) <= 1e-6) continue;
      if (convexPolygonsOverlap(footprintCorners(footprintOf(first, ad, scene.room.floorPolygon)), footprintCorners(footprintOf(second, bd, scene.room.floorPolygon)))) issues.push(`PHYSICAL_CLASH:${[first.id, second.id].sort().join(',')}`);
    }
    return new Set(issues);
  };
  const initialPhysical = physical(before), newPhysical = [...physical(after)].filter((key) => !initialPhysical.has(key));
  const finalById = new Map(after.items.map((i) => [i.id, i]));
  const fixed = scene.flow === 'A' ? [] : before.items;
  const movedFixed = fixed.filter((i) => !finalById.has(i.id) || pose(i) !== pose(finalById.get(i.id)!)).map((i) => i.id);
  const obstacles = layoutFloorObstacles(input, after);
  let walkwayWidthM = 0, inaccessibleOpeningIds: string[] = [];
  for (const width of [0.9, 0.8, 0.7, 0.6]) {
    const grid = createWalkwayGrid(scene.room.floorPolygon, scene.room.openings, width), mask = grid.freeMask();
    for (const obstacle of obstacles) for (const cell of grid.obstacleCells(obstacle)) mask[cell] = 0;
    const blocked = grid.unreachable(mask);
    if (!entryReachesInterior(scene.room, mask, width)) blocked.push(scene.room.openings.find((o) => o.type === 'DOOR')!.id);
    if (width === 0.6) inaccessibleOpeningIds = blocked;
    if (!blocked.length && !walkwayWidthM) walkwayWidthM = width;
  }
  const missing = scene.flow === 'A' ? before.items.filter((i) => !finalById.has(i.id)) : [];
  const mandatory = {
    proposalProduced: completed,
    noNewOutOfBounds: newBoundary.length === 0,
    noNewPhysicalOverlap: newPhysical.length === 0,
    noNewHardViolation: newBlocks.length === 0,
    openingAccess: inaccessibleOpeningIds.length === 0,
    fixedItemsUnchanged: movedFixed.length === 0,
    rearrangeProductsAndCounts: scene.flow !== 'A' || counts(before.items) === counts(after.items),
    unplacedHaveReasons: unplaced.every((u) => !!u.reason) && (scene.items.length <= (placedIds?.size ?? after.items.length - fixed.length) || unplaced.length > 0) && missing.every((i) => unplaced.some((u) => u.itemId === i.id && !!u.reason)),
  };
  const placed = after.items.filter((i) => placedIds ? placedIds.has(i.id) : !fixed.some((f) => f.id === i.id));
  const quality = layoutQuality(input, { scene: after, placed });
  const trace: CohesionTrace[] = [];
  const relationItems = typeof relations === 'object' && relations !== null && 'items' in relations ? (relations as { items: Parameters<typeof groupCohesion>[2] }).items : [];
  groupCohesion(input, after, relationItems, (entry) => trace.push(entry));
  const shape = (i: PlacedItem) => footprintCorners(footprintOf(i, products.get(i.productId)!, scene.room.floorPolygon));
  const seating = after.items.filter((i) => seats.has(products.get(i.productId)?.categorySlug ?? ''));
  const focals = after.items.filter((i) => ['tv-unitesi', 'televizyon'].includes(products.get(i.productId)?.categorySlug ?? ''));
  const focalPairs = focals.map((focal) => {
    const options = seating.map((seat) => {
      const target = Math.atan2(focal.position.x - seat.position.x, focal.position.z - seat.position.z);
      const delta = target - placedItemRotationY(seat, scene.room.floorPolygon);
      const angleDeg = Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) * 180 / Math.PI;
      const gapM = polygonDistance(shape(seat), shape(focal));
      return { focalId: focal.id, seatId: seat.id, angleDeg, gapM, ok: angleDeg <= 30 && gapM >= 1.5 && gapM <= 3.5 };
    }).sort((a, b) => Number(b.ok) - Number(a.ok) || a.angleDeg - b.angleDeg || a.seatId.localeCompare(b.seatId));
    return options[0] ?? { focalId: focal.id, seatId: null, angleDeg: null, gapM: null, ok: false };
  });
  // Measurement-only correction: replace each focal predicate using the best-facing seat of that group.
  const corrected = trace.map((t) => t.predicate === 'focal' ? { ...t, ok: focalPairs.find((p) => p.focalId === t.member)?.ok ?? t.ok } : t);
  const groups = new Map<string, CohesionTrace[]>();
  for (const t of corrected) { const key = `${t.group}:${t.anchor}`; groups.set(key, [...(groups.get(key) ?? []), t]); }
  const groupShares = [...groups.values()].map((entries) => entries.filter((t) => t.ok).length / entries.length);
  const coffee = after.items.find((i) => products.get(i.productId)?.categorySlug === 'sehpa');
  const coffeeAccess = coffee ? seating.map((seat) => ({ seatId: seat.id, gapM: polygonDistance(shape(seat), shape(coffee)) })) : [];
  const movement = scene.flow === 'A' ? before.items.flatMap((item) => {
    const next = finalById.get(item.id);
    if (!next) return [];
    return [{ itemId: item.id, metres: Math.hypot(next.position.x - item.position.x, next.position.z - item.position.z), rotationRad: Math.abs(Math.atan2(Math.sin(next.rotationY - item.rotationY), Math.cos(next.rotationY - item.rotationY))) }];
  }) : [];
  return {
    mandatory, passed: Object.values(mandatory).every(Boolean), initialBlockCount: initialBlocks.size,
    newBoundaryKeys: newBoundary.map(issueKey), newPhysicalOverlapKeys: newPhysical, newBlocks: newBlocks.map((i) => ({ code: i.code, itemIds: i.itemIds })), movedFixedIds: movedFixed, inaccessibleOpeningIds,
    balconyAccessible: scene.balconyOpeningIds.every((id) => !inaccessibleOpeningIds.includes(id)),
    metrics: { placedRatio: placed.length / Math.max(1, scene.items.length), walkwayWidthM,
      groupCohesionBestSeat: groupShares.length ? groupShares.reduce((a, b) => a + b, 0) / groupShares.length : null,
      coffeeAccess, coffeeInComfort: coffeeAccess.filter((p) => p.gapM >= 0.35 && p.gapM <= 0.5).length,
      seatTv: focalPairs, bedNightstand: corrected.filter((t) => t.group === 'bed'),
      unnecessaryMovement: movement.filter((m) => m.metres > 0.5), movement,
      quality, thresholds: { coffeeLegacy: [COHESION_LIMITS.coffeeMinM, COHESION_LIMITS.coffeeMaxM] } },
  };
}
export type Measurements = ReturnType<typeof measure>;
