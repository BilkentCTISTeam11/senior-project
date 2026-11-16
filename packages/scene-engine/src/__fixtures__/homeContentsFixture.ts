/**
 * P3-3e-3 S1 test fixtures (synthetic, seeded, no owner data): rooms with captured objects of several categories for the home
 * boxes. Test-only; not exported from the package index.
 */
import type { CapturedObject, Vec2 } from '@keyif/scene-schema';
import { homeDollhouseRooms, type DollhouseInput, type DollhouseRooms } from '../homeDollhouse';
import { pointInPolygon } from '../polygon';
import { homeOf, LEVELS, rect, space } from '../roomStairTestKit';
import { homeContentsOf, type HomeRoomContents } from '../homeBoxes';
import evim from './evimStairHome.json';

/** Small deterministic PRNG (mulberry32): the same seed always gives the same objects. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A captured object with usable defaults (a 1 x 0.5 x 0.8 m sofa on the floor at the room origin). */
export function captured(over: Partial<CapturedObject> & { id: string }): CapturedObject {
  return {
    category: 'seating.sofa',
    width: 1,
    depth: 0.5,
    height: 0.8,
    position: { x: 1, y: 0, z: 1 },
    rotationY: 0,
    visible: true,
    userCorrected: false,
    ...over,
  };
}

/** Item and fixture categories the home boxes keep, spread over the colour groups. */
export const KEPT_CATEGORIES = [
  'seating.sofa',
  'tables.dining',
  'storage.wardrobe',
  'beds.bed',
  'appliances.refrigerator',
  'electronics.tv',
  'decor.plant',
  'kitchen.base_cabinet',
  'bathroom.bathtub',
  'seating.chair',
] as const;

const rounded = (v: number): number => Math.round(v * 100) / 100;

/**
 * `count` objects whose centres lie inside `polygon` (room frame, at least 0.15 m from every edge is not required: only the
 * centre is inside). Ids are `${prefix}-${n}`; sizes 0.3..1.5 m, heights 0.3..(ceilingHeight - 0.3), `y` (the bottom) 0.
 */
export function syntheticObjects(
  polygon: readonly Vec2[],
  ceilingHeight: number,
  count: number,
  seed: number,
  prefix: string,
): CapturedObject[] {
  const rnd = seeded(seed);
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const out: CapturedObject[] = [];
  for (let n = 0; n < count; n++) {
    let x = x0;
    let z = z0;
    for (let tries = 0; tries < 200; tries++) {
      x = rounded(x0 + rnd() * (x1 - x0));
      z = rounded(z0 + rnd() * (z1 - z0));
      if (pointInPolygon([x, z], polygon)) break;
    }
    out.push(
      captured({
        id: `${prefix}-${n}`,
        category: KEPT_CATEGORIES[n % KEPT_CATEGORIES.length]!,
        width: rounded(0.3 + rnd() * 1.2),
        depth: rounded(0.3 + rnd() * 1.2),
        height: rounded(0.3 + rnd() * Math.max(0.1, ceilingHeight - 0.6)),
        position: { x, y: 0, z },
        rotationY: rounded((rnd() - 0.5) * Math.PI),
      }),
    );
  }
  return out;
}

/** The real 9-room, 2-level evim layout (no captured objects of its own), as a dollhouse context. */
export function evimRooms(): DollhouseRooms {
  return homeDollhouseRooms(evim as unknown as DollhouseInput);
}

/** Synthetic contents (via `homeContentsOf`) for every room of `ctx`, `perRoom` objects each. */
export function syntheticContents(ctx: DollhouseRooms, perRoom: number, seed = 1): HomeRoomContents[] {
  return ctx.rooms.map((room, i) => ({
    spaceId: room.spaceId,
    objects: homeContentsOf(
      syntheticObjects(ctx.spaces[i]!.room.floorPolygon as Vec2[], room.height, perRoom, seed + i, room.spaceId),
    ).objects,
  }));
}

/**
 * Three rooms with known transforms: `A` on L0 rotated 90 degrees with a 0.1 m raised floor; `B` on L0 rotated 37 degrees; `C` on
 * L1 (elevation 2.8) rotated 0.3 rad with a space elevation. `A` and `B` are 6 x 4, `C` is 5 x 3.5, ceilings 2.6 / 2.6 / 3.
 */
export function syntheticHome(): { input: DollhouseInput; ctx: DollhouseRooms } {
  const input = homeOf(
    [
      space('A', 'L0', { x: 3, z: -2, rotationY: Math.PI / 2, elevation: 0.1, room: { floorPolygon: rect(6, 4) } }),
      space('B', 'L0', { x: -4, z: 5, rotationY: (37 * Math.PI) / 180, room: { floorPolygon: rect(6, 4) } }),
      space('C', 'L1', { x: 1, z: 1, rotationY: 0.3, elevation: 0.15, room: { floorPolygon: rect(5, 3.5), ceilingHeight: 3 } }),
    ],
    [],
    LEVELS,
  );
  return { input, ctx: homeDollhouseRooms(input) };
}

/** The 17 x 150 stress load of the spec: 17 rooms of 10 x 8 m on level L0, 150 synthetic objects in each. */
export function stressHome(rooms = 17, perRoom = 150): { ctx: DollhouseRooms; contents: HomeRoomContents[] } {
  const spaces = Array.from({ length: rooms }, (_, i) =>
    space(`S${i}`, 'L0', { x: (i % 5) * 12, z: Math.floor(i / 5) * 10, rotationY: (i % 4) * 0.4, room: { floorPolygon: rect(10, 8) } }),
  );
  const ctx = homeDollhouseRooms(homeOf(spaces, [], LEVELS));
  return { ctx, contents: syntheticContents(ctx, perRoom, 100) };
}
