import { roomPlanBaseKey, toCaptureKey, type RoomPlanAttributes, type Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment, footprintCorners, polygonDistance } from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, wallsOf } from './polygon';
import { CAPTURED_FLOOR_TOUCH } from './validation';

export interface ClassifyObject {
  category: string; rawCategory?: string; userCorrected?: boolean;
  width: number; depth: number; height: number;
  position: { x: number; y: number; z: number }; // y is the bottom above the floor
  rotationY: number;
  attributes?: RoomPlanAttributes; // Memory only; the worker has no attributes.
}
export interface ClassifyContext {
  floorPolygon: Vec2[]; ceilingHeight: number;
  sections: { label: 'livingRoom' | 'bedroom' | 'bathroom' | 'kitchen' | 'diningRoom'; center: Vec2 }[];
  entrance?: { wallIndex: number; offset: number; width: number };
}
export interface Classification { key: string; ruleId: string | null; confidence: 'high' | 'low' }

/** Metres, ratios and degrees from the taxonomy draft and its Architect review. */
export const CLASSIFY_THRESHOLDS = Object.freeze({
  epsilon: 1e-9, wallDistance: 0.10, wallAngleDegrees: 15, cornerAngleDegrees: 60,
  sectionDistance: 4, ceilingGap: 0.10, floorToCeilingBottom: 0.10,
  floorStanding: CAPTURED_FLOOR_TOUCH, runDistance: 0.05,
  chairWidth: 0.65, stoolHeight: 0.6,
  coffeeHeight: 0.55, coffeeWidth: 0.6, sideWidth: 0.6, sideHeight: 0.75,
  consoleDepth: 0.45, barHeight: 0.95, deskDistance: 0.6,
  diningHeightMin: 0.7, diningHeightMax: 0.8, diningWidth: 0.8,
  bunkHeight: 1.3, cribWidth: 0.8, rangeHeightMin: 0.8, rangeHeightMax: 0.95,
  washerOverlap: 0.5, washerGap: 0.15, toiletDistance: 2,
  trayHeight: 0.2, stepHeight: 0.6,
  tvOverlap: 0.5, tvGapMin: -0.05, tvGapMax: 0.15,
  mountedTvBottom: 0.5, mountedTvDepth: 0.12, mountedTvGapMin: 0, mountedTvGapMax: 1,
  bulkheadHeight: 0.6, bulkheadBottom: 1.6,
  columnWidth: 0.6, columnDepth: 0.6, ductWidth: 0.5, ductDepth: 0.35,
  boilerWidthMin: 0.35, boilerWidthMax: 0.55, boilerDepthMin: 0.2, boilerDepthMax: 0.4,
  boilerHeightMin: 0.6, boilerHeightMax: 0.85, boilerBottomMin: 1.2, boilerBottomMax: 1.8,
  kitchenDistance: 0.10, baseHeightMin: 0.8, baseHeightMax: 0.95, baseDepthMin: 0.5, baseDepthMax: 0.7,
  wallCabinetBottomMin: 1.3, wallCabinetBottomMax: 1.9, wallCabinetDepthMin: 0.3, wallCabinetDepthMax: 0.55,
  tallHeight: 1.8, wardrobeDepth: 0.5,
  nightstandDistance: 0.3, nightstandHeight: 0.75, nightstandWidth: 0.7,
  basinOverlap: 0.3, basinTopGap: 0.05, basinCenterDistance: 0.5, bathroomTallHeight: 1.5,
  entranceDistance: 1.5, shoeHeight: 1.2,
  shelfHeight: 0.4, shelfBottom: 0.5, bookcaseHeight: 1.2,
  drawersHeightMin: 0.6, drawersHeightMax: 1, drawersWidth: 0.8,
  sideboardHeightMin: 0.6, sideboardHeightMax: 0.95, sideboardWidth: 1.2, sideboardDepth: 0.5,
});
const T = CLASSIFY_THRESHOLDS;
const between = (n: number, min: number, max: number) => n >= min && n <= max;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2, p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/** Convex quads of either winding: Sutherland–Hodgman intersection / smaller area. */
export function overlapRatio(a: Vec2[], b: Vec2[]): number {
  a = ensureCounterClockwise(a);
  b = ensureCounterClockwise(b);
  let clipped = a;
  for (let i = 0; i < b.length && clipped.length; i++) {
    const start = b[i]!, end = b[(i + 1) % b.length]!;
    const output: Vec2[] = [];
    let previous = clipped.at(-1)!;
    let previousDistance = cross(start, end, previous);
    for (const current of clipped) {
      const distance = cross(start, end, current);
      const inside = distance >= -T.epsilon, previousInside = previousDistance >= -T.epsilon;
      if (inside !== previousInside) {
        const fraction = previousDistance / (previousDistance - distance);
        output.push([previous[0] + fraction * (current[0] - previous[0]), previous[1] + fraction * (current[1] - previous[1])]);
      }
      if (inside) output.push(current);
      previous = current; previousDistance = distance;
    }
    clipped = output;
  }
  const area = Math.min(polygonArea(a), polygonArea(b));
  return area > T.epsilon ? Math.min(1, Math.max(0, polygonArea(clipped) / area)) : 0;
}

/** Pure, index-aligned classification. Neighbours always use their start keys.
 * Attributes are memory-only: the worker cannot infer lounge chairs or shelf subtypes.
 * Generic storage can still match S14 without the cabinet attribute.
 */
export function classifyCapturedObjects(objects: ClassifyObject[], ctx: ClassifyContext): Classification[] {
  const walls = wallsOf(ctx.floorPolygon);
  const alignment = Math.cos(T.wallAngleDegrees * Math.PI / 180);
  const cornerAlignment = Math.cos(T.cornerAngleDegrees * Math.PI / 180);
  const prepared = objects.map((object) => {
    const skip = object.userCorrected === true || object.rawCategory === undefined;
    const key = skip ? toCaptureKey(object.category, undefined, object.rawCategory) : roomPlanBaseKey(object.rawCategory!, object.attributes);
    const { x, y: bottom, z } = object.position;
    const cos = Math.cos(object.rotationY), sin = Math.sin(object.rotationY);
    const axisX: Vec2 = [cos, -sin], axisZ: Vec2 = [sin, cos];
    const footprint = footprintCorners({ cx: x, cz: z, width: object.width, depth: object.depth, rotationY: object.rotationY });
    const touched = walls.filter((wall) =>
      Math.max(Math.abs(dot(axisX, wall.dir)), Math.abs(dot(axisZ, wall.dir))) >= alignment - T.epsilon &&
      footprint.some((p) => distancePointToSegment(p, wall.start, wall.end) <= T.wallDistance + T.epsilon));
    const corner = touched.some((a) => touched.some((b) => Math.abs(dot(a.dir, b.dir)) <= cornerAlignment + T.epsilon));
    const section = ctx.sections.map((s) => ({ ...s, distance: Math.hypot(x - s.center[0], z - s.center[1]) }))
      .filter((s) => s.distance <= T.sectionDistance)
      .sort((a, b) => a.distance - b.distance || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))[0]?.label;
    const symmetric = key === 'tables' || key.startsWith('tables.') || key === 'beds.bed' || key === 'electronics.television';
    return { object, key, skip, footprint, touched, corner, section, axisX,
      w: symmetric ? Math.max(object.width, object.depth) : object.width,
      d: symmetric ? Math.min(object.width, object.depth) : object.depth,
      h: object.height, bottom, top: bottom + object.height, floor: bottom <= T.floorStanding,
      ceiling: bottom + object.height >= ctx.ceilingHeight - T.ceilingGap };
  });
  const entranceWall = ctx.entrance && walls[ctx.entrance.wallIndex];
  const entrance: Vec2 | undefined = entranceWall && ctx.entrance ? [
    entranceWall.start[0] + entranceWall.dir[0] * (ctx.entrance.offset + ctx.entrance.width / 2),
    entranceWall.start[1] + entranceWall.dir[1] * (ctx.entrance.offset + ctx.entrance.width / 2),
  ] : undefined;
  return prepared.map((p, index): Classification => {
    const result = (key: string, ruleId: string | null, confidence: 'high' | 'low' = 'high'): Classification => ({ key, ruleId, confidence });
    if (p.skip) return result(p.key, null);
    const { key, w, d, h, bottom, top, floor, ceiling, section, touched, corner, object } = p;
    const someNeighbour = (predicate: (neighbour: typeof p) => boolean) => prepared.some((n, i) => i !== index && predicate(n));
    const near = (keys: string[], distance: number) => someNeighbour((n) => keys.includes(n.key) && polygonDistance(p.footprint, n.footprint) <= distance + T.epsilon);
    if (key === 'seating.chair' && object.attributes?.chairArmType === 'existing' && w > T.chairWidth) return result('seating.lounge_chair', 'R-chair-lounge');
    if (key === 'seating.stool' && h >= T.stoolHeight) return result('seating.bar_stool', 'R-stool-bar');
    if (key === 'tables') {
      if (h < T.coffeeHeight && w >= T.coffeeWidth) return result('tables.coffee', 'R-table-coffee');
      if (w < T.sideWidth && h <= T.sideHeight) return result('tables.side', 'R-table-side');
      if (d < T.consoleDepth && touched.length) return result('tables.console', 'R-table-console');
      if (h >= T.barHeight) return result('tables.bar', 'R-table-bar');
      if (near(['office.chair'], T.deskDistance)) return result('office.desk', 'R-table-desk');
      if (between(h, T.diningHeightMin, T.diningHeightMax) && w >= T.diningWidth) return result('tables.dining', 'R-table-dining');
    }
    if (key === 'beds.bed') {
      if (h >= T.bunkHeight) return result('kids.bunk_bed', 'R-bed-bunk');
      if (w < T.cribWidth) return result('kids.crib', 'R-bed-crib', 'low');
    }
    if (key === 'appliances.hob' && floor && between(h, T.rangeHeightMin, T.rangeHeightMax)) return result('appliances.range', 'R-stove-range');
    if (key === 'appliances.washing_machine' && someNeighbour((n) => n.key === key && bottom > n.bottom &&
      Math.abs(bottom - n.top) <= T.washerGap + T.epsilon && overlapRatio(p.footprint, n.footprint) >= T.washerOverlap - T.epsilon)) return result('appliances.dryer', 'R-washer-stacked');
    if (key === 'kitchen.sink' && (section === 'bathroom' || near(['bathroom.toilet'], T.toiletDistance))) return result('bathroom.basin', 'R-sink-bath');
    if (key === 'bathroom.bathtub' && h < T.trayHeight) return result('bathroom.shower_tray', 'R-bathtub-tray');
    if (key === 'structure.stairs' && h < T.stepHeight) return result('structure.step', 'R-stairs-step', 'low');
    if (key !== 'storage' && !key.startsWith('storage.')) return result(key, null);

    const generic = key === 'storage' || key === 'storage.cabinet';
    const run = someNeighbour((n) => n.object.rawCategory === 'storage' && bottom <= n.top && top >= n.bottom && polygonDistance(p.footprint, n.footprint) <= T.runDistance + T.epsilon);
    const floorToCeiling = bottom <= T.floorToCeilingBottom && ceiling;
    if (someNeighbour((tv) => {
      if (tv.key !== 'electronics.television') return false;
      const gap = tv.bottom - top;
      if (gap >= T.tvGapMin - T.epsilon && gap < T.tvGapMax - T.epsilon && overlapRatio(p.footprint, tv.footprint) >= T.tvOverlap - T.epsilon) return true;
      return tv.bottom > T.mountedTvBottom && tv.d < T.mountedTvDepth && between(gap, T.mountedTvGapMin, T.mountedTvGapMax) && touched.some((wall) => {
        if (!tv.touched.some((w) => w.index === wall.index)) return false;
        const along = dot([tv.object.position.x, tv.object.position.z], wall.dir);
        const extent = p.footprint.map((v) => dot(v, wall.dir));
        return along >= Math.min(...extent) - T.epsilon && along <= Math.max(...extent) + T.epsilon;
      });
    })) return result('storage.tv_unit', 'S1');
    if (ceiling && h <= T.bulkheadHeight && bottom >= T.bulkheadBottom && touched.length) return result('structure.bulkhead', 'S2');
    if (floorToCeiling && w <= T.columnWidth && d <= T.columnDepth && !run && !corner) return result('structure.column', 'S3', 'low');
    if (floorToCeiling && d <= T.ductDepth && w < T.ductWidth && corner) return result('utilities.duct_box', 'S4', 'low');
    if (between(w, T.boilerWidthMin, T.boilerWidthMax) && between(d, T.boilerDepthMin, T.boilerDepthMax) &&
      between(h, T.boilerHeightMin, T.boilerHeightMax) && between(bottom, T.boilerBottomMin, T.boilerBottomMax) && touched.length && !run) return result('climate.combi_boiler', 'S5', 'low');
    // A RoomPlan sink starts as kitchen.sink even in a bathroom; keep vanities for S11.
    const kitchenContext = section !== 'bathroom' && !near(['bathroom.toilet'], T.toiletDistance);
    if (generic && kitchenContext && floor && (section === 'kitchen' || near(['kitchen.sink', 'bathroom.basin', 'appliances.hob', 'appliances.range', 'appliances.dishwasher'], T.kitchenDistance)) &&
      between(h, T.baseHeightMin, T.baseHeightMax) && between(d, T.baseDepthMin, T.baseDepthMax)) return result(touched.length ? 'kitchen.base_cabinet' : 'kitchen.island', 'S6');
    if (generic && section === 'kitchen' && between(bottom, T.wallCabinetBottomMin, T.wallCabinetBottomMax) && between(d, T.wallCabinetDepthMin, T.wallCabinetDepthMax)) return result('kitchen.wall_cabinet', 'S7');
    if (generic && section === 'kitchen' && h >= T.tallHeight) return result('kitchen.tall_cabinet', 'S8');
    if (generic && floor && h >= T.tallHeight && d >= T.wardrobeDepth) {
      const widthEnds: Vec2[] = [-1, 1].map((side) => [object.position.x + side * w / 2 * p.axisX[0], object.position.z + side * w / 2 * p.axisX[1]]);
      // Both ends may touch the same wall; this is harmless for realistic box sizes.
      const wallToWall = widthEnds.every((end) => walls.some((wall) => distancePointToSegment(end, wall.start, wall.end) <= T.wallDistance + T.epsilon));
      return result(ceiling || wallToWall ? 'storage.built_in_wardrobe' : 'storage.wardrobe', 'S9');
    }
    if (floor && h < T.nightstandHeight && w < T.nightstandWidth && near(['beds.bed'], T.nightstandDistance)) return result('beds.nightstand', 'S10');
    if (generic && section === 'bathroom') {
      const someBasin = (predicate: (neighbour: typeof p) => boolean) => someNeighbour((n) => (n.key === 'kitchen.sink' || n.key === 'bathroom.basin') && predicate(n));
      if (someBasin((n) => top <= n.top + T.basinTopGap + T.epsilon && overlapRatio(p.footprint, n.footprint) >= T.basinOverlap - T.epsilon)) return result('bathroom.vanity_unit', 'S11');
      if (someBasin((n) => bottom >= n.top - T.basinTopGap - T.epsilon && Math.hypot(object.position.x - n.object.position.x, object.position.z - n.object.position.z) <= T.basinCenterDistance + T.epsilon)) return result('bathroom.mirror_cabinet', 'S11');
      if (h >= T.bathroomTallHeight) return result('bathroom.tall_cabinet', 'S11');
    }
    if (floor && h <= T.shoeHeight && entrance && (pointInPolygon(entrance, p.footprint) || p.footprint.some((a, i) => distancePointToSegment(entrance, a, p.footprint[(i + 1) % p.footprint.length]!) <= T.entranceDistance + T.epsilon))) return result('entrance.shoe_cabinet', 'S12', 'low');
    if (key === 'storage.shelf') {
      if (touched.length && h < T.shelfHeight && bottom > T.shelfBottom) return result('storage.wall_shelf', 'S13');
      if (floor && h >= T.bookcaseHeight) return result('storage.bookcase', 'S13');
    }
    if (generic && floor) {
      if (section === 'bedroom' && between(h, T.drawersHeightMin, T.drawersHeightMax) && w > T.drawersWidth) return result('storage.chest_of_drawers', 'S14');
      if (section === 'livingRoom' && between(h, T.sideboardHeightMin, T.sideboardHeightMax) && w >= T.sideboardWidth && d <= T.sideboardDepth) return result('storage.sideboard', 'S14');
    }
    return result(key, 'S15');
  });
}
