/** CV3-09a (reviews R1, R2, R9) — the engine side of the storage contracts: no generator yet, v2 revisions readable, kitchen price intact. */
import { describe, expect, it } from 'vitest';
import { STORAGE_MODULE_TYPES, ConfigModuleTypeSchema, type ConfigModuleType, type ConfigRevisionPayloadV2 } from '@keyif/scene-schema';
import { carcassVariantOf, wellKnownOptionIssues } from './carcass/options';
import { CATALOG, lineMember } from './runs/parts.testkit';
import { referencePrice } from './runs/referencePrice';
import { templateCatalogOf, type TemplateCatalogSource } from './templateCatalog';
import { RENODA_REFERENCE_CARD_V1 as CARD } from '@keyif/scene-schema';

const v1 = {
  params: { width: { min: 0.4, max: 1.2 }, height: { min: 2.0, max: 2.6 }, depth: { min: 0.4, max: 0.65 } },
  options: {},
  finishKinds: ['frontFinish'],
};
const v2: ConfigRevisionPayloadV2 = {
  ...v1,
  interior: {
    bays: { min: 1, max: 3 },
    bayWidth: { min: 300, max: 900 },
    zonesMax: 4,
    zoneKinds: ['SHELVES', 'HANG'],
    fronts: ['OPEN', 'DOOR'],
    default: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] },
  },
} as ConfigRevisionPayloadV2;

describe('CV3-09a registry (review R2)', () => {
  it('every storage module type maps to a storage variant (CV3-09b1 registry); 09b2 draws storage, filler and end panel', () => {
    for (const type of ConfigModuleTypeSchema.options as readonly ConfigModuleType[]) {
      const variant = carcassVariantOf(type, undefined);
      if ((STORAGE_MODULE_TYPES as readonly string[]).includes(type)) expect(variant).toMatch(/^storage/);
    }
    expect(carcassVariantOf('BASE', undefined)).toBe('base');
  });

  it('a storage template is refused at write time until its generator exists (sliding and corner: 09c)', () => {
    for (const type of STORAGE_MODULE_TYPES)
      expect(wellKnownOptionIssues(type, v2).map((i) => i.code).includes('carcass-unsupported')).toBe(type === 'STORAGE_SLIDING' || type === 'STORAGE_CORNER');
  });
});

describe('CV3-09a template catalogue reads payload versions (review R9)', () => {
  const source = (rows: TemplateCatalogSource['revisions']): TemplateCatalogSource => ({
    products: [{ id: 'wardrobe', available: true, configTemplate: { lineId: 'line', lineStatus: 'ACTIVE', moduleType: 'STORAGE', currentRev: 1 } }],
    revisions: rows,
    lines: [{ id: 'line', options: {}, carcassDefaults: {} }],
  });

  it('reads a version 2 revision with its interior, and ignores a version this build does not know', () => {
    const known = templateCatalogOf(source([{ productId: 'wardrobe', rev: 1, payloadVersion: 2, payload: v2 }]));
    const revision = known.get('wardrobe')!.revisions.get(1) as ConfigRevisionPayloadV2 | undefined;
    expect(revision?.interior?.zonesMax).toBe(4);
    const unknown = templateCatalogOf(source([{ productId: 'wardrobe', rev: 1, payloadVersion: 3, payload: v2 }]));
    expect(unknown.get('wardrobe')!.revisions.size).toBe(0);
  });

  it('a version 1 row that carries an interior is not readable', () => {
    const cat = templateCatalogOf(source([{ productId: 'wardrobe', rev: 1, payloadVersion: 1, payload: v2 }]));
    expect(cat.get('wardrobe')!.revisions.size).toBe(0);
  });
});

describe('CV3-09a kitchen estimate with storage types present (review R1)', () => {
  it('a storage module adds no kitchen line and does not break the estimate', () => {
    const kitchen = lineMember('a', 'r', 0, 'base');
    const storage = lineMember('b', 'r', 0.6, 'base');
    const catalog = new Map(CATALOG);
    catalog.set('storage', { ...CATALOG.get('base')!, moduleType: 'STORAGE' });
    const withStorage = { ...storage, productId: 'storage' };
    const alone = referencePrice({ items: [kitchen] }, CATALOG, [], CARD);
    const mixed = referencePrice({ items: [kitchen, withStorage] }, catalog, [], CARD);
    expect(mixed.mid).toBe(alone.mid);
    expect(alone.mid).toBeGreaterThan(0);
  });
});
