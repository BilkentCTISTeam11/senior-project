import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AXIS_MAPPING,
  CategoryRolesSchema,
  DEFAULT_LIMITS,
  OPENING_KIND_CATEGORY,
  createSelection,
  evaluateGate,
  hasBrandToken,
  sha256,
  type CatalogManifest,
  type CatalogRecord,
} from './index';
import {
  G2A_ASSET_IDS,
  G2A_CANARY_ASSET_IDS,
  G2A_COLOUR_KEYS,
  G2A_FIXTURE_SET,
  G2A_PRICE_BANDS,
  G2A_RECEIPT_LIMITS,
  G2A_TYPE_FACTS,
  G2A_TYPE_KEYS,
  g2aAssetId,
  g2aAssetParts,
  g2aDescriptionTr,
  g2aExpectedSourcesBytes,
  g2aFamilies,
  g2aFamilyKey,
  g2aNameTr,
  g2aOpeningReceipts,
  g2aOuterSize,
  g2aPriceViolations,
  g2aRecordViolation,
  g2aReviewedPrices,
  g2aSourceRow,
  g2aSourceRowsFromReceipts,
  g2aSourcesBytes,
  g2aSourcesDrift,
  validateG2aFixtureRows,
  type G2aGeneratorReceipt,
} from './opening-g2a';
import { openingBlockViolations } from './opening';
import {
  OPENING_SETS,
  OPENING_SET_NAMES,
  isMobileDroppedMaterial,
  openingMobileGlassMismatch,
  openingSetOf,
  openingSetOfModel,
} from './opening-sets';
import { OPENING_FIXTURE_SOURCES_SHA256 } from './fixture-policy';
import {
  OPENING_DELTA_PINS,
  OPENING_DELTA_PINS_G2A,
  OPENING_DELTA_PINS_G3A,
} from './opening-delta';
import { loadOpeningDefaults } from './opening-delta';
import { OPENING_DEFAULTS_BYTES, OPENING_DEFAULTS_G2A_BYTES } from './opening-delta-data';

const data = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url));
const roles = CategoryRolesSchema.parse(JSON.parse(data('category-roles.json').toString()));
const leaves = Object.keys(roles);
const hash = sha256('source');
const artifact = { path: 'CV2-03-assets-handoff.md', sha256: hash };
const scaleHash = sha256('generator-params');
const scaleArtifact = { path: 'scale.json', sha256: scaleHash, kind: 'generator_params' as const };
const licence = {
  id: 'CC0-1.0',
  termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  attribution: 'Renoda, CC0',
  changes: 'none',
  author: 'Renoda',
  sourceUrl: 'https://renoda.app/credits',
};
const CANARY = 'pencere-vasistas-beyaz-90x120';
const BALCONY = 'kapi-balkon-beyaz-90x220';

type Tuple = [number, number, number];
const sizeOf = (id: string) => g2aAssetParts(id)!.size;

/**
 * A PVC window record: the PVC frame is 70 mm deep and the inner denizlik reaches z = +0.08 while the outer drip reaches z = -0.08 (spec rev 2
 * section 8.1); outer width = nominal, outer height = nominal + 0.02.
 */
function g2aRecord(id: string, overrides: Partial<CatalogRecord> = {}): CatalogRecord {
  const { type, size } = g2aAssetParts(id)!;
  const facts = G2A_TYPE_FACTS[type];
  const outer = g2aOuterSize(size);
  const bounds = {
    min: [-outer.width / 2, 0, -0.08] as Tuple,
    max: [outer.width / 2, outer.height, 0.08] as Tuple,
  };
  const asset = (path: string) => ({
    path,
    sha256: sha256(path),
    bytes: 100,
    triangles: 10,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 4, primitiveCount: 4 },
    bounds,
    origin: 'measured_bounds' as const,
    front: { value: '+Z', artifactSha256: hash },
  });
  return {
    source: 'renoda-fixture',
    familyKey: `renoda-fixture:family:${'a'.repeat(32)}`,
    modelId: id,
    selectedSeed: true,
    status: 'ok',
    categorySlug: facts.category,
    role: 'opening',
    mount: 'wall',
    privateSourceName: id,
    facts: 'inspected',
    dimensions: { width: outer.width, height: outer.height, depth: 0.16 },
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'generator_params',
      values: { width: outer.width, height: outer.height, depth: 0.16 },
      axisOrder: AXIS_MAPPING,
      evidenceSha256: scaleHash,
    },
    primary: asset('primary.glb'),
    mobile: asset('mobile.glb'),
    images: [1, 2].map((n) => ({
      path: `${n}.png`,
      bytes: 100,
      sha256: sha256(String(n)),
      width: 800,
      height: 900,
      role: n === 1 ? ('studio_render' as const) : ('room_render' as const),
      licence: structuredClone(licence),
    })),
    modelProvenance: {
      licence: structuredClone(licence),
      appearance: { value: 'handoff-described appearance', artifactSha256: hash },
      generator: {
        name: 'gen_opening.py',
        termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    },
    opening: {
      type: facts.kind === 'door' ? 'DOOR' : 'WINDOW',
      operation: facts.operation,
      nominal: { width: size[0] / 100, height: size[1] / 100 },
      glazed: true,
      glassMeshes: ['Glass'],
      materialNames: ['Frame', 'Glass', 'Sash', 'Spacer'],
      sillHeight: facts.sillHeight,
    },
    ...overrides,
  };
}
function gate(input: CatalogRecord) {
  const record = { ...input, familyKey: `${input.source}:family:${'a'.repeat(32)}` };
  const m: CatalogManifest = {
    schemaVersion: 1,
    sourceSet: record.source,
    revision: 'r1',
    sourceArtifacts: [artifact, scaleArtifact],
    records: [record],
  };
  return evaluateGate(
    [m],
    createSelection([m], 'r1', [artifact, scaleArtifact]),
    DEFAULT_LIMITS,
    roles,
    leaves,
    hash,
  ).records[0]!;
}
const withZ = (id: string, zMin: number, zMax: number) => {
  const base = g2aRecord(id);
  const bounds = {
    min: [base.primary!.bounds.min[0], 0, zMin] as Tuple,
    max: [base.primary!.bounds.max[0], base.primary!.bounds.max[1], zMax] as Tuple,
  };
  return g2aRecord(id, {
    primary: { ...base.primary!, bounds },
    mobile: { ...(base.mobile as NonNullable<CatalogRecord['primary']>), bounds },
  });
};

describe('CV2-16g2a tables', () => {
  it('has 33 assets: 27 windows and 6 balcony doors, 4 types x 3 colours, canary pencere-vasistas-beyaz-90x120', () => {
    expect(G2A_ASSET_IDS).toHaveLength(33);
    expect(new Set(G2A_ASSET_IDS).size).toBe(33);
    expect(G2A_ASSET_IDS.filter((id) => id.startsWith('pencere-'))).toHaveLength(27);
    expect(G2A_ASSET_IDS.filter((id) => id.startsWith('kapi-balkon-'))).toHaveLength(6);
    expect(G2A_TYPE_KEYS).toEqual(['sabit', 'vasistas', 'cift-kanat', 'balkon']);
    expect(G2A_COLOUR_KEYS).toEqual(['beyaz', 'antrasit', 'altin-mese']);
    expect(G2A_CANARY_ASSET_IDS).toEqual([CANARY]);
    expect(g2aAssetId('cift-kanat', 'altin-mese', [180, 140])).toBe(
      'pencere-cift-kanat-altin-mese-180x140',
    );
    expect(g2aAssetParts('pencere-cift-kanat-altin-mese-180x140')).toEqual({
      type: 'cift-kanat',
      colour: 'altin-mese',
      size: [180, 140],
    });
    expect(g2aAssetParts('pencere-cift-kanat-altin-mese-180x150')).toBeNull();
    expect(g2aAssetParts('pencere-balkon-beyaz-90x220')).toBeNull();
  });

  it('maps window to pencere (FIXED, TILT_TURN, DOUBLE_LEAF) and balcony to kapi (SINGLE_LEAF), glazed, sill 0.90 / 0', () => {
    const ops = (type: string) => [
      ...new Set(
        Object.entries(G2A_FIXTURE_SET)
          .filter(([id]) => g2aAssetParts(id)!.type === type)
          .map(([, e]) => `${e.kind}:${e.category}:${e.operation}:${e.sillHeight}:${e.glazed}`),
      ),
    ];
    expect(ops('sabit')).toEqual(['window:pencere:FIXED:0.9:true']);
    expect(ops('vasistas')).toEqual(['window:pencere:TILT_TURN:0.9:true']);
    expect(ops('cift-kanat')).toEqual(['window:pencere:DOUBLE_LEAF:0.9:true']);
    expect(ops('balkon')).toEqual(['door:kapi:SINGLE_LEAF:0:true']);
    expect(G2A_FIXTURE_SET[CANARY]!.nominal).toEqual({ width: 0.9, height: 1.2 });
    expect(G2A_FIXTURE_SET[BALCONY]!.nominal).toEqual({ width: 0.9, height: 2.2 });
    expect(OPENING_KIND_CATEGORY.window).toBe('pencere');
    expect(OPENING_KIND_CATEGORY.door).toBe('kapi');
  });

  it('outer width = nominal and outer height = nominal + 0.02 (spec rev 2 section 8.1)', () => {
    expect(g2aOuterSize([120, 120])).toEqual({ width: 1.2, height: 1.22 });
    expect(g2aOuterSize([150, 140])).toEqual({ width: 1.5, height: 1.42 });
    expect(g2aOuterSize([90, 220])).toEqual({ width: 0.9, height: 2.22 });
    for (const [id, e] of Object.entries(G2A_FIXTURE_SET)) {
      const o = g2aOuterSize(sizeOf(id));
      expect(o.width).toBe(e.nominal.width);
      expect(o.height - e.nominal.height).toBeCloseTo(0.02, 9);
    }
  });

  it('pins the outer sizes the scene-engine window tests rely on (windowG2a.test.ts)', () => {
    expect(g2aOuterSize([120, 120])).toEqual({ width: 1.2, height: 1.22 });
    expect(g2aOuterSize([90, 140])).toEqual({ width: 0.9, height: 1.42 });
    expect(g2aOuterSize([150, 140])).toEqual({ width: 1.5, height: 1.42 });
    expect(g2aOuterSize([180, 140])).toEqual({ width: 1.8, height: 1.42 });
    expect(G2A_FIXTURE_SET['pencere-sabit-beyaz-120x120']!.operation).toBe('FIXED');
    expect(G2A_FIXTURE_SET['pencere-vasistas-beyaz-90x140']!.operation).toBe('TILT_TURN');
    expect(G2A_FIXTURE_SET['pencere-cift-kanat-beyaz-150x140']!.operation).toBe('DOUBLE_LEAF');
    expect(G2A_FIXTURE_SET['pencere-cift-kanat-beyaz-180x140']!.sillHeight).toBe(0.9);
  });

  it('builds 12 SIZE families (type x colour) with the shared key sha256("g2a:type:colour")[:32], ordered by area', () => {
    const families = g2aFamilies();
    expect(families).toHaveLength(12);
    expect(new Set(families.map((f) => f.familyKey)).size).toBe(12);
    expect(g2aFamilyKey('vasistas', 'beyaz')).toBe(
      `renoda-fixture:family:${createHash('sha256').update('g2a:vasistas:beyaz').digest('hex').slice(0, 32)}`,
    );
    expect(g2aFamilyKey('cift-kanat', 'altin-mese')).toBe(
      `renoda-fixture:family:${createHash('sha256').update('g2a:cift-kanat:altin-mese').digest('hex').slice(0, 32)}`,
    );
    for (const family of families) {
      const areas = family.members.map((m) => m.size[0] * m.size[1]);
      expect([...areas].sort((a, b) => a - b)).toEqual(areas);
      expect(new Set(areas).size).toBe(areas.length);
      expect(family.members.map((m) => m.sortOrder)).toEqual(areas.map((_, i) => i));
      expect(family.members.filter((m) => m.isDefault)).toHaveLength(1);
    }
    const vasistas = families.find((f) => f.type === 'vasistas' && f.colour === 'beyaz')!;
    expect(vasistas.members.map((m) => m.label)).toEqual([
      '60 × 120 cm',
      '90 × 120 cm',
      '90 × 140 cm',
    ]);
    expect(vasistas.members.find((m) => m.isDefault)!.modelId).toBe(CANARY);
    expect(
      families
        .find((f) => f.type === 'balkon' && f.colour === 'antrasit')!
        .members.map((m) => m.modelId),
    ).toEqual(['kapi-balkon-antrasit-80x220', 'kapi-balkon-antrasit-90x220']);
    expect(families.flatMap((f) => f.members.map((m) => m.modelId)).sort()).toEqual(
      [...G2A_ASSET_IDS].sort(),
    );
  });

  it('names and descriptions carry the reviewed Turkish copy and no brand token', () => {
    expect(g2aNameTr(CANARY)).toBe('PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm');
    expect(g2aNameTr('kapi-balkon-altin-mese-90x220')).toBe(
      'PVC Balkon Kapısı, Altın Meşe — 90 × 220 cm',
    );
    expect(g2aNameTr('pencere-sabit-antrasit-60x120')).toBe(
      'PVC Pencere, Sabit, Antrasit — 60 × 120 cm',
    );
    expect(g2aNameTr('pencere-cift-kanat-beyaz-180x140')).toBe(
      'PVC Pencere, Çift Kanat, Beyaz — 180 × 140 cm',
    );
    expect(() => g2aNameTr('pencere-x-beyaz-90x120')).toThrow('opening_name_unmapped');
    expect(new Set(G2A_ASSET_IDS.map(g2aNameTr)).size).toBe(33);
    for (const id of G2A_ASSET_IDS) {
      expect(hasBrandToken(g2aNameTr(id))).toBe(false);
      const text = g2aDescriptionTr(id);
      expect(hasBrandToken(text)).toBe(false);
      expect(text.length).toBeLessThanOrEqual(600);
      expect(text).toContain('4+16+4 ısıcam');
      const { type } = g2aAssetParts(id)!;
      if (type === 'balkon') {
        expect(text).toContain('Kilitli kol; editörde kanat olarak açılır.');
        expect(text).toContain('Eşik profili dahil.');
        // rev 2 section 8.5: a hinged swing in the editor, so no tilt-turn promise and no window-only copy
        expect(text.toLowerCase()).not.toMatch(/vasistas|tilt|yana ve üstten/);
        expect(text).not.toContain('denizlik');
        expect(g2aNameTr(id).toLowerCase()).not.toMatch(/vasistas|tilt/);
      } else {
        expect(text).toContain('İç denizlik dahil');
        expect(text).toContain('denizlik yüksekliği 90 cm');
        if (type !== 'sabit') expect(text).toContain('açılım yönü sabittir (menteşe solda)');
      }
    }
    expect(g2aDescriptionTr('pencere-sabit-beyaz-90x120')).toContain('açılmaz');
  });
});

describe('CV2-16g2a prices', () => {
  const prices = g2aReviewedPrices();
  const at = (type: string, colour: string) =>
    G2A_TYPE_FACTS[type as keyof typeof G2A_TYPE_FACTS].sizes.map(
      (s) => prices[g2aAssetId(type as 'sabit', colour as 'beyaz', s)],
    );

  it('follows the spec section 2 table and the verifier rules', () => {
    expect(Object.keys(prices)).toHaveLength(33);
    expect(g2aPriceViolations(prices)).toEqual([]);
    expect(at('sabit', 'beyaz')).toEqual([3000, 3600, 4300]);
    expect(at('sabit', 'antrasit')).toEqual([3450, 4150, 4950]);
    expect(at('sabit', 'altin-mese')).toEqual([3600, 4300, 5150]);
    expect(at('vasistas', 'beyaz')).toEqual([4200, 5000, 5500]);
    expect(at('vasistas', 'antrasit')).toEqual([4850, 5750, 6300]);
    expect(at('vasistas', 'altin-mese')).toEqual([5050, 6000, 6600]);
    expect(at('cift-kanat', 'beyaz')).toEqual([6500, 7800, 8800]);
    expect(at('cift-kanat', 'antrasit')).toEqual([7450, 8950, 10100]);
    expect(at('cift-kanat', 'altin-mese')).toEqual([7800, 9350, 10550]);
    expect(at('balkon', 'beyaz')).toEqual([9000, 9800]);
    expect(at('balkon', 'antrasit')).toEqual([10350, 11250]);
    expect(at('balkon', 'altin-mese')).toEqual([10800, 11750]);
  });

  it('antrasit is beyaz +15 % and altin mese +20 %, rounded to 50 (within one rounding step)', () => {
    for (const type of G2A_TYPE_KEYS)
      G2A_TYPE_FACTS[type].sizes.forEach((size) => {
        const base = prices[g2aAssetId(type, 'beyaz', size)]!;
        expect(
          Math.abs(prices[g2aAssetId(type, 'antrasit', size)]! - base * 1.15),
        ).toBeLessThanOrEqual(25);
        expect(
          Math.abs(prices[g2aAssetId(type, 'altin-mese', size)]! - base * 1.2),
        ).toBeLessThanOrEqual(25);
      });
  });

  it('three window prices exceed the g1a pencere band of 9,000 and sit inside the g2a band of 12,000', () => {
    expect(G2A_PRICE_BANDS).toEqual({
      pencere: { min: 3000, max: 12000 },
      kapi: { min: 4000, max: 12000 },
    });
    const above = Object.entries(prices).filter(([id, p]) => id.startsWith('pencere-') && p > 9000);
    expect(above.map(([id]) => id).sort()).toEqual([
      'pencere-cift-kanat-altin-mese-150x140',
      'pencere-cift-kanat-altin-mese-180x140',
      'pencere-cift-kanat-antrasit-180x140',
    ]);
  });

  it('rejects each violation with its code (missing, unknown, invalid, band per leaf, not increasing by area)', () => {
    const mutate = (fn: (p: Record<string, number>) => void) => {
      const copy = { ...prices };
      fn(copy);
      return g2aPriceViolations(copy);
    };
    expect(mutate((p) => delete p[CANARY])).toEqual(['opening_price_missing']);
    expect(mutate((p) => (p.extra = 4000))).toEqual(['opening_price_unknown']);
    expect(mutate((p) => (p[CANARY] = 5025))).toEqual(['opening_price_invalid']);
    // pencere band tops out at 12,000, kapi's floor is 4,000
    expect(mutate((p) => (p['pencere-sabit-beyaz-120x120'] = 12050))).toEqual([
      'opening_price_invalid',
    ]);
    expect(mutate((p) => (p['pencere-sabit-beyaz-60x120'] = 2950))).toEqual([
      'opening_price_invalid',
    ]);
    expect(mutate((p) => (p['kapi-balkon-beyaz-80x220'] = 3950))).toEqual([
      'opening_price_invalid',
    ]);
    // strictly increasing by AREA: the 90x140 (1.26 m2) must cost more than the 90x120 (1.08 m2)
    expect(mutate((p) => (p['pencere-vasistas-beyaz-90x140'] = 5000))).toEqual([
      'opening_price_not_increasing',
    ]);
    expect(mutate((p) => (p['pencere-vasistas-beyaz-90x140'] = 4950))).toEqual([
      'opening_price_not_increasing',
    ]);
    expect(mutate((p) => (p['kapi-balkon-antrasit-90x220'] = 10350))).toEqual([
      'opening_price_not_increasing',
    ]);
  });
});

describe('CV2-16g2a defaults file (one per set)', () => {
  const g2aFile = data('seed-import-defaults-openings-g2a.json');

  it('is registered with its own file and sha; the g1a and g3a registrations did not move', () => {
    expect(OPENING_SETS.g2a.defaultsFile).toBe('seed-import-defaults-openings-g2a.json');
    for (const name of OPENING_SET_NAMES) {
      const set = OPENING_SETS[name];
      expect(createHash('sha256').update(data(set.defaultsFile)).digest('hex')).toBe(
        set.defaultsSha256,
      );
    }
    expect(OPENING_SETS.g1a.defaultsFile).toBe('seed-import-defaults-openings.json');
    expect(OPENING_SETS.g1a.defaultsSha256).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(OPENING_SETS.g1a.defaultsSha256).toBe(
      'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    );
    expect(OPENING_SETS.g3a.defaultsSha256).toBe(OPENING_DELTA_PINS_G3A.defaultsSha256);
    expect(OPENING_SETS.g2a.defaultsSha256).toBe(OPENING_DELTA_PINS_G2A.defaultsSha256);
    expect(OPENING_SETS.g2a.defaultsSha256).toBe(
      'dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8',
    );
    expect(sha256(OPENING_DEFAULTS_BYTES)).toBe(OPENING_DELTA_PINS.defaultsSha256);
  });

  it('the embedded bytes equal the file; bands are pencere 3,000-12,000 and kapi 4,000-12,000, rounding 50', () => {
    expect(OPENING_DEFAULTS_G2A_BYTES).toBe(g2aFile.toString('utf8'));
    const parsed = JSON.parse(g2aFile.toString('utf8'));
    expect(parsed.leaves.pencere.priceTry).toEqual({ min: 3000, max: 12000 });
    expect(parsed.leaves.kapi.priceTry).toEqual({ min: 4000, max: 12000 });
    expect(parsed.priceRoundingTry).toBe(50);
    expect(parsed.productPrices).toEqual(g2aReviewedPrices());
  });

  it('loads through the loader with the g2a set; the g1a overlay (pencere max 9,000) is refused for the g2a ids', () => {
    const loaded = loadOpeningDefaults(g2aFile, G2A_ASSET_IDS, OPENING_SETS.g2a);
    expect(Object.keys(loaded.productPrices)).toHaveLength(33);
    expect(() =>
      loadOpeningDefaults(OPENING_DEFAULTS_BYTES, G2A_ASSET_IDS, OPENING_SETS.g2a),
    ).toThrow(/opening_price_/);
    // a price above the g1a band is accepted only by the g2a band
    const wide = JSON.parse(g2aFile.toString('utf8'));
    wide.productPrices['pencere-sabit-beyaz-120x120'] = 12050;
    expect(() =>
      loadOpeningDefaults(JSON.stringify(wide), G2A_ASSET_IDS, OPENING_SETS.g2a),
    ).toThrow('opening_price_invalid');
    const notIncreasing = JSON.parse(g2aFile.toString('utf8'));
    notIncreasing.productPrices['pencere-cift-kanat-beyaz-180x140'] = 7800;
    expect(() =>
      loadOpeningDefaults(JSON.stringify(notIncreasing), G2A_ASSET_IDS, OPENING_SETS.g2a),
    ).toThrow('opening_price_not_increasing');
  });
});

describe('CV2-16g2a sources and receipts', () => {
  const receipt = (id: string, over: Partial<G2aGeneratorReceipt['measured']> = {}) => {
    const outer = g2aOuterSize(sizeOf(id));
    return {
      assetId: id,
      blender: '4.2.3',
      imageDigest: `sha256:${sha256('image')}`,
      paramsSha256: sha256('params-16g-g2a.json'),
      scriptSha256: sha256('gen_opening.py'),
      outputs: [{ path: `${id}.glb`, sha256: sha256(`glb:${id}`), bytes: 1000 }],
      measured: {
        outer: { width: outer.width, height: outer.height, depth: 0.16 },
        min: [-outer.width / 2, 0, -0.08] as Tuple,
        max: [outer.width / 2, outer.height, 0.08] as Tuple,
        triangles: 9000,
        ...over,
      },
    } satisfies G2aGeneratorReceipt;
  };
  const receipts = () => G2A_ASSET_IDS.map((id) => receipt(id));

  it('the committed sources file is exactly the table recompute and is pinned', () => {
    const file = data('selection-r2-sources/opening-sources-g2a.json').toString('utf8');
    expect(file).toBe(g2aExpectedSourcesBytes());
    expect(g2aSourcesDrift(file)).toBeNull();
    expect(sha256(file)).toBe(OPENING_SETS.g2a.sourcesSha256);
    expect(OPENING_DELTA_PINS_G2A.openingsSourcesSha256).toBe(OPENING_SETS.g2a.sourcesSha256);
    expect(OPENING_SETS.g2a.sourcesSha256).toBe(
      '12e2b6d668d70267b2a421acc0b625037230d832897beea71fe65b13ca70b434',
    );
    expect(g2aSourcesDrift(file.replace('"sillHeight": 0.9', '"sillHeight": 0.8'))).toBe(
      'opening_sources_drift',
    );
    expect(g2aSourcesDrift(file.trimEnd())).toBe('opening_sources_drift');
    expect(g2aSourceRow(CANARY)).toMatchObject({
      kind: 'window',
      category: 'pencere',
      operation: 'TILT_TURN',
      nominal: { width: 0.9, height: 1.2 },
      glazed: true,
      originalMount: 'opening',
      params: { colour: 'beyaz', height: 120, sillHeight: 0.9, type: 'vasistas', width: 90 },
    });
    expect(g2aSourceRow(BALCONY)).toMatchObject({
      kind: 'door',
      category: 'kapi',
      operation: 'SINGLE_LEAF',
      params: { sillHeight: 0 },
    });
  });

  it('the pins are the Mac freeze values of the real generator output (every slot filled)', () => {
    expect(OPENING_DELTA_PINS_G2A).toEqual({
      openingsSourcesSha256: '12e2b6d668d70267b2a421acc0b625037230d832897beea71fe65b13ca70b434',
      defaultsSha256: 'dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8',
      selectionSha256: 'ab55e1e8daa3fac27f03fc8ff255b6c4702210d08a20587e28352d10d63f3574',
      manifestSha256: 'f0b7ed2a599e9e13491981835bd2aac68e98db7fc46bbe00f3b3a4c7cf49a7c9',
      freezeReportSha256: '0eec512ed904643ac715120571c6dd408c9f78df7fd4b44c18f302f0e21a953c',
      fixReceiptsSha256: '7624062512a952f503e480b75615a0aaf16a73cdc810bcff2eba7ca4ef4ab768',
      handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
      uploadPlanSha256: '0bdbbe1e03e3e1ccd574a2aa957aaa0eaddd86d08f31a6ad332c9cd1c607fbe0',
    });
    expect(Object.values(OPENING_DELTA_PINS_G2A).every((v) => /^[0-9a-f]{64}$/.test(v ?? ''))).toBe(
      true,
    );
  });

  it('builds the rows from receipts in the generator shape (measured.outer), outer width = nominal and height = nominal + 0.02', () => {
    expect(g2aSourcesBytes(g2aSourceRowsFromReceipts(receipts()))).toBe(g2aExpectedSourcesBytes());
  });

  it('refuses every disagreement with the reviewed tables (opening_receipt_mismatch)', () => {
    const bad = (id: string, over: Partial<G2aGeneratorReceipt['measured']>) => () => {
      const list = receipts();
      const i = list.findIndex((r) => r.assetId === id);
      list[i] = receipt(id, over);
      return g2aSourceRowsFromReceipts(list);
    };
    const o = (w: number, h: number, d = 0.16) => ({ outer: { width: w, height: h, depth: d } });
    // a 6 cm denizlik overhang (the rev 1 design) is refused: the hole would leave a gap beside the frame
    expect(bad(CANARY, o(0.96, 1.22))).toThrow('opening_receipt_mismatch');
    // outer height without the denizlik slab
    expect(bad(CANARY, o(0.9, 1.2))).toThrow('opening_receipt_mismatch');
    expect(bad(CANARY, o(0.9, 1.22, 0.4))).toThrow('opening_receipt_mismatch');
    expect(bad(CANARY, { min: [-0.45, 0, -0.15] })).toThrow('opening_receipt_mismatch');
    expect(bad(CANARY, { max: [0.45, 1.22, 0.15] })).toThrow('opening_receipt_mismatch');
    expect(bad(CANARY, { min: [-0.45, 0.05, -0.08] })).toThrow('opening_receipt_mismatch');
    expect(bad(CANARY, { min: [-0.3, 0, -0.08] })).toThrow('opening_receipt_mismatch'); // not x-centred
    expect(bad(CANARY, { triangles: 15001 })).toThrow('opening_receipt_mismatch'); // window budget
    expect(bad(BALCONY, { triangles: 20001 })).toThrow('opening_receipt_mismatch'); // door budget
    expect(() => g2aSourceRowsFromReceipts(receipts().slice(1))).toThrow(
      'opening_receipt_mismatch',
    );
    const unknown = receipts();
    unknown[0] = { ...unknown[0]!, assetId: 'pencere-x-beyaz-90x120' };
    expect(() => g2aSourceRowsFromReceipts(unknown)).toThrow('opening_receipt_mismatch');
    // the balcony door may use its larger budget
    const door = receipts();
    const i = door.findIndex((r) => r.assetId === BALCONY);
    door[i] = receipt(BALCONY, { triangles: 19000 });
    expect(() => g2aSourceRowsFromReceipts(door)).not.toThrow();
    expect(G2A_RECEIPT_LIMITS.maxTrianglesWindow).toBe(15_000);
  });

  it('guards a missing or malformed measured block with opening_receipt_mismatch and ties outer to the bounds', () => {
    const broken = (fn: (r: G2aGeneratorReceipt) => unknown) => {
      const list = receipts();
      list[2] = fn(list[2]!) as G2aGeneratorReceipt;
      return () => g2aSourceRowsFromReceipts(list);
    };
    expect(broken((r) => ({ ...r, measured: undefined }))).toThrow('opening_receipt_mismatch');
    expect(broken((r) => ({ ...r, measured: { ...r.measured, outer: undefined } }))).toThrow(
      'opening_receipt_mismatch',
    );
    expect(broken((r) => ({ ...r, measured: { ...r.measured, min: undefined } }))).toThrow(
      'opening_receipt_mismatch',
    );
    // outer says nominal but the bounds say 6 cm wider (and the other axes, and the depth against z)
    const wide = (r: G2aGeneratorReceipt) => ({
      ...r,
      measured: {
        ...r.measured,
        min: [r.measured.min[0] - 0.03, r.measured.min[1], r.measured.min[2]] as Tuple,
        max: [r.measured.max[0] + 0.03, r.measured.max[1], r.measured.max[2]] as Tuple,
      },
    });
    expect(broken(wide)).toThrow('opening_receipt_mismatch');
    expect(
      broken((r) => ({
        ...r,
        measured: {
          ...r.measured,
          max: [r.measured.max[0], r.measured.max[1] + 0.02, r.measured.max[2]],
        },
      })),
    ).toThrow('opening_receipt_mismatch');
    expect(
      broken((r) => ({
        ...r,
        measured: { ...r.measured, outer: { ...r.measured.outer, depth: 0.12 } },
      })),
    ).toThrow('opening_receipt_mismatch');
  });

  it('refuses a dry-run receipt when building the rows and the aggregated receipts', () => {
    const dry = receipts();
    dry[3] = { ...dry[3]!, dryRun: true };
    expect(() => g2aSourceRowsFromReceipts(dry)).toThrow('opening_receipt_dry_run');
    const local = receipts();
    local[3] = { ...local[3]!, imageDigest: 'local-dry-run' };
    expect(() => g2aOpeningReceipts(local)).toThrow('opening_receipt_dry_run');
  });

  it('aggregates generated receipts (inputGlbSha256 null), one per asset, sorted', () => {
    const file = g2aOpeningReceipts(receipts());
    expect(file.receipts).toHaveLength(33);
    expect(file.receipts.every((r) => r.inputGlbSha256 === null)).toBe(true);
    expect(file.receipts.map((r) => r.assetId)).toEqual([...G2A_ASSET_IDS].sort());
    expect(file.receipts[0]!.transform).toContain('gen_opening.py');
    const noGlb = receipts();
    noGlb[0] = { ...noGlb[0]!, outputs: [] };
    expect(() => g2aOpeningReceipts(noGlb)).toThrow('opening_receipt_mismatch');
  });

  it('validates the source rows (exactly the 33 reviewed rows)', () => {
    const rows = G2A_ASSET_IDS.map((id) => g2aSourceRow(id));
    expect(() => validateG2aFixtureRows(rows)).not.toThrow();
    for (const mutated of [
      rows.slice(1),
      [...rows, rows[0]!],
      rows.map((r, i) => (i ? r : { ...r, exclusion: 'x' })),
      rows.map((r, i) => (i ? r : { ...r, kind: 'door' })),
      rows.map((r, i) => (i ? r : { ...r, category: 'kapi' })),
      rows.map((r, i) => (i ? r : { ...r, operation: 'DOUBLE_LEAF' })),
      rows.map((r, i) => (i ? r : { ...r, nominal: { width: 0.7, height: r.nominal.height } })),
      rows.map((r, i) => (i ? r : { ...r, glazed: false })),
      rows.map((r, i) => (i ? r : { ...r, params: { ...r.params, sillHeight: 0.8 } })),
    ])
      expect(() => validateG2aFixtureRows(mutated as never)).toThrow(
        'opening_fixture_selection_mismatch',
      );
  });
});

describe('CV2-16g2a registry', () => {
  it('registers g1a, g2a (opening) and g3a (textile); the g2a entry is a 33-asset, 132-object opening set', () => {
    expect(OPENING_SET_NAMES).toEqual(['g1a', 'g1b', 'g2a', 'g3a']);
    expect(openingSetOf('g2a')).toBe(OPENING_SETS.g2a);
    expect(openingSetOf(undefined).name).toBe('g1a');
    expect(() => openingSetOf('g2')).toThrow('opening_set_unknown');
    expect(OPENING_SETS.g2a).toMatchObject({
      kind: 'opening',
      familyAxis: 'SIZE',
      objectCount: 132,
      sourcesFile: 'opening-sources-g2a.json',
      mobileGlass: 'merged',
    });
    expect(OPENING_SETS.g2a.canaryModelIds).toEqual([CANARY]);
    expect(OPENING_SETS.g1a).toMatchObject({ objectCount: 60, mobileGlass: 'identical' });
    expect(OPENING_SETS.g3a).toMatchObject({ objectCount: 132, mobileGlass: 'identical' });
    expect(OPENING_SETS.g1a.sourcesSha256).toBe(OPENING_FIXTURE_SOURCES_SHA256);
    expect(openingSetOfModel(CANARY)?.name).toBe('g2a');
    expect(openingSetOfModel(BALCONY)?.name).toBe('g2a');
    expect(openingSetOfModel('kapi-duz-mese-86')?.name).toBe('g1a');
    expect(openingSetOfModel('perde-santuk-tul-ekru-200')?.name).toBe('g3a');
    expect(OPENING_SETS.g2a.nameTr(CANARY)).toBe(g2aNameTr(CANARY));
    expect(OPENING_SETS.g2a.families()).toHaveLength(12);
    // the g1a pin did not move
    expect(OPENING_DELTA_PINS.defaultsSha256).toBe(
      'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    );
    expect(OPENING_DELTA_PINS.uploadPlanSha256).toBe(
      '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
    );
  });

  it('the g1a and g3a mobile glass stays identical; g2a merges the panes of a glass material and drops Spacer', () => {
    const primary = {
      primitiveMaterialNames: ['Frame', 'Glass', 'Handle', 'Sash', 'Spacer'],
      glassPrimitiveCount: 2,
    };
    const merged = {
      primitiveMaterialNames: ['Frame', 'Glass', 'Handle', 'Sash'],
      glassPrimitiveCount: 1,
    };
    expect(openingMobileGlassMismatch('merged', primary, merged)).toBe(false);
    // identical mode refuses the same pair, so g1a and g3a keep their strict rule
    expect(openingMobileGlassMismatch('identical', primary, merged)).toBe(true);
    expect(openingMobileGlassMismatch('identical', primary, primary)).toBe(false);
    // merged mode still refuses: glass lost, panes not merged, a new material, a missing fact
    expect(
      openingMobileGlassMismatch('merged', primary, {
        primitiveMaterialNames: ['Frame', 'Handle', 'Sash'],
        glassPrimitiveCount: 0,
      }),
    ).toBe(true);
    expect(
      openingMobileGlassMismatch('merged', primary, { ...merged, glassPrimitiveCount: 2 }),
    ).toBe(true);
    expect(
      openingMobileGlassMismatch('merged', primary, {
        primitiveMaterialNames: ['Frame', 'Glass', 'Handle', 'Sash', 'Extra'],
        glassPrimitiveCount: 1,
      }),
    ).toBe(true);
    // a mobile that dropped a real material (not the spacer) is refused: the hardware and the frame must survive
    expect(
      openingMobileGlassMismatch('merged', primary, {
        primitiveMaterialNames: ['Frame', 'Glass', 'Sash'],
        glassPrimitiveCount: 1,
      }),
    ).toBe(true); // Handle dropped
    expect(
      openingMobileGlassMismatch('merged', primary, {
        primitiveMaterialNames: ['Glass', 'Handle', 'Sash'],
        glassPrimitiveCount: 1,
      }),
    ).toBe(true); // Frame dropped
    // a Spacer left in the mobile is refused too, and a Blender duplicate of the spacer is dropped like the spacer
    expect(
      openingMobileGlassMismatch('merged', primary, { ...primary, glassPrimitiveCount: 1 }),
    ).toBe(true);
    expect(
      openingMobileGlassMismatch(
        'merged',
        { ...primary, primitiveMaterialNames: ['Frame', 'Glass', 'Handle', 'Sash', 'Spacer.001'] },
        merged,
      ),
    ).toBe(false);
    expect(['Spacer', 'Spacer.001', 'Spacer.12'].every(isMobileDroppedMaterial)).toBe(true);
    expect(['Spacers', 'Spacer.', 'MySpacer', 'Spacer.a'].some(isMobileDroppedMaterial)).toBe(
      false,
    );
    expect(
      openingMobileGlassMismatch('merged', primary, {
        primitiveMaterialNames: ['Frame', 'GlassFrosted', 'Sash'],
        glassPrimitiveCount: 1,
      }),
    ).toBe(true);
    expect(
      openingMobileGlassMismatch('merged', primary, { primitiveMaterialNames: ['Frame'] }),
    ).toBe(true);
  });
});

describe('CV2-16g2a record check (section 8.1 on the measured record)', () => {
  const facts = (
    id: string,
    over: {
      w?: number;
      h?: number;
      zMin?: number;
      zMax?: number;
      dx?: number;
      y?: number;
      triangles?: number;
    } = {},
  ) => {
    const o = g2aOuterSize(sizeOf(id));
    const w = over.w ?? o.width;
    const h = over.h ?? o.height;
    const zMin = over.zMin ?? -0.08;
    const zMax = over.zMax ?? 0.08;
    const dx = over.dx ?? 0;
    const y = over.y ?? 0;
    return {
      dimensions: { width: w, height: h, depth: zMax - zMin },
      primary: {
        bounds: { min: [-w / 2 + dx, y, zMin], max: [w / 2 + dx, y + h, zMax] },
        triangles: over.triangles ?? 9000,
      },
    };
  };
  it('passes the reviewed layout and is a hook of g2a only', () => {
    for (const id of G2A_ASSET_IDS) expect(g2aRecordViolation(id, facts(id))).toBeNull();
    expect(OPENING_SETS.g2a.recordCheck).toBe(g2aRecordViolation);
    expect(OPENING_SETS.g1a.recordCheck).toBeUndefined();
    expect('recordCheck' in OPENING_SETS.g3a).toBe(false);
  });
  it('refuses a width off the nominal (the 6 cm denizlik overhang), a missing 2 cm slab, an off-centre x, a lifted model, a z reach and the triangle caps', () => {
    const bad = 'opening_dimensions_mismatch';
    const o = g2aOuterSize(sizeOf(CANARY));
    expect(g2aRecordViolation(CANARY, facts(CANARY, { w: o.width + 0.06 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { w: o.width + 0.004 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { h: 1.2 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { dx: 0.003 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { y: 0.002 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { zMax: 0.12 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { zMin: -0.12 }))).toBe(bad);
    expect(g2aRecordViolation(CANARY, facts(CANARY, { triangles: 15001 }))).toBe(bad);
    expect(g2aRecordViolation(BALCONY, facts(BALCONY, { triangles: 19999 }))).toBeNull();
    expect(g2aRecordViolation(BALCONY, facts(BALCONY, { triangles: 20001 }))).toBe(bad);
    // dimensions that disagree with the bounds, a missing fact and an id outside the set
    const f = facts(CANARY);
    expect(
      g2aRecordViolation(CANARY, { ...f, dimensions: { ...f.dimensions, width: o.width + 0.06 } }),
    ).toBe(bad);
    expect(g2aRecordViolation(CANARY, { dimensions: f.dimensions })).toBe(bad);
    expect(g2aRecordViolation(CANARY, { primary: f.primary })).toBe(bad);
    expect(g2aRecordViolation(CANARY, { ...f, primary: { bounds: f.primary.bounds } })).toBe(bad);
    expect(g2aRecordViolation('pencere-x-beyaz-90x120', f)).toBe(bad);
  });
});

describe('CV2-16g2a gate: PVC windows and the balcony door', () => {
  it('admits a 70 mm PVC frame with the denizlik at z in [-0.08, +0.08] (spec rev 2 section 8.9)', () => {
    for (const id of [
      CANARY,
      'pencere-sabit-antrasit-120x120',
      'pencere-cift-kanat-altin-mese-180x140',
    ]) {
      const row = gate(g2aRecord(id));
      expect(row.reasons, id).toEqual([]);
      expect(row.admitted, id).toBe(true);
    }
    // the pure rule agrees: no inward or outward overflow
    const record = g2aRecord(CANARY);
    expect(openingBlockViolations(record, 'opening-bottom-centre')).toEqual([]);
    expect(record.primary!.bounds.min[2]).toBe(-0.08);
    expect(record.primary!.bounds.max[2]).toBe(0.08);
  });

  it('still refuses a model that reaches past the limits (inward +0.175, outward -0.205)', () => {
    expect(gate(withZ(CANARY, -0.08, 0.19)).reasons).toContain('opening_z_extent');
    expect(gate(withZ(CANARY, -0.22, 0.08)).reasons).toContain('opening_z_extent');
  });

  it('admits the balcony door as DOOR / SINGLE_LEAF with sill 0 and rejects tilt-turn or fixed on a door (the gate is unchanged)', () => {
    const door = g2aRecord(BALCONY);
    expect(gate(door).reasons).toEqual([]);
    expect(door.opening).toMatchObject({ type: 'DOOR', operation: 'SINGLE_LEAF', sillHeight: 0 });
    for (const operation of ['TILT_TURN', 'FIXED'] as const)
      expect(gate({ ...door, opening: { ...door.opening!, operation } }).reasons).toContain(
        'opening_operation_invalid',
      );
  });

  it('requires the window sill and accepts TILT_TURN, FIXED and DOUBLE_LEAF windows', () => {
    const win = g2aRecord(CANARY);
    expect(gate({ ...win, opening: { ...win.opening!, sillHeight: undefined } }).reasons).toContain(
      'opening_sill_missing',
    );
    for (const operation of ['TILT_TURN', 'FIXED', 'DOUBLE_LEAF'] as const)
      expect(gate({ ...win, opening: { ...win.opening!, operation } }).reasons).toEqual([]);
  });

  it('the denizlik overhang of rev 1 (outer width = nominal + 0.06) is still inside the gate: only the receipt reader refuses it', () => {
    // outer - nominal = 0.06 <= 0.20 is legal for the gate; the g2a reader pins width = nominal separately
    const base = g2aRecord(CANARY);
    const wide = {
      ...base,
      dimensions: { ...base.dimensions!, width: 0.96 },
    };
    expect(openingBlockViolations(wide, 'opening-bottom-centre')).toEqual([]);
  });
});
