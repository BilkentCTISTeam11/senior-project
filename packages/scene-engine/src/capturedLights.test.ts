import { describe, expect, it } from 'vitest';
import { type CapturedObject, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID } from './defaultSpotProduct';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { estimateIlluminance } from './defaultSpots';
import { goldenScenarios } from './lightingGoldenKit';
import {
  CAPTURED_SPOT_DEDUPE_XZ,
  emittingCapturedLights,
  MAX_CAPTURED_LIGHTS,
  capturedFixtureOn,
  capturedLightInsideBeam,
  capturedLightType,
  FIXTURE_PROFILES,
  type FixtureDims,
  lightBudget,
  litFixtureIds,
  resolveFixtureLights,
} from './lighting';

const baseRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const object = (
  id: string,
  category: string,
  x: number,
  y: number,
  z: number,
  height = 0.6,
  extra: Partial<CapturedObject> = {},
): CapturedObject => ({
  id,
  category,
  width: 0.6,
  depth: 0.6,
  height,
  position: { x, y, z },
  rotationY: 0,
  visible: true,
  userCorrected: false,
  ...extra,
});
const withObjects = (...objects: CapturedObject[]): RoomDocument => ({
  ...baseRoom,
  capturedObjects: objects,
});
const sceneOf = (
  items: SceneDocument['items'] = [],
  lighting: Partial<SceneDocument['lighting']> = {},
  extra: Partial<SceneDocument> = {},
): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...lighting },
  ...extra,
});
const item = (
  id: string,
  productId: string,
  x: number,
  y: number,
  z: number,
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});
const dims = (
  productId: string,
  fixtureType: FixtureDims['fixtureType'],
): [string, FixtureDims] => [
  productId,
  { productId, fixtureType, width: 0.5, depth: 0.5, height: 0.5, anchorType: 'CEILING' },
];
const fixtures = new Map([
  dims('lamp', 'CHANDELIER'),
  dims(DEFAULT_SPOT_PRODUCT_ID, 'SPOT'),
  dims('spot2', 'SPOT'),
]);
const resolve = (room: RoomDocument, scene: SceneDocument, tier: 'desktop' | 'touch' = 'desktop') =>
  resolveFixtureLights({
    room,
    scene,
    fixtures,
    defaults: { color: '#fff2d6', intensity: 10 },
    budget: lightBudget(tier),
  });

describe('captured lights (M9-1c2-c)', () => {
  it('maps lighting keys to profiles and ignores everything else', () => {
    expect(capturedLightType({ category: 'lighting.chandelier' })).toBe('CHANDELIER');
    expect(capturedLightType({ category: 'lighting.pendant' })).toBe('PENDANT');
    expect(capturedLightType({ category: 'lighting.spotlight' })).toBe('SPOT');
    expect(capturedLightType({ category: 'lighting.wall_sconce' })).toBe('SCONCE');
    expect(capturedLightType({ category: 'lighting.floor_lamp' })).toBe('FLOOR_LAMP');
    expect(capturedLightType({ category: 'lighting.table_lamp' })).toBe('TABLE_LAMP');
    expect(capturedLightType({ category: 'lighting.track' })).toBeUndefined();
    expect(capturedLightType({ category: 'lighting.ceiling' })).toBeUndefined();
    expect(capturedLightType({ category: 'seating.sofa' })).toBeUndefined();
  });

  it('leaves a design without captured lights byte-identical', () => {
    const scene = sceneOf([item('i', 'lamp', 3, 2.2, 2.5)]);
    const without = resolve(baseRoom, scene);
    const sofa = resolve(withObjects(object('s', 'seating.sofa', 1, 0, 1)), scene);
    expect(sofa).toEqual(without);
    expect(JSON.stringify(sofa)).toBe(JSON.stringify(without));
  });

  it('emits a chandelier from the box bottom centre, castShadow false, as cap:<id>', () => {
    const lights = resolve(
      withObjects(object('c1', 'lighting.chandelier', 3, 1.9, 2.5, 0.7)),
      sceneOf(),
    );
    expect(lights).toHaveLength(1);
    expect(lights[0]).toMatchObject({
      itemId: 'cap:c1',
      fixtureType: 'CHANDELIER',
      castShadow: false,
      slot: 2,
    });
    expect(lights[0]!.position[0]).toBe(3);
    expect(lights[0]!.position[2]).toBe(2.5);
    expect(lights[0]!.position[1]).toBeCloseTo(1.9 + FIXTURE_PROFILES.CHANDELIER.offsetY);
    expect(lights[0]!.angle).toBeUndefined();
  });

  it('uses the SPOT profile without RECESS_ENABLED and aims it down', () => {
    const [light] = resolve(
      withObjects(object('s1', 'lighting.spotlight', 2, 2.6, 2, 0.08)),
      sceneOf(),
    );
    expect(light).toMatchObject({ itemId: 'cap:s1', fixtureType: 'SPOT' });
    expect(light!.angle).toBeGreaterThan(0);
    expect(light!.target).toEqual([2, 0, 2]);
    expect(light!.position[1]).toBeCloseTo(2.68);
  });

  it('skips replaced and hidden objects', () => {
    const room = withObjects(
      object('a', 'lighting.chandelier', 1, 1.9, 1),
      object('b', 'lighting.chandelier', 4, 1.9, 4),
      object('c', 'lighting.pendant', 2, 1.9, 2, 0.5, { visible: false }),
    );
    const scene = sceneOf(
      [item('prod', 'lamp', 1, 2, 1)],
      {},
      {
        capturedEdits: [
          { capturedId: 'a', replacedByItemId: 'prod' },
          { capturedId: 'b', hidden: true },
        ],
      },
    );
    expect(resolve(room, scene).map((l) => l.itemId)).toEqual(['prod']);
  });

  it('sorts after items: products and the legacy fixture keep the slots and shadows', () => {
    const items = [0, 1, 2, 3, 4, 5].map((n) => item(`i${n}`, 'lamp', 1 + n * 0.5, 2.2, 2.5));
    const room = withObjects(object('a', 'lighting.pendant', 3, 1.9, 2.5));
    const lights = resolve(room, sceneOf(items, { fixtureItemId: 'i3' }));
    expect(lights).toHaveLength(6);
    expect(lights.some((l) => l.itemId === 'cap:a')).toBe(false);
    expect(lights[0]!.itemId).toBe('i3');
    expect(lights[0]!.castShadow).toBe(true);
    const few = resolve(room, sceneOf(items.slice(0, 2)));
    expect(few.map((l) => l.itemId)).toEqual(['i1', 'i0', 'cap:a']);
    expect(few[2]!.castShadow).toBe(false);
    expect(few[0]!.castShadow).toBe(true);
  });

  it('hard-caps captured lights at 6 when slots allow it, nearest the room centre first', () => {
    const objects = Array.from({ length: 9 }, (_, n) =>
      object(`o${n}`, 'lighting.pendant', 3 + n * 0.1, 1.9, 2.5),
    );
    const ids = emittingCapturedLights({ room: withObjects(...objects), scene: sceneOf() }).map(
      (l) => l.id,
    );
    expect(ids).toHaveLength(MAX_CAPTURED_LIGHTS);
    expect(MAX_CAPTURED_LIGHTS).toBe(6);
    expect(ids[0]).toBe('cap:o0');
    expect(
      emittingCapturedLights({ room: withObjects(...objects), scene: sceneOf() }, { freeSlots: 2 }),
    ).toHaveLength(2);
  });

  it('keeps the slot-limited captured lights, nearest the room centre first', () => {
    const objects = Array.from({ length: 9 }, (_, n) =>
      object(`o${n}`, 'lighting.pendant', 3 + n * 0.3, 1.9, 2.5),
    );
    objects.push(object('far', 'lighting.pendant', 0.2, 1.9, 0.2));
    const lights = resolve(withObjects(...objects), sceneOf(), 'touch');
    expect(lights).toHaveLength(5); // touch: slots 1..5 (slot 0 is the shadow slot); desktop has 4
    expect(resolve(withObjects(...objects), sceneOf())).toHaveLength(4);
    expect(lights.every((l) => l.itemId.startsWith('cap:'))).toBe(true);
    expect(lights.some((l) => l.itemId === 'cap:far')).toBe(false);
    expect(lights[0]!.itemId).toBe('cap:o0');
  });

  it('does not merge captured spots with item spots (8 clustered item spots overflow the 6 slots and merge)', () => {
    const items = Array.from({ length: 8 }, (_, n) => item(`s${n}`, 'spot2', 1 + n * 0.1, 2.6, 2));
    const room = withObjects(object('cs', 'lighting.spotlight', 1.2, 2.6, 2, 0.05));
    const lights = resolve(room, sceneOf(items));
    expect(lights.some((l) => l.members && l.members.length > 1)).toBe(true); // the items did merge
    expect(lights.every((l) => !l.members?.includes('cap:cs'))).toBe(true);
    expect(lights.length).toBeLessThanOrEqual(6);
  });

  it('skips a captured spot within 0.3 m of an enabled default spot, and emits it when the default spot is off', () => {
    const room = withObjects(
      object('s1', 'lighting.spotlight', 2.2, 2.6, 2, 0.05),
      object('s2', 'lighting.spotlight', 4, 2.6, 4, 0.05),
    );
    const spots = [item('d1', DEFAULT_SPOT_PRODUCT_ID, 2, 2.6, 2)];
    const on = resolve(room, sceneOf(spots, { defaultSpotIds: ['d1'] }));
    expect(on.map((l) => l.itemId).sort()).toEqual(['cap:s2', 'd1']);
    const off = resolve(room, sceneOf(spots, { defaultSpotIds: ['d1'], defaultSpotsOn: false }));
    // the default-spots switch never toggles captured lights; the nearby captured spot is not hidden by an OFF default spot
    expect(off.map((l) => l.itemId).sort()).toEqual(['cap:s1', 'cap:s2']);
    const ownOff = resolve(
      room,
      sceneOf(spots, {
        defaultSpotIds: ['d1'],
        fixtures: [{ itemId: 'd1', on: false, intensity: 1 }],
      }),
    );
    expect(ownOff.map((l) => l.itemId).sort()).toEqual(['cap:s1', 'cap:s2']);
  });

  it('the default-spots switch alone leaves captured lights on', () => {
    const room = withObjects(object('c', 'lighting.chandelier', 3, 1.9, 2.5));
    const lights = resolve(
      room,
      sceneOf([item('d1', DEFAULT_SPOT_PRODUCT_ID, 1, 2.6, 1)], {
        defaultSpotIds: ['d1'],
        defaultSpotsOn: false,
      }),
    );
    expect(lights.map((l) => l.itemId)).toEqual(['cap:c']);
  });

  it('capturedLightsOn:false and a per-object cap:<id> override switch lights off, and the override scales them', () => {
    const room = withObjects(
      object('a', 'lighting.chandelier', 2, 1.9, 2),
      object('b', 'lighting.chandelier', 4, 1.9, 3),
    );
    expect(resolve(room, sceneOf([], { capturedLightsOn: false }))).toEqual([]);
    const one = resolve(
      room,
      sceneOf([], { fixtures: [{ itemId: 'cap:a', on: false, intensity: 1 }] }),
    );
    expect(one.map((l) => l.itemId)).toEqual(['cap:b']);
    expect(
      capturedFixtureOn(
        sceneOf([], { fixtures: [{ itemId: 'cap:a', on: false, intensity: 1 }] }),
        'a',
      ),
    ).toBe(false);
    expect(capturedFixtureOn(sceneOf(), 'a')).toBe(true);
    const base = resolve(room, sceneOf())[0]!.intensity;
    const dim = resolve(
      room,
      sceneOf([], { fixtures: [{ itemId: 'cap:a', on: true, intensity: 0.5 }] }),
    ).find((l) => l.itemId === 'cap:a')!;
    expect(dim.intensity).toBeCloseTo(base * 0.5);
  });

  it('never emits from inside a beam (ceiling-height guard)', () => {
    const inside = object('hi', 'lighting.chandelier', 3, 2.4, 2.5, 0.6);
    expect(capturedLightInsideBeam(baseRoom, inside)).toBe(true);
    expect(
      capturedLightInsideBeam(baseRoom, object('ok', 'lighting.chandelier', 3, 1.9, 2.5, 0.6)),
    ).toBe(false);
    expect(
      capturedLightInsideBeam(baseRoom, object('ok', 'lighting.chandelier', 3, 1.9, 2.5, 0.6), 0.5),
    ).toBe(true);
    expect(resolve(withObjects(inside), sceneOf())).toEqual([]);
  });

  it('starts captured lights at max(items, interiorShadows) so shadow slots never change', () => {
    const room = withObjects(object('a', 'lighting.pendant', 3, 1.9, 2.5));
    const slots = (n: number, tier: 'desktop' | 'touch') =>
      resolve(
        room,
        sceneOf(Array.from({ length: n }, (_, i) => item(`i${i}`, 'lamp', 1 + i, 2.2, 2.5))),
        tier,
      ).map((l) => [l.itemId, l.slot]);
    expect(slots(0, 'touch')).toEqual([['cap:a', 1]]);
    expect(slots(0, 'desktop')).toEqual([['cap:a', 2]]);
    expect(slots(3, 'desktop').at(-1)).toEqual(['cap:a', 3]);
    const itemsOnly = resolve(baseRoom, sceneOf([item('i0', 'lamp', 1, 2.2, 2.5)]));
    expect(resolve(room, sceneOf([item('i0', 'lamp', 1, 2.2, 2.5)])).slice(0, 1)).toEqual(
      itemsOnly,
    );
  });

  it('marks captured lights with captured:true (and item lights never)', () => {
    const lights = resolve(
      withObjects(object('a', 'lighting.pendant', 3, 1.9, 2.5)),
      sceneOf([item('i0', 'lamp', 1, 2.2, 2.5)]),
    );
    expect(lights.map((l) => l.captured)).toEqual([undefined, true]);
  });

  it('applies the beam guard only to ceiling types, with 0.15 m tolerance', () => {
    expect(
      resolve(withObjects(object('l', 'lighting.floor_lamp', 3, 2.4, 2.5, 0.6)), sceneOf()),
    ).toHaveLength(1);
    expect(
      resolve(withObjects(object('p', 'lighting.pendant', 3, 2.4, 2.5, 0.6)), sceneOf()),
    ).toEqual([]);
    expect(
      capturedLightInsideBeam(baseRoom, object('n', 'lighting.pendant', 3, 2.2, 2.5, 0.6)),
    ).toBe(false);
  });

  it('de-dupes a captured spot against a default spot at the 0.3 m boundary', () => {
    expect(CAPTURED_SPOT_DEDUPE_XZ).toBe(0.3);
    const spots = [item('d1', DEFAULT_SPOT_PRODUCT_ID, 2, 2.6, 2)];
    const scene = sceneOf(spots, { defaultSpotIds: ['d1'] });
    const ids = (dx: number) =>
      resolve(withObjects(object('s', 'lighting.spotlight', 2 + dx, 2.6, 2, 0.05)), scene).map(
        (l) => l.itemId,
      );
    expect(ids(0.29)).toEqual(['d1']);
    expect(ids(0.31).sort()).toEqual(['cap:s', 'd1']);
  });

  it('leaves the old output byte-identical (golden produced by the code before M9-1c2-c)', () => {
    const golden = JSON.parse(
      readFileSync(resolvePath(__dirname, 'fixtures/lighting-golden.json'), 'utf8'),
    ) as unknown[];
    const scenarios = goldenScenarios();
    expect(golden).toHaveLength(scenarios.length);
    scenarios.forEach((s, i) => {
      const now = resolveFixtureLights({ ...s.input, budget: lightBudget(s.tier) });
      expect(JSON.stringify(now), s.name).toBe(JSON.stringify(golden[i]));
    });
  });

  it('capturedLights:false leaves captured lights out of the result', () => {
    const room = withObjects(object('a', 'lighting.pendant', 3, 1.9, 2.5));
    const input = {
      room,
      scene: sceneOf([item('i0', 'lamp', 1, 2.2, 2.5)]),
      fixtures,
      budget: lightBudget('desktop'),
    };
    expect(resolveFixtureLights({ ...input, capturedLights: false }).map((l) => l.itemId)).toEqual([
      'i0',
    ]);
    expect(resolveFixtureLights(input).map((l) => l.itemId)).toEqual(['i0', 'cap:a']);
  });

  it('litFixtureIds carries cap:<id> and the same touch/desktop count', () => {
    const room = withObjects(object('c', 'lighting.chandelier', 3, 1.9, 2.5));
    const ids = litFixtureIds({ room, scene: sceneOf(), fixtures, budget: lightBudget('touch') });
    expect([...ids]).toEqual(['cap:c']);
  });

  it('the low-light estimate counts captured lights that are on', () => {
    const room = withObjects(object('c', 'lighting.chandelier', 3, 1.9, 2.5));
    const empty = estimateIlluminance(room, sceneOf(), fixtures);
    const on = estimateIlluminance(room, sceneOf(), fixtures);
    expect(on).toBeGreaterThan(estimateIlluminance(baseRoom, sceneOf(), fixtures));
    expect(empty).toBe(on);
    expect(estimateIlluminance(room, sceneOf([], { capturedLightsOn: false }), fixtures)).toBe(0);
    expect(
      estimateIlluminance(
        room,
        sceneOf([], { fixtures: [{ itemId: 'cap:c', on: false, intensity: 1 }] }),
        fixtures,
      ),
    ).toBe(0);
  });
});
