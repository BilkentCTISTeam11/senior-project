import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_ASSET_BY_PRODUCT_ID } from './defaultSpotProduct';
import {
  DEFAULT_FIXTURE_COLOR,
  DEFAULT_FIXTURE_INTENSITY,
  kelvinToHex,
  lightBudget,
  litIdsOf,
  resolveFixtureLights,
  SPOT_CHOSEN_COOKIE_RANK,
  type FixtureDims,
  type ResolvedFixtureLight,
} from './lighting';
import { fluxBoost, OVAL_PENUMBRA, WASH_PENUMBRA } from './spotOptics';

const rad = (d: number) => (d * Math.PI) / 180;
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [8, 0],
    [8, 6],
    [0, 6],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const SLIM = DEFAULT_SPOT_PRODUCT_ID; // spot-slim-100: spec beams 24, 36, 60, 100; takes OPAL, HONEYCOMB, SPREAD, OVAL, WASH
const DEEP = Object.entries(SPOT_ASSET_BY_PRODUCT_ID).find(([, a]) => a === 'spot-recd-75')![0]; // no OPAL, no HONEYCOMB, no 100
const FREE = 'spot-without-spec';
const dims = (productId: string): FixtureDims => ({
  productId,
  fixtureType: 'SPOT',
  width: 0.1,
  depth: 0.1,
  height: 0.035,
  anchorType: 'CEILING',
});
const fixtures = new Map([SLIM, DEEP, FREE].map((id) => [id, dims(id)] as const));

const spot = (
  id: string,
  x: number,
  z: number,
  productId = SLIM,
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.665, z },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});
const sceneOf = (
  items: SceneDocument['items'],
  fixturesList: NonNullable<SceneDocument['lighting']['fixtures']> | undefined,
  extra: Partial<SceneDocument['lighting']> = {},
): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: {
    preset: 'DAYLIGHT',
    fixtureItemId: null,
    ...(fixturesList ? { fixtures: fixturesList } : {}),
    ...extra,
  },
});
const resolve = (
  scene: SceneDocument,
  tier: 'desktop' | 'touch' = 'desktop',
  map = fixtures,
): ResolvedFixtureLight[] =>
  resolveFixtureLights({
    room,
    scene,
    fixtures: map,
    defaults: { color: DEFAULT_FIXTURE_COLOR, intensity: DEFAULT_FIXTURE_INTENSITY },
    budget: lightBudget(tier),
  });
const one = (entry: Record<string, unknown> | undefined, productId = SLIM) =>
  resolve(
    sceneOf(
      [spot('a', 4, 3, productId)],
      entry ? [{ itemId: 'a', on: true, intensity: 1, ...entry } as never] : undefined,
    ),
  )[0]!;
const legacyLook = one(undefined);

describe('resolveFixtureLights with beam / optic (CV2-20 20a1)', () => {
  it('beam 36 on a product that offers it: half-angle 18, penumbra 0.2, flux-aware intensity (14.6 cd)', () => {
    const light = one({ beam: 36 });
    expect(light.angle).toBeCloseTo(rad(18), 12);
    expect(light.penumbra).toBe(0.2);
    expect(light.intensity).toBeGreaterThan(14.6 * 0.99);
    expect(light.intensity).toBeLessThan(14.6 * 1.01);
    expect(light.target).toEqual([4, 0, 3]);
    expect(light.color).toBe(legacyLook.color);
  });

  it('beam 100 (CLEAR) is the legacy cone and intensity, key for key', () => {
    expect(one({ beam: 100 })).toEqual(legacyLook);
  });

  it('a beam outside the product options, or an optic it does not accept, is ignored: the legacy look', () => {
    expect(one({ beam: 45 })).toEqual(legacyLook);
    expect(one({ beam: 45 }, DEEP)).toEqual(one(undefined, DEEP));
    expect(one({ beam: 36 }, DEEP).angle).toBeCloseTo(rad(18), 12);
    expect(one({ beam: 100 }, DEEP)).toEqual(one(undefined, DEEP));
    expect(one({ optic: 'OPAL' }, DEEP)).toEqual(one(undefined, DEEP));
    expect(one({ optic: 'HONEYCOMB' }, DEEP)).toEqual(one(undefined, DEEP));
    // A product without a spec takes any beam but no accessory.
    expect(one({ optic: 'OPAL' }, FREE)).toEqual(one(undefined, FREE));
    expect(one({ beam: 45 }, FREE).angle).toBeCloseTo(rad(22.5), 12);
  });

  it('OPAL, SPREAD and HONEYCOMB map through spotOptics', () => {
    const opal = one({ optic: 'OPAL' });
    expect(opal.angle).toBeCloseTo(rad(62.5), 12);
    expect(opal.penumbra).toBe(0.75);
    expect(opal.intensity).toBeCloseTo(5.4 * 0.8 * fluxBoost(rad(62.5)), 10);
    const spread = one({ beam: 36, optic: 'SPREAD' });
    expect(spread.angle).toBeCloseTo(rad(28.8), 12);
    expect(spread.penumbra).toBe(0.5);
    const honey = one({ beam: 60, optic: 'HONEYCOMB' });
    expect(honey.angle).toBeCloseTo(rad(27), 12);
    expect(honey.penumbra).toBe(0.06);
    expect(honey.intensity).toBeCloseTo(5.4 * 0.7 * fluxBoost(rad(27)), 10);
  });

  it('beam wins over the legacy half-angle; an optic alone derives its beam from the legacy half-angle', () => {
    expect(one({ beam: 24, angle: 80 }).angle).toBeCloseTo(rad(12), 12);
    expect(one({ optic: 'HONEYCOMB', angle: 30 }).angle).toBeCloseTo(rad(0.9 * 30), 12);
    // A beam outside the product options falls back to the legacy half-angle (here with a valid optic).
    expect(one({ beam: 45, optic: 'HONEYCOMB', angle: 30 }).angle).toBeCloseTo(rad(0.9 * 30), 12);
  });

  it('lumen scale, the brightness override and the colour still apply on top', () => {
    const light = one({ beam: 60, intensity: 2, colorTemp: 4000 });
    expect(light.color).toBe(kelvinToHex(4000));
    expect(light.intensity).toBeCloseTo(5.4 * 2 * fluxBoost(rad(30)), 10);
  });

  it('OVAL and WASH draw as the bare spot until 20a2 / 20b and carry no cookie field', () => {
    for (const optic of ['OVAL', 'WASH'] as const) {
      const light = one({ optic });
      expect(light).toEqual(legacyLook);
      expect('cookie' in light).toBe(false);
    }
    expect(one({ beam: 36, optic: 'OVAL' })).toEqual(one({ beam: 36 }));
  });

  it('other fixture types ignore beam and optic', () => {
    const lamp: FixtureDims = {
      productId: 'panel',
      fixtureType: 'PANEL',
      width: 0.6,
      depth: 0.6,
      height: 0.04,
      anchorType: 'CEILING',
    };
    const item = { ...spot('p', 4, 3, 'panel') };
    const plain = resolve(sceneOf([item], undefined), 'desktop', new Map([['panel', lamp]]));
    const withLook = resolve(
      sceneOf([item], [{ itemId: 'p', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]),
      'desktop',
      new Map([['panel', lamp]]),
    );
    expect(withLook).toEqual(plain);
  });

  it('a spot entry that is only `on/intensity` or has a stale beam on an off lamp stays untouched', () => {
    expect(one({ on: true })).toEqual(legacyLook);
    expect(
      resolve(sceneOf([spot('a', 4, 3)], [{ itemId: 'a', on: false, intensity: 1, beam: 36 }])),
    ).toEqual([]);
  });
});

describe('slot rank of a chosen OVAL / WASH spot (14.6)', () => {
  const near = (id: string, x: number, z: number) => spot(id, x, z);
  // Three spots; the nearest to the centre (4, 3) wins slot 0 by distance when ranks are equal.
  const items = [near('centre', 4, 3), near('mid', 5.5, 3), near('far', 7.5, 5.5)];

  it('a far OVAL spot takes slot 0 (after chandeliers and pendants, before other spots)', () => {
    const lights = resolve(
      sceneOf(items, [{ itemId: 'far', on: true, intensity: 1, optic: 'OVAL' }]),
    );
    expect(lights.map((l) => l.itemId)).toEqual(['far', 'centre', 'mid']);
    expect(lights[0]!.castShadow).toBe(true);
    expect(SPOT_CHOSEN_COOKIE_RANK).toBe(1.5);
  });

  it('a chandelier still ranks before it', () => {
    const chandelier: FixtureDims = {
      productId: 'chandelier',
      fixtureType: 'CHANDELIER',
      width: 1,
      depth: 1,
      height: 0.5,
      anchorType: 'CEILING',
    };
    const lights = resolve(
      sceneOf(
        [...items, { ...spot('lux', 7.5, 0.5, 'chandelier') }],
        [{ itemId: 'far', on: true, intensity: 1, optic: 'WASH' }],
      ),
      'desktop',
      new Map([...fixtures, ['chandelier', chandelier]]),
    );
    expect(lights.map((l) => l.itemId).slice(0, 2)).toEqual(['lux', 'far']);
  });

  it('a DEFAULT spot with a WASH keeps rank 2 (14.14.6)', () => {
    const lights = resolve(
      sceneOf(items, [{ itemId: 'far', on: true, intensity: 1, optic: 'WASH' }], {
        defaultSpotIds: ['far'],
      }),
    );
    expect(lights.map((l) => l.itemId)).toEqual(['centre', 'mid', 'far']);
  });

  it('the legacy fixture item still ranks first; other optics do not change the order', () => {
    expect(
      resolve(
        sceneOf(items, [{ itemId: 'far', on: true, intensity: 1, optic: 'OVAL' }], {
          fixtureItemId: 'mid',
        }),
      ).map((l) => l.itemId)[0],
    ).toBe('mid');
    expect(
      resolve(
        sceneOf(items, [{ itemId: 'far', on: true, intensity: 1, beam: 36, optic: 'OPAL' }]),
      ).map((l) => l.itemId),
    ).toEqual(['centre', 'mid', 'far']);
  });
});

describe('spec 14.5: rank and merging read the STORED optic, never what the product accepts', () => {
  // FREE has no spec, so it accepts no accessory: a stored OVAL / WASH is ignored when DRAWN (the legacy cone, see above), but the lit
  // set and the slot order are the same on the server and the client only if they do not depend on the product. Pinned on purpose.
  const items = [
    spot('centre', 4, 3, FREE),
    spot('mid', 5.5, 3, FREE),
    spot('far', 7.5, 5.5, FREE),
  ];

  it('a stored OVAL / WASH on a product that does not accept it still ranks 1.5 and is drawn as the legacy cone', () => {
    for (const optic of ['OVAL', 'WASH'] as const) {
      const lights = resolve(sceneOf(items, [{ itemId: 'far', on: true, intensity: 1, optic }]));
      expect(lights.map((l) => l.itemId)).toEqual(['far', 'centre', 'mid']);
      expect(lights[0]).toEqual({
        ...one(undefined, FREE),
        itemId: 'far',
        slot: 0,
        position: lights[0]!.position,
        target: lights[0]!.target,
      });
    }
  });

  it('a stored OVAL / WASH on such a product never merges', () => {
    const cluster = [
      spot('pa', 1, 1, FREE),
      spot('pb', 1.3, 1, FREE),
      ...[3, 5, 7].flatMap((x) => [spot(`t${x}`, x, 1, FREE), spot(`u${x}`, x, 3.5, FREE)]),
    ];
    const merged = (optic?: 'OVAL' | 'WASH') =>
      resolve(
        sceneOf(
          cluster,
          optic
            ? [
                { itemId: 'pa', on: true, intensity: 1, optic },
                { itemId: 'pb', on: true, intensity: 1, optic },
              ]
            : undefined,
        ),
      ).some((l) => l.members?.includes('pa'));
    expect(merged()).toBe(true);
    expect(merged('OVAL')).toBe(false);
    expect(merged('WASH')).toBe(false);
  });
});

describe('mergeSpots with beam / optic (7, 14.6)', () => {
  // Seven spots, one slot too many: the only mergeable pair is the two at (1, 1) and (1.3, 1); the rest are > 1.5 m from each other.
  const lone = [
    spot('l1', 3, 1),
    spot('l2', 5, 1),
    spot('l3', 7, 1),
    spot('l4', 3, 3.5),
    spot('l5', 5, 3.5),
    spot('l6', 7, 3.5),
  ];
  const pair = (
    b: Record<string, unknown> | undefined,
    a: Record<string, unknown> | undefined = undefined,
    tier: 'desktop' | 'touch' = 'desktop',
    productId = SLIM,
  ) => {
    const entries = [
      ...(a ? [{ itemId: 'pa', on: true, intensity: 1, ...a }] : []),
      ...(b ? [{ itemId: 'pb', on: true, intensity: 1, ...b }] : []),
    ];
    return resolve(
      sceneOf(
        [spot('pa', 1, 1, productId), spot('pb', 1.3, 1, productId), ...lone],
        entries.length ? (entries as never) : undefined,
      ),
      tier,
    );
  };
  const merged = (lights: ResolvedFixtureLight[]) => lights.find((l) => l.members?.includes('pa'));

  it('two legacy spots merge as before', () => {
    const m = merged(pair(undefined))!;
    expect([...m.members!].sort()).toEqual(['pa', 'pb']);
    expect(m.angle).toBeCloseTo(rad(60), 12);
    expect(m.intensity).toBeCloseTo(5.4 * Math.sqrt(2), 10);
  });

  it('an explicit CLEAR 100 item with the legacy colour merges with a legacy item; a 36 degree one does not', () => {
    expect(
      merged(pair({ beam: 100 }))
        ?.members?.slice()
        .sort(),
    ).toEqual(['pa', 'pb']);
    const lights = pair({ beam: 36 });
    expect(merged(lights)).toBeUndefined();
    // Nothing merged: the cut keeps the first six in slot order and one spot only glows.
    expect(lights).toHaveLength(6);
    expect(litIdsOf(lights).size).toBe(6);
  });

  it('merging needs equal colour too: an explicit item with its own colourTemp does not merge with a legacy one', () => {
    expect(merged(pair({ beam: 100, colorTemp: 2700 }))).toBeUndefined();
    expect(
      merged(pair({ beam: 100, colorTemp: 2700 }, { beam: 100, colorTemp: 2700 }))
        ?.members?.slice()
        .sort(),
    ).toEqual(['pa', 'pb']);
    // The colour of the merged light is the shared one, not a first-member accident.
    expect(
      merged(pair({ beam: 100, colorTemp: 2700 }, { beam: 100, colorTemp: 2700 }))!.color,
    ).toBe(kelvinToHex(2700));
  });

  it('equal explicit looks merge; the widening is capped at 75 degrees', () => {
    // A product without a spec takes the full 150 degree beam (half-angle 75), so the cap is visible.
    const m = merged(pair({ beam: 150 }, { beam: 150 }, 'desktop', FREE))!;
    expect([...m.members!].sort()).toEqual(['pa', 'pb']);
    expect(m.angle).toBeCloseTo(rad(75), 12);
    const narrow = merged(pair({ beam: 36 }, { beam: 36 }))!;
    expect(narrow.angle).toBeCloseTo(rad(28), 12);
  });

  it('a honeycomb pair merges without widening', () => {
    const m = merged(pair({ beam: 60, optic: 'HONEYCOMB' }, { beam: 60, optic: 'HONEYCOMB' }))!;
    expect([...m.members!].sort()).toEqual(['pa', 'pb']);
    expect(m.angle).toBeCloseTo(rad(27), 12);
  });

  it('different optics do not merge', () => {
    expect(merged(pair({ optic: 'OPAL' }, { optic: 'SPREAD' }))).toBeUndefined();
  });

  it('OVAL and WASH never merge, even equal pairs', () => {
    expect(merged(pair({ optic: 'OVAL' }, { optic: 'OVAL' }))).toBeUndefined();
    expect(merged(pair({ optic: 'WASH' }, { optic: 'WASH' }))).toBeUndefined();
  });

  it('merge keys use the stored values, not what the product accepts (the lit set never depends on the product spec)', () => {
    // 45 degrees is not an option of the slim spot (ignored when drawn), but two spots that both store it still share a key and merge.
    expect(
      merged(pair({ beam: 45 }, { beam: 45 }))
        ?.members?.slice()
        .sort(),
    ).toEqual(['pa', 'pb']);
    expect(merged(pair({ beam: 45 }))).toBeUndefined();
  });
});

describe('cookie optics resolved (CV2-20 20b, cookieOptics on)', () => {
  const cookieScene = (entry: Record<string, unknown>, x: number, z = 2.5, productId = SLIM) =>
    sceneOf(
      [spot('a', x, z, productId)],
      [{ itemId: 'a', on: true, intensity: 1, ...entry } as never],
    );
  const withCookies = (scene: SceneDocument, tier: 'desktop' | 'touch' = 'desktop') =>
    resolveFixtureLights({
      room,
      scene,
      fixtures,
      defaults: { color: DEFAULT_FIXTURE_COLOR, intensity: DEFAULT_FIXTURE_INTENSITY },
      budget: lightBudget(tier),
      cookieOptics: true,
    });

  it('with the option off (the default) OVAL and WASH stay the bare spot, so nothing changes for old callers', () => {
    expect(resolve(cookieScene({ optic: 'OVAL' }, 4))).toEqual(
      [legacyLook].map((l) => ({ ...l, position: [4, 2.645, 2.5], target: [4, 0, 2.5] })),
    );
    expect(resolve(cookieScene({ optic: 'WASH' }, 0.5))[0]!.cookie).toBeUndefined();
  });

  it('OVAL: a cookie light, the half-angle of its beam, 0.85 transmission, the target offset 1e-3 m perpendicular to the item yaw', () => {
    const [light] = withCookies(cookieScene({ optic: 'OVAL', beam: 60 }, 4));
    expect(light!.cookie).toBe('oval');
    expect(light!.cookieWash).toBeUndefined();
    expect(light!.penumbra).toBe(OVAL_PENUMBRA);
    expect(light!.angle).toBeCloseTo(rad(30), 12);
    expect(light!.intensity).toBeCloseTo(5.4 * 0.85 * fluxBoost(rad(30)), 10);
    // Yaw 0: the long axis is local X, the target moves along -z by 1e-3 (the spike's sign).
    expect(light!.target![0]).toBeCloseTo(4, 12);
    expect(light!.target![1]).toBe(0);
    expect(light!.target![2]).toBeCloseTo(2.5 - 1e-3, 12);
  });

  it('OVAL follows the item yaw', () => {
    const scene = sceneOf(
      [{ ...spot('a', 4, 2.5), rotationY: Math.PI / 2 }],
      [{ itemId: 'a', on: true, intensity: 1, optic: 'OVAL' } as never],
    );
    const [light] = withCookies(scene);
    expect(light!.target![0]).toBeCloseTo(4 - 1e-3, 12);
    expect(light!.target![2]).toBeCloseTo(2.5, 12);
  });

  it('WASH within reach of a wall: aimed at the wall at half height, the wash half-angle, the near-hard wash edge, gain 2 x boost, with its texture inputs', () => {
    const [light] = withCookies(cookieScene({ optic: 'WASH' }, 0.5));
    expect(light!.cookie).toBe('wash');
    expect(light!.target).toEqual([0, 2.645 / 2, 2.5]);
    expect(light!.penumbra).toBe(WASH_PENUMBRA);
    expect(light!.angle! * (180 / Math.PI)).toBeGreaterThan(40);
    expect(light!.angle! * (180 / Math.PI)).toBeLessThan(46);
    expect(light!.intensity).toBeCloseTo(5.4 * 2 * fluxBoost(light!.angle!), 10);
    expect(light!.cookieWash).toEqual({ distance: 0.5, height: 2.645, halfAngle: light!.angle });
  });

  it('WASH out of reach of every wall draws as the bare spot and keeps no cookie (the stored choice stays)', () => {
    const scene = cookieScene({ optic: 'WASH' }, 4);
    const [light] = withCookies(scene);
    expect(light!.cookie).toBeUndefined();
    expect(light!.cookieWash).toBeUndefined();
    expect(light!.target).toEqual([4, 0, 2.5]);
    expect(scene.lighting.fixtures![0]!.optic).toBe('WASH');
  });

  it('a product that does not accept the optic gets no cookie (6.5)', () => {
    expect(withCookies(cookieScene({ optic: 'OVAL' }, 4, 2.5, FREE))[0]!.cookie).toBeUndefined();
  });

  it('other lights never carry cookie fields, and OVAL / WASH still never merge and still rank 1.5', () => {
    const lights = withCookies(
      sceneOf(
        [spot('centre', 4, 3), spot('far', 7.5, 5.5)],
        [{ itemId: 'far', on: true, intensity: 1, optic: 'OVAL' } as never],
      ),
    );
    expect(lights.map((l) => l.itemId)).toEqual(['far', 'centre']);
    expect(lights[0]!.cookie).toBe('oval');
    expect('cookie' in lights[1]!).toBe(false);
  });
});
