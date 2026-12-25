/**
 * How a set (bundle) arrives in a room: its free-standing floor pieces never inside each other (`arrangeSet`), then the whole
 * group moved as one rigid body to the nearest free place (`layOutSet`). Pure and deterministic. The overlap rule and the room
 * checks are the validator's own (`floorPairConflict`, `itemRoomChecker`).
 */
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from './capturedEdits';
import { aabbOf, footprintCorners, footprintInsidePolygon, placedItemRotationY } from './geometry';
import { itemDims } from './itemDims';
import { layoutKinds } from './layout/kinds';
import { ensureCounterClockwise, pointInPolygon } from './polygon';
import {
  floorPairConflict,
  isCapturedFloorObstacle,
  itemRoomChecker,
  productKind,
  type PlacedEntry,
  type ProductDims,
  type ProductKind,
  type ValidationOptions,
} from './validation';
import { wallFloorIssues } from './wallItemChecks';

export interface SetPiece {
  id: string;
  dims: ProductDims;
  /** Offset from the set's own centre point (m). */
  x: number;
  z: number;
  rotationY: number;
}

type TableObstacles = ValidationOptions['tableObstacles'];
type Pose = { x: number; z: number; rotationY: number };
type Box = { x0: number; x1: number; z0: number; z1: number };
type Entry = PlacedEntry & { kind: ProductKind; box: Box };

const DINING_TABLES = new Set(['yemek-masasi', 'toplanti-masasi', 'masa', 'calisma-masasi']);
const DINING_CHAIRS = new Set(['sandalye', 'tabure', 'bar-taburesi', 'misafir-sandalyesi', 'calisma-koltugu']);
const SOFAS = new Set(['kanepe', 'moduler-kanepe']);
const ARMCHAIRS = new Set(['koltuk', 'berjer', 'armut-koltuk', 'puf']);
const NIGHTSTANDS = new Set(['komodin']);

/** Free floor between pieces that have no functional relation (m). */
export const SET_WALKING_GAP = 0.6;
const CHAIR_GAP = 0.03;
const COFFEE_GAP = 0.4;
const EDGE = 0.005;
/** At most this many positions per quarter turn are tried. */
const GRID_POINTS = 1500;
const MIN_STEP = 0.12;
/** A quarter turn has to save more than this much distance (m) to be taken. */
const TURN_PENALTY = [0, 0.3, 0.4, 0.3] as const;

const slugOf = (p: { dims: ProductDims }) => p.dims.categorySlug ?? '';
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const wrap = (a: number) => {
  const t = a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  return t <= -Math.PI + 1e-9 ? t + 2 * Math.PI : t;
};
/** A point turned by `a` about the origin, in the convention of `footprintCorners`. */
const turn = (x: number, z: number, a: number): Vec2 => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c + z * s, -x * s + z * c];
};

function boxOf(points: readonly Vec2[]): Box {
  const b = aabbOf(points);
  return { x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ };
}
const boxesMeet = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;

function entryOf(item: PlacedItem, dims: ProductDims, rotationY: number): Entry {
  const fp = { cx: item.position.x, cz: item.position.z, width: dims.width, depth: dims.depth, rotationY };
  const corners = footprintCorners(fp);
  return { id: item.id, dims, fp, corners, anchor: item.anchor, item, kind: productKind(dims, item.anchor), box: boxOf(corners) };
}

const floorItem = (id: string, productId: string, x: number, z: number, rotationY: number): PlacedItem => ({
  id, productId, assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY,
});

function pieceEntry(p: SetPiece): Entry {
  return entryOf(
    floorItem(p.id, p.dims.productId, p.x, p.z, p.rotationY),
    p.dims,
    p.rotationY,
  );
}

const meet = (a: Entry, b: Entry, tables: TableObstacles) =>
  boxesMeet(a.box, b.box) && floorPairConflict(a, b, a.kind, b.kind, tables) !== null;

/** The pairs of pieces that may not share the floor as they stand. */
export function setConflicts(pieces: readonly SetPiece[], tableObstacles?: TableObstacles): [string, string][] {
  const entries = pieces.map(pieceEntry);
  const out: [string, string][] = [];
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++)
      if (meet(entries[i]!, entries[j]!, tableObstacles)) out.push([entries[i]!.id, entries[j]!.id]);
  return out;
}

/**
 * The pieces as the set arrives: the authored offsets and turns when no two pieces overlap (`rearranged: false`), otherwise a
 * layout by category around the set's centre (dining, bedroom, seating, else a grid with a walking gap). Rugs lie under the
 * middle of an arranged set.
 */
export function arrangeSet(
  pieces: readonly SetPiece[],
  tableObstacles?: TableObstacles,
): { pieces: SetPiece[]; rearranged: boolean } {
  if (!setConflicts(pieces, tableObstacles).length) return { pieces: [...pieces], rearranged: false };

  const poses = new Map<string, Pose>();
  const placed: Entry[] = [];
  const solid = pieces.filter((p) => productKind(p.dims, 'FLOOR') !== 'rug');
  const area = (p: SetPiece) => p.dims.width * p.dims.depth;
  const largest = (match: (p: SetPiece) => boolean) =>
    solid.filter((p) => !poses.has(p.id) && match(p)).sort((a, b) => area(b) - area(a))[0];
  const all = (match: (p: SetPiece) => boolean) => solid.filter((p) => !poses.has(p.id) && match(p));
  const free = (p: SetPiece, pose: Pose) => {
    const entry = pieceEntry({ ...p, ...pose });
    return placed.some((other) => meet(entry, other, tableObstacles)) ? null : entry;
  };
  const put = (p: SetPiece, pose: Pose) => {
    poses.set(p.id, pose);
    placed.push(pieceEntry({ ...p, ...pose }));
  };
  /** At `ideal`, or beside it, or further out along `out` until it is clear of what already stands. */
  const putNear = (p: SetPiece, ideal: Pose, out: Vec2) => {
    const step = p.dims.width + 0.05;
    for (let i = 0; i <= 200; i++) {
      for (const side of [0, step, -step]) {
        const pose = {
          x: ideal.x + out[0] * i * 0.05 - out[1] * side,
          z: ideal.z + out[1] * i * 0.05 + out[0] * side,
          rotationY: ideal.rotationY,
        };
        if (free(p, pose)) return put(p, pose);
      }
    }
  };

  const table = largest((p) => DINING_TABLES.has(slugOf(p)));
  const chairs = table ? all((p) => DINING_CHAIRS.has(slugOf(p))) : [];
  const bed = largest((p) => layoutKinds(p.dims, 'FLOOR').includes('bed'));
  const sofas = all((p) => SOFAS.has(slugOf(p)));
  const coffee = largest((p) => slugOf(p) === 'sehpa');

  const dining = table !== undefined && chairs.length > 0;
  const seating = sofas.length > 0 || (coffee !== undefined && solid.some((p) => ARMCHAIRS.has(slugOf(p))));
  if (dining) {
    put(table, { x: 0, z: 0, rotationY: 0 });
    const alongX = table.dims.width >= table.dims.depth;
    const long = alongX ? table.dims.width : table.dims.depth;
    const short = alongX ? table.dims.depth : table.dims.width;
    const widest = Math.max(...chairs.map((c) => c.dims.width)) + 0.05;
    const perLong = Math.max(1, Math.floor((long + 1e-6) / widest));
    const perShort = Math.max(1, Math.floor((short + 1e-6) / widest));
    const onLong = Math.min(chairs.length, 2 * perLong);
    // Sides as the direction from the table to the chair: the two long ones first, then the ends.
    const longSides: Vec2[] = alongX ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
    const ends: Vec2[] = alongX ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]];
    const counts = [
      Math.ceil(onLong / 2),
      Math.floor(onLong / 2),
      Math.min(perShort, Math.ceil((chairs.length - onLong) / 2)),
      Math.min(perShort, Math.floor((chairs.length - onLong) / 2)),
    ];
    let next = 0;
    [...longSides, ...ends].forEach((dir, side) => {
      const count = counts[side]!;
      const length = side < 2 ? long : short;
      for (let i = 0; i < count; i++) {
        const chair = chairs[next++]!;
        const t = ((i + 0.5) * length) / count - length / 2;
        const reach = (dir[0] ? table.dims.width : table.dims.depth) / 2 + chair.dims.depth / 2 + CHAIR_GAP;
        putNear(
          chair,
          { x: dir[0] * reach + (dir[0] ? 0 : t), z: dir[1] * reach + (dir[1] ? 0 : t), rotationY: wrap(Math.atan2(-dir[0], -dir[1])) },
          dir,
        );
      }
    });
  } else if (bed) {
    put(bed, { x: 0, z: 0, rotationY: 0 });
    all((p) => NIGHTSTANDS.has(slugOf(p)))
      .slice(0, 2)
      .forEach((stand, i) => {
        const dir = i === 0 ? -1 : 1;
        // Both sides of the headboard: the head is at -Z (the front, +Z, is the foot).
        putNear(
          stand,
          { x: dir * (bed.dims.width / 2 + 0.05 + stand.dims.width / 2), z: -bed.dims.depth / 2 + stand.dims.depth / 2, rotationY: 0 },
          [dir, 0],
        );
      });
  } else if (seating) {
    if (coffee) put(coffee, { x: 0, z: 0, rotationY: 0 });
    const halfW = (coffee?.dims.width ?? 0.8) / 2;
    const halfD = (coffee?.dims.depth ?? 0.5) / 2;
    const seatAt = (p: SetPiece, dir: Vec2) => {
      const reach = (dir[0] ? halfW : halfD) + COFFEE_GAP + p.dims.depth / 2;
      // A side seat stays in front of the sofa behind the table.
      const z = dir[0] ? Math.max(0, p.dims.width / 2 - halfD - COFFEE_GAP + 0.1) : dir[1] * reach;
      putNear(p, { x: dir[0] * reach, z, rotationY: wrap(Math.atan2(-dir[0], -dir[1])) }, dir);
    };
    sofas.slice(0, 2).forEach((sofa, i) => seatAt(sofa, i === 0 ? [0, -1] : [0, 1]));
    const sides: Vec2[] = [[1, 0], [-1, 0], sofas.length > 1 ? [1, 0] : [0, 1], sofas.length ? [-1, 0] : [0, -1]];
    all((p) => ARMCHAIRS.has(slugOf(p))).forEach((seat, i) => seatAt(seat, sides[i % sides.length]!));
  }

  // Everything else: one row beside the arranged group, or (no group at all) a grid.
  const rest = solid.filter((p) => !poses.has(p.id));
  if (placed.length) {
    let cursor = Math.max(...placed.map((e) => e.box.x1)) + SET_WALKING_GAP;
    for (const p of rest) {
      put(p, { x: cursor + p.dims.width / 2, z: 0, rotationY: 0 });
      cursor += p.dims.width + SET_WALKING_GAP;
    }
  } else {
    const columns = Math.ceil(Math.sqrt(rest.length));
    let z = 0;
    for (let start = 0; start < rest.length; start += columns) {
      const row = rest.slice(start, start + columns);
      const deepest = Math.max(...row.map((p) => p.dims.depth));
      let x = 0;
      for (const p of row) {
        put(p, { x: x + p.dims.width / 2, z: z + deepest / 2, rotationY: 0 });
        x += p.dims.width + SET_WALKING_GAP;
      }
      z += deepest + SET_WALKING_GAP;
    }
  }

  // Rugs (all that is left): under the group's middle piece, or the middle of the grid.
  const middle = !dining && !bed && !seating && placed.length ? boxOf(placed.flatMap((e) => e.corners)) : null;
  for (const p of pieces)
    if (!poses.has(p.id))
      poses.set(p.id, {
        x: middle ? (middle.x0 + middle.x1) / 2 : 0,
        z: middle ? (middle.z0 + middle.z1) / 2 : 0,
        rotationY: p.rotationY,
      });

  const arranged = pieces.map((p) => ({ ...p, ...poses.get(p.id)! }));
  const bounds = boxOf(arranged.flatMap((p) => pieceEntry(p).corners));
  const cx = (bounds.x0 + bounds.x1) / 2;
  const cz = (bounds.z0 + bounds.z1) / 2;
  return { pieces: arranged.map((p) => ({ ...p, x: r3(p.x - cx), z: r3(p.z - cz) })), rearranged: true };
}

export interface SetLayoutInput {
  /** The room as designed (`effectiveRoom`). */
  room: RoomDocument;
  /** The scene the set is added to (without the set). */
  scene: SceneDocument;
  products: ReadonlyMap<string, ProductDims>;
  /** The set's items at their authored places (`at` + offset). */
  items: readonly PlacedItem[];
  /** The point the offsets are measured from. */
  at: { x: number; z: number };
  /** The height of a floor or ceiling item of the set at its (new) pose. */
  yOf: (item: PlacedItem) => number;
  tableObstacles?: TableObstacles;
}

export interface SetLayout {
  /** Same order as `input.items`; wall items are untouched. */
  items: PlacedItem[];
  /** False when no free place in the room holds the set. */
  fits: boolean;
  /** Surface guests that stood over several floor pieces at once in the authored layout (no single host to go with). */
  shared: string[];
}

/**
 * Lays a set out in a room. Floor items are arranged (`arrangeSet`) and moved as one rigid body to the free place nearest the
 * authored one, quarter turns allowed. Ceiling items and surface guests that stand over one of them go with that piece.
 */
export function layOutSet(input: SetLayoutInput): SetLayout {
  const { room, scene, products, items, at, yOf, tableObstacles } = input;
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const dimsOfItem = (item: PlacedItem) => itemDims(item, products);
  const floor = items.filter((i) => i.anchor === 'FLOOR' && dimsOfItem(i));
  if (!floor.length) return { items: [...items], fits: true, shared: [] };

  const arranged = arrangeSet(
    floor.map((i) => ({ id: i.id, dims: dimsOfItem(i)!, x: i.position.x - at.x, z: i.position.z - at.z, rotationY: i.rotationY })),
    tableObstacles,
  );
  const group = arranged.pieces;
  const base = arranged.rearranged
    ? group.map((p) => ({ x: at.x + p.x, z: at.z + p.z, rotationY: p.rotationY }))
    : floor.map((i) => ({ x: i.position.x, z: i.position.z, rotationY: i.rotationY }));
  const bounds = boxOf(group.flatMap((p, i) => footprintCorners({ cx: base[i]!.x, cz: base[i]!.z, width: p.dims.width, depth: p.dims.depth, rotationY: base[i]!.rotationY })));
  const pivot: Vec2 = [(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2];

  const posesAt = (x: number, z: number, quarter: number): Pose[] => {
    if (!quarter && x === pivot[0] && z === pivot[1]) return base;
    const angle = (quarter * Math.PI) / 2;
    return base.map((p) => {
      const [dx, dz] = turn(p.x - pivot[0], p.z - pivot[1], angle);
      return { x: r3(x + dx), z: r3(z + dz), rotationY: quarter ? wrap(p.rotationY + angle) : p.rotationY };
    });
  };
  const moved = (poses: Pose[]): PlacedItem[] =>
    floor.map((item, i) => {
      const next = { ...item, position: { ...item.position, x: poses[i]!.x, z: poses[i]!.z }, rotationY: poses[i]!.rotationY };
      return { ...next, position: { ...next.position, y: yOf(next) } };
    });

  // What already stands there: floor items (rugs never conflict), scanned furniture, and wall items (the set's own too).
  const others = [...scene.items, ...items.filter((i) => i.anchor === 'WALL')];
  const obstacles: Entry[] = [];
  const walls: Entry[] = [];
  for (const item of others) {
    const dims = dimsOfItem(item);
    if (!dims) continue;
    const entry = entryOf(item, dims, placedItemRotationY(item, polygon));
    if (item.anchor === 'FLOOR' && entry.kind !== 'rug') obstacles.push(entry);
    else if (item.anchor === 'WALL') walls.push(entry);
  }
  for (const c of effectiveCapturedObjects(room, scene).filter(isCapturedFloorObstacle)) {
    const captured: ProductDims = { productId: c.id, width: c.width, depth: c.depth, height: c.height, anchorType: 'FLOOR' };
    obstacles.push(
      entryOf(
        floorItem(c.id, c.id, c.position.x, c.position.z, c.rotationY),
        captured,
        c.rotationY,
      ),
    );
  }

  const ids = floor.map((i) => i.id);
  const check = itemRoomChecker(room, scene, products);
  // Each piece around the group's centre, per quarter turn: a candidate is only a translation of these.
  const turned = [0, 1, 2, 3].map((quarter) =>
    posesAt(pivot[0], pivot[1], quarter).map((pose, i) =>
      entryOf({ ...floor[i]!, position: { x: pose.x - pivot[0], y: 0, z: pose.z - pivot[1] } }, group[i]!.dims, pose.rotationY),
    ),
  );
  const shifted = (e: Entry, x: number, z: number): Entry => ({
    ...e,
    fp: { ...e.fp, cx: e.fp.cx + x, cz: e.fp.cz + z },
    corners: e.corners.map((p): Vec2 => [p[0] + x, p[1] + z]),
    box: { x0: e.box.x0 + x, x1: e.box.x1 + x, z0: e.box.z0 + z, z1: e.box.z1 + z },
  });
  /** Pairs of a piece and something in the room that may not share the floor, counted up to `limit`. */
  const conflicts = (pieces: readonly Entry[], x: number, z: number, limit: number) => {
    let count = 0;
    for (const piece of pieces) {
      if (piece.kind === 'rug') continue;
      let at: Entry | undefined;
      const { x0, x1, z0, z1 } = piece.box;
      for (const o of obstacles) {
        if (o.box.x0 >= x1 + x || x0 + x >= o.box.x1 || o.box.z0 >= z1 + z || z0 + z >= o.box.z1) continue;
        at ??= shifted(piece, x, z);
        if (floorPairConflict(at, o, at.kind, o.kind, tableObstacles) && ++count >= limit) return count;
      }
    }
    return count;
  };

  // Candidate centres of the group, nearest first. Per quarter turn: the wanted point, a grid, and flush against the room's box.
  const roomBox = boxOf(polygon);
  const candidates: { x: number; z: number; quarter: number; cost: number }[] = [{ x: pivot[0], z: pivot[1], quarter: 0, cost: -1 }];
  for (let quarter = 0; quarter < 4; quarter++) {
    const halfX = (quarter % 2 ? bounds.z1 - bounds.z0 : bounds.x1 - bounds.x0) / 2;
    const halfZ = (quarter % 2 ? bounds.x1 - bounds.x0 : bounds.z1 - bounds.z0) / 2;
    const [minX, maxX] = [roomBox.x0 + halfX + EDGE, roomBox.x1 - halfX - EDGE];
    const [minZ, maxZ] = [roomBox.z0 + halfZ + EDGE, roomBox.z1 - halfZ - EDGE];
    if (minX > maxX || minZ > maxZ) continue;
    const step = Math.max(MIN_STEP, Math.sqrt(((maxX - minX) * (maxZ - minZ)) / GRID_POINTS));
    const axis = (want: number, min: number, max: number) => {
      const start = Math.min(max, Math.max(min, want));
      const values = [min, max, start];
      for (let v = start - step; v > min; v -= step) values.push(v);
      for (let v = start + step; v < max; v += step) values.push(v);
      return values;
    };
    const zs = axis(pivot[1], minZ, maxZ);
    for (const x of axis(pivot[0], minX, maxX))
      for (const z of zs)
        candidates.push({ x, z, quarter, cost: Math.hypot(x - pivot[0], z - pivot[1]) + TURN_PENALTY[quarter]! });
  }
  candidates.sort((a, b) => a.cost - b.cost || a.quarter - b.quarter);

  let warned: PlacedItem[] | null = null;
  let crowded: { items: PlacedItem[]; count: number } | null = null;
  let found: PlacedItem[] | null = null;
  for (const c of candidates) {
    const pieces = turned[c.quarter]!;
    // Cheapest first: what is in the way, then whether the group is inside the floor polygon.
    const count = conflicts(pieces, c.x, c.z, warned ? 1 : (crowded?.count ?? Infinity));
    if (count && (warned || (crowded && count >= crowded.count))) continue;
    if (!pieces.every((e) => footprintInsidePolygon(shifted(e, c.x, c.z).corners, polygon))) continue;
    const poses = posesAt(c.x, c.z, c.quarter);
    const next = moved(poses);
    const issues = check({ ...scene, items: next }, ids);
    if (issues.some((i) => i.severity === 'BLOCK')) continue;
    if (count) {
      crowded = { items: next, count };
      continue;
    }
    const nextEntries = next.map((item, i) => entryOf(item, group[i]!.dims, poses[i]!.rotationY));
    if (issues.length || wallFloorIssues(walls, nextEntries, (e) => productKind(e.dims, e.anchor) === 'rug', () => false).length) {
      warned ??= next;
      continue;
    }
    found = next;
    break;
  }

  const clampCentre = () => {
    const inside = (want: number, half: number, min: number, max: number) =>
      min + half > max - half ? (min + max) / 2 : Math.min(max - half, Math.max(min + half, want));
    return posesAt(
      inside(pivot[0], (bounds.x1 - bounds.x0) / 2, roomBox.x0, roomBox.x1),
      inside(pivot[1], (bounds.z1 - bounds.z0) / 2, roomBox.z0, roomBox.z1),
      0,
    );
  };
  const chosen = found ?? warned ?? crowded?.items ?? moved(clampCentre());

  // Guests and ceiling pieces go with the floor piece they stand over, by the authored layout.
  const before = floor.map((i) => entryOf(i, dimsOfItem(i)!, i.rotationY));
  const after = new Map(chosen.map((i) => [i.id, i]));
  const standsOver = (item: PlacedItem) =>
    before
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.kind !== 'rug' && pointInPolygon([item.position.x, item.position.z], entry.corners));
  const hostIndex = (item: PlacedItem) => {
    const dims = dimsOfItem(item);
    const under = standsOver(item);
    if (item.anchor === 'CEILING')
      return under.sort((a, b) => b.entry.dims.width * b.entry.dims.depth - a.entry.dims.width * a.entry.dims.depth)[0]?.index;
    const soft = under.find(({ entry }) => entry.dims.softHostGuests?.includes(dims?.categorySlug ?? ''));
    return (soft ?? under.find(({ entry }) => entry.dims.carriesItems) ?? under[0])?.index;
  };
  const follow = (item: PlacedItem): PlacedItem => {
    const index = hostIndex(item);
    if (index === undefined) return item;
    const from = floor[index]!;
    const to = after.get(from.id)!;
    const angle = to.rotationY - from.rotationY;
    if (angle === 0 && to.position.x === from.position.x && to.position.z === from.position.z) return item;
    const [dx, dz] = turn(item.position.x - from.position.x, item.position.z - from.position.z, angle);
    // A guest with no authored turn follows its host's (0 says so); an authored turn that lands on 0 stays an authored one.
    const follows = angle === 0 || (item.anchor === 'SURFACE' && item.rotationY === 0);
    const next = {
      ...item,
      position: { ...item.position, x: r3(to.position.x + dx), z: r3(to.position.z + dz) },
      rotationY: follows ? item.rotationY : wrap(item.rotationY + angle) || 2 * Math.PI,
    };
    return item.anchor === 'CEILING' ? { ...next, position: { ...next.position, y: yOf(next) } } : next;
  };

  return {
    items: items.map((i) => after.get(i.id) ?? (i.anchor === 'CEILING' || i.anchor === 'SURFACE' ? follow(i) : i)),
    fits: found !== null || warned !== null,
    shared: items.filter((i) => i.anchor === 'SURFACE' && standsOver(i).length > 1).map((i) => i.id),
  };
}
