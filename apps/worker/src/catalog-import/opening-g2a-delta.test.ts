import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { openingSpecOf, stableJson } from '@keyif/catalog-manifest';
import {
  OPENING_DELTA_PINS,
  OPENING_DELTA_PINS_G2A,
  OPENING_DELTA_PINS_G3A,
  OPENING_SET_DEFAULTS_BYTES,
  G2A_ASSET_IDS,
  OPENING_SETS,
  g2aExpectedSourcesBytes,
  loadOpeningDefaults,
  verifyOpeningDelta,
} from '@keyif/catalog-manifest/opening-delta';
import { OPENING_SETS as LOADER_SETS } from '@keyif/catalog-manifest/opening-sets';
import { planSeedImport, SEED_IMPORT_PINS } from '@keyif/catalog-manifest/seed-import';
import { convertOpeningFixtures } from '../catalog/opening-descriptors.js';
import {
  buildOpeningGlb,
  deltaBytes,
  deltaPins,
  openingScenario,
  verifiedOpeningScenario,
  windowParts,
} from '../catalog/testing/opening-fixtures.js';

/** CV2-16g2a: the PVC window and balcony door set (33 products, kind opening) through the same delta verifier, loader and planner as g1a. */
const data = (name: string) =>
  readFileSync(new URL(`../../../../packages/catalog-manifest/data/${name}`, import.meta.url));
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};
// every test builds up to 33 synthetic GLBs and converts them; give them room when the whole package runs in parallel
vi.setConfig({ testTimeout: 60_000 });
const CANARY = 'pencere-vasistas-beyaz-90x120';
/**
 * The loader and the verifier are separate bundles of the registry, so the loader's copy can be switched off alone: the loader then builds frozen data
 * the verifier's own record check must still refuse (and a gate test can reach the gate rules behind the record check).
 */
async function convertWithoutRecordCheck(input: Parameters<typeof convertOpeningFixtures>[0]) {
  const set = LOADER_SETS.g2a as { recordCheck?: unknown };
  const check = set.recordCheck;
  expect(check).toBeTypeOf('function');
  try {
    set.recordCheck = undefined;
    return await convertOpeningFixtures(input);
  } finally {
    set.recordCheck = check;
  }
}
const BALCONY = 'kapi-balkon-antrasit-90x220';

describe('g1a and g3a stay byte-identical beside g2a', () => {
  it('the g1a pins, defaults file and sources file are the frozen values', () => {
    expect(OPENING_DELTA_PINS.defaultsSha256).toBe(
      'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
    );
    expect(sha(data('seed-import-defaults-openings.json'))).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(sha(OPENING_SET_DEFAULTS_BYTES.g1a)).toBe(OPENING_DELTA_PINS.defaultsSha256);
    expect(OPENING_DELTA_PINS.uploadPlanSha256).toBe(
      '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
    );
    expect(OPENING_DELTA_PINS.openingsSourcesSha256).toBe(
      'd76738031fffb232fc933ce0d56ff727245adc9b6b179756bcb6cdb5aec72420',
    );
  });
  it('the g3a pins and overlay are the frozen values', () => {
    expect(OPENING_DELTA_PINS_G3A).toEqual({
      openingsSourcesSha256: '7ea442daacdff5655bcc56052993e06353790c109c1c8d24a9bee75523080dbd',
      defaultsSha256: 'b0ada0d15cfc9410454d9fe5e6bc83c199bd1e364b108a3eaafaacd7868832ec',
      selectionSha256: 'be59eb9c7ae347a7fbf984d348c87604a5f2f925cc699d22c36ca447e285ee9c',
      manifestSha256: 'f037b71e3ed46ca9e0447c7c5c3710d14845d7964cfb188fe05d7577610ee7ad',
      freezeReportSha256: 'bae1260af1f3c41b72597f38b117728553272f566275cc5edb6441da4d74104a',
      fixReceiptsSha256: 'c0ed38195e02d8a2237c9931f79597ea26b186f4b5ab1709d532b1030fb00d4b',
      handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
      uploadPlanSha256: '2a9e09f36289986d535425103b6ca3c6888f8bc81ba29606e2df78d64e4933be',
    });
    expect(sha(data('seed-import-defaults-curtains-g3a.json'))).toBe(
      OPENING_DELTA_PINS_G3A.defaultsSha256,
    );
  });
  it('the shared role table and defaults still hash to their pins', () => {
    expect(sha(data('category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(sha(data('seed-import-defaults.json'))).toBe(SEED_IMPORT_PINS.defaultsSha256);
  });
});

describe('g2a registry and pins', () => {
  it('is an opening set of 33 SIZE products: 33 primary + 33 mobile + 66 images = 132 objects, 12 families', () => {
    const set = OPENING_SETS.g2a;
    expect(set.kind).toBe('opening');
    expect(set.familyAxis).toBe('SIZE');
    expect(set.assetIds).toHaveLength(33);
    expect(set.objectCount).toBe(132);
    expect(set.canaryModelIds).toEqual([CANARY]);
    expect(set.families()).toHaveLength(12);
    expect(set.mobileGlass).toBe('merged');
  });
  it('has every pin filled (freeze commit) and refuses data that is not the frozen set', async () => {
    expect(OPENING_DELTA_PINS_G2A.openingsSourcesSha256).toBe(sha(g2aExpectedSourcesBytes()));
    expect(OPENING_DELTA_PINS_G2A.defaultsSha256).toBe(
      sha(data('seed-import-defaults-openings-g2a.json')),
    );
    expect(OPENING_DELTA_PINS_G2A.defaultsSha256).toBe(OPENING_SETS.g2a.defaultsSha256);
    const { bytes } = await verifiedOpeningScenario({}, 'g2a');
    expect(Object.values(OPENING_DELTA_PINS_G2A).filter((v) => v === null)).toEqual([]);
    expect(code(() => verifyOpeningDelta(bytes, undefined, undefined, { set: 'g2a' }))).toMatch(
      /^input_pin_mismatch:/,
    );
  });
});

describe('g2a verifyOpeningDelta (synthetic receipts and GLBs)', () => {
  it('verifies 33 records, plans 33 CREATE with 132 pinned objects and 12 SIZE families ordered by area', async () => {
    const { delta } = await verifiedOpeningScenario({}, 'g2a');
    expect(delta.verified.selected).toHaveLength(33);
    const plan = planSeedImport({ verified: delta.verified, imageFormats: delta.imageFormats });
    expect(plan.records).toHaveLength(33);
    expect(plan.uploadPlan).toHaveLength(132);
    expect(plan.vendors.map((v) => v.slug)).toEqual(['renoda-studyo']);
    for (const record of plan.records) {
      expect(record.anchorType).toBe('WALL');
      expect(record.fixtureType).toBe('NONE');
      expect(record.price % 50).toBe(0);
    }
    const byId = (id: string) => {
      const s = delta.verified.selected.find((x) => x.record.modelId === id)!;
      return { s, planned: plan.records.find((r) => r.productKey === s.productKey)! };
    };
    // the spec rows (`product_opening_specs`): WINDOW / FIXED | TILT_TURN | DOUBLE_LEAF with the 0.90 sill, DOOR / SINGLE_LEAF with sill 0;
    // clear width and height = the nominal size
    const spec = (id: string) => {
      const { record } = byId(id).s;
      return openingSpecOf({
        categorySlug: record.categorySlug,
        mount: record.mount,
        anchorType: 'WALL',
        opening: record.opening,
      });
    };
    expect(spec(CANARY)).toMatchObject({
      openingType: 'WINDOW',
      operation: 'TILT_TURN',
      clearWidth: 0.9,
      clearHeight: 1.2,
      sillHeight: 0.9,
    });
    expect(spec('pencere-sabit-beyaz-60x120')).toMatchObject({
      openingType: 'WINDOW',
      operation: 'FIXED',
      sillHeight: 0.9,
    });
    expect(spec('pencere-cift-kanat-altin-mese-180x140')).toMatchObject({
      openingType: 'WINDOW',
      operation: 'DOUBLE_LEAF',
      clearWidth: 1.8,
      clearHeight: 1.4,
    });
    expect(spec(BALCONY)).toMatchObject({
      openingType: 'DOOR',
      operation: 'SINGLE_LEAF',
      clearWidth: 0.9,
      clearHeight: 2.2,
      sillHeight: 0,
    });
    for (const s of delta.verified.selected) {
      const { type } = s.record.opening!;
      expect(s.record.categorySlug).toBe(type === 'DOOR' ? 'kapi' : 'pencere');
      expect(s.record.role).toBe('opening');
      expect(s.record.opening!.glazed).toBe(true);
      expect(s.record.opening!.glassMeshes).toEqual(['Glass']);
      // the model keeps its glass and its names; its outer size is the measured bounds: width = nominal, height = nominal + 0.02
      const nominal = s.record.opening!.nominal;
      expect(s.record.dimensions!.width).toBeCloseTo(nominal.width, 6);
      expect(s.record.dimensions!.height).toBeCloseTo(nominal.height + 0.02, 6);
      expect(s.record.dimensions!.depth).toBeCloseTo(0.16, 6);
    }
    expect(delta.families).toHaveLength(12);
    for (const family of delta.families) {
      expect(family.axis).toBe('SIZE');
      expect(family.members.filter((m) => m.isDefault)).toHaveLength(1);
      expect(family.anchorProductKey).toBe(family.members.find((m) => m.isDefault)!.productKey);
    }
    expect(new Set(delta.families.map((f) => f.familyKey)).size).toBe(12);
    const vasistas = delta.families.find((f) =>
      f.members.some((m) => m.modelKey === byId(CANARY).s.modelKey),
    )!;
    expect(vasistas.members.map((m) => m.label)).toEqual([
      '60 × 120 cm',
      '90 × 120 cm',
      '90 × 140 cm',
    ]);
    const prices = Object.fromEntries(
      delta.verified.selected.map((s) => [s.record.modelId, byId(s.record.modelId).planned.price]),
    );
    expect(prices).toEqual(
      loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g2a, G2A_ASSET_IDS, OPENING_SETS.g2a)
        .productPrices,
    );
    expect(prices[CANARY]).toBe(5000);
    expect(prices['pencere-cift-kanat-altin-mese-180x140']).toBe(10550);
    expect(prices['kapi-balkon-altin-mese-90x220']).toBe(11750);
    // the reviewed copy
    expect(byId(CANARY).s.record.nameTr).toBe(
      'PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm',
    );
    expect(byId(BALCONY).s.record.nameTr).toBe('PVC Balkon Kapısı, Antrasit — 90 × 220 cm');
    const door = delta.descriptions[byId(BALCONY).s.modelKey]!;
    expect(door).toContain('Kilitli kol; editörde kanat olarak açılır.');
    expect(door.toLowerCase()).not.toMatch(/vasistas|tilt/);
    const window = delta.descriptions[byId(CANARY).s.modelKey]!;
    expect(window).toContain('İç denizlik dahil');
    expect(window).toContain('açılım yönü sabittir (menteşe solda)');
  });

  it('the mobile GLB carries one Glass primitive and no Spacer; the verifier accepts it in merged mode', async () => {
    const input = await openingScenario({}, 'g2a');
    const out = await convertOpeningFixtures(input);
    const manifest = out.manifest.records;
    for (const record of manifest) {
      expect(record.primary!.primitiveMaterialNames).toContain('Spacer');
      expect(record.primary!.glassPrimitiveCount).toBe(2);
      const mobile = record.mobile as {
        primitiveMaterialNames: string[];
        glassPrimitiveCount: number;
      };
      expect(mobile.primitiveMaterialNames).not.toContain('Spacer');
      expect(mobile.primitiveMaterialNames).toContain('Glass');
      expect(mobile.glassPrimitiveCount).toBe(1);
    }
  });

  it('refuses a mobile GLB that lost its glass (opening_mobile_glass_mismatch in the loader and the verifier)', async () => {
    const input = await openingScenario({}, 'g2a');
    // a frozen mobile derivative (--mobile-dir) with no pane at all
    const mobileGlbs = new Map(
      await Promise.all(
        [...input.glbs.keys()].map(
          async (name) =>
            [
              name,
              await buildOpeningGlb(
                windowParts(name).filter((p) => !p.material.startsWith('Glass')),
              ),
            ] as const,
        ),
      ),
    );
    await expect(convertOpeningFixtures({ ...input, mobileGlbs })).rejects.toThrow(
      'opening_mobile_glass_mismatch',
    );
    // the verifier side: a re-pinned manifest whose mobile facts report no glass
    const { bytes, pins, out } = await verifiedOpeningScenario({}, 'g2a');
    const manifest = JSON.parse(out.files.manifest) as {
      records: { mobile: { glassPrimitiveCount: number } }[];
    }[];
    manifest[0]!.records[0]!.mobile.glassPrimitiveCount = 0;
    const file = Buffer.from(stableJson(manifest));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, manifest: file },
          { ...pins, manifestSha256: sha(file) },
          undefined,
          { set: 'g2a' },
        ),
      ),
    ).toBe('opening_mobile_glass_mismatch');
  });

  it('the gate admits the 70 mm frame with the denizlik at z in [-0.08, +0.08] and refuses a model shifted past the inward limit', async () => {
    const ok = await convertOpeningFixtures(await openingScenario({}, 'g2a'));
    expect(ok.admissible).toBe(true);
    const shifted = await openingScenario(
      { [CANARY]: windowParts(CANARY, { zShift: 0.12 }) },
      'g2a',
    );
    // the record check refuses it first; with that switched off the gate's own z-extent rule still does
    await expect(convertOpeningFixtures(shifted)).rejects.toThrow('opening_dimensions_mismatch');
    const bad = await convertWithoutRecordCheck(shifted);
    expect(bad.admissible).toBe(false);
    const gate = bad.freezeReport.gate as { records: { id: string; reasons: string[] }[] };
    expect(gate.records.find((r) => r.id === `renoda-fixture:${CANARY}`)!.reasons).toEqual(
      expect.arrayContaining(['opening_z_extent']),
    );
  });

  it('refuses a model 6 cm wider than its nominal (the rev 1 denizlik overhang) in the loader and in the verifier (opening_dimensions_mismatch)', async () => {
    const wide = { [CANARY]: windowParts(CANARY, { widthExtra: 0.06 }) };
    // loader: the measured record is refused although the gate itself would admit it (outer - nominal 0.06 is under 0.20)
    await expect(convertOpeningFixtures(await openingScenario(wide, 'g2a'))).rejects.toThrow(
      'opening_dimensions_mismatch',
    );
    // verifier: build the frozen data with the loader's check switched off, then verify it with the check on
    const input = await openingScenario(wide, 'g2a');
    const out = await convertWithoutRecordCheck(input);
    expect(out.admissible).toBe(true); // the gate alone does not see it
    const bytes = deltaBytes(out, input);
    expect(
      code(() =>
        verifyOpeningDelta(bytes, deltaPins(bytes, null, 'g2a'), undefined, {
          freeze: true,
          set: 'g2a',
        }),
      ),
    ).toBe('opening_dimensions_mismatch');
    // g1a and g3a are unaffected: they have no record check
    expect((OPENING_SETS.g1a as { recordCheck?: unknown }).recordCheck).toBeUndefined();
    expect((OPENING_SETS.g3a as { recordCheck?: unknown }).recordCheck).toBeUndefined();
    await expect(convertOpeningFixtures(await openingScenario())).resolves.toMatchObject({
      admissible: true,
    });
  });

  it('refuses the g1a openings file under g2a and a g2a file under g1a or g3a', async () => {
    const g1a = await openingScenario();
    await expect(convertOpeningFixtures({ ...g1a, set: 'g2a' })).rejects.toThrow(
      'opening_sources_pin_mismatch',
    );
    const g2a = await openingScenario({}, 'g2a');
    for (const set of ['g1a', 'g3a'] as const)
      await expect(convertOpeningFixtures({ ...g2a, set })).rejects.toThrow(
        'opening_sources_pin_mismatch',
      );
  });

  it('refuses a changed input byte for every pinned file and sources drift', async () => {
    const { bytes, pins } = await verifiedOpeningScenario({}, 'g2a');
    const tamper = (b: Uint8Array) => Buffer.concat([Buffer.from(b), Buffer.from('\n')]);
    for (const [key, name] of [
      ['manifest', 'manifest'],
      ['selection', 'selection'],
      ['freezeReport', 'freeze_report'],
      ['openingsSources', 'openings_sources'],
      ['fixReceipts', 'fix_receipts'],
    ] as const)
      expect(
        code(() =>
          verifyOpeningDelta({ ...bytes, [key]: tamper(bytes[key]) }, pins, undefined, {
            set: 'g2a',
          }),
        ),
      ).toBe(`input_pin_mismatch:${name}`);
    const rows = JSON.parse(Buffer.from(bytes.openingsSources).toString('utf8')) as Record<
      string,
      unknown
    >[];
    const reformatted = Buffer.from(JSON.stringify(rows, null, 4));
    expect(
      code(() =>
        verifyOpeningDelta(
          { ...bytes, openingsSources: reformatted },
          { ...pins, openingsSourcesSha256: sha(reformatted) },
          undefined,
          { set: 'g2a' },
        ),
      ),
    ).toBe('opening_sources_drift');
  });

  it('validates the g2a price overlay per leaf band and by area', () => {
    const base = JSON.parse(OPENING_SET_DEFAULTS_BYTES.g2a) as {
      productPrices: Record<string, number>;
    };
    const run = (mutate: (d: typeof base) => void) => {
      const copy = structuredClone(base);
      mutate(copy);
      return code(() => loadOpeningDefaults(JSON.stringify(copy), G2A_ASSET_IDS, OPENING_SETS.g2a));
    };
    expect(run(() => undefined)).toBeNull();
    expect(run((d) => delete d.productPrices[CANARY])).toBe('opening_price_missing');
    expect(run((d) => (d.productPrices.extra = 5000))).toBe('opening_price_unknown');
    expect(run((d) => (d.productPrices[CANARY] = 5025))).toBe('opening_price_invalid');
    expect(run((d) => (d.productPrices['pencere-sabit-beyaz-60x120'] = 2950))).toBe(
      'opening_price_invalid',
    );
    expect(run((d) => (d.productPrices['kapi-balkon-beyaz-80x220'] = 12050))).toBe(
      'opening_price_invalid',
    );
    expect(run((d) => (d.productPrices['pencere-vasistas-beyaz-90x140'] = 5000))).toBe(
      'opening_price_not_increasing',
    );
    // the g1a overlay carries no g2a price, and a g3a (perde) overlay is the wrong leaf set
    expect(
      code(() =>
        loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g3a, G2A_ASSET_IDS, OPENING_SETS.g2a),
      ),
    ).toBe('opening_defaults_invalid');
    expect(
      code(() =>
        loadOpeningDefaults(OPENING_SET_DEFAULTS_BYTES.g1a, G2A_ASSET_IDS, OPENING_SETS.g2a),
      ),
    ).toBe('opening_price_missing');
  });
});
