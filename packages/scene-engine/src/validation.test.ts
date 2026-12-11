import { describe, expect, it } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { summarizeCost } from './cost';
import { extrudeRoom, triangulate } from './extrude';
import {
  clampFootprintToPolygon,
  doorSwingPolygon,
  footprintCorners,
  footprintInsidePolygon,
  openingFrameFootprint,
  openingCollisionVolumes,
  OPENING_FRAME_DEPTH,
  WINDOW_SILL_HEIGHT,
  WINDOW_SILL_INWARD_REACH,
  windowHasSillLedge,
} from './geometry';
import type { ValidationOptions } from './validation';
import type { LocalRect } from './tableObstacles';
import { wallsOf } from './polygon';
import { previousAnchorsOf } from './anchors';
import { CURTAIN_RAIL_STANDOFF, curtainOnRail, railForWindow } from './curtainRails';
import { changedCompositions, compositionIssues, modularBaselineOf, modularMappingKey, type ModularCatalog } from './compositions';
import {
  bagley,
  bagleyMapping,
  bagleyProducts,
  catalogOf,
  compositionOf,
  membersOf,
  moduleDef,
  productOf,
  revisionOf,
  sceneOf,
  straightModules,
} from './compositionTestKit';
import {
  productKind,
  type ProductDims,
  isCapturedFloorObstacle,
  validateScene,
  WALL_FLUSH_EPSILON,
} from './validation';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3), // x: 0..4, z: 0..3
  ceilingHeight: 2.7,
  openings: [
    // Entrance door on wall 0 (z = 0, running +x), hinge on the left, swings into the room.
    {
      id: 'door',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 0.5,
      swing: 'INWARD_LEFT',
    },
    // Window on wall 2 (z = 3).
    {
      id: 'win',
      wallIndex: 2,
      type: 'WINDOW',
      width: 1.2,
      height: 1.2,
      sillHeight: 0.9,
      offset: 0.2,
      swing: 'NONE',
    }, // x ≈ 2.6..3.8
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const products = new Map<string, ProductDims>([
  ['sofa', { productId: 'sofa', width: 1.8, depth: 0.9, height: 0.85, anchorType: 'FLOOR' }],
  ['table', { productId: 'table', width: 1.2, depth: 0.7, height: 0.45, anchorType: 'FLOOR', carriesItems: true }],
  ['lamp', { productId: 'lamp', width: 0.3, depth: 0.3, height: 0.5, anchorType: 'SURFACE' }],
  ['sconce', { productId: 'sconce', width: 0.2, depth: 0.1, height: 0.3, anchorType: 'WALL' }],
  [
    'rug',
    {
      productId: 'rug',
      width: 2,
      depth: 1.5,
      height: 0.015,
      anchorType: 'FLOOR',
      categorySlug: 'hali',
    },
  ],
  [
    'dtable',
    {
      productId: 'dtable',
      width: 1.6,
      depth: 0.9,
      height: 0.75,
      anchorType: 'FLOOR',
      categorySlug: 'yemek-masasi',
    },
  ],
  [
    'chair',
    {
      productId: 'chair',
      width: 0.45,
      depth: 0.5,
      height: 0.85,
      anchorType: 'FLOOR',
      categorySlug: 'sandalye',
    },
  ],
  [
    'curtain',
    {
      productId: 'curtain',
      width: 1.6,
      depth: 0.12,
      height: 2.3,
      anchorType: 'WALL',
      categorySlug: 'perde',
    },
  ],
]);

const item = (
  id: string,
  productId: string,
  x: number,
  z: number,
  extra: Partial<SceneDocument['items'][number]> = {},
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: products.get(productId)?.anchorType ?? 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});

const scene = (items: SceneDocument['items']): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

describe('opening height maps', () => {
  const windowRoom: RoomDocument = {
    ...room,
    floorPolygon: rectangularRoomPolygon(4, 4),
    openings: [{ id: 'window', wallIndex: 3, type: 'WINDOW', width: 1.6, height: 1.3, sillHeight: 0.9, offset: 1, swing: 'NONE' }],
  };
  const n = 16;
  const map = {
    n,
    min: Array(n * n).fill(0) as number[],
    max: Array.from({ length: n * n }, (_, i) => Math.floor(i / n) === 0 ? 1.05 : 0.55),
  };
  const bed: ProductDims = { productId: 'bed', width: 1.72, depth: 2.14, height: 1.05, anchorType: 'FLOOR', heightMap: map };
  const check = (dims: ProductDims, rotationY = 0) => validateScene(
    windowRoom, scene([item('bed', 'bed', 0.86, 1.07, { rotationY })]),
    new Map([['bed', dims]]), { skipWalkway: true },
  ).issues.filter((issue) => issue.code === 'OPENING_FRAME_COLLISION');

  it('lets the low foot end sit under a window, but catches the rotated headboard', () => {
    expect(check(bed)).toHaveLength(0);
    expect(check(bed, Math.PI)).toHaveLength(1);
    expect(check({ ...bed, heightMap: null })).toHaveLength(1);
  });

  it('blocks an item that reaches only the deeper sill ledge', () => {
    const lowish: ProductDims = { productId: 'bed', width: 0.5, depth: 0.5, height: 0.89, anchorType: 'FLOOR' };
    const issuesAt = (x: number) => validateScene(windowRoom, scene([item('lowish', 'bed', x, 2)]),
      new Map([['bed', lowish]]), { skipWalkway: true }).issues;
    expect(issuesAt(0.34).map((issue) => issue.code)).toContain('OPENING_FRAME_COLLISION');
    expect(issuesAt(0.38).map((issue) => issue.code)).not.toContain('OPENING_FRAME_COLLISION');
  });
});

describe('measured model footprint at the window sill', () => {
  const roomWithWindow: RoomDocument = {
    ...room,
    floorPolygon: rectangularRoomPolygon(5.4, 4.2),
    openings: [{ id: 'window', wallIndex: 2, type: 'WINDOW', width: 1.6, height: 1.3, sillHeight: 0.9, offset: 1.9, swing: 'NONE' }],
  };
  const n = 16;
  const heightMap = {
    n,
    min: Array<number>(n * n).fill(0),
    max: Array.from({ length: n * n }, (_, index) => Math.floor(index / n) >= 14 ? 1.08 : 0.72),
  };
  const check = (depth: number, z: number) => validateScene(
    roomWithWindow,
    scene([item('bed', 'bed', 2.7, z)]),
    new Map([['bed', { productId: 'bed', width: 1.74, depth, height: 1.08, anchorType: 'FLOOR', heightMap }]]),
    { skipWalkway: true },
  ).issues.map((issue) => issue.code);

  it('blocks the drawn headboard 0.95 cm into the ledge, while 1 cm of clearance remains valid', () => {
    expect(check(2.14, 3.0095)).not.toContain('OPENING_FRAME_COLLISION'); // old listing footprint
    expect(check(2.16, 3.0095)).toContain('OPENING_FRAME_COLLISION');
    expect(check(2.16, 2.99)).not.toContain('OPENING_FRAME_COLLISION');
  });
});

describe('geometry', () => {
  it('rotates a footprint about Y', () => {
    const c = footprintCorners({ cx: 1, cz: 1, width: 2, depth: 1, rotationY: Math.PI / 2 });
    const xs = c.map((p) => p[0]),
      zs = c.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2);
  });

  it('clamps a dragged footprint back inside the room, on any side or corner', () => {
    // Already inside: untouched.
    expect(
      clampFootprintToPolygon(
        { cx: 2, cz: 1.5, width: 1, depth: 0.5, rotationY: 0 },
        room.floorPolygon,
      ),
    ).toEqual({ cx: 2, cz: 1.5 });

    // Dragged 1 m past the right wall (x = 4): pulled back so its edge lands on the wall.
    const pastRight = clampFootprintToPolygon(
      { cx: 4.5, cz: 1.5, width: 1, depth: 0.5, rotationY: 0 },
      room.floorPolygon,
    );
    expect(pastRight.cx).toBeCloseTo(3.5);
    expect(pastRight.cz).toBeCloseTo(1.5);

    // Dragged past a corner (right wall and far wall at once): pulled back on both axes.
    const pastCorner = clampFootprintToPolygon(
      { cx: 4.5, cz: 3.5, width: 1, depth: 0.5, rotationY: 0 },
      room.floorPolygon,
    );
    expect(pastCorner.cx).toBeCloseTo(3.5);
    expect(pastCorner.cz).toBeCloseTo(2.75);

    // Rotation doesn't defeat the clamp: the corrected footprint's own corners stay inside.
    const rotated = clampFootprintToPolygon(
      { cx: 4.5, cz: 1.5, width: 1, depth: 0.5, rotationY: Math.PI / 4 },
      room.floorPolygon,
    );
    const corners = footprintCorners({ ...rotated, width: 1, depth: 0.5, rotationY: Math.PI / 4 });
    expect(footprintInsidePolygon(corners, room.floorPolygon)).toBe(true);
  });

  it('clamps into an L-shaped (concave) room without leaking through the reflex corner', () => {
    // Bottom arm x:[0,6] z:[0,3], left arm x:[0,3] z:[0,5]; reflex vertex at (3, 3).
    const lRoom: Vec2[] = [
      [0, 0],
      [6, 0],
      [6, 3],
      [3, 3],
      [3, 5],
      [0, 5],
    ];
    // Dragged into the notch (x > 3, z > 3, which the room does not cover): every corner must
    // land back inside the actual (concave) polygon, not just past the nearest wall's line.
    const fromNotch = clampFootprintToPolygon(
      { cx: 4.5, cz: 4, width: 1, depth: 1, rotationY: 0 },
      lRoom,
    );
    expect(
      footprintInsidePolygon(
        footprintCorners({ ...fromNotch, width: 1, depth: 1, rotationY: 0 }),
        lRoom,
      ),
    ).toBe(true);

    // A rotated footprint dragged across the reflex corner from outside the room entirely.
    const rotatedAcrossCorner = clampFootprintToPolygon(
      { cx: -0.8, cz: 3.1, width: 1.8, depth: 1.8, rotationY: 1.2 },
      lRoom,
    );
    expect(
      footprintInsidePolygon(
        footprintCorners({ ...rotatedAcrossCorner, width: 1.8, depth: 1.8, rotationY: 1.2 }),
        lRoom,
      ),
    ).toBe(true);

    // Existing rectangular-room behaviour is unchanged: dead centre needs no correction.
    expect(
      clampFootprintToPolygon({ cx: 2, cz: 1.5, width: 1, depth: 0.5, rotationY: 0 }, lRoom),
    ).toEqual({ cx: 2, cz: 1.5 });
  });

  it('preserves both arms and slides along the L boundary without centroid jumps', () => {
    const polygon: Vec2[] = [[0, 0], [10, 0], [10, 3], [3, 3], [3, 8], [0, 8]];
    for (const [cx, cz] of [[8, 1.5], [1.5, 6], [2.5, 6], [8, 2.5]]) {
      expect(clampFootprintToPolygon({ cx: cx!, cz: cz!, width: 1, depth: 1, rotationY: 0 }, polygon))
        .toEqual({ cx, cz });
    }
    for (let x = 4; x <= 9; x += 0.1) {
      const result = clampFootprintToPolygon({ cx: x, cz: 3.1, width: 1, depth: 1, rotationY: 0 }, polygon);
      expect(result.cx).toBeCloseTo(x);
      expect(result.cz).toBeCloseTo(2.5);
    }
  });

  it('builds an inward door arc anchored at the hinge', () => {
    const arc = doorSwingPolygon(room.floorPolygon, room.openings[0]!)!;
    expect(arc[0]).toEqual([0.5, 0]);
    // Every swept point lies inside the room (z > 0) and within one door width of the hinge.
    for (const p of arc.slice(1)) {
      expect(p[1]).toBeGreaterThanOrEqual(-1e-9);
      expect(Math.hypot(p[0] - 0.5, p[1])).toBeCloseTo(0.9, 6);
    }
  });

  it('builds an opening frame footprint that protrudes inward, on any wall angle', () => {
    const walls = wallsOf(room.floorPolygon);
    // Window on wall 2 (z = 3, running toward −x): protrudes toward −z.
    const win = openingFrameFootprint(walls[2]!, room.openings[1]!);
    const xs = win.corners.map((c) => c[0]);
    const zs = win.corners.map((c) => c[1]);
    expect(Math.min(...xs)).toBeCloseTo(2.6);
    expect(Math.max(...xs)).toBeCloseTo(3.8);
    expect(Math.min(...zs)).toBeCloseTo(3 - OPENING_FRAME_DEPTH);
    expect(Math.max(...zs)).toBeCloseTo(3);
    expect(win.vMin).toBe(0.9);
    expect(win.vMax).toBeCloseTo(2.1);

    // A perpendicular wall (wall 1, x = 4, running +z): protrudes toward −x instead.
    const door = { offset: 0.5, width: 0.9, sillHeight: 0, height: 2.1 };
    const onWall1 = openingFrameFootprint(walls[1]!, door);
    const zs1 = onWall1.corners.map((c) => c[1]);
    const xs1 = onWall1.corners.map((c) => c[0]);
    expect(Math.min(...zs1)).toBeCloseTo(0.5);
    expect(Math.max(...zs1)).toBeCloseTo(1.4);
    expect(Math.min(...xs1)).toBeCloseTo(4 - OPENING_FRAME_DEPTH);
    expect(Math.max(...xs1)).toBeCloseTo(4);
  });

  it('includes the drawn sill ledge with its wider and deeper collision band', () => {
    const volumes = openingCollisionVolumes(wallsOf(room.floorPolygon)[2]!, room.openings[1]!);
    expect(volumes).toHaveLength(2);
    const sill = volumes[1]!;
    expect(Math.min(...sill.corners.map((p) => p[1]))).toBeCloseTo(3 - WINDOW_SILL_INWARD_REACH);
    expect(Math.max(...sill.corners.map((p) => p[0])) - Math.min(...sill.corners.map((p) => p[0]))).toBeCloseTo(1.28);
    expect(sill.vMin).toBeCloseTo(0.87);
    expect(sill.vMax).toBeCloseTo(0.9);
  });

  it('a floor-to-ceiling window (sill below the ledge height) has no sill ledge volume', () => {
    const wall = wallsOf(room.floorPolygon)[2]!;
    const window = room.openings[1]!;
    for (const sillHeight of [0, 0.02]) {
      expect(windowHasSillLedge({ ...window, sillHeight })).toBe(false);
      expect(openingCollisionVolumes(wall, { ...window, sillHeight })).toHaveLength(1);
    }
    expect(windowHasSillLedge({ ...window, sillHeight: WINDOW_SILL_HEIGHT })).toBe(true);
    const atLedge = openingCollisionVolumes(wall, { ...window, sillHeight: WINDOW_SILL_HEIGHT });
    expect(atLedge).toHaveLength(2);
    expect(atLedge[1]!.vMin).toBeCloseTo(0);
    expect(windowHasSillLedge({ type: 'DOOR', sillHeight: 0.9 })).toBe(false);
  });

  it('triangulates a concave L-shape without dropping area', () => {
    const L: [number, number][] = [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 2],
      [2, 4],
      [0, 4],
    ];
    const tris = triangulate(L);
    expect(tris.length).toBe((L.length - 2) * 3);
    let area = 0;
    for (let i = 0; i < tris.length; i += 3) {
      const [a, b, c] = [L[tris[i]!]!, L[tris[i + 1]!]!, L[tris[i + 2]!]!];
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    }
    expect(area).toBeCloseTo(12);
  });

  it('extrudes watertight shell geometry with the right area and perimeter (FR-ROOM-04)', () => {
    const g = extrudeRoom(room);
    expect(g.area).toBeCloseTo(12);
    expect(g.perimeter).toBeCloseTo(14);
    expect(g.walls).toHaveLength(4);
    expect(g.floor.indices.length).toBe(6);
    expect(g.walls[0]!.positions[4]).toBe(0); // starts on the floor
    expect(g.walls[0]!.positions[7]).toBeCloseTo(2.7); // rises to the ceiling
  });
});

describe('placement validation (FR-DSN-26)', () => {
  it('accepts a sensible layout', () => {
    // Sofa along the back wall left of the window, table in front of it; the 0.60 m corridor stays open.
    const r = validateScene(
      room,
      scene([item('s1', 'sofa', 1.2, 2.4), item('t1', 'table', 1.2, 1.3)]),
      products,
    );
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.clearances[0]!.nearestWall!.distance).toBeCloseTo(0.15, 6);
    expect(r.clearances[0]!.neighbours[0]).toMatchObject({ id: 't1', kind: 'item' });
  });

  it('blocks an item poking outside the room', () => {
    const r = validateScene(room, scene([item('s1', 'sofa', 3.5, 1.5)]), products);
    expect(r.issues.map((i) => i.code)).toContain('ROOM_BOUNDARY');
    expect(r.ok).toBe(false);
  });

  it('blocks an item in the door swing arc but only warns for overlap', () => {
    const r = validateScene(
      room,
      scene([item('t1', 'table', 0.9, 0.5), item('t2', 'table', 1.2, 0.6)]),
      products,
      { skipWalkway: true },
    );
    const codes = r.issues.map((i) => `${i.code}:${i.severity}`);
    expect(codes).toContain('DOOR_SWING:BLOCK');
    expect(codes).toContain('ITEM_OVERLAP:WARNING');
  });

  it('lets a rug lie under furniture, in a door arc and across the walkway', () => {
    // Rug spans the whole room centre: sofa and table stand on it, it reaches into the door arc.
    const r = validateScene(
      room,
      scene([
        item('rug', 'rug', 2, 1.2),
        item('s1', 'sofa', 1.2, 2.4),
        item('t1', 'table', 2, 1.3),
      ]),
      products,
    );
    const codes = r.issues.map((i) => i.code);
    expect(codes).not.toContain('ITEM_OVERLAP');
    expect(codes).not.toContain('DOOR_SWING');
    expect(codes).not.toContain('WALKWAY_CLEARANCE');
    expect(r.ok).toBe(true);
  });

  it('lets a chair tuck under a table but warns when it is pushed fully under', () => {
    // Table centred at (2, 1.8): x 1.2..2.8, z 1.35..2.25. Chair centre just outside the table edge → tucked.
    const tucked = validateScene(
      room,
      scene([item('t', 'dtable', 2, 1.8), item('c', 'chair', 2, 1.15)]),
      products,
      { skipWalkway: true },
    );
    expect(tucked.issues.map((i) => i.code)).not.toContain('ITEM_OVERLAP');
    // Chair centre inside the table top → warning, still not a block.
    const under = validateScene(
      room,
      scene([item('t', 'dtable', 2, 1.8), item('c', 'chair', 2, 1.5)]),
      products,
      { skipWalkway: true },
    );
    const issue = under.issues.find((i) => i.code === 'ITEM_OVERLAP');
    expect(issue).toMatchObject({ severity: 'WARNING', details: { kind: 'chair-under-table' } });
    expect(under.ok).toBe(true);
  });

  it('warns when a tucked chair hits a corner leg of the table (z8tj1hyzyf)', () => {
    // Table x 1.2..2.8, z 1.35..2.25. A chair centred just outside the left edge, level with the corner leg, clears the top but hits the leg.
    const r = validateScene(
      room,
      scene([item('t', 'dtable', 2, 1.8), item('c', 'chair', 1.15, 1.4)]),
      products,
      { skipWalkway: true },
    );
    const issue = r.issues.find((i) => i.code === 'ITEM_OVERLAP');
    expect(issue).toMatchObject({ severity: 'WARNING', details: { kind: 'chair-table-leg' } });
    expect(r.ok).toBe(true);
  });

  const byChair = (...zones: LocalRect[]) => new Map([['t', { sandalye: zones, tabure: zones, 'bar-taburesi': zones }]]);
  const legIssue = (chairX: number, chairZ: number, tableObstacles: ValidationOptions['tableObstacles'], rotationY = 0) =>
    validateScene(
      room,
      scene([{ ...item('t', 'dtable', 2, 1.8), rotationY }, item('c', 'chair', chairX, chairZ)]),
      products,
      { skipWalkway: true, ...(tableObstacles ? { tableObstacles } : {}) },
    ).issues.find((i) => i.code === 'ITEM_OVERLAP')?.details?.kind;

  it('checks a tucked chair against the table model zones instead of corner legs', () => {
    const pedestal = byChair({ minX: -0.2, minZ: -0.2, maxX: 0.2, maxZ: 0.2 });
    // Level with the (assumed) corner leg: a pedestal table has none there.
    expect(legIssue(1.15, 1.4, pedestal)).toBeUndefined();
    // A stretcher reaching the left edge, hit by the chair standing there.
    expect(legIssue(1.15, 1.8, byChair({ minX: -0.8, minZ: -0.02, maxX: 0.8, maxZ: 0.02 }))).toBe('chair-table-leg');
    // A wide base, hit by a chair whose seat is still outside the top.
    expect(legIssue(2, 1.15, byChair({ minX: -0.5, minZ: -0.5, maxX: 0.5, maxZ: 0.5 }))).toBe('chair-table-leg');
    expect(legIssue(2, 1.15, pedestal)).toBeUndefined();
  });

  it('falls back to the corner legs when the model gave no zone', () => {
    expect(legIssue(1.15, 1.4, byChair())).toBe('chair-table-leg');
  });

  it('takes the zones of the kind of seat that is tucked in', () => {
    const rail = { minX: -0.8, minZ: -0.02, maxX: 0.8, maxZ: 0.02 };
    const highRail = new Map([['t', { sandalye: [{ minX: 0, minZ: 0, maxX: 0.02, maxZ: 0.02 }], tabure: [], 'bar-taburesi': [rail] }]]);
    const seats = new Map(products).set('barstool', { ...products.get('chair')!, productId: 'barstool', categorySlug: 'bar-taburesi' });
    const kind = (seat: string) =>
      validateScene(room, scene([item('t', 'dtable', 2, 1.8), item('c', seat, 1.15, 1.8)]), seats, {
        skipWalkway: true,
        tableObstacles: highRail,
      }).issues.find((i) => i.code === 'ITEM_OVERLAP')?.details?.kind;
    expect(kind('chair')).toBeUndefined();
    expect(kind('barstool')).toBe('chair-table-leg');
  });

  it('turns the table model zones with the table', () => {
    // One foot at the local +x end; turned a quarter turn it points to -z.
    const foot = byChair({ minX: 0.6, minZ: -0.05, maxX: 0.75, maxZ: 0.05 });
    expect(legIssue(2, 0.9, foot, Math.PI / 2)).toBe('chair-table-leg');
    expect(legIssue(2, 2.7, foot, Math.PI / 2)).toBeUndefined();
  });

  it('warns when furniture stands right in front of a door, even when it swings outward', () => {
    const out: RoomDocument = {
      ...room,
      openings: [{ ...room.openings[0]!, swing: 'OUTWARD_LEFT' }, room.openings[1]!],
    };
    // Sofa 0.35 m inside the doorway strip (door x 0.5..1.4, z 0..0.6).
    const r = validateScene(out, scene([item('s1', 'sofa', 1.2, 0.8)]), products, {
      skipWalkway: true,
    });
    const codes = r.issues.map((i) => `${i.code}:${i.severity}`);
    expect(codes).toContain('DOOR_CLEARANCE:WARNING');
    expect(codes).not.toContain('DOOR_SWING:BLOCK');
    // Moved away from the door: clean.
    const clear = validateScene(out, scene([item('s1', 'sofa', 1.2, 2.2)]), products, {
      skipWalkway: true,
    });
    expect(clear.issues).toEqual([]);
  });

  it('warns when a wardrobe wall leaves no 0.60 m path to the window', () => {
    // A 3.9 m wide block across the room at z≈1.5 leaves 5 cm at one side.
    const wide = new Map(products);
    wide.set('wall', { productId: 'wall', width: 3.9, depth: 0.5, height: 2, anchorType: 'FLOOR' });
    const blocked = validateScene(
      room,
      scene([{ ...item('w', 'sofa', 2.05, 1.5), productId: 'wall' }]),
      wide,
    );
    expect(blocked.issues.map((i) => i.code)).toContain('WALKWAY_CLEARANCE');
    expect(blocked.ok).toBe(true); // a warning, not a block

    const narrower = new Map(products);
    narrower.set('wall', {
      productId: 'wall',
      width: 3.2,
      depth: 0.5,
      height: 2,
      anchorType: 'FLOOR',
    });
    // Same block pushed against the left wall leaves an 0.80 m gap on the right.
    const open = validateScene(
      room,
      scene([{ ...item('w', 'sofa', 1.6, 1.5), productId: 'wall' }]),
      narrower,
    );
    expect(open.issues.map((i) => i.code)).not.toContain('WALKWAY_CLEARANCE');
  });

  it('requires SURFACE items to sit on a host and WALL items to be on their wall', () => {
    const floating = validateScene(room, scene([item('l', 'lamp', 2, 1.3)]), products, {
      skipWalkway: true,
    });
    expect(floating.issues[0]).toMatchObject({ code: 'ANCHOR_SURFACE', severity: 'BLOCK' });

    const hosted = validateScene(
      room,
      scene([
        item('t1', 'table', 2, 1.3),
        item('l', 'lamp', 2.2, 1.3, { parentItemId: 't1', position: { x: 2.2, y: 0.45, z: 1.3 } }),
      ]),
      products,
      { skipWalkway: true },
    );
    expect(hosted.issues).toEqual([]);

    // Sconce on wall 0 (z = 0): centre must be depth/2 = 0.05 m into the room.
    const onWall = validateScene(
      room,
      scene([item('sc', 'sconce', 2, 0.05, { wallIndex: 0, position: { x: 2, y: 1.6, z: 0.05 } })]),
      products,
      { skipWalkway: true },
    );
    expect(onWall.issues).toEqual([]);
    const through = validateScene(
      room,
      scene([item('sc', 'sconce', 2, -0.2, { wallIndex: 0, position: { x: 2, y: 1.6, z: -0.2 } })]),
      products,
      { skipWalkway: true },
    );
    expect(through.issues.map((i) => i.code)).toContain('WALL_PENETRATION');
  });

  // Live bug 2026-11-02: a live duvar-aplik (bulk ABO, depth 0.19885903 m) dragged on any wall was
  // stored with x/z rounded to the millimetre, its back face 0.43 mm inside the wall line, and the
  // save was refused with "Part of this item is outside the room".
  it('does not call a wall item outside the room when its back face is a hair inside its own wall', () => {
    const depth = 0.19885903022605572;
    const aplik = new Map(products).set('aplik', {
      productId: 'aplik', width: 0.6095999479293823, depth, height: 0.3, anchorType: 'WALL',
    });
    const mm = (n: number) => Math.round(n * 1000) / 1000;
    for (const wall of wallsOf(room.floorPolygon)) {
      const t = wall.length / 2 + 0.1234567;
      const x = mm(wall.start[0] + wall.dir[0] * t + (wall.inwardNormal[0] * depth) / 2);
      const z = mm(wall.start[1] + wall.dir[1] * t + (wall.inwardNormal[1] * depth) / 2);
      const result = validateScene(
        room,
        scene([item('a', 'aplik', x, z, { anchor: 'WALL', wallIndex: wall.index, position: { x, y: 1.6, z } })]),
        aplik,
        { skipWalkway: true },
      );
      expect(result.issues.map((i) => i.code)).not.toContain('ROOM_BOUNDARY');
      expect(result.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    }

    // Still outside: an end past the wall's end (here 5 cm past x = 4 on wall 0), even a hair into the wall.
    const overhang = validateScene(
      room,
      scene([item('a', 'aplik', 3.75, 0.099, { anchor: 'WALL', wallIndex: 0, position: { x: 3.75, y: 1.6, z: 0.099 } })]),
      aplik,
      { skipWalkway: true },
    );
    expect(overhang.issues).toContainEqual(expect.objectContaining({ code: 'ROOM_BOUNDARY', severity: 'BLOCK' }));
    // Still outside: sunk deeper than the wall tolerance (WALL_PENETRATION owns the sink, the boundary agrees).
    const sunk = validateScene(
      room,
      scene([item('a', 'aplik', 2, 0.03, { anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1.6, z: 0.03 } })]),
      aplik,
      { skipWalkway: true },
    );
    expect(sunk.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['WALL_PENETRATION', 'ROOM_BOUNDARY']));
  });

  describe('wall item flush tolerance (WALL_FLUSH_EPSILON)', () => {
    const depth = 0.19885903022605572;
    const width = 0.6095999479293823;
    const aplik = new Map(products).set('aplik', {
      productId: 'aplik',
      width,
      depth,
      height: 0.3,
      anchorType: 'WALL',
    });
    const mm = (n: number) => Math.round(n * 1000) / 1000;
    const onWall = (r: RoomDocument, wallIndex: number, x: number, z: number) =>
      validateScene(
        r,
        scene([
          item('a', 'aplik', x, z, { anchor: 'WALL', wallIndex, position: { x, y: 1.6, z } }),
        ]),
        aplik,
        { skipWalkway: true },
      );
    const codes = (r: ReturnType<typeof validateScene>) =>
      r.issues.map((i) => `${i.code}:${i.severity}`);

    it('exports a millimetre-scale flush epsilon, far below the wall-penetration tolerance', () => {
      expect(WALL_FLUSH_EPSILON).toBe(0.002);
    });

    it('accepts exact and millimetre-rounded positions on slanted walls', () => {
      const a = Math.PI / 6;
      const rot = ([x, z]: Vec2): Vec2 => [
        x * Math.cos(a) - z * Math.sin(a),
        x * Math.sin(a) + z * Math.cos(a),
      ];
      const slanted: RoomDocument = {
        ...room,
        openings: [],
        floorPolygon: rectangularRoomPolygon(4, 3).map(rot),
      };
      // Several points along each wall, so the rounding lands inside the wall for some of them.
      for (const wall of wallsOf(slanted.floorPolygon))
        for (let t = 0.5; t <= wall.length - 0.5; t += 0.1371) {
          const x = wall.start[0] + wall.dir[0] * t + (wall.inwardNormal[0] * depth) / 2;
          const z = wall.start[1] + wall.dir[1] * t + (wall.inwardNormal[1] * depth) / 2;
          expect(codes(onWall(slanted, wall.index, x, z))).toEqual([]);
          expect(codes(onWall(slanted, wall.index, mm(x), mm(z)))).toEqual([]);
        }
    });

    it('still blocks a 1 cm sink into the own wall (inside the 5 cm penetration tolerance)', () => {
      const result = onWall(room, 0, 2, depth / 2 - 0.01);
      expect(codes(result)).toContain('ROOM_BOUNDARY:BLOCK');
      expect(result.issues.map((i) => i.code)).not.toContain('WALL_PENETRATION');
    });

    // L room: 4 x 2 lower arm plus a 2 x 2 upper arm on the left; reflex corner at (2, 2).
    const lRoom: RoomDocument = {
      ...room,
      openings: [],
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 2],
        [2, 2],
        [2, 4],
        [0, 4],
      ],
    };

    it('still blocks a nearly flush item in an L room whose end passes its wall end into the notch', () => {
      // Wall 1 runs (4,0) -> (4,2); the item reaches z = 2.205, where x > 2 is outside the L.
      const x = mm(4 - depth / 2);
      expect(codes(onWall(lRoom, 1, x, 1.9))).toContain('ROOM_BOUNDARY:BLOCK');
      // Wall 2 runs (4,2) -> (2,2) along the notch; past its reflex end (x < 2) is still the lower arm.
      const z = mm(2 - depth / 2);
      expect(codes(onWall(lRoom, 2, 2.2, z))).not.toContain('ROOM_BOUNDARY:BLOCK');
      // The same item sunk 1 cm into wall 2 is tested as it stands and blocks.
      expect(codes(onWall(lRoom, 2, 3, 2 - depth / 2 + 0.01))).toContain('ROOM_BOUNDARY:BLOCK');
    });
  });

  it('blocks items outside the floor-to-ceiling range, including wall and ceiling products', () => {
    const verticalProducts = new Map(products);
    verticalProducts.set('ceiling-light', {
      productId: 'ceiling-light',
      width: 0.3,
      depth: 0.3,
      height: 0.5,
      anchorType: 'CEILING',
    });
    const belowFloor = item('wall-low', 'sconce', 2, 0.05, {
      wallIndex: 0,
      position: { x: 2, y: -0.01, z: 0.05 },
    });
    const aboveCeiling = item('ceiling-high', 'ceiling-light', 2, 1.5, {
      anchor: 'CEILING',
      position: { x: 2, y: 2.21, z: 1.5 },
    });
    const result = validateScene(room, scene([belowFloor, aboveCeiling]), verticalProducts, {
      skipWalkway: true,
    });
    expect(result.issues.filter((issue) => issue.code === 'VERTICAL_BOUNDARY')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', itemIds: ['wall-low'] }),
      expect.objectContaining({ severity: 'BLOCK', itemIds: ['ceiling-high'] }),
    ]);
    expect(result.ok).toBe(false);

    const onBounds = validateScene(
      room,
      scene([
        { ...belowFloor, position: { ...belowFloor.position, y: 0 } },
        { ...aboveCeiling, position: { ...aboveCeiling.position, y: 2.2 } },
      ]),
      verticalProducts,
      { skipWalkway: true },
    );
    expect(onBounds.issues.map((issue) => issue.code)).not.toContain('VERTICAL_BOUNDARY');
  });

  it('lets a recessed ceiling item sit inside the ceiling slab, no deeper (54-B)', () => {
    const verticalProducts = new Map(products);
    verticalProducts.set('spot', { productId: 'spot', width: 0.1, depth: 0.1, height: 0.06, anchorType: 'CEILING' });
    const spot = item('spot-1', 'spot', 2, 1.5, { anchor: 'CEILING', position: { x: 2, y: 2.7 - 0.06 + 0.04, z: 1.5 } });
    const codes = (recess?: number) => {
      const s = scene([spot]);
      const withRecess = { ...s, lighting: { ...s.lighting, fixtures: recess === undefined ? [] : [{ itemId: 'spot-1', on: true, intensity: 1, recess }] } };
      return validateScene(room, withRecess, verticalProducts, { skipWalkway: true }).issues.map((i) => i.code);
    };
    expect(codes()).toContain('VERTICAL_BOUNDARY');
    expect(codes(0.04)).not.toContain('VERTICAL_BOUNDARY');
    // A recess past the slab's thickness does not excuse it.
    const deep = { ...spot, position: { ...spot.position, y: 2.7 - 0.06 + 0.2 } };
    const s = scene([deep]);
    const issues = validateScene(room, { ...s, lighting: { ...s.lighting, fixtures: [{ itemId: 'spot-1', on: true, intensity: 1, recess: 0.2 }] } }, verticalProducts, { skipWalkway: true });
    expect(issues.issues.map((i) => i.code)).toContain('VERTICAL_BOUNDARY');
  });

  it('blocks a wall item only when it overlaps the opening frame in both width and height', () => {
    // Wall 2 runs from x=4 toward x=0; the window frame spans x=3.8..2.6, z=2.94..3, y=0.9..2.1.
    const wallItem = item('wall', 'sconce', 3.2, 2.95, {
      wallIndex: 2,
      position: { x: 3.2, y: 1.2, z: 2.95 },
    });
    const validate = (placed: typeof wallItem) =>
      validateScene(room, scene([placed]), products, { skipWalkway: true });
    expect(validate(wallItem).issues).toContainEqual(
      expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }),
    );
    // Above the frame (y 2.2..2.5): no vertical overlap.
    expect(
      validate({ ...wallItem, position: { ...wallItem.position, y: 2.2 } }).issues.map(
        (i) => i.code,
      ),
    ).not.toContain('OPENING_FRAME_COLLISION');
    // Same wall, far along it (x 1.9..2.1): no horizontal overlap.
    expect(
      validate({ ...wallItem, position: { ...wallItem.position, x: 2 } }).issues.map((i) => i.code),
    ).not.toContain('OPENING_FRAME_COLLISION');
  });

  // 54-C: curtains hang only from a rail; these task-18 cases are about windows and frames, so
  // they get a rail along the whole of walls 0 and 2.
  const railed = (sceneDoc: SceneDocument): SceneDocument => ({
    ...sceneDoc,
    curtainRails: [0, 2].map((wallIndex) => ({ id: `rail-${wallIndex}`, wallIndex, offset: 0, length: 4, height: 2.5 })),
  });

  it('warns (never blocks) a curtain that is not on a window wall (task 18)', () => {
    // Window on wall 2 spans x 2.6..3.8 (offset 0.2, width 1.2). A 1.6 m wide curtain centred on
    // it (x=3.2) overlaps the window's own span, so no warning.
    const onWindow = item('curtain-on-window', 'curtain', 3.2, 2.94, {
      wallIndex: 2,
      position: { x: 3.2, y: 0, z: 2.94 },
    });
    const onWindowResult = validateScene(room, railed(scene([onWindow])), products, { skipWalkway: true });
    expect(onWindowResult.issues.map((i) => i.code)).not.toContain('CURTAIN_NOT_ON_WINDOW');
    expect(onWindowResult.ok).toBe(true);

    // Same curtain, moved to wall 0 (has a door at x 0.5..1.4, but no window): flagged, but only
    // as a WARNING — the scene is still `ok` (savable).
    const elsewhere = item('curtain-elsewhere', 'curtain', 3, 0.06, {
      wallIndex: 0,
      position: { x: 3, y: 0, z: 0.06 },
    });
    const elsewhereResult = validateScene(room, railed(scene([elsewhere])), products, {
      skipWalkway: true,
    });
    expect(elsewhereResult.issues).toContainEqual(
      expect.objectContaining({ code: 'CURTAIN_NOT_ON_WINDOW', severity: 'WARNING' }),
    );
    expect(elsewhereResult.ok).toBe(true);
  });

  it('exempts a curtain only from the specific window it hangs on, not every window on that wall (Copilot review)', () => {
    // Wall 2 now has two windows: the original at x 2.6..3.8 (offset 0.2, width 1.2), and a second,
    // narrower one at x 1.8..2.4 (offset 1.6, width 0.6) — separated by a 0.2 m gap of blank wall.
    const twoWindowRoom: RoomDocument = {
      ...room,
      openings: [
        ...room.openings,
        {
          id: 'win2',
          wallIndex: 2,
          type: 'WINDOW',
          width: 0.6,
          height: 1.2,
          sillHeight: 0.9,
          offset: 1.6,
          swing: 'NONE',
        },
      ],
    };
    const narrowProducts = new Map(products);
    narrowProducts.set('narrow-curtain', {
      productId: 'narrow-curtain',
      width: 0.6,
      depth: 0.12,
      height: 2.3,
      anchorType: 'WALL',
      categorySlug: 'perde',
    });

    // Hanging on the second (narrower) window only: exempt from its own frame, still `ok`.
    const onSecond = item('curtain-on-second', 'narrow-curtain', 2.1, 2.94, {
      anchor: 'WALL',
      wallIndex: 2,
      position: { x: 2.1, y: 0, z: 2.94 },
    });
    const onSecondResult = validateScene(twoWindowRoom, railed(scene([onSecond])), narrowProducts, {
      skipWalkway: true,
    });
    expect(onSecondResult.issues.map((i) => i.code)).not.toContain('OPENING_FRAME_COLLISION');
    expect(onSecondResult.ok).toBe(true);

    // A regular (non-curtain) item placed over the second window's frame is still blocked exactly
    // as it would be over the first — the exemption never leaks to a different product.
    const sconceOnSecond = item('sconce-on-second', 'sconce', 2.1, 2.95, {
      wallIndex: 2,
      position: { x: 2.1, y: 1.2, z: 2.95 },
    });
    const sconceResult = validateScene(twoWindowRoom, railed(scene([sconceOnSecond])), products, {
      skipWalkway: true,
    });
    expect(sconceResult.issues).toContainEqual(
      expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }),
    );
  });

  describe('AI-07 E6c: a curtain on a rail is checked against the rail standoff', () => {
    const wall = wallsOf(room.floorPolygon)[2]!;
    const window = room.openings.find((o) => o.id === 'win')!;
    const rail = railForWindow(window, wall, room, 'rail-win');
    const along = window.offset + window.width / 2;
    const hung = (productId: string, standoff?: number) => {
      const p = curtainOnRail(rail, wall, along, products.get(productId)?.height ?? 2.3);
      const z = standoff === undefined ? p.z : 3 - standoff; // wall 2 is the line z = 3
      return item(`c-${productId}`, productId, p.x, z, { anchor: 'WALL', wallIndex: 2, position: { x: p.x, y: p.y, z } });
    };
    const codes = (doc: SceneDocument, dims = products) =>
      validateScene(room, doc, dims, { skipWalkway: true }).issues.map((i) => i.code);

    it('a curtain placed by curtainOnRail raises no WALL_ITEM_DETACHED', () => {
      const issues = codes({ ...scene([hung('curtain')]), curtainRails: [rail] });
      expect(issues).not.toContain('WALL_ITEM_DETACHED');
      expect(issues).not.toContain('WALL_PENETRATION');
      expect(issues).not.toContain('CURTAIN_NOT_ON_RAIL');
    });

    it('a curtain on a rail 0.4 m from the wall still warns WALL_ITEM_DETACHED', () => {
      expect(codes({ ...scene([hung('curtain', 0.4)]), curtainRails: [rail] })).toContain('WALL_ITEM_DETACHED');
    });

    it('a curtain whose back would cross the wall raises WALL_PENETRATION', () => {
      const deep = new Map(products);
      deep.set('deep', { ...products.get('curtain')!, productId: 'deep', depth: 0.6 });
      const issues = codes({ ...scene([hung('deep')]), curtainRails: [rail] }, deep);
      expect(CURTAIN_RAIL_STANDOFF - 0.3).toBeLessThan(-0.05);
      expect(issues).toContain('WALL_PENETRATION');
    });

    it('the same curtain without a rail still raises CURTAIN_NOT_ON_RAIL and the old detach rule', () => {
      const issues = codes(scene([hung('curtain')]));
      expect(issues).toContain('CURTAIN_NOT_ON_RAIL');
      expect(issues).toContain('WALL_ITEM_DETACHED');
    });

    it('a non-curtain wall item 0.3 m off the wall still warns', () => {
      const sconce = item('sconce-off', 'sconce', 1, 3 - 0.05 - 0.3, {
        wallIndex: 2,
        position: { x: 1, y: 1.5, z: 3 - 0.05 - 0.3 },
      });
      expect(codes({ ...scene([sconce]), curtainRails: [rail] })).toContain('WALL_ITEM_DETACHED');
    });
  });

  describe('OPENING_FRAME_COLLISION (any anchor type)', () => {
    const collisionProducts = new Map(products);
    collisionProducts.set('shelf', {
      productId: 'shelf',
      width: 0.8,
      depth: 0.35,
      height: 1.8,
      anchorType: 'FLOOR',
    });
    collisionProducts.set('lowbox', {
      productId: 'lowbox',
      width: 0.6,
      depth: 0.3,
      height: 0.5,
      anchorType: 'FLOOR',
    });
    const validate = (placed: SceneDocument['items'][number]) =>
      validateScene(room, railed(scene([placed])), collisionProducts, { skipWalkway: true });

    it('blocks a tall floor item pushed in front of the window', () => {
      const r = validate(item('shelf', 'shelf', 3.2, 2.8));
      expect(r.issues).toContainEqual(
        expect.objectContaining({
          code: 'OPENING_FRAME_COLLISION',
          severity: 'BLOCK',
          itemIds: ['shelf'],
        }),
      );
      expect(r.ok).toBe(false);
    });

    it('does not flag a low item passing under the window sill (0.9 m)', () => {
      const r = validate(item('lowbox', 'lowbox', 3.2, 2.8));
      expect(r.issues.map((i) => i.code)).not.toContain('OPENING_FRAME_COLLISION');
    });

    it('does not flag an item on the same wall but far from the opening', () => {
      const r = validate(item('shelf', 'shelf', 0.5, 2.8));
      expect(r.issues.map((i) => i.code)).not.toContain('OPENING_FRAME_COLLISION');
    });

    it('blocks a floor item pushed against the door frame', () => {
      const r = validate(item('chair', 'chair', 0.9, 0.3));
      expect(r.issues).toContainEqual(
        expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', severity: 'BLOCK' }),
      );
    });
  });

  it('blocks an item crossing the step and checks headroom using the local floor level', () => {
    const raisedRoom: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'step', x: 1.5, z: 1, width: 1, depth: 1, elevation: 0.4 }],
    };
    const stepProducts = new Map(products);
    stepProducts.set('stool', {
      productId: 'stool',
      width: 0.4,
      depth: 0.4,
      height: 0.5,
      anchorType: 'FLOOR',
    });
    stepProducts.set('tall', {
      productId: 'tall',
      width: 0.4,
      depth: 0.4,
      height: 2.4,
      anchorType: 'FLOOR',
    });
    const check = (placed: SceneDocument['items'][number]) =>
      validateScene(raisedRoom, scene([placed]), stepProducts, { skipWalkway: true });
    const straddling = check(
      item('cross', 'stool', 1.5, 1.5, {
        position: { x: 1.5, y: 0.4, z: 1.5 },
      }),
    );
    expect(straddling.issues).toContainEqual(
      expect.objectContaining({ code: 'STEP_STRADDLE', severity: 'BLOCK' }),
    );
    const onPlatform = check(
      item('raised', 'stool', 2, 1.5, {
        position: { x: 2, y: 0.4, z: 1.5 },
      }),
    );
    expect(onPlatform.ok).toBe(true);
    const onBase = check(item('base', 'stool', 0.8, 1.5));
    expect(onBase.ok).toBe(true);
    const tooTall = check(
      item('tall', 'tall', 2, 1.5, {
        position: { x: 2, y: 0.4, z: 1.5 },
      }),
    );
    expect(tooTall.issues).toContainEqual(
      expect.objectContaining({ code: 'VERTICAL_BOUNDARY', severity: 'BLOCK' }),
    );
    const sunk = check(item('sunk', 'stool', 2, 1.5));
    expect(sunk.issues.map((issue) => issue.code)).toContain('VERTICAL_BOUNDARY');
  });

  it('blocks an item under a dropped ceiling area using the local ceiling height (§15)', () => {
    const droppedRoom: RoomDocument = {
      ...room,
      ceilingAreas: [{ id: 'soffit', x: 1.5, z: 1, width: 1, depth: 1, elevation: 0.5 }],
    };
    const droppedProducts = new Map(products);
    droppedProducts.set('tallish', {
      productId: 'tallish',
      width: 0.4,
      depth: 0.4,
      height: 2.3, // fits the flat 2.7 m ceiling, not the 2.2 m local one under the soffit
      anchorType: 'FLOOR',
    });
    const check = (placed: SceneDocument['items'][number]) =>
      validateScene(droppedRoom, scene([placed]), droppedProducts, { skipWalkway: true });
    const underSoffit = check(item('under', 'tallish', 2, 1.5));
    expect(underSoffit.issues).toContainEqual(
      expect.objectContaining({ code: 'VERTICAL_BOUNDARY', severity: 'BLOCK' }),
    );
    const elsewhere = check(item('clear', 'tallish', 0.5, 1.5));
    expect(elsewhere.ok).toBe(true);
    // The same item, in a room with no dropped ceiling area at all, is fine at that same spot.
    const flatCeilingCheck = validateScene(room, scene([item('flat', 'tallish', 2, 1.5)]), droppedProducts, {
      skipWalkway: true,
    });
    expect(flatCeilingCheck.ok).toBe(true);
  });

  it('blocks an item whose footprint only partly straddles a dropped ceiling area, even with its centre clear (Copilot review)', () => {
    const droppedRoom: RoomDocument = {
      ...room,
      ceilingAreas: [{ id: 'soffit', x: 1.5, z: 1, width: 1, depth: 1, elevation: 0.5 }],
    };
    const droppedProducts = new Map(products);
    droppedProducts.set('tallish', {
      productId: 'tallish',
      width: 1,
      depth: 1,
      height: 2.3, // fits the flat 2.7 m ceiling, not the 2.2 m local one under the soffit
      anchorType: 'FLOOR',
    });
    // Centred at x=1.2 — outside the soffit (starts at x=1.5) — but 1 m wide, so its footprint
    // spans x 0.7..1.7 and its near corners (x=1.7) reach 0.2 m into the soffit's z 1..2 band.
    const straddling = validateScene(
      droppedRoom,
      scene([item('straddling', 'tallish', 1.2, 1.5)]),
      droppedProducts,
      { skipWalkway: true },
    );
    expect(straddling.issues).toContainEqual(
      expect.objectContaining({ code: 'VERTICAL_BOUNDARY', severity: 'BLOCK' }),
    );
  });

  it('keeps the raised step traversable in the existing 2D walkway and clearance checks', () => {
    const raisedRoom: RoomDocument = {
      ...room,
      raisedAreas: [{ id: 'step', x: 2.8, z: 0.5, width: 0.5, depth: 0.5, elevation: 0.4 }],
    };
    const layout = scene([item('sofa', 'sofa', 1.2, 2.4)]);
    const base = validateScene(room, layout, products);
    const raised = validateScene(raisedRoom, layout, products);
    expect(raised.issues).toEqual(base.issues);
    expect(raised.clearances).toEqual(base.clearances);
  });

  it('validates a wall item using the wall angle, even when its stored rotation differs', () => {
    const wallProducts = new Map(products);
    wallProducts.set('wide-sconce', {
      productId: 'wide-sconce',
      width: 0.8,
      depth: 0.1,
      height: 0.3,
      anchorType: 'WALL',
    });
    // Wall 1 is x = 4; local width runs along the wall, not across its boundary.
    const sconce = item('sc', 'wide-sconce', 3.94, 1.5, {
      anchor: 'WALL',
      wallIndex: 1,
      rotationY: 0,
    });
    const result = validateScene(room, scene([sconce]), wallProducts, { skipWalkway: true });
    expect(result.issues).toEqual([]);
    expect(result.clearances[0]?.walls[1]).toBeCloseTo(0.01);
  });

  it('blocks unknown products and warns on overlap with captured furniture', () => {
    const withCaptured: RoomDocument = {
      ...room,
      capturedObjects: [
        {
          id: 'bed',
          category: 'bed',
          width: 1.6,
          depth: 2,
          height: 0.5,
          position: { x: 1, y: 0, z: 2 },
          rotationY: 0,
          visible: true,
          userCorrected: false,
        },
      ],
    };
    const r = validateScene(
      withCaptured,
      scene([item('s1', 'sofa', 1.2, 1.8), item('x', 'ghost', 3, 2)]),
      products,
      { skipWalkway: true },
    );
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain('CAPTURED_OVERLAP');
    expect(codes).toContain('UNKNOWN_PRODUCT');
  });
});

describe('cost summary (FR-DSN-16)', () => {
  it('sums per vendor with variant deltas and excludes missing products', () => {
    const priced = new Map([
      [
        'sofa',
        {
          productId: 'sofa',
          name: 'Kanepe',
          price: 10000,
          currency: 'TRY',
          vendor: { id: 'v1', slug: 'v1', companyName: 'V1' },
          variants: [{ id: 'red', name: 'Kırmızı', priceDelta: 500.5 }],
        },
      ],
      [
        'table',
        {
          productId: 'table',
          name: 'Sehpa',
          price: 2000,
          currency: 'TRY',
          vendor: { id: 'v2', slug: 'v2', companyName: 'V2' },
          variants: [],
        },
      ],
    ]);
    const s = summarizeCost(
      scene([
        item('a', 'sofa', 1, 1, { variantId: 'red' }),
        item('b', 'table', 2, 2),
        item('c', 'table', 3, 2),
        item('d', 'ghost', 0, 0),
      ]),
      priced,
    );
    expect(s.total).toBe(14500.5);
    expect(s.vendors.map((v) => [v.companyName, v.subtotal])).toEqual([
      ['V1', 10500.5],
      ['V2', 4000],
    ]);
    expect(s.lines[0]!.variantName).toBe('Kırmızı');
    expect(s.unpriced).toEqual(['d']);
    expect(s.itemCount).toBe(3);
  });
});

describe('captured floor obstacles', () => {
  const box = (category: string, y: number, anchor?: RoomDocument['capturedObjects'][number]['anchor']) => ({
    id: 'captured', category, width: 4, depth: 0.6, height: 0.5, position: { x: 2, y, z: 1.5 }, rotationY: 0, visible: true, userCorrected: false, ...(anchor ? { anchor } : {}),
  });
  it.each([
    ['textiles.rug', 0, 'FLOOR', false], ['textiles.rug.future', 0, 'FLOOR', false],
    ['electronics.television', 0.5, 'WALL', false], ['lighting.ceiling', 2, 'CEILING', false],
    ['decor.vase', 0.5, 'SURFACE', false], ['seating.sofa', 1, 'FLOOR', false],
    ['seating.sofa', 0, 'FLOOR', true], ['storage', 0, undefined, true],
    ['television', 0.5, undefined, false], ['sink', 0, undefined, true], ['stove', 0, undefined, true],
    ['storage.tv_unit', 0, undefined, true], ['storage', 1.2, undefined, false],
    ['decor.vase', 0.15, 'SURFACE', true], ['decor.vase', 0.15001, 'SURFACE', false],
    ['seating.sofa', 0.99999, 'FLOOR', true],
    ['storage', 0.5, undefined, true], ['storage.wall_shelf', 0.5, undefined, false],
    ['storage.wall_shelf', 0.15, undefined, true], ['storage.wall_shelf', 0.15001, undefined, false],
  ] as const)('%s at %s follows the same overlap, clearance and walkway predicate', (category, y, anchor, obstacle) => {
    const captured = box(category, y, anchor);
    expect(isCapturedFloorObstacle({ ...captured, anchor: 'FLOOR', height: 0.03 })).toBe(false);
    expect(isCapturedFloorObstacle(captured)).toBe(obstacle);
    expect(isCapturedFloorObstacle({ ...captured, visible: false })).toBe(false);
    const nextRoom = { ...room, capturedObjects: [captured] };
    const result = validateScene(nextRoom, scene([item('table', 'table', 2, 1.5)]), products);
    expect(result.issues.some((issue) => issue.code === 'CAPTURED_OVERLAP')).toBe(obstacle);
    expect(result.clearances[0]!.neighbours.some((neighbour) => neighbour.id === captured.id)).toBe(obstacle);
    const empty = validateScene(nextRoom, scene([]), products);
    const base = validateScene(room, scene([]), products);
    if (!obstacle) expect(empty).toEqual(base);
    else expect(empty.issues.some((issue) => issue.code === 'WALKWAY_CLEARANCE')).toBe(true);
  });
});

describe('effective anchors (CV2-07a)', () => {
  const tv: ProductDims = {
    productId: 'tv',
    width: 1.2,
    depth: 0.08,
    height: 0.7,
    anchorType: 'FLOOR',
    allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
    categorySlug: 'televizyon',
  };
  const tvProducts = new Map(products).set('tv', tv);
  const onWall = item('tv1', 'tv', 2.6, 0.04, {
    anchor: 'WALL',
    wallIndex: 0,
    position: { x: 2.6, y: 1, z: 0.04 },
  });
  const onCeiling = item('tv1', 'tv', 2, 1.5, {
    anchor: 'CEILING',
    position: { x: 2, y: 2, z: 1.5 },
  });
  const codes = (r: ReturnType<typeof validateScene>) => r.issues.map((i) => i.code);

  it('admits any anchor of the effective set', () => {
    expect(validateScene(room, scene([onWall]), tvProducts, { skipWalkway: true }).issues).toEqual(
      [],
    );
    const onFloor = item('tv1', 'tv', 2, 1.5);
    expect(validateScene(room, scene([onFloor]), tvProducts, { skipWalkway: true }).issues).toEqual(
      [],
    );
  });

  it('blocks an anchor outside the effective set with the existing ANCHOR_SURFACE code', () => {
    const r = validateScene(room, scene([onCeiling]), tvProducts, { skipWalkway: true });
    expect(r.ok).toBe(false);
    expect(r.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: ['tv1'] }),
    );
  });

  it('keeps old callers on the product anchor when allowedAnchors is missing', () => {
    const legacy = new Map(products).set('tv', { ...tv, allowedAnchors: undefined });
    const r = validateScene(room, scene([onWall]), legacy, { skipWalkway: true });
    expect(codes(r)).toContain('ANCHOR_SURFACE');
  });

  it('only warns for an unchanged (itemId, productId, anchor) after the rule was narrowed', () => {
    const narrowed = new Map(products).set('tv', { ...tv, allowedAnchors: ['FLOOR'] });
    const previousAnchors = previousAnchorsOf(scene([onWall]));
    const r = validateScene(room, scene([onWall]), narrowed, { skipWalkway: true, previousAnchors });
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'ANCHOR_NO_LONGER_ALLOWED',
        severity: 'WARNING',
        itemIds: ['tv1'],
      }),
    ]);
  });

  it('only grandfathers the first occurrence of a duplicated saved item id', () => {
    const narrowed = new Map(products).set('tv', { ...tv, allowedAnchors: ['FLOOR'] });
    const r = validateScene(room, scene([onWall, { ...onWall }]), narrowed, {
      skipWalkway: true,
      previousAnchors: previousAnchorsOf(scene([onWall])),
    });
    expect(r.ok).toBe(false);
    expect(r.issues.filter((issue) => issue.code === 'ANCHOR_NO_LONGER_ALLOWED')).toEqual([
      expect.objectContaining({ severity: 'WARNING', itemIds: ['tv1'] }),
    ]);
    expect(r.issues.filter((issue) => issue.code === 'ANCHOR_SURFACE')).toEqual([
      expect.objectContaining({ severity: 'BLOCK', itemIds: ['tv1'] }),
    ]);
  });

  it('blocks when the anchor, product or item differs from the stored one', () => {
    const narrowed = new Map(products)
      .set('tv', { ...tv, allowedAnchors: ['FLOOR'] })
      .set('tv2', { ...tv, productId: 'tv2', allowedAnchors: ['FLOOR'] });
    const stored = scene([{ ...onWall, anchor: 'FLOOR' }]);
    const blocked = (s: SceneDocument) =>
      validateScene(room, s, narrowed, {
        skipWalkway: true,
        previousAnchors: previousAnchorsOf(stored),
      });
    // Re-anchored from the stored FLOOR to WALL.
    expect(blocked(scene([onWall])).ok).toBe(false);
    // Same anchor, other product (replaced).
    const replacedFrom = scene([onWall]);
    const replaced = validateScene(room, scene([{ ...onWall, productId: 'tv2' }]), narrowed, {
      skipWalkway: true,
      previousAnchors: previousAnchorsOf(replacedFrom),
    });
    expect(codes(replaced)).toContain('ANCHOR_SURFACE');
    // A new item.
    const added = validateScene(room, scene([{ ...onWall, id: 'tv-new' }]), narrowed, {
      skipWalkway: true,
      previousAnchors: previousAnchorsOf(replacedFrom),
    });
    expect(added.ok).toBe(false);
  });

  it('treats a FLOOR rug as a rug only on the floor (rug rule follows the item anchor)', () => {
    const rugDims = products.get('rug')!;
    expect(productKind(rugDims)).toBe('rug');
    expect(productKind(rugDims, 'FLOOR')).toBe('rug');
    expect(productKind(rugDims, 'WALL')).not.toBe('rug');
  });
});

// ───────────────────────────── MOD-1a modular compositions ─────────────────────────────

describe('MOD-1a validateScene: COMPOSITION_* codes', () => {
  const big: RoomDocument = { ...room, floorPolygon: rectangularRoomPolygon(10, 10), openings: [] };
  const dims = bagleyProducts();
  const straight = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']));
  const valid = sceneOf(membersOf(straight, bagley), [straight]);
  const catalog = catalogOf({ 1: bagley });
  const run = (scene: SceneDocument, opts: { catalog?: ModularCatalog | null; stored?: SceneDocument; products?: Map<string, ProductDims> } = {}) => {
    const modular = opts.catalog === null ? undefined : (opts.catalog ?? catalog);
    const previousModular = opts.stored ? modularBaselineOf(opts.stored, modular ?? null, { room: big }) : undefined;
    return validateScene(big, scene, opts.products ?? dims, { skipWalkway: true, modular, previousModular });
  };
  const codesOf = (result: ReturnType<typeof validateScene>) =>
    result.issues.filter((i) => i.code.startsWith('COMPOSITION_') || i.code === 'ITEM_OVERLAP').map((i) => `${i.code}:${i.severity}`);
  /** New (no stored scene) and unchanged (the same scene stored) severities of one scene. */
  const both = (scene: SceneDocument, opts: Parameters<typeof run>[1] = {}) => ({
    fresh: codesOf(run(scene, opts)),
    unchanged: codesOf(run(scene, { ...opts, stored: scene })),
  });
  const withItems = (s: SceneDocument, map: (item: PlacedItem) => PlacedItem) => ({ ...s, items: s.items.map(map) });

  it('a laid-out composition has no issue', () => {
    expect(codesOf(run(valid))).toEqual([]);
    expect(run(valid).ok).toBe(true);
  });

  it('structural codes BLOCK whether new or unchanged', () => {
    const unknown = sceneOf([...valid.items, { ...valid.items[0]!, id: 'loose', position: { x: 8, y: 0, z: 8 }, compositionId: 'ghost' }], [straight]);
    expect(both(unknown)).toEqual({ fresh: ['COMPOSITION_UNKNOWN:BLOCK'], unchanged: ['COMPOSITION_UNKNOWN:BLOCK'] });
    const duplicate = sceneOf(valid.items, [straight, straight]);
    expect(both(duplicate).unchanged).toContain('COMPOSITION_DUPLICATE_ID:BLOCK');
    const missing = sceneOf(valid.items.slice(0, 2), [straight]);
    expect(both(missing)).toMatchObject({ fresh: expect.arrayContaining(['COMPOSITION_MEMBER_MISMATCH:BLOCK']), unchanged: expect.arrayContaining(['COMPOSITION_MEMBER_MISMATCH:BLOCK']) });
    const cv3 = withItems(valid, (i) => (i.id === 'm1' ? { ...i, runOffset: 0.5 } : i));
    expect(both(cv3).unchanged).toContain('COMPOSITION_MEMBER_INVALID:BLOCK');
    const wall = withItems(valid, (i) => (i.id === 'm1' ? { ...i, anchor: 'WALL' as const } : i));
    expect(codesOf(run(wall))).toContain('COMPOSITION_MEMBER_INVALID:BLOCK');
    const chain = { ...straight, anchorItemId: 'ghost' };
    expect(both(sceneOf(valid.items, [chain]))).toEqual({ fresh: ['COMPOSITION_INVALID:BLOCK'], unchanged: ['COMPOSITION_INVALID:BLOCK'] });
    const polarity = { ...straight, modules: straight.modules.map((m) => (m.itemId === 'm2' ? { ...m, attach: { toItemId: 'm1', toConnector: 'l', connector: 'l' } } : m)) };
    const invalid = run(sceneOf(valid.items, [polarity])).issues.find((i) => i.code === 'COMPOSITION_INVALID');
    expect(invalid).toMatchObject({ severity: 'BLOCK', details: { compositionId: 'c1', reasons: 'chain,polarity' } });
    const finish = { ...straight, finishKey: 'velvet' };
    expect(run(sceneOf(valid.items, [finish])).issues.find((i) => i.code === 'COMPOSITION_INVALID')?.details?.reasons).toBe('finish');
  });

  it('no catalogue entry: SYSTEM_UNKNOWN BLOCK when new, WARNING when unchanged; no modular option: structural only', () => {
    expect(both(valid, { catalog: new Map() })).toEqual({ fresh: ['COMPOSITION_SYSTEM_UNKNOWN:BLOCK'], unchanged: ['COMPOSITION_SYSTEM_UNKNOWN:WARNING'] });
    expect(codesOf(run(valid, { catalog: null }))).toEqual([]);
    // The baseline's catalogue is used when none is given.
    const result = validateScene(big, valid, dims, { skipWalkway: true, previousModular: modularBaselineOf(valid, new Map()) });
    expect(codesOf(result)).toEqual(['COMPOSITION_SYSTEM_UNKNOWN:WARNING']);
  });

  it('SYSTEM_UNAVAILABLE, FINISH_MISMATCH and MEMBER_MISSING: BLOCK when new, WARNING when unchanged', () => {
    expect(both(valid, { catalog: catalogOf({ 1: bagley }, { status: 'HIDDEN' }) })).toEqual({
      fresh: ['COMPOSITION_SYSTEM_UNAVAILABLE:BLOCK'], unchanged: ['COMPOSITION_SYSTEM_UNAVAILABLE:WARNING'],
    });
    const drifted = withItems(valid, (i) => (i.id === 'm0' ? { ...i, productId: productOf('laf-loveseat', 'linen') } : i));
    expect(both(drifted)).toEqual({ fresh: ['COMPOSITION_FINISH_MISMATCH:BLOCK'], unchanged: ['COMPOSITION_FINISH_MISMATCH:WARNING'] });
    // MEMBER_MISSING reads the explicit visible-product set, never the dims map.
    const visibleProductIds = new Set([...dims.keys()].filter((id) => id !== productOf('armless-chair', 'dove')));
    const issue = (scene: SceneDocument, stored?: SceneDocument) => {
      const baseline = stored ? modularBaselineOf(stored, catalog, { visibleProductIds }) : undefined;
      return compositionIssues(scene, catalog, baseline, { visibleProductIds }).map((i) => `${i.code}:${i.severity}`);
    };
    expect(issue(valid)).toEqual(['COMPOSITION_MEMBER_MISSING:BLOCK']);
    expect(issue(valid, valid)).toEqual(['COMPOSITION_MEMBER_MISSING:WARNING']);
    expect(compositionIssues(valid, catalog)).toEqual([]);
    const viaScene = validateScene(big, valid, dims, { skipWalkway: true, modular: catalog, visibleProductIds });
    expect(codesOf(viaScene)).toEqual(['COMPOSITION_MEMBER_MISSING:BLOCK']);
    expect(codesOf(run(valid))).toEqual([]);
  });

  it('review M1: without a checkable layout, SYSTEM_UNKNOWN warns only while identity and transforms are unchanged', () => {
    const unknown = new Map() as ModularCatalog;
    const memberMoved = withItems(valid, (i) => (i.id === 'm2' ? { ...i, position: { ...i.position, x: i.position.x + 2 } } : i));
    const groupMoved = {
      ...withItems(valid, (i) => ({ ...i, position: { ...i.position, x: i.position.x + 1 } })),
      compositions: [{ ...straight, position: { x: straight.position.x + 1, z: straight.position.z } }],
    };
    expect(codesOf(run(valid, { catalog: unknown, stored: valid }))).toEqual(['COMPOSITION_SYSTEM_UNKNOWN:WARNING']);
    expect(codesOf(run(memberMoved, { catalog: unknown, stored: valid }))).toEqual(['COMPOSITION_SYSTEM_UNKNOWN:BLOCK']);
    expect(codesOf(run(groupMoved, { catalog: unknown, stored: valid }))).toEqual(['COMPOSITION_SYSTEM_UNKNOWN:BLOCK']);
    // The pinned revision is not loaded (`reason: 'revision'`): same rule.
    const noRevision = catalogOf({ 2: bagley }, { currentRev: 2 });
    const pinned = run(valid, { catalog: noRevision, stored: valid }).issues.find((i) => i.code === 'COMPOSITION_SYSTEM_UNKNOWN');
    expect(pinned).toMatchObject({ severity: 'WARNING', details: { reason: 'revision' } });
    expect(codesOf(run(valid, { catalog: noRevision }))).toEqual(['COMPOSITION_REVISION_STALE:BLOCK', 'COMPOSITION_SYSTEM_UNKNOWN:BLOCK']);
    expect(codesOf(run(memberMoved, { catalog: noRevision, stored: valid }))).toEqual([
      'COMPOSITION_REVISION_RETIRED:WARNING', 'COMPOSITION_SYSTEM_UNKNOWN:BLOCK',
    ]);
  });

  it('a REVISION_STALE baseline reads REVISION_RETIRED when unchanged', () => {
    const stale = catalogOf({ 1: bagley, 2: bagley }, { currentRev: 2 });
    expect(both(valid, { catalog: stale })).toEqual({ fresh: ['COMPOSITION_REVISION_STALE:BLOCK'], unchanged: ['COMPOSITION_REVISION_RETIRED:WARNING'] });
    // A changed composition on the stale revision is refused again.
    const swapped = { ...straight, modules: straight.modules.map((m) => (m.itemId === 'm0' ? { ...m, finishKey: 'linen' } : m)) };
    const changed = sceneOf(withItems(valid, (i) => (i.id === 'm0' ? { ...i, productId: productOf('laf-loveseat', 'linen') } : i)).items, [swapped]);
    expect(codesOf(run(changed, { catalog: stale, stored: valid }))).toEqual(['COMPOSITION_REVISION_STALE:BLOCK']);
    // MOD-1b review LOW-1: only an ACTIVE system names its current revision.
    const detail = (status: 'ACTIVE' | 'HIDDEN') =>
      run(valid, { catalog: catalogOf({ 1: bagley, 2: bagley }, { currentRev: 2, status }) }).issues.find((i) => i.code === 'COMPOSITION_REVISION_STALE')?.details;
    expect(detail('ACTIVE')).toEqual({ compositionId: 'c1', currentRev: 2 });
    expect(detail('HIDDEN')).toEqual({ compositionId: 'c1' });
  });

  it('LAYOUT_MISMATCH and SELF_OVERLAP are transform-aware', () => {
    const apart = withItems(valid, (i) => (i.id === 'm2' ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i));
    expect(both(apart)).toEqual({ fresh: ['COMPOSITION_LAYOUT_MISMATCH:BLOCK'], unchanged: ['COMPOSITION_LAYOUT_MISMATCH:WARNING'] });
    // Moving the group of a stored mismatched composition re-blocks it; the flag rule still sees no change.
    const shifted = {
      ...withItems(apart, (i) => ({ ...i, position: { ...i.position, x: i.position.x + 1 } })),
      compositions: [{ ...straight, position: { x: straight.position.x + 1, z: straight.position.z } }],
    };
    expect(codesOf(run(shifted, { stored: apart }))).toEqual(['COMPOSITION_LAYOUT_MISMATCH:BLOCK']);
    expect(changedCompositions(apart, shifted)).toEqual([]);
    // Moving a valid group as a whole keeps the layout: no issue.
    const moved = {
      ...withItems(valid, (i) => ({ ...i, position: { ...i.position, x: i.position.x + 1 } })),
      compositions: [{ ...straight, position: { x: straight.position.x + 1, z: straight.position.z } }],
    };
    expect(codesOf(run(moved, { stored: valid }))).toEqual([]);
    expect(changedCompositions(valid, moved)).toEqual([]);
    // Two modules whose connectors are nudged 10 cm in overlap by 20 cm.
    const chair = bagley.modules.find((m) => m.key === 'armless-chair')!;
    const nudged = revisionOf([...bagley.modules, { ...chair, key: 'nudged', connectors: chair.connectors.map((c) => ({ ...c, x: c.x - Math.sign(c.x) * 0.1 })) }]);
    const mapping = new Map([...bagleyMapping, [modularMappingKey('nudged', 'dove'), { productId: productOf('armless-chair', 'dove'), variantId: null }]]);
    const overlapping = compositionOf(straightModules(['laf-loveseat', 'nudged', 'nudged', 'raf-loveseat']));
    const scene = sceneOf(membersOf(overlapping, nudged, mapping), [overlapping]);
    const overlapCatalog = catalogOf({ 1: nudged }, { mapping });
    expect(both(scene, { catalog: overlapCatalog })).toEqual({ fresh: ['COMPOSITION_SELF_OVERLAP:BLOCK'], unchanged: ['COMPOSITION_SELF_OVERLAP:WARNING'] });
  });

  it('OPEN_END follows rules.openEnd when new and warns when unchanged; UNEVEN_FLOOR warns', () => {
    const lone = compositionOf(straightModules(['armless-chair']));
    const open = sceneOf(membersOf(lone, bagley), [lone]);
    expect(both(open)).toEqual({ fresh: ['COMPOSITION_OPEN_END:WARNING'], unchanged: ['COMPOSITION_OPEN_END:WARNING'] });
    const strict = catalogOf({ 1: { ...bagley, rules: { maxModules: 8, openEnd: 'BLOCK' } } });
    expect(both(open, { catalog: strict })).toEqual({ fresh: ['COMPOSITION_OPEN_END:BLOCK'], unchanged: ['COMPOSITION_OPEN_END:WARNING'] });
    // MOD-7 7c: a console ending a run is a side table, not an open end — even on a BLOCK system.
    const withTable = { ...bagley, modules: [...bagley.modules, moduleDef('table', 'CONSOLE', 0.4, 0.93, 'bagley')], rules: { maxModules: 8, openEnd: 'BLOCK' as const } };
    const tableMapping = new Map([...bagleyMapping, [modularMappingKey('table', 'dove'), { productId: productOf('table', 'dove'), variantId: null }]]);
    const sideTable = compositionOf(straightModules(['laf-loveseat', 'table']));
    const tableProducts = new Map([...dims, [productOf('table', 'dove'), { productId: productOf('table', 'dove'), width: 0.4, depth: 0.93, height: 0.47, anchorType: 'FLOOR' as const }]]);
    const tableCatalog = catalogOf({ 1: withTable }, { mapping: tableMapping });
    expect(codesOf(run(sceneOf(membersOf(sideTable, withTable, tableMapping), [sideTable]), { catalog: tableCatalog, products: tableProducts }))).toEqual([]);
    // MOD-7 7a-1: an armless series (openEnd ALLOW) raises no open-end issue at all, new or unchanged.
    const armless = catalogOf({ 1: { ...bagley, rules: { maxModules: 8, openEnd: 'ALLOW' } } });
    expect(both(open, { catalog: armless })).toEqual({ fresh: [], unchanged: [] });
    const stepped: RoomDocument = { ...big, raisedAreas: [{ id: 'step', x: 0, z: 0, width: 4, depth: 10, elevation: 0.1 }] };
    const result = validateScene(stepped, valid, dims, { skipWalkway: true, modular: catalog });
    expect(result.issues.filter((i) => i.code.startsWith('COMPOSITION_')).map((i) => `${i.code}:${i.severity}`)).toEqual(['COMPOSITION_UNEVEN_FLOOR:WARNING']);
  });

  it('a redundant override is not a change', () => {
    const redundant = { ...valid, compositions: [{ ...straight, modules: straight.modules.map((m) => ({ ...m, finishKey: 'dove' })) }] };
    expect(changedCompositions(valid, redundant)).toEqual([]);
    expect(codesOf(run(redundant, { stored: valid }))).toEqual([]);
    expect(changedCompositions(valid, { ...valid, compositions: [{ ...straight, systemRev: 2 }] })).toEqual(['c1']);
    expect(changedCompositions(sceneOf([]), valid)).toEqual(['c1']);
    expect(changedCompositions(valid, sceneOf([]))).toEqual([]);
  });

  it('ITEM_OVERLAP is skipped within one cleanly laid-out composition only', () => {
    // Products 6 cm wider than the frozen footprints: neighbours overlap as plain items.
    const wide = bagleyProducts(0.06);
    expect(codesOf(run(valid, { products: wide }))).toEqual([]);
    expect(codesOf(run(valid, { products: wide, catalog: null }))).toEqual(['ITEM_OVERLAP:WARNING', 'ITEM_OVERLAP:WARNING']);
    expect(codesOf(run(valid, { products: wide, catalog: new Map() }))).toEqual(['ITEM_OVERLAP:WARNING', 'ITEM_OVERLAP:WARNING', 'COMPOSITION_SYSTEM_UNKNOWN:BLOCK']);
    // A mismatched layout loses the exemption.
    const nudged = withItems(valid, (i) => (i.id === 'm2' ? { ...i, position: { ...i.position, x: i.position.x - 0.002 } } : i));
    expect(codesOf(run(nudged, { products: wide }))).toEqual(['ITEM_OVERLAP:WARNING', 'ITEM_OVERLAP:WARNING', 'COMPOSITION_LAYOUT_MISMATCH:BLOCK']);
    // A loose item overlapping a member still warns.
    const intruder = sceneOf([...valid.items, { ...valid.items[1]!, id: 'loose', compositionId: undefined }], [straight]);
    expect(codesOf(run(intruder)).filter((c) => c.startsWith('ITEM_OVERLAP'))).toHaveLength(1);
  });
});
