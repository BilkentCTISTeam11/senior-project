// An independent oracle for the authored orthogonal rooms and aligned floor boxes.
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

type Point = readonly [number, number];
type Rect = readonly [left: number, near: number, right: number, far: number];

export interface RouteAnchor {
  readonly kind: 'opening' | 'activity' | 'point';
  readonly id: string;
  readonly point: Point;
}

export type ZoningCheck =
  | { readonly kind: 'route'; readonly from: RouteAnchor; readonly to: RouteAnchor; readonly widthM: number }
  | { readonly kind: 'activity-overlap'; readonly zoneIds: readonly [string, string];
      readonly timing: 'simultaneous' | 'alternating'; readonly materialOverlapM2: number }
  | { readonly kind: 'conversation'; readonly seatIds: readonly string[]; readonly maxAngleDeg: number; readonly maxDistanceM: number };

export interface ZoningGeometryInput {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, { readonly width: number; readonly depth: number }>;
}
export type ZoningStatus = 'pass' | 'fail' | 'unmeasurable' | 'nonapplicable';
export interface ZoningGeometryResult {
  readonly status: ZoningStatus;
  readonly value: number | null;
  readonly unit: 'm2' | 'deg' | null;
  readonly direct?: boolean | null;
  readonly testedWidthM?: number;
}

const EPS = 1e-8;
const unavailable = (status: 'nonapplicable' | 'unmeasurable'): ZoningGeometryResult => ({ status, value: null, unit: null });
const next = (polygon: readonly Point[], i: number): Point => polygon[(i + 1) % polygon.length]!;
const bounds = ([x, z]: Point, [u, v]: Point): Rect => [Math.min(x, u), Math.min(z, v), Math.max(x, u), Math.max(z, v)];
const distanceToBox = ([x, z]: Point, [left, near, right, far]: Rect): number =>
  Math.max(left - x, x - right, near - z, z - far, 0);

function contains([x, z]: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (const [index, [a, b]] of polygon.entries()) {
    const [c, d] = next(polygon, index);
    if (Math.abs((x - a) * (d - b) - (z - b) * (c - a)) <= EPS
      && distanceToBox([x, z], bounds([a, b], [c, d])) <= EPS) return true;
    if ((b > z) !== (d > z) && x < a + (c - a) * (z - b) / (d - b)) inside = !inside;
  }
  return inside;
}

function footprint(x: number, z: number, width: number, depth: number, angle: number): Rect | undefined {
  const turn = Math.round(angle / (Math.PI / 2));
  if (!Number.isFinite(turn) || Math.abs(angle - turn * Math.PI / 2) > EPS
    || ![width, depth].every((n) => Number.isFinite(n) && n > 0)) return undefined;
  const [w, d] = turn % 2 === 0 ? [width, depth] : [depth, width];
  return [x - w / 2, z - d / 2, x + w / 2, z + d / 2];
}

const sorted = (values: number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

function samples(breaks: number[]): number[] {
  return breaks.flatMap((value, i) => i === 0 ? [value] : [(breaks[i - 1]! + value) / 2, value]);
}

/**
 * Each axis break is a place where contact between a width-by-width square and
 * a wall or box can change. Sample the open cells and their boundaries, then
 * connect adjacent free samples along the two axes. This arrangement has no
 * fixed cell size. Boundary tangency is allowed.
 */
function routes(floor: readonly Point[], walls: readonly Rect[], obstacles: readonly Rect[], from: Point, to: Point, width: number) {
  const r = width / 2;
  const vertices = [...floor, ...obstacles.flatMap(([x, z, u, v]): Point[] => [[x, z], [u, v]])];
  const xBreaks = sorted([from[0], to[0], ...vertices.flatMap(([x]) => [x - r, x + r])]);
  const zBreaks = sorted([from[1], to[1], ...vertices.flatMap(([, z]) => [z - r, z + r])]);
  const free = (point: Point) => contains(point, floor)
    && walls.every((wall) => distanceToBox(point, wall) >= r - EPS)
    && obstacles.every(([x, z, u, v]) => (
      point[0] <= x - r + EPS || point[0] >= u + r - EPS || point[1] <= z - r + EPS || point[1] >= v + r - EPS
    ));

  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const crossing = [...xBreaks.map((x) => (x - from[0]) / dx), ...zBreaks.map((z) => (z - from[1]) / dz)];
  const direct = samples(sorted([0, 1, ...crossing.filter((t) => t > 0 && t < 1)]))
    .every((t) => free([from[0] + t * dx, from[1] + t * dz]));
  if (direct || !free(from) || !free(to)) return { reachable: direct, direct };

  const xs = samples(xBreaks);
  const zs = samples(zBreaks);
  const start: readonly [number, number] = [xs.indexOf(from[0]), zs.indexOf(from[1])];
  const end = [xs.indexOf(to[0]), zs.indexOf(to[1])];
  const visited = new Set<number>([start[0] * zs.length + start[1]]);
  const queue = [start];
  for (const [i, j] of queue) {
    if (i === end[0] && j === end[1]) return { reachable: true, direct: false };
    for (const [u, v] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]] as const) {
      const x = xs[u];
      const z = zs[v];
      const key = u * zs.length + v;
      if (x === undefined || z === undefined || visited.has(key)) continue;
      visited.add(key);
      if (free([x, z])) queue.push([u, v]);
    }
  }
  return { reachable: false, direct: false };
}

function assessRoute(input: ZoningGeometryInput, check: Extract<ZoningCheck, { kind: 'route' }>): ZoningGeometryResult {
  const { room, scene, products } = input;
  const exists = ({ kind, id }: RouteAnchor) => kind === 'point'
    || (kind === 'opening' ? room.openings.some((opening) => opening.id === id) : room.zones?.some((zone) => zone.id === id));
  const result = (status: ZoningStatus, direct: boolean | null = null): ZoningGeometryResult =>
    ({ status, value: null, unit: null, direct, testedWidthM: check.widthM });
  if (!exists(check.from) || !exists(check.to)) return result('nonapplicable');

  const floor = room.floorPolygon;
  const walls = floor.map((point, i) => bounds(point, next(floor, i)));
  if (walls.some(([x, z, u, v]) => x !== u && z !== v)) return result('unmeasurable');
  if ([check.from, check.to].some(({ kind, id, point }) => kind === 'activity'
    && !contains(point, room.zones!.find((zone) => zone.id === id)!.polygon))) return result('unmeasurable');

  const obstacles: Rect[] = [];
  let unknown = false;
  const add = (box: Rect | undefined) => {
    if (box) obstacles.push(box);
    else unknown = true;
  };
  for (const structure of room.structures ?? []) {
    if (structure.kind === 'WALL' && structure.drop !== undefined && room.ceilingHeight - structure.drop >= 2.05) continue;
    add(structure.shape === 'RECT' ? footprint(structure.x, structure.z, structure.width, structure.depth, structure.rotationY) : undefined);
  }
  for (const item of scene.items) {
    if (item.anchor !== 'FLOOR' || item.parentItemId) continue;
    const product = products.get(item.productId);
    add(product && !item.config && !item.params
      ? footprint(item.position.x, item.position.z, product.width, product.depth, item.rotationY) : undefined);
  }
  const measured = routes(floor, walls, obstacles, check.from.point, check.to.point, check.widthM);
  if (!measured.reachable) return result('fail', false);
  return unknown ? result('unmeasurable') : result('pass', measured.direct);
}

function rectangleOf(points: readonly Point[]): Rect | undefined {
  const xs = points.map(([x]) => x);
  const zs = points.map(([, z]) => z);
  const box: Rect = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
  const [x, z, u, v] = box;
  const corners = new Set(points.map(([a, b]) => `${a},${b}`));
  return points.length === 4 && [[x, z], [x, v], [u, z], [u, v]].every(([a, b]) => corners.has(`${a},${b}`)) ? box : undefined;
}

function overlap(input: ZoningGeometryInput, check: Extract<ZoningCheck, { kind: 'activity-overlap' }>): ZoningGeometryResult {
  const first = input.room.zones?.find(({ id }) => id === check.zoneIds[0]);
  const second = input.room.zones?.find(({ id }) => id === check.zoneIds[1]);
  if (!first || !second || first.id === second.id) return unavailable('nonapplicable');
  const a = rectangleOf(first.polygon);
  const b = rectangleOf(second.polygon);
  if (!a || !b || !first.roomType || !second.roomType) return unavailable('unmeasurable');
  const area = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  // The fixture reserves contested area for distinct activities during concurrent use.
  const conflict = area >= check.materialOverlapM2 && first.roomType !== second.roomType && check.timing === 'simultaneous';
  return { status: conflict ? 'fail' : 'pass', value: area, unit: 'm2' };
}

function conversation(input: ZoningGeometryInput, check: Extract<ZoningCheck, { kind: 'conversation' }>): ZoningGeometryResult {
  const seats = input.scene.items.filter(({ id }) => check.seatIds.includes(id));
  if (seats.length < 2) return unavailable('nonapplicable');
  let worst = 0;
  for (const seat of seats) {
    let best = Infinity;
    for (const peer of seats) {
      if (peer === seat) continue;
      const dx = peer.position.x - seat.position.x;
      const dz = peer.position.z - seat.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= EPS || distance > check.maxDistanceM) continue;
      const x = Math.sin(seat.rotationY);
      const z = Math.cos(seat.rotationY);
      const angle = Math.atan2(Math.abs(x * dz - z * dx), x * dx + z * dz) * 180 / Math.PI;
      best = Math.min(best, angle);
    }
    worst = Math.max(worst, best);
  }
  return { status: worst <= check.maxAngleDeg ? 'pass' : 'fail', value: Number.isFinite(worst) ? worst : null, unit: 'deg' };
}

export function evaluateZoningGeometry(input: ZoningGeometryInput, check: ZoningCheck): ZoningGeometryResult {
  switch (check.kind) {
    case 'route': return assessRoute(input, check);
    case 'activity-overlap': return overlap(input, check);
    case 'conversation': return conversation(input, check);
  }
}
