// Independent benchmark geometry. Only the document shape is shared with the engine.
import type { PlacedItem, RoomDocument, RoomOpening, SceneDocument } from '@keyif/scene-schema';

type Point = readonly [number, number];
type Band = { readonly min?: number; readonly max?: number };
type Pair = { readonly sourceId: string; readonly targetId: string };

export type GeometryCheck =
  | (Pair & { readonly kind: 'heading' | 'viewing-ratio' | 'edge-gap' | 'forward-offset'; readonly band: Band })
  | { readonly kind: 'chair-pullout'; readonly chairId: string; readonly depthM: number }
  // A local approach strip extending inward from one opening.
  | { readonly kind: 'opening-approach'; readonly openingId: string; readonly widthM: number; readonly depthM: number }
  | { readonly kind: 'door-swing'; readonly openingId: string }
  | { readonly kind: 'window-clearance'; readonly openingId: string; readonly depthM: number }
  | { readonly kind: 'group-gap'; readonly firstIds: readonly string[]; readonly secondIds: readonly string[]; readonly band: Band }
  | { readonly kind: 'footprint-contained'; readonly itemId: string };

export interface GeometryInput {
  readonly room: Pick<RoomDocument, 'floorPolygon' | 'openings'>;
  readonly scene: Pick<SceneDocument, 'items'>;
  readonly products: ReadonlyMap<string, { readonly width: number; readonly depth: number; readonly height: number }>;
}

export type GeometryStatus = 'pass' | 'fail' | 'unmeasurable' | 'nonapplicable';
export type GeometryResult =
  | { readonly status: 'pass' | 'fail'; readonly value: number; readonly unit: 'm' | 'deg' | 'ratio' | 'count' }
  | { readonly status: 'unmeasurable' | 'nonapplicable'; readonly value: null; readonly unit: null };

const EPS = 1e-8;
const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const scale = (v: Point, n: number): Point => [v[0] * n, v[1] * n];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point): number => a[0] * b[1] - a[1] * b[0];
const length = (v: Point): number => Math.hypot(v[0], v[1]);
const position = (item: PlacedItem): Point => [item.position.x, item.position.z];
const forward = (item: PlacedItem): Point => [Math.sin(item.rotationY), Math.cos(item.rotationY)];
const next = (points: readonly Point[], index: number): Point => points[(index + 1) % points.length]!;
const signedArea2 = (points: readonly Point[]): number =>
  points.reduce((area, p, index) => area + cross(p, next(points, index)), 0);

interface Box {
  center: Point;
  right: Point;
  front: Point;
  halfWidth: number;
  halfDepth: number;
}

interface Volume {
  box: Box;
  bottom: number;
  top: number;
}

function productOf(input: GeometryInput, item: PlacedItem) {
  // Frozen fixtures use catalogue-sized items with explicit poses.
  if (item.config || item.params) return undefined;
  const product = input.products.get(item.productId);
  if (product && [product.width, product.depth, product.height].every((n) => Number.isFinite(n) && n > 0)) return product;
  return undefined;
}

function volumeOf(input: GeometryInput, item: PlacedItem): Volume | undefined {
  const dims = productOf(input, item);
  if (!dims) return undefined;
  const front = forward(item);
  return {
    box: {
      center: position(item), right: [front[1], -front[0]], front,
      halfWidth: dims.width / 2, halfDepth: dims.depth / 2,
    },
    bottom: item.position.y, top: item.position.y + dims.height,
  };
}

function corners(box: Box): Point[] {
  const across = scale(box.right, box.halfWidth);
  const along = scale(box.front, box.halfDepth);
  return [
    sub(sub(box.center, across), along), add(sub(box.center, along), across),
    add(add(box.center, across), along), add(sub(box.center, across), along),
  ];
}

function overlaps(a: Box, b: Box): boolean {
  const radius = (box: Box, axis: Point) =>
    Math.abs(dot(box.right, axis)) * box.halfWidth + Math.abs(dot(box.front, axis)) * box.halfDepth;
  const delta = sub(a.center, b.center);
  return [a.right, a.front, b.right, b.front].every(
    (axis) => Math.abs(dot(delta, axis)) < radius(a, axis) + radius(b, axis) - EPS,
  );
}

function segmentDistance(point: Point, start: Point, end: Point): number {
  const edge = sub(end, start);
  const squareLength = dot(edge, edge);
  const t = squareLength === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(point, start), edge) / squareLength));
  return length(sub(point, add(start, scale(edge, t))));
}

function edgeGap(a: Box, b: Box): number {
  if (overlaps(a, b)) return 0;
  const aEnds = corners(a);
  const bEnds = corners(b);
  const smallest = (from: Point[], to: Point[]) => Math.min(
    ...from.flatMap((point) => to.map((start, index) => segmentDistance(point, start, next(to, index)))),
  );
  return Math.min(smallest(aEnds, bEnds), smallest(bEnds, aEnds));
}

function pointInFloor(point: Point, floor: readonly Point[]): boolean {
  let inside = false;
  for (const [index, start] of floor.entries()) {
    const end = next(floor, index);
    if (segmentDistance(point, start, end) <= EPS) return true;
    if ((start[1] > point[1]) !== (end[1] > point[1])) {
      const crossing = start[0] + (end[0] - start[0]) * (point[1] - start[1]) / (end[1] - start[1]);
      if (crossing > point[0]) inside = !inside;
    }
  }
  return inside;
}

// Clip a floor edge to the open interior of the box. This detects concave
// cutouts across a footprint even when all four footprint corners are inside.
function crossesInterior(box: Box, start: Point, end: Point): boolean {
  const from = sub(start, box.center);
  const edge = sub(end, start);
  let entry = 0;
  let exit = 1;
  for (const [axis, half] of [[box.right, box.halfWidth], [box.front, box.halfDepth]] as const) {
    const offset = dot(from, axis);
    const speed = dot(edge, axis);
    const limit = half - EPS;
    if (Math.abs(speed) <= EPS) {
      if (Math.abs(offset) >= limit) return false;
      continue;
    }
    const a = (-limit - offset) / speed;
    const b = (limit - offset) / speed;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  return exit > entry;
}

function fitsFloor(box: Box, floor: readonly Point[]): boolean {
  return corners(box).every((point) => pointInFloor(point, floor))
    && floor.every((start, index) => !crossesInterior(box, start, next(floor, index)));
}

function openingFrame(floor: readonly Point[], opening: RoomOpening) {
  const wall = floor[opening.wallIndex];
  if (!wall) return undefined;
  const edge = sub(next(floor, opening.wallIndex), wall);
  const wallLength = length(edge);
  const winding = Math.sign(signedArea2(floor));
  if (!winding || wallLength <= EPS || opening.offset + opening.width > wallLength + EPS) return undefined;
  const along = scale(edge, 1 / wallLength);
  const inward = scale([-along[1], along[0]], winding);
  return { start: add(wall, scale(along, opening.offset)), along, inward };
}

function clipPositive(points: readonly Point[], axis: 0 | 1): Point[] {
  return points.flatMap((p, index) => {
    const q = next(points, index);
    const a = p[axis];
    const b = q[axis];
    const crossing = (a < 0) !== (b < 0) ? [add(p, scale(sub(q, p), a / (a - b)))] : [];
    return a >= 0 ? [p, ...crossing] : crossing;
  });
}

function sweepsBox(hinge: Point, shut: Point, inward: Point, radius: number, box: Box): boolean {
  const local = corners(box).map((corner): Point => {
    const v = sub(corner, hinge);
    return [dot(v, shut), dot(v, inward)];
  });
  const quadrant = clipPositive(clipPositive(local, 0), 1);
  return Math.abs(signedArea2(quadrant)) > EPS && quadrant.some(
    (p, index) => segmentDistance([0, 0], p, next(quadrant, index)) < radius - EPS,
  );
}

const notApplicable: GeometryResult = Object.freeze({ status: 'nonapplicable', value: null, unit: null });
const unmeasurable: GeometryResult = Object.freeze({ status: 'unmeasurable', value: null, unit: null });

function measured(value: number, unit: 'm' | 'deg' | 'ratio' | 'count', band: Band): GeometryResult {
  return {
    status: value >= (band.min ?? -Infinity) - EPS && value <= (band.max ?? Infinity) + EPS ? 'pass' : 'fail',
    value, unit,
  };
}

function blockers(
  input: GeometryInput, hits: (box: Box) => boolean, bottom: number, top: number,
  options: { ignoreId?: string; outsideFloor?: boolean } = {},
): GeometryResult {
  let known = options.outsideFloor ? 1 : 0;
  let missing = false;
  for (const item of input.scene.items) {
    if (item.id === options.ignoreId || item.position.y >= top - EPS) continue;
    const volume = volumeOf(input, item);
    if (!volume) missing = true;
    else if (volume.top > bottom + EPS && hits(volume.box)) known += 1;
  }
  // The exact count is unknown if any relevant dimensions are missing.
  if (missing) return unmeasurable;
  return measured(known, 'count', { max: 0 });
}

/** Measure one pre-registered check against scene geometry in metres/radians. */
export function evaluateGeometry(input: GeometryInput, check: GeometryCheck): GeometryResult {
  const find = (id: string) => input.scene.items.find((item) => item.id === id);
  const floor = input.room.floorPolygon;
  switch (check.kind) {
    case 'heading':
    case 'viewing-ratio':
    case 'edge-gap':
    case 'forward-offset': {
      const from = find(check.sourceId);
      const to = find(check.targetId);
      if (!from || !to) return notApplicable;
      const delta = sub(position(to), position(from));
      if (check.kind === 'heading') {
        if (length(delta) <= EPS) return unmeasurable;
        const front = forward(from);
        const angle = Math.atan2(Math.abs(cross(front, delta)), dot(front, delta)) * 180 / Math.PI;
        return measured(angle, 'deg', check.band);
      }
      if (check.kind === 'viewing-ratio') {
        const screen = productOf(input, to);
        return screen ? measured(length(delta) / screen.width, 'ratio', check.band) : unmeasurable;
      }
      if (check.kind === 'forward-offset') return measured(dot(forward(from), delta), 'm', check.band);
      const a = volumeOf(input, from);
      const b = volumeOf(input, to);
      return a && b ? measured(edgeGap(a.box, b.box), 'm', check.band) : unmeasurable;
    }
    case 'group-gap': {
      const first = check.firstIds.map(find);
      const second = check.secondIds.map(find);
      if (!first.length || !second.length || first.some((item) => !item) || second.some((item) => !item)) return notApplicable;
      const a = first.map((item) => volumeOf(input, item!));
      const b = second.map((item) => volumeOf(input, item!));
      if (a.some((volume) => !volume) || b.some((volume) => !volume)) return unmeasurable;
      return measured(Math.min(...a.flatMap((left) => b.map((right) => edgeGap(left!.box, right!.box)))), 'm', check.band);
    }
    case 'chair-pullout':
    case 'footprint-contained': {
      const item = find(check.kind === 'chair-pullout' ? check.chairId : check.itemId);
      if (!item) return notApplicable;
      const volume = volumeOf(input, item);
      if (!volume) return unmeasurable;
      const box = volume.box;
      if (check.kind === 'footprint-contained') return measured(fitsFloor(box, floor) ? 0 : 1, 'count', { max: 0 });
      const pullout = {
        ...box, center: sub(box.center, scale(box.front, box.halfDepth + check.depthM / 2)), halfDepth: check.depthM / 2,
      };
      return blockers(input, (other) => overlaps(pullout, other), item.position.y + 0.08, volume.top, {
        ignoreId: item.id, outsideFloor: !fitsFloor(pullout, floor),
      });
    }
    case 'opening-approach':
    case 'window-clearance':
    case 'door-swing': {
      const opening = input.room.openings.find(({ id }) => id === check.openingId);
      if (!opening) return notApplicable;
      if (check.kind === 'window-clearance' && opening.type !== 'WINDOW') return notApplicable;
      if (check.kind === 'door-swing' && (opening.type !== 'DOOR' || !opening.swing.startsWith('INWARD'))) return notApplicable;
      const frame = openingFrame(floor, opening);
      if (!frame) return unmeasurable;
      if (check.kind === 'door-swing') {
        const rightHinge = opening.swing === 'INWARD_RIGHT';
        const hinge = rightHinge ? add(frame.start, scale(frame.along, opening.width)) : frame.start;
        const shut = rightHinge ? scale(frame.along, -1) : frame.along;
        return blockers(input, (box) => sweepsBox(hinge, shut, frame.inward, opening.width, box), 0, opening.height);
      }
      const corridor: Box = {
        center: add(add(frame.start, scale(frame.along, opening.width / 2)), scale(frame.inward, check.depthM / 2)),
        right: frame.along, front: frame.inward,
        halfWidth: (check.kind === 'opening-approach' ? check.widthM : opening.width) / 2, halfDepth: check.depthM / 2,
      };
      const window = check.kind === 'window-clearance';
      return blockers(input, (box) => overlaps(corridor, box), window ? opening.sillHeight : 0.08,
        window ? opening.sillHeight + opening.height : 2, { outsideFloor: !window && !fitsFloor(corridor, floor) });
    }
  }
}
