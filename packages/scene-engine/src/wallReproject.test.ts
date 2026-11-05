import { describe, expect, it } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { carryGuests } from './surfacePlacement';
import { pinFixedItems } from './mountRules';
import { type ProductDims, validateScene } from './validation';
import { reprojectWallItems, repairDetachedWallItems } from './wallReproject';
import { wallsOf } from './polygon';
import { CURTAIN_RAIL_STANDOFF, curtainOnRail, railForWindow } from './curtainRails';

const room = (polygon: Vec2[], extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});
const small = room(rectangularRoomPolygon(5, 4));
const big = room(rectangularRoomPolygon(8, 6));

const dims = (
  id: string,
  width: number,
  depth: number,
  height: number,
  anchorType: ProductDims['anchorType'],
  categorySlug?: string,
): [string, ProductDims] => [id, { productId: id, width, depth, height, anchorType, categorySlug }];
const products = new Map<string, ProductDims>([
  dims('mirror', 0.8, 0.05, 1.2, 'WALL', 'ayna'),
  dims('curtain', 1.6, 0.12, 2.3, 'WALL', 'perde'),
  dims('shelf', 1.0, 0.25, 0.04, 'WALL', 'duvar-rafi'),
  dims('lamp', 0.3, 0.3, 0.5, 'SURFACE'),
  dims('sofa', 2.0, 0.9, 0.85, 'FLOOR', 'kanepe'),
  dims('table', 1.2, 0.7, 0.45, 'FLOOR', 'sehpa'),
  dims('banner', 6, 0.05, 0.5, 'WALL', 'tablo'),
]);

const item = (
  id: string,
  productId: string,
  x: number,
  z: number,
  extra: Partial<PlacedItem> = {},
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});
const scene = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

/** A wall item flush on wall `index` of `r` at `along` metres from its start. */
function onWall(
  r: RoomDocument,
  id: string,
  productId: string,
  index: number,
  along: number,
  y = 1.2,
): PlacedItem {
  const wall = wallsOf(r.floorPolygon)[index]!;
  const d = products.get(productId)!;
  return item(
    id,
    productId,
    wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (d.depth / 2),
    wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (d.depth / 2),
    {
      anchor: 'WALL',
      wallIndex: index,
      rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
      position: { x: 0, y, z: 0 },
    },
  );
}
const place = (it: PlacedItem, r: RoomDocument, index: number, along: number): PlacedItem => {
  const wall = wallsOf(r.floorPolygon)[index]!;
  const d = products.get(it.productId)!;
  return {
    ...it,
    position: {
      ...it.position,
      x: wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (d.depth / 2),
      z: wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (d.depth / 2),
    },
  };
};
const wallItem = (
  r: RoomDocument,
  id: string,
  productId: string,
  index: number,
  along: number,
  y = 1.2,
) => place(onWall(r, id, productId, index, along, y), r, index, along);

const alongOf = (r: RoomDocument, it: PlacedItem) => {
  const wall = wallsOf(r.floorPolygon)[it.wallIndex!]!;
  return (
    (it.position.x - wall.start[0]) * wall.dir[0] + (it.position.z - wall.start[1]) * wall.dir[1]
  );
};
const gapOf = (r: RoomDocument, it: PlacedItem) => {
  const wall = wallsOf(r.floorPolygon)[it.wallIndex!]!;
  const d =
    (it.position.x - wall.start[0]) * wall.inwardNormal[0] +
    (it.position.z - wall.start[1]) * wall.inwardNormal[1];
  return d - products.get(it.productId)!.depth / 2;
};

describe('reprojectWallItems: wall items keep their relative position along their wall', () => {
  it('grows 5x4 -> 8x6: items on walls 0..3 stay at the same fraction and flush', () => {
    const s = scene(
      [0, 1, 2, 3].map((w) =>
        wallItem(small, `m${w}`, 'mirror', w, 0.4 * wallsOf(small.floorPolygon)[w]!.length),
      ),
    );
    const out = reprojectWallItems(small, big, s, products);
    const lengths = wallsOf(big.floorPolygon).map((w) => w.length);
    out.items.forEach((it, w) => {
      expect(it.wallIndex).toBe(w);
      expect(alongOf(big, it)).toBeCloseTo(0.4 * lengths[w]!, 6);
      expect(gapOf(big, it)).toBeCloseTo(0, 6);
      expect(it.position.y).toBe(1.2);
    });
    // The mirror at the middle of the wall stays at the middle.
    const mid = reprojectWallItems(
      small,
      big,
      scene([wallItem(small, 'mid', 'mirror', 2, 2.5)]),
      products,
    );
    expect(alongOf(big, mid.items[0]!)).toBeCloseTo(4, 6);
  });

  it('shrinks and clamps at the ends so the item stays whole on the wall', () => {
    const tiny = room(rectangularRoomPolygon(2, 2));
    const s = scene([
      wallItem(small, 'end', 'mirror', 0, 5 - 0.4),
      wallItem(small, 'start', 'mirror', 0, 0.4),
    ]);
    const out = reprojectWallItems(small, tiny, s, products);
    expect(alongOf(tiny, out.items[0]!)).toBeCloseTo(2 - 0.4, 6);
    expect(alongOf(tiny, out.items[1]!)).toBeCloseTo(0.4, 6); // 0.4/5 * 2 = 0.16 -> clamped to width / 2
  });

  it('is identity (same object) for the same polygon, for rectangles, L-shapes and rotated walls', () => {
    const l: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ];
    const rotated: Vec2[] = [
      [0, 0],
      [4, 1],
      [3, 4],
      [-1, 3],
    ];
    for (const polygon of [rectangularRoomPolygon(5, 4), l, rotated]) {
      const r = room(polygon);
      const s = scene([
        wallItem(r, 'a', 'mirror', 0, 0.7),
        wallItem(r, 'b', 'shelf', 1, 0.9),
        item('f', 'sofa', 1, 1),
      ]);
      expect(reprojectWallItems(r, r, s, products)).toBe(s);
      expect(
        reprojectWallItems(r, room(polygon.map(([x, z]) => [x, z] as Vec2)), s, products),
      ).toBe(s);
    }
    const s = scene([wallItem(small, 'a', 'mirror', 0, 2)]);
    const once = reprojectWallItems(small, big, s, products);
    expect(reprojectWallItems(big, big, once, products)).toBe(once);
  });

  it('moves a wall item of an L-shaped room along its own wall', () => {
    const l: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ];
    const bigger: Vec2[] = [
      [0, 0],
      [8, 0],
      [8, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ];
    const a = room(l);
    const b = room(bigger);
    const s = scene([wallItem(a, 'w0', 'mirror', 0, 1)]);
    const out = reprojectWallItems(a, b, s, products);
    expect(alongOf(b, out.items[0]!)).toBeCloseTo(2, 6);
  });

  it('keeps an item that is wider than the new wall, centred, and validation warns without blocking', () => {
    const narrow = room(rectangularRoomPolygon(5, 4));
    const wide = scene([wallItem(big, 'banner', 'banner', 0, 4)]);
    const out = reprojectWallItems(big, narrow, wide, products);
    expect(out.items).toHaveLength(1);
    expect(alongOf(narrow, out.items[0]!)).toBeCloseTo(2.5, 6);
    expect(gapOf(narrow, out.items[0]!)).toBeCloseTo(0, 6);
    const shortWall = scene([wallItem(big, 'banner', 'banner', 1, 3)]); // wall 1 of the 8x6 room is 6 m
    const squeezed = room(rectangularRoomPolygon(8, 3)); // wall 1 is now 3 m, banner is 6 m
    const result = reprojectWallItems(big, squeezed, shortWall, products);
    const verdict = validateScene(squeezed, result, products);
    expect(verdict.issues.map((i) => i.code)).toContain('WALL_TOO_SHORT');
    expect(verdict.issues.find((i) => i.code === 'WALL_TOO_SHORT')!.severity).toBe('WARNING');
    expect(
      verdict.issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.includes('banner')),
    ).toEqual([]);
  });

  it('a floor item or a wall item on a long-enough wall still BLOCKs at the boundary', () => {
    const outside = scene([item('sofa', 'sofa', 9, 3)]);
    expect(
      validateScene(big, outside, products).issues.some(
        (i) => i.code === 'ROOM_BOUNDARY' && i.severity === 'BLOCK',
      ),
    ).toBe(true);
    const hanging = wallItem(big, 'm', 'mirror', 0, 1);
    const pushedOut = { ...hanging, position: { ...hanging.position, z: -1 } };
    const verdict = validateScene(big, scene([pushedOut]), products);
    expect(verdict.issues.some((i) => i.code === 'ROOM_BOUNDARY' && i.severity === 'BLOCK')).toBe(
      true,
    );
  });

  it('re-attaches every wall item to the nearest wall when the wall count changes', () => {
    const lRoom = room([
      [0, 0],
      [5, 0],
      [5, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ]);
    const s = scene([wallItem(small, 'm', 'mirror', 1, 2)]);
    const out = reprojectWallItems(small, lRoom, s, products);
    const it = out.items[0]!;
    expect(gapOf(lRoom, it)).toBeCloseTo(0, 6);
    expect(Number.isInteger(it.wallIndex)).toBe(true);
    expect(wallsOf(lRoom.floorPolygon)[it.wallIndex!]).toBeDefined();
  });

  it('lowers a wall item under a shrunk ceiling, and leaves it alone otherwise', () => {
    const low = room(rectangularRoomPolygon(5, 4), { ceilingHeight: 2.0 });
    const s = scene([wallItem(small, 'm', 'mirror', 0, 2, 1.5)]);
    const out = reprojectWallItems(small, low, s, products);
    expect(out.items[0]!.position.y).toBeCloseTo(0.8, 6);
    expect(out.items[0]!.position.x).toBe(s.items[0]!.position.x);
    const taller = room(rectangularRoomPolygon(5, 4), { ceilingHeight: 3.0 });
    expect(reprojectWallItems(small, taller, s, products)).toBe(s);
  });

  it('applies the order reproject -> pin: a curtain is pinned at the ceiling of its NEW position', () => {
    const drop = (r: RoomDocument) =>
      room(r.floorPolygon, {
        ceilingAreas: [
          { id: 'd', x: 5.5, z: 0, width: 2.5, depth: 6, elevation: 0.3 },
        ] as RoomDocument['ceilingAreas'],
      });
    const target = drop(big);
    const c = wallItem(small, 'c', 'curtain', 0, 2.5, 0.4);
    const moved = reprojectWallItems(small, target, scene([c]), products);
    const pinned = pinFixedItems(target, moved, Object.fromEntries([...products]));
    // along 2.5/5 * 8 = 4 m: outside the dropped area (x 5.5..8) -> full ceiling.
    expect(pinned.items[0]!.position.y).toBeCloseTo(2.7 - 2.3, 6);
    const edge = reprojectWallItems(
      small,
      target,
      scene([wallItem(small, 'c', 'curtain', 0, 4.5, 0.4)]),
      products,
    );
    // 4.5/5*8 = 7.2 -> clamp to 8 - 0.8 = 7.2, inside the dropped area -> lower ceiling.
    expect(
      pinFixedItems(target, edge, Object.fromEntries([...products])).items[0]!.position.y,
    ).toBeCloseTo(2.4 - 2.3, 6);
  });

  it('a surface guest on a wall shelf follows its host (translation)', () => {
    const shelf = wallItem(small, 'shelf', 'shelf', 2, 2.5, 1.5);
    const lamp = item('lamp', 'lamp', shelf.position.x, shelf.position.z, {
      anchor: 'SURFACE',
      parentItemId: 'shelf',
      position: { x: shelf.position.x, y: 1.54, z: shelf.position.z },
    });
    const before = scene([shelf, lamp]);
    const next = reprojectWallItems(small, big, before, products);
    const carried = carryGuests(before, next, big);
    const hostNow = carried.items[0]!;
    const guestNow = carried.items[1]!;
    expect(hostNow.position.x).toBeCloseTo(4, 6);
    expect(guestNow.position.x).toBeCloseTo(hostNow.position.x, 6);
    expect(guestNow.position.z).toBeCloseTo(hostNow.position.z, 6);
    expect(guestNow.position.y).toBeCloseTo(1.54, 6);
  });
});

describe('reprojectWallItems: curtains follow their window', () => {
  const window = (offset: number, width = 1.2) => ({
    id: 'win',
    wallIndex: 2,
    type: 'WINDOW' as const,
    width,
    height: 1.2,
    sillHeight: 0.9,
    offset,
    swing: 'NONE' as const,
  });
  it('a curtain over a window on wall 2 keeps its offset to the window when 5x4 grows to 8x6', () => {
    const a = room(rectangularRoomPolygon(5, 4), { openings: [window(1.5)] });
    const b = room(rectangularRoomPolygon(8, 6), { openings: [window(1.5)] });
    // Curtain (1.6 wide) centred over the window span 1.5..2.7 -> along 2.1.
    const c = wallItem(a, 'c', 'curtain', 2, 2.1, 0.4);
    const out = reprojectWallItems(a, b, scene([c]), products);
    expect(alongOf(b, out.items[0]!)).toBeCloseTo(2.1, 6); // window kept its absolute offset
    const proportional = reprojectWallItems(
      a,
      room(rectangularRoomPolygon(8, 6)),
      scene([c]),
      products,
    ); // no window in new room
    expect(alongOf(b, proportional.items[0]!)).toBeCloseTo((2.1 / 5) * 8, 6);
    const moved = room(rectangularRoomPolygon(8, 6), { openings: [window(3)] });
    const follows = reprojectWallItems(a, moved, scene([c]), products);
    expect(alongOf(moved, follows.items[0]!)).toBeCloseTo(3.6, 6);
  });

  it('a curtain no window overlaps is proportional like any wall item', () => {
    const a = room(rectangularRoomPolygon(5, 4), { openings: [window(0.1, 0.5)] });
    const b = room(rectangularRoomPolygon(8, 6), { openings: [window(0.1, 0.5)] });
    const c = wallItem(a, 'c', 'curtain', 2, 3.5, 0.4);
    expect(alongOf(b, reprojectWallItems(a, b, scene([c]), products).items[0]!)).toBeCloseTo(
      (3.5 / 5) * 8,
      6,
    );
  });
});

describe('reprojectWallItems: floor items against a moved wall (owner Q8)', () => {
  it('a sofa with its back on wall 2 moves with the wall and slides proportionally', () => {
    // Back against wall 2 (z = 4): facing -z (rotation PI), centre 0.45 in front of the wall.
    const sofa = item('sofa', 'sofa', 1.5, 4 - 0.45, { rotationY: Math.PI });
    const out = reprojectWallItems(small, big, scene([sofa]), products);
    const moved = out.items[0]!;
    // Wall 2 runs from x = 5 to x = 0: along_old = 3.5 of 5 -> 0.7 -> 5.6 of 8 -> x = 8 - 5.6 = 2.4
    expect(moved.position.x).toBeCloseTo(2.4, 6);
    expect(moved.position.z).toBeCloseTo(6 - 0.45, 6);
    expect(moved.rotationY).toBeCloseTo(Math.PI, 6);
  });

  it('keeps the small gap it had to the wall', () => {
    const sofa = item('sofa', 'sofa', 1.5, 4 - 0.45 - 0.02, { rotationY: Math.PI });
    const out = reprojectWallItems(small, big, scene([sofa]), products);
    expect(out.items[0]!.position.z).toBeCloseTo(6 - 0.47, 6);
  });

  it('a free-standing floor item, one facing away from the wall, and one far from it keep their place', () => {
    const free = item('free', 'table', 2.5, 2);
    const wrongWay = item('wrong', 'sofa', 1.5, 4 - 0.45, { rotationY: 0 });
    const gap = item('far', 'sofa', 1.5, 4 - 0.45 - 0.3, { rotationY: Math.PI });
    const s = scene([free, wrongWay, gap]);
    expect(reprojectWallItems(small, big, s, products)).toBe(s);
  });

  it('a surface guest on a sofa against a moved wall follows the sofa', () => {
    const sofa = item('sofa', 'sofa', 1.5, 4 - 0.45, { rotationY: Math.PI });
    const lamp = item('lamp', 'lamp', 1.6, 3.5, {
      anchor: 'SURFACE',
      parentItemId: 'sofa',
      position: { x: 1.6, y: 0.85, z: 3.5 },
    });
    const before = scene([sofa, lamp]);
    const carried = carryGuests(before, reprojectWallItems(small, big, before, products), big);
    const [s, l] = carried.items;
    // The lamp keeps its offset from the sofa (0.1 m to the right of it, 0.05 m nearer the room).
    expect(l!.position.x - s!.position.x).toBeCloseTo(0.1, 6);
    expect(l!.position.z - s!.position.z).toBeCloseTo(-0.05, 6);
    expect(s!.position.x).toBeCloseTo(2.4, 6);
  });

  it('is skipped when the wall count changes (no index mapping)', () => {
    const lRoom = room([
      [0, 0],
      [5, 0],
      [5, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ]);
    const sofa = item('sofa', 'sofa', 1.5, 4 - 0.45, { rotationY: Math.PI });
    const s = scene([sofa]);
    expect(reprojectWallItems(small, lRoom, s, products)).toBe(s);
  });
});

describe('review additions (CV2-12 F9)', () => {
  const sofaAt = (x: number, z: number, rotationY: number) =>
    item('s', 'sofa', x, z, { rotationY });
  const polygon = (r: RoomDocument) => r.floorPolygon;

  it('Q8: a sofa against wall 0, 1 or 3 moves with that wall and slides proportionally', () => {
    // wall 0 (z = 0, faces +z): x 1.5 of 5 -> 30% -> 2.4 of 8
    const w0 = reprojectWallItems(small, big, scene([sofaAt(1.5, 0.45, 0)]), products).items[0]!;
    expect(w0.position.x).toBeCloseTo(2.4, 6);
    expect(w0.position.z).toBeCloseTo(0.45, 6);
    // wall 1 (x = 5, faces -x, runs +z): z 1 of 4 -> 25% -> 1.5 of 6, pushed out to the new x = 8
    const w1 = reprojectWallItems(small, big, scene([sofaAt(5 - 0.45, 1, -Math.PI / 2)]), products)
      .items[0]!;
    expect(w1.position.x).toBeCloseTo(8 - 0.45, 6);
    expect(w1.position.z).toBeCloseTo(1.5, 6);
    // wall 3 (x = 0, faces +x, runs -z): z 3 -> along 1 of 4 -> 1.5 of 6 -> z = 4.5
    const w3 = reprojectWallItems(small, big, scene([sofaAt(0.45, 3, Math.PI / 2)]), products)
      .items[0]!;
    expect(w3.position.x).toBeCloseTo(0.45, 6);
    expect(w3.position.z).toBeCloseTo(4.5, 6);
    expect([w0.rotationY, w1.rotationY, w3.rotationY]).toEqual([0, -Math.PI / 2, Math.PI / 2]); // walls keep their direction
  });

  it('Q8: against a wall that TURNS, the item turns with it and keeps its gap to the wall line', () => {
    const turned = room([
      [0, 0],
      [5, 1],
      [5, 4],
      [0, 4],
    ]);
    const out = reprojectWallItems(small, turned, scene([sofaAt(2.5, 0.45 + 0.02, 0)]), products)
      .items[0]!;
    const wall = wallsOf(polygon(turned))[0]!;
    expect(out.rotationY).toBeCloseTo(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]), 6);
    const distance =
      (out.position.x - wall.start[0]) * wall.inwardNormal[0] +
      (out.position.z - wall.start[1]) * wall.inwardNormal[1];
    expect(distance).toBeCloseTo(0.45 + 0.02, 6);
    expect(alongOf(turned, { ...out, wallIndex: 0 })).toBeCloseTo(0.5 * wall.length, 6);
    // A guest follows the turn through carryGuests (host rotation delta), staying on the sofa.
    const lamp = item('lamp', 'lamp', 2.6, 0.5, {
      anchor: 'SURFACE',
      parentItemId: 's',
      position: { x: 2.6, y: 0.85, z: 0.5 },
    });
    const before = scene([sofaAt(2.5, 0.47, 0), lamp]);
    const carried = carryGuests(
      before,
      reprojectWallItems(small, turned, before, products),
      turned,
    );
    const [host, guest] = carried.items;
    expect(
      Math.hypot(guest!.position.x - host!.position.x, guest!.position.z - host!.position.z),
    ).toBeCloseTo(Math.hypot(0.1, 0.03), 6);
  });

  it('moves along a rotated, non-rectangular room when it is scaled (not only the identity)', () => {
    const rotated: Vec2[] = [
      [0, 0],
      [4, 1],
      [3, 4],
      [-1, 3],
    ];
    const a = room(rotated);
    const b = room(rotated.map(([x, z]) => [x * 1.5, z * 1.5] as Vec2));
    const s = scene([
      wallItem(a, 'm', 'mirror', 0, 0.4 * wallsOf(a.floorPolygon)[0]!.length),
      wallItem(a, 'k', 'shelf', 2, 1.2),
    ]);
    const out = reprojectWallItems(a, b, s, products);
    const [m, k] = out.items;
    expect(alongOf(b, m!)).toBeCloseTo(0.4 * wallsOf(b.floorPolygon)[0]!.length, 6);
    expect(gapOf(b, m!)).toBeCloseTo(0, 6);
    expect(alongOf(b, k!) / wallsOf(b.floorPolygon)[2]!.length).toBeCloseTo(
      1.2 / wallsOf(a.floorPolygon)[2]!.length,
      6,
    );
    expect(gapOf(b, k!)).toBeCloseTo(0, 6);
    expect(reprojectWallItems(b, b, out, products)).toBe(out);
  });

  it('a curtain keeps its ratio when its window is resized in the same edit', () => {
    const win = (offset: number, width: number) => ({
      id: 'win',
      wallIndex: 2,
      type: 'WINDOW' as const,
      width,
      height: 1.2,
      sillHeight: 0.9,
      offset,
      swing: 'NONE' as const,
    });
    const a = room(rectangularRoomPolygon(5, 4), { openings: [win(1.5, 1.2)] });
    const b = room(rectangularRoomPolygon(8, 6), { openings: [win(1.5, 2.4)] });
    const c = wallItem(a, 'c', 'curtain', 2, 2.1, 0.4); // centred on the window: ratio 0.5
    expect(alongOf(b, reprojectWallItems(a, b, scene([c]), products).items[0]!)).toBeCloseTo(
      1.5 + 0.5 * 2.4,
      6,
    );
  });
});

describe('repairDetachedWallItems (load fallback, old room unknown)', () => {
  it('repairs only detached or index-less wall items, keeps their place along the wall', () => {
    const attached = wallItem(big, 'ok', 'mirror', 1, 2);
    const floating = {
      ...wallItem(big, 'float', 'mirror', 1, 3),
      position: { x: 4, y: 1.2, z: 3 },
    }; // 4 m off the x = 8 wall
    const nearly = {
      ...wallItem(big, 'near', 'mirror', 0, 1),
      position: { x: 1, y: 1.2, z: 0.05 },
    }; // within the band
    const noIndex = {
      ...attached,
      id: 'noindex',
      wallIndex: 9,
      position: { x: 7.9, y: 1.2, z: 2 },
    };
    const s = scene([attached, floating, nearly, noIndex]);
    const out = repairDetachedWallItems(big, s, products);
    expect(out.items[0]).toBe(s.items[0]);
    expect(out.items[2]).toBe(s.items[2]);
    expect(out.items[1]!.position.z).toBeCloseTo(3, 6);
    expect(gapOf(big, out.items[1]!)).toBeCloseTo(0, 6);
    expect(out.items[3]!.wallIndex).toBe(1);
    expect(gapOf(big, out.items[3]!)).toBeCloseTo(0, 6);
    expect(repairDetachedWallItems(big, out, products)).toBe(out);
    const clean = scene([attached]);
    expect(repairDetachedWallItems(big, clean, products)).toBe(clean);
  });
});

describe('AI-07 E6c: a curtain on a rail stays at the rail standoff (review F1)', () => {
  const win = { id: 'win', wallIndex: 2, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' as const };
  const r = room(rectangularRoomPolygon(5, 4), { openings: [win] });
  const wall = wallsOf(r.floorPolygon)[2]!;
  const rail = railForWindow(win, wall, r.ceilingHeight, 'rail-win');
  const hung = (): SceneDocument => {
    const p = curtainOnRail(rail, wall, win.offset + win.width / 2, 2.3);
    return {
      ...scene([item('c', 'curtain', p.x, p.z, { anchor: 'WALL', wallIndex: 2, rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]), position: { x: p.x, y: p.y, z: p.z } })]),
      curtainRails: [rail],
    };
  };
  const detached = (doc: SceneDocument, rm = r) =>
    validateScene(rm, doc, products).issues.filter((i) => i.code === 'WALL_ITEM_DETACHED');

  it('reload: repairDetachedWallItems keeps a rail-hung curtain where it is, and it validates clean', () => {
    const s = hung();
    expect(detached(s)).toEqual([]);
    const out = repairDetachedWallItems(r, s, products);
    expect(out).toBe(s);
    expect(detached(out)).toEqual([]);
  });

  it('a curtain on a rail left flush on the wall (pre-E6c data) is re-hung at the standoff, then stays', () => {
    const s = hung();
    const flush = { ...s, items: [{ ...s.items[0]!, position: { ...s.items[0]!.position, z: 4 - 0.06 } }] };
    expect(detached(flush)).toHaveLength(1);
    const out = repairDetachedWallItems(r, flush, products);
    expect(gapOf(r, out.items[0]!)).toBeCloseTo(CURTAIN_RAIL_STANDOFF - 0.06, 6);
    expect(detached(out)).toEqual([]);
    expect(repairDetachedWallItems(r, out, products)).toBe(out);
  });

  it('a room resize keeps a rail-hung curtain at the standoff', () => {
    const b = room(rectangularRoomPolygon(5, 4.5), { openings: [win] });
    const out = reprojectWallItems(r, b, hung(), products);
    expect(gapOf(b, out.items[0]!)).toBeCloseTo(CURTAIN_RAIL_STANDOFF - 0.06, 6);
  });
});

describe('WALL_ITEM_DETACHED', () => {
  it('warns only outside the existing 0.05 band', () => {
    const base = wallItem(big, 'm', 'mirror', 0, 2);
    const at = (dz: number) => ({
      ...base,
      position: { ...base.position, z: base.position.z + dz },
    });
    const issues = (it: PlacedItem) =>
      validateScene(big, scene([it]), products).issues.filter(
        (i) => i.code === 'WALL_ITEM_DETACHED',
      );
    expect(issues(base)).toEqual([]);
    expect(issues(at(0.04))).toEqual([]);
    const far = issues(at(0.5));
    expect(far).toHaveLength(1);
    expect(far[0]!.severity).toBe('WARNING');
    // The room-grow repro: the item left at the old wall position hangs mid-room.
    const stale = scene([wallItem(small, 'm', 'mirror', 1, 2)]);
    expect(validateScene(big, stale, products).issues.map((i) => i.code)).toContain(
      'WALL_ITEM_DETACHED',
    );
    expect(
      validateScene(big, reprojectWallItems(small, big, stale, products), products).issues.map(
        (i) => i.code,
      ),
    ).not.toContain('WALL_ITEM_DETACHED');
  });
});

describe('MOD-1a §3.3: composition members are skipped by the per-item repairs', () => {
  it('reprojectWallItems leaves a member against a wall in place', () => {
    const sofa = item('s', 'sofa', 2.5, 0.45);
    const before = scene([sofa, { ...sofa, id: 'm', compositionId: 'c1' }]);
    const next = reprojectWallItems(small, big, before, products);
    expect(next.items[0]!.position.x).toBeCloseTo(4, 6);
    expect(next.items[1]).toBe(before.items[1]);
  });

  it('repairDetachedWallItems leaves a member alone', () => {
    const detached = { ...wallItem(small, 'w', 'mirror', 0, 2.5), position: { x: 2.5, y: 1.2, z: 1.5 } };
    const before = scene([detached, { ...detached, id: 'm', compositionId: 'c1' }]);
    const next = repairDetachedWallItems(small, before, products);
    expect(next.items[0]!.position.z).toBeCloseTo(0.025, 6);
    expect(next.items[1]).toBe(before.items[1]);
  });

  it('pinFixedItems leaves a member alone', () => {
    const curtain = wallItem(small, 'c', 'curtain', 0, 2.5, 0.1);
    const before = scene([curtain, { ...curtain, id: 'm', compositionId: 'c1' }]);
    const next = pinFixedItems(small, before, Object.fromEntries([...products]));
    expect(next.items[0]!.position.y).toBeCloseTo(0.4, 6);
    expect(next.items[1]).toBe(before.items[1]);
  });
});
