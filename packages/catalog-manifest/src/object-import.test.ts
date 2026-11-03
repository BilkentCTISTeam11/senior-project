import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cv216Defaults, cv216Sources } from './cv216-overlays';
import { sha256, stableJson } from './identity';
import { OBJECT_SET_C1_BYTES } from './object-data';
import {
  DEFAULT_SPOT_ASSET_ID,
  DEFAULT_SPOT_PHOTOMETRY,
  DEFAULT_SPOT_PRODUCT_ID,
  GLOW_FIXTURE_TYPES,
  OBJECT_ORIGIN_RULES,
  OBJECT_SET_PINS,
  ObjectRecordSchema,
  buildObjectSet,
  loadObjectSet,
  loadObjectSetUnpinned,
  objectChunkOf,
  objectReceiptSha256,
  objectReceiptViolation,
  objectSlug,
  staticObjectBlock,
  objectIds,
  objectPrice,
  objectRecordSha256,
  objectRecordViolations,
  objectUploadPlan,
  objectVerifyReport,
  pinObjectSetSource,
  planObjectImport,
  serializeObjectSet,
  type ObjectRecord,
  type ObjectSnapshot,
} from './object-import';
import { seedSlug } from './slug';
import {
  passingMeasured,
  syntheticLoadedObjectSet,
  syntheticObjectRecords,
  syntheticObjectSetBytes,
} from './testing/object-synthetic';
import { uuid5 } from './uuid5';

const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const records = syntheticObjectRecords();
const loaded = syntheticLoadedObjectSet();
const emptySnapshot = (over: Partial<ObjectSnapshot> = {}): ObjectSnapshot => ({
  vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
  sourceProducts: {},
  productIds: [],
  slugs: {},
  categories: { spot: { id: 'c-spot', visible: true } },
  ...over,
});
const resealed = (mutate: (r: ObjectRecord[]) => void) => {
  const copy = structuredClone(records);
  mutate(copy);
  return syntheticLoadedObjectSet(copy);
};

describe('CV2-16c1 object records (§2, §4)', () => {
  it('builds the two spots as SPOT/CEILING/PIECE records of renoda-blender in spot, priced by the band rule', () => {
    expect(records.map((r) => r.productKey)).toEqual([
      'renoda-blender:spot-slim-100',
      'renoda-blender:spot-cyl-90',
    ]);
    const band = cv216Defaults('spot');
    expect(band).toEqual({
      fixtureType: 'SPOT',
      priceUnit: 'PIECE',
      priceTry: { min: 100, max: 800 },
    });
    for (const r of records) {
      expect([r.categorySlug, r.mount, r.anchorType, r.fixtureType]).toEqual([
        'spot',
        'ceiling',
        'CEILING',
        'SPOT',
      ]);
      expect(r.price).toBe(objectPrice(r.productKey, band.priceTry));
      expect(r.price % 50).toBe(0);
      expect(r.price).toBeGreaterThanOrEqual(100);
      expect(r.price).toBeLessThanOrEqual(800);
      expect(r.licence).toEqual({
        id: 'CC0-1.0',
        url: 'https://creativecommons.org/publicdomain/zero/1.0/',
        attribution: 'Renoda — CC0-1.0',
      });
      // §2: listing = dimensions + "tahmini" only; no photometrics.
      expect(r.descriptionTr).toMatch(/Fiyat tahminidir/);
      expect(`${r.nameTr} ${r.descriptionTr}`).not.toMatch(/\blm\b|lümen|\bW\b|\bK\b|CRI/);
    }
  });
  it('has no origin field and refuses one (strict)', () => {
    expect(Object.keys(records[0]!)).not.toContain('origin');
    expect(ObjectRecordSchema.safeParse({ ...records[0], origin: 'bottom-centre' }).success).toBe(
      false,
    );
    expect(ObjectRecordSchema.safeParse({ ...records[0], nameTr: 'x'.repeat(121) }).success).toBe(
      false,
    );
  });
  it('ids are uuid5 of object:<productKey>:…; the default spot id is the 16c2 constant', () => {
    const ids = objectIds(records[0]!);
    expect(ids.productId).toBe(uuid5('object:renoda-blender:spot-slim-100:product'));
    expect(ids.assetId).toBe(uuid5('object:renoda-blender:spot-slim-100:asset'));
    expect(ids.sourceProductId).toBe(uuid5('object:renoda-blender:spot-slim-100:source'));
    expect(ids.modelId).toBe(uuid5('object:renoda-blender:spot-slim-100:model'));
    expect(ids.slug).toBe(objectSlug(records[0]!.nameTr, records[0]!.productKey));
    expect(ids.primaryKey).toBe(
      `catalog/objects/renoda-blender/spot-slim-100/${records[0]!.primary.sha256}.glb`,
    );
    expect(DEFAULT_SPOT_ASSET_ID).toBe('spot-slim-100');
    expect(DEFAULT_SPOT_PRODUCT_ID).toBe(ids.productId);
    expect(DEFAULT_SPOT_PHOTOMETRY).toEqual({ lumen: 1000, colorTemp: 3000 });
  });
  it('folds the dotless ı before seedSlug for object slugs only (Sıva → siva)', () => {
    const name = 'Sıva Üstü İnce LED Spot Ø100';
    expect(objectSlug(name, 'renoda-blender:spot-slim-100')).toMatch(
      /^siva-ustu-ince-led-spot-100-[a-f0-9]{8}$/,
    );
    expect(objectIds(records[0]!).slug).toMatch(/^siva-ustu-ince-led-spot-100-[a-f0-9]{8}$/);
    // seedSlug itself is unchanged (seed and surface slugs keep their bytes).
    expect(seedSlug(name, 'renoda-blender:spot-slim-100')).toMatch(/^s-va-ustu-/);
  });
  it('the source is an enum of OBJECT_SOURCES (S3)', () => {
    expect(
      ObjectRecordSchema.safeParse({
        ...records[0],
        source: 'renoda-paint',
        productKey: 'renoda-paint:spot-slim-100',
      }).success,
    ).toBe(false);
  });
  it('embeds the receipt; its sha and its outputs must agree with the record (S1)', () => {
    const r = records[0]!;
    expect(r.generator.receiptSha256).toBe(objectReceiptSha256(r.generator.receipt));
    expect(r.generator.imageDigest).toBe(r.generator.receipt.imageDigest);
    expect(objectReceiptViolation(r)).toBeNull();
    const tampered = structuredClone(r);
    tampered.generator.receipt.outputs[0]!.sha256 = 'f'.repeat(64);
    expect(objectReceiptViolation(tampered)).toBe('sha');
    tampered.generator.receiptSha256 = objectReceiptSha256(tampered.generator.receipt);
    expect(objectReceiptViolation(tampered)).toBe('outputs');
    expect(code(() => loadObjectSetUnpinned(syntheticObjectSetBytes([tampered])))).toBe(
      'object_receipt_mismatch',
    );
    const digest = structuredClone(r);
    digest.generator.imageDigest = `sha256:${'0'.repeat(64)}`;
    expect(objectReceiptViolation(digest)).toBe('imageDigest');
  });
  it('the upload plan has 4 objects per record, sorted and content-typed', () => {
    const plan = objectUploadPlan(loaded.set);
    expect(plan).toHaveLength(8);
    expect([...plan].map((o) => o.key)).toEqual([...plan.map((o) => o.key)].sort());
    expect(plan.filter((o) => o.contentType === 'model/gltf-binary')).toHaveLength(4);
    expect(plan.filter((o) => o.contentType === 'image/webp')).toHaveLength(4);
  });
});

describe('CV2-16c1 frozen set and pins (§4)', () => {
  it('the c1 pin is a TODO placeholder until the server run: the embedded set is null and loading refuses', () => {
    // TODO(CV2-16c1 §7 step 1): flip this test when `freeze` has written the set and the pin.
    expect(OBJECT_SET_PINS.c1).toEqual({ setSha256: null, verifyReportSha256: null });
    expect(OBJECT_SET_C1_BYTES).toBeNull();
    expect(code(() => loadObjectSet())).toBe('object_set_unpinned');
  });
  it('a pinned set loads; a changed, re-formatted or mis-pinned set is refused', () => {
    const bytes = syntheticObjectSetBytes();
    const pin = { setSha256: loaded.setSha256, verifyReportSha256: loaded.verifyReportSha256 };
    expect(loadObjectSet(bytes, pin).set.records).toHaveLength(2);
    expect(code(() => loadObjectSet(bytes.replace('Ø100', 'Ø101'), pin))).toBe(
      'object_set_pin_mismatch',
    );
    const reformatted = JSON.stringify(JSON.parse(bytes));
    expect(code(() => loadObjectSet(reformatted, { ...pin, setSha256: sha256(reformatted) }))).toBe(
      'object_set_not_canonical',
    );
    expect(code(() => loadObjectSet(bytes, { ...pin, verifyReportSha256: 'f'.repeat(64) }))).toBe(
      'object_verify_report_mismatch',
    );
  });
  it('the verify report carries OBJECT_ORIGIN_RULES and the Glow rule: changing either moves the pin', () => {
    const report = objectVerifyReport(loaded.set, loaded.setSha256);
    expect(report.originRules).toEqual({ 'renoda-blender': { ceiling: 'bottom-centre' } });
    expect(report.glowRule.fixtureTypes).toEqual(GLOW_FIXTURE_TYPES);
    expect(Object.isFrozen(OBJECT_ORIGIN_RULES)).toBe(true);
    const changed = sha256(
      stableJson({ ...report, originRules: { 'renoda-blender': { ceiling: 'back-centre' } } }),
    );
    expect(changed).not.toBe(loaded.verifyReportSha256);
    expect(sha256(stableJson(report))).toBe(loaded.verifyReportSha256);
  });
  it('refuses duplicate keys and a key that is not <source>:<assetId>', () => {
    expect(
      code(() => loadObjectSetUnpinned(syntheticObjectSetBytes([records[0]!, records[0]!]))),
    ).toBe('object_record_duplicate');
    const wrong = { ...records[0]!, productKey: 'renoda-blender:other' };
    expect(code(() => loadObjectSetUnpinned(serializeObjectSet(buildObjectSet([wrong]))))).toBe(
      'object_record_key_invalid',
    );
  });
  it('pinObjectSetSource rewrites exactly the marked line; the real source carries the marker', () => {
    const source = readFileSync(new URL('./object-import.ts', import.meta.url), 'utf8');
    const out = pinObjectSetSource(source, 'a'.repeat(64), 'b'.repeat(64));
    expect(out).toContain(
      `c1: { setSha256: '${'a'.repeat(64)}', verifyReportSha256: '${'b'.repeat(64)}' },`,
    );
    expect(out.split('\n').length).toBe(source.split('\n').length);
    expect(code(() => pinObjectSetSource('no marker', 'a'.repeat(64), 'b'.repeat(64)))).toBe(
      'pin_marker_missing',
    );
  });
});

describe('CV2-16c1 verify rules (§4, §6.1)', () => {
  const r = records[0]!;
  it('passing facts give no violation', () => {
    expect(objectRecordViolations(r, passingMeasured(r))).toEqual([]);
  });
  it('origin off by more than 5 mm → primary_origin', () => {
    const m = passingMeasured(r);
    m.primary.bounds = { min: [-0.044, 0, -0.05], max: [0.056, 0.035, 0.05] };
    expect(objectRecordViolations(r, m)).toContain('primary_origin');
    const ok = passingMeasured(r);
    ok.primary.bounds = { min: [-0.048, 0, -0.05], max: [0.052, 0.035, 0.05] };
    expect(objectRecordViolations(r, ok)).not.toContain('primary_origin');
  });
  it('a source/mount without a reviewed rule → origin_rule_missing', () => {
    const wall = { ...r, mount: 'wall' as const };
    expect(objectRecordViolations(wall, passingMeasured(wall))).toContain('origin_rule_missing');
  });
  it('no Glow node, or a dim one, in either GLB → glow_missing', () => {
    const a = passingMeasured(r);
    a.mobileGlow = { node: false, maxEmissive: 1 };
    expect(objectRecordViolations(r, a)).toContain('glow_missing');
    const b = passingMeasured(r);
    b.primaryGlow = { node: true, maxEmissive: 0.5 };
    expect(objectRecordViolations(r, b)).toContain('glow_missing');
  });
  it('a brand token → brand_name; an over-long name → name_length', () => {
    const branded = { ...r, nameTr: 'Amazon Basics LED Spot' };
    expect(objectRecordViolations(branded, passingMeasured(branded))).toContain('brand_name');
    const long = { ...r, nameTr: 'x'.repeat(121) };
    expect(objectRecordViolations(long, passingMeasured(long))).toContain('name_length');
  });
  it('mobile sha / re-derived mobile / dims mismatch', () => {
    const a = passingMeasured(r);
    a.mobile = { ...a.mobile, sha256: 'f'.repeat(64) };
    expect(objectRecordViolations(r, a)).toContain('mobile_mismatch');
    const b = passingMeasured(r);
    b.rederivedMobileSha256 = 'e'.repeat(64);
    expect(objectRecordViolations(r, b)).toContain('mobile_derivation_mismatch');
    const c = passingMeasured(r);
    c.primary.bounds = { min: [-0.06, 0, -0.06], max: [0.06, 0.035, 0.06] };
    expect(objectRecordViolations(r, c)).toContain('dimensions_mismatch');
  });
});

describe('CV2-16c1 plan (§4)', () => {
  it('2 CREATE on an empty target; canary chunk 0 is the first record alone', () => {
    const plan = planObjectImport(emptySnapshot(), loaded);
    expect(plan.counts).toEqual({ CREATE: 2, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.records.map((r) => r.chunk)).toEqual([0, 1]);
    expect(plan.chunks).toBe(2);
    expect([0, 1, 25, 26].map(objectChunkOf)).toEqual([0, 1, 1, 2]);
    expect(planObjectImport(emptySnapshot(), loaded).planSha256).toBe(plan.planSha256);
  });
  it('NOOP by record_sha256 only (an edited live price changes nothing)', () => {
    const sourceProducts = Object.fromEntries(
      records.map((r) => [
        r.productKey,
        { id: 'sp', productId: objectIds(r).productId, recordSha256: objectRecordSha256(r) },
      ]),
    );
    const plan = planObjectImport(
      emptySnapshot({ sourceProducts, productIds: records.map((r) => objectIds(r).productId) }),
      loaded,
    );
    expect(plan.counts.NOOP).toBe(2);
  });
  it('CONFLICT: a manual product holding the slug; a foreign source-product binding; a changed revision; a taken id', () => {
    const ids = objectIds(records[0]!);
    const slug = planObjectImport(
      emptySnapshot({ slugs: { [ids.slug]: 'manual-product' } }),
      loaded,
    );
    expect(slug.records[0]).toMatchObject({ class: 'CONFLICT', code: 'slug_taken' });
    const foreign = planObjectImport(
      emptySnapshot({
        sourceProducts: {
          [records[0]!.productKey]: { id: 'x', productId: 'other', recordSha256: null },
        },
      }),
      loaded,
    );
    expect(foreign.records[0]).toMatchObject({ class: 'CONFLICT', code: 'binding_inconsistent' });
    const revised = planObjectImport(
      emptySnapshot({
        sourceProducts: {
          [records[0]!.productKey]: {
            id: 'x',
            productId: ids.productId,
            recordSha256: 'a'.repeat(64),
          },
        },
      }),
      loaded,
    );
    expect(revised.records[0]).toMatchObject({
      class: 'CONFLICT',
      code: 'source_revision_changed',
    });
    const taken = planObjectImport(emptySnapshot({ productIds: [ids.productId] }), loaded);
    expect(taken.records[0]).toMatchObject({ class: 'CONFLICT', code: 'id_taken' });
  });
  it('BLOCK codes: fixture_type_mismatch, mount_not_allowed, category_hidden, vendor_unbound, source and licence', () => {
    const cls = (l: ReturnType<typeof resealed>, snap = emptySnapshot()) =>
      planObjectImport(snap, l).records[0]!;
    expect(cls(resealed((r) => (r[0]!.fixtureType = 'PANEL')))).toMatchObject({
      class: 'BLOCK',
      code: 'fixture_type_mismatch',
    });
    expect(
      cls(
        resealed((r) => {
          r[0]!.mount = 'wall';
          r[0]!.anchorType = 'WALL';
        }),
      ),
    ).toMatchObject({ class: 'BLOCK', code: 'mount_not_allowed' });
    expect(
      cls(loaded, emptySnapshot({ categories: { spot: { id: 'c', visible: false } } })),
    ).toMatchObject({
      class: 'BLOCK',
      code: 'category_hidden',
    });
    expect(cls(loaded, emptySnapshot({ categories: {} }))).toMatchObject({
      code: 'category_hidden',
    });
    expect(
      cls(
        loaded,
        emptySnapshot({
          vendor: { slug: 'renoda-studyo', state: 'unbound', vendorProfileId: null },
        }),
      ),
    ).toMatchObject({ code: 'vendor_unbound' });
    // A foreign source cannot even be loaded (schema enum, S3); the static rule stays as a second line of defence.
    const foreign = {
      ...records[0]!,
      source: 'renoda-paint' as never,
      productKey: 'renoda-paint:spot-slim-100',
    };
    expect(
      staticObjectBlock(foreign, {
        sources: cv216Sources(),
        leaves: new Set(['spot']),
        roles: { spot: { role: 'object', mounts: ['ceiling'] } },
        vendorSlug: 'renoda-studyo',
      }),
    ).toBe('source_not_allowed');
    expect(cls(resealed((r) => (r[0]!.licence.attribution = 'x')))).toMatchObject({
      code: 'licence_mismatch',
    });
    expect(cls(resealed((r) => (r[0]!.price = 125)))).toMatchObject({ code: 'price_invalid' });
    expect(cls(resealed((r) => (r[0]!.categorySlug = 'boya')))).toMatchObject({
      code: 'category_not_object_leaf',
    });
  });
});
