import { describe, expect, it } from 'vitest';
import {
  CONFIG_MODULE_ANCHOR,
  CONFIG_MODULE_CATEGORY_SLUG,
  CONFIG_MODULE_CATEGORY_SLUGS,
  isConfigModuleCategorySlug,
  lineKindOfModuleType,
  CONFIG_PAYLOAD_VERSION,
  ConfigModuleTypeSchema,
  ConfigRevisionPayloadV1Schema,
  ConfigRevisionPayloadV2Schema,
  KITCHEN_MODULE_TYPES,
  KitchenModuleTypeSchema,
  PlacedItemConfigSchema,
  PlacedItemSchema,
  RENODA_REFERENCE_CARD_V1,
  RateCardV1Schema,
  SCENE_CAPABILITY_FLAGS,
  STORAGE_MODULE_TYPES,
  StorageInteriorSchema,
  configPayloadVersionFor,
  configRevisionPayloadIssues,
  configRevisionPayloadSchemaFor,
  emptyScene,
  isKitchenModuleType,
  isStorageModuleType,
  requiredSceneCapabilities,
  storageInteriorSizeIssues,
  type ConfigModuleType,
  type ConfigRevisionPayloadV2,
} from './index';

const zone = (extra: object = {}) => ({ kind: 'SHELVES', n: 3, front: 'DOOR', ...extra });
const interior = { bays: [{ zones: [zone({ h: 1200 }), zone({ kind: 'HANG', n: undefined, front: 'OPEN' })] }, { w: 600, zones: [zone()] }] };

describe('CV3-09a module types (§3.1, review R1/R2)', () => {
  it('storage types extend the module types; kitchen types are exactly the eleven of before', () => {
    expect(KITCHEN_MODULE_TYPES).toHaveLength(11);
    expect(STORAGE_MODULE_TYPES).toEqual(['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER', 'STORAGE_FILLER', 'STORAGE_END_PANEL']);
    expect(ConfigModuleTypeSchema.options).toEqual([...KITCHEN_MODULE_TYPES, ...STORAGE_MODULE_TYPES]);
    for (const type of ConfigModuleTypeSchema.options) expect(isStorageModuleType(type)).toBe(STORAGE_MODULE_TYPES.includes(type as never));
    expect(isKitchenModuleType('BASE')).toBe(true);
    expect(isKitchenModuleType('STORAGE')).toBe(false);
  });

  it('every storage type is a FLOOR anchor and every module type has an anchor', () => {
    for (const type of STORAGE_MODULE_TYPES) expect(CONFIG_MODULE_ANCHOR[type]).toBe('FLOOR');
    for (const type of ConfigModuleTypeSchema.options) expect(['FLOOR', 'WALL']).toContain(CONFIG_MODULE_ANCHOR[type]);
  });

  it('the kitchen rate card still parses with the storage types present, and refuses a missing kitchen rate', () => {
    expect(ConfigModuleTypeSchema.options.length).toBeGreaterThan(KitchenModuleTypeSchema.options.length);
    expect(Object.keys(RENODA_REFERENCE_CARD_V1.modules).sort()).toEqual([...KitchenModuleTypeSchema.options].sort());
    expect(RateCardV1Schema.safeParse(RENODA_REFERENCE_CARD_V1).success).toBe(true);
    const { BASE: _dropped, ...rest } = RENODA_REFERENCE_CARD_V1.modules;
    expect(RateCardV1Schema.safeParse({ ...RENODA_REFERENCE_CARD_V1, modules: rest }).success).toBe(false);
  });
});

describe('CV3-09a storage interior schema (§3.2)', () => {
  it('accepts a grid and the item config carries it', () => {
    expect(StorageInteriorSchema.safeParse(interior).success).toBe(true);
    const config = { templateRev: 1, width: 1.2, height: 2.4, depth: 0.6, interior };
    expect(PlacedItemConfigSchema.parse(config).interior).toEqual(StorageInteriorSchema.parse(interior));
    expect(PlacedItemConfigSchema.safeParse({ templateRev: 1, width: 1.2, height: 2.4, depth: 0.6 }).success).toBe(true);
  });

  it('CV3-09r-6: the LED option is optional and boolean (a saved interior without it parses unchanged)', () => {
    expect(StorageInteriorSchema.parse(interior)).not.toHaveProperty('led');
    expect(StorageInteriorSchema.parse({ ...interior, led: true }).led).toBe(true);
    expect(StorageInteriorSchema.safeParse({ ...interior, led: 'on' }).success).toBe(false);
  });

  it.each([
    ['no bays', { bays: [] }],
    ['seven bays', { bays: Array.from({ length: 7 }, () => ({ zones: [zone()] })) }],
    ['a bay without zones', { bays: [{ zones: [] }] }],
    ['nine zones in a bay', { bays: [{ zones: Array.from({ length: 9 }, () => zone()) }] }],
    ['an unknown zone kind', { bays: [{ zones: [zone({ kind: 'RAIL' })] }] }],
    ['an unknown front', { bays: [{ zones: [zone({ front: 'MIRROR' })] }] }],
    ['a missing front', { bays: [{ zones: [{ kind: 'HANG' }] }] }],
    ['a fractional height', { bays: [{ zones: [zone({ h: 100.5 })] }] }],
    ['a zone below 100 mm', { bays: [{ zones: [zone({ h: 99 })] }] }],
    ['a zone above 3000 mm', { bays: [{ zones: [zone({ h: 3001 })] }] }],
    ['nine shelves', { bays: [{ zones: [zone({ n: 9 })] }] }],
    ['a bay under 200 mm', { bays: [{ w: 199, zones: [zone()] }] }],
    ['a bay over 1500 mm', { bays: [{ w: 1501, zones: [zone()] }] }],
    ['a bad hinge', { bays: [{ hinge: 'X', zones: [zone()] }] }],
    ['an extra bay key', { bays: [{ zones: [zone()], extra: 1 }] }],
    ['an extra zone key', { bays: [{ zones: [zone({ extra: 1 })] }] }],
    ['an extra interior key', { bays: [{ zones: [zone()] }], extra: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(StorageInteriorSchema.safeParse(value).success).toBe(false);
  });

  it('refuses more than 24 zones in one module (R5), even when every bay is within its own limit', () => {
    const bay = (zones: number) => ({ zones: Array.from({ length: zones }, () => zone()) });
    expect(StorageInteriorSchema.safeParse({ bays: [bay(8), bay(8), bay(8)] }).success).toBe(true);
    expect(StorageInteriorSchema.safeParse({ bays: [bay(8), bay(8), bay(8), bay(1)] }).success).toBe(false);
    expect(storageInteriorSizeIssues({ bays: [bay(8), bay(8), bay(8), bay(1)] })).toEqual(['too-many-zones']);
    expect(storageInteriorSizeIssues(interior as never)).toEqual([]);
  });

  it('refuses a serialised interior above 1.5 kB (R5)', () => {
    const fat = { bays: Array.from({ length: 6 }, () => ({ w: 1500, hinge: 'L', zones: Array.from({ length: 4 }, () => zone({ h: 3000, n: 8, front: 'GLASS' })) })) };
    expect(StorageInteriorSchema.safeParse(fat).success).toBe(true);
    // 25 characters of padding cannot be added through the strict schema, so the byte rule is exercised on the helper.
    expect(storageInteriorSizeIssues({ ...fat, pad: 'x'.repeat(200) } as never)).toEqual(['too-large']);
  });
});

describe('CV3-09 per-zone LED switch', () => {
  it('a zone takes an optional boolean `led`; nothing else', () => {
    const zone = { kind: 'HANG', front: 'DOOR' };
    expect(StorageInteriorSchema.parse({ led: true, bays: [{ zones: [{ ...zone, led: false }] }] }).bays[0]!.zones[0]!.led).toBe(false);
    expect(StorageInteriorSchema.parse({ bays: [{ zones: [zone] }] }).bays[0]!.zones[0]).not.toHaveProperty('led');
    expect(StorageInteriorSchema.safeParse({ bays: [{ zones: [{ ...zone, led: 'off' }] }] }).success).toBe(false);
  });
  it('a zone takes an optional cell mask `ledOff` (1..511)', () => {
    const zone = { kind: 'SHELVES', n: 3, front: 'OPEN' };
    const parse = (ledOff: unknown) => StorageInteriorSchema.safeParse({ led: true, bays: [{ zones: [{ ...zone, ledOff }] }] }).success;
    expect([parse(1), parse(511), parse(0), parse(512), parse(1.5), parse([1])]).toEqual([true, true, false, false, false, false]);
  });
});

describe('CV3-09a capability custom-furniture-v3 (§3.5)', () => {
  const placed = (config?: object) =>
    PlacedItemSchema.parse({ id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', ...(config ? { config } : {}) });
  const base = { templateRev: 1, width: 1.2, height: 2.4, depth: 0.6 };
  const scene = emptyScene('room');

  it('an item with interior needs v1 and v3; a kitchen config needs v1 only', () => {
    expect(requiredSceneCapabilities({ ...scene, items: [placed({ ...base, interior })] })).toEqual(['custom-furniture-v1', 'custom-furniture-v3']);
    expect(requiredSceneCapabilities({ ...scene, items: [placed(base)] })).toEqual(['custom-furniture-v1']);
    expect(requiredSceneCapabilities(scene)).toEqual([]);
  });

  it('v3 is gated by CUSTOM_STORAGE_ENABLED', () => {
    expect(SCENE_CAPABILITY_FLAGS['custom-furniture-v3']).toBe('CUSTOM_STORAGE_ENABLED');
  });
});

const v1Payload = {
  params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.65 } },
  options: { doors: { values: [1, 2], default: 1 } },
  finishKinds: ['frontFinish'],
};
const declared = {
  bays: { min: 1, max: 4 },
  bayWidth: { min: 300, max: 900 },
  zonesMax: 6,
  zoneKinds: ['SHELVES', 'HANG', 'DRAWERS'],
  fronts: ['OPEN', 'DOOR', 'GLASS'],
  default: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] },
};
const v2Payload = { ...v1Payload, interior: declared };

describe('CV3-09a payload version 2 (§3.4, review R9)', () => {
  it('selects the schema by version; unknown versions are undefined', () => {
    expect(configRevisionPayloadSchemaFor(1)).toBe(ConfigRevisionPayloadV1Schema);
    expect(configRevisionPayloadSchemaFor(2)).toBe(ConfigRevisionPayloadV2Schema);
    expect(configRevisionPayloadSchemaFor(0)).toBeUndefined();
    expect(configRevisionPayloadSchemaFor(3)).toBeUndefined();
  });

  it('the write version follows the module type: 2 for the three carcass types, 1 for the rest', () => {
    const twos = ConfigModuleTypeSchema.options.filter((t: ConfigModuleType) => configPayloadVersionFor(t) === 2);
    expect(twos).toEqual(['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER']);
    expect(CONFIG_PAYLOAD_VERSION).toBe(1);
    for (const type of KITCHEN_MODULE_TYPES) expect(configPayloadVersionFor(type)).toBe(1);
  });

  it('version 1 is unchanged: it still refuses interior and layout, and a kitchen payload parses byte for byte', () => {
    expect(ConfigRevisionPayloadV1Schema.safeParse(v1Payload).success).toBe(true);
    expect(JSON.stringify(ConfigRevisionPayloadV1Schema.parse(v1Payload))).toBe(JSON.stringify(v1Payload));
    expect(ConfigRevisionPayloadV1Schema.safeParse(v2Payload).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v1Payload, layout: {} }).success).toBe(false);
  });

  it('version 2 parses with and without interior and stays strict', () => {
    const parsed = ConfigRevisionPayloadV2Schema.parse(v2Payload);
    expect(parsed.interior?.zonesMax).toBe(6);
    expect(ConfigRevisionPayloadV2Schema.safeParse(v1Payload).success).toBe(true);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, extra: 1 }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, extra: 1 } }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, bays: { min: 0, max: 4 } } }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, zonesMax: 9 } }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, zoneKinds: [] } }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, fronts: ['SLAB'] } }).success).toBe(false);
    expect(ConfigRevisionPayloadV2Schema.safeParse({ ...v2Payload, interior: { ...declared, default: { bays: [] } } }).success).toBe(false);
  });

  const issues = (payload: object, type?: ConfigModuleType) =>
    configRevisionPayloadIssues(ConfigRevisionPayloadV2Schema.parse(payload) as ConfigRevisionPayloadV2, type).map((i) => `${i.path}:${i.code}`);

  it('write time: a storage carcass type requires interior, a kitchen type refuses it', () => {
    expect(issues(v2Payload, 'STORAGE')).toEqual([]);
    expect(issues(v1Payload, 'STORAGE')).toEqual(['interior:interior-required']);
    expect(issues(v1Payload, 'STORAGE_SLIDING')).toEqual(['interior:interior-required']);
    expect(issues(v1Payload, 'STORAGE_CORNER')).toEqual(['interior:interior-required']);
    expect(issues(v2Payload, 'BASE')).toEqual(['interior:interior-not-allowed']);
    expect(issues(v1Payload, 'BASE')).toEqual([]);
    expect(issues(v1Payload, 'STORAGE_FILLER')).toEqual([]);
    expect(issues(v2Payload, 'STORAGE_FILLER')).toEqual(['interior:interior-not-allowed']);
  });

  it('write time: inverted ranges, duplicates and a default outside its own bounds', () => {
    const withInterior = (extra: object) => ({ ...v1Payload, interior: { ...declared, ...extra } });
    expect(issues(withInterior({ bays: { min: 3, max: 2 } }))).toContain('interior.bays:range-inverted');
    expect(issues(withInterior({ bayWidth: { min: 900, max: 300 } }))).toContain('interior.bayWidth:range-inverted');
    expect(issues(withInterior({ zoneKinds: ['HANG', 'HANG'] }))).toContain('interior.zoneKinds:duplicate');
    expect(issues(withInterior({ fronts: ['OPEN', 'OPEN'] }))).toContain('interior.fronts:duplicate');
    expect(issues(withInterior({ bays: { min: 2, max: 4 } }))).toContain('interior.default.bays:default-invalid');
    expect(issues(withInterior({ default: { bays: [{ w: 1000, zones: [{ kind: 'HANG', front: 'DOOR' }] }] } }))).toContain('interior.default.bays[0].w:default-invalid');
    expect(issues(withInterior({ zonesMax: 1, default: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }, { kind: 'HANG', front: 'DOOR' }] }] } }))).toContain('interior.default.bays[0].zones:default-invalid');
    expect(issues(withInterior({ zoneKinds: ['SHELVES'] }))).toContain('interior.default.bays[0].zones[0]:default-invalid');
    expect(issues(withInterior({ fronts: ['OPEN'] }))).toContain('interior.default.bays[0].zones[0]:default-invalid');
  });
});

describe('CV3-09f reserved template leaves (§6, review R4)', () => {
  it('one leaf per line kind; the kitchen constant stays the kitchen value', () => {
    expect(CONFIG_MODULE_CATEGORY_SLUGS).toEqual({ KITCHEN: 'mutfak-modulu', STORAGE: 'dolap-modulu' });
    expect(CONFIG_MODULE_CATEGORY_SLUG).toBe('mutfak-modulu');
    expect(isConfigModuleCategorySlug('mutfak-modulu')).toBe(true);
    expect(isConfigModuleCategorySlug('dolap-modulu')).toBe(true);
    expect(isConfigModuleCategorySlug('dolap')).toBe(false);
    expect(isConfigModuleCategorySlug(null)).toBe(false);
  });
  it('a module type belongs to the line kind of its family', () => {
    for (const t of STORAGE_MODULE_TYPES) expect(lineKindOfModuleType(t)).toBe('STORAGE');
    for (const t of KITCHEN_MODULE_TYPES) expect(lineKindOfModuleType(t)).toBe('KITCHEN');
  });
});
