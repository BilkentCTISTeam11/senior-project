import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  DAY_PRESET,
  DEFAULT_EXTERIOR,
  exteriorLight,
  FIXTURE_GLOW_BY_CATEGORY,
  FIXTURE_PROFILES,
  fixtureEmission,
  fixtureGlow,
  INTERIOR_BASE_COLOR,
  INTERIOR_BASE_DAY,
  INTERIOR_BASE_NIGHT,
  interiorBaseIntensity,
  INTERIOR_SLOTS,
  maxWindowFills,
  windowFillSlots,
  GLAZED_DOOR_MIN_FILL,
  SKY_FILL_COLOR,
  WINDOW_FILL_CURTAIN_FACTOR,
  WINDOW_FILL_GAIN,
  WINDOW_FILL_INSET,
  WINDOW_FILL_MIN_FACING,
  windowFillLights,
  type FixtureType,
  kelvinToHex,
  lightBudget,
  litFixtureIds,
  NIGHT_PRESET,
  POINT_DECAY,
  resolveExterior,
  resolveFixtureLights,
  roomBounds,
  SCENE_BACKGROUND,
  SCENE_BACKGROUND_NIGHT,
  sceneBackground,
  SPOT_DEFAULT_ANGLE_DEG,
  SPOT_PENUMBRA,
  sunAngles,
  sunHandleRadius,
  sunVector,
  LINEAR_SPLIT_LENGTH,
  litIdsOf,
  PANEL_ANGLE_DEG,
  PANEL_PENUMBRA,
  CEILING_PROXY_TYPES,
} from './lighting';
import { CaptureFixtureTypeSchema } from '@keyif/scene-schema';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { wallsOf } from './polygon';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 3],
    [3, 3],
    [3, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const scene = (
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

const fixture = (
  id: string,
  productId: string,
  x: number,
  y: number,
  z: number,
  wallIndex?: number,
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: wallIndex === undefined ? 'FLOOR' : 'WALL',
  wallIndex,
  origin: 'MANUAL',
});

const fixtures = new Map([
  [
    'chandelier',
    {
      productId: 'chandelier',
      fixtureType: 'CHANDELIER' as const,
      width: 1,
      depth: 1,
      height: 0.65,
      anchorType: 'CEILING' as const,
    },
  ],
  [
    'floor',
    {
      productId: 'floor',
      fixtureType: 'FLOOR_LAMP' as const,
      width: 0.4,
      depth: 0.4,
      height: 1.72,
      anchorType: 'FLOOR' as const,
    },
  ],
  [
    'sconce',
    {
      productId: 'sconce',
      fixtureType: 'SCONCE' as const,
      width: 0.2,
      depth: 0.1,
      height: 0.42,
      anchorType: 'WALL' as const,
    },
  ],
  [
    'spot',
    {
      productId: 'spot',
      fixtureType: 'SPOT' as const,
      width: 0.09,
      depth: 0.09,
      height: 0.06,
      anchorType: 'CEILING' as const,
    },
  ],
]);

describe('lighting helpers', () => {
  it('uses the night background only for moon mode', () => {
    expect(SCENE_BACKGROUND_NIGHT).toBe('#bfc0c0');
    expect(sceneBackground({ preset: 'DAYLIGHT' })).toBe(SCENE_BACKGROUND);
    expect(sceneBackground({ preset: 'DIM' })).toBe(SCENE_BACKGROUND);
    expect(sceneBackground({ preset: 'DAYLIGHT', exterior: { azimuth: 180, elevation: 45, intensity: 0.1, mode: 'MOON' } })).toBe(SCENE_BACKGROUND_NIGHT);
    expect(sceneBackground({ preset: 'DAYLIGHT', exterior: { azimuth: 180, elevation: 45, intensity: 1, mode: 'SUN' } })).toBe(SCENE_BACKGROUND);
  });

  it('places the handle farther outside both small and large rooms', () => {
    expect(sunHandleRadius(3)).toBe(4.5);
    expect(sunHandleRadius(8)).toBeCloseTo(8.8);
    expect(sunHandleRadius(3)).toBeGreaterThan(3);
    expect(sunHandleRadius(8)).toBeGreaterThan(8);
  });

  it('uses a fixed number of slots, 512 interior shadow maps, and a sharper exterior map on desktop', () => {
    expect(lightBudget('desktop')).toMatchObject({
      interiorSlots: INTERIOR_SLOTS,
      interiorShadows: 2,
      exteriorShadows: 1,
      shadowMapSize: 512,
      exteriorShadowMapSize: 2048,
    });
    expect(lightBudget('touch')).toMatchObject({
      interiorSlots: INTERIOR_SLOTS,
      interiorShadows: 1,
      exteriorShadows: 1,
      shadowMapSize: 512,
      exteriorShadowMapSize: 512,
    });
  });

  it('finds AABB room bounds for concave rooms', () => {
    expect(roomBounds(room)).toMatchObject({
      minX: 0,
      maxX: 6,
      minZ: 0,
      maxZ: 5,
      cx: 3,
      cz: 2.5,
      height: 2.7,
    });
    expect(roomBounds(room).radius).toBeCloseTo(Math.hypot(6, 5) / 2);
  });

  it('resolves fixtures deterministically with legacy priority and profile positions', () => {
    const lights = resolveFixtureLights({
      room,
      scene: scene(
        [
          fixture('floor', 'floor', 1, 0, 1),
          fixture('chandelier', 'chandelier', 3, 2.05, 2.5),
          fixture('sconce', 'sconce', 0, 1, 2, 5),
        ],
        { preset: 'DAYLIGHT', fixtureItemId: 'floor' },
      ),
      fixtures,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    expect(lights.map((light) => light.itemId)).toEqual(['floor', 'chandelier', 'sconce']);
    expect(lights[0]).toMatchObject({ castShadow: true, decay: POINT_DECAY, intensity: 5.5 });
    expect(lights[0]!.position[1]).toBeCloseTo(1.6);
    expect(lights[1]!.position[1]).toBeCloseTo(1.99);
    expect(lights[2]!.position[0]).toBeCloseTo(0.12);
  });

  it('respects fixture overrides and does not exceed the shadow budget', () => {
    const lights = resolveFixtureLights({
      room,
      scene: scene(
        [
          fixture('a', 'chandelier', 1, 2, 1),
          fixture('b', 'floor', 2, 0, 1),
          fixture('off', 'sconce', 0, 1, 1, 5),
        ],
        {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          fixtures: [
            { itemId: 'a', intensity: 2, colorTemp: 2700 },
            { itemId: 'off', on: false, intensity: 1 },
          ],
        },
      ),
      fixtures,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('touch'),
    });
    expect(lights).toHaveLength(2);
    expect(lights.filter((light) => light.castShadow)).toHaveLength(1);
    expect(lights[0]).toMatchObject({ itemId: 'a', intensity: 20, color: kelvinToHex(2700) });
  });

  it('keeps the interior budget at 6 slots, preferring by shadow rank then distance to centre (§11)', () => {
    // CV2-16a: 1.6 m apart, so the over-budget spots are too far apart to merge and the plain cut applies.
    const spotItems = Array.from({ length: 7 }, (_, i) =>
      fixture(`spot-${i}`, 'spot', 3 + i * 1.6, 2.68, 2.5),
    );
    const lights = resolveFixtureLights({
      room,
      scene: scene([fixture('chandelier', 'chandelier', 3, 2.05, 2.5), ...spotItems], {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
      }),
      fixtures,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    expect(lights).toHaveLength(INTERIOR_SLOTS);
    expect(lights.map((l) => l.itemId)).toEqual([
      'chandelier',
      'spot-0',
      'spot-1',
      'spot-2',
      'spot-3',
      'spot-4',
    ]);
    expect(lights.filter((l) => l.castShadow)).toHaveLength(2); // desktop budget, unchanged by slot count
  });

  it('gives SPOT fixtures a downward-aimed cone with a default or overridden angle, unlike other fixtures (§11)', () => {
    const lights = resolveFixtureLights({
      room,
      scene: scene([fixture('s1', 'spot', 2, 2.68, 2), fixture('s2', 'spot', 4, 2.68, 3)], {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: [{ itemId: 's2', angle: 60 }],
      }),
      fixtures,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    const s1 = lights.find((l) => l.itemId === 's1')!;
    const s2 = lights.find((l) => l.itemId === 's2')!;
    expect(s1.angle).toBeCloseTo((SPOT_DEFAULT_ANGLE_DEG * Math.PI) / 180);
    expect(s2.angle).toBeCloseTo((60 * Math.PI) / 180);
    expect(s1.target).toEqual([2, 0, 2]);
    expect(s2.target).toEqual([4, 0, 3]);

    const [chandelier] = resolveFixtureLights({
      room,
      scene: scene([fixture('c', 'chandelier', 3, 2.05, 2.5)], {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
      }),
      fixtures,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    expect(chandelier!.angle).toBeUndefined();
    expect(chandelier!.target).toBeUndefined();
  });

  it('lights a wide, sharp-edged pool on the floor under a 2.6–3 m ceiling by default (task 41)', () => {
    const coreRadius = (ceiling: number) =>
      ceiling * Math.tan(((SPOT_DEFAULT_ANGLE_DEG * (1 - SPOT_PENUMBRA)) * Math.PI) / 180);
    // The fully lit core alone spans at least ~2 m radius; it was ~1.2 m before task 41.
    expect(coreRadius(2.6)).toBeGreaterThan(1.9);
    expect(coreRadius(3)).toBeGreaterThan(2.2);
    // The light still reaches the floor from the highest ceiling the task covers.
    expect(FIXTURE_PROFILES.SPOT.distance).toBeGreaterThan(3 / Math.cos((SPOT_DEFAULT_ANGLE_DEG * Math.PI) / 180));
    // Brighter than before, but never brighter than the room's main light.
    expect(FIXTURE_PROFILES.SPOT.gain).toBeGreaterThan(0.5);
    expect(FIXTURE_PROFILES.SPOT.gain).toBeLessThanOrEqual(FIXTURE_PROFILES.CHANDELIER.gain);
  });

  it('clamps colour temperature and fits an exterior source around the room', () => {
    expect(kelvinToHex(1000)).toBe(kelvinToHex(2000));
    expect(kelvinToHex(8000)).toBe(kelvinToHex(6500));
    expect(kelvinToHex(2700)).not.toBe(kelvinToHex(6500));
    const exterior = exteriorLight(
      room,
      { direction: [0.45, 0.82, 0.35], intensity: 1.6, color: '#fff6e6' },
      lightBudget('desktop'),
    );
    expect(exterior.position[1]).toBeGreaterThan(exterior.target[1]);
    expect(exterior.shadow).toMatchObject({
      mapSize: 2048,
      near: 0.5,
      bias: -0.0005,
      normalBias: 0.03,
    });
  });

  it('round-trips sun angles through every compass quadrant and elevation boundary', () => {
    for (const azimuth of [0, 45, 90, 135, 180, 225, 270, 315, 360]) {
      for (const elevation of [5, 42, 90]) {
        const angles = sunAngles(sunVector(azimuth, elevation));
        expect(angles.azimuth).toBeCloseTo(azimuth === 360 ? 0 : azimuth, 8);
        expect(angles.elevation).toBeCloseTo(elevation, 8);
      }
    }
  });

  it('uses the derived daylight default and preserves every legacy preset appearance', () => {
    expect(DEFAULT_EXTERIOR.intensity).toBe(1);
    expect(DEFAULT_EXTERIOR.mode).toBe('SUN');
    expect(resolveExterior({ preset: 'DAYLIGHT', fixtureItemId: null })).toMatchObject({
      intensity: 1,
      color: '#fff6e6',
      direction: [0.45, 0.82, 0.35],
      sunIntensity: 1.6,
      mode: 'SUN', // task 12: a legacy scene with no `exterior` at all is never a moon
    });
    expect(resolveExterior({ preset: 'WARM_EVENING', fixtureItemId: null })).toMatchObject({
      color: '#ffd9a8',
      direction: [0.78, 0.3, 0.55],
      sunIntensity: 0.4,
      mode: 'SUN',
    });
    expect(resolveExterior({ preset: 'COOL_WHITE', fixtureItemId: null })).toMatchObject({
      color: '#e8f0ff',
      direction: [0.35, 0.88, -0.3],
      sunIntensity: 1.1,
      mode: 'SUN',
    });
    expect(resolveExterior({ preset: 'DIM', fixtureItemId: null })).toMatchObject({
      color: '#c9c9d8',
      direction: [-0.4, 0.55, -0.7],
      sunIntensity: 0.15,
      mode: 'SUN',
    });
  });

  it('resolves exterior colour and clamps editable values defensively', () => {
    const exterior = resolveExterior({
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 370, elevation: 1, intensity: 4, colorTemp: 2700 },
    } as SceneDocument['lighting']);
    expect(exterior).toMatchObject({
      azimuth: 360,
      elevation: 5,
      intensity: 3,
      color: kelvinToHex(2700),
      mode: 'SUN', // an exterior block without its own `mode` still defaults to SUN
    });
    expect(exterior.sunIntensity).toBeCloseTo(4.8);
  });

  it('carries an explicit MOON mode through, independent of azimuth/elevation/colour (§12)', () => {
    const moon = resolveExterior({
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 120, elevation: 30, intensity: NIGHT_PRESET.intensity, colorTemp: NIGHT_PRESET.colorTemp, mode: 'MOON' },
    } as SceneDocument['lighting']);
    expect(moon.mode).toBe('MOON');
    expect(moon.intensity).toBeCloseTo(NIGHT_PRESET.intensity);
    expect(moon.color).toBe(kelvinToHex(NIGHT_PRESET.colorTemp));

    // Switching back to SUN (mode alone, azimuth/elevation untouched) reports SUN again.
    const sun = resolveExterior({
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 120, elevation: 30, intensity: DAY_PRESET.intensity, mode: 'SUN' },
    } as SceneDocument['lighting']);
    expect(sun.mode).toBe('SUN');
    expect(sun.azimuth).toBe(120); // the sun's own position is never reset by a mode switch
  });
});

describe('fixture glow and the lit set (CV2-14b/d)', () => {
  const spots = new Map([
    ...fixtures,
    [
      'spot',
      { productId: 'spot', fixtureType: 'SPOT' as const, width: 0.1, depth: 0.1, height: 0.05, anchorType: 'CEILING' as const },
    ],
    [
      'flush',
      { productId: 'flush', fixtureType: 'PENDANT' as const, width: 0.4, depth: 0.4, height: 0.12, anchorType: 'CEILING' as const },
    ],
    [
      'plain',
      { productId: 'plain', fixtureType: 'NONE' as const, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' as const },
    ],
  ]);
  const input = (items: SceneDocument['items'], lighting: SceneDocument['lighting'], tier: 'desktop' | 'touch' = 'desktop') => ({
    room,
    scene: scene(items, lighting),
    fixtures: spots,
    budget: lightBudget(tier),
  });

  it('every type has a glow strength; NONE has none; a fan category glows less than its type', () => {
    for (const type of Object.keys(FIXTURE_PROFILES) as (keyof typeof FIXTURE_PROFILES)[]) {
      expect(FIXTURE_PROFILES[type].glow).toBeGreaterThanOrEqual(0);
      expect(FIXTURE_PROFILES[type].glow).toBeLessThanOrEqual(1);
    }
    expect(FIXTURE_PROFILES.NONE.glow).toBe(0);
    expect(fixtureGlow('PENDANT')).toBe(FIXTURE_PROFILES.PENDANT.glow);
    expect(fixtureGlow('PENDANT', 'tavan-vantilatoru')).toBe(FIXTURE_GLOW_BY_CATEGORY['tavan-vantilatoru']);
    expect(fixtureGlow('PENDANT', 'tavan-vantilatoru')).toBeLessThan(fixtureGlow('PENDANT', 'plafonyer'));
    // A category override never raises a type's glow.
    expect(fixtureGlow('NONE', 'tavan-vantilatoru')).toBe(0);
    expect(fixtureGlow('TABLE_LAMP', 'tavan-vantilatoru')).toBeLessThanOrEqual(FIXTURE_PROFILES.TABLE_LAMP.glow);
  });

  it('fixtureEmission follows on/off, brightness (0..3 on diffusers, 0..1 on body maps) and colour temperature', () => {
    expect(fixtureEmission('FLOOR_LAMP', undefined)).toEqual({
      on: true,
      color: '#fff2d6',
      strength: FIXTURE_PROFILES.FLOOR_LAMP.glow,
      brightness: 1,
    });
    expect(fixtureEmission('FLOOR_LAMP', undefined, { on: false })).toMatchObject({ on: false, strength: 0 });
    expect(fixtureEmission('NONE', undefined)).toMatchObject({ on: false, strength: 0 });
    expect(fixtureEmission('FLOOR_LAMP', undefined, { intensity: 0.5 }).strength).toBeCloseTo(FIXTURE_PROFILES.FLOOR_LAMP.glow * 0.5);
    expect(fixtureEmission('FLOOR_LAMP', undefined, { intensity: 0.5 }).brightness).toBe(0.5);
    expect(fixtureEmission('FLOOR_LAMP', undefined, { intensity: 3 }).brightness).toBe(3);
    expect(fixtureEmission('FLOOR_LAMP', undefined, { on: false }).brightness).toBe(0);
    expect(fixtureEmission('CHANDELIER', undefined, { intensity: 3 }).strength).toBeLessThanOrEqual(1);
    expect(fixtureEmission('FLOOR_LAMP', undefined, { colorTemp: 2700 }).color).toBe(kelvinToHex(2700));
  });

  it('litFixtureIds: off, NONE and over-budget fixtures are excluded; a PENDANT flush mount counts and outranks lamps', () => {
    const items = [
      fixture('chandelier', 'chandelier', 3, 2.05, 2.5),
      fixture('flush', 'flush', 3.2, 2.58, 2.5),
      fixture('plain', 'plain', 3, 0, 2.5),
      fixture('off', 'floor', 3, 0, 2.6),
      ...Array.from({ length: 6 }, (_, i) => fixture(`floor-${i}`, 'floor', 1 + i * 0.4, 0, 1)),
    ];
    const ids = litFixtureIds(
      input(items, {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: [{ itemId: 'off', on: false, intensity: 1 }],
      }),
    );
    expect(ids.size).toBe(INTERIOR_SLOTS);
    expect(ids.has('chandelier')).toBe(true);
    expect(ids.has('flush')).toBe(true);
    expect(ids.has('plain')).toBe(false);
    expect(ids.has('off')).toBe(false);
    // 6 slots: chandelier, flush, then the four floor lamps nearest the room centre (x 1..3: floor-3, -4, -5, -2); the last two only glow.
    expect([...ids].sort()).toEqual(['chandelier', 'floor-2', 'floor-3', 'floor-4', 'floor-5', 'flush']);
  });

  it('the lit set is the same on both device tiers (slots do not depend on the tier)', () => {
    const items = Array.from({ length: 9 }, (_, i) => fixture(`floor-${i}`, 'floor', 1 + i * 0.3, 0, 1));
    const lighting = { preset: 'DAYLIGHT', fixtureItemId: null } as SceneDocument['lighting'];
    expect([...litFixtureIds(input(items, lighting, 'touch'))].sort()).toEqual(
      [...litFixtureIds(input(items, lighting, 'desktop'))].sort(),
    );
  });

  it('pins the priority order the Lamps panel sentence states: legacy lamp, then chandelier > pendant > spot > floor > table > sconce > LED strip, then nearest the room centre', () => {
    const dims = (fixtureType: FixtureType) => ({ productId: fixtureType, fixtureType, width: 0.3, depth: 0.3, height: 0.3, anchorType: 'FLOOR' as const });
    const types: FixtureType[] = ['LED_STRIP', 'SCONCE', 'TABLE_LAMP', 'FLOOR_LAMP', 'SPOT', 'PENDANT', 'CHANDELIER'];
    const all = new Map(types.map((type) => [type, dims(type)]));
    // Room centre is (3, 2.5); the types are placed so that distance would give the OPPOSITE order (LED nearest).
    const items = types.map((type, index) => fixture(type, type, 3 + index * 0.4, 1, 2.5));
    const order = (legacy: string | null, list = items) =>
      resolveFixtureLights({
        room,
        scene: scene(list, { preset: 'DAYLIGHT', fixtureItemId: legacy }),
        fixtures: all,
        budget: lightBudget('desktop'),
      }).map((light) => light.itemId);
    expect(order(null)).toEqual(['CHANDELIER', 'PENDANT', 'SPOT', 'FLOOR_LAMP', 'TABLE_LAMP', 'SCONCE']);
    // The legacy priority lamp comes first and takes a slot from the lowest-ranked one.
    expect(order('LED_STRIP')).toEqual(['LED_STRIP', 'CHANDELIER', 'PENDANT', 'SPOT', 'FLOOR_LAMP', 'TABLE_LAMP']);
    // Within a type, the lamp nearest the room centre lights first (distance is measured from the light position).
    const two = [fixture('far', 'FLOOR_LAMP', 5.5, 0, 0.5), fixture('near', 'FLOOR_LAMP', 3.1, 0, 2.5)];
    expect(order(null, two)).toEqual(['near', 'far']);
  });
});

describe('CV2-16a PANEL and LINEAR lights, spot merge', () => {
  const ceilingDims = (productId: string, fixtureType: FixtureType, width: number, depth: number, height = 0.04) => ({
    productId,
    fixtureType,
    width,
    depth,
    height,
    anchorType: 'CEILING' as const,
  });
  const dims = new Map([
    ...fixtures,
    ['panel', ceilingDims('panel', 'PANEL', 0.6, 0.6)],
    ['batten-short', ceilingDims('batten-short', 'LINEAR', 1.1, 0.08)],
    ['batten-long', ceilingDims('batten-long', 'LINEAR', 1.5, 0.08)],
    ['batten-deep', ceilingDims('batten-deep', 'LINEAR', 0.08, 1.5)],
  ]);
  const at = (id: string, productId: string, x: number, z: number, rotationY = 0) => ({
    ...fixture(id, productId, x, 2.68, z),
    anchor: 'CEILING' as const,
    rotationY,
  });
  const resolveWith = (items: SceneDocument['items'], lighting: Partial<SceneDocument['lighting']> = {}, tier: 'desktop' | 'touch' = 'desktop') =>
    resolveFixtureLights({
      room,
      scene: scene(items, { preset: 'DAYLIGHT', fixtureItemId: null, ...lighting } as SceneDocument['lighting']),
      fixtures: dims,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget(tier),
    });

  it('profiles: PANEL and LINEAR emit, glow, and hang flush (no height factor)', () => {
    expect(FIXTURE_PROFILES.PANEL).toEqual({ heightFactor: 0, offsetY: -0.02, offsetOut: 0, gain: 0.8, distance: 7, shadowRank: 2, glow: 0.6 });
    expect(FIXTURE_PROFILES.LINEAR).toEqual({ heightFactor: 0, offsetY: -0.02, offsetOut: 0, gain: 0.6, distance: 5, shadowRank: 3, glow: 0.5 });
    expect(fixtureEmission('PANEL', undefined).on).toBe(true);
    expect(fixtureGlow('LINEAR')).toBe(0.5);
    expect(CEILING_PROXY_TYPES.has('PANEL')).toBe(true);
    expect(CEILING_PROXY_TYPES.has('LINEAR')).toBe(true);
  });

  it('PANEL is one downward cone of 60°, soft edge 0.6, with its footprint as the emitting area', () => {
    const [panel] = resolveWith([at('p', 'panel', 2, 2, 0.3)]);
    expect(panel).toMatchObject({ itemId: 'p', fixtureType: 'PANEL', penumbra: PANEL_PENUMBRA, target: [2, 0, 2] });
    expect(panel!.angle).toBeCloseTo((PANEL_ANGLE_DEG * Math.PI) / 180);
    expect(panel!.position[1]).toBeCloseTo(2.66);
    expect(panel!.intensity).toBeCloseTo(8);
    expect(panel!.area).toEqual({ width: 0.6, height: 0.6, rotationY: 0.3, facing: 'down' });
    expect(panel!.members).toBeUndefined();
  });

  it('the spot form follows angle/target, not the SPOT type; SPOT keeps the default penumbra (no field)', () => {
    const lights = resolveWith([at('s', 'spot', 2, 2), at('p', 'panel', 4, 2), at('c', 'chandelier', 3, 2.5)]);
    const byId = new Map(lights.map((l) => [l.itemId, l]));
    expect(byId.get('s')!.angle).toBeDefined();
    expect(byId.get('s')!.penumbra).toBeUndefined();
    expect(byId.get('p')!.angle).toBeDefined();
    expect(byId.get('c')!.angle).toBeUndefined();
    expect(byId.get('c')!.target).toBeUndefined();
  });

  it(`LINEAR: one light at the centre below ${LINEAR_SPLIT_LENGTH} m, else two at ±¼ length along the body, each half as bright`, () => {
    const [short, ...noMore] = resolveWith([at('a', 'batten-short', 2, 2)]);
    expect(noMore).toEqual([]);
    expect(short).toMatchObject({ itemId: 'a', slot: 0, target: [2, 0, 2], area: { width: 1.1, height: 0.08, rotationY: 0, facing: 'down' } });
    expect(short!.intensity).toBeCloseTo(6);
    const halves = resolveWith([at('b', 'batten-long', 2, 2)]);
    expect(halves.map((l) => [l.itemId, l.slot])).toEqual([
      ['b', 0],
      ['b', 1],
    ]);
    expect(halves.map((l) => l.position[0])).toEqual([2 - 0.375, 2 + 0.375]);
    expect(halves.every((l) => l.position[2] === 2)).toBe(true);
    expect(halves.every((l) => Math.abs(l.intensity - 3) < 1e-9)).toBe(true);
    expect(halves[0]!.area).toEqual({ width: 0.75, height: 0.08, rotationY: 0, facing: 'down' });
    // Turned 90° about Y, the long axis (local X) runs along world -Z.
    const turned = resolveWith([at('t', 'batten-long', 2, 2, Math.PI / 2)]);
    expect(turned[0]!.position[0]).toBeCloseTo(2);
    expect(turned[0]!.position[2]).toBeCloseTo(2 + 0.375);
    expect(turned[1]!.position[2]).toBeCloseTo(2 - 0.375);
    // A body that is long in depth splits along local Z.
    const deep = resolveWith([at('d', 'batten-deep', 2, 2)]);
    expect(deep.map((l) => l.position[2])).toEqual([2 - 0.375, 2 + 0.375]);
    expect(deep[0]!.area).toEqual({ width: 0.08, height: 0.75, rotationY: 0, facing: 'down' });
  });

  it('LINEAR halves are keyed by slot; if the cut keeps one half the item is still lit', () => {
    const chandeliers = Array.from({ length: 5 }, (_, i) => at(`c${i}`, 'chandelier', 1 + i, 1));
    const lights = resolveWith([...chandeliers, at('b', 'batten-long', 3, 2.5)]);
    expect(lights).toHaveLength(INTERIOR_SLOTS);
    expect(lights.map((l) => l.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(lights.filter((l) => l.itemId === 'b')).toHaveLength(1);
    expect(litIdsOf(lights).has('b')).toBe(true);
  });

  it('merges 22 spots into 6 lights with all 22 lit; merged lights are brighter (√n) and wider (+10°, ≤ 90°)', () => {
    // Six groups of spots, 3 m apart; each group lies within 1 m.
    const centres: [number, number][] = [[1, 1], [4, 1], [7, 1], [1, 4], [4, 4], [7, 4]];
    const sizes = [4, 4, 4, 4, 3, 3];
    const items = centres.flatMap(([x, z], g) =>
      Array.from({ length: sizes[g]! }, (_, i) => at(`s${g}-${i}`, 'spot', x + (i % 2) * 0.5, z + Math.floor(i / 2) * 0.5)),
    );
    expect(items).toHaveLength(22);
    for (const tier of ['desktop', 'touch'] as const) {
      const lights = resolveWith(items, {}, tier);
      expect(lights).toHaveLength(6);
      expect(litIdsOf(lights).size).toBe(22);
      for (const light of lights) {
        expect(light.fixtureType).toBe('SPOT');
        const n = light.members!.length;
        expect(light.intensity).toBeCloseTo(9 * Math.sqrt(n));
        expect(light.angle).toBeCloseTo(((SPOT_DEFAULT_ANGLE_DEG + 10) * Math.PI) / 180);
        expect(light.target).toEqual([light.position[0], 0, light.position[2]]);
      }
      expect(
        litFixtureIds({
          room,
          scene: scene(items, { preset: 'DAYLIGHT', fixtureItemId: null }),
          fixtures: dims,
          budget: lightBudget(tier),
        }).size,
      ).toBe(22);
    }
    const capped = resolveWith(items, { fixtures: items.map((i) => ({ itemId: i.id, angle: 88 })) });
    for (const light of capped) expect(light.angle).toBeCloseTo(Math.PI / 2);
  });

  it('never absorbs the legacy fixture item into a cluster; other types never merge', () => {
    const spots = Array.from({ length: 8 }, (_, i) => at(`s${i}`, 'spot', 2 + (i % 4) * 0.3, 2 + Math.floor(i / 4) * 0.3));
    const lights = resolveWith(spots, { fixtureItemId: 's3' });
    const legacy = lights.find((l) => l.itemId === 's3')!;
    expect(legacy.slot).toBe(0);
    expect(legacy.members).toBeUndefined();
    for (const light of lights) expect(light.members ?? []).not.toContain('s3');
    expect(litIdsOf(lights).size).toBe(8);
    const lamps = Array.from({ length: 8 }, (_, i) => at(`c${i}`, 'chandelier', 2 + i * 0.1, 2));
    const unmerged = resolveWith(lamps);
    expect(unmerged).toHaveLength(6);
    expect(unmerged.every((l) => l.members === undefined)).toBe(true);
  });

  it('a scene with no more lights than slots resolves byte-identically to the pre-CV2-16a rule (no merge, no new fields)', () => {
    const items = [
      at('s1', 'spot', 2, 2),
      at('s2', 'spot', 2.2, 2),
      fixture('c', 'chandelier', 3, 2.05, 2.5),
      fixture('f', 'floor', 1, 0, 1),
    ];
    const lights = resolveWith(items, { fixtures: [{ itemId: 's2', angle: 40, intensity: 2 }] });
    const legacyShape = (l: ResolvedLight) =>
      JSON.stringify({
        itemId: l.itemId,
        slot: l.slot,
        fixtureType: l.fixtureType,
        position: l.position,
        color: l.color,
        intensity: l.intensity,
        distance: l.distance,
        decay: l.decay,
        castShadow: l.castShadow,
        ...(l.fixtureType === 'SPOT' ? { angle: l.angle, target: l.target } : {}),
      });
    expect(lights).toHaveLength(4);
    for (const light of lights) expect(JSON.stringify(light)).toBe(legacyShape(light));
    expect(lights.find((l) => l.itemId === 's1')!.position).toEqual([2, 2.66, 2]);
  });

  it('minimal merge: only until the lights fit, nearest pairs first (7 at 0.5 m, 7 at 0.9 m, 8 at 0.6 m → exactly 6 real lights)', () => {
    for (const [count, gap] of [
      [7, 0.5],
      [7, 0.9],
      [8, 0.6],
    ] as const) {
      const row = Array.from({ length: count }, (_, i) => at(`r${i}`, 'spot', 0.5 + i * gap, 2));
      const lights = resolveWith(row);
      expect(lights, `${count} at ${gap} m`).toHaveLength(6);
      expect(litIdsOf(lights).size).toBe(count);
      const merged = lights.filter((l) => l.members);
      expect(merged.reduce((n, l) => n + l.members!.length, 0) - merged.length).toBe(count - 6);
      // Every member stays within the merge radius of its light.
      for (const light of merged)
        for (const id of light.members!) {
          const member = row.find((r) => r.id === id)!;
          expect(Math.hypot(member.position.x - light.position[0], member.position.z - light.position[2])).toBeLessThanOrEqual(1.5);
        }
    }
    // Lights that fit are never clustered, however close.
    const six = Array.from({ length: 6 }, (_, i) => at(`f${i}`, 'spot', 1 + i * 0.2, 2));
    expect(resolveWith(six).every((l) => l.members === undefined)).toBe(true);
    // Two spots more than 1.5 m apart never merge: the cut applies.
    const far = Array.from({ length: 7 }, (_, i) => at(`d${i}`, 'spot', 0.5 + i * 1.6, 2));
    const cut = resolveWith(far);
    expect(cut).toHaveLength(6);
    expect(cut.every((l) => l.members === undefined)).toBe(true);
  });

  it('a WALL LINEAR splits along the wall and faces the room along the wall\'s inward normal', () => {
    // Wall 0 of the room runs from (0,0) to (6,0): its inward normal is +Z. The stored rotation is ignored for a wall item.
    const wallDims = new Map([...dims, ['wall-batten', { ...ceilingDims('wall-batten', 'LINEAR', 1.5, 0.08, 0.06), anchorType: 'WALL' as const }]]);
    const wallItem = { ...fixture('w', 'wall-batten', 3, 2.2, 0.04, 0), rotationY: 1.0 };
    const lights = resolveFixtureLights({
      room,
      scene: scene([wallItem], { preset: 'DAYLIGHT', fixtureItemId: null }),
      fixtures: wallDims,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    expect(lights).toHaveLength(2);
    expect(lights.map((l) => l.position[0])).toEqual([3 - 0.375, 3 + 0.375]);
    for (const light of lights) {
      expect(light.position[2]).toBeCloseTo(0.04);
      expect(light.target![0]).toBeCloseTo(light.position[0]);
      expect(light.target![1]).toBeCloseTo(light.position[1]);
      expect(light.target![2]).toBeGreaterThan(light.position[2] + 1);
      expect(light.area).toMatchObject({ width: 0.75, height: 0.06, facing: 'room' });
      expect(light.area!.rotationY).toBeCloseTo(0);
    }
  });

  it('a room-facing (WALL) PANEL face sits at the body\'s mid-height: a 60 cm panel hung at 1.4 m has its centre at 1.7 m', () => {
    const wallDims = new Map([...dims, ['wall-panel', { ...ceilingDims('wall-panel', 'PANEL', 0.6, 0.04, 0.6), anchorType: 'WALL' as const }]]);
    const [light] = resolveFixtureLights({
      room,
      scene: scene([fixture('wp', 'wall-panel', 3, 1.4, 0.02, 0)], { preset: 'DAYLIGHT', fixtureItemId: null }),
      fixtures: wallDims,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
    expect(light!.position[1]).toBeCloseTo(1.7);
    expect(light!.target![1]).toBeCloseTo(1.7);
    expect(light!.area).toMatchObject({ width: 0.6, height: 0.6, facing: 'room' });
  });

  it('the capture fixture types are a subset of FixtureType (the capture schema is unchanged)', () => {
    const prisma = readFileSync(resolve(__dirname, '../../../apps/api/prisma/schema.prisma'), 'utf8');
    const values = prisma.match(/enum FixtureType\s*\{([^}]+)\}/)![1]!.trim().split(/\s+/);
    expect(Object.keys(FIXTURE_PROFILES).sort()).toEqual([...values].sort());
    for (const type of CaptureFixtureTypeSchema.options) expect(values).toContain(type);
    expect(CaptureFixtureTypeSchema.options).not.toContain('PANEL');
    expect(CaptureFixtureTypeSchema.options).not.toContain('LINEAR');
  });
});
type ResolvedLight = ReturnType<typeof resolveFixtureLights>[number];
describe('interior base light (task 57-A)', () => {
  it('is low, neutral, and dimmer at night', () => {
    expect(interiorBaseIntensity('SUN')).toBe(INTERIOR_BASE_DAY);
    expect(interiorBaseIntensity('MOON')).toBe(INTERIOR_BASE_NIGHT);
    expect(INTERIOR_BASE_NIGHT).toBeLessThan(INTERIOR_BASE_DAY);
    expect(INTERIOR_BASE_DAY).toBeLessThan(0.3);
    expect(INTERIOR_BASE_COLOR).toBe('#ffffff');
  });
});

describe('windowFillLights (task 57-A)', () => {
  const box: RoomDocument = {
    ...room,
    floorPolygon: [
      [0, 0],
      [8, 0],
      [8, 6],
      [0, 6],
    ],
    openings: [],
  };
  const opening = (
    id: string,
    type: 'WINDOW' | 'DOOR' | 'OPENING',
    wallIndex: number,
    offset = 1,
    width = 1,
    height = 1.2,
  ): RoomDocument['openings'][number] => ({
    id,
    wallIndex,
    type,
    width,
    height,
    sillHeight: type === 'WINDOW' ? 0.9 : 0,
    offset,
    swing: type === 'DOOR' ? 'INWARD_LEFT' : 'NONE',
  });
  // Sun due -z (azimuth 0), 45° high: wall 0 (z = 0) faces it.
  const sun = resolveExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
  const sc = (extra: Partial<SceneDocument> = {}) => ({ ...scene([], { preset: 'DAYLIGHT' }), ...extra });

  it('a sealed room gets no fill', () => {
    expect(windowFillLights(box, sc(), sun, { max: 6 })).toEqual([]);
  });

  it('places the fill just inside the opening, facing into the room, sized like it', () => {
    const r = { ...box, openings: [opening('w', 'WINDOW', 0, 3, 2, 1.4)] };
    const [fill] = windowFillLights(r, sc(), sun, { max: 6 });
    const wall = wallsOf(r.floorPolygon)[0]!;
    expect(fill!.width).toBe(2);
    expect(fill!.height).toBe(1.4);
    expect(fill!.position[0]).toBeCloseTo(4);
    expect(fill!.position[1]).toBeCloseTo(0.9 + 0.7);
    expect(fill!.position[2]).toBeCloseTo(wall.inwardNormal[1] * WINDOW_FILL_INSET);
    expect(fill!.direction).toEqual([wall.inwardNormal[0], 0, wall.inwardNormal[1]]);
    // A light's local −z turned by rotationY points along the inward normal.
    expect(-Math.sin(fill!.rotationY)).toBeCloseTo(wall.inwardNormal[0]);
    expect(-Math.cos(fill!.rotationY)).toBeCloseTo(wall.inwardNormal[1]);
  });

  it('scales with the exterior intensity and the facing, floored on the shaded side', () => {
    const r = { ...box, openings: [opening('front', 'WINDOW', 0), opening('back', 'WINDOW', 2)] };
    const fills = windowFillLights(r, sc(), sun, { max: 6 });
    const front = fills.find((f) => f.openingId === 'front')!;
    const back = fills.find((f) => f.openingId === 'back')!;
    expect(front.facing).toBeCloseTo(1);
    expect(front.intensity).toBeCloseTo(WINDOW_FILL_GAIN * sun.sunIntensity);
    expect(front.color).toBe(sun.color);
    expect(back.facing).toBe(WINDOW_FILL_MIN_FACING);
    expect(back.intensity).toBeCloseTo(WINDOW_FILL_GAIN * sun.sunIntensity * WINDOW_FILL_MIN_FACING);
    expect(back.color).toBe(SKY_FILL_COLOR);
    const side = windowFillLights({ ...box, openings: [opening('side', 'WINDOW', 1)] }, sc(), sun, { max: 6 });
    expect(side[0]!.facing).toBe(WINDOW_FILL_MIN_FACING);
  });

  it('uses the facing floor for a sun at the zenith', () => {
    const zenith = resolveExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 0, elevation: 90, intensity: 1 } });
    const fills = windowFillLights({ ...box, openings: [opening('w', 'WINDOW', 0)] }, sc(), zenith, { max: 6 });
    expect(fills[0]!.facing).toBe(WINDOW_FILL_MIN_FACING);
  });

  it('is empty when the exterior light is off', () => {
    const off = resolveExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 0, elevation: 45, intensity: 0 } });
    expect(windowFillLights({ ...box, openings: [opening('w', 'WINDOW', 0)] }, sc(), off, { max: 6 })).toEqual([]);
  });

  it('caps the count, largest area × facing first', () => {
    const r = {
      ...box,
      openings: [
        opening('small-front', 'WINDOW', 0, 0.2, 0.6, 0.6),
        opening('big-front', 'WINDOW', 0, 2, 2, 1.4),
        opening('big-back', 'WINDOW', 2, 2, 2, 1.4),
      ],
    };
    expect(windowFillLights(r, sc(), sun, { max: 2 }).map((f) => f.openingId)).toEqual(['big-front', 'big-back']);
    expect(windowFillLights(r, sc(), sun, { max: 0 })).toEqual([]);
  });

  it('lets light through doors only when glazed or open, and through every passage', () => {
    const r = {
      ...box,
      openings: [
        opening('plain', 'DOOR', 0, 0.2),
        opening('glazed', 'DOOR', 0, 1.4),
        opening('product', 'DOOR', 0, 2.6),
        opening('glass-product', 'DOOR', 0, 3.8),
        opening('open', 'DOOR', 0, 5),
        opening('passage', 'OPENING', 1, 1),
      ],
    };
    const s = sc({
      openings: [
        { openingId: 'plain', style: 'PANEL' },
        { openingId: 'glazed', style: 'GLAZED' },
        // A fitted product's own glass decides, not the procedural style left behind.
        { openingId: 'product', style: 'GLAZED', productId: '00000000-0000-4000-8000-000000000001' },
        { openingId: 'glass-product', productId: '00000000-0000-4000-8000-000000000002' },
      ],
    });
    const ids = windowFillLights(r, s, sun, {
      max: 8,
      glazedOpenings: new Map([['glass-product', 0.2]]),
      openDoors: { open: true },
    })
      .map((f) => f.openingId)
      .sort();
    expect(ids).toEqual(['glass-product', 'glazed', 'open', 'passage']);
    // The web's resolved fitted set overrides the raw product id (a delisted product falls back).
    const fallback = windowFillLights(r, s, sun, { max: 8, fittedOpeningIds: new Set() }).map((f) => f.openingId);
    expect(fallback).toContain('product');
  });

  it('dims a window with a curtain hanging over it from a rail', () => {
    const r = { ...box, openings: [opening('w', 'WINDOW', 0, 3, 2, 1.4)] };
    const curtain = fixture('c1', 'curtain', 4, 0, 0.22, 0);
    const rails = [{ id: 'r1', wallIndex: 0, offset: 2.85, length: 2.3, height: 2.45 }];
    const base = windowFillLights(r, sc({ items: [curtain], curtainRails: rails }), sun, { max: 6 })[0]!;
    const covered = windowFillLights(r, sc({ items: [curtain], curtainRails: rails }), sun, {
      max: 6,
      curtains: new Map([['c1', 1.4]]),
    })[0]!;
    expect(covered.intensity).toBeCloseTo(base.intensity * WINDOW_FILL_CURTAIN_FACTOR);
    // Off the rail, or beside the window, it does not count.
    const offRail = windowFillLights(r, sc({ items: [curtain] }), sun, { max: 6, curtains: new Map([['c1', 1.4]]) })[0]!;
    expect(offRail.intensity).toBeCloseTo(base.intensity);
    const aside = { ...curtain, position: { x: 7.5, y: 0, z: 0.22 } };
    const wideRails = [{ id: 'r1', wallIndex: 0, offset: 2.85, length: 5, height: 2.45 }];
    const beside = windowFillLights(r, sc({ items: [aside], curtainRails: wideRails }), sun, {
      max: 6,
      curtains: new Map([['c1', 1]]),
    })[0]!;
    expect(beside.intensity).toBeCloseTo(base.intensity);
  });

  it('desktop gets more fill slots than touch', () => {
    expect(maxWindowFills('desktop')).toBe(4);
    expect(maxWindowFills('touch')).toBe(2);
  });

  it('mounts fill slots in buckets of 0, 2 and 4, capped by the tier', () => {
    expect([0, 1, 2, 3, 4, 7].map((n) => windowFillSlots(n, 4))).toEqual([0, 2, 2, 4, 4, 4]);
    expect([0, 1, 2, 3].map((n) => windowFillSlots(n, 2))).toEqual([0, 2, 2, 2]);
    expect(windowFillSlots(3, 0)).toBe(0);
  });

  it("scales a shut glazed door product's fill by its glass share, floored, and not an open one", () => {
    const r = { ...box, openings: [opening('d', 'DOOR', 0, 1, 1, 2), opening('w', 'WINDOW', 0, 3, 1, 2)] };
    const s = sc({ openings: [{ openingId: 'd', productId: '00000000-0000-4000-8000-000000000001' }] });
    const fill = (share: number, open = false) =>
      windowFillLights(r, s, sun, { max: 4, glazedOpenings: new Map([['d', share]]), openDoors: { d: open } });
    const full = fill(0.5).find((f) => f.openingId === 'w')!.intensity;
    expect(fill(0.5).find((f) => f.openingId === 'd')!.intensity).toBeCloseTo(full * 0.5);
    expect(fill(0.05).find((f) => f.openingId === 'd')!.intensity).toBeCloseTo(full * GLAZED_DOOR_MIN_FILL);
    expect(fill(0.05, true).find((f) => f.openingId === 'd')!.intensity).toBeCloseTo(full);
  });

  it("an open sliding door never gets less fill than the shut one, for every mode (CV2-16g1b-1b-render)", () => {
    const r = { ...box, openings: [opening('d', 'DOOR', 0, 1, 1.8, 2), opening('w', 'WINDOW', 0, 3, 1, 2)] };
    const s = sc({ openings: [{ openingId: 'd', productId: '00000000-0000-4000-8000-000000000001' }] });
    const fill = (open: boolean, extra: Partial<Parameters<typeof windowFillLights>[3]> = {}) =>
      windowFillLights(r, s, sun, { max: 4, glazedOpenings: new Map([['d', 0.8]]), ...extra, openDoors: { d: open } });
    const of = (fills: ReturnType<typeof fill>, id: string) => fills.find((f) => f.openingId === id)!.intensity;
    const full = of(fill(false), 'w');
    // Hinged, barn and pocket (no open share): open is the full fill, above the shut 0.8 share.
    expect(of(fill(true), 'd')).toBeGreaterThanOrEqual(of(fill(false), 'd'));
    expect(of(fill(true), 'd')).toBeCloseTo(full);
    // A sürme: the open share (`openGlazedShare` = 0.9 here) is between the shut share and full.
    const open = { openGlazedOpenings: new Map([['d', 0.9]]) };
    expect(of(fill(true, open), 'd')).toBeCloseTo(full * 0.9);
    expect(of(fill(true, open), 'd')).toBeGreaterThanOrEqual(of(fill(false, open), 'd'));
    expect(of(fill(false, open), 'd')).toBeCloseTo(full * 0.8);
    // A caller's open share below the shut one is lifted to it: opening never lowers the fill.
    const low = { openGlazedOpenings: new Map([['d', 0.4]]) };
    expect(of(fill(true, low), 'd')).toBeCloseTo(full * 0.8);
    expect(of(fill(true, low), 'd')).toBeGreaterThanOrEqual(of(fill(false, low), 'd'));
    // The floor still applies when both are tiny, and stays under the shut fill.
    const tiny = windowFillLights(r, s, sun, { max: 4, glazedOpenings: new Map([['d', 0.01]]), openGlazedOpenings: new Map([['d', 0.02]]), openDoors: { d: true } });
    expect(of(tiny, 'd')).toBeCloseTo(full * GLAZED_DOOR_MIN_FILL);
  });
});
