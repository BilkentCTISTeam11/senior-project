import { describe, expect, it } from 'vitest';
import { LightOpticSchema, SceneDocumentSchema, WallZoneSchema, designZoneProductIds, isLegacyBaseboard, isSkirtingBaseboard, parseSceneDocument } from './index';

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

describe('scene baseboard skirting-v1 fields (CV2-25a1)', () => {
  const old = { key: 'wall/paint-white', height: 0.1 };
  const id = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';
  const wall = (n: number, extra: object = {}) => ({ wallIndex: n, at: [n, 0], enabled: true, ...extra });
  const parse = (baseboard: object) => parseSceneDocument({ ...legacy, baseboard }).baseboard;
  const rejects = (baseboard: object) => expect(() => parseSceneDocument({ ...legacy, baseboard })).toThrow();

  it('every pre-CV2-25 shape parses identical, with no new key injected', () => {
    for (const board of [old, { ...old, thickness: 0.02 }]) {
      const parsed = parse(board)!;
      expect(parsed).toEqual(board);
      expect(Object.keys(parsed).sort()).toEqual(Object.keys(board).sort());
    }
  });

  it('round-trips profile, product, matchFloor and overrides unchanged (absent fields stay absent)', () => {
    const rich = {
      ...old, profile: 'chamfered', productId: id, variantId: id, matchFloor: true,
      wallOverrides: [wall(0, { enabled: false }), wall(1), wall(2, { style: { key: 'skirting/oak', height: 0.12, profile: 'bullnose', thickness: 0.02 } })],
    };
    expect(parse(rich)).toEqual(rich);
    expect(parseSceneDocument({ ...legacy, baseboard: parse(rich) }).baseboard).toEqual(rich);
    expect('profile' in parse({ ...old, matchFloor: true })!).toBe(false);
  });

  it('profile is a bounded string: an unknown id parses and is kept (F1), a malformed one is rejected', () => {
    expect(parse({ ...old, profile: 'ogee' })!.profile).toBe('ogee');
    expect(parse({ ...old, wallOverrides: [wall(0, { style: { key: 'a', height: 0.1, profile: 'future-2' } })] })!.wallOverrides![0]!.style!.profile).toBe('future-2');
    for (const profile of ['', 'Ogee', 'ogee profile', 'a'.repeat(25), 'ö', 1, null]) {
      rejects({ ...old, profile });
      rejects({ ...old, wallOverrides: [wall(0, { style: { key: 'a', height: 0.1, profile } })] });
    }
    expect(parse({ ...old, profile: 'a'.repeat(24) })!.profile).toHaveLength(24);
  });

  it('rejects a bad matchFloor, product id, and a variant without a product', () => {
    rejects({ ...old, matchFloor: false });
    rejects({ ...old, productId: 'not-a-uuid' });
    rejects({ ...old, variantId: id });
    rejects({ ...old, wallOverrides: [wall(0, { style: { key: 'a', height: 0.1, variantId: id } })] });
  });

  it('wallOverrides: cap 256, unique wallIndex, unique at, style only with enabled', () => {
    expect(parse({ ...old, wallOverrides: Array.from({ length: 256 }, (_, i) => wall(i)) })!.wallOverrides).toHaveLength(256);
    rejects({ ...old, wallOverrides: Array.from({ length: 257 }, (_, i) => wall(i)) });
    rejects({ ...old, wallOverrides: [wall(0), wall(0)] });
    rejects({ ...old, wallOverrides: [wall(0), { ...wall(1), at: [0, 0] }] });
    rejects({ ...old, wallOverrides: [wall(0, { enabled: false, style: { key: 'a', height: 0.1 } })] });
    rejects({ ...old, wallOverrides: [wall(-1)] });
    rejects({ ...old, wallOverrides: [wall(0, { at: [Number.NaN, 0] })] });
    rejects({ ...old, wallOverrides: [wall(0, { style: { key: 'a', height: 0.5 } })] });
    expect(parse({ ...old, wallOverrides: [] })!.wallOverrides).toEqual([]);
  });

  it('isLegacyBaseboard and isSkirtingBaseboard', () => {
    expect(isLegacyBaseboard(undefined)).toBe(true);
    expect(isLegacyBaseboard(parse(old))).toBe(true);
    expect(isLegacyBaseboard({ ...old, wallOverrides: [] })).toBe(true);
    expect(isLegacyBaseboard({ ...old, wallOverrides: [{ wallIndex: 0, at: [0, 0], enabled: false }] })).toBe(false);
    expect(isSkirtingBaseboard(undefined)).toBe(false);
    expect(isSkirtingBaseboard(old)).toBe(false);
    expect(isSkirtingBaseboard({ ...old, key: 'skirting/oak' })).toBe(true);
    expect(isSkirtingBaseboard({ ...old, matchFloor: true })).toBe(true);
  });
});

describe('CV3-10 wall treatments (WALL_ZONE panel / recesses, lighting.builtInLedOn)', () => {
  const lining = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2.5, protrusion: 0.15 };
  const recess = { id: 'r1', from: 1, to: 1.6, bottom: 0.9, top: 1.8, depth: 0.12, shelves: 2, led: true };
  const P = '00000000-0000-4000-8000-0000000000bb';

  it('an old scene (lining, niche, lighting) parses byte-equal, with no new keys', () => {
    const raw = {
      schemaVersion: 1, roomId: 'r', items: [],
      designZones: [lining, { id: 'n', kind: 'WALL_ZONE', wallId: 'w0', from: 3, to: 3.5, niche: 0.05 }],
      lighting: { preset: 'WARM_EVENING', fixtureItemId: null, defaultSpotsOn: false },
    };
    const parsed = SceneDocumentSchema.parse(raw);
    expect(parsed.designZones).toEqual(raw.designZones);
    expect(parsed.lighting).toEqual(raw.lighting);
    expect(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
  });

  it('panel, recesses, groupId and builtInLedOn round-trip unchanged', () => {
    const zone = { ...lining, groupId: 'tvwall', panel: { style: 'SLAT', slatWidth: 0.03, slatDepth: 0.02, slatGap: 0.015, backBoard: true, led: 'TOP', finish: { key: 'storage/oak' } }, recesses: [recess] };
    const raw = { schemaVersion: 1, roomId: 'r', items: [], designZones: [zone], lighting: { preset: 'DAYLIGHT', fixtureItemId: null, builtInLedOn: false } };
    const parsed = SceneDocumentSchema.parse(raw);
    expect(parsed.designZones).toEqual(raw.designZones);
    expect(parsed.lighting).toEqual(raw.lighting);
    expect(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
    for (const style of ['BOARD', 'FRAMED', 'FLAT']) expect(WallZoneSchema.safeParse({ ...lining, panel: { style } }).success).toBe(true);
  });

  it('style parameters, recess depth, shelves and the recess count are bounded', () => {
    for (const panel of [{ style: 'SLAT', slatWidth: 0.01 }, { style: 'SLAT', slatGap: 0.05 }, { style: 'BOARD', boardWidth: 0.2 }, { style: 'FRAMED', moulding: 0.1 }, { style: 'WAVE' }, { style: 'SLAT', led: 'LEFT' }])
      expect(WallZoneSchema.safeParse({ ...lining, panel }).success, JSON.stringify(panel)).toBe(false);
    for (const bad of [{ depth: 0.35 }, { depth: 0.01 }, { shelves: 7 }, { shelves: 1.5 }, { top: 0.8 }, { to: 0.9 }])
      expect(WallZoneSchema.safeParse({ ...lining, recesses: [{ ...recess, ...bad }] }).success, JSON.stringify(bad)).toBe(false);
    const five = [0, 1, 2, 3, 4].map((i) => ({ ...recess, id: `r${i}` }));
    expect(WallZoneSchema.safeParse({ ...lining, recesses: five }).success).toBe(false);
    expect(WallZoneSchema.safeParse({ ...lining, recesses: five.slice(0, 4) }).success).toBe(true);
  });

  it('a panel or recesses need a lining (protrusion); never with a body niche; recess ids are unique', () => {
    const { protrusion: _p, ...bare } = lining;
    const messages = (zone: object) => {
      const r = WallZoneSchema.safeParse(zone);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(messages({ ...bare, panel: { style: 'FLAT' } })).toContain('WALL_PANEL_NEEDS_LINING');
    expect(messages({ ...bare, recesses: [recess] })).toContain('RECESS_NEEDS_LINING');
    expect(messages({ ...bare, niche: 0.05, recesses: [recess] })).toContain('RECESS_NEEDS_LINING');
    expect(messages({ ...lining, recesses: [recess, { ...recess, from: 1.8, to: 2.2 }] })).toContain('RECESS_ID_DUPLICATE');
  });

  it('designZoneProductIds lists a panel finish and a recess back finish product', () => {
    const zone = WallZoneSchema.parse({ ...lining, panel: { style: 'FLAT', finish: { key: 'wall/x', productId: P } }, recesses: [{ ...recess, backFinish: { key: 'wall/x', productId: P } }] });
    expect(designZoneProductIds([zone])).toEqual([P]);
  });
});
