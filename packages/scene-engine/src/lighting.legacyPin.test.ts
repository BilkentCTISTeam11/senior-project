/**
 * CV2-20 20a1: the LEGACY PIN. A scene whose lighting entries carry no `beam` and no `optic` must resolve to exactly what the engine
 * resolved before the spot-optics work (spec docs/tasks/catalog/CV2-20-spot-optics.md 5, 14.16.7). Written before any engine change.
 *
 * Two layers:
 *  1. The P0 measurements (docs/tasks/catalog/CV2-20-baseline-data/*.json, recorded in a real browser from the shipped product): the
 *     rebuilt default-spot rooms must give the same merged 10.8 / 7.64 / 5.4 cd lights, 60 / 50 degree cones, slots and shadow casters on
 *     desktop and touch, and the same lit / merged / glow-only ids.
 *  2. A golden file with the FULL resolved output (unrounded, every key) of synthetic legacy scenes that the P0 rooms do not cover
 *     (per-item angle, colour, intensity overrides, mapped spot products, over-budget mixed colours, every other fixture type, the legacy
 *     scene fixture). It was generated from the code before the 20a1 change; regenerate only on purpose with
 *     `CV220_UPDATE_GOLDEN=1 pnpm vitest run src/lighting.legacyPin.test.ts` and review the diff.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from './defaultSpotProduct';
import {
  DEFAULT_FIXTURE_COLOR,
  DEFAULT_FIXTURE_INTENSITY,
  lightBudget,
  litIdsOf,
  resolveFixtureLights,
  type DeviceTier,
  type FixtureDims,
} from './lighting';

const REPO = resolve(__dirname, '../../..');
const BASELINE = resolve(REPO, 'docs/tasks/catalog/CV2-20-baseline-data');
const GOLDEN = resolve(__dirname, '__golden__/lighting-legacy-pin.json');

const spotDims = (productId: string, width = 0.1, height = 0.035): FixtureDims => ({
  productId,
  fixtureType: 'SPOT',
  width,
  depth: width,
  height,
  anchorType: 'CEILING',
});

const roomOf = (floorPolygon: [number, number][], ceilingHeight: number): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon,
  ceilingHeight,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

const sceneOf = (
  items: SceneDocument['items'],
  lighting: SceneDocument['lighting'],
): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting,
});

const item = (
  id: string,
  productId: string,
  x: number,
  y: number,
  z: number,
  anchor: 'CEILING' | 'FLOOR' | 'WALL' = 'CEILING',
  wallIndex?: number,
  rotationY = 0,
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY,
  anchor,
  ...(wallIndex === undefined ? {} : { wallIndex }),
  origin: 'MANUAL',
});

const input = (
  room: RoomDocument,
  scene: SceneDocument,
  fixtures: Map<string, FixtureDims>,
  tier: DeviceTier,
  cookieOptics = false,
) => ({
  ...(cookieOptics ? { cookieOptics } : {}),
  room,
  scene,
  fixtures,
  defaults: { color: DEFAULT_FIXTURE_COLOR, intensity: DEFAULT_FIXTURE_INTENSITY },
  budget: lightBudget(tier),
});

describe('legacy pin: the P0 default-spot rooms', () => {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  for (const name of [
    'desktop-template',
    'desktop-over-budget',
    'iphone-webkit-template',
    'iphone-webkit-over-budget',
  ]) {
    it(`${name}: the resolved lights equal the browser measurement`, () => {
      const data = JSON.parse(readFileSync(resolve(BASELINE, `${name}.json`), 'utf8'));
      const inventory = data.inventory;
      const tier = inventory.tier as DeviceTier;
      const room = roomOf(data.roomDoc.floorPolygon, data.roomDoc.ceilingHeight);
      const items = (inventory.items as { id: string; x: number; y: number; z: number }[]).map(
        (i) => item(i.id, DEFAULT_SPOT_PRODUCT_ID, i.x, i.y, i.z),
      );
      const entry = inventory.defaultSpotFixtureEntry as {
        on: boolean;
        intensity: number;
        colorTemp: number;
      };
      const scene = sceneOf(items, {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: items.map((i) => ({
          itemId: i.id,
          on: entry.on,
          intensity: entry.intensity,
          colorTemp: entry.colorTemp,
        })),
        defaultSpotIds: items.map((i) => i.id),
        defaultSpotsOn: true,
      });
      const lights = resolveFixtureLights(
        input(
          room,
          scene,
          new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims(DEFAULT_SPOT_PRODUCT_ID)]]),
          tier,
        ),
      );
      const measured = inventory.resolvedLights as Record<string, unknown>[];
      expect(
        lights.map((l) => ({
          itemId: l.itemId,
          slot: l.slot,
          fixtureType: l.fixtureType,
          position: l.position.map(round),
          color: l.color,
          intensity: round(l.intensity),
          distance: l.distance,
          decay: l.decay,
          castShadow: l.castShadow,
          angleDeg: l.angle === undefined ? null : round((l.angle * 180) / Math.PI),
          penumbra: l.penumbra ?? null,
          members: l.members ?? null,
        })),
      ).toEqual(measured);
      const lit = litIdsOf(lights);
      expect(items.map((i) => i.id).filter((id) => lit.has(id))).toEqual(inventory.litIds);
      expect(lights.flatMap((l) => (l.members && l.members.length > 1 ? l.members : []))).toEqual(
        inventory.mergedIds,
      );
      expect(items.map((i) => i.id).filter((id) => !lit.has(id))).toEqual(inventory.glowOnlyIds);
    });
  }
});

/** Synthetic legacy scenes (no `beam`, no `optic`) the P0 rooms do not reach. Deterministic; the golden stores their full output. */
function goldenScenarios(cookieOptics = false) {
  const productIds = Object.keys(SPOT_ASSET_BY_PRODUCT_ID);
  const byAsset = (asset: string) =>
    Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === asset)![0];
  const lShape = roomOf(
    [
      [0, 0],
      [6, 0],
      [6, 3],
      [3, 3],
      [3, 5],
      [0, 5],
    ],
    2.7,
  );
  const spotMap = new Map(productIds.map((id) => [id, spotDims(id)]));
  const out: Record<string, unknown> = {};
  const record = (
    name: string,
    room: RoomDocument,
    scene: SceneDocument,
    fixtures: Map<string, FixtureDims>,
  ) => {
    for (const tier of ['desktop', 'touch'] as DeviceTier[]) {
      const lights = resolveFixtureLights(input(room, scene, fixtures, tier, cookieOptics));
      out[`${name}/${tier}`] = { lights, lit: [...litIdsOf(lights)].sort() };
    }
  };

  // 1. Under budget: every mapped product, overrides on angle, colour and brightness, an off lamp, a recessed entry, an angle-less one.
  const mapped = productIds.map((id, index) =>
    item(
      `m${String(index).padStart(2, '0')}`,
      id,
      0.5 + (index % 4) * 1.3,
      2.68,
      0.5 + Math.floor(index / 4) * 0.9,
    ),
  );
  record(
    'mapped-under-budget',
    lShape,
    sceneOf(mapped.slice(0, 6), {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      fixtures: [
        { itemId: 'm00', on: true, intensity: 1, colorTemp: 2700 },
        { itemId: 'm01', on: true, intensity: 1.5, angle: 30 },
        { itemId: 'm02', on: true, intensity: 0.4, colorTemp: 6500, angle: 90 },
        { itemId: 'm03', on: false, intensity: 1 },
        { itemId: 'm04', on: true, intensity: 3, angle: 10, recess: 0.06 },
      ],
    }),
    spotMap,
  );

  // 2. Over budget, the legacy merge: 18 spots, mixed colour and angle overrides (the first member's colour wins), a cylinder and a recessed deep one.
  const grid = Array.from({ length: 18 }, (_, index) =>
    item(
      `g${String(index).padStart(2, '0')}`,
      productIds[index % productIds.length]!,
      0.4 + (index % 6) * 0.9,
      2.68,
      0.4 + Math.floor(index / 6) * 0.8,
    ),
  );
  record(
    'over-budget-merge',
    lShape,
    sceneOf(grid, {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      fixtures: grid.flatMap((g, index) =>
        index % 3 === 0
          ? [
              {
                itemId: g.id,
                on: true,
                intensity: 1,
                colorTemp: [2700, 3000, 4000, 6500][index % 4]!,
                ...(index % 2 ? { angle: 25 + index } : {}),
              },
            ]
          : [],
      ),
    }),
    spotMap,
  );

  // 3. Over budget with clusters that cannot all merge (two far groups), legacy fixture item pinned first, unmapped spot product.
  const free = 'spot-unmapped';
  const far = Array.from({ length: 9 }, (_, index) =>
    item(
      `f${index}`,
      free,
      index < 5 ? 0.5 + index * 0.4 : 5 + (index - 5) * 0.4,
      2.7,
      index < 5 ? 0.6 : 4.5,
    ),
  );
  record(
    'over-budget-far-groups',
    roomOf(
      [
        [0, 0],
        [6, 0],
        [6, 5],
        [0, 5],
      ],
      2.8,
    ),
    sceneOf(far, {
      preset: 'DAYLIGHT',
      fixtureItemId: 'f2',
      fixtures: [{ itemId: 'f0', on: true, intensity: 2, colorTemp: 3000 }],
    }),
    new Map([[free, spotDims(free)]]),
  );

  // 4. Every other fixture type next to spots, and the legacy scene fixture.
  const types: [string, FixtureDims][] = [
    [
      'chandelier',
      {
        productId: 'chandelier',
        fixtureType: 'CHANDELIER',
        width: 1,
        depth: 1,
        height: 0.65,
        anchorType: 'CEILING',
      },
    ],
    [
      'pendant',
      {
        productId: 'pendant',
        fixtureType: 'PENDANT',
        width: 0.4,
        depth: 0.4,
        height: 0.5,
        anchorType: 'CEILING',
      },
    ],
    [
      'floor',
      {
        productId: 'floor',
        fixtureType: 'FLOOR_LAMP',
        width: 0.4,
        depth: 0.4,
        height: 1.72,
        anchorType: 'FLOOR',
      },
    ],
    [
      'table',
      {
        productId: 'table',
        fixtureType: 'TABLE_LAMP',
        width: 0.3,
        depth: 0.3,
        height: 0.45,
        anchorType: 'FLOOR',
      },
    ],
    [
      'sconce',
      {
        productId: 'sconce',
        fixtureType: 'SCONCE',
        width: 0.2,
        depth: 0.1,
        height: 0.3,
        anchorType: 'WALL',
      },
    ],
    [
      'panel',
      {
        productId: 'panel',
        fixtureType: 'PANEL',
        width: 0.6,
        depth: 0.6,
        height: 0.04,
        anchorType: 'CEILING',
      },
    ],
    [
      'linear',
      {
        productId: 'linear',
        fixtureType: 'LINEAR',
        width: 1.8,
        depth: 0.05,
        height: 0.05,
        anchorType: 'CEILING',
      },
    ],
    [
      'strip',
      {
        productId: 'strip',
        fixtureType: 'LED_STRIP',
        width: 2,
        depth: 0.02,
        height: 0.02,
        anchorType: 'WALL',
      },
    ],
  ];
  const mixed = [
    item('c1', 'chandelier', 2, 2.0, 1.5),
    item('p1', 'pendant', 4, 2.0, 1),
    item('fl', 'floor', 1, 0, 4),
    item('tl', 'table', 5, 0.7, 1),
    item('sc', 'sconce', 0, 1.6, 2, 'WALL', 3),
    item('pa', 'panel', 4.5, 2.66, 2),
    item('li', 'linear', 3, 2.66, 4, 'CEILING', undefined, 0.6),
    item('ls', 'strip', 3, 1, 0, 'WALL', 0),
    item('s1', byAsset('spot-slim-100'), 1.5, 2.68, 1.5),
    item('s2', byAsset('spot-cyl-60'), 2.2, 2.68, 3.5),
  ];
  record(
    'mixed-types',
    lShape,
    sceneOf(mixed, {
      preset: 'WARM_EVENING',
      fixtureItemId: 'p1',
      fixtures: [
        { itemId: 'c1', on: true, intensity: 1.2, colorTemp: 2700 },
        { itemId: 'li', on: true, intensity: 0.8 },
      ],
    }),
    new Map([...types, ...productIds.map((id) => [id, spotDims(id)] as [string, FixtureDims])]),
  );

  // 5. The design-wide default-spot switch off, and a stale entry for a removed item.
  const ds = [
    item('d0', DEFAULT_SPOT_PRODUCT_ID, 1, 2.7, 1),
    item('d1', DEFAULT_SPOT_PRODUCT_ID, 2, 2.7, 1),
    item('x0', DEFAULT_SPOT_PRODUCT_ID, 3, 2.7, 1),
  ];
  record(
    'default-spots-switch-off',
    lShape,
    sceneOf(ds, {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      fixtures: [{ itemId: 'gone', on: true, intensity: 1, colorTemp: 3000 }],
      defaultSpotIds: ['d0', 'd1'],
      defaultSpotsOn: false,
    }),
    new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims(DEFAULT_SPOT_PRODUCT_ID)]]),
  );
  return out;
}

describe('legacy pin: golden full output', () => {
  it('matches the golden file exactly (unrounded, every key)', () => {
    const actual = JSON.parse(JSON.stringify(goldenScenarios()));
    if (process.env.CV220_UPDATE_GOLDEN === '1') {
      writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    }
    expect(actual).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it('CV2-20 20b: turning the cookie render on changes nothing for scenes without an OVAL or WASH', () => {
    expect(JSON.parse(JSON.stringify(goldenScenarios(true)))).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });

  it('no legacy light carries a field that did not exist before (cookie, optic, beam)', () => {
    const scenarios = goldenScenarios() as Record<string, { lights: Record<string, unknown>[] }>;
    const allowed = new Set([
      'itemId',
      'slot',
      'fixtureType',
      'position',
      'color',
      'intensity',
      'distance',
      'decay',
      'castShadow',
      'angle',
      'target',
      'penumbra',
      'members',
      'area',
    ]);
    for (const { lights } of Object.values(scenarios))
      for (const light of lights)
        for (const key of Object.keys(light)) expect(allowed.has(key)).toBe(true);
  });
});
