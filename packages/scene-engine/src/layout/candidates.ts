import { isExternalProductId, type CurtainRail, type PlacedItem, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { minCeilingOverFootprint } from '../ceilingSurface';
import { autoOrderLayer, curtainLayerRole, slotOccupantRole, withCurtainInLayer } from '../curtainLayers';
import { curtainOnRail, railAt, railForWindow, windowRailSpan } from '../curtainRails';
import { aabbOf, distancePointToSegment, footprintCorners, placedItemRotationY } from '../geometry';
import { drapeOf } from '../drape';
import { defaultWallMountHeight } from '../mountRules';
import { findFreeOffsetOnWall } from '../openings';
import { pointInPolygon, wallsOf, type WallSegment } from '../polygon';
import { floorElevationAt } from '../raisedAreas';
import { floorYForFootprint } from '../floorPlacement';
import { isRecessGuest, recessGeometry } from '../recessPlacement';
import { snapFootprintToWalls } from '../snap';
import { angleError, besidePoint, CURTAIN_STRIP_LARGE_M2, curtainStandoff, curtainStrips, f3Target, pointPinned, reachesWindow } from './scoring';
import { structureFaces } from '../structures';
import { guestBaseY, itemSurfaceSupport, surfaceSpot } from '../surfacePlacement';
import { footprintOf, productKind } from '../validation';
import { alongWall, nearestMountWall, wallMountPoint } from '../wallMount';
import { aimAlong, centeredOpening, namedWallOf, PAIR_OFFSETS, pairGeometry, preferredFacingAngle, wallFacePoint, type EffectiveRelation } from './effective';
import { layoutKinds } from './kinds';
import type { LayoutRelations } from './relations';
import type { LayoutInput, LayoutRequest } from './types';

export type LayoutCandidate = { item: PlacedItem; rail?: CurtainRail };

/**
 * Per-request generation bound. This only bounds the cheap geometric enumeration; the number of
 * candidates that get a full validation is bounded separately (and much lower) by
 * `LAYOUT_LIMITS.perItem` in the solver, so cheap pre-filter rejections never use up that budget.
 */
const MAX_CANDIDATES = 16_384;
/** Floor sampling pitch in metres. */
const GRID = 0.25;
const TAU = Math.PI * 2;
const QUARTER_TURNS = [0, Math.PI / 2, Math.PI, Math.PI * 1.5];
const HALF_TURNS = [Math.PI, Math.PI * 1.5];

/** Bounding-box centre is also well-defined for a concave zone; candidates still undergo validation. */
function centre(points: readonly Vec2[]): Vec2 {
  const bounds = aabbOf(points);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

/** Preferred XZ point; support/window operators have their own dedicated generation branches. */
export function relationPoint(
  input: LayoutInput,
  scene: SceneDocument,
  relation: EffectiveRelation,
  relations: LayoutRelations,
): Vec2 {
  const item = (id: string) => scene.items.find((entry) => entry.id === id);
  const request = input.requests.find((entry) => entry.itemId === relation.item);
  const dims = request && input.products.get(request.productId);
  if (relation.pair && dims) {
    const pair = pairGeometry(input, scene, relation.pair, dims);
    if (pair) return pair.points[0]!;
    // AI-19 review 8: a flanking seat whose main seat is not placed falls back to the TV's front point.
    if (relation.pair.rule === 'flank' && relation.facing !== undefined) {
      const front = pairGeometry(input, scene, { rule: 'front', target: relation.facing, offsetM: PAIR_OFFSETS.viewGap + dims.depth / 2 }, dims);
      if (front) return front.points[0]!;
    }
  }
  if (relation.beside) {
    const point = besidePoint(input, scene, dims, relation);
    if (point) return point;
  }
  if (relation.under) {
    const points = relation.under.flatMap((id) => {
      const target = item(id);
      const dims = target && input.products.get(target.productId);
      return target && dims
        ? footprintCorners(footprintOf(target, dims, input.room.floorPolygon))
        : [];
    });
    if (points.length) return centre(points);
  }
  if (relation.above) {
    const target = item(relation.above);
    if (target) return [target.position.x, target.position.z];
  }
  const target = relation.centeredOn;
  if (target?.type === 'item') {
    const entry = item(target.itemId);
    if (entry) return [entry.position.x, entry.position.z];
  }
  const zoneId = target?.type === 'zone' ? target.zoneId : relation.zone;
  const zone = relations.zones.find((entry) => entry.id === zoneId);
  return centre(zone?.polygon ?? input.room.floorPolygon);
}

/** Samples are bounded independently of room dimensions, including enormous or impossible inputs. */
function* wallSamples(wall: WallSegment, halfWidth: number, projected?: number, centre = wall.length / 2): Generator<number> {
  if (wall.length + 1e-6 < halfWidth * 2) return;
  const clamp = (along: number) => Math.max(halfWidth, Math.min(wall.length - halfWidth, along));
  centre = clamp(centre);
  yield centre;
  if (projected !== undefined) yield clamp(projected);
  // Sample outward from the centre, so exhausting a bound does not favour the wall's first end.
  for (let i = 1; i <= 255; i++) {
    const delta = i * 0.2;
    if (centre - delta >= halfWidth) yield centre - delta;
    if (centre + delta <= wall.length - halfWidth) yield centre + delta;
    if (delta > Math.max(centre, wall.length - centre)) break;
  }
  yield halfWidth;
  yield wall.length - halfWidth;
}

/**
 * Grid points inside `accept`, centre-out by Euclidean distance from `centre` (Chebyshev rings, each
 * ring sorted by distance, then z, then x). Lazy: the caller stops consuming at its own bound.
 */
function* gridAround(
  area: readonly Vec2[],
  centre: Vec2,
  accept: (point: Vec2) => boolean,
): Generator<Vec2> {
  const bounds = aabbOf(area);
  const columns = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / GRID));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / GRID));
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
  const c0 = clamp(Math.floor((centre[0] - bounds.minX) / GRID), columns - 1);
  const r0 = clamp(Math.floor((centre[1] - bounds.minZ) / GRID), rows - 1);
  const maxRing = Math.max(c0, columns - 1 - c0, r0, rows - 1 - r0);
  for (let ring = 0; ring <= maxRing; ring++) {
    const offsets: Array<[number, number]> = [];
    if (ring === 0) offsets.push([0, 0]);
    else {
      for (let d = -ring; d <= ring; d++) {
        offsets.push([d, -ring], [d, ring]);
        if (Math.abs(d) !== ring) offsets.push([-ring, d], [ring, d]);
      }
    }
    offsets.sort(
      (a, b) => a[0] ** 2 + a[1] ** 2 - (b[0] ** 2 + b[1] ** 2) || a[1] - b[1] || a[0] - b[0],
    );
    for (const [dx, dz] of offsets) {
      const col = c0 + dx,
        row = r0 + dz;
      if (col < 0 || col >= columns || row < 0 || row >= rows) continue;
      const point: Vec2 = [bounds.minX + (col + 0.5) * GRID, bounds.minZ + (row + 0.5) * GRID];
      if (accept(point)) yield point;
    }
  }
}

/**
 * Floor sample order: the preferred point and its immediate neighbourhood, then (when the relation
 * names a zone) the zone's own extent centre-out, then the whole floor centre-out. Everything is
 * centred on `preferred`, so a zone away from the room centre is searched around the zone, not
 * around the room.
 */
function* floorSamples(
  polygon: readonly Vec2[],
  preferred: Vec2,
  zone?: readonly Vec2[],
  extra: readonly Vec2[] = [],
  zoneFirst = false,
): Generator<Vec2> {
  yield preferred;
  // AI-07 E9b.4: the other kind-pair positions (seats around a table) before the neighbourhood of the first one.
  yield* extra;
  // AI-07 E9c (review finding 1): a group position outside the item's model zone goes straight to the zone's own grid (around
  // the group position), so the explicit zone is scored before the admissible-alternatives bound stops the search.
  const skipNeighbourhood = zoneFirst && zone !== undefined && !pointInPolygon(preferred, zone);
  // Nearby offsets matter for rugs and aesthetic relations when their exact centre is obstructed.
  for (const d of skipNeighbourhood ? [] : [0.15, 0.25, 0.5]) {
    for (const [dx, dz] of [
      [-d, 0],
      [d, 0],
      [0, -d],
      [0, d],
    ] as Vec2[])
      yield [preferred[0] + dx, preferred[1] + dz];
  }
  if (zone)
    yield* gridAround(
      zone,
      preferred,
      (point) => pointInPolygon(point, zone) && pointInPolygon(point, polygon),
    );
  yield* gridAround(polygon, preferred, (point) => pointInPolygon(point, polygon));
}

/** Ring pitch and reach (past the host's footprint) of the points tried around a ceiling item's host (AI-07 E6c). */
const ABOVE_PITCH = 0.3;
const ABOVE_REACH = 0.6;

/**
 * Points on rings around the host of an `above` relation, at `ABOVE_PITCH` inside the host's footprint box grown by
 * `ABOVE_REACH`, inside the room, ordered by distance from the host centre, then z, then x (deterministic). The centre itself
 * is left out (the caller yields it first). Empty when the host is not placed yet or has no dims.
 */
function aboveRings(
  input: LayoutInput,
  scene: SceneDocument,
  hostId: string,
  centre: Vec2,
): Vec2[] {
  const host = scene.items.find((entry) => entry.id === hostId);
  const hostDims = host && input.products.get(host.productId);
  if (!host || !hostDims) return [];
  const polygon = input.room.floorPolygon;
  const box = aabbOf(footprintCorners(footprintOf(host, hostDims, polygon)));
  const steps = (reach: number) => Math.max(0, Math.floor(reach / ABOVE_PITCH + 1e-9));
  const left = steps(centre[0] - box.minX + ABOVE_REACH);
  const right = steps(box.maxX + ABOVE_REACH - centre[0]);
  const down = steps(centre[1] - box.minZ + ABOVE_REACH);
  const up = steps(box.maxZ + ABOVE_REACH - centre[1]);
  const offsets: Array<[number, number]> = [];
  for (let i = -left; i <= right; i++)
    for (let j = -down; j <= up; j++) if (i !== 0 || j !== 0) offsets.push([i, j]);
  // Integer offsets keep the order exact: ring distance, then z, then x.
  offsets.sort(
    (a, b) => a[0] ** 2 + a[1] ** 2 - (b[0] ** 2 + b[1] ** 2) || a[1] - b[1] || a[0] - b[0],
  );
  return offsets
    .map(([i, j]): Vec2 => [centre[0] + i * ABOVE_PITCH, centre[1] + j * ABOVE_PITCH])
    .filter((point) => pointInPolygon(point, polygon));
}

/**
 * Walls to try for a WALL item with no explicit wall: the wall `nearestMountWall` prefers first (the
 * historical default), then the rest by distance from the preferred point and index. With a facing
 * target, walls whose inward normal points at the target come first. Pure and deterministic.
 */
function orderedMountWalls(
  walls: readonly WallSegment[],
  preferred: Vec2,
  width: number,
  facing?: PlacedItem,
): WallSegment[] {
  const first = nearestMountWall(walls, preferred, preferred, width);
  const round = (value: number) => Math.round(value * 1e6);
  const keyed = walls.map((wall) => {
    const mid: Vec2 = [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2];
    const mismatch = facing
      ? angleError(
          Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
          Math.atan2(facing.position.x - mid[0], facing.position.z - mid[1]),
        )
      : 0;
    return {
      wall,
      key: [
        facing ? 0 : wall.index === first?.index ? 0 : 1,
        round(mismatch),
        round(distancePointToSegment(preferred, wall.start, wall.end)),
        wall.index,
      ],
    };
  });
  keyed.sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i]! - b.key[i]!;
    return 0;
  });
  return keyed.map((entry) => entry.wall);
}

/** Final value of the generator: whether the generation bound cut a still-productive enumeration. */
export interface CandidateRun {
  truncated: boolean;
}

/**
 * Pure candidate generation. Full-scene validation and scoring belong to the solver. The generator's
 * return value reports whether the `MAX_CANDIDATES` generation bound truncated the enumeration, so the
 * solver can tell "nothing fits" (exhausted) from "stopped looking" (truncated).
 */
/** CV2-23 C0c: the lowest ceiling over the product's footprint at (x, z) (a ceiling item hangs from the lowest face it covers). */
function ceilingOverFootprint(
  room: Parameters<typeof minCeilingOverFootprint>[0],
  x: number,
  z: number,
  dims: { width: number; depth: number },
  rotationY: number,
): number {
  return minCeilingOverFootprint(room, footprintCorners({ cx: x, cz: z, width: dims.width, depth: dims.depth, rotationY }));
}

export function* layoutCandidates(
  input: LayoutInput,
  scene: SceneDocument,
  request: LayoutRequest,
  relation: EffectiveRelation,
  relations: LayoutRelations,
): Generator<LayoutCandidate, CandidateRun> {
  const run: CandidateRun = { truncated: false };
  yield* generate(input, scene, request, relation, relations, run);
  return run;
}

function* generate(
  input: LayoutInput,
  scene: SceneDocument,
  request: LayoutRequest,
  relation: EffectiveRelation,
  relations: LayoutRelations,
  run: CandidateRun,
): Generator<LayoutCandidate> {
  const dims = input.products.get(request.productId);
  if (!dims) return;
  const polygon = input.room.floorPolygon;
  const walls = wallsOf(polygon);
  // PRO-V1-8: a request names no size block; a moved off-platform item keeps the one it has (it is not valid without it).
  const external = isExternalProductId(request.productId) ? input.scene.items.find((i) => i.id === request.itemId)?.external : undefined;
  const base: PlacedItem = {
    id: request.itemId,
    productId: request.productId,
    variantId: request.variantId,
    assetVersion: request.assetVersion,
    anchor: request.anchor,
    origin: 'AI',
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
    ...(external ? { external } : {}),
  };
  const seen = new Set<string>();
  function unique(candidate: LayoutCandidate): LayoutCandidate | null {
    const { position, rotationY } = candidate.item;
    if (![position.x, position.y, position.z, rotationY].every(Number.isFinite)) return null;
    const angle = ((rotationY % TAU) + TAU) % TAU;
    const quantize = (value: number) => Math.round(value * 1e6);
    const key =
      [position.x, position.y, position.z, angle].map(quantize).join(',') +
      `:${candidate.item.wallIndex ?? ''}:${candidate.item.parentItemId ?? ''}`;
    if (seen.has(key)) return null;
    if (seen.size >= MAX_CANDIDATES) {
      run.truncated = true;
      return null;
    }
    seen.add(key);
    return candidate;
  }
  /** True (and marks the run truncated) once the generation bound is reached. */
  function full(): boolean {
    if (seen.size < MAX_CANDIDATES) return false;
    run.truncated = true;
    return true;
  }
  if (relation.pair?.diningSeats) {
    const geometry = pairGeometry(input, scene, relation.pair, dims);
    for (const point of geometry?.points ?? []) {
      if (full()) return;
      const rotationY = preferredFacingAngle(input, scene, relation, dims, point, geometry);
      if (rotationY === undefined) continue;
      const item = { ...base, rotationY, position: { x: point[0], y: 0, z: point[1] } };
      item.position.y = floorYForFootprint(input.room, () => footprintOf(item, dims, polygon));
      const candidate = unique({ item });
      if (candidate) yield candidate;
    }
    return;
  }
  const opening = centeredOpening(input, relation.centeredOn);
  const point = relationPoint(input, scene, relation, relations);
  const shift = opening ? opening.along - alongWall(opening.wall, ...point) : 0;
  const preferred: Vec2 = opening
    ? [point[0] + shift * opening.wall.dir[0], point[1] + shift * opening.wall.dir[1]]
    : point;
  const facing = relation.facing && scene.items.find((item) => item.id === relation.facing);
  /** Relation-derived angles (match a neighbour's orientation, face a target), best first. */
  // AI-07 E9c: a rug under (or at) a group anchor takes the anchor's rotation first, so its long side runs along the sofa or
  // across the bed.
  const rugHost =
    productKind(dims, request.anchor) === 'rug'
      ? (relation.under?.[0] ?? relation.pair?.target)
      : undefined;
  const rugAlign = rugHost && scene.items.find((item) => item.id === rugHost);
  function relationAngles(point: Vec2): number[] {
    const beside =
      relation.beside && scene.items.find((item) => item.id === relation.beside?.itemId);
    const first = beside ? [placedItemRotationY(beside, polygon)] : [];
    // AI-18 F3: an armchair that must not turn its back to its coffee table also tries, right after its neighbour's rotation, the
    // quarter turn of that rotation (of 0 without a neighbour) closest to facing the table: square to the neighbour, never the exact
    // (diagonal) angle, so it does not swing into a walkway; the half-turn mirrors otherwise come only after the whole floor.
    const awayId = f3Target(relation);
    const awayFrom = awayId === undefined ? undefined : scene.items.find((item) => item.id === awayId);
    if (awayFrom) {
      const reference = first[0] ?? 0;
      const towards = Math.atan2(awayFrom.position.x - point[0], awayFrom.position.z - point[1]);
      const delta = Math.atan2(Math.sin(towards - reference), Math.cos(towards - reference));
      first.push(reference + Math.round(delta / (Math.PI / 2)) * (Math.PI / 2));
    }
    if (rugAlign) first.push(placedItemRotationY(rugAlign, polygon));
    if (facing) {
      // AI-19 A: square to the facing target first (a seat or ring armchair looks along its nearest table edge's normal), then the
      // exact angle to the target's centre.
      const preferred = preferredFacingAngle(input, scene, relation, dims!, point);
      if (preferred !== undefined) first.push(preferred);
      first.push(Math.atan2(facing.position.x - point[0], facing.position.z - point[1]));
    }
    else if (relation.faceWall !== undefined && walls[relation.faceWall]) {
      // AI-14 follow-up 1: the TV is not placed yet; turn towards its named wall.
      const target = wallFacePoint(point, walls[relation.faceWall]!);
      first.push(Math.atan2(target[0] - point[0], target[1] - point[1]));
    }
    return first;
  }
  function rotations(point: Vec2): number[] {
    return [...relationAngles(point), ...QUARTER_TURNS];
  }

  if (relation.onWindow) {
    const opening = input.room.openings.find(
      (entry) => entry.id === relation.onWindow && entry.type === 'WINDOW',
    );
    const wall = opening && walls[opening.wallIndex];
    if (!opening || !wall || request.anchor !== 'WALL') return;
    const centreAlong = opening.offset + opening.width / 2;
    let rail = railAt(scene.curtainRails, wall.index, centreAlong);
    const created = !rail;
    if (!rail) {
      const rootId = `layout-rail:${encodeURIComponent(opening.id)}:${encodeURIComponent(request.itemId)}`;
      let id = rootId;
      for (let suffix = 1; scene.curtainRails?.some((entry) => entry.id === id); suffix++)
        id = `${rootId}:${suffix}`;
      rail = railForWindow(opening, wall, input.room, id);
    }
    // AI-07 E6c: exactly one candidate, at the requested alignment. Candidate order cannot make a pair (the first, perfect,
    // candidate always wins), so a left/right pair is two relations aligned `start` and `end` on the same rail.
    // `start`/`end` are the ends of this window's own span on the rail (review F2), not of a longer rail.
    const align = relation.onWindowAlign ?? 'centre';
    const span = windowRailSpan(rail, opening);
    const along =
      align === 'start'
        ? span.start + dims.width / 2
        : align === 'end'
          ? span.end - dims.width / 2
          : centreAlong;
    // CV2-21 (R10): on a layered rail the curtain takes the auto-order free layer (a tül behind, a fon in front) and the candidate
    // carries the rail with that slot set; with no free layer the rail is full and the window offers no candidate (existing curtains
    // are never moved). A rail without `layers` is exactly as before (layer 0, no rail in the candidate unless created).
    let layer = 0;
    if (rail.layers) {
      const free = autoOrderLayer(rail, curtainLayerRole(dims), slotOccupantRole(scene, input.products));
      if (free === null) return;
      layer = free;
      rail = withCurtainInLayer(rail, free, request.itemId);
    }
    const position = curtainOnRail(rail, wall, along, dims.height, rail.height, 0, layer);
    const candidate = unique({
      item: {
        ...base,
        wallIndex: wall.index,
        position: { x: position.x, y: position.y, z: position.z },
      },
      ...(created || rail.layers ? { rail } : {}),
    });
    if (candidate) yield candidate;
    return;
  }

  if (request.anchor === 'SURFACE') {
    const host = scene.items.find((entry) => entry.id === relation.onSurface);
    const hostDims = host && input.products.get(host.productId);
    if (!host || !hostDims) return;
    const guest = { ...base, parentItemId: host.id };
    const angle = placedItemRotationY(host, polygon);
    const lockRotation = drapeOf(dims) !== null || base.fold === true;
    const spot = surfaceSpot(host, hostDims, guest, dims, polygon);
    if (spot) {
      const candidate = unique({
        item: { ...guest, position: spot.position, rotationY: spot.rotationY },
      });
      if (candidate) yield candidate;
    }
    // Even when surfaceSpot's first supported spot is occupied, test the other host-local cells.
    // Support is checked at each probe using the same map/recess policies as scene validation.
    for (let row = 0; row < 16; row++)
      for (let col = 0; col < 16; col++) {
        const lx = ((col + 0.5) / 16 - 0.5) * hostDims.width;
        const lz = ((row + 0.5) / 16 - 0.5) * hostDims.depth;
        const x = host.position.x + lx * Math.cos(angle) + lz * Math.sin(angle);
        const z = host.position.z - lx * Math.sin(angle) + lz * Math.cos(angle);
        // 66-E E3: a draped or folded bedding guest shares its host's rotation: no +pi/2 probe.
        for (const rotationY of lockRotation ? [angle] : [angle, angle + Math.PI / 2]) {
          if (full()) return;
          const probe = { ...guest, rotationY, position: { x, y: 0, z } };
          let y: number;
          if (isRecessGuest(dims)) {
            const support = recessGeometry(host, hostDims, probe, dims, polygon);
            if (!support.supported) continue;
            y = support.baseY;
          } else {
            const support = itemSurfaceSupport(host, hostDims, probe, dims, polygon);
            if (!support.supported) continue;
            y = guestBaseY(support.topY, dims, probe);
          }
          const candidate = unique({ item: { ...probe, position: { x, y, z } } });
          if (candidate) yield candidate;
        }
      }
    return;
  }

  if (request.anchor === 'CEILING' && relation.above) {
    // AI-07 E6c: the host centre, then rings around it, so several fixtures above one host spread instead of overlapping.
    for (const point of [preferred, ...aboveRings(input, scene, relation.above, preferred)]) {
      for (const rotationY of rotations(point)) {
        if (full()) return;
        const candidate = unique({
          item: {
            ...base,
            rotationY,
            position: {
              x: point[0],
              z: point[1],
              y: ceilingOverFootprint(input.room, point[0], point[1], dims, rotationY) - dims.height,
            },
          },
        });
        if (candidate) yield candidate;
      }
    }
    // Then the generic CEILING grid around the host (below), so a fully taken host never leaves the item unplaced.
  }

  const wallIndex = namedWallOf(relation);
  // AI-07 E9b.3: a FLOOR wall default (no named wall) tries every wall, then continues into the free-floor search below.
  const wallDefault =
    request.anchor === 'FLOOR' && wallIndex === undefined && relation.wallDefault === true;
  if (
    request.anchor === 'WALL' ||
    (request.anchor === 'FLOOR' && (wallIndex !== undefined || wallDefault))
  ) {
    // A named wall is the only candidate wall. A WALL item or a wall default without one tries every wall in a
    // deterministic order, so one blocked wall never hides the free ones.
    const candidateWalls =
      wallIndex !== undefined
        ? [walls[wallIndex]].filter((wall): wall is WallSegment => wall !== undefined)
        : orderedMountWalls(walls, preferred, dims.width, facing || undefined);
    /**
     * Samples along one wall, split into clear positions and positions in front of a window span (only for a FLOOR item that
     * reaches a window's sill; spec 5 E9b.3: those rank last, after the clear positions of every wall).
     */
    const samplesOn = (
      wall: WallSegment,
      alongExtent: number,
      normalExtent: number,
    ): [number[], number[]] => {
      const free = findFreeOffsetOnWall(
        input.room.openings.filter((o) => o.wallIndex === wall.index),
        wall.length,
        alongExtent * 2,
      );
      const projected = alongWall(wall, ...preferred);
      const alignment = opening?.wall.index === wall.index ? opening.along : undefined;
      // AI-14 F9b: a TV unit aimed at its placed seat tries the point the seat looks at first (clamped to the wall).
      const aim = relation.aim === undefined ? undefined : aimAlong(input, scene, relation.aim, wall, dims.depth);
      const all = [
        ...(aim !== undefined && wall.length + 1e-6 >= alongExtent * 2
          ? [Math.max(alongExtent, Math.min(wall.length - alongExtent, aim))]
          : []),
        ...(wallDefault ? [projected, wall.length / 2] : [wall.length / 2, projected]),
        ...(free !== null ? [free + alongExtent] : []),
        ...wallSamples(wall, alongExtent, projected),
        ...(alignment === undefined ? [] : wallSamples(wall, alongExtent, undefined, alignment)),
      ];
      // An explicit alignment reaches validation first, even when the window-front preference ranks it lower.
      if (alignment !== undefined) {
        return [all.sort((a, b) => Math.abs(a - projected) - Math.abs(b - projected)), []];
      }
      if (request.anchor !== 'FLOOR') return [all, []];
      // A wall default never trades a model zone for a wall (review finding 3): only wall positions inside the zone.
      const zonePolygon = wallDefault
        ? relations.zones.find((entry) => entry.id === relation.zone)?.polygon
        : undefined;
      const mountPoint = (along: number) =>
        wallMountPoint(wall, along, { width: alongExtent * 2, depth: normalExtent * 2 });
      const inZone = (along: number) => {
        if (!zonePolygon) return true;
        const point = mountPoint(along);
        return pointInPolygon([point.x, point.z], zonePolygon);
      };
      const windows = input.room.openings.filter(
        (o) => o.type === 'WINDOW' && o.wallIndex === wall.index,
      );
      // AI-14 F10c: large furniture tries the positions clear of this wall's curtain strips first (rugs lie under curtains).
      // AI-19 H: a FLOOR TV (focal) always yields a curtained window's strip, whatever its size and even centred on its wall.
      const strips =
        productKind(dims, 'FLOOR') === 'rug' ||
        (!(request.anchor === 'FLOOR' && layoutKinds(dims, 'FLOOR').includes('focal')) &&
          (dims.width * dims.depth < CURTAIN_STRIP_LARGE_M2 || pointPinned(relation)))
          ? []
          : curtainStrips(input, relations).filter((st) => st.wallIndex === wall.index);
      const inFront = (along: number) => {
        if (strips.some((st) => along + alongExtent > st.start + 1e-6 && along - alongExtent < st.end - 1e-6)) return true;
        const covering = windows.filter(
          (o) =>
            along + alongExtent > o.offset + 1e-6 &&
            along - alongExtent < o.offset + o.width - 1e-6,
        );
        if (!covering.length) return false;
        // The same height test as `windowFront`, at the floor elevation of this sample.
        const point = mountPoint(along);
        const y = floorElevationAt(input.room, point.x, point.z);
        return covering.some((o) => reachesWindow(y, dims.height, o));
      };
      const kept = all.filter(inZone);
      return [kept.filter((a) => !inFront(a)), kept.filter(inFront)];
    };
    const focalFloor = request.anchor === 'FLOOR' && layoutKinds(dims, 'FLOOR').includes('focal');
    // Rule E9b.1: every wall with the back to it first; the other angles of a named wall only as a fallback. A wall default
    // goes on to the free floor instead of turning side-on.
    const passes: Array<'wall' | 'other'> =
      request.anchor === 'WALL' || wallDefault
        ? ['wall']
        : relation.relaxWallPose
          ? ['other', 'wall']
          : ['wall', 'other'];
    for (const pass of passes) {
      const poses = candidateWalls.flatMap((wall) => {
        const angle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
        return (pass === 'wall' ? [angle] : rotations(preferred)).flatMap((rotationY) => {
          const probe = {
            ...base,
            rotationY,
            ...(request.anchor === 'WALL' ? { wallIndex: wall.index } : {}),
          };
          const corners = footprintCorners(footprintOf(probe, dims, polygon));
          const normalExtent = Math.max(
            ...corners.map(([x, z]) =>
              Math.abs(x * wall.inwardNormal[0] + z * wall.inwardNormal[1]),
            ),
          );
          const alongExtent = Math.max(
            ...corners.map(([x, z]) => Math.abs(x * wall.dir[0] + z * wall.dir[1])),
          );
          // With several walls to choose from, one that is shorter than the item cannot host it.
          if (wallIndex === undefined && wall.length + 1e-6 < alongExtent * 2) return [];
          return [
            {
              wall,
              probe,
              normalExtent,
              alongExtent,
              samples: samplesOn(wall, alongExtent, normalExtent),
            },
          ];
        });
      });
      for (const group of [0, 1])
        for (const { wall, probe, normalExtent, alongExtent, samples } of poses)
          for (const along of samples[group]!) {
            // AI-19 H: a FLOOR TV in front of a curtained window first stands out of the curtain strip (its back at the strip's
            // depth: glare accepted, the curtain hangs behind it), then flush as before.
            // Only on a named wall: a wall-default TV standing off would miss its wall default (review); it takes a clear wall instead.
            const standoff = (group === 1 || opening?.wall.index === wall.index) && focalFloor && wallIndex !== undefined
              ? curtainStandoff(input, relations, wall, along, alongExtent) : 0;
            for (const offset of standoff > 0 ? [standoff, 0] : [0]) {
              if (full()) return;
              const point = wallMountPoint(wall, along, {
                width: alongExtent * 2,
                depth: normalExtent * 2 + (request.anchor === 'FLOOR' ? 0.001 : 0) + offset * 2,
              });
              let x = point.x,
                z = point.z;
              let y =
                request.anchor === 'FLOOR'
                  ? // LV-8h step 3: the level the footprint stands on (budget 0: never moves it); a flat room reads 0 as before.
                    floorYForFootprint(input.room, () => footprintOf({ ...probe, position: { x, y: 0, z } }, dims, polygon))
                  : defaultWallMountHeight(
                      dims.categorySlug,
                      dims.height,
                      minCeilingOverFootprint(
                        input.room,
                        footprintCorners(footprintOf({ ...probe, position: { x, y: 0, z } }, dims, polygon)),
                      ),
                    );
              if (request.anchor === 'FLOOR' && offset === 0) {
                const snap = snapFootprintToWalls(
                  footprintOf({ ...probe, position: { x, y, z } }, dims, polygon),
                  polygon,
                  0.12,
                  {
                    openings: input.room.openings,
                    y,
                    height: dims.height,
                    heightMap: dims.heightMap,
                  },
                  structureFaces(input.room.structures ?? []),
                );
                x = snap.cx;
                z = snap.cz;
                y = floorYForFootprint(input.room, () => footprintOf({ ...probe, position: { x, y: 0, z } }, dims, polygon));
              }
              const candidate = unique({ item: { ...probe, position: { x, y, z } } });
              if (candidate) yield candidate;
            }
          }
    }
    if (!wallDefault) return;
  }

  const zoneId = relation.centeredOn?.type === 'zone' ? relation.centeredOn.zoneId : relation.zone;
  const zone = relations.zones.find((entry) => entry.id === zoneId)?.polygon;
  // Two passes over the same points: first the relation-driven angles plus the two footprint-distinct
  // quarter turns everywhere, then the half-turn mirrors. A rectangle's footprint is identical after
  // a half turn, so the first pass already spans the whole floor before any budget is spent on them.
  const pairPoints = relation.pair
    ? (pairGeometry(input, scene, relation.pair, dims)?.points.slice(1) ?? [])
    : [];
  function* points(): Generator<Vec2> {
    if (opening) {
      // Search depth along the alignment before ordinary floor samples can exhaust the alternative budget.
      yield preferred;
      const [nx, nz] = opening.wall.inwardNormal;
      const depths = polygon.map(([x, z]) => (x - preferred[0]) * nx + (z - preferred[1]) * nz);
      const min = Math.min(...depths);
      const max = Math.max(...depths);
      for (let i = 1; i <= 255; i++) {
        const delta = i * GRID;
        if (-delta < min && delta > max) break;
        if (-delta >= min) yield [preferred[0] - delta * nx, preferred[1] - delta * nz];
        if (delta <= max) yield [preferred[0] + delta * nx, preferred[1] + delta * nz];
      }
    }
    yield* floorSamples(
      polygon, preferred, zone, pairPoints, relation.groupDefault === true || relation.pair !== undefined,
    );
  }
  const visited: Vec2[] = [];
  for (const pass of [0, 1]) {
    for (const point of pass === 0 ? points() : visited) {
      if (pass === 0) visited.push(point);
      const angles = pass === 0 ? [...relationAngles(point), 0, Math.PI / 2] : HALF_TURNS;
      for (const rotationY of angles) {
        if (full()) return;
        const y =
          request.anchor === 'CEILING'
            ? ceilingOverFootprint(input.room, point[0], point[1], dims, rotationY) - dims.height
            : floorYForFootprint(
                input.room,
                () => footprintOf({ ...base, rotationY, position: { x: point[0], y: 0, z: point[1] } }, dims, polygon),
              );
        const candidate = unique({
          item: { ...base, rotationY, position: { x: point[0], y, z: point[1] } },
        });
        if (candidate) yield candidate;
      }
    }
  }
}
