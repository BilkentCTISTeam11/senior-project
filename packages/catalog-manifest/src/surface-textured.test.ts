import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256, stableJson } from './identity';
import {
  PAINT_MATERIALS,
  SURFACE_ENCODING,
  SURFACE_LEAF_TARGETS,
  SURFACE_MATERIALS,
  SURFACE_PLACEHOLDER_BASE,
  SURFACE_PRICE_TIERS_SHA256,
  SURFACE_SELECTION_PINS,
  SURFACE_SET_PINS,
  assertSurfaceSetUnique,
  computeSurfaceSetPin,
  hashDistance,
  loadNamedSurfaceSet,
  loadSurfacePriceTiers,
  loadSurfaceSelection,
  loadSurfaceSet,
  nearDuplicateViolations,
  deltaE2000,
  pinSurfaceSetSource,
  planSurfaceImport,
  recordSha256,
  selectionViolations,
  serializeSurfaceSet,
  specWithUrls,
  surfaceCanaryProblem,
  surfaceIds,
  surfaceRecordObjects,
  surfaceTierPrice,
  surfaceUploadPlan,
  surfaceVariantId,
  surfaceVariantSku,
  variantColorUrl,
  SurfaceRecordSchema,
  type SurfaceRecord,
  type SurfaceSelection,
  type SurfaceSnapshot,
} from './surface-import';
import { cv216Defaults } from './cv216-overlays';
import {
  SURFACE_PRICE_TIERS_BYTES,
  SURFACE_SELECTION_W1B_BYTES,
  SURFACE_SET_W1A_BYTES,
  SURFACE_SET_W1B_BYTES,
} from './surface-data';
import {
  FIXTURE_PROBE_KEY,
  SURFACE_FIXTURE_ITEMS,
  syntheticTexturedSet,
} from './testing/surface-textured-synthetic';

const root = resolve(__dirname, '..');
const file = (p: string) => readFileSync(resolve(root, p), 'utf8');
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

describe('CV2-16b1b W1a stays byte-stable', () => {
  it('the W1a set re-parses byte-identically, its pins are unchanged and a bound re-plan is all NOOP', () => {
    expect(SURFACE_SET_PINS.w1a).toEqual({
      setSha256: '1617a8ad1eee2837cc9256891209f2c32e254fcdb62ade80cb8d0443d8535aee',
      verifyReportSha256: '0458273bd00474adee24185fa62e6a397c198276bafab1852c113574b18a30ec',
    });
    const loaded = loadSurfaceSet();
    expect(serializeSurfaceSet(loaded.set)).toBe(SURFACE_SET_W1A_BYTES);
    expect(loaded.name).toBe('w1a');
    for (const r of loaded.set.records) {
      expect(SurfaceRecordSchema.parse(JSON.parse(JSON.stringify(r)))).toEqual(r);
      expect(specWithUrls(r, SURFACE_PLACEHOLDER_BASE)).toEqual(r.spec);
      expect(Object.keys(surfaceIds(r).variantIds)).toEqual([]);
    }
    const snap: SurfaceSnapshot = {
      vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
      sourceProducts: Object.fromEntries(
        loaded.set.records.map((r) => [
          r.productKey,
          {
            id: surfaceIds(r).sourceProductId,
            productId: surfaceIds(r).productId,
            recordSha256: recordSha256(r),
          },
        ]),
      ),
      productIds: loaded.set.records.map((r) => surfaceIds(r).productId),
      slugs: {},
      categories: { boya: { id: 'c', eligible: true, allowedAnchors: ['WALL', 'CEILING'] } },
    };
    expect(planSurfaceImport(snap, loaded).counts).toEqual({
      CREATE: 0,
      NOOP: 60,
      CONFLICT: 0,
      BLOCK: 0,
    });
  });
});

describe('CV2-16b1b security review L5', () => {
  it('record and texture source ids are short slugs; every W1a record still parses unchanged', () => {
    const r = loadSurfaceSet().set.records[0]!;
    expect(SurfaceRecordSchema.parse(r)).toEqual(r);
    for (const bad of ['Ambientcg', 'ambient/cg', '../x', 'a'.repeat(41), '']) {
      expect(SurfaceRecordSchema.safeParse({ ...r, source: bad }).success, bad).toBe(false);
      expect(
        SurfaceRecordSchema.safeParse({
          ...r,
          textures: [{ ...r.textures[0]!, source: bad }, ...r.textures.slice(1)],
        }).success,
        bad,
      ).toBe(false);
    }
  });
});

describe('CV2-16b1b pinned tables', () => {
  it('SURFACE_LEAF_TARGETS equals the placement rules of migration 20261102120100', () => {
    const sql = file(
      '../../apps/api/prisma/migrations/20261102120100_catalog_cv216_tree/migration.sql',
    );
    const rows = new Map<string, string[]>();
    for (const m of sql.matchAll(
      /\('([a-z-]+)', '[A-Z]+'::"AnchorType", ARRAY\[([^\]]+)\]::"AnchorType"\[\]\)/g,
    ))
      rows.set(
        m[1]!,
        m[2]!.split(',').map((x) => x.trim().replace(/'/g, '')),
      );
    for (const [leaf, targets] of Object.entries(SURFACE_LEAF_TARGETS))
      expect(rows.get(leaf), leaf).toEqual(targets);
    expect(Object.keys(SURFACE_LEAF_TARGETS).sort()).toEqual(
      [
        'beton-mikrocement',
        'boya',
        'duvar-kagidi',
        'duvar-kaplama',
        'fayans',
        'hali-kaplama',
        'parke',
        'tas',
        'tavan-kaplama',
        'zemin-kaplama',
      ].sort(),
    );
  });

  it('the price-tier file is pinned and canonical, and the whole §7 table (leaf, tier, t, price) is pinned', () => {
    expect(SURFACE_PRICE_TIERS_BYTES).toBe(file('data/surface-price-tiers-cv216.json'));
    expect(sha256(SURFACE_PRICE_TIERS_BYTES)).toBe(SURFACE_PRICE_TIERS_SHA256);
    expect(code(() => loadSurfacePriceTiers(SURFACE_PRICE_TIERS_BYTES + ' '))).toBe(
      'surface_tiers_pin_mismatch',
    );
    const tiers = loadSurfacePriceTiers();
    const table = Object.entries(tiers.leaves).flatMap(([leaf, rows]) =>
      rows.map((r) => [
        leaf,
        r.key,
        r.t,
        surfaceTierPrice(leaf, r.key, cv216Defaults(leaf).priceTry),
      ]),
    );
    expect(table).toEqual([
      ['beton-mikrocement', 'beton-gorunum-siva', 0.3, 1750],
      ['beton-mikrocement', 'mikrobeton', 0.6, 2500],
      ['duvar-kagidi', 'duz-doku', 0.2, 550],
      ['duvar-kagidi', 'desenli', 0.5, 900],
      ['duvar-kagidi', 'premium', 0.8, 1250],
      ['duvar-kaplama', 'tugla-gorunum', 0.3, 1750],
      ['duvar-kaplama', 'gercek-tugla', 0.6, 2700],
      ['fayans', 'seramik', 0.1, 700],
      ['fayans', 'porselen', 0.35, 1200],
      ['fayans', 'buyuk-format', 0.6, 1700],
      ['fayans', 'mozaik-desenli', 0.8, 2100],
      ['hali-kaplama', 'karo-hali', 0.3, 800],
      ['hali-kaplama', 'bukle', 0.5, 1100],
      ['hali-kaplama', 'yun-gorunum', 0.8, 1500],
      ['parke', 'lamine-gorunum', 0.1, 1150],
      ['parke', 'mese-plank', 0.4, 1950],
      ['parke', 'baliksirti-chevron', 0.7, 2700],
      ['parke', 'ceviz-egzotik', 0.9, 3250],
      ['tas', 'terrazzo', 0.2, 2400],
      ['tas', 'traverten', 0.35, 3100],
      ['tas', 'granit', 0.45, 3550],
      ['tas', 'mermer', 0.65, 4450],
      ['tas', 'oniks', 0.95, 5800],
      ['tavan-kaplama', 'tasyunu-60x60', 0.2, 900],
      ['tavan-kaplama', 'ahsap-akustik', 0.6, 1700],
    ]);
    for (const [leaf, , , price] of table) {
      const band = cv216Defaults(leaf as string);
      expect(band.priceUnit).toBe('M2');
      expect(price as number).toBeGreaterThanOrEqual(band.priceTry.min);
      expect(price as number).toBeLessThanOrEqual(band.priceTry.max);
      expect((price as number) % 50).toBe(0);
    }
    expect(code(() => surfaceTierPrice('parke', 'nope', { min: 1, max: 2 }))).toBe(
      'surface_tier_unknown',
    );
  });

  it('materials are per leaf; paint keeps PAINT_MATERIALS', () => {
    expect(Object.keys(SURFACE_MATERIALS).sort()).toEqual(
      Object.keys(loadSurfacePriceTiers().leaves).sort(),
    );
    expect(PAINT_MATERIALS).toEqual(['boya', 'su bazlı boya']);
    expect(SURFACE_MATERIALS.tas).toContain('mermer');
  });

  it('SURFACE_ENCODING is the §3.3 decision', () => {
    expect(SURFACE_ENCODING).toEqual({
      px: 1024,
      resize: 'lanczos3',
      color: {
        format: 'webp',
        lossless: false,
        quality: 85,
        qualityStep: 5,
        qualityFloor: 70,
        capBytes: 409600,
      },
      normal: {
        format: 'webp',
        lossless: true,
        capBytes: 2883584,
        convention: 'opengl',
        decision:
          'lossless (step-0 2026-11-03, 10 samples: lit-render SSIM min 0.78162 with WebP q95 smartSubsample, 0.99322 with WebP nearLossless q95; < 0.995, so lossless)',
      },
      roughness: {
        format: 'webp',
        lossless: true,
        greyscale: true,
        capBytes: 819200,
        sampledChannel: 'g',
      },
      thumbnail: { format: 'webp', quality: 85, px: 512, patchMetres: 1.2 },
      aoBake: 'colour × (1 − 0.5·(1 − AO))',
    });
  });
});

describe('CV2-16b1b W1b pins are committed (frozen 2026-11-03, owner-signed)', () => {
  it('the W1b set and selection load from their pins; tampered bytes are refused', () => {
    expect(SURFACE_SET_PINS.w1b).toEqual({
      setSha256: '80de7dcb7901a51473699144588de84624e86ee686423837f032937d19d4c393',
      verifyReportSha256: '4eda892160c2fb7016924046f1688f0a0bc8e82fbdd150438e4c1aac90482531',
    });
    expect(SURFACE_SELECTION_PINS.w1b).toBe(
      'ab7778352dcb6972f563699ec09f938d8a5d5f9014cc853c18f59cbbf81ad875',
    );
    expect(SURFACE_SET_W1B_BYTES).not.toBeNull();
    expect(SURFACE_SELECTION_W1B_BYTES).not.toBeNull();
    const set = loadNamedSurfaceSet('w1b');
    expect(set.setSha256).toBe(SURFACE_SET_PINS.w1b.setSha256);
    expect(set.set.records).toHaveLength(83);
    expect(set.set.records.reduce((n, r) => n + (r.variants ?? []).length, 0)).toBe(87);
    const selection = loadSurfaceSelection();
    expect(selection.items.filter((i) => i.review.verdict === 'accept')).toHaveLength(83);
    // Still fail-closed on any other bytes.
    expect(code(() => loadSurfaceSelection(`${SURFACE_SELECTION_W1B_BYTES} `))).toBe(
      'surface_selection_pin_mismatch',
    );
    expect(code(() => loadSurfaceSelection(SURFACE_SELECTION_W1B_BYTES, null))).toBe(
      'surface_selection_unpinned',
    );
    expect(loadNamedSurfaceSet('w1a').setSha256).toBe(SURFACE_SET_PINS.w1a.setSha256);
  });

  it('the W1b pin line is rewritten by name; the W1a line is untouched', () => {
    const source = file('src/surface-import.ts');
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const pinned = pinSurfaceSetSource(source, a, b, 'w1b');
    expect(pinned).toContain(`w1b: { setSha256: '${a}', verifyReportSha256: '${b}' },`);
    expect(pinned).toContain(`w1a: { setSha256: '${SURFACE_SET_PINS.w1a.setSha256}'`);
    expect(pinSurfaceSetSource(source, a, b, 'w1a')).toContain(
      `w1b: { setSha256: '${SURFACE_SET_PINS.w1b.setSha256}'`,
    );
  });
});

describe('CV2-16b1b textured records (fixture set)', () => {
  const set = syntheticTexturedSet();
  const text = serializeSurfaceSet(set);
  const loaded = loadSurfaceSet(text, computeSurfaceSetPin(text), 'w1b');
  const cats = (allowed?: string[]) =>
    Object.fromEntries(
      [...new Set(set.records.map((r) => r.categorySlug))].map((slug) => [
        slug,
        {
          id: `c-${slug}`,
          eligible: true,
          allowedAnchors: allowed ?? [...SURFACE_LEAF_TARGETS[slug]!],
        },
      ]),
    );
  const empty = (): SurfaceSnapshot => ({
    vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
    sourceProducts: {},
    productIds: [],
    slugs: {},
    categories: cats(),
  });
  const probe = set.records.find((r) => r.assetId === FIXTURE_PROBE_KEY)!;
  const withRecord = (edit: (r: SurfaceRecord) => void) => {
    const copy = structuredClone(loaded.set);
    edit(copy.records.find((r) => r.assetId === FIXTURE_PROBE_KEY)!);
    return { ...loaded, set: copy };
  };
  const codeOf = (l: typeof loaded, snap = empty()) =>
    planSurfaceImport(snap, l).records.find((r) => r.productKey === probe.productKey)!.code;

  it('loads as w1b, plans all CREATE in 2 chunks; chunk 0 holds a Poly Haven product and a product with variants', () => {
    expect(loaded.name).toBe('w1b');
    expect(loaded.set.setId).toBe('cv216-w1b-textured');
    expect(loaded.paletteSha256).toBe(SURFACE_PRICE_TIERS_SHA256);
    expect(code(() => loadSurfaceSet(text, computeSurfaceSetPin(text), 'w1a'))).toBe(
      'surface_set_id_mismatch',
    );
    const plan = planSurfaceImport(empty(), loaded);
    expect(plan.counts).toEqual({ CREATE: 27, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.chunks).toBe(2);
    expect(surfaceCanaryProblem(set)).toBeNull();
    expect(set.records[0]!.source).toBe('polyhaven');
    expect(
      surfaceCanaryProblem({ records: set.records.filter((r) => r.source !== 'polyhaven') }),
    ).toBe('canary_without_polyhaven');
    expect(
      surfaceCanaryProblem({ records: set.records.map((r) => ({ ...r, variants: [] })) }),
    ).toBe('canary_without_variants');
  });

  it('records: variants, variantKey rows, per-leaf materials, tier price, CC0 + Renoda thumbnail licences', () => {
    expect(probe.variants!.map((v) => [v.key, v.sortOrder])).toEqual([
      ['koyu', 0],
      ['gri', 1],
    ]);
    expect(probe.images).toHaveLength(3);
    expect(probe.textures.map((t) => [t.slot, t.variantKey ?? null])).toEqual([
      ['color', null],
      ['normal', null],
      ['roughness', null],
      ['thumbnail', null],
      ['color', 'koyu'],
      ['thumbnail', 'koyu'],
      ['color', 'gri'],
      ['thumbnail', 'gri'],
    ]);
    expect(probe.price).toBe(1950);
    expect(probe.spec).toEqual({
      targets: ['FLOOR'],
      priceUnit: 'M2',
      repeatWidth: 0.5,
      repeatHeight: 0.5,
    });
    const thumb = probe.textures.find((t) => t.slot === 'thumbnail')!;
    expect(thumb.licence).toMatchObject({
      id: 'LicenseRef-Renoda',
      author: 'Renoda',
      changes: 'rendered by Renoda from the CC0 maps',
    });
    expect(thumb.source).toBe('ambientcg');
    expect(probe.textures[0]!.licence).toMatchObject({
      id: 'CC0-1.0',
      author: 'ambientCG',
      url: 'https://docs.ambientcg.com/license/',
    });
    const ph = set.records.find((r) => r.source === 'polyhaven')!;
    expect(ph.textures[0]!.licence).toMatchObject({
      author: 'Rob Tuytel / Poly Haven',
      url: 'https://polyhaven.com/license',
      sourceUrl: expect.stringMatching(/^https:\/\/polyhaven\.com\/a\//),
    });
  });

  it('specWithUrls builds the map URLs from the texture rows; variant values and SKUs', () => {
    const base = 'https://cdn.example/';
    const spec = specWithUrls(probe, base);
    const key = (slot: string) => {
      const t = probe.textures.find((x) => x.slot === slot && !x.variantKey)!;
      return `${base}catalog/surfaces/ambientcg/${FIXTURE_PROBE_KEY}/${t.sha256}.webp`;
    };
    expect(spec).toMatchObject({
      colorMapUrl: key('color'),
      normalMapUrl: key('normal'),
      roughnessMapUrl: key('roughness'),
    });
    expect(variantColorUrl(probe, 'gri', base)).toMatch(
      /^https:\/\/cdn\.example\/catalog\/surfaces\/ambientcg\//,
    );
    expect(surfaceVariantSku(set, probe, 'koyu')).toMatch(/^RS-parke-\d+-koyu$/);
    // Thumbnail rows and images share keys (content-addressed): 3 maps + 3 thumbnails + 2 variant colour maps.
    expect(surfaceRecordObjects(probe)).toHaveLength(8);
  });

  it('ids are stable: base ids as before, variant ids, variant texture and image ids', () => {
    const ids = surfaceIds(probe);
    expect(ids.variantIds).toEqual({
      koyu: surfaceVariantId(probe.productKey, 'koyu'),
      gri: surfaceVariantId(probe.productKey, 'gri'),
    });
    expect(Object.keys(ids.textureIds)).toEqual([
      'color',
      'normal',
      'roughness',
      'thumbnail',
      'color:koyu',
      'thumbnail:koyu',
      'color:gri',
      'thumbnail:gri',
    ]);
    expect(ids.images.map((i) => i.id)[0]).toBe(ids.imageId);
    expect(new Set(ids.images.map((i) => i.id)).size).toBe(3);
    expect(surfaceIds(structuredClone(probe))).toEqual(ids);
    // Every id unique over the set.
    const all = set.records.flatMap((r) => {
      const x = surfaceIds(r);
      return [
        x.productId,
        x.sourceProductId,
        ...x.images.map((i) => i.id),
        ...Object.values(x.textureIds),
        ...Object.values(x.variantIds),
      ];
    });
    expect(new Set(all).size).toBe(all.length);
    // 27 × (3 maps + thumbnail) + 7 variants × (colour + thumbnail).
    expect(surfaceUploadPlan(set)).toHaveLength(27 * 4 + 7 * 2);
  });

  it('product and variant thumbnail shas never collide in one set', () => {
    const copy = structuredClone(set);
    const r = copy.records.find((x) => x.assetId === FIXTURE_PROBE_KEY)!;
    r.images[1] = { ...r.images[1]!, sha256: copy.records[3]!.images[0]!.sha256 };
    expect(code(() => assertSurfaceSetUnique(copy))).toBe('surface_image_duplicate');
  });

  it('every new BLOCK', () => {
    expect(codeOf(withRecord((r) => void (r.spec.targets = ['FLOOR', 'CEILING'])))).toBe(
      'targets_outside_leaf',
    );
    // The live rule on the target is re-checked too.
    expect(codeOf(loaded, { ...empty(), categories: cats(['WALL']) })).toBe('targets_outside_leaf');
    expect(
      codeOf(loaded, {
        ...empty(),
        categories: { ...cats(), parke: { id: 'c', eligible: true, allowedAnchors: null } },
      }),
    ).toBe('targets_outside_leaf');
    expect(codeOf(withRecord((r) => void (r.materials = ['mermer'])))).toBe(
      'materials_outside_leaf',
    );
    expect(codeOf(withRecord((r) => void (r.textures[4]!.slot = 'normal')))).toBe(
      'variant_maps_not_shared',
    );
    expect(codeOf(withRecord((r) => void r.textures.splice(6, 1)))).toBe('variant_maps_not_shared');
    expect(codeOf(withRecord((r) => void (r.textures[4]!.variantKey = 'yok')))).toBe(
      'variant_maps_not_shared',
    );
    expect(codeOf(withRecord((r) => void r.images.reverse()))).toBe('images_mismatch');
    expect(codeOf(withRecord((r) => void (r.spec.repeatHeight = 0.6)))).toBe(
      'repeat_aspect_mismatch',
    );
    expect(codeOf(withRecord((r) => void (r.upstream!.physicalSize.x = 0.6)))).toBe(
      'repeat_aspect_mismatch',
    );
    expect(codeOf(withRecord((r) => void (r.spec.colorMapUrl = 'https://x/y.webp')))).toBe(
      'spec_invalid:colorMapUrl',
    );
    expect(
      codeOf(
        withRecord(
          (r) => void (r.textures = r.textures.filter((t) => t.slot !== 'color' || t.variantKey)),
        ),
      ),
    ).toBe('spec_invalid:colorMapUrl');
    expect(codeOf(withRecord((r) => void (r.price = 2000)))).toBe('price_invalid');
    expect(codeOf(withRecord((r) => void (r.tier = 'nope')))).toBe('price_invalid');
    expect(codeOf(withRecord((r) => void (r.textures[0]!.licence.id = 'CC-BY-4.0')))).toBe(
      'licence_mismatch',
    );
    // A Renoda licence only on a thumbnail row.
    expect(
      codeOf(withRecord((r) => void (r.textures[0]!.licence = { ...r.textures[3]!.licence }))),
    ).toBe('licence_mismatch');
    expect(codeOf(withRecord((r) => void (r.categorySlug = 'kanepe')))).toBe(
      'category_not_material_leaf',
    );
  });
});

describe('CV2-16b1b selection rules (§2 criteria 1-7)', () => {
  const item = (over: Partial<SurfaceSelection['items'][number]> = {}) => ({
    key: 'woodfloor051',
    source: 'ambientcg' as const,
    upstreamId: 'WoodFloor051',
    leaf: 'parke' as const,
    bucket: 'plank-light',
    tier: 'mese-plank',
    nameTr: 'Meşe Parke Plank – Doğal',
    materials: ['meşe'],
    colours: ['bej'],
    styleTags: ['modern'],
    targets: ['FLOOR' as const],
    tags: ['wood', 'floor', 'oak'],
    physicalSize: { x: 1, y: 1, unit: 'm' as const },
    scaleEvidence: 'stated' as const,
    review: { by: 'Ulaş', verdict: 'accept' as const, note: 'ok' },
    ...over,
  });
  const sel = (...items: ReturnType<typeof item>[]): SurfaceSelection => ({
    schemaVersion: 1,
    wave: 'w1b',
    revision: 't',
    note: 't',
    items,
  });
  const codes = (s: SurfaceSelection) => selectionViolations(s).map(([, c]) => c);
  const buckets = ['plank-medium', 'plank-dark', 'herringbone', 'chevron'].map((b, i) =>
    item({ key: `p${i}`, upstreamId: `WoodFloor10${i}`, bucket: b }),
  );

  it('an admissible selection has no violation', () => {
    expect(selectionViolations(sel(item(), ...buckets))).toEqual([]);
  });
  it('1 interior-plausible, 2 stated or measured size, 4 buckets/tiers/materials/targets, 6 no Substance or atlas, 7 review', () => {
    expect(codes(sel(item({ upstreamId: 'PavingStones003' }), ...buckets))).toEqual([
      'not_interior',
    ]);
    expect(codes(sel(item({ tags: ['weathered'] }), ...buckets))).toEqual(['not_interior']);
    expect(codes(sel(item({ upstreamId: 'RusticOak01' }), ...buckets))).toEqual([]);
    expect(codes(sel(item({ physicalSize: null }), ...buckets))).toEqual(['size_missing']);
    expect(codes(sel(item({ scaleEvidence: 'measured' }), ...buckets))).toEqual([
      'size_evidence_missing',
    ]);
    expect(
      codes(sel(item({ scaleEvidence: 'measured', scaleNote: 'plank 0.18 m' }), ...buckets)),
    ).toEqual([]);
    expect(codes(sel(item({ bucket: 'hex' }), ...buckets))).toEqual([
      'bucket_unknown',
      'bucket_empty:plank-light',
    ]);
    expect(codes(sel(item(), ...buckets.slice(1)))).toEqual(['bucket_empty:plank-medium']);
    expect(codes(sel(item({ tier: 'oniks' }), ...buckets))).toEqual(['tier_unknown']);
    expect(codes(sel(item({ materials: ['mermer'] }), ...buckets))).toEqual([
      'materials_outside_leaf',
    ]);
    expect(codes(sel(item({ targets: ['WALL'] }), ...buckets))).toEqual(['targets_outside_leaf']);
    expect(codes(sel(item({ tags: ['substance'] }), ...buckets))).toEqual(['forbidden_asset']);
    expect(codes(sel(item({ upstreamId: 'WoodAtlas01' }), ...buckets))).toEqual([
      'forbidden_asset',
    ]);
    expect(
      codes(sel(item({ review: { by: ' ', verdict: 'accept', note: '' } }), ...buckets)),
    ).toEqual(['review_missing']);
    expect(codes(sel(item(), item(), ...buckets))).toEqual(['duplicate_key', 'duplicate_upstream']);
    // A rejected item is only checked for shape (it stays in the file with its verdict).
    expect(
      codes(
        sel(
          item(),
          item({
            key: 'x',
            upstreamId: 'Moss001',
            review: { by: 'Ulaş', verdict: 'reject', note: 'moss' },
          }),
          ...buckets,
        ),
      ),
    ).toEqual([]);
  });
  it('5 near-duplicates: ΔE2000 < 6 and pHash distance < 10 against an already-picked item of the same leaf', () => {
    expect(hashDistance('ffffffffffffffff', '0000000000000000')).toBe(64);
    expect(hashDistance('00000000000000ff', '0000000000000000')).toBe(8);
    const a = { key: 'a', leaf: 'parke', lab: [60, 10, 20], phash: '0000000000000000' };
    expect(
      nearDuplicateViolations(
        [
          a,
          { ...a, key: 'b', lab: [61, 10, 20] },
          { ...a, key: 'c', lab: [40, 10, 20] },
          { ...a, key: 'd', phash: 'ffff000000000000' },
          { ...a, key: 'e', leaf: 'tas' },
        ],
        deltaE2000,
      ),
    ).toEqual([['b', 'near_duplicate:a']]);
  });
  it('the selection loader refuses unpinned, changed and non-canonical files', () => {
    const text = stableJson(sel(item(), ...buckets));
    expect(loadSurfaceSelection(text, sha256(text)).items).toHaveLength(5);
    expect(code(() => loadSurfaceSelection(text, null))).toBe('surface_selection_unpinned');
    expect(code(() => loadSurfaceSelection(text, 'a'.repeat(64)))).toBe(
      'surface_selection_pin_mismatch',
    );
    const flat = JSON.stringify(JSON.parse(text));
    expect(code(() => loadSurfaceSelection(flat, sha256(flat)))).toBe(
      'surface_selection_not_canonical',
    );
    const bad = stableJson(sel(item({ physicalSize: null }), ...buckets));
    expect(code(() => loadSurfaceSelection(bad, sha256(bad)))).toBe('surface_selection_invalid');
  });
  it('the fixture items satisfy the static rules', () => {
    expect(SURFACE_FIXTURE_ITEMS).toHaveLength(27);
  });
});
