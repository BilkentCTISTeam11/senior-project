import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import { footprintOf, productKind, type ProductDims } from '../validation';
import { DESIGN_STANDARDS as DS, diningPulloutTravelM, diningTuckLimitM, type ChairTuckGeometry } from './designStandards';
import { diningSeatPair, preferredFacingAngle } from './effective';
import { angleError } from './scoring';
import type { LayoutInput } from './types';

/**
 * Owner decisions 2026-12-01 (D3, D5): the shared chair-at-table measures. The generator (diningArchetypes.ts), the functional quality
 * gate (functionalQuality.ts), cohesion (cohesion.ts) and the API guard (living-guard.ts `diningGuardScore`) all call these, so a chair
 * is judged the same way everywhere:
 *
 *   front offset  `DESIGN_STANDARDS.dining.chairFrontOffsetM` semantics: the chair's front-edge centre (centre + facing x depth / 2)
 *                 projected on the outward normal of its table side, minus the table's half extent along that normal. Positive = a gap,
 *                 negative = the front edge that far under the table top. The side is the generator's: a long side when the chair centre
 *                 lies relatively further out along the depth axis (|v| / b >= |u| / a), else an end.
 *   tuck limit    `diningTuckLimitM` with the chair's lateral slack on that side (corner legs unknown: the chair's whole width must lie
 *                 `dining.tuck.legInsetM` inside the side's ends).
 *   facing        min(angle to the table centre, angle to the square pose of `preferredFacingAngle`), the cohesion measure (D5).
 */

export interface DiningTableFrame {
  centre: Vec2;
  /** Unit vectors of the table's depth (front) and width (right) axes. */
  front: Vec2;
  right: Vec2;
  /** Half width (along `right`) and half depth (along `front`). */
  a: number;
  b: number;
  height: number;
}

export function tableFrameOf(table: PlacedItem, dims: ProductDims, polygon: readonly Vec2[]): DiningTableFrame {
  const fp = footprintOf(table, dims, polygon as Vec2[]);
  const s = Math.sin(fp.rotationY), c = Math.cos(fp.rotationY);
  return { centre: [fp.cx, fp.cz], front: [s, c], right: [c, -s], a: fp.width / 2, b: fp.depth / 2, height: dims.height };
}

export interface SeatSide {
  /** Outward normal of the side. */
  normal: Vec2;
  /** Table half extent along `normal` (centre to that edge). */
  edge: number;
  /** Seat centre along the side, from its middle. */
  along: number;
  /** Half length of the side. */
  sideHalf: number;
}

export function seatSideOf(t: DiningTableFrame, point: Vec2): SeatSide {
  const dx = point[0] - t.centre[0], dz = point[1] - t.centre[1];
  const u = dx * t.right[0] + dz * t.right[1], v = dx * t.front[0] + dz * t.front[1];
  if (Math.abs(v) / Math.max(t.b, 1e-9) >= Math.abs(u) / Math.max(t.a, 1e-9)) {
    const sign = v < 0 ? -1 : 1;
    return { normal: [t.front[0] * sign, t.front[1] * sign], edge: t.b, along: u, sideHalf: t.a };
  }
  const sign = u < 0 ? -1 : 1;
  return { normal: [t.right[0] * sign, t.right[1] * sign], edge: t.a, along: v, sideHalf: t.b };
}

/** The chair's front-edge centre in plan (its own facing, footprint rotation). */
function frontPoint(chair: PlacedItem, dims: ProductDims, polygon: readonly Vec2[]): Vec2 {
  const rot = placedItemRotationY(chair, polygon as Vec2[]);
  return [chair.position.x + (Math.sin(rot) * dims.depth) / 2, chair.position.z + (Math.cos(rot) * dims.depth) / 2];
}

export interface ChairAtTable {
  /** `chairFrontOffsetM` value (signed, m). */
  offsetM: number;
  /** How deep the front may go under the top here (m, >= 0; 0 = no tuck permitted). */
  tuckLimitM: number;
  /** How much deeper than the limit (plus `overTuckToleranceM` for a permitted tuck) the chair is tucked (m, >= 0; > 0 = over-tucked). */
  overTuckM: number;
  /** Travel back to the seated reference pose; the pull-out strip starts this far behind the back edge. */
  travelM: number;
  geometry: ChairTuckGeometry;
}

/** The D3 measure of a placed chair (any seat) at a placed table. */
export function chairAtTable(chair: PlacedItem, chairDims: ProductDims, t: DiningTableFrame, tableDims: ProductDims, polygon: readonly Vec2[]): ChairAtTable {
  const side = seatSideOf(t, [chair.position.x, chair.position.z]);
  const f = frontPoint(chair, chairDims, polygon);
  const offsetM = (f[0] - t.centre[0]) * side.normal[0] + (f[1] - t.centre[1]) * side.normal[1] - side.edge;
  const geometry: ChairTuckGeometry = {
    tucks: productKind(chairDims, 'FLOOR') === 'chair' && productKind(tableDims, 'FLOOR') === 'table',
    chairDepthM: chairDims.depth,
    tableHeightM: tableDims.height,
    lateralSlackM: side.sideHalf - (Math.abs(side.along) + chairDims.width / 2),
  };
  const tuckLimitM = diningTuckLimitM(geometry);
  return {
    offsetM, tuckLimitM, geometry,
    // The measuring slack applies to a permitted tuck only: where no tuck is permitted any overlap of the top counts.
    overTuckM: Math.max(0, -offsetM - tuckLimitM - (tuckLimitM > 0 ? DS.dining.tuck.overTuckToleranceM : 1e-6)),
    travelM: diningPulloutTravelM(offsetM),
  };
}

/**
 * D5 (B3 fix): how far (rad) a seat is turned from its table, min(angle to the table centre, angle to its square pose: the inward
 * normal of its nearest table side, `preferredFacingAngle` with the solver's seat pair). The ONE chair-facing measure of cohesion, the
 * quality gate and the API guard. `input` needs only `room.floorPolygon` and `products`.
 */
export function diningChairFacingRad(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: { readonly items: readonly PlacedItem[] },
  chair: PlacedItem,
  chairDims: ProductDims,
  table: PlacedItem,
  tableDims: ProductDims,
): number {
  const polygon = input.room.floorPolygon as Vec2[];
  const rot = placedItemRotationY(chair, polygon);
  const point: Vec2 = [chair.position.x, chair.position.z];
  const centre = angleError(rot, Math.atan2(table.position.x - point[0], table.position.z - point[1]));
  const pair = diningSeatPair(chairDims, tableDims, table.id);
  const preferred = preferredFacingAngle(input as LayoutInput, scene as unknown as SceneDocument, { facing: table.id, pair }, chairDims, point);
  return Math.min(centre, preferred === undefined ? Infinity : angleError(rot, preferred));
}
