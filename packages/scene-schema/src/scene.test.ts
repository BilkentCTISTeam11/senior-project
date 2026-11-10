import { describe, expect, it } from 'vitest';
import { LightOpticSchema, parseSceneDocument } from './index';

const legacy = {
  schemaVersion: 1,
  roomId: 'room-1',
  items: [],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};

describe('scene ceiling', () => {
  it('parses a scene without a ceiling and leaves it absent', () => {
    const scene = parseSceneDocument(legacy);
    expect(scene.ceiling).toBeUndefined();
    expect('ceiling' in scene).toBe(false);
  });

  it('keeps a ceiling material that is present', () => {
    const withCeiling = { ...legacy, ceiling: { key: 'ceiling/paint-sage' } };
    expect(parseSceneDocument(withCeiling).ceiling).toEqual({ key: 'ceiling/paint-sage' });
    expect(parseSceneDocument(parseSceneDocument(withCeiling))).toEqual(withCeiling);
  });

  it('rejects an empty ceiling key', () => {
    expect(() => parseSceneDocument({ ...legacy, ceiling: { key: '' } })).toThrow();
  });
});

describe('scene baseboard (§13)', () => {
  it('parses a scene without a baseboard and leaves it absent', () => {
    const scene = parseSceneDocument(legacy);
    expect(scene.baseboard).toBeUndefined();
    expect('baseboard' in scene).toBe(false);
  });

  it('keeps a baseboard that is present', () => {
    const withBaseboard = { ...legacy, baseboard: { key: 'wall/paint-white', height: 0.1 } };
    expect(parseSceneDocument(withBaseboard).baseboard).toEqual({
      key: 'wall/paint-white',
      height: 0.1,
    });
  });

  it('keeps an optional thickness and accepts existing baseboards without it', () => {
    const oldBaseboard = { key: 'wall/paint-white', height: 0.1 };
    expect(parseSceneDocument({ ...legacy, baseboard: oldBaseboard }).baseboard).toEqual(
      oldBaseboard,
    );
    expect(
      parseSceneDocument({ ...legacy, baseboard: { ...oldBaseboard, thickness: 0.03 } }).baseboard,
    ).toEqual({ ...oldBaseboard, thickness: 0.03 });
  });

  it('rejects a thickness outside 8–30 mm', () => {
    for (const thickness of [0.007, 0.031, Number.POSITIVE_INFINITY]) {
      expect(() =>
        parseSceneDocument({
          ...legacy,
          baseboard: { key: 'wall/paint-white', height: 0.1, thickness },
        }),
      ).toThrow();
    }
  });

  it('rejects a height outside the realistic skirting-board range', () => {
    expect(() =>
      parseSceneDocument({ ...legacy, baseboard: { key: 'wall/paint-white', height: 0.03 } }),
    ).toThrow();
    expect(() =>
      parseSceneDocument({ ...legacy, baseboard: { key: 'wall/paint-white', height: 0.21 } }),
    ).toThrow();
  });

  it('rejects an empty baseboard key', () => {
    expect(() => parseSceneDocument({ ...legacy, baseboard: { key: '', height: 0.1 } })).toThrow();
  });
});

describe('scene lighting fixtures', () => {
  it('round-trips a v1 scene without adding fixtures', () => {
    expect(parseSceneDocument(legacy)).toEqual(legacy);
  });

  it('keeps an omitted exterior light omitted, while parsing a valid optional exterior light', () => {
    expect(parseSceneDocument(legacy).lighting.exterior).toBeUndefined();
    expect(
      parseSceneDocument({
        ...legacy,
        lighting: {
          ...legacy.lighting,
          exterior: { azimuth: 135, elevation: 35, colorTemp: 2700 },
        },
      }).lighting.exterior,
    ).toEqual({ azimuth: 135, elevation: 35, intensity: 1, colorTemp: 2700 });
  });

  it('CV2-16c2: keeps default spot ids and the default-spots switch; absent stays absent; bounds hold', () => {
    const parsed = parseSceneDocument(legacy);
    expect('defaultSpotIds' in parsed.lighting).toBe(false);
    expect('defaultSpotsOn' in parsed.lighting).toBe(false);
    const withSpots = {
      ...legacy,
      lighting: { ...legacy.lighting, defaultSpotIds: ['a', 'dangling'], defaultSpotsOn: false },
    };
    expect(parseSceneDocument(withSpots)).toEqual(withSpots);
    expect(() =>
      parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, defaultSpotIds: [''] } }),
    ).toThrow();
    expect(() =>
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, defaultSpotIds: ['x'.repeat(65)] },
      }),
    ).toThrow();
    const ids = Array.from({ length: 65 }, (_, i) => `s${i}`);
    expect(() =>
      parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, defaultSpotIds: ids } }),
    ).toThrow();
    expect(
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, defaultSpotIds: ids.slice(0, 64) },
      }).lighting.defaultSpotIds,
    ).toHaveLength(64);
    expect(() =>
      parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, defaultSpotsOn: 'no' } }),
    ).toThrow();
  });

  it('rejects invalid exterior-light ranges', () => {
    for (const exterior of [
      { azimuth: -1, elevation: 30 },
      { azimuth: 361, elevation: 30 },
      { azimuth: 30, elevation: 4 },
      { azimuth: 30, elevation: 91 },
      { azimuth: 30, elevation: 30, intensity: 3.1 },
      { azimuth: 30, elevation: 30, colorTemp: 7000 },
    ]) {
      expect(() =>
        parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, exterior } }),
      ).toThrow();
    }
  });

  it('defaults fixture fields and preserves fixture overrides', () => {
    const scene = parseSceneDocument({
      ...legacy,
      lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1' }] },
    });
    expect(scene.lighting.fixtures).toEqual([{ itemId: 'lamp-1', on: true, intensity: 1 }]);
    expect(parseSceneDocument(scene)).toEqual(scene);
  });

  it('rejects out-of-range fixture values', () => {
    expect(() =>
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', intensity: 3.01 }] },
      }),
    ).toThrow();
    expect(() =>
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', colorTemp: 1500 }] },
      }),
    ).toThrow();
  });

  it('accepts an optional spot angle override and rejects it out of range (§11)', () => {
    const scene = parseSceneDocument({
      ...legacy,
      lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', angle: 35 }] },
    });
    expect(scene.lighting.fixtures).toEqual([
      { itemId: 'lamp-1', on: true, intensity: 1, angle: 35 },
    ]);
    // Absent angle stays absent — old scenes (and non-SPOT fixtures) round-trip unchanged.
    expect(
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1' }] },
      }).lighting.fixtures,
    ).toEqual([{ itemId: 'lamp-1', on: true, intensity: 1 }]);
    for (const angle of [9, 91]) {
      expect(() =>
        parseSceneDocument({
          ...legacy,
          lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', angle }] },
        }),
      ).toThrow();
    }
  });
});

describe('scene lighting fixtures: CV2-20 beam and optic', () => {
  const parseFixtures = (fixtures: unknown[]) =>
    parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, fixtures } }).lighting.fixtures;

  it('keeps a full-angle beam 10..150 and drops one outside (the scene still parses)', () => {
    expect(parseFixtures([{ itemId: 'a', beam: 36 }])).toEqual([{ itemId: 'a', on: true, intensity: 1, beam: 36 }]);
    for (const beam of [10, 150]) expect(parseFixtures([{ itemId: 'a', beam }])?.[0]?.beam).toBe(beam);
    for (const beam of [9.9, 150.1, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, '36', null]) {
      const fixtures = parseFixtures([{ itemId: 'a', intensity: 2, angle: 40, beam }]);
      expect(fixtures).toEqual([{ itemId: 'a', on: true, intensity: 2, angle: 40 }]);
      expect(JSON.stringify(fixtures)).not.toContain('beam');
    }
  });

  it('keeps every accessory optic and drops CLEAR and unknown values (absent means CLEAR; the scene still parses)', () => {
    for (const optic of ['OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH'])
      expect(parseFixtures([{ itemId: 'a', optic }])?.[0]?.optic).toBe(optic);
    for (const optic of ['CLEAR', 'SNOOT', 'opal', '', 7, null]) {
      const fixtures = parseFixtures([{ itemId: 'a', beam: 24, optic }]);
      expect(fixtures).toEqual([{ itemId: 'a', on: true, intensity: 1, beam: 24 }]);
      expect(JSON.stringify(fixtures)).not.toContain('optic');
    }
    expect(LightOpticSchema.options).toEqual(['CLEAR', 'OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH']);
  });

  it('a bad beam or optic on one entry does not reject its neighbours or the other fields of the scene', () => {
    const fixtures = parseFixtures([
      { itemId: 'a', beam: 999, optic: 'FUTURE' },
      { itemId: 'b', beam: 60, optic: 'WASH' },
    ]);
    expect(fixtures).toEqual([
      { itemId: 'a', on: true, intensity: 1 },
      { itemId: 'b', on: true, intensity: 1, beam: 60, optic: 'WASH' },
    ]);
  });

  it('leaves absent keys absent and round-trips a legacy entry byte for byte', () => {
    const legacyEntry = { itemId: 'a', on: true, intensity: 1.5, colorTemp: 2700, angle: 35, recess: 0.04 };
    const parsed = parseFixtures([legacyEntry]);
    expect(parsed).toEqual([legacyEntry]);
    expect('beam' in parsed![0]!).toBe(false);
    expect('optic' in parsed![0]!).toBe(false);
    expect(JSON.stringify(parseSceneDocument(parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, fixtures: [legacyEntry] } })))).toBe(
      JSON.stringify(parseSceneDocument({ ...legacy, lighting: { ...legacy.lighting, fixtures: [legacyEntry] } })),
    );
  });

  it('keeps beam, optic and the legacy angle side by side (the editor, not the schema, drops the angle)', () => {
    expect(parseFixtures([{ itemId: 'a', beam: 24, optic: 'HONEYCOMB', angle: 40 }])).toEqual([
      { itemId: 'a', on: true, intensity: 1, beam: 24, optic: 'HONEYCOMB', angle: 40 },
    ]);
  });
});

describe('catalog material references', () => {
  const productId = '00000000-0000-4000-8000-000000000001';
  const variantId = '00000000-0000-4000-8000-000000000002';
  it('round trips the legacy document unchanged', () =>
    expect(parseSceneDocument(legacy)).toEqual(legacy));
  it('round trips material and opening references without a version bump', () => {
    const scene = {
      ...legacy,
      floor: { ...legacy.floor, productId, variantId },
      defaultWall: { ...legacy.defaultWall, productId },
      walls: [{ wallIndex: 0, material: { key: 'wall/paint-white', productId, variantId } }],
      ceiling: { key: 'ceiling/white', productId },
      openings: [{ openingId: 'door', productId, variantId }],
    };
    expect(parseSceneDocument(parseSceneDocument(scene))).toEqual(scene);
  });
  it('rejects invalid product and variant UUIDs', () => {
    for (const field of ['productId', 'variantId']) {
      expect(() =>
        parseSceneDocument({ ...legacy, floor: { ...legacy.floor, [field]: 'bad' } }),
      ).toThrow();
      expect(() =>
        parseSceneDocument({ ...legacy, openings: [{ openingId: 'door', [field]: 'bad' }] }),
      ).toThrow();
    }
  });
});

describe('curtain rail mount (57-D)', () => {
  const rail = { id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 };
  it('reads a rail saved before 57-D (no mount) unchanged, as a wall rail', () => {
    const scene = parseSceneDocument({ ...legacy, curtainRails: [rail] });
    expect(scene.curtainRails).toEqual([rail]);
    expect('mount' in scene.curtainRails![0]!).toBe(false);
  });

  it('keeps a ceiling korniş or a wall rail mount', () => {
    for (const mount of ['CEILING', 'WALL'] as const) {
      const scene = parseSceneDocument({ ...legacy, curtainRails: [{ ...rail, mount }] });
      expect(scene.curtainRails![0]!.mount).toBe(mount);
    }
  });

  it('rejects an unknown mount', () => {
    expect(() => parseSceneDocument({ ...legacy, curtainRails: [{ ...rail, mount: 'FLOOR' }] })).toThrow();
  });
});

describe('curtain rail layers (CV2-21)', () => {
  const rail = { id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 };
  const parse = (layers: unknown) => parseSceneDocument({ ...legacy, curtainRails: [{ ...rail, layers }] });

  it('reads a rail without layers unchanged (no key appears)', () => {
    const scene = parseSceneDocument({ ...legacy, curtainRails: [rail] });
    expect(scene.curtainRails).toEqual([rail]);
    expect('layers' in scene.curtainRails![0]!).toBe(false);
  });

  it('keeps 1 to 3 layers with their item ids and open fractions', () => {
    expect(parse([{}]).curtainRails![0]!.layers).toEqual([{}]);
    expect(parse([{ itemId: 'a' }, { itemId: 'b', open: 0.5 }, {}]).curtainRails![0]!.layers).toEqual([{ itemId: 'a' }, { itemId: 'b', open: 0.5 }, {}]);
  });

  it('refuses no layers, four layers, a bad open fraction, an empty item id and unknown layer keys', () => {
    expect(() => parse([])).toThrow();
    expect(() => parse([{}, {}, {}, {}])).toThrow();
    expect(() => parse([{ open: 1.2 }])).toThrow();
    expect(() => parse([{ open: -0.1 }])).toThrow();
    expect(() => parse([{ itemId: '' }])).toThrow();
    expect(() => parse([{ itemId: 'a', colour: 'red' }])).toThrow();
  });

  it('refuses one curtain on two layers of a rail, accepts empty layers repeated', () => {
    expect(() => parse([{ itemId: 'a' }, { itemId: 'a' }])).toThrow();
    expect(parse([{}, {}]).curtainRails![0]!.layers).toEqual([{}, {}]);
  });

  it('why the capability key exists: a reader of the old shape drops the key on parse', async () => {
    const { z } = await import('zod');
    const OldRail = z.object({
      id: z.string(), wallIndex: z.number(), offset: z.number(), length: z.number(), height: z.number(), mount: z.enum(['CEILING', 'WALL']).optional(),
    });
    expect(OldRail.parse({ ...rail, layers: [{ itemId: 'a' }] })).toEqual(rail);
  });
});
