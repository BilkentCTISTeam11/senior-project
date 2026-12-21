import type { SceneDocument, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { minCeilingOverFootprint } from '../ceilingSurface';
import { defaultWallMountHeight } from '../mountRules';
import { pointInPolygon, wallsOf, type WallSegment } from '../polygon';
import { footprintOf, type ProductDims } from '../validation';
import { hasPositionalField, namedWallOf, PAIR_OFFSETS, VIEWING_ANGLE_RAD, VIEWING_BAND } from './effective';
import { detectGroups } from './groups';
import { layoutKinds } from './kinds';
import type { LayoutRelation, LayoutRelations } from './relations';
import type { LayoutInput } from './types';

/**
 * AI-16 A (rev 2 items 2-8): which re-target a seat-TV pair took. `a`: the TV moved to an opposite wall inside the viewing band,
 * the seat stays. `b`: the TV moved onto the seat's wall, the seat floats in front of it. `c`: the TV keeps its wall, the seat
 * floats in front of it. `d`: the TV left its wall and stands free (the solver's `focal` rule places it in the band). AI-18 `e`
 * (`floatingSeatRetarget`, after a solve): a wall-less seat outside the band drops its zone and floats in front of its TV.
 */
export type LivingPairOption = 'a' | 'b' | 'c' | 'd' | 'e';

export interface LivingPairChange {
  tv: string;
  seat: string;
  /** `a`-`d`: `livingPairRetarget`. `e` (AI-18 EXT): `floatingSeatRetarget`, a wall-less seat floats in front of its TV. */
  option: LivingPairOption;
  /** The TV's named wall before and after (undefined after `d`; in `e` unchanged, undefined for a TV without a named wall). */
  tvWall: { from: number | undefined; to: number | undefined };
  /** The seat's named wall before (it loses it in `b` and `c`); none in `e`. */
  seatWall?: number;
  /** The seat's zone was dropped because its front-pair point lies outside it (always in `e`). */
  seatZoneDropped?: true;
  /** `e`: seating-group members of the seat whose only position was the same zone, which they dropped too. */
  membersZoneDropped?: string[];
}

export interface LivingPairOptions {
  /** Item ids never edited (moved instances); scene items that are not requests are always left alone. */
  locked?: ReadonlySet<string>;
}

/** Re-targeting needs the TV wall to look back at the seat at least this much (cos 134°). */
const OPPOSITE_DOT = -0.7;
/** Free wall length a moved TV needs beyond its own width. */
const TV_SIDE_MARGIN_M = 0.2;
/** Room depth margin for a floating seat (passage behind it): tvDepth + viewGap + seatDepth + this. */
const FLOAT_MARGIN_M = 0.6;
/** Preferred edge gap when more than one opposite wall is in the band. */
const BAND_MIDDLE_M = (VIEWING_BAND.minM + VIEWING_BAND.maxM) / 2;

interface Described {
  dims: ProductDims;
  anchor: LayoutInput['requests'][number]['anchor'];
  kinds: string[];
}

const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const along = (wall: WallSegment, p: Vec2): number => (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
const pointOn = (wall: WallSegment, t: number, inward = 0): Vec2 => [
  wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * inward,
  wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * inward,
];

/**
 * The span of `seatWall` that faces `other` (both walls projected on `seatWall`'s axis), its length, and the wall-to-wall distance
 * along `seatWall`'s inward normal measured from the middle of that span (L-rooms: from the overlap, rev 2 item 6). Undefined when
 * `other` does not look back (dot > -0.7) or nothing overlaps.
 */
export function wallFacing(seatWall: WallSegment, other: WallSegment): { overlap: number; mid: number; distance: number } | undefined {
  const facing = dot(seatWall.inwardNormal, other.inwardNormal);
  if (facing > OPPOSITE_DOT) return undefined;
  const a = along(seatWall, other.start),
    b = along(seatWall, other.end);
  const lo = Math.max(0, Math.min(a, b)),
    hi = Math.min(seatWall.length, Math.max(a, b));
  if (hi - lo <= 1e-9) return undefined;
  const mid = (lo + hi) / 2;
  const p = pointOn(seatWall, mid);
  const distance = ((p[0] - other.start[0]) * other.inwardNormal[0] + (p[1] - other.start[1]) * other.inwardNormal[1]) / -facing;
  return distance > 0 ? { overlap: hi - lo, mid, distance } : undefined;
}

/** Free depth of the room in front of `wall` at `t` along it: the nearest wall that looks back, along the inward normal. */
function depthAt(walls: readonly WallSegment[], wall: WallSegment, t: number): number {
  const origin = pointOn(wall, t);
  let best = Number.POSITIVE_INFINITY;
  for (const other of walls) {
    if (other.index === wall.index) continue;
    const facing = dot(wall.inwardNormal, other.inwardNormal);
    if (facing >= -1e-9) continue;
    const distance =
      ((origin[0] - other.start[0]) * other.inwardNormal[0] + (origin[1] - other.start[1]) * other.inwardNormal[1]) / -facing;
    if (distance <= 1e-9) continue;
    const hit: Vec2 = [origin[0] + wall.inwardNormal[0] * distance, origin[1] + wall.inwardNormal[1] * distance];
    const u = along(other, hit);
    if (u < -1e-6 || u > other.length + 1e-6) continue;
    best = Math.min(best, distance);
  }
  return best;
}

/** The describe helper shared by both re-targets: dims, anchor and layout kinds of a request or a scene item. */
function describer(input: Pick<LayoutInput, 'scene' | 'products' | 'requests'>): (id: string) => Described | undefined {
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  const sceneItems = new Map(input.scene.items.map((i) => [i.id, i]));
  return (id) => {
    const owner = requests.get(id) ?? sceneItems.get(id);
    const dims = owner && input.products.get(owner.productId);
    return owner && dims ? { dims, anchor: owner.anchor, kinds: layoutKinds(dims, owner.anchor) } : undefined;
  };
}

/**
 * AI-16 A (rev 2 item 5): every FLOOR TV unit linked by `facing` (either way) to seating, with its largest seat (footprint, then the
 * smaller id); `seatUse` counts how many TVs chose each seat (a seat chosen by two TVs is skipped by both re-targets).
 */
function seatTvPairs(
  input: Pick<LayoutInput, 'scene' | 'requests'> & { relations: LayoutRelations },
  describe: (id: string) => Described | undefined,
): { pairs: { tv: string; seat: string }[]; seatUse: Map<string, number> } {
  const area = (d: Described) => d.dims.width * d.dims.depth;
  const isTv = (d: Described | undefined) => !!d && d.kinds.includes('focal') && d.anchor === 'FLOOR';
  const isSeat = (d: Described | undefined) => !!d && d.kinds.includes('seating');
  const tvIds = [...new Set([...input.requests.map((r) => r.itemId), ...input.scene.items.map((i) => i.id)])].filter((id) => isTv(describe(id))).sort();
  const pairs: { tv: string; seat: string }[] = [];
  for (const tv of tvIds) {
    const partners = new Set<string>();
    for (const r of input.relations.items) {
      if (r.item === tv && r.facing !== undefined) partners.add(r.facing);
      if (r.facing === tv) partners.add(r.item);
    }
    const seats = [...partners].filter((id) => isSeat(describe(id)));
    if (seats.length === 0) continue;
    seats.sort((a, b) => {
      const delta = area(describe(b)!) - area(describe(a)!);
      return Math.abs(delta) > 1e-12 ? delta : a < b ? -1 : a > b ? 1 : 0;
    });
    pairs.push({ tv, seat: seats[0]! });
  }
  const seatUse = new Map<string, number>();
  for (const p of pairs) seatUse.set(p.seat, (seatUse.get(p.seat) ?? 0) + 1);
  return { pairs, seatUse };
}

/**
 * AI-16 A: the seat-TV pair check, applied to the translated relations before a solve (the API calls it; `solveLayout` never
 * does, so the solver keeps "model fields are never rewritten"). For each TV unit (FLOOR, `focal` kind) linked by `facing` (either
 * way) to seating, paired with its largest seat only (a seat paired with more than one TV is skipped), where both have a named wall
 * (`against` or `centeredOn` a wall; a scene seat its `wallIndex`): the pair is valid when the TV wall looks back at the seat wall
 * (dot <= -0.7), they overlap along the seat wall by at least the TV width, and the edge gap (wall-to-wall distance minus seat and TV
 * depth, from the overlap's middle) is inside the viewing band (1.5-3.5 m, +-0.1). Otherwise, in order:
 *  (a) the TV moves to an in-band opposite wall with free length >= TV width + 0.2 m (seat stays);
 *  (b) the TV moves onto the seat's wall when the room in front of it is deep enough (TV + viewGap + seat + 0.6 m), and the seat
 *      floats (loses its named wall, keeps its zone, `facing` becomes the TV: the `front` pair puts it `viewGap` in front of the TV);
 *  (c) the TV keeps its wall and the seat floats in front of it (same depth rule);
 *  (d) the TV leaves its wall (free-standing; the `focal` rule places it in the band in front of the seat).
 * The TV drops `centeredOn` and its zone when it moves (in `b` it takes the seat's zone when its mount point lies inside it); a seat
 * whose front-pair point would leave its zone loses the zone. A scene item or a `locked` (moved) item is never edited: a fixed TV
 * goes to (c), a fixed seat allows (a) or (d) only. Free length = wall length (in (a) only the span facing the seat wall) -
 * openings and fixed items in it - widths of other requests named on it; nothing mounted at or above the unit's height counts. Seat depth comes from the product's bounding box (a corner sofa overstates it; accepted). Pure.
 */
export function livingPairRetarget(
  input: Pick<LayoutInput, 'room' | 'scene' | 'products' | 'requests'> & { relations: LayoutRelations },
  options: LivingPairOptions = {},
): { relations: LayoutRelations; changes: LivingPairChange[] } {
  const walls = wallsOf(input.room.floorPolygon);
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  const sceneItems = new Map(input.scene.items.map((i) => [i.id, i]));
  const locked = (id: string) => options.locked?.has(id) === true || !requests.has(id);
  const describe = describer(input);
  const relations = new Map(input.relations.items.map((r) => [r.item, { ...r }]));
  const wallOf = (id: string): number | undefined => {
    if (requests.has(id)) {
      const r = relations.get(id);
      return r ? namedWallOf(r) : undefined;
    }
    return sceneItems.get(id)?.wallIndex;
  };
  const { pairs, seatUse } = seatTvPairs(input, describe);

  const zonePolygon = (id: string | undefined) => (id === undefined ? undefined : input.relations.zones.find((z) => z.id === id)?.polygon);
  const zoneOfRelation = (r: LayoutRelation | undefined) => (r?.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : r?.zone);
  /**
   * Length of `span` (along the wall; default the whole wall) - openings and fixed items inside it - widths of the other requests
   * named on the wall (rev 2 item 4; their place along it is not known yet, so each counts in full, capped at the span). A window
   * whose sill is above the TV unit does not count: a low unit stands under it (the h4 west wall). Nor does a wall-mounted item
   * whose bottom is at or above the TV unit's height (a scene item by its `position.y`, a request by its category's default mount
   * height, `defaultWallMountHeight`): the unit stands under it (review fix 4).
   */
  const freeLength = (wallIndex: number, exclude: readonly string[], tvHeight: number, span?: readonly [number, number]): number => {
    const wall = walls[wallIndex]!;
    const [lo, hi] = span ?? [0, wall.length];
    const inSpan = (a: number, b: number) => Math.max(0, Math.min(hi, b) - Math.max(lo, a));
    let used = input.room.openings
      .filter((o) => o.wallIndex === wallIndex && !(o.type === 'WINDOW' && o.sillHeight >= tvHeight))
      .reduce((n, o) => n + inSpan(o.offset, o.offset + o.width), 0);
    for (const item of input.scene.items) {
      if (requests.has(item.id) || exclude.includes(item.id) || item.wallIndex !== wallIndex) continue;
      if (item.anchor === 'WALL' && item.position.y + 1e-9 >= tvHeight) continue;
      const width = input.products.get(item.productId)?.width ?? 0;
      const c = along(wall, [item.position.x, item.position.z]);
      used += inSpan(c - width / 2, c + width / 2);
    }
    const wallAngle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
    // CV2-23 C0c: the ceiling over the request's own footprint at the wall's middle (it was the ceiling at that one point).
    // The footprint sits in the room: its back face is flush with the wall (centre depth / 2 inward, as `wallMountPoint`).
    const ceilingFor = (dims: { width: number; depth: number }) => {
      const [cx, cz] = pointOn(wall, wall.length / 2, dims.depth / 2);
      return minCeilingOverFootprint(
        input.room,
        footprintCorners({ cx, cz, width: dims.width, depth: dims.depth, rotationY: wallAngle }),
      );
    };
    for (const [id, r] of relations) {
      if (!requests.has(id) || exclude.includes(id) || namedWallOf(r) !== wallIndex) continue;
      const request = requests.get(id)!;
      const dims = input.products.get(request.productId);
      if (!dims) continue;
      if (request.anchor === 'WALL' && defaultWallMountHeight(dims.categorySlug, dims.height, ceilingFor(dims)) + 1e-9 >= tvHeight) continue;
      used += Math.min(dims.width, hi - lo);
    }
    return hi - lo - used;
  };
  /** Where along `wall` the seat's area is: the point nearest its zone's centre, else the wall's middle. */
  const anchorAlong = (wall: WallSegment, zone: readonly Vec2[] | undefined): number => {
    if (!zone || zone.length === 0) return wall.length / 2;
    const c: Vec2 = [zone.reduce((n, p) => n + p[0], 0) / zone.length, zone.reduce((n, p) => n + p[1], 0) / zone.length];
    return Math.max(0, Math.min(wall.length, along(wall, c)));
  };

  const changes: LivingPairChange[] = [];
  for (const { tv, seat } of pairs) {
    if (seatUse.get(seat)! > 1) continue;
    const seatWallIndex = wallOf(seat),
      tvWallIndex = wallOf(tv);
    if (seatWallIndex === undefined || tvWallIndex === undefined) continue;
    const seatWall = walls[seatWallIndex],
      tvWall = walls[tvWallIndex];
    const seatInfo = describe(seat),
      tvInfo = describe(tv);
    if (!seatWall || !tvWall || !seatInfo || !tvInfo) continue;
    const seatDepth = seatInfo.dims.depth,
      tvDepth = tvInfo.dims.depth,
      tvWidth = tvInfo.dims.width;
    const inBand = (wall: WallSegment) => {
      const f = wallFacing(seatWall, wall);
      if (!f || f.overlap + 1e-9 < tvWidth) return undefined;
      const gap = f.distance - seatDepth - tvDepth;
      const ok = gap >= VIEWING_BAND.minM - VIEWING_BAND.toleranceM && gap <= VIEWING_BAND.maxM + VIEWING_BAND.toleranceM;
      return ok ? gap : undefined;
    };
    if (tvWallIndex !== seatWallIndex && inBand(tvWall) !== undefined) continue;

    const seatRelation = relations.get(seat);
    const tvRelation = relations.get(tv);
    const tvLocked = locked(tv) || tvRelation?.centeredOn?.type === 'opening',
      seatLocked = locked(seat) || seatRelation?.centeredOn?.type === 'opening';
    const seatZoneId = zoneOfRelation(seatRelation);
    const seatZone = zonePolygon(seatZoneId);
    const exclude = [tv, seat];
    const floatDepth = tvDepth + PAIR_OFFSETS.viewGap + seatDepth + FLOAT_MARGIN_M;
    const record = (option: LivingPairOption, to: number | undefined, seatZoneDropped = false) =>
      changes.push({ tv, seat, option, tvWall: { from: tvWallIndex, to }, seatWall: seatWallIndex, ...(seatZoneDropped ? { seatZoneDropped: true as const } : {}) });
    const moveTv = (wallIndex: number | undefined, zone: string | undefined) => {
      if (!tvRelation) return;
      delete tvRelation.centeredOn;
      delete tvRelation.zone;
      if (wallIndex === undefined) delete tvRelation.against;
      else tvRelation.against = { wallIndex };
      if (zone !== undefined) tvRelation.zone = zone;
    };
    /** The seat loses its named wall and faces the TV; it keeps its zone unless its front-pair point leaves the zone. */
    const floatSeat = (wall: WallSegment): boolean => {
      if (!seatRelation) return false;
      const centred = seatRelation.centeredOn;
      delete seatRelation.against;
      delete seatRelation.centeredOn;
      if (centred?.type === 'zone' && seatRelation.zone === undefined) seatRelation.zone = centred.zoneId;
      if (centred?.type === 'item') seatRelation.centeredOn = centred;
      // Review fix 4: a floating seat is placed by its `front` pair, so it always faces this TV (not a table or an armchair).
      seatRelation.facing = tv;
      if (!seatZone) return false;
      const point = pointOn(wall, anchorAlong(wall, seatZone), tvDepth + PAIR_OFFSETS.viewGap + seatDepth / 2);
      if (pointInPolygon(point, seatZone)) return false;
      delete seatRelation.zone;
      return true;
    };

    // (a) an opposite wall in the band, the seat stays.
    if (!tvLocked && tvRelation) {
      const options = walls
        .filter((w) => w.index !== tvWallIndex && w.index !== seatWallIndex)
        .flatMap((w) => {
          const gap = inBand(w);
          // Review fix 4: free length over the span of `w` that faces the seat wall, not the whole wall (an L-room's long wall).
          const f = gap === undefined ? undefined : wallFacing(w, seatWall);
          const span = f && ([f.mid - f.overlap / 2, f.mid + f.overlap / 2] as const);
          return gap !== undefined && span && freeLength(w.index, exclude, tvInfo.dims.height, span) + 1e-9 >= tvWidth + TV_SIDE_MARGIN_M ? [{ w, gap }] : [];
        })
        .sort((x, y) => Math.abs(x.gap - BAND_MIDDLE_M) - Math.abs(y.gap - BAND_MIDDLE_M) || x.w.index - y.w.index);
      if (options[0]) {
        moveTv(options[0].w.index, undefined);
        record('a', options[0].w.index);
        continue;
      }
    }
    // (b) the TV onto the seat's wall, the seat floats in front of it.
    if (!tvLocked && !seatLocked && tvRelation && seatRelation && tvWallIndex !== seatWallIndex) {
      const t = anchorAlong(seatWall, seatZone);
      if (depthAt(walls, seatWall, t) + 1e-9 >= floatDepth && freeLength(seatWallIndex, exclude, tvInfo.dims.height) + 1e-9 >= tvWidth + TV_SIDE_MARGIN_M) {
        const mount = pointOn(seatWall, t, tvDepth / 2);
        const takeZone = seatZone && seatZoneId !== undefined && pointInPolygon(mount, seatZone) ? seatZoneId : undefined;
        moveTv(seatWallIndex, takeZone);
        const dropped = floatSeat(seatWall);
        record('b', seatWallIndex, dropped);
        continue;
      }
    }
    // (c) the TV keeps its wall, the seat floats in front of it.
    if (!seatLocked && seatRelation && depthAt(walls, tvWall, anchorAlong(tvWall, seatZone)) + 1e-9 >= floatDepth) {
      const dropped = floatSeat(tvWall);
      record('c', tvWallIndex, dropped);
      continue;
    }
    // (d) the TV stands free; the solver's `focal` rule puts it in the band in front of the seat.
    if (!tvLocked && tvRelation) {
      moveTv(undefined, undefined);
      record('d', undefined);
    }
  }
  if (changes.length === 0) return { relations: input.relations, changes };
  return { relations: { ...input.relations, items: input.relations.items.map((r) => relations.get(r.item)!) }, changes };
}

/**
 * AI-18 EXT (spec 3.3, rev 2 item 5): a wall-less seat that the solve left outside the viewing band floats in front of its TV. Same
 * pairs as `livingPairRetarget` (every TV with its largest seat; a seat chosen by two TVs skipped; scene and `locked` items never
 * edited). For a pair whose seat is a request with no named wall and a zone (`zone` or `centeredOn` a zone), whose TV is placed in
 * `scene`, and which `viewingOf` judges not ok: the seat drops its zone (and a `centeredOn` zone) and faces the TV, so the solver's
 * `front` pair puts it `viewGap` in front of the TV. Only when the seat has no positional field left after that (a seat `beside`
 * or `centeredOn` an item stays as the model put it). Seating-group members of that seat (`detectGroups`) whose only position is
 * the same zone (no positional field other than `centeredOn` that zone) drop it too, so the coffee table and armchairs follow the
 * sofa (`membersZoneDropped`; a locked member keeps it). Change record option `e`. Runs after a solve (only the solve knows whether
 * the free seat reached the band); the API keeps the floated solve only when it is better (pipeline). Pure.
 */
export function floatingSeatRetarget(
  input: Pick<LayoutInput, 'room' | 'scene' | 'products' | 'requests'> & { relations: LayoutRelations },
  scene: SceneDocument,
  options: LivingPairOptions = {},
): { relations: LayoutRelations; changes: LivingPairChange[] } {
  const requests = new Set(input.requests.map((r) => r.itemId));
  const locked = (id: string) => options.locked?.has(id) === true || !requests.has(id);
  const describe = describer(input);
  const relations = new Map(input.relations.items.map((r) => [r.item, { ...r }]));
  const { pairs, seatUse } = seatTvPairs(input, describe);
  const zoneIds = (r: LayoutRelation) => [r.zone, r.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : undefined].filter((z): z is string => z !== undefined);
  const dropZone = (r: LayoutRelation) => {
    delete r.zone;
    if (r.centeredOn?.type === 'zone') delete r.centeredOn;
  };
  const groups = detectGroups(
    [
      ...input.requests.map((r) => ({ id: r.itemId, productId: r.productId, anchor: r.anchor })),
      ...input.scene.items.filter((i) => !requests.has(i.id)).map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
    ],
    input.products,
    input.relations.items,
  );
  const changes: LivingPairChange[] = [];
  for (const { tv, seat } of pairs) {
    if (seatUse.get(seat)! > 1 || locked(seat)) continue;
    const seatRelation = relations.get(seat);
    // A named wall (`against`, `centeredOn` a wall) is a positional field: the check below leaves it to `livingPairRetarget`.
    if (!seatRelation) continue;
    const zones = zoneIds(seatRelation);
    if (zones.length === 0) continue;
    const floated: LayoutRelation = { ...seatRelation };
    dropZone(floated);
    if (hasPositionalField(floated)) continue;
    if (viewingOf(input, scene, seat, tv)?.ok !== false) continue;
    dropZone(seatRelation);
    seatRelation.facing = tv;
    const members: string[] = [];
    const group = groups.find((g) => g.type === 'seating' && g.anchor === seat);
    for (const member of group?.members ?? []) {
      const r = relations.get(member.id);
      if (!r || locked(member.id) || member.role === 'focal') continue;
      const own = zoneIds(r);
      if (own.length === 0 || !own.every((z) => zones.includes(z))) continue;
      const rest: LayoutRelation = { ...r };
      dropZone(rest);
      if (hasPositionalField(rest)) continue;
      dropZone(r);
      members.push(member.id);
    }
    const tvRelation = relations.get(tv);
    const tvWall = tvRelation ? namedWallOf(tvRelation) : input.scene.items.find((i) => i.id === tv)?.wallIndex;
    changes.push({
      tv, seat, option: 'e', tvWall: { from: tvWall, to: tvWall }, seatZoneDropped: true,
      ...(members.length > 0 ? { membersZoneDropped: members.sort() } : {}),
    });
  }
  if (changes.length === 0) return { relations: input.relations, changes };
  return { relations: { ...input.relations, items: input.relations.items.map((r) => relations.get(r.item)!) }, changes };
}

/**
 * AI-16 A: how a placed seat sees a placed TV unit: the edge gap of their footprints and the angle between the seat's front and the
 * TV's centre; `ok` when the gap is in the viewing band (+-0.1 m) and the angle is at most 30° (the `groupCohesion` focal
 * predicate). Undefined while either is not placed. The API keeps a re-targeted solve only when every changed pair is `ok`.
 */
export function viewingOf(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: SceneDocument,
  seatId: string,
  tvId: string,
): { gapM: number; angleRad: number; ok: boolean } | undefined {
  const seat = scene.items.find((i) => i.id === seatId),
    tv = scene.items.find((i) => i.id === tvId);
  const seatDims = seat && input.products.get(seat.productId),
    tvDims = tv && input.products.get(tv.productId);
  if (!seat || !tv || !seatDims || !tvDims) return undefined;
  const polygon = input.room.floorPolygon;
  const gapM = polygonDistance(footprintCorners(footprintOf(seat, seatDims, polygon)), footprintCorners(footprintOf(tv, tvDims, polygon)));
  const a = placedItemRotationY(seat, polygon);
  const d: Vec2 = [tv.position.x - seat.position.x, tv.position.z - seat.position.z];
  const angleRad = Math.abs(Math.atan2(d[0] * Math.cos(a) - d[1] * Math.sin(a), d[0] * Math.sin(a) + d[1] * Math.cos(a)));
  const ok =
    gapM >= VIEWING_BAND.minM - VIEWING_BAND.toleranceM && gapM <= VIEWING_BAND.maxM + VIEWING_BAND.toleranceM && angleRad <= VIEWING_ANGLE_RAD + 1e-9;
  return { gapM, angleRad, ok };
}

