import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, railAt, railForWindow, railLayerStandoff, windowRailSpan } from '../curtainRails';
import { aabbOf, footprintCorners, placedItemRotationY } from '../geometry';
import { pointInPolygon, polygonArea, wallsOf, type WallSegment } from '../polygon';
import { SNAP_INSET, snapFootprintToWalls } from '../snap';
import { footprintOf, productKind, type ProductDims, type ValidationResult } from '../validation';
import { alongWall } from '../wallMount';
import { aimAlong, centeredOpening, namedWallOf, pairDistance, pairGeometry, preferredFacingAngle, VIEWING_ANGLE_RAD, wallFacePoint, type EffectiveRelation } from './effective';
import { layoutKinds } from './kinds';
import type { LayoutRelation, LayoutRelations } from './relations';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS, degToRad } from './designStandards';

export const lexical = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const angleError = (a: number, b: number): number =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
export const facingAngle = (item: PlacedItem, target: PlacedItem): number =>
  Math.atan2(target.position.x - item.position.x, target.position.z - item.position.z);

export function polygonCentre(polygon: readonly Vec2[]): Vec2 {
  const bounds = aabbOf(polygon);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

/**
 * The one `beside` point (AI-07 E9b.5, review S4), shared by candidate generation and scoring: next to the target along its own
 * width axis, `gapM` apart, and shifted along the target's local -Z by `(targetDepth - ownDepth) / 2` so both backs line up
 * (a nightstand beside a bed head, not beside its middle).
 */
export function besidePoint(
  input: LayoutInput,
  scene: SceneDocument,
  own: ProductDims | undefined,
  relation: LayoutRelation,
): Vec2 | undefined {
  const target = scene.items.find((i) => i.id === relation.beside?.itemId);
  const dims = target && input.products.get(target.productId);
  if (!target || !dims || !own || !relation.beside) return;
  const angle = placedItemRotationY(target, input.room.floorPolygon);
  const sign = relation.beside.side === 'left' ? -1 : 1;
  const distance = (dims.width + own.width) / 2 + relation.beside.gapM;
  const back = (dims.depth - own.depth) / 2;
  return [
    target.position.x + sign * Math.cos(angle) * distance - Math.sin(angle) * back,
    target.position.z - sign * Math.sin(angle) * distance - Math.cos(angle) * back,
  ];
}

export function relationCentre(
  input: LayoutInput,
  scene: SceneDocument,
  r: LayoutRelation,
  relations: LayoutRelations,
): Vec2 | undefined {
  const target = r.above ?? (r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined);
  if (target) {
    const item = scene.items.find((i) => i.id === target);
    if (item) return [item.position.x, item.position.z];
  }
  if (r.under) {
    const corners = r.under.flatMap((id) => {
      const item = scene.items.find((i) => i.id === id);
      const dims = item && input.products.get(item.productId);
      return item && dims ? footprintCorners(footprintOf(item, dims, input.room.floorPolygon)) : [];
    });
    if (corners.length) return polygonCentre(corners);
  }
  // AI-07 E9c: an item with a group position or a seat/ring/focal kind-pair position is held in its zone by the `violation` key
  // alone; the zone's centre would pull it away from the item it belongs to. The generic E9b `front` rule (1 m in front of a
  // facing target) stays a compromise with the zone centre, as in E9b.
  const e = r as EffectiveRelation;
  if (e.groupDefault || (e.pair && e.pair.rule !== 'front')) return undefined;
  const zone = r.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : r.zone;
  const polygon = relations.zones.find((z) => z.id === zone)?.polygon;
  return polygon ? polygonCentre(polygon) : undefined;
}

/**
 * AI-07 E9d (review R1): how far a placed item is from the point its model relation fixes (`beside` point, `centeredOn` an item
 * or `above`/`under` its target centre, `centeredOn` a wall or opening: distance along the wall), in metres; undefined for
 * an item without such a relation or whose target is not placed. Used by the E9d result choice and the replay's pinned guard.
 */
export function pointRelationDistance(
  input: LayoutInput,
  scene: SceneDocument,
  item: PlacedItem,
  r: LayoutRelation,
  relations: LayoutRelations,
): number | undefined {
  if (r.centeredOn?.type === 'opening') return openingAlignmentDistance(item, centeredOpening(input, r.centeredOn));
  const dims = input.products.get(item.productId);
  const from = (p: Vec2 | undefined) =>
    p && Math.hypot(item.position.x - p[0], item.position.z - p[1]);
  if (r.beside) return from(besidePoint(input, scene, dims, r));
  if (r.centeredOn?.type === 'wall') {
    const wall = wallsOf(input.room.floorPolygon)[r.centeredOn.wallIndex];
    if (!wall || !dims) return undefined;
    return Math.abs(wallFit(item, dims, wall, input.room.floorPolygon).along - wall.length / 2);
  }
  if (r.centeredOn?.type === 'item' || r.above !== undefined || r.under !== undefined)
    return from(
      relationCentre(
        input,
        scene,
        {
          item: r.item,
          centeredOn: r.centeredOn?.type === 'item' ? r.centeredOn : undefined,
          above: r.above,
          under: r.under,
        },
        relations,
      ),
    );
  return undefined;
}

function openingAlignmentDistance(item: PlacedItem, opening: ReturnType<typeof centeredOpening>): number | undefined {
  if (opening) return Math.abs(alongWall(opening.wall, item.position.x, item.position.z) - opening.along);
}

/** AI-07 E9b (spec 3.3): a wall-anchored item counts as flush within this gap and as back to the wall within this angle. */
export const WALL_FLUSH_M = DS.wall.flushM;
export const WALL_ANGLE_RAD = degToRad(DS.wall.angleDeg);
export const OPENING_ALIGNMENT_M = 0.01;
/**
 * A broken model field outweighs a missed code default (an item has at most one wall default; a seat, never wall-hugging, at most
 * facing default, `FACING_VIOLATION_WEIGHT` counted once for F1 and F3 together, and none in the no-loss retry).
 */
export const EXPLICIT_VIOLATION_WEIGHT = 2;
/**
 * AI-18 F1/F3: the weight of a seat turned away from what it faces, a missed code default (below a broken model field, spec 3.4
 * R8: it never moves a seat out of a model zone or off a model wall). Owner decision point 1: 1, not 2 (measured equal on h4).
 */
export const FACING_VIOLATION_WEIGHT = 1;
/** AI-18 F1/F3: a seat turned more than this from a non-TV target (a sofa, a coffee table) has its back to it. */
export const TURNED_AWAY_RAD = degToRad(DS.tvViewing.angleDeg.turnedAway); // === Math.PI / 2 bit for bit (designStandards.test.ts)
/**
 * AI-18 F3: the coffee table an armchair must not turn its back to, when F3 applies: not in the no-loss retry (`relaxWallPose`) and
 * not when it is also the armchair's `facing` (the ring default: F1's 90° rule covers it). Shared by the score and the candidates.
 */
export const f3Target = (r: Pick<EffectiveRelation, 'notAwayFrom' | 'facing' | 'relaxWallPose'>, ranked = !r.relaxWallPose): string | undefined =>
  ranked && r.notAwayFrom !== undefined && r.notAwayFrom !== r.facing ? r.notAwayFrom : undefined;
/** AI-14 F10c: the minimum depth of a curtain strip in front of its wall (metres). */
export const CURTAIN_STRIP_M = 0.15;

/** AI-14 F10c: from this footprint (m²) an item counts as large furniture for the curtain strip (a 3-seat sofa, a bed, a dining table). */
export const CURTAIN_STRIP_LARGE_M2 = 1.0;

/**
 * AI-14 F10c (review R1): a model point relation fixes the item's spot (beside, centred on a wall or an item, above, under), so
 * it never trades that spot for a curtain strip: the candidate order keeps it and the residual only weighs the strip area.
 */
export const pointPinned = (r: Pick<LayoutRelation, 'beside' | 'centeredOn' | 'above' | 'under'>): boolean =>
  !!(r.beside || r.centeredOn?.type === 'wall' || r.centeredOn?.type === 'item' || r.above || r.under);

export interface CurtainStrip { wallIndex: number; start: number; end: number; reach: number }

const stripCache = new WeakMap<LayoutRelations, WeakMap<LayoutInput, CurtainStrip[]>>();

/**
 * AI-14 F10c: the floor strips curtains of this solve will hang over: one per window that carries an `onWindow` relation (only
 * those: a sofa under a window without a curtain is not penalised). Along the wall the window's rail span (existing rail, else
 * `railForWindow`) widened to the curtain's own width when it hangs centred; into the room `CURTAIN_STRIP_M`, or the curtain's
 * real reach (rail standoff plus half its depth) when that is deeper. Pure (cached per relations and input object; neither is mutated during a solve).
 */
export function curtainStrips(input: LayoutInput, relations: LayoutRelations): CurtainStrip[] {
  const byInput = stripCache.get(relations) ?? new WeakMap<LayoutInput, CurtainStrip[]>();
  stripCache.set(relations, byInput);
  const cached = byInput.get(input);
  if (cached) return cached;
  const walls = wallsOf(input.room.floorPolygon);
  const strips: CurtainStrip[] = [];
  for (const relation of relations.items) {
    if (relation.onWindow === undefined) continue;
    const opening = input.room.openings.find((o) => o.id === relation.onWindow && o.type === 'WINDOW');
    const wall = opening && walls[opening.wallIndex];
    if (!opening || !wall) continue;
    const centre = opening.offset + opening.width / 2;
    const rail = railAt(input.scene.curtainRails, wall.index, centre) ?? railForWindow(opening, wall, input.room, 'strip');
    const span = windowRailSpan(rail, opening);
    const request = input.requests.find((r) => r.itemId === relation.item);
    const dims = request && input.products.get(request.productId);
    // AI-19 review 5: only a curtain this solve places (a request with dims) makes a strip.
    if (!dims) continue;
    const centred = (relation.onWindowAlign ?? 'centre') === 'centre';
    const half = dims && centred ? dims.width / 2 : 0;
    strips.push({
      wallIndex: wall.index,
      start: Math.min(span.start, centre - half),
      end: Math.max(span.end, centre + half),
      // CV2-21: a layered rail reaches as far as its frontmost layer: a curtain already there, or the one this solve adds on a free layer
      // (auto order may take the front), so the strip is never shorter than where a curtain can hang. A rail without layers: the legacy line.
      reach: Math.max(
        CURTAIN_STRIP_M,
        (rail.layers ? railLayerStandoff(rail, rail.layers.length - 1) : CURTAIN_RAIL_STANDOFF) + (dims ? dims.depth / 2 : 0),
      ),
    });
  }
  byInput.set(input, strips);
  return strips;
}

/**
 * AI-19 H: the depth of the deepest curtain strip of this solve on `wall` that an item centred at `along` with half width `half`
 * overlaps (0 when none): how far a FLOOR TV may stand off its named wall in front of a curtained window and still be against it.
 */
export function curtainStandoff(
  input: LayoutInput,
  relations: LayoutRelations,
  wall: WallSegment,
  along: number,
  half: number,
): number {
  return Math.max(
    0,
    ...curtainStrips(input, relations)
      .filter((st) => st.wallIndex === wall.index && along + half > st.start + 1e-6 && along - half < st.end - 1e-6)
      .map((st) => st.reach),
  );
}

/** Depth of the strip in front of a window span that `windowFront` measures (metres). */
export const WINDOW_FRONT_M = DS.wall.windowFrontM;

/** How far a FLOOR item's nearest footprint point is from `wall` (signed, 0 = flush) and how far its front is off the normal. */
export function wallFit(
  item: PlacedItem,
  dims: ProductDims,
  wall: WallSegment,
  polygon: readonly Vec2[],
): { gap: number; angle: number; along: number } {
  const dx = item.position.x - wall.start[0],
    dz = item.position.z - wall.start[1];
  const corners = footprintCorners({ ...footprintOf(item, dims, polygon), cx: 0, cz: 0 });
  const extent = Math.max(
    ...corners.map(([x, z]) => x * wall.inwardNormal[0] + z * wall.inwardNormal[1]),
  );
  return {
    gap: dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1] - extent,
    angle: angleError(
      placedItemRotationY(item, polygon),
      Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
    ),
    along: dx * wall.dir[0] + dz * wall.dir[1],
  };
}

/** Whether a FLOOR item stands flush with its back to some wall of the room (E9b.3 default, facing post-pass). */
export function backToSomeWall(
  item: PlacedItem,
  dims: ProductDims,
  polygon: readonly Vec2[],
): boolean {
  return wallsOf(polygon).some((wall) => {
    const fit = wallFit(item, dims, wall, polygon);
    return (
      Math.abs(fit.gap) <= WALL_FLUSH_M &&
      fit.angle <= WALL_ANGLE_RAD &&
      fit.along >= -1e-6 &&
      fit.along <= wall.length + 1e-6
    );
  });
}

/**
 * D3 current poses: the wall a FLOOR item stands with its back to, or undefined. Same `wallFit` predicate as `backToSomeWall`, but the
 * gap tolerance is the design standards' wall contact (`wall.contactM`, a descriptive "stands against it" rather than the strict flush
 * test of the solver); of the walls that match, the one with the smallest gap wins.
 */
export function backWallIndex(
  item: PlacedItem,
  dims: ProductDims,
  polygon: readonly Vec2[],
): number | undefined {
  let best: { index: number; gap: number } | undefined;
  for (const wall of wallsOf(polygon)) {
    const fit = wallFit(item, dims, wall, polygon);
    const gap = Math.abs(fit.gap);
    if (gap > DS.wall.contactM || fit.angle > WALL_ANGLE_RAD || fit.along < -1e-6 || fit.along > wall.length + 1e-6) continue;
    if (!best || gap < best.gap) best = { index: wall.index, gap };
  }
  return best?.index;
}

/** Clip a convex polygon to the half-plane `a * x + b * z <= c` (Sutherland-Hodgman). */
function clipHalfPlane(points: readonly Vec2[], a: number, b: number, c: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!,
      q = points[(i + 1) % points.length]!;
    const fp = a * p[0] + b * p[1] - c,
      fq = a * q[0] + b * q[1] - c;
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * Whether an item standing at `baseY` with `height` overlaps a window's height band (above the sill, below the head). The one
 * test shared by window-span sampling, `windowFront` and the `windowFrontItems` metric (review finding 7).
 */
export function reachesWindow(
  baseY: number,
  height: number,
  opening: { sillHeight: number; height: number },
): boolean {
  return (
    baseY + height > opening.sillHeight + 1e-6 && baseY < opening.sillHeight + opening.height - 1e-6
  );
}

/**
 * `windowFront` (spec 3.3): m² of a non-rug FLOOR item's footprint within `WINDOW_FRONT_M` of a window span, for an item whose
 * height reaches the window (taller than the sill). Rounded to 0.01 m² so float noise never decides a ranking.
 */
export function windowFrontArea(input: LayoutInput, item: PlacedItem, dims: ProductDims): number {
  if (item.anchor !== 'FLOOR' || productKind(dims, item.anchor) === 'rug') return 0;
  const polygon = input.room.floorPolygon;
  const walls = wallsOf(polygon);
  const corners = footprintCorners(footprintOf(item, dims, polygon));
  let area = 0;
  for (const o of input.room.openings) {
    const wall = walls[o.wallIndex];
    if (o.type !== 'WINDOW' || !wall) continue;
    if (!reachesWindow(item.position.y, dims.height, o)) continue;
    // Wall frame: t along the wall, s into the room.
    let local: Vec2[] = corners.map(([x, z]) => {
      const dx = x - wall.start[0],
        dz = z - wall.start[1];
      return [
        dx * wall.dir[0] + dz * wall.dir[1],
        dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1],
      ];
    });
    local = clipHalfPlane(local, -1, 0, -o.offset);
    local = clipHalfPlane(local, 1, 0, o.offset + o.width);
    local = clipHalfPlane(local, 0, -1, 0);
    local = clipHalfPlane(local, 0, 1, WINDOW_FRONT_M);
    if (local.length >= 3) area += polygonArea(local);
  }
  return Math.round(area * 100) / 100;
}

/**
 * AI-14 F10c: m² of a FLOOR item's footprint (rugs excluded) inside the curtain strips of this solve (`curtainStrips`), at any
 * height: the curtain reaches the floor. Ranked with `windowFront`, so large furniture does not take a curtain's span first.
 */
export function curtainStripArea(input: LayoutInput, item: PlacedItem, dims: ProductDims, relations: LayoutRelations): number {
  if (item.anchor !== 'FLOOR' || productKind(dims, item.anchor) === 'rug') return 0;
  const strips = curtainStrips(input, relations);
  if (!strips.length) return 0;
  const polygon = input.room.floorPolygon;
  const walls = wallsOf(polygon);
  const corners = footprintCorners(footprintOf(item, dims, polygon));
  let area = 0;
  for (const strip of strips) {
    const wall = walls[strip.wallIndex];
    if (!wall) continue;
    let local: Vec2[] = corners.map(([x, z]) => {
      const dx = x - wall.start[0],
        dz = z - wall.start[1];
      return [dx * wall.dir[0] + dz * wall.dir[1], dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1]];
    });
    local = clipHalfPlane(local, -1, 0, -strip.start);
    local = clipHalfPlane(local, 1, 0, strip.end);
    local = clipHalfPlane(local, 0, -1, 0);
    local = clipHalfPlane(local, 0, 1, strip.reach);
    if (local.length >= 3) area += polygonArea(local);
  }
  return Math.round(area * 100) / 100;
}

/**
 * The single score vector (spec 3.3): `[hard, violation, intrusion, windowFront, comfort, residual, facing, clearance, sample]`,
 * compared lexicographically. `violation` counts broken intent (outside a named zone; not flush to a named or default wall;
 * back not to that wall) and ranks before every code preference. A broken model field weighs `EXPLICIT_VIOLATION_WEIGHT`, a missed
 * code default 1, so an explicit relation always beats a default (spec 3.4, R8; review finding 3). `intrusion` (m² of use-zone
 * overlap, E9d.2) and `comfort` (1 when this candidate breaks the 0.8 m comfort walkway, E9d.3) are computed by the solver, which
 * owns the walkway raster and the group exemptions, and passed in `soft`; they rank after `violation`, so neither ever moves an item
 * out of its named zone or off its named wall (R8).
 *
 * AI-18 F1/F3 (rev 2 item 3): a seat turned away from what it faces (more than 30° off its TV or the TV's named wall, more than
 * 90° off another `facing` target, or an armchair more than 90° off its group's coffee table, `notAwayFrom`, F3) adds
 * `FACING_VIOLATION_WEIGHT` to `violation`, not only to the `facing` tie-break. So it outranks intrusion, window front, comfort and
 * residual: a seat may leave a model `beside` point (a residual) to face its target; it still never leaves a model zone or wall.
 * Being part of `violation`, it also widens a zone-bound seat's search (`ZONE_SEARCH_FACTOR` while its best pose has a violation), drops
 * a turned-away pose from the group envelope (so the group transaction runs) and is summed in the transaction pose vector.
 */
export function candidateScore(
  input: LayoutInput,
  scene: SceneDocument,
  item: PlacedItem,
  r: EffectiveRelation,
  relations: LayoutRelations,
  validation: ValidationResult,
  sampleIndex: number,
  soft: { intrusion?: number; comfort?: number; pinnedIntrusion?: number } = {},
): number[] {
  const polygon = input.room.floorPolygon;
  const dims = input.products.get(item.productId)!;
  const box = aabbOf(polygon);
  // The room's bbox diagonal (review S11): `floorPolygon[0]`-`[2]` is a short edge in some L/T rooms.
  const scale = Math.max(1, Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ));
  const distance = (p: Vec2) => Math.hypot(item.position.x - p[0], item.position.z - p[1]) / scale;
  let explicit = 0,
    missedDefault = 0;
  // E9d: the use-zone overlap (m²) of an item pinned by a model point relation, weighed as metres off that point.
  let residual = (soft.pinnedIntrusion ?? 0) / scale;
  // AI-14 F10c: large furniture (footprint >= `CURTAIN_STRIP_LARGE_M2`) ranks a curtain strip with `windowFront`, so it does not
  // take a curtain's span first. A smaller item, or one a model point relation fixes (review R1, like the E9d keys), only weighs
  // the strip area as metres in `residual`: it never trades its spot for the strip and pushes a later pinned item out.
  const strip = curtainStripArea(input, item, dims, relations);
  // AI-19 H: a FLOOR TV (focal) ranks the strip whatever its size and pin: the curtain wins, the TV moves along its wall.
  const stripRanked =
    (item.anchor === 'FLOOR' && layoutKinds(dims, 'FLOOR').includes('focal')) ||
    (!pointPinned(r) && dims.width * dims.depth >= CURTAIN_STRIP_LARGE_M2);
  if (!stripRanked) residual += strip / scale;
  const centre = relationCentre(input, scene, r, relations);
  if (centre) residual += distance(centre);
  const beside = besidePoint(input, scene, dims, r);
  if (beside) residual += distance(beside);
  const wallIndex = namedWallOf(r);
  const wall = wallIndex === undefined ? undefined : wallsOf(polygon)[wallIndex];
  const opening = centeredOpening(input, r.centeredOn);
  if (wall) {
    const fit = wallFit(item, dims, wall, polygon);
    if (r.against) residual += Math.abs(fit.gap) / scale;
    if (r.centeredOn?.type === 'wall') residual += Math.abs(fit.along - wall.length / 2) / scale;
    // AI-14 F9b: an aimed TV unit measures its distance to the point its seat looks at (so a later key cannot pick the midpoint).
    const aim = r.aim === undefined ? undefined : aimAlong(input, scene, r.aim, wall, dims.depth);
    if (aim !== undefined) residual += Math.abs(fit.along - aim) / scale;
    if (item.anchor === 'FLOOR') {
      // AI-19 H: a FLOOR TV standing just out of a curtain strip on its wall counts as against it (the curtain hangs behind it).
      const standoff = layoutKinds(dims, 'FLOOR').includes('focal') ? curtainStandoff(input, relations, wall, fit.along, dims.width / 2) : 0;
      let flush = Math.abs(fit.gap) <= WALL_FLUSH_M || (standoff > 0 && Math.abs(fit.gap - standoff) <= WALL_FLUSH_M);
      if (!flush && opening?.wall.index === wall.index) {
        // A pose at the target window may need the usual frame or sill clearance even while against this wall.
        const footprint = footprintOf(item, dims, polygon);
        const [nx, nz] = wall.inwardNormal;
        const snapped = snapFootprintToWalls({
          ...footprint, cx: footprint.cx - (fit.gap - SNAP_INSET) * nx, cz: footprint.cz - (fit.gap - SNAP_INSET) * nz,
        }, polygon, undefined, { openings: [opening.opening], y: item.position.y, height: dims.height, heightMap: dims.heightMap });
        flush = Math.hypot(snapped.cx - footprint.cx, snapped.cz - footprint.cz) <= WALL_FLUSH_M;
      }
      if (!flush) explicit++;
      // AI-07 E9 no-loss retry: a relaxed blocker yields its named wall's length, so there its side-on poses rank first.
      if (r.relaxWallPose) {
        if (fit.angle <= WALL_ANGLE_RAD) missedDefault++;
      } else if (fit.angle > WALL_ANGLE_RAD) explicit++;
    }
  } else if (r.wallDefault && item.anchor === 'FLOOR' && !backToSomeWall(item, dims, polygon))
    missedDefault++;
  const zone = relations.zones.find((z) => z.id === r.zone);
  if (zone && !pointInPolygon([item.position.x, item.position.z], zone.polygon)) {
    explicit++;
    residual += distance(polygonCentre(zone.polygon));
  }
  if (r.under) {
    const own = footprintCorners(footprintOf(item, dims, polygon));
    for (const id of r.under) {
      const target = scene.items.find((i) => i.id === id),
        td = target && input.products.get(target.productId);
      if (target && td)
        residual +=
          footprintCorners(footprintOf(target, td, polygon)).filter((p) => !pointInPolygon(p, own))
            .length / 4;
    }
  }
  if (r.pair) {
    const geometry = pairGeometry(input, scene, r.pair, dims);
    if (geometry) residual += pairDistance([item.position.x, item.position.z], geometry) / scale;
  }
  const target = scene.items.find((i) => i.id === r.facing);
  const faceWall = !target && r.faceWall !== undefined ? wallsOf(polygon)[r.faceWall] : undefined;
  const facePoint = faceWall ? wallFacePoint([item.position.x, item.position.z], faceWall) : undefined;
  const rotation = placedItemRotationY(item, polygon);
  // AI-18 F1 judges the exact angle to the target's centre; AI-19 A: the `facing` tie-break key measures the preferred (square) one.
  const exactFacing = target ? angleError(rotation, facingAngle(item, target)) : 0;
  const preferred = target ? preferredFacingAngle(input, scene, r, dims, [item.position.x, item.position.z]) : undefined;
  const facing = target
    ? angleError(rotation, preferred ?? facingAngle(item, target))
    : facePoint // AI-14 follow-up 1: towards the TV's named wall until the TV is placed
      ? angleError(placedItemRotationY(item, polygon), Math.atan2(facePoint[0] - item.position.x, facePoint[1] - item.position.z))
      : 0;
  // AI-18 F1: a FLOOR seat turned away from what it faces misses a code default: more than 30° (`VIEWING_ANGLE_RAD`) off a placed
  // TV, or off the TV's named wall while the TV is not placed yet (`faceWall`); more than 90° off any other placed target. Not in
  // the no-loss retry (`relaxWallPose`): there a side-on pose on the named wall must keep ranking first, as before AI-18.
  // (A wall-anchored `televizyon` is not `focal`, so a seat facing it gets the 90° rule.)
  const facingRanked = item.anchor === 'FLOOR' && !r.relaxWallPose;
  let turnedAway = false;
  if ((target || facePoint) && facingRanked && layoutKinds(dims, 'FLOOR').includes('seating')) {
    const targetDims = target && input.products.get(target.productId);
    const focal = target ? !!targetDims && layoutKinds(targetDims, target.anchor).includes('focal') : true;
    turnedAway = (target ? exactFacing : facing) > (focal ? VIEWING_ANGLE_RAD : TURNED_AWAY_RAD) + 1e-6;
  }
  // AI-18 F3: an armchair never turns its back to its group's coffee table (`notAwayFrom`): a `violation` key, not the `facing` key
  // (its only other effect is one square candidate angle, `candidates.ts`).
  const awayFrom = f3Target(r, facingRanked) === undefined ? undefined : scene.items.find((i) => i.id === r.notAwayFrom);
  if (awayFrom && angleError(placedItemRotationY(item, polygon), facingAngle(item, awayFrom)) > TURNED_AWAY_RAD + 1e-6) turnedAway = true;
  // Review M1: F1 and F3 together (an armchair with `faceWall` and `notAwayFrom`) count once, so a seat's facing defaults never
  // reach `EXPLICIT_VIOLATION_WEIGHT` and never tie with leaving a model zone.
  if (turnedAway) missedDefault += FACING_VIOLATION_WEIGHT;
  // AI-14 follow-up 1: looking away from the TV's wall weighs in the residual too (1 m per radian), so the seat may leave its
  // exact zone point or neighbour spot to face the wall; it never outranks a violation or a lost member.
  if (facePoint) residual += facing / scale;
  const clearance = validation.clearances.find((c) => c.itemId === item.id);
  const nearest = Math.min(0.15, ...(clearance?.neighbours.map((n) => n.distance) ?? []));
  // Rank alignment before soft preferences, while keeping other explicit fields (including against) ahead of this distance.
  const openingError = openingAlignmentDistance(item, opening) ?? 0;
  const alignment = openingError > OPENING_ALIGNMENT_M ? openingError / (scale + openingError) : 0;
  return [
    0,
    explicit * EXPLICIT_VIOLATION_WEIGHT + missedDefault + alignment,
    soft.intrusion ?? 0,
    windowFrontArea(input, item, dims) + (stripRanked ? strip : 0),
    soft.comfort ?? 0,
    residual,
    facing,
    0.15 - nearest,
    sampleIndex,
  ];
}

/**
 * AI-07 E9c transaction pose vector (architect re-read, required change 4): per-item keys (`hard`, `violation`, `intrusion`,
 * `windowFront`, `residual`) summed over the anchor and its placed soft members; the count of members the pose could not place
 * right after `violation`, so no soft preference ever sheds a member; scene-level keys (`comfort`) once, from the anchor's score
 * on the same trial scene; then the anchor's `facing`, `clearance` and sample:
 * `[hard, Σviolation, missed, Σintrusion, ΣwindowFront, comfort, Σresidual, facing, clearance, sample]`.
 */
export function transactionScore(
  anchor: readonly number[],
  members: readonly (readonly number[])[],
  missed: number,
): number[] {
  const sum = (k: number) => members.reduce((n, m) => n + m[k]!, anchor[k]!);
  return [
    sum(0),
    sum(1),
    missed,
    sum(2),
    sum(3),
    anchor[4]!,
    sum(5),
    anchor[6]!,
    anchor[7]!,
    anchor[8]!,
  ];
}

export function compareScores(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-9) return a[i]! - b[i]!;
  return 0;
}
