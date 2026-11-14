/**
 * LV-8e (8e-1): the pure editing helpers of floor and ceiling design zones, used by the web editor (8e-3) later. Nothing here renders,
 * saves or touches the store:
 *
 *  - `zoneSplit`: "Çizgiyle böl", one wall-to-wall line cuts a zone (or the whole floor) into two polygons (the 8b step-line chord
 *    derivation, `deriveSplitRegion`, run once per side; no polygon boolean);
 *  - `addZone` / `editZone`: the 8b `areaEdit` drag model reused through a scratch room (spec §1.1: a zone is presented as an area, a
 *    release runs `designLayerIssues` on the layer instead of the room's raised/ceiling validators);
 *  - `zonePaintSuggestion`: the stage-1a `nearestPaintProduct` on the zone's NET area, with the same quantity rules as the cost lines;
 *  - `relevelUnderZoneChange`: the floor items the user's own zone edit lifts or lowers, in the same commit (spec §1.1 "Re-levelling").
 *
 * DECISION (spec §1.1 says `AreaEditKind` gains `'floorZone' | 'ceilingZone'`): the kind union is NOT widened here, because web code
 * switches over it; the adapter instead presents the zones of one surface as the existing `'raised'` / `'ceiling'` areas of a scratch
 * room, so `applyDrag`, the snap index and `handlesOf` are reused unchanged and the layer rules are the only validation.
 */
import type { CeilingArea, CeilingZone, DesignZone, FloorZone, PlacedItem, RaisedArea, RoomDocument, SceneDocument, Vec2, WallZone } from '@keyif/scene-schema';
import { isDesignZoneOfKind } from '@keyif/scene-schema';
import { RAISED_MIN_AREA } from './areaLimits';
import { addHole, applyDrag, deleteAreaVertex, handlesOf, insertVertexAtMidpoint, type DragOptions, type EditableArea, type EditRoom, type Handle, type HandleSpec } from './areaEdit';
import { deriveSplitRegion } from './ceilingSplit';
import { resupportGuests } from './ceilingCheck';
import { designLayerIssues, type DesignLayerIssue, type DesignIssueCode, type ResolvedDesign } from './designZones';
import { designOf, effectiveRoom, type DesignRoom } from './effectiveRoom';
import { nearestPaintProduct, type PaintCandidate, type PaintSuggestion } from './paintMatch';
import { polygonArea } from './polygon';
import { floorElevationAt } from './raisedAreas';
import { runOwnedPredicate } from './runs/frame';
import { surfaceLineQuantity } from './cost';
import { surfaceHostOf, surfaceItemIndex } from './surfaceBindings';
import type { PricedProduct } from './cost';
import type { ProductDims } from './validation';
import type { RecessRootGeometryMap } from './recessPlacement';

export type EditableZone = FloorZone | CeilingZone;
export const isEditableZone = (zone: DesignZone): zone is EditableZone => isDesignZoneOfKind(zone, 'FLOOR_ZONE') || isDesignZoneOfKind(zone, 'CEILING_ZONE');

// ───────────────────────────── areas of a zone ─────────────────────────────

/** The surface a zone paints. */
export const zoneTarget = (zone: EditableZone): 'FLOOR' | 'CEILING' => (zone.kind === 'FLOOR_ZONE' ? 'FLOOR' : 'CEILING');

/**
 * The exact net area (m2) a zone covers under the design, i.e. what pricing uses (outline minus holes minus structure footprints; a rise's own
 * finish also minus the finish-only zones on it). `undefined` when the zone is not part of the effective room (dropped: it has a conflict) or
 * is not a finish zone.
 */
export function zoneNetArea(room: DesignRoom, zoneId: string): number | undefined {
  const design = designOf(room);
  // LV-8f: a wall zone's net area is its rectangle less the scanned openings (what pricing uses).
  return design.floorFinishes.find((f) => f.zoneId === zoneId)?.area ?? design.ceilingZones.find((c) => c.zoneId === zoneId)?.area ?? design.wallZones.find((w) => w.zoneId === zoneId)?.area;
}

// ───────────────────────────── paint suggestion ─────────────────────────────

export interface ZonePaintSuggestion {
  suggestion: PaintSuggestion;
  /** The zone's net area the estimate is for (m2). */
  area: number;
  /** Litres to buy and the estimated total with the product's own price; absent when the product's price data is not in `products`. */
  quantity?: number;
  total?: number;
  currency?: string;
}

/**
 * Spec §1.3: the nearest paint for a zone's free colour, with the cost estimate on the zone's NET area (and the existing `surfaceWaste` /
 * coverage rules through `surfaceLineQuantity`). `null` when the zone has no colour, is not in the effective room, or no paint within the
 * tier limit declares the surface (the card is then absent, owner answer 4). `catalog` holds published, purchasable candidates only.
 */
export function zonePaintSuggestion(
  room: DesignRoom,
  zone: EditableZone | WallZone,
  catalog: readonly PaintCandidate[],
  products?: ReadonlyMap<string, PricedProduct>,
): ZonePaintSuggestion | null {
  const colorHex = zone.finish?.colorHex;
  const area = zoneNetArea(room, zone.id);
  if (colorHex === undefined || area === undefined) return null;
  const suggestion = nearestPaintProduct(colorHex as Parameters<typeof nearestPaintProduct>[0], zone.kind === 'WALL_ZONE' ? 'WALL' : zoneTarget(zone), catalog);
  if (!suggestion) return null;
  const product = products?.get(suggestion.productId);
  if (!product?.surface) return { suggestion, area };
  const variant = suggestion.variantId ? product.variants.find((v) => v.id === suggestion.variantId) : undefined;
  const { quantity } = surfaceLineQuantity(area, product.surface);
  const unitPrice = Math.round((product.price + (variant?.priceDelta ?? 0)) * 100) / 100;
  return { suggestion, area, quantity, total: Math.round(quantity * unitPrice * 100) / 100, currency: product.currency };
}

// ───────────────────────────── split by a line ─────────────────────────────

export interface ZonePiece {
  polygon: Vec2[];
  holes: Vec2[][];
}
export type ZoneSplitResult =
  | { ok: true; /** The piece on the `side: 1` of `deriveSplitRegion`: the side of the normal (-dz, dx) of a -> b. */ first: ZonePiece; second: ZonePiece; cut: [Vec2, Vec2] }
  | { ok: false; reason: 'LINE' | 'LINE_CROSSES_HOLE' | 'PIECE_TOO_SMALL'; message: string };

const side = (a: Vec2, b: Vec2, p: Vec2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/**
 * "Çizgiyle böl": the line `a -> b` (it only has to pass through the zone; the cut runs wall to wall of the zone's outline) splits a zone,
 * or the whole floor passed as `{ polygon: floorPolygon }`, into two pieces. Holes go whole to the piece that contains them; a line crossing
 * a hole is refused. A piece smaller than 0.05 m2 is refused (it would be dropped by the layer anyway). No polygon boolean is used.
 */
export function zoneSplit(zone: { polygon: readonly Vec2[]; holes?: readonly (readonly Vec2[])[] }, line: { a: Vec2; b: Vec2 }): ZoneSplitResult {
  const ring = zone.polygon as Vec2[];
  const left = deriveSplitRegion(ring, { a: line.a, b: line.b, side: 1 });
  const right = deriveSplitRegion(ring, { a: line.a, b: line.b, side: -1 });
  if (!left.ok || !right.ok) return { ok: false, reason: 'LINE', message: (!left.ok ? left : (right as { reason: string })).reason };
  const [p, q] = left.cut;
  const holes = zone.holes ?? [];
  const firstHoles: Vec2[][] = [];
  const secondHoles: Vec2[][] = [];
  for (const hole of holes) {
    // The cut runs from p to q (one chord of the outline): a hole with vertices on both sides of that chord's line, and reached by it, is crossed.
    const sides = hole.map((h) => Math.sign(side(p, q, h)));
    if (sides.some((s) => s > 0) && sides.some((s) => s < 0)) return { ok: false, reason: 'LINE_CROSSES_HOLE', message: 'The line crosses a hole of the zone.' };
    // A hole lying entirely ON the cut line (every side 0, a degenerate ring) goes to `second`, deterministically; zeros never count as a side.
    (sides.some((s) => s > 0) ? firstHoles : secondHoles).push(hole.map(([x, z]) => [x, z] as Vec2));
  }
  if (polygonArea(left.polygon) < RAISED_MIN_AREA || polygonArea(right.polygon) < RAISED_MIN_AREA)
    return { ok: false, reason: 'PIECE_TOO_SMALL', message: 'A piece of the split would be under 0.05 m2.' };
  return { ok: true, first: { polygon: left.polygon, holes: firstHoles }, second: { polygon: right.polygon, holes: secondHoles }, cut: left.cut };
}

// ───────────────────────────── add / edit (scratch-room adapter) ─────────────────────────────

/** Codes that make a zone unbuildable: on a creation or a release they revert (spec §1.1 and 8b §3), every other layer issue keeps the edit and shows red. */
const UNBUILDABLE: ReadonlySet<DesignIssueCode> = new Set(['DESIGN_ZONE_GEOMETRY', 'DESIGN_ZONE_OUTSIDE_ROOM', 'DESIGN_ZONE_ID_DUPLICATE', 'DESIGN_ZONES_OVER_CAP']);

export type ZoneEditResult =
  | {
      ok: true;
      /** The new layer (the SAME array when nothing changed). */
      zones: readonly DesignZone[];
      zone: EditableZone;
      changed: boolean;
      /** The layer's issues that name this zone, plus whole-layer limit blocks: the edit is KEPT and the zone shows red when any is a BLOCK. */
      issues: DesignLayerIssue[];
    }
  | { ok: false; reverted: true; zones: readonly DesignZone[]; issues: DesignLayerIssue[] };

type LayerScene = Pick<SceneDocument, 'designZones'>;

function evaluate(room: RoomDocument, next: readonly DesignZone[], previous: readonly DesignZone[], zoneId: string): DesignLayerIssue[] {
  const design: ResolvedDesign = designOf(effectiveRoom(room, { designZones: next as DesignZone[] } as LayerScene));
  return designLayerIssues(next, design, previous).filter(
    // The zone itself, the zone it clashes with (the EARLIER zone wins, so editing an earlier zone drops the other one: both are shown), and
    // whole-layer limit blocks.
    (issue) => issue.zoneIds.includes(zoneId) || issue.details?.otherZoneId === zoneId || (issue.zoneIds.length === 0 && issue.severity === 'BLOCK'),
  );
}

const reverted = (zones: readonly DesignZone[], issues: DesignLayerIssue[]): ZoneEditResult => ({ ok: false, reverted: true, zones, issues });

/**
 * The live issues of the scratch area (`applyDrag` speaks in raised / ceiling AREA codes) in zone wording: outside the room, else an invalid shape.
 * They make a reverted release say WHY (the layer codes are the ones the editor has texts for).
 */
function liveIssues(issues: readonly { code: string; message: string }[], zoneId: string): DesignLayerIssue[] {
  const first = issues[0];
  if (!first) return [];
  const code: DesignIssueCode = /OUTSIDE/.test(first.code) ? 'DESIGN_ZONE_OUTSIDE_ROOM' : 'DESIGN_ZONE_GEOMETRY';
  return [{ code, severity: 'BLOCK', zoneIds: [zoneId], message: first.message }];
}

/**
 * Appends a new floor or ceiling zone to the layer (a creation tool ended, a split chose a side). The layer rules run once: a zone that cannot
 * be built (bad shape, outside the room, duplicate id, over a cap) is refused and the layer is returned unchanged; any other issue (overlap,
 * spans a level or plane, over a scanned podium) keeps the zone and reports the BLOCK so the editor can draw it red.
 */
export function addZone(room: RoomDocument, zones: readonly DesignZone[] | undefined, zone: EditableZone): ZoneEditResult {
  const before = zones ?? [];
  const next = [...before, zone];
  const issues = evaluate(room, next, before, zone.id);
  if (issues.some((i) => UNBUILDABLE.has(i.code))) return reverted(before, issues);
  return { ok: true, zones: next, zone, changed: true, issues };
}

/** One zone presented as an area of a scratch room (the other zones of its surface are the area list, so the snap index sees them). */
export function zoneAsArea(zone: EditableZone): EditableArea {
  const xs = zone.polygon.map((p) => p[0]);
  const zs = zone.polygon.map((p) => p[1]);
  const base = {
    id: zone.id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    // The scratch height only has to be a valid one; no rule of the layer reads it.
    elevation: 0.1,
    polygon: zone.polygon.map(([x, z]) => [x, z] as Vec2),
    ...(zone.holes?.length ? { holes: zone.holes.map((h) => h.map(([x, z]) => [x, z] as Vec2)) } : {}),
  };
  return base as RaisedArea & CeilingArea;
}

/** The scratch room: the floor outline plus the zones of the zone's own surface as areas of the matching kind. */
export function zoneEditRoom(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>, zones: readonly DesignZone[], target: 'FLOOR' | 'CEILING'): { room: EditRoom; kind: 'raised' | 'ceiling' } {
  const areas = zones.filter((z): z is EditableZone => (target === 'FLOOR' ? isDesignZoneOfKind(z, 'FLOOR_ZONE') : isDesignZoneOfKind(z, 'CEILING_ZONE'))).map(zoneAsArea);
  const base = { floorPolygon: room.floorPolygon, ceilingHeight: room.ceilingHeight };
  return target === 'FLOOR'
    ? { room: { ...base, raisedAreas: areas as RaisedArea[], ceilingAreas: [] }, kind: 'raised' }
    : { room: { ...base, raisedAreas: [], ceilingAreas: areas as CeilingArea[] }, kind: 'ceiling' };
}

/** The handles to draw for the selected zone (the 8b handle model: vertices, "+" midpoints, hole vertices). */
export function zoneHandles(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>, zones: readonly DesignZone[], zoneId: string): HandleSpec[] {
  const zone = zones.find((z): z is EditableZone => z.id === zoneId && isEditableZone(z));
  if (!zone) return [];
  const { room: scratch } = zoneEditRoom(room, zones, zoneTarget(zone));
  return handlesOf(scratch, zoneAsArea(zone));
}

/**
 * One drag step of a zone handle, released at `point` (room metres), through the 8b `applyDrag` on the scratch room. An unbuildable drag (a
 * live issue: outside the room, self-crossing) reverts like any 8b release; otherwise the layer rules run once on the new layer and the edit is
 * kept with its issues (a red zone). Nothing is projected or clamped.
 */
export function editZone(
  room: RoomDocument,
  zones: readonly DesignZone[],
  zoneId: string,
  handle: Handle,
  point: Vec2,
  opts: DragOptions,
): ZoneEditResult {
  const zone = zones.find((z): z is EditableZone => z.id === zoneId && isEditableZone(z));
  if (!zone) return reverted(zones, []);
  const { room: scratch, kind } = zoneEditRoom(room, zones, zoneTarget(zone));
  const r = applyDrag(scratch, kind, zoneId, handle, point, opts);
  if (!r.ok || r.area === null) return reverted(zones, liveIssues(r.issues, zoneId));
  if (!r.changed) return { ok: true, zones, zone, changed: false, issues: [] };
  return withArea(room, zones, zone, r.area);
}

/** A zone with the polygon and holes of an edited scratch area, run through the layer rules once (shared by the drag and the vertex commands). */
function withArea(room: RoomDocument, zones: readonly DesignZone[], zone: EditableZone, area: EditableArea): ZoneEditResult {
  const updated = { ...zone, polygon: (area.polygon ?? zone.polygon).map(([x, z]) => [x, z] as Vec2), ...(area.holes?.length ? { holes: area.holes } : {}) } as EditableZone;
  if (!area.holes?.length && 'holes' in updated) delete (updated as { holes?: unknown }).holes;
  const next = zones.map((z) => (z.id === zone.id ? updated : z));
  return { ok: true, zones: next, zone: updated, changed: true, issues: evaluate(room, next, zones, zone.id) };
}

/** The vertex commands of the 8b toolbar, for a zone: delete a corner, insert a corner at an edge midpoint, add a hole. */
export type ZoneVertexOp = { type: 'delete'; index: number; hole?: number } | { type: 'insert'; edge: number; hole?: number } | { type: 'addHole' };

/**
 * One vertex command on a zone through the 8b `deleteAreaVertex` / `insertVertexAtMidpoint` / `addHole` of the scratch room (a refused command,
 * e.g. fewer than three corners, reverts); the result goes through the layer rules once like `editZone`.
 */
export function editZoneVertex(room: RoomDocument, zones: readonly DesignZone[], zoneId: string, op: ZoneVertexOp): ZoneEditResult {
  const zone = zones.find((z): z is EditableZone => z.id === zoneId && isEditableZone(z));
  if (!zone) return reverted(zones, []);
  const { room: scratch, kind } = zoneEditRoom(room, zones, zoneTarget(zone));
  const r =
    op.type === 'delete'
      ? deleteAreaVertex(scratch, kind, zoneId, op.index, op.hole)
      : op.type === 'insert'
        ? insertVertexAtMidpoint(scratch, kind, zoneId, op.edge, op.hole)
        : addHole(scratch, kind, zoneId);
  if (!r.ok || r.area === null) return reverted(zones, liveIssues(r.issues, zoneId));
  if (!r.changed) return { ok: true, zones, zone, changed: false, issues: [] };
  return withArea(room, zones, zone, r.area);
}

// ───────────────────────────── re-level in the same commit ─────────────────────────────

export interface ZoneRelevelResult {
  /** `newScene` with the moved floor items (and the guests they carry), the very same object when nothing moves. */
  scene: SceneDocument;
  /** Ids of every item that moved, floor items first (the editor's "N eşya yeni seviyeye taşındı" count is `count`). */
  moved: string[];
  count: number;
  /**
   * NOTICE CONTRACT: only a FLOOR item whose y is within 1e-6 of the OLD local level and whose level changed moves. Items in the changed area that
   * stood elsewhere (hovering, hand-set) are left alone and counted here, so the editor can say "N eşya elle ayarlı, taşınmadı" instead of
   * silently ignoring them. `count` (the "N eşya yeni seviyeye taşındı" number) is moved items only, guests included.
   */
  skippedOffLevel: number;
}

const LEVEL_EPS = 1e-6;

/**
 * Spec §1.1 (blocking fix): a zone commit that changes a rise (create, move, delete, `elevation` edit) must re-level the floor items in the
 * same commit, because a plain `commit()` only derives run poses and validates. `scene` is the design BEFORE the edit and `newScene` AFTER it
 * (same items, new layer); `room` holds the facts. Owner rule "never change existing items without approval" (8h §16): only FLOOR items whose
 * local floor level differs between the two effective rooms AND that stand on the old level move, to the new level; an item outside the area
 * the zone edit changes, or one that was not on its floor, is untouched. With `options.dims` the SURFACE guests of a moved item follow it
 * (`resupportGuests`, accepted only for guests whose host moved). Run members are not re-levelled here (their poses are derived by
 * `deriveRunPoses`, which the web caller runs on the result, as `relevelForRoom` does). Pure.
 */
export function relevelUnderZoneChange(
  room: RoomDocument,
  scene: Pick<SceneDocument, 'designZones'>,
  newScene: SceneDocument,
  options: { dims?: ReadonlyMap<string, ProductDims>; rootGeometry?: RecessRootGeometryMap } = {},
): ZoneRelevelResult {
  const was = effectiveRoom(room, scene);
  const now = effectiveRoom(room, newScene);
  const runOwned = runOwnedPredicate(newScene);
  const moved = new Set<string>();
  let skippedOffLevel = 0;
  let items: PlacedItem[] = newScene.items.map((item) => {
    if (item.anchor !== 'FLOOR' || runOwned(item)) return item;
    const { x, z } = item.position;
    const before = floorElevationAt(was, x, z);
    const after = floorElevationAt(now, x, z);
    if (Math.abs(before - after) < LEVEL_EPS) return item;
    // Only an item that stands on the old level follows the level change (an item hovering elsewhere is not "fixed" here).
    if (Math.abs(item.position.y - before) > LEVEL_EPS) {
      skippedOffLevel += 1;
      return item;
    }
    moved.add(item.id);
    return { ...item, position: { ...item.position, y: after } };
  });
  if (moved.size === 0) return { scene: newScene, moved: [], count: 0, skippedOffLevel };
  const lifted: SceneDocument = { ...newScene, items };
  if (options.dims) {
    const resupported = resupportGuests(now, lifted, options.dims, options.rootGeometry);
    if (resupported !== lifted) {
      const index = surfaceItemIndex(lifted);
      const byId = new Map(resupported.items.map((i) => [i.id, i]));
      const followers = new Set<string>();
      // Guests of a moved host, and guests of those guests (stacked), in as many rounds as it takes.
      for (let round = 0; round < 8; round++) {
        let grew = false;
        for (const guest of lifted.items) {
          if (guest.anchor !== 'SURFACE' || followers.has(guest.id) || moved.has(guest.id)) continue;
          const host = surfaceHostOf(guest, index);
          if (host && (moved.has(host.id) || followers.has(host.id))) {
            followers.add(guest.id);
            grew = true;
          }
        }
        if (!grew) break;
      }
      items = lifted.items.map((item) => (followers.has(item.id) ? (byId.get(item.id) ?? item) : item));
      for (const id of followers) if (byId.get(id)?.position.y !== lifted.items.find((i) => i.id === id)?.position.y) moved.add(id);
    }
  }
  const ids = [...moved];
  return { scene: { ...newScene, items }, moved: ids, count: ids.length, skippedOffLevel };
}
