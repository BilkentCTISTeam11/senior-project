import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AXIS_MAPPING,
  CategoryRolesSchema,
  DEFAULT_LIMITS,
  createSelection,
  evaluateGate,
  hasBrandToken,
  sha256,
  type CatalogManifest,
  type CatalogRecord,
} from './index';
import {
  G1B_ASSET_IDS,
  G1B_CANARY_ASSET_IDS,
  G1B_FIXTURE_SET,
  G1B_PRICE_BAND,
  G1B_RECEIPT_LIMITS,
  G1B_TYPE_FACTS,
  G1B_TYPE_KEYS,
  g1bAssetId,
  g1bAssetParts,
  g1bDescriptionTr,
  g1bExpectedSourcesBytes,
  g1bFamilies,
  g1bGlassPrimitiveCount,
  G1B_SURME_INNER_EDGE_M,
  g1bSlideNodeMatches,
  g1bFamilyKey,
  g1bHoleSize,
  g1bNameTr,
  g1bOpeningReceipts,
  g1bOuterSize,
  g1bPriceViolations,
  g1bRecordViolation,
  g1bReviewedPrices,
  g1bSourceRow,
  g1bSourceRowsFromReceipts,
  g1bSourcesBytes,
  g1bSourcesDrift,
  g1bTravel,
  validateG1bFixtureRows,
  type G1bGeneratorReceipt,
} from './opening-g1b';
import { openingBlockViolations, openingSpecOf } from './opening';
import {
  OPENING_SETS,
  OPENING_SET_NAMES,
  openingMobileGlassMismatch,
  openingSetOf,
  openingSetOfModel,
} from './opening-sets';
import {
  OPENING_DELTA_PINS,
  OPENING_DELTA_PINS_G1B,
  OPENING_DELTA_PINS_G2A,
  OPENING_DELTA_PINS_G3A,
  OPENING_SET_DEFAULTS_BYTES,
  loadOpeningDefaults,
  openingDeltaPinned,
  verifyOpeningDelta,
} from './opening-delta';
import { OPENING_DEFAULTS_G1B_BYTES } from './opening-delta-data';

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
const CANARY = 'kapi-barn-lake-90';
const BARN_GLASS = 'kapi-barn-camli-90';
const POCKET = 'kapi-cep-lake-90';
const SURME = 'kapi-surme-antrasit-180x220';
const params = JSON.parse(
  readFileSync(
    new URL('../../../tools/catalog-cv216/blender/params-16g-g1b.json', import.meta.url),
    'utf8',
  ),
) as { assets: { assetId: string; priceTry: number; width: number; height: number }[] };

type Tuple = [number, number, number];
const partsOf = (id: string) => g1bAssetParts(id)!;

/** The measured nodes of a g1b GLB as the inspector reports them: `Body` and the moving node, identity transforms (the mobile file's are quantised, `identity` false). */
function nodeFactsOf(id: string, mobile = false) {
  const { type, size } = partsOf(id);
  const o = g1bOuterSize(type, size);
  const [zMin, zMax] = G1B_TYPE_FACTS[type].zRange;
  const slide = type === 'surme' ? 'Slide_Panel' : 'Slide_Leaf';
  const moving =
    type === 'surme'
      ? {
          min: [G1B_SURME_INNER_EDGE_M, 0.1, zMin + 0.05],
          max: [o.width / 2 - G1B_SURME_INNER_EDGE_M, o.height - 0.06, zMax],
        }
      : type === 'barn'
        ? { min: [-o.width / 2, 0.02, 0.08], max: [o.width / 2, o.height, zMax] }
        : { min: [-o.width / 2, 0.011, zMin], max: [o.width / 2, o.height, zMax] };
  const body =
    type === 'barn'
      ? { min: [-0.05, 0, zMin], max: [0.05, 0.07, zMax] }
      : {
          min: [-o.width / 2, 0, zMin],
          max: [o.width / 2, o.height, type === 'surme' ? 0.06 : zMax],
        };
  return [
    { name: 'Body', mesh: 'Body', identity: !mobile, ...body },
    { name: slide, mesh: slide, identity: !mobile, ...moving },
  ];
}

/** The record of a g1b product as the loader builds it: measured bounds of the table, the sliding columns of the expectation. */
function g1bRecord(id: string, overrides: Partial<CatalogRecord> = {}): CatalogRecord {
  const { type, look, size } = partsOf(id);
  const facts = G1B_TYPE_FACTS[type];
  const outer = g1bOuterSize(type, size);
  const [zMin, zMax] = facts.zRange;
  const bounds = {
    min: [-outer.width / 2, 0, zMin] as Tuple,
    max: [outer.width / 2, outer.height, zMax] as Tuple,
  };
  const asset = (path: string) => ({
    path,
    sha256: sha256(path),
    bytes: 100,
    triangles: 10,
    maxTexturePx: 0,
    unreadableTexture: false,
    pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 3, primitiveCount: 3 },
    bounds,
    origin: 'measured_bounds' as const,
    front: { value: '+Z', artifactSha256: hash },
  });
  const expected = G1B_FIXTURE_SET[id]!;
  const glass = expected.glazed ? [type === 'surme' ? 'Glass' : 'GlassFrosted'] : [];
  return {
    source: 'renoda-fixture',
    familyKey: `renoda-fixture:family:${'a'.repeat(32)}`,
    modelId: id,
    selectedSeed: true,
    status: 'ok',
    categorySlug: 'kapi',
    role: 'opening',
    mount: 'wall',
    privateSourceName: id,
    facts: 'inspected',
    dimensions: { width: outer.width, height: outer.height, depth: zMax - zMin },
    axisMapping: AXIS_MAPPING,
    scaleBasis: {
      kind: 'generator_params',
      values: { width: outer.width, height: outer.height, depth: zMax - zMin },
      axisOrder: AXIS_MAPPING,
      evidenceSha256: scaleHash,
    },
    primary: {
      ...asset('primary.glb'),
      triangles: 1500,
      glassPrimitiveCount: g1bGlassPrimitiveCount(type, look),
      nodeFacts: nodeFactsOf(id),
    },
    mobile: { ...asset('mobile.glb'), nodeFacts: nodeFactsOf(id, true) },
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
        name: 'gen_sliding.py',
        termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    },
    opening: {
      type: 'DOOR',
      operation: 'SLIDING',
      nominal: g1bHoleSize(size),
      glazed: expected.glazed,
      glassMeshes: glass,
      materialNames: [...glass, look === 'lake' ? 'LakeWhite' : 'Frame', 'BlackMatt'].sort(),
      sillHeight: 0,
      slideMode: facts.slideMode,
      slideDepth: facts.slideDepth,
      stackHint: 'LEFT',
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
const withBounds = (id: string, patch: (min: Tuple, max: Tuple) => void) => {
  const base = g1bRecord(id);
  const min = [...base.primary!.bounds.min] as Tuple;
  const max = [...base.primary!.bounds.max] as Tuple;
  patch(min, max);
  return g1bRecord(id, { primary: { ...base.primary!, bounds: { min, max } } });
};

describe('CV2-16g1b tables', () => {
  it('has 21 assets: 9 barn, 3 pocket, 9 sürme, ids as the generator names them, canary kapi-barn-lake-90', () => {
    expect(G1B_ASSET_IDS).toHaveLength(21);
    expect(new Set(G1B_ASSET_IDS).size).toBe(21);
    expect(G1B_TYPE_KEYS).toEqual(['barn', 'cep', 'surme']);
    expect(G1B_ASSET_IDS.filter((id) => id.startsWith('kapi-barn-'))).toHaveLength(9);
    expect(G1B_ASSET_IDS.filter((id) => id.startsWith('kapi-cep-'))).toHaveLength(3);
    expect(G1B_ASSET_IDS.filter((id) => id.startsWith('kapi-surme-'))).toHaveLength(9);
    expect(G1B_CANARY_ASSET_IDS).toEqual([CANARY]);
    expect(g1bAssetId('surme', 'altin-mese', [210, 220])).toBe('kapi-surme-altin-mese-210x220');
    expect(g1bAssetParts('kapi-surme-altin-mese-210x220')).toEqual({
      type: 'surme',
      look: 'altin-mese',
      size: [210, 220],
    });
    expect(g1bAssetParts('kapi-barn-lake-95')).toBeNull();
    // exactly the ids of the generator params
    expect([...G1B_ASSET_IDS].sort()).toEqual(params.assets.map((a) => a.assetId).sort());
    for (const a of params.assets) {
      const { size } = partsOf(a.assetId);
      expect([size[0] / 100, size[1] / 100]).toEqual([a.width, a.height]);
    }
  });

  it('maps every product to kapi / SLIDING with the mode, slide depth, stack side LEFT and sill 0 (glazed: camli and sürme)', () => {
    for (const id of G1B_ASSET_IDS) {
      const e = G1B_FIXTURE_SET[id]!;
      const { type, look } = partsOf(id);
      expect(e).toMatchObject({
        kind: 'door',
        category: 'kapi',
        operation: 'SLIDING',
        sillHeight: 0,
      });
      expect(e.stackHint).toBe('LEFT');
      expect(e.slideMode).toBe({ barn: 'SURFACE', cep: 'POCKET', surme: 'IN_FRAME' }[type]);
      expect(e.slideDepth).toBe({ barn: 0.095, cep: 0.01, surme: 0.025 }[type]);
      expect(e.glazed).toBe(type === 'surme' || (type === 'barn' && look === 'camli'));
    }
    expect(G1B_ASSET_IDS.filter((id) => G1B_FIXTURE_SET[id]!.glazed)).toHaveLength(12);
  });

  it('clear = the hole for a barn (outer = hole + 0.10 wide, 2.20 high), clear = outer otherwise; travel follows the engine formula', () => {
    const b = partsOf(CANARY);
    expect(g1bHoleSize(b.size)).toEqual({ width: 0.9, height: 2.1 });
    expect(g1bOuterSize('barn', b.size)).toEqual({ width: 1, height: 2.2 });
    expect(g1bTravel('barn', b.size)).toBe(0.95);
    expect(g1bOuterSize('cep', [90, 210])).toEqual({ width: 0.9, height: 2.1 });
    expect(g1bTravel('cep', [90, 210])).toBe(0.86);
    expect(g1bOuterSize('surme', [180, 220])).toEqual({ width: 1.8, height: 2.2 });
    expect(g1bTravel('surme', [180, 220])).toBe(0.9);
    // the barn's leaf overhang is inside the gate window (width 0.08-0.14, height 0.05-0.20) for every size
    for (const id of G1B_ASSET_IDS.filter((x) => x.startsWith('kapi-barn-'))) {
      const { type, size } = partsOf(id);
      const o = g1bOuterSize(type, size);
      const h = g1bHoleSize(size);
      expect(o.width - h.width).toBeCloseTo(0.1, 6);
      expect(o.height - h.height).toBeCloseTo(0.1, 6);
    }
  });

  it('builds 7 SIZE families (barn per look, pocket, sürme per colour) with the shared key sha256("g1b:type:look")[:32], ordered by width', () => {
    const families = g1bFamilies();
    expect(families).toHaveLength(7);
    expect(new Set(families.map((f) => f.familyKey)).size).toBe(7);
    expect(families.map((f) => `${f.type}:${f.look}`)).toEqual([
      'barn:citali',
      'barn:camli',
      'barn:lake',
      'cep:lake',
      'surme:beyaz',
      'surme:antrasit',
      'surme:altin-mese',
    ]);
    for (const f of families) {
      expect(f.familyKey).toBe(
        `renoda-fixture:family:${createHash('sha256').update(`g1b:${f.type}:${f.look}`).digest('hex').slice(0, 32)}`,
      );
      expect(f.familyKey).toBe(g1bFamilyKey(f.type, f.look));
      expect(f.members).toHaveLength(3);
      const widths = f.members.map((m) => m.size[0]);
      expect([...widths].sort((a, b) => a - b)).toEqual(widths);
      expect(f.members.map((m) => m.sortOrder)).toEqual([0, 1, 2]);
      expect(f.members.filter((m) => m.isDefault)).toHaveLength(1);
    }
    expect(families.flatMap((f) => f.members.map((m) => m.modelId)).sort()).toEqual(
      [...G1B_ASSET_IDS].sort(),
    );
    const barn = families.find((f) => f.type === 'barn' && f.look === 'lake')!;
    expect(barn.members.map((m) => m.label)).toEqual([
      '80 cm açıklık (kanat 90 cm)',
      '90 cm açıklık (kanat 100 cm)',
      '100 cm açıklık (kanat 110 cm)',
    ]);
    expect(barn.members.find((m) => m.isDefault)!.modelId).toBe(CANARY);
    expect(families.find((f) => f.type === 'cep')!.members.map((m) => m.label)).toEqual([
      '80 cm',
      '90 cm',
      '100 cm',
    ]);
    const surme = families.find((f) => f.look === 'antrasit')!;
    expect(surme.members.map((m) => m.label)).toEqual([
      '150 × 220 cm',
      '180 × 220 cm',
      '210 × 220 cm',
    ]);
    expect(surme.members.find((m) => m.isDefault)!.modelId).toBe(SURME);
  });

  it('names and descriptions carry the reviewed Turkish copy and no brand token', () => {
    expect(g1bNameTr('kapi-barn-citali-90')).toBe(
      'Barn Sürgülü Kapı, Ahşap Çıtalı — 90 cm açıklık (kanat 100 cm)',
    );
    expect(g1bNameTr(CANARY)).toBe('Barn Sürgülü Kapı, Beyaz Lake — 90 cm açıklık (kanat 100 cm)');
    expect(g1bNameTr('kapi-barn-camli-100')).toBe(
      'Barn Sürgülü Kapı, Siyah Çerçeveli Camlı — 100 cm açıklık (kanat 110 cm)',
    );
    expect(g1bNameTr(POCKET)).toBe('Cep Kapı, Beyaz Lake — 90 cm');
    expect(g1bNameTr(SURME)).toBe('PVC Sürme Balkon Kapısı, Antrasit — 180 × 220 cm');
    expect(g1bNameTr('kapi-surme-altin-mese-150x220')).toBe(
      'PVC Sürme Balkon Kapısı, Altın Meşe — 150 × 220 cm',
    );
    expect(() => g1bNameTr('kapi-barn-lake-95')).toThrow('opening_name_unmapped');
    expect(new Set(G1B_ASSET_IDS.map(g1bNameTr)).size).toBe(21);
    for (const id of G1B_ASSET_IDS) {
      expect(hasBrandToken(g1bNameTr(id))).toBe(false);
      const text = g1bDescriptionTr(id);
      expect(hasBrandToken(text)).toBe(false);
      expect(text.length).toBeLessThanOrEqual(600);
      expect(text).toContain('Fiyat tahminidir');
      const { type, size } = partsOf(id);
      if (type === 'barn') {
        expect(text).toContain('Siyah ray ve montaj seti dahil');
        expect(text).toContain('iki yanını 5 cm kapatır');
        expect(text).not.toContain('her yanını');
        expect(text).toContain(`en az ${size[0] + 12} cm`);
        expect(text).toContain('toplanma yönü editörde seçilir');
      } else if (type === 'cep') {
        expect(text).toContain('Kaset dahil');
        expect(text).toContain('yalnız en az 12,5 cm iç duvar');
      } else {
        expect(text).toContain('4+16+4 ısıcam');
        expect(text).toContain('Eşik profili');
        // no tilt claim: the editor renders a slide only
        expect(text.toLowerCase()).not.toMatch(/vasistas|tilt/);
      }
    }
  });
});

describe('CV2-16g1b prices', () => {
  const prices = g1bReviewedPrices();
  it('equal the spec section 3 / owner decision table and the generator params', () => {
    expect(Object.keys(prices).sort()).toEqual([...G1B_ASSET_IDS].sort());
    for (const a of params.assets) expect(prices[a.assetId], a.assetId).toBe(a.priceTry);
    expect(prices['kapi-barn-citali-80']).toBe(9500);
    expect(prices['kapi-barn-camli-100']).toBe(13500);
    expect(prices['kapi-cep-lake-100']).toBe(16500);
    expect(prices['kapi-surme-antrasit-210x220']).toBe(32200);
    expect(prices['kapi-surme-altin-mese-210x220']).toBe(33600);
    expect(g1bPriceViolations(prices)).toEqual([]);
    expect(G1B_PRICE_BAND).toEqual({ min: 9000, max: 35000 });
    expect(Math.min(...Object.values(prices))).toBeGreaterThanOrEqual(9000);
    expect(Math.max(...Object.values(prices))).toBeLessThanOrEqual(35000);
  });
  it('antrasit is beyaz +15 % and altin mese +20 %, rounded to 50 (the g2a premiums)', () => {
    for (const w of ['150', '180', '210']) {
      const base = prices[`kapi-surme-beyaz-${w}x220`]!;
      expect(Math.abs(prices[`kapi-surme-antrasit-${w}x220`]! - base * 1.15)).toBeLessThanOrEqual(
        50,
      );
      expect(Math.abs(prices[`kapi-surme-altin-mese-${w}x220`]! - base * 1.2)).toBeLessThanOrEqual(
        50,
      );
    }
  });
  it('rejects each violation with its code (missing, unknown, invalid, band, not increasing)', () => {
    const run = (mutate: (p: Record<string, number>) => void) => {
      const copy = { ...prices };
      mutate(copy);
      return g1bPriceViolations(copy);
    };
    expect(run((p) => delete p[CANARY])).toEqual(['opening_price_missing']);
    expect(run((p) => (p.extra = 10000))).toEqual(['opening_price_unknown']);
    expect(run((p) => (p[CANARY] = 11025))).toEqual(['opening_price_invalid']);
    expect(run((p) => (p['kapi-barn-lake-80'] = 8950))).toEqual(['opening_price_invalid']);
    expect(run((p) => (p['kapi-surme-beyaz-210x220'] = 35050))).toEqual(['opening_price_invalid']);
    expect(run((p) => (p['kapi-barn-lake-100'] = 11000))).toContain('opening_price_not_increasing');
    expect(run((p) => (p['kapi-surme-antrasit-180x220'] = 22000))).toContain(
      'opening_price_not_increasing',
    );
  });
});

describe('CV2-16g1b defaults file (one per set)', () => {
  it('is registered with its own file and sha; the g1a, g2a and g3a registrations did not move', () => {
    const file = data('seed-import-defaults-openings-g1b.json');
    expect(OPENING_SETS.g1b.defaultsFile).toBe('seed-import-defaults-openings-g1b.json');
    expect(OPENING_SETS.g1b.defaultsSha256).toBe(sha256(file));
    expect(OPENING_DELTA_PINS_G1B.defaultsSha256).toBe(OPENING_SETS.g1b.defaultsSha256);
    expect(OPENING_SETS.g1b.defaultsSha256).toBe(
      '8e88ca6ebcc4762364a90871f3a88bb0aa729dc16b8fdf7e706bc1f3ffde34c3',
    );
    expect(OPENING_DEFAULTS_G1B_BYTES).toBe(file.toString('utf8'));
    expect(OPENING_SET_DEFAULTS_BYTES.g1b).toBe(OPENING_DEFAULTS_G1B_BYTES);
    expect(OPENING_SETS.g1a.defaultsSha256).toBe(
      'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    );
    expect(OPENING_SETS.g2a.defaultsSha256).toBe(
      'dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8',
    );
    expect(OPENING_SETS.g3a.defaultsSha256).toBe(
      'b0ada0d15cfc9410454d9fe5e6bc83c199bd1e364b108a3eaafaacd7868832ec',
    );
  });
  it('the kapi band is 9,000-35,000 with rounding 50 and the prices are the reviewed table', () => {
    const d = JSON.parse(OPENING_DEFAULTS_G1B_BYTES) as {
      leaves: Record<string, { priceTry: { min: number; max: number } }>;
      priceRoundingTry: number;
      productPrices: Record<string, number>;
    };
    expect(d.leaves.kapi!.priceTry).toEqual({ min: 9000, max: 35000 });
    expect(d.priceRoundingTry).toBe(50);
    expect(d.productPrices).toEqual(g1bReviewedPrices());
  });
  it('loads through the loader with the g1b set; the g1a overlay (kapi max 12,000) and the g2a ids are refused', () => {
    const ok = loadOpeningDefaults(OPENING_DEFAULTS_G1B_BYTES, G1B_ASSET_IDS, OPENING_SETS.g1b);
    expect(Object.keys(ok.productPrices)).toHaveLength(21);
    const run = (mutate: (d: { productPrices: Record<string, number> }) => void) => {
      const copy = JSON.parse(OPENING_DEFAULTS_G1B_BYTES) as {
        productPrices: Record<string, number>;
      };
      mutate(copy);
      try {
        loadOpeningDefaults(JSON.stringify(copy), G1B_ASSET_IDS, OPENING_SETS.g1b);
      } catch (error) {
        return (error as Error).message;
      }
      return null;
    };
    expect(run(() => undefined)).toBeNull();
    expect(run((d) => delete d.productPrices[CANARY])).toBe('opening_price_missing');
    expect(run((d) => (d.productPrices[CANARY] = 36000))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices['kapi-barn-lake-100'] = 11000))).toBe(
      'opening_price_not_increasing',
    );
    expect(() =>
      loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g1a, G1B_ASSET_IDS, OPENING_SETS.g1b),
    ).toThrow('opening_price_missing');
  });
});

/** A receipt in the shape `gen_sliding.py` writes (the real previews are the model; see CV2-16g1b-2-validation.md). */
function receipt(id: string, over: (r: G1bGeneratorReceipt) => void = () => undefined) {
  const { type, look, size } = partsOf(id);
  const facts = G1B_TYPE_FACTS[type];
  const outer = g1bOuterSize(type, size);
  const hole = g1bHoleSize(size);
  const [zMin, zMax] = facts.zRange;
  const bodyMax: Tuple = type === 'barn' ? [0.05, 0.07, zMax] : [outer.width / 2, 0.012, zMax];
  const bodyMin: Tuple = type === 'barn' ? [-0.05, 0, zMin] : [-outer.width / 2, 0, zMin];
  const slideName = type === 'surme' ? 'Slide_Panel' : 'Slide_Leaf';
  const slideMin: Tuple =
    type === 'barn'
      ? [-outer.width / 2, 0.02, 0.08]
      : type === 'cep'
        ? [-outer.width / 2, 0.011, zMin]
        : [G1B_SURME_INNER_EDGE_M, 0.1, zMin + 0.05];
  const slideMax: Tuple =
    type === 'barn'
      ? [outer.width / 2, outer.height, zMax]
      : type === 'cep'
        ? [outer.width / 2, outer.height, zMax]
        : [outer.width / 2 - 0.06, outer.height - 0.06, zMax];
  // the model's x/y extent: the static node spans it for the sürme and the pocket door, the leaf for the barn
  const min: Tuple = [-outer.width / 2, 0, zMin];
  const max: Tuple = [outer.width / 2, outer.height, zMax];
  const nodes: G1bGeneratorReceipt['measured']['nodes'] = {
    Body: {
      min: type === 'surme' ? [-outer.width / 2, 0, zMin] : bodyMin,
      max: type === 'surme' ? [outer.width / 2, outer.height, 0.06] : bodyMax,
      triangles: 100,
      materials: ['BlackMatt'],
    },
    [slideName]: { min: slideMin, max: slideMax, triangles: 500, materials: ['LakeWhite'] },
  };
  if (type === 'surme') nodes[slideName]!.max = [outer.width / 2 - 0.06, outer.height - 0.06, zMax];
  const r: G1bGeneratorReceipt = {
    assetId: id,
    type,
    look,
    slideMode: facts.slideMode,
    operation: 'SLIDING',
    category: 'kapi',
    stackHint: 'LEFT',
    slideDepth: facts.slideDepth,
    priceTry: g1bReviewedPrices()[id]!,
    blender: '4.2.3',
    imageDigest: `sha256:${sha256('image')}`,
    paramsSha256: sha256('params-16g-g1b.json'),
    scriptSha256: sha256('gen_window.py+gen_sliding.py'),
    outputs: [{ path: `${id}.glb`, sha256: sha256(`glb:${id}`), bytes: 1000 }],
    measured: {
      outer: { width: outer.width, height: outer.height, depth: zMax - zMin },
      nominal: hole,
      clear: hole,
      min,
      max,
      triangles: 1500,
      nodes,
      slide: {
        mode: facts.slideMode,
        stackHint: 'LEFT',
        nodes: { [slideName]: { min: slideMin, max: slideMax } },
        travel: g1bTravel(type, size),
        travelFormula: g1bTravel(type, size),
      },
    },
  };
  over(r);
  return r;
}

describe('CV2-16g1b sources and receipts', () => {
  const receipts = () => G1B_ASSET_IDS.map((id) => receipt(id));
  const bad = (id: string, over: (r: G1bGeneratorReceipt) => void) => () => {
    const list = receipts();
    const i = list.findIndex((r) => r.assetId === id);
    list[i] = receipt(id, over);
    return g1bSourceRowsFromReceipts(list);
  };

  it('the committed sources file is exactly the table recompute and is pinned', () => {
    const file = data('selection-r2-sources/opening-sources-g1b.json').toString('utf8');
    expect(file).toBe(g1bExpectedSourcesBytes());
    expect(g1bSourcesDrift(file)).toBeNull();
    expect(sha256(file)).toBe(OPENING_SETS.g1b.sourcesSha256);
    expect(OPENING_DELTA_PINS_G1B.openingsSourcesSha256).toBe(OPENING_SETS.g1b.sourcesSha256);
    expect(OPENING_SETS.g1b.sourcesSha256).toBe(
      'e38dd34bc0abfdf1d73f8f634154c0804ffaea3687ea77700ff2e04382186e47',
    );
    expect(g1bSourcesDrift(file.replace('"slideDepth": 0.095', '"slideDepth": 0.1'))).toBe(
      'opening_sources_drift',
    );
    expect(g1bSourcesDrift(file.trimEnd())).toBe('opening_sources_drift');
    expect(g1bSourceRow(CANARY)).toMatchObject({
      kind: 'door',
      category: 'kapi',
      operation: 'SLIDING',
      nominal: { width: 0.9, height: 2.1 },
      glazed: false,
      originalMount: 'opening',
      params: {
        height: 210,
        look: 'lake',
        sillHeight: 0,
        slideDepth: 0.095,
        slideMode: 'SURFACE',
        stackHint: 'LEFT',
        type: 'barn',
        width: 90,
      },
    });
  });

  it('the pins are the Mac freeze values of the real generator output (every slot filled); the other sets are filled and unchanged', () => {
    expect(OPENING_DELTA_PINS_G1B).toEqual({
      openingsSourcesSha256: 'e38dd34bc0abfdf1d73f8f634154c0804ffaea3687ea77700ff2e04382186e47',
      defaultsSha256: '8e88ca6ebcc4762364a90871f3a88bb0aa729dc16b8fdf7e706bc1f3ffde34c3',
      selectionSha256: '8b2b83236eb25de97ab114c01d028a9b5e7db4fbfe081370b43246205635c9ab',
      manifestSha256: '1e89bdac8cf13ebe7a37fab122e97fe8628e8276cccfb0e47fffc9e5b4371ad8',
      freezeReportSha256: 'd5a2bd18d09ebd82a80f51b4db51fd7ed3411ed96525d0c9033c4172ce655de8',
      fixReceiptsSha256: '985ee312dadccf31fca9f2db359dcef2ec87e9100a417a9c2094bf62725d7518',
      handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
      uploadPlanSha256: '1670e4c3ef8e9a1782b63907b41dda84aad20e85e224f4f752f9d1acaf3dc673',
    });
    expect(openingDeltaPinned(OPENING_DELTA_PINS_G1B)).toBe(true);
    expect(Object.values(OPENING_DELTA_PINS_G1B).every((v) => /^[0-9a-f]{64}$/.test(v ?? ''))).toBe(
      true,
    );
    const empty = {
      manifest: new Uint8Array(),
      selection: new Uint8Array(),
      freezeReport: new Uint8Array(),
      openingsSources: new Uint8Array(),
      fixReceipts: new Uint8Array(),
    };
    // empty (non-frozen) data against the filled pins: the first pin check refuses it, with and without --freeze
    expect(() => verifyOpeningDelta(empty, undefined, undefined, { set: 'g1b' })).toThrow(
      /^input_pin_mismatch:/,
    );
    expect(() =>
      verifyOpeningDelta(empty, undefined, undefined, { set: 'g1b', freeze: true }),
    ).toThrow(/^input_pin_mismatch:/);
    for (const pins of [
      OPENING_DELTA_PINS,
      OPENING_DELTA_PINS_G1B,
      OPENING_DELTA_PINS_G2A,
      OPENING_DELTA_PINS_G3A,
    ])
      expect(openingDeltaPinned(pins)).toBe(true);
    expect(OPENING_DELTA_PINS.uploadPlanSha256).toBe(
      '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
    );
    expect(OPENING_DELTA_PINS_G2A.uploadPlanSha256).toBe(
      '0bdbbe1e03e3e1ccd574a2aa957aaa0eaddd86d08f31a6ad332c9cd1c607fbe0',
    );
    expect(OPENING_DELTA_PINS_G3A.uploadPlanSha256).toBe(
      '2a9e09f36289986d535425103b6ca3c6888f8bc81ba29606e2df78d64e4933be',
    );
  });

  it('builds the rows from receipts in the generator shape (measured.outer, clear, slide, nodes)', () => {
    expect(g1bSourcesBytes(g1bSourceRowsFromReceipts(receipts()))).toBe(g1bExpectedSourcesBytes());
  });

  it('refuses every disagreement with the reviewed tables (opening_receipt_mismatch)', () => {
    const mismatch = 'opening_receipt_mismatch';
    // outer size, clear size, depth
    expect(bad(CANARY, (r) => (r.measured.outer.width = 0.9))).toThrow(mismatch); // outer = the hole: no overhang
    expect(bad(CANARY, (r) => (r.measured.outer.height = 2.1))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.clear = { width: 1, height: 2.2 }))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.nominal = { width: 1, height: 2.2 }))).toThrow(mismatch);
    expect(bad(POCKET, (r) => (r.measured.outer.depth = 0.08))).toThrow(mismatch);
    // bounds: x centring, min y, the type's z reach, triangles
    expect(bad(CANARY, (r) => (r.measured.min = [-0.4, 0, 0.07]))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.min = [-0.5, 0.01, 0.07]))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.max = [0.5, 2.2, 0.16]))).toThrow(mismatch);
    expect(bad(POCKET, (r) => (r.measured.max = [0.45, 2.1, 0.06]))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.triangles = 10_001))).toThrow(mismatch);
    expect(bad(POCKET, (r) => (r.measured.triangles = 8_001))).toThrow(mismatch);
    expect(bad(SURME, (r) => (r.measured.triangles = 20_001))).toThrow(mismatch);
    expect(bad(SURME, (r) => (r.measured.triangles = 19_999))).not.toThrow();
    // slide depth, mode, stack side, operation, category, price
    expect(bad(CANARY, (r) => (r.slideDepth = 0.12))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.slideMode = 'POCKET'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.stackHint = 'RIGHT'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.operation = 'SINGLE_LEAF'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.category = 'pencere'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.priceTry = 11050))).toThrow(mismatch);
    // travel: 6 mm off the formula is refused, 4 mm is inside the generator's own tolerance
    expect(bad(CANARY, (r) => (r.measured.slide.travel = 0.956))).toThrow(mismatch);
    expect(bad(POCKET, (r) => (r.measured.slide.travel = 0.9))).toThrow(mismatch);
    expect(bad(SURME, (r) => (r.measured.slide.travel = 0.8))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.measured.slide.travel = 0.954))).not.toThrow();
    expect(bad(CANARY, (r) => (r.measured.slide.mode = 'IN_FRAME'))).toThrow(mismatch);
    expect(G1B_RECEIPT_LIMITS.travelTolM).toBe(0.005);
  });

  it('refuses a node contract that is off: wrong node names, a missing moving node, bounds that disagree with the model', () => {
    const mismatch = 'opening_receipt_mismatch';
    expect(bad(CANARY, (r) => delete r.measured.nodes.Body)).toThrow(mismatch);
    expect(
      bad(CANARY, (r) => {
        r.measured.nodes.Moving = r.measured.nodes.Slide_Leaf!;
        delete r.measured.nodes.Slide_Leaf;
      }),
    ).toThrow(mismatch);
    expect(
      bad(CANARY, (r) => {
        r.measured.nodes.Extra = r.measured.nodes.Body!;
      }),
    ).toThrow(mismatch);
    expect(bad(SURME, (r) => (r.measured.slide.nodes = {}))).toThrow(mismatch);
    expect(
      bad(SURME, (r) => {
        r.measured.slide.nodes = { Slide_Leaf: r.measured.slide.nodes.Slide_Panel! };
      }),
    ).toThrow(mismatch);
    // the moving node's bounds in `slide` must be the node's own
    expect(
      bad(POCKET, (r) => {
        const n = r.measured.slide.nodes.Slide_Leaf!;
        r.measured.slide.nodes.Slide_Leaf = {
          min: n.min,
          max: [n.max[0] - 0.1, n.max[1], n.max[2]],
        };
      }),
    ).toThrow(mismatch);
    // the union of the node bounds must be the model bounds
    expect(
      bad(POCKET, (r) => {
        const n = r.measured.nodes.Slide_Leaf!;
        n.max = [n.max[0], n.max[1] - 0.2, n.max[2]];
        r.measured.slide.nodes.Slide_Leaf = { min: n.min, max: n.max };
      }),
    ).toThrow(mismatch);
    // the barn's leaf is the outer width
    expect(
      bad(CANARY, (r) => {
        const n = r.measured.nodes.Slide_Leaf!;
        n.min = [-0.4, n.min[1], n.min[2]];
        r.measured.slide.nodes.Slide_Leaf = { min: n.min, max: n.max };
      }),
    ).toThrow(mismatch);
  });

  it('refuses a receipt of another type or look than its asset id, a missing outputs list (coded, no TypeError), and a moving node off the width / travel formula', () => {
    const mismatch = 'opening_receipt_mismatch';
    expect(bad(CANARY, (r) => (r.type = 'cep'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => (r.look = 'citali'))).toThrow(mismatch);
    expect(bad(SURME, (r) => (r.look = 'beyaz'))).toThrow(mismatch);
    expect(bad(CANARY, (r) => delete r.type)).toThrow(mismatch);
    expect(bad(CANARY, (r) => delete r.look)).toThrow(mismatch);
    expect(bad(CANARY, (r) => ((r as { outputs?: unknown }).outputs = undefined))).toThrow(
      mismatch,
    );
    const noOutputs = receipts();
    (noOutputs[0] as { outputs?: unknown }).outputs = undefined;
    expect(() => g1bOpeningReceipts(noOutputs)).toThrow(mismatch);
    // the moving node's own bounds imply the width and the travel: a sürme panel 1 cm too far right, a barn leaf 10 cm narrower (and the slide block agreeing)
    const shift = (r: G1bGeneratorReceipt, name: string, dx: number) => {
      const n = r.measured.nodes[name]!;
      n.min = [n.min[0] + dx, n.min[1], n.min[2]];
      n.max = [n.max[0] + dx, n.max[1], n.max[2]];
      r.measured.slide.nodes[name] = { min: n.min, max: n.max };
    };
    expect(bad(SURME, (r) => shift(r, 'Slide_Panel', 0.01))).toThrow(mismatch);
    expect(bad(POCKET, (r) => shift(r, 'Slide_Leaf', 0.01))).toThrow(mismatch);
    expect(bad(CANARY, (r) => shift(r, 'Slide_Leaf', -0.01))).toThrow(mismatch);
    expect(bad(SURME, (r) => shift(r, 'Slide_Panel', 0.003))).not.toThrow();
    // the constant behind the sürme rule is the generator's frameFace + panelGap
    const g = JSON.parse(
      readFileSync(
        new URL('../../../tools/catalog-cv216/blender/params-16g-g1b.json', import.meta.url),
        'utf8',
      ),
    ) as { geometry: { surme: { frameFace: number; panelGap: number } } };
    expect(G1B_SURME_INNER_EDGE_M).toBeCloseTo(
      g.geometry.surme.frameFace + g.geometry.surme.panelGap,
      9,
    );
  });

  it('guards a missing or malformed measured block, the set of ids and ties outer to the bounds', () => {
    const broken = (fn: (r: G1bGeneratorReceipt) => unknown) => {
      const list = receipts();
      list[2] = fn(list[2]!) as G1bGeneratorReceipt;
      return () => g1bSourceRowsFromReceipts(list);
    };
    expect(broken((r) => ({ ...r, measured: undefined }))).toThrow('opening_receipt_mismatch');
    for (const key of ['outer', 'min', 'clear', 'nodes', 'slide'] as const)
      expect(broken((r) => ({ ...r, measured: { ...r.measured, [key]: undefined } }))).toThrow(
        'opening_receipt_mismatch',
      );
    expect(() => g1bSourceRowsFromReceipts(receipts().slice(1))).toThrow(
      'opening_receipt_mismatch',
    );
    const unknown = receipts();
    unknown[0] = { ...unknown[0]!, assetId: 'kapi-barn-lake-95' };
    expect(() => g1bSourceRowsFromReceipts(unknown)).toThrow('opening_receipt_mismatch');
    const dup = receipts();
    dup[1] = dup[0]!;
    expect(() => g1bSourceRowsFromReceipts(dup)).toThrow('opening_receipt_mismatch');
    // outer says the table but the bounds say 6 cm wider
    expect(
      broken((r) => ({
        ...r,
        measured: {
          ...r.measured,
          min: [r.measured.min[0] - 0.03, r.measured.min[1], r.measured.min[2]],
          max: [r.measured.max[0] + 0.03, r.measured.max[1], r.measured.max[2]],
        },
      })),
    ).toThrow('opening_receipt_mismatch');
  });

  it('refuses a dry-run receipt when building the rows and the aggregated receipts', () => {
    const dry = receipts();
    dry[3] = { ...dry[3]!, dryRun: true };
    expect(() => g1bSourceRowsFromReceipts(dry)).toThrow('opening_receipt_dry_run');
    const local = receipts();
    local[3] = { ...local[3]!, imageDigest: 'local-dry-run' };
    expect(() => g1bOpeningReceipts(local)).toThrow('opening_receipt_dry_run');
  });

  it('aggregates generated receipts (inputGlbSha256 null), one per asset, sorted', () => {
    const file = g1bOpeningReceipts(receipts());
    expect(file.receipts).toHaveLength(21);
    expect(file.receipts.every((r) => r.inputGlbSha256 === null)).toBe(true);
    expect(file.receipts.map((r) => r.assetId)).toEqual([...G1B_ASSET_IDS].sort());
    expect(file.receipts[0]!.transform).toContain('gen_sliding.py');
    const noGlb = receipts();
    noGlb[0] = { ...noGlb[0]!, outputs: [] };
    expect(() => g1bOpeningReceipts(noGlb)).toThrow('opening_receipt_mismatch');
  });

  it('validates the source rows (exactly the 21 reviewed rows)', () => {
    const rows = G1B_ASSET_IDS.map((id) => g1bSourceRow(id));
    expect(() => validateG1bFixtureRows(rows)).not.toThrow();
    for (const mutated of [
      rows.slice(1),
      [...rows, rows[0]!],
      rows.map((r, i) => (i ? r : { ...r, exclusion: 'x' })),
      rows.map((r, i) => (i ? r : { ...r, kind: 'window' })),
      rows.map((r, i) => (i ? r : { ...r, category: 'pencere' })),
      rows.map((r, i) => (i ? r : { ...r, operation: 'SINGLE_LEAF' })),
      rows.map((r, i) => (i ? r : { ...r, nominal: { width: 0.7, height: r.nominal.height } })),
      rows.map((r, i) => (i ? r : { ...r, glazed: !r.glazed })),
      rows.map((r, i) => (i ? r : { ...r, params: { ...r.params, slideMode: 'POCKET' } })),
      rows.map((r, i) => (i ? r : { ...r, params: { ...r.params, stackHint: 'RIGHT' } })),
      rows.map((r, i) => (i ? r : { ...r, params: { ...r.params, slideDepth: 0.1 } })),
    ])
      expect(() => validateG1bFixtureRows(mutated as never)).toThrow(
        'opening_fixture_selection_mismatch',
      );
  });
});

describe('CV2-16g1b registry', () => {
  it('registers g1a, g1b, g2a (opening) and g3a (textile); g1b is a 21-asset, 84-object opening set', () => {
    expect(OPENING_SET_NAMES).toEqual(['g1a', 'g1b', 'g2a', 'g3a']);
    expect(openingSetOf('g1b')).toBe(OPENING_SETS.g1b);
    expect(openingSetOf(undefined).name).toBe('g1a');
    expect(() => openingSetOf('g1c')).toThrow('opening_set_unknown');
    expect(OPENING_SETS.g1b).toMatchObject({
      kind: 'opening',
      familyAxis: 'SIZE',
      objectCount: 84,
      sourcesFile: 'opening-sources-g1b.json',
      mobileGlass: 'merged',
      mobileGlassPerNode: true,
    });
    expect(OPENING_SETS.g1b.canaryModelIds).toEqual([CANARY]);
    expect(OPENING_SETS.g1b.assetIds).toHaveLength(21);
    expect(OPENING_SETS.g1b.families()).toHaveLength(7);
    expect(OPENING_SETS.g1b.priceBand).toEqual({ min: 9000, max: 35000 });
    expect(OPENING_SETS.g1b.recordCheck).toBe(g1bRecordViolation);
    expect(openingSetOfModel(CANARY)?.name).toBe('g1b');
    expect(openingSetOfModel(SURME)?.name).toBe('g1b');
    expect(openingSetOfModel('kapi-duz-mese-86')?.name).toBe('g1a');
    expect(openingSetOfModel('kapi-balkon-beyaz-90x220')?.name).toBe('g2a');
    expect(openingSetOfModel('perde-santuk-tul-ekru-200')?.name).toBe('g3a');
    // the other sets keep their glass mode and their record hooks
    expect(OPENING_SETS.g1a).toMatchObject({ objectCount: 60, mobileGlass: 'identical' });
    expect(OPENING_SETS.g2a.mobileGlass).toBe('merged');
    expect('mobileGlassPerNode' in OPENING_SETS.g1a).toBe(false);
    expect('mobileGlassPerNode' in OPENING_SETS.g2a).toBe(false);
    expect('mobileGlassPerNode' in OPENING_SETS.g3a).toBe(false);
    expect(OPENING_SETS.g1a.recordCheck).toBeUndefined();
    // no id is in two sets
    const all = OPENING_SET_NAMES.flatMap((n) => [...OPENING_SETS[n].assetIds]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('the per-node glass rule: the sürme keeps one Glass primitive per node (two), the spacer goes; g2a keeps its one-primitive rule', () => {
    const primary = {
      primitiveMaterialNames: ['Frame', 'Glass', 'Sash', 'Spacer'],
      glassPrimitiveCount: 2,
    };
    const kept = { primitiveMaterialNames: ['Frame', 'Glass', 'Sash'], glassPrimitiveCount: 2 };
    expect(openingMobileGlassMismatch('merged', primary, kept, true)).toBe(false);
    // without perNode the g2a rule refuses two Glass primitives (unchanged)
    expect(openingMobileGlassMismatch('merged', primary, kept)).toBe(true);
    // a lost pane (one node's glass dropped) is refused, so is a Spacer left behind or a dropped real material
    expect(
      openingMobileGlassMismatch('merged', primary, { ...kept, glassPrimitiveCount: 1 }, true),
    ).toBe(true);
    expect(
      openingMobileGlassMismatch('merged', primary, { ...kept, glassPrimitiveCount: 3 }, true),
    ).toBe(true);
    expect(openingMobileGlassMismatch('merged', primary, { ...primary }, true)).toBe(true);
    expect(
      openingMobileGlassMismatch(
        'merged',
        primary,
        { primitiveMaterialNames: ['Glass', 'Sash'], glassPrimitiveCount: 2 },
        true,
      ),
    ).toBe(true);
    // a barn without glass (or the camli barn's single GlassFrosted node) works too
    expect(
      openingMobileGlassMismatch(
        'merged',
        { primitiveMaterialNames: ['BlackMatt', 'LakeWhite'], glassPrimitiveCount: 0 },
        { primitiveMaterialNames: ['BlackMatt', 'LakeWhite'], glassPrimitiveCount: 0 },
        true,
      ),
    ).toBe(false);
    expect(
      openingMobileGlassMismatch(
        'merged',
        { primitiveMaterialNames: ['BlackMatt', 'GlassFrosted'], glassPrimitiveCount: 1 },
        { primitiveMaterialNames: ['BlackMatt', 'GlassFrosted'], glassPrimitiveCount: 1 },
        true,
      ),
    ).toBe(false);
  });
});

describe('CV2-16g1b record check (the measured record against the table)', () => {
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
      glass?: number;
      nodeFacts?: unknown[];
      mobileNodes?: unknown[];
      opening?: Record<string, unknown>;
    } = {},
  ) => {
    const { type, size } = partsOf(id);
    const o = g1bOuterSize(type, size);
    const [z0, z1] = G1B_TYPE_FACTS[type].zRange;
    const w = over.w ?? o.width;
    const h = over.h ?? o.height;
    const zMin = over.zMin ?? z0;
    const zMax = over.zMax ?? z1;
    const dx = over.dx ?? 0;
    const y = over.y ?? 0;
    return {
      dimensions: { width: w, height: h, depth: zMax - zMin },
      primary: {
        bounds: { min: [-w / 2 + dx, y, zMin], max: [w / 2 + dx, y + h, zMax] },
        triangles: over.triangles ?? 1500,
        glassPrimitiveCount:
          over.glass ?? g1bGlassPrimitiveCount(partsOf(id).type, partsOf(id).look),
        nodeFacts: over.nodeFacts ?? nodeFactsOf(id),
      },
      mobile: { nodeFacts: over.mobileNodes ?? nodeFactsOf(id, true) },
      opening: {
        nominal: g1bHoleSize(size),
        slideDepth: G1B_TYPE_FACTS[type].slideDepth,
        stackHint: 'LEFT',
        slideMode: G1B_TYPE_FACTS[type].slideMode,
        ...over.opening,
      },
    };
  };
  const bad = 'opening_dimensions_mismatch';
  it('passes the reviewed layout of all 21 products (and of a full record)', () => {
    for (const id of G1B_ASSET_IDS) {
      expect(g1bRecordViolation(id, facts(id)), id).toBeNull();
      expect(g1bRecordViolation(id, g1bRecord(id)), id).toBeNull();
    }
  });
  it('refuses an outer size off the table (a barn leaf without its overhang, a pocket door 6 cm wide), an off-centre x, a lifted model, a z reach and the triangle caps', () => {
    expect(g1bRecordViolation(CANARY, facts(CANARY, { w: 0.9 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { w: 1.004 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { h: 2.1 }))).toBe(bad);
    expect(g1bRecordViolation(POCKET, facts(POCKET, { w: 0.96 }))).toBe(bad);
    expect(g1bRecordViolation(SURME, facts(SURME, { h: 2.1 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { dx: 0.003 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { y: 0.002 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { zMax: 0.16 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { zMin: 0.05 }))).toBe(bad);
    expect(g1bRecordViolation(POCKET, facts(POCKET, { zMax: 0.05 }))).toBe(bad);
    expect(g1bRecordViolation(SURME, facts(SURME, { zMax: 0.1 }))).toBe(bad);
    expect(g1bRecordViolation(CANARY, facts(CANARY, { triangles: 10_001 }))).toBe(bad);
    expect(g1bRecordViolation(POCKET, facts(POCKET, { triangles: 8_001 }))).toBe(bad);
    expect(g1bRecordViolation(SURME, facts(SURME, { triangles: 20_001 }))).toBe(bad);
    expect(g1bRecordViolation(SURME, facts(SURME, { triangles: 20_000 }))).toBeNull();
  });
  it('refuses a glass primitive count off the table (sürme 2, camli barn 1, the rest 0)', () => {
    expect(
      [SURME, BARN_GLASS, CANARY, POCKET].map((id) => facts(id).primary.glassPrimitiveCount),
    ).toEqual([2, 1, 0, 0]);
    for (const [id, wrong] of [
      [SURME, 1],
      [SURME, 4],
      [SURME, 0],
      [BARN_GLASS, 0],
      [BARN_GLASS, 2],
      [CANARY, 1],
      [POCKET, 1],
    ] as const)
      expect(g1bRecordViolation(id, facts(id, { glass: wrong })), `${id} ${wrong}`).toBe(bad);
    const f = facts(CANARY);
    expect(
      g1bRecordViolation(CANARY, {
        ...f,
        primary: { ...f.primary, glassPrimitiveCount: undefined },
      }),
    ).toBe(bad);
    expect(g1bGlassPrimitiveCount('barn', 'lake')).toBe(0);
  });
  it("refuses a GLB whose real NODES are not exactly Body and the type's Slide_* node (opening_slide_nodes_mismatch)", () => {
    const nodes = 'opening_slide_nodes_mismatch';
    const named = (id: string, rename: Record<string, string>) =>
      nodeFactsOf(id).map((n) => ({ ...n, name: rename[n.name] ?? n.name }));
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, { nodeFacts: named(CANARY, { Slide_Leaf: 'Leaf' }) }),
      ),
    ).toBe(nodes);
    // a node called Cube holding a mesh called Slide_Leaf: the NODE name counts, not the mesh name
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, {
          nodeFacts: nodeFactsOf(CANARY).map((n) =>
            n.name === 'Slide_Leaf' ? { ...n, name: 'Cube', mesh: 'Slide_Leaf' } : n,
          ),
        }),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(CANARY, facts(CANARY, { nodeFacts: nodeFactsOf(CANARY).slice(0, 1) })),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        SURME,
        facts(SURME, { nodeFacts: named(SURME, { Slide_Panel: 'Slide_Leaf' }) }),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        POCKET,
        facts(POCKET, {
          nodeFacts: [...nodeFactsOf(POCKET), { ...nodeFactsOf(POCKET)[0]!, name: 'Extra' }],
        }),
      ),
    ).toBe(nodes);
    // no node facts at all (the loader did not measure them) is refused too
    const f = facts(CANARY);
    expect(
      g1bRecordViolation(CANARY, { ...f, primary: { ...f.primary, nodeFacts: undefined } }),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(SURME, facts(SURME, { nodeFacts: [...nodeFactsOf(SURME)].reverse() })),
    ).toBeNull();
  });
  it('refuses a node with a transform, a moving node whose width or travel is off the formula, and node bounds that are not the model bounds', () => {
    const nodes = 'opening_slide_nodes_mismatch';
    const moving = (id: string, patch: (n: ReturnType<typeof nodeFactsOf>[number]) => void) =>
      nodeFactsOf(id).map((n) => {
        const copy = { ...n, min: [...n.min], max: [...n.max] };
        if (n.name.startsWith('Slide_')) patch(copy);
        return copy;
      });
    // not the identity
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, { nodeFacts: moving(CANARY, (n) => (n.identity = false)) }),
      ),
    ).toBe(nodes);
    // width: a barn leaf 10 cm narrower than the outer size, a sürme panel as wide as the opening half (the 8 % overestimate would be 0.05 here), a short pocket leaf
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, { nodeFacts: moving(CANARY, (n) => (n.max[0] = 0.4)) }),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        SURME,
        facts(SURME, { nodeFacts: moving(SURME, (n) => (n.min[0] = 0.01)) }),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        POCKET,
        facts(POCKET, { nodeFacts: moving(POCKET, (n) => (n.min[0] = -0.4)) }),
      ),
    ).toBe(nodes);
    // travel: the same width but shifted by 1 cm (the open leaf would stop 1 cm off)
    expect(
      g1bRecordViolation(
        SURME,
        facts(SURME, {
          nodeFacts: moving(SURME, (n) => {
            n.min[0] += 0.01;
            n.max[0] += 0.01;
          }),
        }),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, {
          nodeFacts: moving(CANARY, (n) => {
            n.min[0] += 0.01;
            n.max[0] += 0.01;
          }),
        }),
      ),
    ).toBe(nodes);
    // within the 3 mm width tolerance
    expect(
      g1bRecordViolation(
        SURME,
        facts(SURME, { nodeFacts: moving(SURME, (n) => (n.max[0] -= 0.0015)) }),
      ),
    ).toBeNull();
    // the union of the nodes is not the model bounds (the moving node reaches 5 cm past the model)
    expect(
      g1bRecordViolation(
        CANARY,
        facts(CANARY, { nodeFacts: moving(CANARY, (n) => (n.max[1] += 0.05)) }),
      ),
    ).toBe(nodes);
    // the pure rule behind it
    expect(g1bSlideNodeMatches('barn', [90, 210], [-0.5, 0.02, 0.08], [0.5, 2.2, 0.145])).toBe(
      true,
    );
    expect(g1bSlideNodeMatches('barn', [90, 210], [-0.5, 0.02, 0.08], [0.45, 2.2, 0.145])).toBe(
      false,
    );
    expect(g1bSlideNodeMatches('cep', [90, 210], [-0.45, 0.011, -0.02], [0.45, 2.1, 0.021])).toBe(
      true,
    );
    expect(g1bSlideNodeMatches('surme', [180, 220], [0.06, 0.1, 0], [0.84, 2.14, 0.075])).toBe(
      true,
    );
    expect(
      g1bSlideNodeMatches('surme', [180, 220], [0.06, 0.1, 0], [Number.NaN, 2.14, 0.075]),
    ).toBe(false);
  });
  it('refuses a mobile GLB that lost, renamed or moved a node', () => {
    const nodes = 'opening_slide_nodes_mismatch';
    const f = (id: string, mobileNodes: unknown[]) => facts(id, { mobileNodes });
    expect(g1bRecordViolation(CANARY, f(CANARY, nodeFactsOf(CANARY, true).slice(0, 1)))).toBe(
      nodes,
    ); // Slide_* missing
    expect(
      g1bRecordViolation(
        CANARY,
        f(
          CANARY,
          nodeFactsOf(CANARY, true).map((n) =>
            n.name === 'Slide_Leaf' ? { ...n, name: 'Leaf' } : n,
          ),
        ),
      ),
    ).toBe(nodes);
    expect(
      g1bRecordViolation(
        SURME,
        f(
          SURME,
          nodeFactsOf(SURME, true).map((n) =>
            n.name === 'Slide_Panel' ? { ...n, mesh: null } : n,
          ),
        ),
      ),
    ).toBe(nodes);
    // the same node 5 cm off: the quantised file moved the geometry
    expect(
      g1bRecordViolation(
        CANARY,
        f(
          CANARY,
          nodeFactsOf(CANARY, true).map((n) =>
            n.name === 'Slide_Leaf' ? { ...n, min: [n.min[0]! + 0.05, n.min[1]!, n.min[2]!] } : n,
          ),
        ),
      ),
    ).toBe(nodes);
    // no mobile node facts at all
    const base = facts(CANARY);
    expect(g1bRecordViolation(CANARY, { ...base, mobile: {} })).toBe(nodes);
    expect(g1bRecordViolation(CANARY, { ...base, mobile: undefined })).toBe(nodes);
    // a mobile GLB whose nodes carry a quantisation transform (identity false) is fine
    expect(g1bRecordViolation(CANARY, f(CANARY, nodeFactsOf(CANARY, true)))).toBeNull();
  });
  it('refuses a clear size, slide depth, stack side or mode off the table', () => {
    for (const opening of [
      { nominal: { width: 1, height: 2.2 } },
      { nominal: { width: 0.9, height: 2.2 } },
      { nominal: undefined },
      { slideDepth: 0.1 },
      { slideDepth: undefined },
      { stackHint: 'RIGHT' },
      { stackHint: undefined },
      { slideMode: 'POCKET' },
      { slideMode: undefined },
    ])
      expect(g1bRecordViolation(CANARY, facts(CANARY, { opening })), JSON.stringify(opening)).toBe(
        bad,
      );
    // within the gate's 5 mm slide-depth tolerance is accepted
    expect(
      g1bRecordViolation(CANARY, facts(CANARY, { opening: { slideDepth: 0.098 } })),
    ).toBeNull();
  });
  it('refuses a missing fact and an id outside the set', () => {
    const f = facts(CANARY);
    expect(g1bRecordViolation(CANARY, { dimensions: f.dimensions, opening: f.opening })).toBe(bad);
    expect(g1bRecordViolation(CANARY, { primary: f.primary, opening: f.opening })).toBe(bad);
    expect(g1bRecordViolation(CANARY, { dimensions: f.dimensions, primary: f.primary })).toBe(bad);
    expect(
      g1bRecordViolation(CANARY, {
        ...f,
        primary: { bounds: f.primary.bounds, nodeFacts: f.primary.nodeFacts },
      }),
    ).toBe(bad); // no triangle count
    expect(g1bRecordViolation('kapi-barn-lake-95', f)).toBe(bad);
  });
});

describe('CV2-16g1b gate: sliding doors (slide mode, slide depth, z extent)', () => {
  it('admits one record of each mode with no reasons, and the pure rule agrees', () => {
    for (const id of [CANARY, BARN_GLASS, POCKET, SURME, 'kapi-surme-beyaz-150x220']) {
      const row = gate(g1bRecord(id));
      expect(row.reasons, id).toEqual([]);
      expect(row.admitted, id).toBe(true);
      expect(openingBlockViolations(g1bRecord(id), 'opening-bottom-centre'), id).toEqual([]);
    }
  });
  it('every product of the table is admitted', () => {
    for (const id of G1B_ASSET_IDS)
      expect(openingBlockViolations(g1bRecord(id), 'opening-bottom-centre'), id).toEqual([]);
  });
  it('one mutation per slide code', () => {
    const withOpening = (id: string, patch: Record<string, unknown>) => {
      const r = g1bRecord(id);
      return { ...r, opening: { ...r.opening!, ...patch } } as CatalogRecord;
    };
    const codes = (r: CatalogRecord) => openingBlockViolations(r, 'opening-bottom-centre');
    expect(codes(withOpening(CANARY, { slideMode: undefined }))).toContain(
      'opening_slide_mode_missing',
    );
    expect(codes(withOpening(CANARY, { slideMode: 'HOVER' }))).toContain(
      'opening_slide_mode_invalid',
    );
    expect(codes(withOpening(CANARY, { operation: 'SINGLE_LEAF' }))).toContain(
      'opening_slide_mode_only',
    );
    expect(codes(withOpening(CANARY, { slideDepth: 0.15 }))).toContain(
      'opening_slide_depth_mismatch',
    );
    expect(codes(withOpening(POCKET, { slideDepth: 0.1 }))).toContain(
      'opening_slide_depth_mismatch',
    );
    expect(codes(withOpening(CANARY, { slideDepth: undefined }))).toContain(
      'opening_sliding_incomplete',
    );
    // the barn: outer must overhang the hole (width 0.08-0.14, height 0.05-0.20)
    expect(codes(withOpening(CANARY, { nominal: { width: 1, height: 2.1 } }))).toContain(
      'opening_nominal_invalid',
    );
    expect(codes(withOpening(CANARY, { nominal: { width: 0.9, height: 2.2 } }))).toContain(
      'opening_nominal_invalid',
    );
    expect(codes(withOpening(CANARY, { nominal: { width: 0.7, height: 2.1 } }))).toContain(
      'opening_nominal_invalid',
    );
    // the pocket door must stay inside the wall (|z| <= 0.04), the surface leaf inside the +0.175 reach
    expect(codes(withBounds(POCKET, (_, max) => (max[2] = 0.06)))).toContain(
      'opening_pocket_z_extent',
    );
    expect(codes(withBounds(CANARY, (_, max) => (max[2] = 0.19)))).toContain('opening_z_extent');
    // the slide depth follows the measured max z: a barn that stood 3 cm deeper no longer matches 0.095
    expect(codes(withBounds(CANARY, (_, max) => (max[2] = 0.175)))).toContain(
      'opening_slide_depth_mismatch',
    );
    // a sliding window is out of scope
    const win = withOpening(CANARY, { type: 'WINDOW', sillHeight: 0.9 });
    expect(codes({ ...win, categorySlug: 'pencere' })).toContain('opening_slide_mode_invalid');
  });
  it('turns the record into the product_opening_specs row with slide_mode, slide_depth and stack_hint (SURFACE clear = the hole)', () => {
    const spec = (id: string) => {
      const r = g1bRecord(id);
      return openingSpecOf({
        categorySlug: r.categorySlug,
        mount: r.mount,
        anchorType: 'WALL',
        opening: r.opening,
      });
    };
    expect(spec(CANARY)).toEqual({
      openingType: 'DOOR',
      operation: 'SLIDING',
      clearWidth: 0.9,
      clearHeight: 2.1,
      sillHeight: 0,
      slideDepth: 0.095,
      stackHint: 'LEFT',
      slideMode: 'SURFACE',
    });
    expect(spec(POCKET)).toMatchObject({ slideMode: 'POCKET', clearWidth: 0.9, slideDepth: 0.01 });
    expect(spec(SURME)).toMatchObject({
      slideMode: 'IN_FRAME',
      clearWidth: 1.8,
      clearHeight: 2.2,
      slideDepth: 0.025,
    });
  });
});

describe('g1a, g2a and g3a stay as frozen beside g1b', () => {
  it('their registry entries, pins and gate behaviour are unchanged', () => {
    expect(OPENING_SETS.g1a.assetIds).toHaveLength(15);
    expect(OPENING_SETS.g2a.assetIds).toHaveLength(33);
    expect(OPENING_SETS.g3a.assetIds).toHaveLength(33);
    for (const set of [OPENING_SETS.g1a, OPENING_SETS.g2a]) {
      for (const e of Object.values(set.fixtureSet)) {
        expect(e.slideMode).toBeUndefined();
        expect(e.slideDepth).toBeUndefined();
        expect(e.stackHint).toBeUndefined();
      }
    }
    expect(OPENING_DELTA_PINS_G2A.fixReceiptsSha256).toBe(
      '7624062512a952f503e480b75615a0aaf16a73cdc810bcff2eba7ca4ef4ab768',
    );
    expect(OPENING_DELTA_PINS_G3A.manifestSha256).toBe(
      'f037b71e3ed46ca9e0447c7c5c3710d14845d7964cfb188fe05d7577610ee7ad',
    );
  });
});
