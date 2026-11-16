import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import {
  KitchenRunSchema,
  parseRoomDocument,
  parseSceneDocument,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import {
  countedPlacements,
  MATCH_PLACEMENT_CAP,
  MATCH_GUESTS_PER_HOST,
  DEFAULT_SPOT_DIMS,
  DEFAULT_SPOT_HARD_MAX,
  DEFAULT_SPOT_PRODUCT_ID,
  defaultLumenOf,
  defaultSpotCap,
  defaultSpotItemId,
  defaultSpotLayout,
  defaultSpotTarget,
  estimateDaylight,
  lumenScale,
  SPOT_LUMEN_BY_PRODUCT_ID,
  estimateIlluminance,
  estimateRoomIlluminance,
  EXTERNAL_DAYLIGHT_LUX,
  externalIlluminance,
  FIXTURE_LUMEN_BY_TYPE,
  FIXTURE_LUMEN_FALLBACK,
  fixtureOn,
  isDefaultSpot,
  LOW_LIGHT_LUX,
  type DefaultSpotLayout,
} from './defaultSpots';
import { distancePointToSegment } from './geometry';
import { lightBudget, litIdsOf, resolveFixtureLights, type FixtureDims } from './lighting';
import { pointInPolygon } from './polygon';
import { structureCorners } from './structures';
import { validateScene, type ProductDims } from './validation';

const roomOf = (floorPolygon: Vec2[], extra: Partial<RoomDocument> = {}): RoomDocument =>
  parseRoomDocument({
    schemaVersion: 1,
    source: 'TEMPLATE',
    originClass: 'C',
    floorPolygon,
    ceilingHeight: 2.7,
    ...extra,
  });
const rect = (w: number, d: number, extra: Partial<RoomDocument> = {}) =>
  roomOf(
    [
      [0, 0],
      [w, 0],
      [w, d],
      [0, d],
    ],
    extra,
  );
const L_SHAPE: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 6],
  [0, 6],
];

const spotProduct: FixtureDims = {
  productId: DEFAULT_SPOT_PRODUCT_ID,
  fixtureType: 'SPOT',
  ...DEFAULT_SPOT_DIMS,
  anchorType: 'CEILING',
};
const spotDims: ProductDims = {
  productId: DEFAULT_SPOT_PRODUCT_ID,
  ...DEFAULT_SPOT_DIMS,
  anchorType: 'CEILING',
  categorySlug: 'spot',
};

/** The scene `addDefaultSpots` builds from a layout (flush under the local ceiling, listed, switch on). */
function sceneOf(
  room: RoomDocument,
  layout: DefaultSpotLayout,
  prefix = '0192f0a1-7c3e-7000-8000-00000000abcd',
): SceneDocument {
  const items = layout.points.map(([x, z], i) => ({
    id: defaultSpotItemId(prefix, i),
    productId: DEFAULT_SPOT_PRODUCT_ID,
    assetVersion: 1,
    position: { x, y: ceilingElevationAt(room, x, z) - DEFAULT_SPOT_DIMS.height, z },
    rotationY: 0,
    anchor: 'CEILING' as const,
  }));
  return parseSceneDocument({
    schemaVersion: 1,
    roomId: 'room',
    items,
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      fixtures: items.map((item) => ({ itemId: item.id, on: true, colorTemp: 3000 })),
      defaultSpotIds: items.map((item) => item.id),
      defaultSpotsOn: true,
    },
  });
}
const lightsOf = (room: RoomDocument, scene: SceneDocument) =>
  resolveFixtureLights({
    room,
    scene,
    fixtures: new Map([[DEFAULT_SPOT_PRODUCT_ID, spotProduct]]),
    budget: lightBudget('desktop'),
  });
const distinct = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const pitches = (values: number[]) => {
  const sorted = distinct(values);
  return distinct(sorted.slice(1).map((v, i) => Math.round((v - sorted[i]!) * 100) / 100));
};
const wallDistance = (point: Vec2, polygon: readonly Vec2[]) =>
  Math.min(
    ...polygon.map((a, i) => distancePointToSegment(point, a, polygon[(i + 1) % polygon.length]!)),
  );

describe('defaultSpotLayout with a scanned lamp (M9-1c2-c)', () => {
  it.each([[2, 3], [3, 3], [4, 4], [4, 5], [5, 6], [8, 10]])('is unchanged by a scanned chandelier in a %s x %s room', (w, d) => {
    const lamp = {
      id: 'c', category: 'lighting.chandelier', width: 0.6, depth: 0.6, height: 0.6,
      position: { x: w / 2, y: 1.9, z: d / 2 }, rotationY: 0, visible: true, userCorrected: false,
    };
    expect(defaultSpotLayout(rect(w, d, { capturedObjects: [lamp] }))).toEqual(defaultSpotLayout(rect(w, d)));
  });
});

describe('defaultSpotLayout (CV2-16c2 §2.1)', () => {
  // The spec's worked examples, pinned. 5×6 differs from the spec table's 0.6 m grid (1.2/1.27, not all lit after the greedy
  // merge): the 0.4 m grid (1.3/1.4) with the same 20 spots is all lit, and all-lit wins (§2.1 step 5).
  const table: {
    w: number;
    d: number;
    target: number;
    count: number;
    lux: number;
    xs: number[];
    zs: number[];
    allLit: boolean;
  }[] = [
    { w: 1.5, d: 1.5, target: 2, count: 1, lux: 178, xs: [], zs: [], allLit: true },
    { w: 2, d: 2, target: 2, count: 2, lux: 200, xs: [], zs: [1.2], allLit: true },
    { w: 3, d: 4, target: 6, count: 6, lux: 200, xs: [1.8], zs: [1.4], allLit: true },
    { w: 4, d: 5, target: 10, count: 12, lux: 240, xs: [1.4], zs: [1.27], allLit: true },
    { w: 5, d: 6, target: 15, count: 20, lux: 267, xs: [1.4], zs: [1.3], allLit: true },
    { w: 8, d: 8, target: 32, count: 36, lux: 225, xs: [1.36], zs: [1.36], allLit: false },
  ];
  it.each(table)(
    '$w×$d room: $count spots ≈$lux lx',
    ({ w, d, target, count, lux, xs, zs, allLit }) => {
      const layout = defaultSpotLayout(rect(w, d));
      expect(layout.target).toBe(target);
      expect(layout.points).toHaveLength(count);
      expect(Math.round(layout.luxEstimate)).toBe(lux);
      expect(layout.allLit).toBe(allLit);
      expect(pitches(layout.points.map((p) => p[0]))).toEqual(xs);
      expect(pitches(layout.points.map((p) => p[1]))).toEqual(zs);
    },
  );

  it('pins the lux count N = ⌈A/2⌉ (1000 lm, UF 0.5, MF 0.8, 200 lx), clamped to 1…36', () => {
    expect(defaultSpotTarget(0)).toBe(0);
    expect(defaultSpotTarget(Number.NaN)).toBe(0);
    expect(defaultSpotTarget(0.5)).toBe(1);
    expect(defaultSpotTarget(12)).toBe(6);
    expect(defaultSpotTarget(12.01)).toBe(7);
    expect(defaultSpotTarget(500)).toBe(DEFAULT_SPOT_HARD_MAX);
  });

  it('places an L-shape inside the room, at least 0.6 m from every wall, all lit', () => {
    const room = roomOf(L_SHAPE);
    const layout = defaultSpotLayout(room);
    expect(layout.points.length).toBeGreaterThanOrEqual(layout.target);
    expect(layout.allLit).toBe(true);
    for (const point of layout.points) {
      expect(pointInPolygon(point, L_SHAPE)).toBe(true);
      expect(wallDistance(point, L_SHAPE)).toBeGreaterThanOrEqual(0.6 - 1e-6);
    }
  });

  it('follows a rotated room: same spot count and spacing, every spot inside', () => {
    const plain = defaultSpotLayout(rect(4, 5));
    const angle = Math.PI / 6;
    const turn = ([x, z]: Vec2): Vec2 => [
      x * Math.cos(angle) - z * Math.sin(angle),
      x * Math.sin(angle) + z * Math.cos(angle),
    ];
    const polygon = rect(4, 5).floorPolygon.map(turn);
    const rotated = defaultSpotLayout(roomOf(polygon));
    expect(rotated.points).toHaveLength(plain.points.length);
    const nearest = (points: Vec2[]) =>
      points
        .map((p, i) =>
          Math.min(
            ...points.filter((_, j) => j !== i).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])),
          ),
        )
        .map((v) => Math.round(v * 100));
    expect(nearest(rotated.points).sort()).toEqual(nearest(plain.points).sort());
    for (const point of rotated.points)
      expect(wallDistance(point, polygon)).toBeGreaterThanOrEqual(0.6 - 0.002);
  });

  it('keeps every footprint off a dropped-ceiling edge (inside the dropped area is fine)', () => {
    const area = { id: 'drop', x: 1.5, z: 1.5, width: 1.6, depth: 2.2, elevation: 0.3 };
    const room = rect(4, 5, { ceilingAreas: [area] });
    const layout = defaultSpotLayout(room);
    expect(layout.points.length).toBeGreaterThan(0);
    const edges: [Vec2, Vec2][] = [
      [
        [1.5, 1.5],
        [3.1, 1.5],
      ],
      [
        [3.1, 1.5],
        [3.1, 3.7],
      ],
      [
        [3.1, 3.7],
        [1.5, 3.7],
      ],
      [
        [1.5, 3.7],
        [1.5, 1.5],
      ],
    ];
    for (const point of layout.points)
      for (const [a, b] of edges)
        expect(distancePointToSegment(point, a, b)).toBeGreaterThanOrEqual(0.2 - 1e-6);
    expect(
      validateScene(room, sceneOf(room, layout), new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims]])).ok,
    ).toBe(true);
  });

  it('shifts a spot along its row around a column, or drops it', () => {
    const plain = defaultSpotLayout(rect(4, 5));
    const [x, z] = plain.points[4]!;
    const column = {
      id: 'c1',
      kind: 'COLUMN' as const,
      shape: 'RECT' as const,
      x,
      z,
      width: 0.3,
      depth: 0.3,
      rotationY: 0,
    };
    const room = rect(4, 5, { structures: [column] });
    const layout = defaultSpotLayout(room);
    const corners = structureCorners(column);
    for (const point of layout.points) {
      expect(pointInPolygon(point, corners)).toBe(false);
      expect(wallDistance(point, corners)).toBeGreaterThanOrEqual(0.1 - 1e-6);
    }
    // The blocked spot moved 0.3 m along its row (0.15 + 0.05 + 0.05 clearance needs ≥ 0.25).
    const moved = layout.points.filter(
      (p) => !plain.points.some((q) => q[0] === p[0] && q[1] === p[1]),
    );
    expect(moved).toHaveLength(1);
    expect(Math.round(Math.hypot(moved[0]![0] - x, moved[0]![1] - z) * 10) / 10).toBe(0.3);
    expect(
      validateScene(room, sceneOf(room, layout), new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims]])).ok,
    ).toBe(true);
    // A wide wall across the whole row cannot be dodged: those spots are dropped (the 0.4 m grid may then be chosen).
    const wall = {
      id: 'w1',
      kind: 'WALL' as const,
      shape: 'RECT' as const,
      x: 2,
      z,
      width: 4,
      depth: 0.1,
      rotationY: 0,
    };
    const walled = defaultSpotLayout(rect(4, 5, { structures: [wall] }));
    for (const point of walled.points) expect(Math.abs(point[1] - z)).toBeGreaterThan(0.1);
  });

  it.each(['INWARD_LEFT', 'INWARD_RIGHT'] as const)(
    'keeps out of a %s door swing sector; an outward door changes nothing',
    (swing) => {
      const door = {
        id: 'd1',
        wallIndex: 0,
        type: 'DOOR' as const,
        width: 0.9,
        height: 2.1,
        offset: 0.2,
        swing,
      };
      const room = rect(4, 5, { openings: [door] });
      const layout = defaultSpotLayout(room);
      const hinge: Vec2 = swing === 'INWARD_LEFT' ? [0.2, 0] : [1.1, 0];
      const closed: Vec2 = swing === 'INWARD_LEFT' ? [1, 0] : [-1, 0];
      for (const [x, z] of layout.points) {
        const dx = x - hinge[0];
        const dz = z - hinge[1];
        const inSector =
          Math.hypot(dx, dz) <= 0.9 + 0.1 + 0.05 && dx * closed[0] >= -0.15 && dz >= -0.15;
        expect(inSector).toBe(false);
      }
      const outward = defaultSpotLayout(
        rect(4, 5, {
          openings: [{ ...door, swing: swing.replace('INWARD', 'OUTWARD') as 'OUTWARD_LEFT' }],
        }),
      );
      expect(outward).toEqual(defaultSpotLayout(rect(4, 5)));
    },
  );

  it('accepts beam footprints as obstacles (owner O2: empty until a beam type exists)', () => {
    const plain = defaultSpotLayout(rect(4, 5));
    expect(defaultSpotLayout(rect(4, 5), { ceilingObstacles: [] })).toEqual(plain);
    const zRow = plain.points[0]![1];
    const beam: Vec2[] = [
      [0, zRow - 0.1],
      [4, zRow - 0.1],
      [4, zRow + 0.1],
      [0, zRow + 0.1],
    ];
    const layout = defaultSpotLayout(rect(4, 5), { ceilingObstacles: [beam] });
    for (const point of layout.points)
      expect(Math.abs(point[1] - zRow)).toBeGreaterThanOrEqual(0.2 - 1e-6);
  });

  it('gives tiny rooms (≤ 3 m²) one to three spots; a room too small for any margin gets none', () => {
    for (const [w, d] of [
      [1, 1],
      [1.5, 1.5],
      [2, 1.5],
      [1.2, 2.5],
    ] as const) {
      const count = defaultSpotLayout(rect(w, d)).points.length;
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(3);
    }
    expect(defaultSpotLayout(rect(0.7, 0.7)).points).toEqual([]);
  });

  it('degenerate polygons give no spots and 0 lx, never NaN', () => {
    const flat = defaultSpotLayout({
      ...rect(4, 5),
      floorPolygon: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    });
    expect(flat).toEqual({ points: [], target: 0, luxEstimate: 0, allLit: true });
  });

  it('is deterministic', () => {
    for (const room of [rect(5, 6), roomOf(L_SHAPE), rect(8, 8)])
      expect(JSON.stringify(defaultSpotLayout(room))).toBe(JSON.stringify(defaultSpotLayout(room)));
  });

  const fixtures: [string, RoomDocument][] = [
    ['1.5×1.5', rect(1.5, 1.5)],
    ['2×2', rect(2, 2)],
    ['3×4', rect(3, 4)],
    ['4×5', rect(4, 5)],
    ['5×6', rect(5, 6)],
    ['L-shape', roomOf(L_SHAPE)],
    [
      '4×5 dropped area',
      rect(4, 5, { ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.25 }] }),
    ],
    ['4×5 tray frame', rect(4, 5, { ceilingFrame: { width: 0.8, elevation: 0.2 } })],
    ['8×8', rect(8, 8)],
    ['12×12', rect(12, 12)],
  ];
  it.each(fixtures)('%s: every layout passes validateScene without a BLOCK', (_, room) => {
    const layout = defaultSpotLayout(room);
    const result = validateScene(
      room,
      sceneOf(room, layout),
      new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims]]),
    );
    expect(result.issues.filter((issue) => issue.severity === 'BLOCK')).toEqual([]);
  });

  it.each(fixtures)(
    '%s: `allLit` says exactly whether the real merge lights every spot',
    (_, room) => {
      const layout = defaultSpotLayout(room);
      expect(litIdsOf(lightsOf(room, sceneOf(room, layout))).size === layout.points.length).toBe(
        layout.allLit,
      );
    },
  );

  // A dropped-area shift breaks the grid's symmetry, so that fixture may fall back to `allLit: false` (checked just above).
  it.each(fixtures.filter(([name]) => !['8×8', '12×12', '4×5 dropped area'].includes(name)))(
    '%s (≤ 45 m²): all lit after the merge, also with a random id prefix',
    (_, room) => {
      const layout = defaultSpotLayout(room);
      expect(layout.allLit).toBe(true);
      for (const prefix of ['a', 'ffffffff-0000', '0192f0a1-7c3e-7000-8000-000000000001']) {
        const scene = sceneOf(room, layout, prefix);
        expect(litIdsOf(lightsOf(room, scene)).size).toBe(layout.points.length);
      }
    },
  );

  it.each([rect(8, 8), rect(12, 12)])(
    'a room past 45 m² (%#) follows the lux count up to 36 spots on exactly 6 lights',
    (room) => {
      const layout = defaultSpotLayout(room);
      expect(layout.points).toHaveLength(36);
      expect(layout.allLit).toBe(false);
      expect(lightsOf(room, sceneOf(room, layout))).toHaveLength(6);
    },
  );

  it.each([
    ['8×8', rect(8, 8)],
    ['12×12', rect(12, 12)],
  ])('%s: the layout incl. the merge simulation takes < 50 ms (median of 5)', (_, room) => {
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      defaultSpotLayout(room);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    expect(times[2]!).toBeLessThan(perfBudget(50));
  });
});

describe('countedPlacements / defaultSpotCap (§2.5)', () => {
  const room = rect(4, 5);
  const layout = defaultSpotLayout(room);
  const base = sceneOf(room, layout);
  const other = (id: string, productId = 'chair') => ({ ...base.items[0]!, id, productId });
  it('merge with CV3 §9: a kitchen run is one placement, its modules and slotted appliances are free, spots stay exempt', () => {
    const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
    const modules = [other('m1', 'module'), other('m2', 'module')].map((m) => ({
      ...m,
      config,
      runId: 'r1',
    }));
    const oven = { ...other('oven', 'oven'), slot: { hostItemId: 'm1', key: 'oven' } };
    const run = KitchenRunSchema.parse({ id: 'r1', kind: 'BASE', wall: { wallId: 'w0' } });
    const scene = {
      ...base,
      items: [...base.items, ...modules, oven, other('sofa')],
      kitchenRuns: [run],
    } as SceneDocument;
    expect(countedPlacements(scene, room)).toBe(2);
  });
  it('M9-4 P1c: items the scan matcher placed (origin MATCH) do not use the plan quota; a manual one does', () => {
    const scene = { ...base, items: [...base.items, { ...other('a'), origin: 'MATCH' as const }, { ...other('b'), origin: 'MATCH' as const }, other('c')] } as SceneDocument;
    expect(countedPlacements(scene, room)).toBe(1);
    expect(MATCH_PLACEMENT_CAP).toBe(64);
    expect(MATCH_GUESTS_PER_HOST).toBe(8);
    // A matcher item that hosts a slotted guest keeps the normal accounting for the guest (the count is judged on the whole scene).
    const host = { ...other('host'), origin: 'MATCH' as const };
    const guest = { ...other('guest'), slot: { hostItemId: 'host', key: 'oven' } };
    expect(countedPlacements({ ...base, items: [...base.items, host, guest] } as SceneDocument, room)).toBe(1);
  });
  it('M9-4 surface guests (owner 2026-11-15): a MATCH guest on a matcher host is free (no slot, run, composition or config); a MANUAL guest counts', () => {
    const host = { ...other('host'), origin: 'MATCH' as const };
    const guest = { ...other('cup', 'cup'), anchor: 'SURFACE' as const, parentItemId: 'host', origin: 'MATCH' as const };
    expect(countedPlacements({ ...base, items: [...base.items, host, guest] } as SceneDocument, room)).toBe(0);
    expect(countedPlacements({ ...base, items: [...base.items, host, { ...guest, origin: 'MANUAL' as const }] } as SceneDocument, room)).toBe(1);
  });
  it('M9-4 P1c: a matcher ceiling item never takes a default spot\'s exemption slot', () => {
    const spots = base.items.filter((i) => base.lighting.defaultSpotIds?.includes(i.id));
    expect(spots.length).toBeGreaterThan(0);
    const before = countedPlacements(base, room);
    // A matcher chandelier of the default product listed FIRST must not push a default spot out of the exempt set.
    const intruder = { ...spots[0]!, id: 'zz-match', origin: 'MATCH' as const };
    const scene = { ...base, items: [intruder, ...base.items], lighting: { ...base.lighting, defaultSpotIds: [intruder.id, ...(base.lighting.defaultSpotIds ?? [])] } } as SceneDocument;
    expect(countedPlacements(scene, room)).toBe(before);
  });
  it('the cap is a closed form of the floor area: clamp(⌈A⌉ + 4, 1, 36), 0 for a degenerate floor', () => {
    expect(defaultSpotCap(room)).toBe(24);
    expect(defaultSpotCap(rect(1, 1))).toBe(5);
    expect(defaultSpotCap(rect(8, 8))).toBe(36);
    expect(defaultSpotCap(rect(1000, 1000))).toBe(36);
    expect(
      defaultSpotCap({
        floorPolygon: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      }),
    ).toBe(0);
    expect(defaultSpotCap({ floorPolygon: [] })).toBe(0);
  });
  it('exempts listed default-product spots only, up to the cap; counts everything else', () => {
    expect(countedPlacements(base, room)).toBe(0);
    expect(
      countedPlacements({ ...base, items: [...base.items, other('x'), other('y')] }, room),
    ).toBe(2);
    // An unlisted default-product item counts.
    expect(
      countedPlacements(
        { ...base, items: [...base.items, other('z', DEFAULT_SPOT_PRODUCT_ID)] },
        room,
      ),
    ).toBe(1);
    // A listed id now showing another product counts.
    const swapped = {
      ...base,
      items: base.items.map((item, i) => (i === 0 ? { ...item, productId: 'other' } : item)),
    };
    expect(countedPlacements(swapped, room)).toBe(1);
    // Dangling ids are harmless.
    expect(
      countedPlacements(
        {
          ...base,
          lighting: {
            ...base.lighting,
            defaultSpotIds: [...base.lighting.defaultSpotIds!, 'gone'],
          },
        },
        room,
      ),
    ).toBe(0);
    // Above the cap: the extra listed spots count.
    // 12 placed + 15 extra listed = 27 > cap 24: the last 3 in scene order count.
    const extra = Array.from({ length: 15 }, (_, i) =>
      other(`extra-${i}`, DEFAULT_SPOT_PRODUCT_ID),
    );
    const over = {
      ...base,
      items: [...base.items, ...extra],
      lighting: {
        ...base.lighting,
        defaultSpotIds: [...base.lighting.defaultSpotIds!, ...extra.map((e) => e.id)],
      },
    };
    expect(countedPlacements(over, room)).toBe(3);
    // No list, or no room: every item counts.
    expect(
      countedPlacements(
        { ...base, lighting: { ...base.lighting, defaultSpotIds: undefined } },
        room,
      ),
    ).toBe(12);
    expect(countedPlacements(base, null)).toBe(12);
  });
});

describe('the room-based cap bounds every layout (property, review 2026-11-03)', () => {
  const turn =
    (angle: number) =>
    ([x, z]: Vec2): Vec2 => [
      x * Math.cos(angle) - z * Math.sin(angle),
      x * Math.sin(angle) + z * Math.cos(angle),
    ];
  const door = {
    id: 'd',
    wallIndex: 0,
    type: 'DOOR' as const,
    width: 0.9,
    height: 2.1,
    offset: 0.1,
    swing: 'INWARD_LEFT' as const,
  };
  const rooms: [string, RoomDocument][] = [];
  const sizes = [
    1, 1.3, 1.7, 2.2, 2.9, 3.4, 4.1, 4.8, 5.5, 6.3, 7.1, 8, 9.2, 10.5, 12, 15, 22, 40, 80, 120,
  ];
  for (const w of sizes)
    for (const d of sizes) {
      if (d < w) continue;
      const polygon = rect(w, d).floorPolygon;
      rooms.push([`rect ${w}×${d}`, rect(w, d)]);
      rooms.push([`rotated ${w}×${d}`, roomOf(polygon.map(turn(0.6)))]);
      rooms.push([
        `L ${w}×${d}`,
        roomOf([
          [0, 0],
          [w, 0],
          [w, d / 2],
          [w / 2, d / 2],
          [w / 2, d],
          [0, d],
        ]),
      ]);
      if (w >= 2)
        rooms.push([
          `features ${w}×${d}`,
          rect(w, d, {
            openings: [door],
            ceilingAreas: [{ id: 'a', x: 0.9, z: 0.9, width: w / 3, depth: d / 3, elevation: 0.2 }],
            structures: [
              {
                id: 'c',
                kind: 'COLUMN',
                shape: 'RECT',
                x: w / 2,
                z: d / 2,
                width: 0.3,
                depth: 0.3,
                rotationY: 0,
              },
            ],
          }),
        ]);
    }
  // Thin rooms, the worst case per m² (one row ≈ 0.83 spots per m²).
  for (const length of [3, 10, 20, 30, 40, 45, 48, 50, 52, 60, 90, 120])
    rooms.push([`thin 0.8×${length}`, rect(0.8, length)]);
  it(`holds for ${rooms.length} rooms from 1 m to 120 m`, () => {
    const failures = rooms
      .map(
        ([name, room]) =>
          [name, defaultSpotLayout(room).points.length, defaultSpotCap(room)] as const,
      )
      .filter(([, count, cap]) => count > cap);
    expect(failures).toEqual([]);
  });

  it.each([
    [200, 200],
    [1000, 1000],
    [0.8, 1000],
  ])('a %s × %s m room computes its layout and cap in < 50 ms', (w, d) => {
    const room = rect(w, d);
    const start = performance.now();
    const layout = defaultSpotLayout(room);
    const cap = defaultSpotCap(room);
    expect(performance.now() - start).toBeLessThan(perfBudget(50));
    expect(layout.points.length).toBeLessThanOrEqual(cap);
  });
});

describe('fixtureOn / isDefaultSpot', () => {
  const room = rect(3, 4);
  const scene = sceneOf(room, defaultSpotLayout(room));
  const spot = scene.items[0]!;
  it('needs the list AND the default product', () => {
    expect(isDefaultSpot(scene, spot)).toBe(true);
    expect(isDefaultSpot(scene, { ...spot, productId: 'other' })).toBe(false);
    expect(isDefaultSpot({ lighting: { ...scene.lighting, defaultSpotIds: [] } }, spot)).toBe(
      false,
    );
  });
  it('follows the item switch and, for a default spot, the default-spots switch', () => {
    expect(fixtureOn(scene, spot)).toBe(true);
    const off = { lighting: { ...scene.lighting, defaultSpotsOn: false } };
    expect(fixtureOn(off, spot)).toBe(false);
    expect(fixtureOn(off, { ...spot, productId: 'other' })).toBe(true);
    const itemOff = {
      lighting: { ...scene.lighting, fixtures: [{ itemId: spot.id, on: false, intensity: 1 }] },
    };
    expect(fixtureOn(itemOff, spot)).toBe(false);
    // "All lamps on" only writes the per-item switch; the default-spots switch keeps them dark.
    const allOn = {
      lighting: {
        ...scene.lighting,
        defaultSpotsOn: false,
        fixtures: [{ itemId: spot.id, on: true, intensity: 1 }],
      },
    };
    expect(fixtureOn(allOn, spot)).toBe(false);
  });
  it('switched-off default spots give no light at all', () => {
    expect(
      lightsOf(room, { ...scene, lighting: { ...scene.lighting, defaultSpotsOn: false } }),
    ).toEqual([]);
  });
});

describe('estimateIlluminance (§2.6)', () => {
  const room = rect(4, 5);
  const scene = sceneOf(room, defaultSpotLayout(room));
  const fixtures = new Map<string, Pick<FixtureDims, 'productId' | 'fixtureType'>>([
    [DEFAULT_SPOT_PRODUCT_ID, spotProduct],
    ['pendant', { productId: 'pendant', fixtureType: 'PENDANT' }],
    ['future', { productId: 'future', fixtureType: 'HOLOGRAM' as FixtureDims['fixtureType'] }],
    ['sofa', { productId: 'sofa', fixtureType: 'NONE' }],
  ]);
  it('sums lumen × intensity × UF × MF / A over the lamps that are on', () => {
    expect(estimateIlluminance(room, scene, fixtures)).toBeCloseTo(240, 6);
    const pendant = { ...scene.items[0]!, id: 'p', productId: 'pendant' };
    const sofa = { ...scene.items[0]!, id: 's', productId: 'sofa' };
    expect(estimateIlluminance(room, { ...scene, items: [pendant, sofa] }, fixtures)).toBeCloseTo(
      (800 * 0.4) / 20,
      6,
    );
  });
  it('an off lamp, switched-off default spots and no lamps give 0', () => {
    expect(
      estimateIlluminance(
        room,
        { ...scene, lighting: { ...scene.lighting, defaultSpotsOn: false } },
        fixtures,
      ),
    ).toBe(0);
    const fixturesOff = scene.items.map((i) => ({ itemId: i.id, on: false, intensity: 1 }));
    expect(
      estimateIlluminance(
        room,
        { ...scene, lighting: { ...scene.lighting, fixtures: fixturesOff } },
        fixtures,
      ),
    ).toBe(0);
    expect(estimateIlluminance(room, { ...scene, items: [] }, fixtures)).toBe(0);
    expect(estimateIlluminance(room, { ...scene, items: [] }, fixtures)).toBeLessThan(
      LOW_LIGHT_LUX,
    );
  });
  it('scales with the intensity override', () => {
    const half = scene.items.map((i) => ({ itemId: i.id, on: true, intensity: 0.5 }));
    expect(
      estimateIlluminance(
        room,
        { ...scene, lighting: { ...scene.lighting, fixtures: half } },
        fixtures,
      ),
    ).toBeCloseTo(120, 6);
  });
  it('an unknown emitting type counts with the fallback estimate; NONE never', () => {
    expect(
      defaultLumenOf({
        productId: 'future',
        fixtureType: 'HOLOGRAM' as FixtureDims['fixtureType'],
      }),
    ).toBe(FIXTURE_LUMEN_FALLBACK);
    expect(defaultLumenOf({ productId: 'sofa', fixtureType: 'NONE' })).toBe(0);
    const item = { ...scene.items[0]!, id: 'f', productId: 'future' };
    expect(estimateIlluminance(room, { ...scene, items: [item] }, fixtures)).toBeCloseTo(
      (500 * 0.4) / 20,
      6,
    );
  });
  it('area 0 or a degenerate polygon gives 0 lx, never NaN', () => {
    expect(
      estimateIlluminance(
        {
          floorPolygon: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
        },
        scene,
        fixtures,
      ),
    ).toBe(0);
    expect(
      estimateIlluminance(
        {
          floorPolygon: [
            [0, 0],
            [1, 0],
          ],
        },
        scene,
        fixtures,
      ),
    ).toBe(0);
  });
  it('pins the internal lumen table (an estimate, never shown in a listing)', () => {
    expect(FIXTURE_LUMEN_BY_TYPE).toEqual({
      CHANDELIER: 1500,
      PENDANT: 800,
      SPOT: 500,
      PANEL: 3000,
      LINEAR: 1500,
      LED_STRIP: 400,
      FLOOR_LAMP: 800,
      TABLE_LAMP: 400,
      SCONCE: 400,
    });
    expect(defaultLumenOf(spotProduct)).toBe(1000);
    expect(defaultLumenOf({ productId: 'x', fixtureType: 'SPOT' })).toBe(500);
  });
});

describe('daylight and the room illuminance (owner O4)', () => {
  const window = (width: number, height: number, wallIndex = 0) => ({
    id: `w-${wallIndex}-${width}`,
    wallIndex,
    type: 'WINDOW' as const,
    width,
    height,
    sillHeight: 0.9,
    offset: 0.5,
    swing: 'NONE' as const,
  });
  const door = {
    id: 'd',
    wallIndex: 1,
    type: 'DOOR' as const,
    width: 0.9,
    height: 2.1,
    sillHeight: 0,
    offset: 0.5,
    swing: 'NONE' as const,
  };
  const lighting = (preset: SceneDocument['lighting']['preset']) => ({
    preset,
    fixtureItemId: null,
  });
  const room = rect(4, 5, { openings: [window(2, 1.5), window(1, 1.5, 2), door] });

  it('pins the external illuminance per preset and the editable sun (night = 0)', () => {
    expect(EXTERNAL_DAYLIGHT_LUX).toEqual({
      DAYLIGHT: 10000,
      COOL_WHITE: 7000,
      WARM_EVENING: 0,
      DIM: 0,
    });
    expect(externalIlluminance(lighting('DAYLIGHT'))).toBe(10000);
    expect(externalIlluminance(lighting('DIM'))).toBe(0);
    const sun = {
      ...lighting('DIM'),
      exterior: { azimuth: 90, elevation: 90, intensity: 1, mode: 'SUN' as const },
    };
    expect(externalIlluminance(sun)).toBeCloseTo(10000, 6);
    expect(
      externalIlluminance({ ...sun, exterior: { ...sun.exterior, elevation: 30, intensity: 0.5 } }),
    ).toBeCloseTo(2500, 6);
    expect(
      externalIlluminance({ ...sun, exterior: { ...sun.exterior, mode: 'MOON' as const } }),
    ).toBe(0);
  });

  it('daylight = E_ext × 0.1 × window area / floor area; doors never count', () => {
    // 4.5 m² of windows on a 20 m² floor: 10000 × 0.1 × 0.225 = 225 lx.
    expect(estimateDaylight(room, lighting('DAYLIGHT'))).toBeCloseTo(225, 6);
    expect(estimateDaylight(room, lighting('COOL_WHITE'))).toBeCloseTo(157.5, 6);
  });

  it('no daylight: no windows, a zero-size window, the night presets, a degenerate floor (0, never NaN)', () => {
    expect(estimateDaylight(rect(4, 5, { openings: [door] }), lighting('DAYLIGHT'))).toBe(0);
    expect(
      estimateDaylight(
        { floorPolygon: room.floorPolygon, openings: [{ ...window(2, 1.5), width: 0 }] },
        lighting('DAYLIGHT'),
      ),
    ).toBe(0);
    expect(estimateDaylight(room, lighting('WARM_EVENING'))).toBe(0);
    expect(estimateDaylight(room, lighting('DIM'))).toBe(0);
    expect(
      estimateDaylight(
        {
          floorPolygon: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
          openings: room.openings,
        },
        lighting('DAYLIGHT'),
      ),
    ).toBe(0);
    expect(
      estimateDaylight({ floorPolygon: [], openings: room.openings }, lighting('DAYLIGHT')),
    ).toBe(0);
  });

  it('the room total adds lamps and daylight: spots removed, day is enough and night is not', () => {
    const fixtures = new Map([[DEFAULT_SPOT_PRODUCT_ID, spotProduct]]);
    const day = { items: [], lighting: lighting('DAYLIGHT') };
    expect(estimateRoomIlluminance(room, day, fixtures)).toEqual({
      lux: estimateDaylight(room, day.lighting),
      artificial: 0,
      daylight: estimateDaylight(room, day.lighting),
    });
    expect(estimateRoomIlluminance(room, day, fixtures).lux).toBeGreaterThanOrEqual(LOW_LIGHT_LUX);
    expect(estimateRoomIlluminance(room, { ...day, lighting: lighting('DIM') }, fixtures).lux).toBe(
      0,
    );
    const lit = sceneOf(room, defaultSpotLayout(room));
    const total = estimateRoomIlluminance(
      room,
      { ...lit, lighting: { ...lit.lighting, preset: 'DAYLIGHT' } },
      fixtures,
    );
    expect(total.artificial).toBeCloseTo(240, 6);
    expect(total.lux).toBeCloseTo(240 + 225, 6);
  });
});

describe('lumen-scaled brightness and dimming (owner O5, §11)', () => {
  const SLIM_200 = 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952';
  const CYL_60 = '51e3d502-1188-5284-9d92-4c668ebf7bfd';
  const SLIM_80 = 'e7adf2f0-225a-5aa4-bd86-5cafb49776d9';
  const room = rect(4, 5);
  const spotDimsOf = (productId: string): FixtureDims => ({ ...spotProduct, productId });
  const fixtures = new Map(
    [DEFAULT_SPOT_PRODUCT_ID, SLIM_200, CYL_60, SLIM_80, 'vendor-spot'].map(
      (id) => [id, spotDimsOf(id)] as const,
    ),
  );
  const at = (id: string, productId: string, x: number, z: number) => ({
    id,
    productId,
    variantId: null,
    assetVersion: 1,
    position: { x, y: 2.665, z },
    rotationY: 0,
    anchor: 'CEILING' as const,
    origin: 'MANUAL' as const,
  });
  const sceneWith = (
    items: ReturnType<typeof at>[],
    fixtureLights: { itemId: string; on: boolean; intensity: number }[] = [],
  ) =>
    parseSceneDocument({
      schemaVersion: 1,
      roomId: 'r',
      items,
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: fixtureLights },
    });
  const lights = (scene: SceneDocument) =>
    resolveFixtureLights({ room, scene, fixtures, budget: lightBudget('desktop') });

  it('pins the mirror map (9 surface sizes + 9 recessed, CV2-04g) and the scale: lumen / 1000, clamped to 0.4…3; unmapped = 1', () => {
    expect(Object.values(SPOT_LUMEN_BY_PRODUCT_ID).sort((a, b) => a - b)).toEqual([
      400, 400, 600, 600, 700, 700, 800, 800, 1000, 1000, 1200, 1200, 1400, 1400, 2000, 2000, 3000,
      3000,
    ]);
    // Family A (fixed round) scales 0.7 / 1.0 / 1.4 / 2.0 / 3.0 like the surface slim; Family B (deep) 0.4 / 0.6 / 0.8 / 1.2 like the cylinder.
    const scales = (ids: string[]) => ids.map((id) => lumenScale(id, 'SPOT'));
    expect(
      scales([
        'f6bf72f6-c7d7-5a8f-863a-49c53a7a206b',
        'b1e8c47c-3d84-5252-8890-28d966ba3ac8',
        'a6eda650-e269-5beb-ac79-0c7e61f1d691',
        '17ee5c16-13d9-5fa2-b8aa-0d90d3290956',
        'ff2cdf60-adf4-5050-a699-a70c05db554a',
      ]),
    ).toEqual([0.7, 1, 1.4, 2, 3]);
    expect(
      scales([
        '7bbe0a7d-39a6-55af-abfa-39fa4c74e3fc',
        '211d287c-39a3-5b4d-9dcf-cbc8606c157b',
        '6d0f442b-7ec5-558b-9376-d2777b4b347d',
        '42d9e841-4345-5723-93be-1f438183b115',
      ]),
    ).toEqual([0.4, 0.6, 0.8, 1.2]);
    expect(SPOT_LUMEN_BY_PRODUCT_ID[DEFAULT_SPOT_PRODUCT_ID]).toBe(1000);
    expect(lumenScale(DEFAULT_SPOT_PRODUCT_ID, 'SPOT')).toBe(1);
    expect(lumenScale(SLIM_200, 'SPOT')).toBe(3);
    expect(lumenScale(SLIM_80, 'SPOT')).toBeCloseTo(0.7, 9);
    expect(lumenScale(CYL_60, 'SPOT')).toBe(0.4);
    expect(lumenScale('vendor-spot', 'SPOT')).toBe(1);
    expect(lumenScale(SLIM_200, 'PENDANT')).toBe(1);
  });

  it('a Ø200 renders 3× a Ø100; an unknown product keeps exactly today’s intensity', () => {
    const [big] = lights(sceneWith([at('a', SLIM_200, 1, 1)]));
    const [base] = lights(sceneWith([at('a', DEFAULT_SPOT_PRODUCT_ID, 1, 1)]));
    const [vendor] = lights(sceneWith([at('a', 'vendor-spot', 1, 1)]));
    expect(base!.intensity).toBe(6 * 0.9);
    expect(vendor!.intensity).toBe(6 * 0.9);
    expect(big!.intensity).toBeCloseTo(3 * base!.intensity, 9);
    // The dimmer still multiplies.
    const [dimmed] = lights(
      sceneWith([at('a', SLIM_200, 1, 1)], [{ itemId: 'a', on: true, intensity: 0.5 }]),
    );
    expect(dimmed!.intensity).toBeCloseTo(1.5 * base!.intensity, 9);
  });

  it('a merged cluster is the mean of its members’ scaled intensities × √n; still at most 6 lights', () => {
    // 7 spots: a Ø200 + a Ø100 pair 0.5 m apart merges (the nearest), the other 5 stay apart.
    const items = [
      at('m1', SLIM_200, 1, 1),
      at('m2', DEFAULT_SPOT_PRODUCT_ID, 1.5, 1),
      ...[0, 1, 2, 3, 4].map((i) =>
        at(`s${i}`, DEFAULT_SPOT_PRODUCT_ID, 0.6 + (i % 3) * 1.4, 2.8 + Math.floor(i / 3) * 1.6),
      ),
    ];
    const resolved = lights(sceneWith(items));
    expect(resolved).toHaveLength(6);
    const merged = resolved.find((l) => l.members?.includes('m1'))!;
    expect(merged.members?.sort()).toEqual(['m1', 'm2']);
    expect(merged.intensity).toBeCloseTo(((6 * 0.9 * 3 + 6 * 0.9) / 2) * Math.SQRT2, 9);
  });

  it('the estimate uses the lumen map and each lamp’s dimmer; off counts 0', () => {
    // 20 m², UF·MF = 0.4: a Ø200 = 3000 lm → 60 lx; dimmed to 50 % → 30 lx; off → 0; a Ø100 → 20 lx; an unknown spot 500 lm → 10 lx.
    const one = (productId: string, intensity = 1, on = true) =>
      estimateIlluminance(
        room,
        sceneWith([at('a', productId, 1, 1)], [{ itemId: 'a', on, intensity }]),
        fixtures,
      );
    expect(one(SLIM_200)).toBeCloseTo(60, 9);
    expect(one(SLIM_200, 0.5)).toBeCloseTo(30, 9);
    expect(one(SLIM_200, 1, false)).toBe(0);
    expect(one(DEFAULT_SPOT_PRODUCT_ID)).toBeCloseTo(20, 9);
    expect(one('vendor-spot')).toBeCloseTo(10, 9);
    expect(one(SLIM_200, 0)).toBe(0);
  });
});
