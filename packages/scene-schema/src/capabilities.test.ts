import { describe, expect, it } from 'vitest';
import {
  CompositionSchema,
  KitchenRunSchema,
  PlacedItemSchema,
  SCENE_CAPABILITIES,
  SCENE_CAPABILITY_FLAGS,
  SceneDocumentSchema,
  emptyScene,
  sceneUsesColorHex,
  requiredSceneCapabilities,
} from './index';

const item = PlacedItemSchema.parse({
  id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR',
});
const composition = CompositionSchema.parse({
  id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'i1',
  position: { x: 0, z: 0 }, rotationY: 0, modules: [{ itemId: 'i1', moduleKey: 'seat' }],
});
const run = KitchenRunSchema.parse({ id: 'r1', kind: 'BASE', wall: { wallId: 'w-1' } });

describe('MOD-1a scene capabilities', () => {
  it('modular-v1 is appended after the CV3 keys', () => {
    expect(SCENE_CAPABILITIES).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'custom-furniture-v3', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'item-params-v1', 'item-host-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1', 'design-walls-v1', 'design-openings-v1', 'design-wall-openings-v1', 'match-origin-v1', 'storage-shelf-v1', 'wall-treatments-v1', 'saved-cameras-v1', 'light-profiles-v1', 'light-lines-v1', 'bedding-fold-v1', 'bedding-drape-v1', 'saved-cameras-v2', 'external-products-v1', 'electrical-points-v1']);
  });

  it('every capability has a flag', () => {
    for (const key of SCENE_CAPABILITIES) expect(SCENE_CAPABILITY_FLAGS[key]).toMatch(/^[A-Z_]+_ENABLED$/);
    expect(Object.keys(SCENE_CAPABILITY_FLAGS).sort()).toEqual([...SCENE_CAPABILITIES].sort());
    expect(SCENE_CAPABILITY_FLAGS['modular-v1']).toBe('MODULAR_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['modular-v2']).toBe('MODULAR_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['custom-furniture-v1']).toBe('CUSTOM_FURNITURE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['recess-ceiling-v1']).toBe('RECESS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['custom-furniture-v2']).toBe('CUSTOM_FURNITURE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['item-params-v1']).toBe('ITEM_PARAMS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['item-host-v1']).toBe('ITEM_PARAMS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['curtain-layers-v1']).toBe('CURTAIN_LAYERS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['match-origin-v1']).toBe('ROOM_MATCH_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['saved-cameras-v1']).toBe('SAVED_CAMERAS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['saved-cameras-v2']).toBe('SAVED_CAMERAS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['light-profiles-v1']).toBe('LIGHT_PROFILES_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['light-lines-v1']).toBe('LIGHT_LINES_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['bedding-fold-v1']).toBe('BEDDING_DRAPE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['bedding-drape-v1']).toBe('BEDDING_DRAPE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['electrical-points-v1']).toBe('ELECTRICAL_PLAN_ENABLED');
  });

  it('M9-4 P1c: an item with origin MATCH needs match-origin-v1 (after the design-layer keys); MANUAL and AI need nothing', () => {
    const scene = emptyScene('room');
    expect(PlacedItemSchema.parse({ ...item, origin: 'MATCH' }).origin).toBe('MATCH');
    expect(PlacedItemSchema.safeParse({ ...item, origin: 'OTHER' }).success).toBe(false);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, origin: 'MATCH' }] })).toEqual(['match-origin-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, origin: 'AI' }, { ...item, id: 'i2', origin: 'MANUAL' }] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, runId: 'r1', origin: 'MATCH' }] })).toEqual(['custom-furniture-v1', 'match-origin-v1']);
  });

  it('the capability set for each scene shape, in SCENE_CAPABILITIES order', () => {
    const scene = emptyScene('room');
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, compositions: [] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, compositions: [composition] })).toEqual(['modular-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, compositionId: 'c1' }] })).toEqual(['modular-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, runId: 'r1' }] })).toEqual(['custom-furniture-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, kitchenRuns: [run], compositions: [composition], items: [{ ...item, compositionId: 'c1' }] }),
    ).toEqual(['custom-furniture-v1', 'modular-v1']);
    // Older call sites without `compositions` still type-check and work.
    expect(requiredSceneCapabilities({ items: [], kitchenRuns: [run] })).toEqual(['custom-furniture-v1']);
  });

  it('MOD-7 7b: modular-v2 (after modular-v1) when a composition module has a pose; v1 alone otherwise', () => {
    const scene = emptyScene('room');
    const posed = CompositionSchema.parse({
      ...composition,
      modules: [...composition.modules, { itemId: 'o1', moduleKey: 'footrest', pose: { x: 0, z: 1.2, rotationY: 0 } }],
    });
    expect(requiredSceneCapabilities({ ...scene, compositions: [composition] })).toEqual(['modular-v1']);
    expect(requiredSceneCapabilities({ ...scene, compositions: [posed] })).toEqual(['modular-v1', 'modular-v2']);
    expect(
      requiredSceneCapabilities({ ...scene, kitchenRuns: [run], compositions: [posed] }),
    ).toEqual(['custom-furniture-v1', 'modular-v1', 'modular-v2']);
  });

  it('CV2-04g: recess-ceiling-v1 is required only for the item ids the caller passes (default empty keeps every caller unchanged)', () => {
    const scene = { ...emptyScene('room'), items: [{ ...item, id: 'spot' }, { ...item, id: 'other' }] };
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set())).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(['absent']))).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(['spot']))).toEqual(['recess-ceiling-v1']);
    // Combined with the CV3 and modular keys, still in SCENE_CAPABILITIES order.
    expect(
      requiredSceneCapabilities({ ...scene, kitchenRuns: [run], compositions: [composition] }, new Set(['spot'])),
    ).toEqual(['custom-furniture-v1', 'modular-v1', 'recess-ceiling-v1']);
  });
});

describe('66-E E1 bedding fold and drape', () => {
  const scene = { ...emptyScene('room'), items: [{ ...item, id: 'duvet' }, { ...item, id: 'other' }] };

  it('bedding-fold-v1 is required when any item has fold, true or false', () => {
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, fold: true }] })).toEqual(['bedding-fold-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, fold: false }] })).toEqual(['bedding-fold-v1']);
  });

  it('bedding-drape-v1 is required only for the item ids the caller passes (default empty keeps every caller unchanged)', () => {
    expect(requiredSceneCapabilities(scene, new Set(), new Set())).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(), new Set(['absent']))).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(), new Set(['duvet']))).toEqual(['bedding-drape-v1']);
    expect(requiredSceneCapabilities(scene, new Set(['other']), new Set(['duvet']))).toEqual(['recess-ceiling-v1', 'bedding-drape-v1']);
  });

  it('a folded draped guest needs both keys, in SCENE_CAPABILITIES order', () => {
    const folded = { ...scene, items: [{ ...item, id: 'duvet', fold: true }] };
    expect(requiredSceneCapabilities(folded, new Set(), new Set(['duvet']))).toEqual(['bedding-fold-v1', 'bedding-drape-v1']);
  });

  it('PlacedItemSchema keeps fold and an absent fold stays absent', () => {
    expect(PlacedItemSchema.parse({ ...item, fold: true }).fold).toBe(true);
    expect('fold' in PlacedItemSchema.parse(item)).toBe(false);
    expect(PlacedItemSchema.safeParse({ ...item, fold: 'yes' }).success).toBe(false);
  });
});

describe('CV2-16e0a item params and host', () => {
  const scene = emptyScene('room');
  const host = { kind: 'RAIL', railId: 'rail-1' } as const;

  it('params needs item-params-v1, host needs item-host-v1, both need both, in order', () => {
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, params: { width: 1.2 } }] })).toEqual(['item-params-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, host }] })).toEqual(['item-host-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {}, host }] })).toEqual(['item-params-v1', 'item-host-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: { open: 0 }, compositionId: 'c1' }] }),
    ).toEqual(['modular-v1', 'item-params-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [item] })).toEqual([]);
  });
});

describe('CV2-21 curtain layers', () => {
  const scene = emptyScene('room');
  const rail = { id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 };

  it('needs curtain-layers-v1 only when a rail has layers, in order after the item keys', () => {
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [rail] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [{ ...rail, layers: [{}] }] })).toEqual(['curtain-layers-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {} }], curtainRails: [rail, { ...rail, id: 's', layers: [{ itemId: 'c' }, {}] }] }),
    ).toEqual(['item-params-v1', 'curtain-layers-v1']);
  });
});

describe('CV2-25a1 skirting presets', () => {
  const scene = emptyScene('room');
  const legacy = { key: 'wall/paint-white', height: 0.1 };
  const wall = { wallIndex: 0, at: [0, 0] as [number, number], enabled: false };

  it('is gated by SKIRTING_ENABLED and precedes material-color-v1', () => {
    expect(SCENE_CAPABILITIES.at(-17)).toBe('skirting-v1');
    expect(SCENE_CAPABILITY_FLAGS['skirting-v1']).toBe('SKIRTING_ENABLED');
  });

  it('a missing or legacy baseboard (key, height, thickness) needs nothing', () => {
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: legacy })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, thickness: 0.02 } })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: { key: 'skirting/oak', height: 0.1 } })).toEqual([]);
  });

  it('needs skirting-v1 for any of profile, productId, matchFloor, wallOverrides (an empty list included)', () => {
    const id = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';
    for (const extra of [{ profile: 'flat' }, { productId: id }, { productId: id, variantId: id }, { matchFloor: true as const }, { wallOverrides: [wall] }])
      expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, ...extra } }), JSON.stringify(extra)).toEqual(['skirting-v1']);
  });

  it('an empty wallOverrides list counts as absent', () => {
    expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, wallOverrides: [] } })).toEqual([]);
  });

  it('keeps SCENE_CAPABILITIES order after the curtain key', () => {
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {} }], curtainRails: [{ id: 'r', wallIndex: 0, offset: 1, length: 1, height: 2, layers: [{}] }], baseboard: { ...legacy, profile: 'flat' } }),
    ).toEqual(['item-params-v1', 'curtain-layers-v1', 'skirting-v1']);
  });
});

describe('LV-8 ADR-1 1a material-color-v1', () => {
  const scene = emptyScene('room');
  const colour = { key: 'wall/paint-white', colorHex: '#aabbcc' };

  it('is gated by MATERIAL_COLOR_ENABLED and precedes the design-layer keys', () => {
    expect(SCENE_CAPABILITIES.at(-16)).toBe('material-color-v1');
    expect(SCENE_CAPABILITY_FLAGS['material-color-v1']).toBe('MATERIAL_COLOR_ENABLED');
  });

  it('an old document and plain refs need nothing', () => {
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, floor: { key: 'floor/oak-light' }, ceiling: { key: 'c' }, walls: [{ wallIndex: 0, material: { key: 'k' } }] })).toEqual([]);
    expect(sceneUsesColorHex(scene)).toBe(false);
  });

  it('every material-like carrier of a colorHex needs it', () => {
    const cases: Record<string, object> = {
      floor: { floor: colour },
      defaultWall: { defaultWall: colour },
      walls: { walls: [{ wallIndex: 1, material: colour }] },
      ceiling: { ceiling: colour },
      structureFinishes: { structureFinishes: [{ structureId: 's', material: colour }] },
    };
    for (const [name, extra] of Object.entries(cases)) {
      expect(sceneUsesColorHex({ ...scene, ...extra }), name).toBe(true);
      expect(requiredSceneCapabilities({ ...scene, ...extra }), name).toContain('material-color-v1');
    }
  });

  it('keeps SCENE_CAPABILITIES order, colour last', () => {
    expect(requiredSceneCapabilities({ ...scene, floor: colour, items: [{ ...item, params: {} }] })).toEqual(['item-params-v1', 'material-color-v1']);
  });

  it('survives a parse round trip (old parser strips colorHex and keeps key is the old behaviour; this parser keeps both)', () => {
    const parsed = SceneDocumentSchema.parse({ schemaVersion: 1, roomId: 'r', floor: { key: 'floor/oak-light', colorHex: '#aabbcc' } });
    expect(parsed.floor).toEqual({ key: 'floor/oak-light', colorHex: '#aabbcc' });
    expect(requiredSceneCapabilities(parsed)).toEqual(['material-color-v1']);
  });
});

describe('CV3-09s storage-shelf-v1', () => {
  const scene = emptyScene('room');
  const guest = PlacedItemSchema.parse({ ...item, id: 'g1', anchor: 'SURFACE', parentItemId: 'i1' });

  it('follows match-origin-v1 and is gated by CUSTOM_STORAGE_ENABLED', () => {
    expect(SCENE_CAPABILITIES.indexOf('storage-shelf-v1')).toBe(SCENE_CAPABILITIES.indexOf('match-origin-v1') + 1);
    expect(SCENE_CAPABILITY_FLAGS['storage-shelf-v1']).toBe('CUSTOM_STORAGE_ENABLED');
  });

  it('parses a shelf address and keeps it; a top guest has none', () => {
    expect(PlacedItemSchema.parse({ ...guest, shelf: { zone: 'b2z1', cell: 0 } }).shelf).toEqual({ zone: 'b2z1', cell: 0 });
    expect(PlacedItemSchema.parse({ ...guest, shelf: { zone: 'b6z8', cell: 8 } }).shelf).toEqual({ zone: 'b6z8', cell: 8 });
    expect('shelf' in PlacedItemSchema.parse(guest)).toBe(false);
  });

  it('refuses a malformed address (zone key, cell range, extra keys)', () => {
    for (const shelf of [
      { zone: 'b0z1', cell: 0 }, { zone: 'b7z1', cell: 0 }, { zone: 'b1z9', cell: 0 }, { zone: 'b1z0', cell: 0 }, { zone: 'b1z1 ', cell: 0 },
      { zone: 'B1Z1', cell: 0 }, { zone: 'b1z1', cell: -1 }, { zone: 'b1z1', cell: 9 }, { zone: 'b1z1', cell: 1.5 }, { zone: 'b1z1' },
      { cell: 0 }, { zone: 'b1z1', cell: 0, extra: 1 },
    ])
      expect(PlacedItemSchema.safeParse({ ...guest, shelf }).success, JSON.stringify(shelf)).toBe(false);
  });

  it('needs storage-shelf-v1 only when an item has shelf, in SCENE_CAPABILITIES order', () => {
    expect(requiredSceneCapabilities({ ...scene, items: [item, guest] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, items: [item, { ...guest, shelf: { zone: 'b1z2', cell: 1 } }] })).toEqual(['storage-shelf-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, runId: 'r1' }, { ...guest, shelf: { zone: 'b1z2', cell: 1 }, origin: 'MATCH' }] }),
    ).toEqual(['custom-furniture-v1', 'match-origin-v1', 'storage-shelf-v1']);
  });

  it('a scene without shelf guests is unchanged byte for byte by a parse round trip', () => {
    const raw = { schemaVersion: 1, roomId: 'r', items: [item, guest] };
    const parsed = SceneDocumentSchema.parse(raw);
    expect(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
    expect(parsed.items.every((i) => !('shelf' in i))).toBe(true);
  });
});

describe('CV3-10 wall-treatments-v1', () => {
  const scene = emptyScene('room');
  const lining = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2.5, protrusion: 0.15 };
  const withZones = (zones: unknown[]) => SceneDocumentSchema.parse({ ...scene, designZones: zones });

  it('precedes saved-cameras-v1, light-profiles-v1 and light-lines-v1 and is gated by WALL_TREATMENTS_ENABLED', () => {
    expect(SCENE_CAPABILITIES.at(-9)).toBe('wall-treatments-v1');
    expect(SCENE_CAPABILITY_FLAGS['wall-treatments-v1']).toBe('WALL_TREATMENTS_ENABLED');
  });

  it('a plain lining needs only design-walls-v1; a panel, recesses or the LED switch add wall-treatments-v1 (last)', () => {
    expect(requiredSceneCapabilities(withZones([lining]))).toEqual(['design-walls-v1']);
    expect(requiredSceneCapabilities(withZones([{ ...lining, panel: { style: 'SLAT' } }]))).toEqual(['design-walls-v1', 'wall-treatments-v1']);
    expect(requiredSceneCapabilities(withZones([{ ...lining, recesses: [] }]))).toEqual(['design-walls-v1', 'wall-treatments-v1']);
    const led = SceneDocumentSchema.parse({ ...scene, lighting: { preset: 'DAYLIGHT', fixtureItemId: null, builtInLedOn: false } });
    expect(requiredSceneCapabilities(led)).toEqual(['wall-treatments-v1']);
  });
});

describe('S7-02 light-profiles-v1', () => {
  const scene = emptyScene('room');

  it('precedes light-lines-v1 and is gated by LIGHT_PROFILES_ENABLED', () => {
    expect(SCENE_CAPABILITIES.at(-7)).toBe('light-profiles-v1');
    expect(SCENE_CAPABILITY_FLAGS['light-profiles-v1']).toBe('LIGHT_PROFILES_ENABLED');
  });

  it('parses valid profileId, drops invalid/empty profileId without rejecting scene, and requires light-profiles-v1 only when set', () => {
    const withProfile = SceneDocumentSchema.parse({
      ...scene,
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 'f1', profileId: 'spot-24' }] },
    });
    expect(withProfile.lighting.fixtures?.[0]?.profileId).toBe('spot-24');
    expect(requiredSceneCapabilities(withProfile)).toEqual(['light-profiles-v1']);

    const withInvalid = SceneDocumentSchema.parse({
      ...scene,
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 'f1', profileId: '' }, { itemId: 'f2', profileId: 123 }] },
    });
    expect(withInvalid.lighting.fixtures?.[0]?.profileId).toBeUndefined();
    expect(withInvalid.lighting.fixtures?.[1]?.profileId).toBeUndefined();
    expect(requiredSceneCapabilities(withInvalid)).toEqual([]);

    const legacy = SceneDocumentSchema.parse({
      ...scene,
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 'f1', beam: 36, optic: 'OPAL' }] },
    });
    expect(legacy.lighting.fixtures?.[0]).toMatchObject({ beam: 36, optic: 'OPAL' });
    expect(requiredSceneCapabilities(legacy)).toEqual([]);
  });
});

describe('CV3-11 light-lines-v1', () => {
  const scene = emptyScene('room');
  const withZones = (zones: unknown[]) => SceneDocumentSchema.parse({ ...scene, designZones: zones });
  const lining = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2.5, protrusion: 0.15 };
  const recess = { id: 'r1', from: 1, to: 1.6, bottom: 0.9, top: 1.8, depth: 0.12 };

  it('precedes the bedding keys and is gated by LIGHT_LINES_ENABLED', () => {
    expect(SCENE_CAPABILITIES.at(-6)).toBe('light-lines-v1');
    expect(SCENE_CAPABILITY_FLAGS['light-lines-v1']).toBe('LIGHT_LINES_ENABLED');
  });

  it('a light line or stair light needs only light-lines-v1; a recess extra adds the wall keys; a plain recess does not need it', () => {
    expect(requiredSceneCapabilities(withZones([{ id: 'c', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } }]))).toEqual(['light-lines-v1']);
    expect(requiredSceneCapabilities(withZones([{ id: 's', kind: 'STAIR_LIGHT', connectionId: 'c1', mode: 'NOSING', every: 1 }]))).toEqual(['light-lines-v1']);
    expect(requiredSceneCapabilities(withZones([{ ...lining, recesses: [{ ...recess, ledSides: true }] }]))).toEqual(['design-walls-v1', 'wall-treatments-v1', 'light-lines-v1']);
    expect(requiredSceneCapabilities(withZones([{ ...lining, recesses: [recess] }]))).toEqual(['design-walls-v1', 'wall-treatments-v1']);
  });
});
