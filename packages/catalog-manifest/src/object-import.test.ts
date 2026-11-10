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
  OBJECT_GENERATOR_IMAGE_DIGEST,
  OBJECT_LUMEN_BY_ASSET,
  OBJECT_PRICE_RULE,
  OBJECT_SIZE_TABLE,
  expectedFamilyMembers,
  objectChunkFamilies,
  objectChunkMap,
  objectFamiliesOf,
  objectFamilyIds,
  objectFamilyViolation,
  objectListingFor,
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
  type ObjectFamily,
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

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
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
/** slim-80, slim-100 (default), …, cyl-90 (default), cyl-110: set order is the size table's. */
const slim100 = records[1]!;
const cyl90 = records[7]!;
const SLIM = 'renoda-blender:spot-slim';
const CYL = 'renoda-blender:spot-cyl';
const emptySnapshot = (over: Partial<ObjectSnapshot> = {}): ObjectSnapshot => ({
  vendor: { slug: 'renoda-studyo', state: 'bound', vendorProfileId: 'v1' },
  sourceProducts: {},
  productIds: [],
  slugs: {},
  categories: { spot: { id: 'c-spot', visible: true } },
  families: {},
  memberFamilies: {},
  ...over,
});
/** A mutated copy WITHOUT families (record-level rules only). */
const resealed = (mutate: (r: ObjectRecord[]) => void) => {
  const copy = structuredClone(records);
  mutate(copy);
  return syntheticLoadedObjectSet(copy, []);
};
const allBound = () =>
  Object.fromEntries(
    records.map((r) => [
      r.productKey,
      { id: 'sp', productId: objectIds(r).productId, recordSha256: objectRecordSha256(r) },
    ]),
  );
const familyOf = (key: string) => loaded.set.families.find((f) => f.familyKey === key)!;
const boundFamilies = (): ObjectSnapshot['families'] =>
  Object.fromEntries(
    loaded.set.families.map((f) => [
      f.familyKey,
      {
        source: {
          id: objectFamilyIds(f.familyKey).sourceFamilyId,
          familyId: objectFamilyIds(f.familyKey).familyId,
          anchorProductId: objectIds(records.find((r) => r.assetId === f.anchorAssetId)!).productId,
        },
        members: expectedFamilyMembers(f, records),
      },
    ]),
  );
const memberFamiliesAll = () =>
  Object.fromEntries(
    loaded.set.families.flatMap((f) =>
      expectedFamilyMembers(f, records).map((m) => [
        m.productId,
        objectFamilyIds(f.familyKey).familyId,
      ]),
    ),
  );

describe('CV2-16c1 object records (§2, §4)', () => {
  it('builds the nine sizes as SPOT/CEILING/PIECE records of renoda-blender in spot, priced by the pinned size table', () => {
    expect(records.map((r) => r.assetId)).toEqual(OBJECT_SIZE_TABLE.map((r) => r.assetId));
    expect(records).toHaveLength(9);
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
      expect(r.price).toBe(OBJECT_SIZE_TABLE.find((x) => x.assetId === r.assetId)!.price);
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
    const ids = objectIds(slim100);
    expect(ids.productId).toBe(uuid5('object:renoda-blender:spot-slim-100:product'));
    expect(ids.assetId).toBe(uuid5('object:renoda-blender:spot-slim-100:asset'));
    expect(ids.sourceProductId).toBe(uuid5('object:renoda-blender:spot-slim-100:source'));
    expect(ids.modelId).toBe(uuid5('object:renoda-blender:spot-slim-100:model'));
    expect(ids.slug).toBe(objectSlug(slim100.nameTr, slim100.productKey));
    expect(ids.primaryKey).toBe(
      `catalog/objects/renoda-blender/spot-slim-100/${slim100.primary.sha256}.glb`,
    );
    expect(DEFAULT_SPOT_ASSET_ID).toBe('spot-slim-100');
    expect(DEFAULT_SPOT_PRODUCT_ID).toBe(ids.productId);
    expect(DEFAULT_SPOT_PHOTOMETRY).toEqual({ lumen: 1000, colorTemp: 3000 });
  });
  it('folds the dotless ı in object slugs (Sıva → siva)', () => {
    const name = 'Sıva Üstü İnce LED Spot Ø100';
    expect(objectSlug(name, 'renoda-blender:spot-slim-100')).toMatch(
      /^siva-ustu-ince-led-spot-100-[a-f0-9]{8}$/,
    );
    expect(objectIds(slim100).slug).toMatch(/^siva-ustu-ince-led-spot-100-[a-f0-9]{8}$/);
    // Unique slugs and names per member.
    expect(new Set(records.map((r) => objectIds(r).slug)).size).toBe(9);
    expect(new Set(records.map((r) => r.nameTr)).size).toBe(9);
    // CV2-17: objectSlug is seedSlug (which folds ı itself now); the bytes are unchanged.
    expect(seedSlug(name, 'renoda-blender:spot-slim-100')).toBe(
      objectSlug(name, 'renoda-blender:spot-slim-100'),
    );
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
    expect(plan).toHaveLength(36);
    expect([...plan].map((o) => o.key)).toEqual([...plan.map((o) => o.key)].sort());
    expect(plan.filter((o) => o.contentType === 'model/gltf-binary')).toHaveLength(18);
    expect(plan.filter((o) => o.contentType === 'image/webp')).toHaveLength(18);
  });
});

describe('CV2-16c1 rev 4/5 sizes, prices and lumens (§11.3, §11.10 items 6-7)', () => {
  it('pins the price rule constants and the full size table', () => {
    expect(OBJECT_PRICE_RULE).toEqual({
      base: 100,
      span: 700,
      lumenMin: 400,
      lumenMax: 3000,
      step: 50,
      min: 100,
      max: 800,
    });
    expect(
      OBJECT_SIZE_TABLE.map((r) => [
        r.assetId,
        r.familyKey,
        r.diameterMm,
        r.heightMm,
        r.glowMm,
        r.watts,
        r.lumen,
        r.price,
        r.isDefault,
      ]),
    ).toEqual([
      ['spot-slim-80', SLIM, 80, 30, 66, 8, 700, 200, false],
      ['spot-slim-100', SLIM, 100, 35, 84, 12, 1000, 250, true],
      ['spot-slim-120', SLIM, 120, 35, 102, 16, 1400, 350, false],
      ['spot-slim-150', SLIM, 150, 40, 130, 22, 2000, 550, false],
      ['spot-slim-200', SLIM, 200, 45, 176, 30, 3000, 800, false],
      ['spot-cyl-60', CYL, 60, 80, 40, 5, 400, 100, false],
      ['spot-cyl-75', CYL, 75, 90, 50, 7, 600, 150, false],
      ['spot-cyl-90', CYL, 90, 100, 60, 9, 800, 200, true],
      ['spot-cyl-110', CYL, 110, 120, 75, 13, 1200, 300, false],
    ]);
    for (const r of OBJECT_SIZE_TABLE) expect(r.price, r.assetId).toBe(objectPrice(r.lumen));
    expect([0, 400, 3000, 9999].map(objectPrice)).toEqual([100, 100, 800, 800]);
    expect(Object.isFrozen(OBJECT_SIZE_TABLE) && Object.isFrozen(OBJECT_PRICE_RULE)).toBe(true);
  });
  it('pins the generator image digest (ai-server, 2026-11-03)', () => {
    expect(OBJECT_GENERATOR_IMAGE_DIGEST).toBe(
      'sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163',
    );
  });
  it('exports the per-size lumen map; the default spot keeps 1000 lm (16c2)', () => {
    expect(OBJECT_LUMEN_BY_ASSET).toEqual({
      'spot-slim-80': 700,
      'spot-slim-100': 1000,
      'spot-slim-120': 1400,
      'spot-slim-150': 2000,
      'spot-slim-200': 3000,
      'spot-cyl-60': 400,
      'spot-cyl-75': 600,
      'spot-cyl-90': 800,
      'spot-cyl-110': 1200,
      // CV2-04g S3: the recessed ceiling downlights (equal to the surface slim of the same Ø).
      'spot-rec-80': 700,
      'spot-rec-100': 1000,
      'spot-rec-120': 1400,
      'spot-rec-150': 2000,
      'spot-rec-200': 3000,
      'spot-recd-60': 400,
      'spot-recd-75': 600,
      'spot-recd-90': 800,
      'spot-recd-110': 1200,
    });
    expect(OBJECT_LUMEN_BY_ASSET[DEFAULT_SPOT_ASSET_ID]).toBe(DEFAULT_SPOT_PHOTOMETRY.lumen);
  });
  it('listing per size: unique names, the size in the description, no photometrics', () => {
    const l = objectListingFor(OBJECT_SIZE_TABLE[3]!);
    expect(l.nameTr).toBe('Sıva Üstü İnce LED Spot Ø150');
    expect(l.descriptionTr).toContain('Ø 150 × 40 mm');
    expect(objectListingFor(OBJECT_SIZE_TABLE[8]!).nameTr).toBe('Sıva Üstü Silindir LED Spot Ø110');
  });
});

describe('CV2-16c1 rev 4/5 families (§11.4, §11.10)', () => {
  it('two SIZE families from the table: slim (5, anchor Ø100) then cylinder (4, anchor Ø90), labels Ø<D> mm, by diameter', () => {
    expect(
      loaded.set.families.map((f) => [f.familyKey, f.anchorAssetId, f.members.length]),
    ).toEqual([
      [SLIM, 'spot-slim-100', 5],
      [CYL, 'spot-cyl-90', 4],
    ]);
    expect(familyOf(SLIM).members.map((m) => [m.label, m.sortOrder])).toEqual([
      ['Ø80 mm', 0],
      ['Ø100 mm', 1],
      ['Ø120 mm', 2],
      ['Ø150 mm', 3],
      ['Ø200 mm', 4],
    ]);
    expect(objectFamilyIds(SLIM)).toEqual({
      familyId: uuid5(`object-family:${SLIM}`),
      sourceFamilyId: uuid5(`object-family:${SLIM}:source`),
    });
    const report = objectVerifyReport(loaded.set, loaded.setSha256);
    expect(report.families.map((f) => f.members)).toEqual([5, 4]);
    expect(report.priceRule).toEqual(OBJECT_PRICE_RULE);
    expect(objectFamiliesOf([records[0]!])).toEqual([]);
  });
  it('family verify refusals: two defaults/anchor outside, duplicate label, mixed category, unsorted sizes, prices, member twice', () => {
    const fam = (mutate: (f: ObjectFamily[]) => void, recs = records) => {
      const f = structuredClone(loaded.set.families);
      mutate(f);
      return objectFamilyViolation({ records: recs, families: f });
    };
    expect(fam(() => undefined)).toBeNull();
    expect(fam((f) => (f[0]!.anchorAssetId = 'spot-cyl-90'))).toBe('anchor_not_member');
    expect(fam((f) => (f[0]!.members[1]!.label = 'Ø80 mm'))).toBe('label_duplicate');
    expect(fam((f) => (f[0]!.members[0]!.sortOrder = 9))).toBe('size_order');
    expect(fam((f) => (f[0]!.members[0]!.sortOrder = 1))).toBe('sort_duplicate');
    expect(
      fam((f) => f[1]!.members.push({ assetId: 'spot-slim-80', label: 'x', sortOrder: 9 })),
    ).toBe('member_twice');
    expect(fam((f) => f[0]!.members.push({ assetId: 'nope', label: 'y', sortOrder: 9 }))).toBe(
      'member_missing',
    );
    const mixed = structuredClone(records);
    mixed[2]!.categorySlug = 'ray-spot';
    expect(fam(() => undefined, mixed)).toBe('mixed');
    const pricey = structuredClone(records);
    pricey[0]!.price = 800;
    expect(fam(() => undefined, pricey)).toBe('price_order');
    expect(fam((f) => (f[0]!.familyKey = 'renoda-paint:spot-slim'))).toBe('mixed');
    // Re-review #3: a member outside the pinned table (or pinned to the other family) is refused.
    const unpinned = structuredClone(records);
    unpinned[0]!.assetId = 'spot-slim-90';
    expect(fam((f) => (f[0]!.members[0]!.assetId = 'spot-slim-90'), unpinned)).toBe(
      'member_not_pinned',
    );
    // Re-review #4: the slim family first, families in the pinned order.
    expect(code(() => syntheticLoadedObjectSet(records, [...loaded.set.families].reverse()))).toBe(
      'object_family_invalid:order',
    );
    // CV2-04g rev 6: the check is the RELATIVE order of OBJECT_FAMILY_ORDER, so a set holding only the cylinder family loads.
    expect(code(() => syntheticLoadedObjectSet(records, [loaded.set.families[1]!]))).toBe(
      'no error',
    );
    // The loader refuses such a set.
    const bad = structuredClone(loaded.set.families);
    bad[0]!.members[1]!.label = 'Ø80 mm';
    expect(code(() => syntheticLoadedObjectSet(records, bad))).toBe(
      'object_family_invalid:label_duplicate',
    );
  });
  it('chunks: one per family (slim = canary, chunk 0), loose records after them in chunks of 25', () => {
    expect(objectChunkMap(loaded.set).chunks).toBe(2);
    const plan = planObjectImport(emptySnapshot(), loaded);
    expect(plan.records.map((r) => r.chunk)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(plan.families.map((f) => [f.familyKey, f.chunk, f.class])).toEqual([
      [SLIM, 0, 'CREATE'],
      [CYL, 1, 'CREATE'],
    ]);
    expect(objectChunkFamilies(plan, 0).map((f) => f.familyKey)).toEqual([SLIM]);
    const loose = syntheticLoadedObjectSet(records, []);
    expect(planObjectImport(emptySnapshot(), loose).records.map((r) => r.chunk)).toEqual([
      0, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
  });
  it('family NOOP when the row and the member set match; an INACTIVE member is not drift (status is never compared)', () => {
    const plan = planObjectImport(
      emptySnapshot({
        sourceProducts: allBound(),
        productIds: records.map((r) => objectIds(r).productId),
        families: boundFamilies(),
        memberFamilies: memberFamiliesAll(),
      }),
      loaded,
    );
    expect(plan.counts.NOOP).toBe(9);
    expect(plan.familyCounts).toEqual({ CREATE: 0, NOOP: 2, CONFLICT: 0, BLOCK: 0 });
  });
  it('family_drift after a label edit or a removed member; members of a drifted family are never written', () => {
    const drifted = boundFamilies();
    (drifted[SLIM]!.members as { label: string }[])[0]!.label = 'Küçük';
    const plan = planObjectImport(
      emptySnapshot({
        sourceProducts: allBound(),
        productIds: records.map((r) => objectIds(r).productId),
        families: drifted,
        memberFamilies: memberFamiliesAll(),
      }),
      loaded,
    );
    expect(plan.families[0]).toMatchObject({ class: 'CONFLICT', code: 'family_drift' });
    expect(plan.families[1]).toMatchObject({ class: 'NOOP' });
    // A removed member (product gone): its record is CREATE, the family drifts, the record is not written.
    const removed = boundFamilies();
    (removed[SLIM] as { members: unknown[] }).members = removed[SLIM]!.members.slice(1);
    const bound = allBound();
    delete bound[records[0]!.productKey];
    const p2 = planObjectImport(
      emptySnapshot({
        sourceProducts: bound,
        productIds: records.slice(1).map((r) => objectIds(r).productId),
        families: removed,
        memberFamilies: memberFamiliesAll(),
      }),
      loaded,
    );
    expect(p2.families[0]).toMatchObject({ class: 'CONFLICT', code: 'family_drift' });
    expect(p2.records[0]).toMatchObject({ class: 'CONFLICT', code: 'family_blocked' });
    // A member already in some other family, no row of ours: drift.
    const p3 = planObjectImport(
      emptySnapshot({ memberFamilies: { [objectIds(cyl90).productId]: 'foreign-family' } }),
      loaded,
    );
    expect(p3.families[1]).toMatchObject({ class: 'CONFLICT', code: 'family_drift' });
    expect(p3.records.slice(5).every((r) => r.code === 'family_blocked')).toBe(true);
    expect(p3.families[0]).toMatchObject({ class: 'CREATE' });
  });
  it('family_member_blocked unless EVERY member is CREATE: one member NOOP (earlier batch) or CONFLICT blocks the whole family', () => {
    const one = slim100;
    const p = planObjectImport(
      emptySnapshot({
        sourceProducts: {
          [one.productKey]: {
            id: 'sp',
            productId: objectIds(one).productId,
            recordSha256: objectRecordSha256(one),
          },
        },
        productIds: [objectIds(one).productId],
      }),
      loaded,
    );
    expect(p.families[0]).toMatchObject({ class: 'CONFLICT', code: 'family_member_blocked' });
    expect(p.records.slice(0, 5).map((r) => [r.class, r.code])).toEqual([
      ['CONFLICT', 'family_blocked'],
      ['NOOP', null],
      ['CONFLICT', 'family_blocked'],
      ['CONFLICT', 'family_blocked'],
      ['CONFLICT', 'family_blocked'],
    ]);
    expect(p.families[1]).toMatchObject({ class: 'CREATE' });
    expect(objectChunkFamilies(p, 0)).toEqual([]);
    const slug = planObjectImport(
      emptySnapshot({ slugs: { [objectIds(cyl90).slug]: 'manual' } }),
      loaded,
    );
    expect(slug.families[1]).toMatchObject({ class: 'CONFLICT', code: 'family_member_blocked' });
    expect(slug.records[7]).toMatchObject({ class: 'CONFLICT', code: 'slug_taken' });
  });
});

describe('CV2-16c1 frozen set and pins (§4)', () => {
  it('the c1 pin is the real frozen set (ai-server run, freeze 2026-11-03): embedded, loadable, 9 sizes in 2 families', () => {
    expect(OBJECT_SET_PINS.c1).toEqual({
      setSha256: '85328db11fe18f4c9f5f844c255a77c777be0c00bd2c30c6d04e642633510f1d',
      verifyReportSha256: '2c03a6304b610ab4878f12f110c92f511b00076ba2d9c48751b9d23ee667a22f',
    });
    expect(OBJECT_SET_C1_BYTES).toBe(file('data/object-set-cv216-16c1.json'));
    expect(sha256(OBJECT_SET_C1_BYTES!)).toBe(OBJECT_SET_PINS.c1.setSha256);
    const real = loadObjectSet();
    expect(real.verifyReportSha256).toBe(OBJECT_SET_PINS.c1.verifyReportSha256);
    expect(real.set.records.map((r) => r.assetId)).toEqual(OBJECT_SIZE_TABLE.map((r) => r.assetId));
    expect(real.set.families.map((f) => [f.familyKey, f.anchorAssetId, f.members.length])).toEqual([
      [SLIM, 'spot-slim-100', 5],
      [CYL, 'spot-cyl-90', 4],
    ]);
    for (const r of real.set.records) {
      const row = OBJECT_SIZE_TABLE.find((x) => x.assetId === r.assetId)!;
      expect(r.price, r.assetId).toBe(row.price);
      expect(r.dims).toEqual({
        width: row.diameterMm / 1000,
        depth: row.diameterMm / 1000,
        height: row.heightMm / 1000,
      });
      expect(r.generator.imageDigest).toBe(OBJECT_GENERATOR_IMAGE_DIGEST);
      expect(r.generator.receipt.blender).toBe('4.2.3');
      expect(objectReceiptViolation(r)).toBeNull();
    }
    // Every record plans (no static BLOCK) and the default spot keeps its 16c2 id.
    const plan = planObjectImport(emptySnapshot(), real);
    expect(plan.counts).toEqual({ CREATE: 9, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.familyCounts.CREATE).toBe(2);
    expect(
      objectIds(real.set.records.find((r) => r.assetId === DEFAULT_SPOT_ASSET_ID)!).productId,
    ).toBe(DEFAULT_SPOT_PRODUCT_ID);
  });
  it('a pinned set loads; a changed, re-formatted or mis-pinned set is refused', () => {
    const bytes = syntheticObjectSetBytes();
    const pin = { setSha256: loaded.setSha256, verifyReportSha256: loaded.verifyReportSha256 };
    expect(loadObjectSet(bytes, pin).set.records).toHaveLength(9);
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
  const r = slim100;
  it('passing facts give no violation (every size)', () => {
    for (const x of records)
      expect(objectRecordViolations(x, passingMeasured(x)), x.assetId).toEqual([]);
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
  it('9 CREATE + 2 family CREATE on an empty target; deterministic', () => {
    const plan = planObjectImport(emptySnapshot(), loaded);
    expect(plan.counts).toEqual({ CREATE: 9, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.familyCounts).toEqual({ CREATE: 2, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.chunks).toBe(2);
    expect(planObjectImport(emptySnapshot(), loaded).planSha256).toBe(plan.planSha256);
  });
  it('NOOP by record_sha256 only (an edited live price changes nothing)', () => {
    const plan = planObjectImport(
      emptySnapshot({
        sourceProducts: allBound(),
        productIds: records.map((r) => objectIds(r).productId),
        families: boundFamilies(),
        memberFamilies: memberFamiliesAll(),
      }),
      loaded,
    );
    expect(plan.counts.NOOP).toBe(9);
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
    expect(cls(resealed((r) => (r[0]!.price = 300)))).toMatchObject({ code: 'price_invalid' });
    const off = resealed((r) => {
      r[0]!.assetId = 'spot-slim-90';
      r[0]!.productKey = 'renoda-blender:spot-slim-90';
      r[0]!.generator.receipt.assetId = 'spot-slim-90';
      r[0]!.generator.receipt.outputs[0]!.path = 'spot-slim-90.glb';
      r[0]!.generator.receiptSha256 = objectReceiptSha256(r[0]!.generator.receipt);
    });
    expect(cls(off)).toMatchObject({ class: 'BLOCK', code: 'size_not_pinned' });
    expect(cls(resealed((r) => (r[0]!.categorySlug = 'boya')))).toMatchObject({
      code: 'category_not_object_leaf',
    });
  });
});
