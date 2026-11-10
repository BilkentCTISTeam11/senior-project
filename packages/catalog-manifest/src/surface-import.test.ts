import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cv216Defaults, cv216Sources } from './cv216-overlays';
import { sha256, stableJson } from './identity';
import { hasBrandToken } from './names';
import { seedSlug } from './slug';
import {
  PAINT_PALETTE_SHA256,
  SURFACE_CHUNK_RECORDS,
  SURFACE_SET_PINS,
  assertPaletteRules,
  buildPaintSet,
  deltaE2000,
  hexToLab,
  loadPaintPalette,
  loadSurfaceSet,
  paintPrice,
  pinSurfaceSetSource,
  planSurfaceImport,
  recordSha256,
  serializeSurfaceSet,
  serializeVerifyReport,
  surfaceIds,
  surfaceUploadPlan,
  surfaceVendorDefaults,
  surfaceVerifyReport,
  type LoadedSurfaceSet,
  type PaintPalette,
  type SurfaceRecord,
  type SurfaceSnapshot,
} from './surface-import';
import { PAINT_PALETTE_BYTES, SURFACE_SET_W1A_BYTES } from './surface-data';
import { surfaceSpecProblem } from './surface-spec';
import { uuid5 } from './uuid5';

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};

describe('CV2-16b1a paint palette (§7)', () => {
  const palette = loadPaintPalette();
  it('is the committed file, pinned and canonical', () => {
    expect(PAINT_PALETTE_BYTES).toBe(file('data/paint-palette-cv216.json'));
    expect(sha256(PAINT_PALETTE_BYTES)).toBe(PAINT_PALETTE_SHA256);
    expect(code(() => loadPaintPalette(PAINT_PALETTE_BYTES.replace('Kar', 'Kır')))).toBe(
      'palette_pin_mismatch',
    );
    const reformatted = JSON.stringify(JSON.parse(PAINT_PALETTE_BYTES));
    expect(code(() => loadPaintPalette(reformatted, sha256(reformatted)))).toBe(
      'palette_not_canonical',
    );
  });
  it('has 60 colours in the agreed groups, codes RS-001…RS-060, generic names', () => {
    expect(palette.colours).toHaveLength(60);
    expect(palette.colours.map((c) => c.code)).toEqual(
      Array.from({ length: 60 }, (_, i) => `RS-${String(i + 1).padStart(3, '0')}`),
    );
    const families = palette.colours.map((c) => c.family);
    const count = (...f: string[]) => families.filter((x) => f.includes(x)).length;
    // whites/off-whites 10, beige/earth 10, greys 10 (incl. anthracite), blues 8, greens 8, warm 10, deep 4 (black, bordeaux, plum, emerald)
    expect(count('beyaz', 'kırık beyaz', 'krem')).toBe(10);
    expect(count('bej', 'kahverengi')).toBe(10);
    expect(count('gri', 'antrasit')).toBe(10);
    expect(count('mavi', 'lacivert')).toBe(8);
    expect(count('sarı', 'hardal', 'turuncu', 'kiremit', 'kırmızı', 'pembe')).toBe(9);
    expect(count('siyah', 'bordo')).toBe(2);
    for (const c of palette.colours) {
      expect(hasBrandToken(c.nameTr), c.key).toBe(false);
      expect(c.styleTags.length).toBeLessThanOrEqual(3);
    }
    expect(palette.codeNote).toBe(
      "RS-NNN are Renoda Stüdyo palette numbers, not a manufacturer's colour code",
    );
  });
  it('keeps every pair at least ΔE2000 4 apart', () => {
    const labs = palette.colours.map((c) => hexToLab(c.hex));
    let min = Infinity;
    for (let i = 0; i < labs.length; i++)
      for (let j = i + 1; j < labs.length; j++) min = Math.min(min, deltaE2000(labs[i]!, labs[j]!));
    expect(min).toBeGreaterThanOrEqual(4);
  });
  it('implements CIEDE2000 (Sharma et al. 2005 test pairs)', () => {
    expect(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE2000([50, -1, 2], [50, 0, 0])).toBeCloseTo(2.3669, 4);
    expect(deltaE2000([60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387])).toBeCloseTo(
      1.2644,
      4,
    );
    expect(deltaE2000([2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514])).toBeCloseTo(0.9082, 4);
  });
  it('refuses duplicates, a near colour, a brand name and a wrong code order', () => {
    const base = structuredClone(palette);
    const mutate = (edit: (p: PaintPalette) => void) => {
      const p = structuredClone(base);
      edit(p);
      return code(() => assertPaletteRules(p));
    };
    expect(mutate((p) => (p.colours[1]!.hex = p.colours[0]!.hex))).toBe('palette_duplicate_hex');
    expect(mutate((p) => (p.colours[1]!.key = p.colours[0]!.key))).toBe('palette_duplicate_key');
    expect(mutate((p) => (p.colours[1]!.hex = '#f6f6f3'))).toBe('palette_delta_e');
    expect(mutate((p) => (p.colours[3]!.nameTr = 'Jotun Beyaz'))).toBe('palette_brand_name');
    expect(mutate((p) => (p.colours[3]!.nameTr = 'Beyaz RAL 9010'))).toBe('palette_brand_name');
    expect(mutate((p) => (p.colours[3]!.code = 'RS-099'))).toBe('palette_code_order');
  });
  it('prices by lightness in the boya LITRE band, multiples of 50', () => {
    const band = cv216Defaults('boya');
    expect(band).toMatchObject({ priceUnit: 'LITRE', priceTry: { min: 250, max: 550 } });
    expect(paintPrice('#ffffff', band.priceTry)).toBe(250);
    expect(paintPrice('#000000', band.priceTry)).toBe(550);
    // L* of #777777 is 50.0 → 250 + 300·0.5 = 400.
    expect(paintPrice('#777777', band.priceTry)).toBe(400);
    for (const c of palette.colours) {
      const price = paintPrice(c.hex, band.priceTry);
      expect(price % 50).toBe(0);
      expect(price).toBeGreaterThanOrEqual(250);
      expect(price).toBeLessThanOrEqual(550);
    }
  });
});

describe('CV2-16b1a frozen surface set (§4)', () => {
  const loaded = loadSurfaceSet();
  const palette = loadPaintPalette();
  it('is the committed, pinned file and its verify report is pinned too', () => {
    expect(SURFACE_SET_W1A_BYTES).toBe(file('data/surface-set-cv216-w1a.json'));
    expect(sha256(SURFACE_SET_W1A_BYTES!)).toBe(SURFACE_SET_PINS.w1a.setSha256);
    expect(sha256(serializeVerifyReport(surfaceVerifyReport(loaded.set, loaded.setSha256)))).toBe(
      SURFACE_SET_PINS.w1a.verifyReportSha256,
    );
    expect(loaded.set.records).toHaveLength(60);
    expect(loaded.set).toMatchObject({ setId: 'cv216-w1a-paint', vendorSlug: 'renoda-studyo' });
  });
  it('refuses an unpinned, changed or non-canonical set', () => {
    expect(
      code(() =>
        loadSurfaceSet(SURFACE_SET_W1A_BYTES, { setSha256: null, verifyReportSha256: null }),
      ),
    ).toBe('surface_set_unpinned');
    expect(code(() => loadSurfaceSet(null))).toBe('surface_set_unpinned');
    const changed = SURFACE_SET_W1A_BYTES!.replace('"price": 250', '"price": 300');
    expect(code(() => loadSurfaceSet(changed))).toBe('surface_set_pin_mismatch');
    const flat = JSON.stringify(JSON.parse(SURFACE_SET_W1A_BYTES!));
    expect(
      code(() =>
        loadSurfaceSet(flat, {
          setSha256: sha256(flat),
          verifyReportSha256: SURFACE_SET_PINS.w1a.verifyReportSha256,
        }),
      ),
    ).toBe('surface_set_not_canonical');
    expect(
      code(() =>
        loadSurfaceSet(SURFACE_SET_W1A_BYTES, {
          setSha256: SURFACE_SET_PINS.w1a.setSha256,
          verifyReportSha256: 'f'.repeat(64),
        }),
      ),
    ).toBe('surface_verify_report_mismatch');
  });
  it('is exactly the palette rendered into records (only the thumbnail facts come from the renderer)', () => {
    const thumbnails = Object.fromEntries(
      loaded.set.records.map((r) => [
        r.assetId,
        { sha256: r.images[0]!.sha256, bytes: r.images[0]!.bytes },
      ]),
    );
    expect(serializeSurfaceSet(buildPaintSet(palette, thumbnails))).toBe(SURFACE_SET_W1A_BYTES);
  });
  it('holds the §7 record per colour', () => {
    const source = cv216Sources().find((s) => s.id === 'renoda-paint')!;
    for (const [i, r] of loaded.set.records.entries()) {
      const colour = palette.colours[i]!;
      expect(r.productKey).toBe(`renoda-paint:${colour.key}`);
      expect(r.nameTr).toBe(`İç Cephe Boyası – ${colour.nameTr}`);
      expect(r.descriptionTr).toBe(
        'Su bazlı, mat iç cephe boyası. Yaklaşık 10 m²/L, 2 kat. Fiyat tahminidir; kesin fiyat için teklif isteyin. Renk kodu Renoda Stüdyo paletine aittir.',
      );
      expect(r.materials).toEqual(['boya', 'su bazlı boya']);
      expect(r.colours).toEqual([colour.family]);
      expect(r.categorySlug).toBe('boya');
      expect(r.spec).toEqual({
        targets: ['WALL', 'CEILING'],
        priceUnit: 'LITRE',
        repeatWidth: 1,
        repeatHeight: 1,
        paintHex: colour.hex,
        paintCode: colour.code,
        coverageM2PerLitre: 10,
        coats: 2,
      });
      expect(surfaceSpecProblem(r.spec, true)).toBeNull();
      expect(r.price).toBe(paintPrice(colour.hex, { min: 250, max: 550 }));
      expect(r.licence).toEqual({
        id: source.licenceId,
        url: source.termsUrl,
        attribution: source.attribution,
      });
      expect(r.textures.map((t) => [t.slot, t.shared, t.source, t.licence.id])).toEqual([
        ['normal', true, 'ambientcg', 'CC0-1.0'],
        ['roughness', true, 'ambientcg', 'CC0-1.0'],
        ['thumbnail', false, 'renoda-paint', 'LicenseRef-Renoda'],
      ]);
      expect(r.textures[2]!.licence).toMatchObject({
        url: 'https://renoda.app/credits',
        changes: 'rendered from the hex and the shared map',
      });
      expect(r.textures[2]!.sha256).toBe(r.images[0]!.sha256);
    }
  });
  it('derives ids, slugs and keys from fixed names (uuid5, seedSlug, catalog/surfaces/...)', () => {
    const r = loaded.set.records[0]!;
    const ids = surfaceIds(r);
    expect(ids.productId).toBe(uuid5('surface:renoda-paint:kar-beyazi:product'));
    expect(ids.sourceProductId).toBe(uuid5('surface:renoda-paint:kar-beyazi:source'));
    expect(ids.imageId).toBe(uuid5(`surface:renoda-paint:kar-beyazi:image:${r.images[0]!.sha256}`));
    expect(ids.textureIds.thumbnail).toBe(
      uuid5('surface:renoda-paint:kar-beyazi:texture:thumbnail'),
    );
    expect(ids.slug).toBe(seedSlug('İç Cephe Boyası – Kar Beyazı', 'renoda-paint:kar-beyazi'));
    // CV2-17: seedSlug folds the dotless ı (before: `ic-cephe-boyas-kar-beyaz-…`).
    expect(ids.slug).toMatch(/^ic-cephe-boyasi-kar-beyazi-[a-f0-9]{8}$/);
    expect(ids.thumbnailKey).toBe(
      `catalog/surfaces/renoda-paint/kar-beyazi/${r.images[0]!.sha256}.webp`,
    );
    const all = loaded.set.records.map(surfaceIds);
    expect(new Set(all.map((x) => x.productId)).size).toBe(60);
    expect(new Set(all.map((x) => x.slug)).size).toBe(60);
    const objects = surfaceUploadPlan(loaded.set);
    expect(objects).toHaveLength(60);
    expect(objects.every((o) => o.contentType === 'image/webp')).toBe(true);
    expect(objects.reduce((n, o) => n + o.bytes, 0)).toBeLessThan(3 * 1024 * 1024);
  });
  it('rewrites exactly the marked pin line of its own source and refuses a source without it', () => {
    const source = file('src/surface-import.ts');
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const pinned = pinSurfaceSetSource(source, a, b);
    expect(pinned).toContain(`w1a: { setSha256: '${a}', verifyReportSha256: '${b}' },`);
    const diff = pinned.split('\n').filter((line, i) => line !== source.split('\n')[i]);
    expect(diff).toHaveLength(1);
    expect(code(() => pinSurfaceSetSource(source.replace('SURFACE_SET_PIN (', 'X ('), a, b))).toBe(
      'pin_marker_missing',
    );
    expect(code(() => pinSurfaceSetSource(source, 'x', b))).toBe('invalid_pin');
  });
  it('names the renoda-studyo placeholder vendor of the pinned defaults', () => {
    expect(surfaceVendorDefaults()).toEqual({
      slug: 'renoda-studyo',
      name: 'Renoda Stüdyo',
      email: 'renoda-studyo@renoda.invalid',
      description: 'Renoda tarafından üretilen 3D modeller ve stüdyo görselleri.',
    });
  });
});

describe('CV2-16b1a planSurfaceImport (§4)', () => {
  const loaded = loadSurfaceSet();
  const keys = loaded.set.records.map((r) => r.productKey);
  const empty = (): SurfaceSnapshot => ({
    vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
    sourceProducts: {},
    productIds: [],
    slugs: {},
    categories: { boya: { id: 'c-boya', eligible: true, allowedAnchors: ['WALL', 'CEILING'] } },
  });
  const bound = (snap: SurfaceSnapshot, over: Partial<Record<string, string | null>> = {}) => ({
    ...snap,
    sourceProducts: Object.fromEntries(
      loaded.set.records.map((r) => [
        r.productKey,
        {
          id: surfaceIds(r).sourceProductId,
          productId: surfaceIds(r).productId,
          recordSha256: recordSha256(r),
          ...(over as object),
        },
      ]),
    ),
    productIds: loaded.set.records.map((r) => surfaceIds(r).productId),
  });
  const withRecord = (edit: (r: SurfaceRecord) => void): LoadedSurfaceSet => {
    const set = structuredClone(loaded.set);
    edit(set.records[0]!);
    return { ...loaded, set };
  };
  const first = (snap: SurfaceSnapshot, set: LoadedSurfaceSet = loaded) =>
    planSurfaceImport(snap, set).records[0]!;

  it('plans 60 CREATE in 3 chunks of 25, deterministically', () => {
    const plan = planSurfaceImport(empty(), loaded);
    expect(plan.counts).toEqual({ CREATE: 60, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.chunks).toBe(3);
    expect(SURFACE_CHUNK_RECORDS).toBe(25);
    expect(plan.records.map((r) => r.chunk)).toEqual(
      keys.map((_, i) => (i < 25 ? 0 : i < 50 ? 1 : 2)),
    );
    expect(planSurfaceImport(empty(), loaded).planSha256).toBe(plan.planSha256);
    const { planSha256, ...body } = plan;
    expect(planSha256).toBe(sha256(stableJson(body)));
    expect(plan.setSha256).toBe(loaded.setSha256);
  });
  it('NOOP by record_sha256 only: the live product columns are not compared', () => {
    // The snapshot carries no product column at all (a live price edit by the owner cannot reach the planner).
    const plan = planSurfaceImport(bound(empty()), loaded);
    expect(plan.counts).toEqual({ CREATE: 0, NOOP: 60, CONFLICT: 0, BLOCK: 0 });
    // NOOP even if the category later became ineligible or the vendor is no longer bound.
    const hidden = bound({ ...empty(), categories: { boya: { id: 'c', eligible: false, allowedAnchors: ['WALL', 'CEILING'] } } });
    expect(planSurfaceImport(hidden, loaded).counts.NOOP).toBe(60);
  });
  it('CONFLICT: source_revision_changed, binding_inconsistent, id_taken, slug_taken', () => {
    expect(first(bound(empty(), { recordSha256: 'e'.repeat(64) }))).toMatchObject({
      class: 'CONFLICT',
      code: 'source_revision_changed',
    });
    expect(first(bound(empty(), { recordSha256: null }))).toMatchObject({
      code: 'source_revision_changed',
    });
    expect(first(bound(empty(), { productId: 'other' }))).toMatchObject({
      class: 'CONFLICT',
      code: 'binding_inconsistent',
    });
    const r0 = loaded.set.records[0]!;
    expect(first({ ...empty(), productIds: [surfaceIds(r0).productId] })).toMatchObject({
      class: 'CONFLICT',
      code: 'id_taken',
    });
    expect(first({ ...empty(), slugs: { [surfaceIds(r0).slug]: 'someone-else' } })).toMatchObject({
      class: 'CONFLICT',
      code: 'slug_taken',
    });
  });
  it('BLOCK: target rules (vendor_unbound, category_ineligible, missing category)', () => {
    expect(
      first({
        ...empty(),
        vendor: { slug: 'renoda-studyo', state: 'unbound', vendorProfileId: null },
      }),
    ).toMatchObject({
      class: 'BLOCK',
      code: 'vendor_unbound',
    });
    expect(first({ ...empty(), categories: { boya: { id: 'c', eligible: false, allowedAnchors: ['WALL', 'CEILING'] } } })).toMatchObject(
      {
        class: 'BLOCK',
        code: 'category_ineligible',
      },
    );
    expect(first({ ...empty(), categories: {} })).toMatchObject({ code: 'category_ineligible' });
    // An absent vendor is created by the apply (scratch databases), not blocked.
    const absent = planSurfaceImport(
      { ...empty(), vendor: { slug: 'renoda-studyo', state: 'absent', vendorProfileId: null } },
      loaded,
    );
    expect(absent.counts.CREATE).toBe(60);
    expect(absent.planSha256).not.toBe(planSurfaceImport(empty(), loaded).planSha256);
  });
  it('BLOCK: record rules (source, licence, category, spec, price)', () => {
    const block = (edit: (r: SurfaceRecord) => void) => first(empty(), withRecord(edit)).code;
    expect(block((r) => (r.source = 'nvidia-simready'))).toBe('source_not_allowed');
    expect(block((r) => (r.source = 'renoda-blender'))).toBe('source_not_allowed');
    expect(block((r) => (r.productKey = 'renoda-paint:other'))).toBe('source_not_allowed');
    expect(block((r) => (r.licence.id = 'CC-BY-4.0'))).toBe('licence_mismatch');
    expect(block((r) => (r.textures[0]!.licence.id = 'CC-BY-4.0'))).toBe('licence_mismatch');
    expect(block((r) => (r.textures[2]!.licence.url = 'https://example.com/'))).toBe(
      'licence_mismatch',
    );
    expect(block((r) => (r.categorySlug = 'kanepe'))).toBe('category_not_material_leaf');
    expect(block((r) => (r.categorySlug = 'yuzey-malzemeleri'))).toBe('category_not_material_leaf');
    expect(block((r) => delete (r.spec as Record<string, unknown>).paintHex)).toBe(
      'spec_invalid:paintHex',
    );
    expect(
      block((r) => ((r.spec as Record<string, unknown>).colorMapUrl = 'https://x/y.jpg')),
    ).toBe('spec_invalid:colorMapUrl');
    // CV2-18: the importer cannot write a waste override or a pack size, so a record carrying either is refused.
    for (const field of ['wastePct', 'packM2'])
      for (const value of [10, null])
        expect(block((r) => ((r.spec as Record<string, unknown>)[field] = value))).toBe(`spec_unsupported:${field}`);
    expect(block((r) => (r.price = 275))).toBe('price_invalid');
    expect(block((r) => (r.price = 600))).toBe('price_invalid');
    expect(block((r) => (r.price = 200))).toBe('price_invalid');
    expect(block((r) => ((r.spec as Record<string, unknown>).priceUnit = 'M2'))).toBe(
      'spec_invalid:colorMapUrl',
    );
    // A record BLOCK wins over its binding (a changed frozen record is never silently NOOP).
    expect(
      first(
        bound(empty()),
        withRecord((r) => (r.price = 275)),
      ).code,
    ).toBe('price_invalid');
  });
});
