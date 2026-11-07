/**
 * CV2-04g S3 (spec CV2-04g §6): the recessed ceiling downlight wave of the object importer: the pinned size table (three sizes, one SIZE family,
 * anchor Ø100), the optional `recess` record field and its effect on `record_sha256` / the set pin / the verify report, the verify rules
 * `recess_invalid` and `cavity_open`, the plan classes, and the guarantee that the frozen c1 set is untouched.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256, stableJson } from './identity';
import { OBJECT_SET_C1_BYTES, OBJECT_SET_REC_BYTES } from './object-data';
import {
  OBJECT_LUMEN_BY_ASSET,
  OBJECT_RECESS_RULES,
  OBJECT_SET_ID_REC,
  OBJECT_SET_PINS,
  OBJECT_SIZE_TABLE,
  OBJECT_SIZE_TABLE_REC,
  ObjectRecordSchema,
  buildObjectSet,
  expectedFamilyMembers,
  loadObjectSet,
  loadObjectSetUnpinned,
  loadObjectWave,
  objectFamiliesOf,
  objectFamilyIds,
  objectIds,
  objectListingFor,
  objectPrice,
  objectRecordSha256,
  objectRecordViolations,
  objectRecessViolations,
  objectVerifyReport,
  pinObjectSetSource,
  planObjectImport,
  serializeObjectSet,
  type ObjectRecord,
  type ObjectSnapshot,
} from './object-import';
import {
  passingMeasured,
  syntheticLoadedObjectSet,
  syntheticObjectRecords,
  syntheticRecLoadedSet,
  syntheticCavity,
  syntheticRecRecords,
  syntheticRecSetBytes,
} from './testing/object-synthetic';

const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const REC = 'renoda-blender:spot-recessed';
const records = syntheticRecRecords();
const loaded = syntheticRecLoadedSet();
const [r80, r100, r120] = records as [ObjectRecord, ObjectRecord, ObjectRecord];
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
const withRecess = (r: ObjectRecord, patch: Partial<NonNullable<ObjectRecord['recess']>>) => ({
  ...r,
  recess: { ...r.recess!, ...patch },
});

describe('CV2-04g S3 size table, listing and prices (§6)', () => {
  it('pins three sizes of ONE SIZE family, anchor Ø100: depth H−t 57/65/69, cut-out 64/84/104, lumen 700/1000/1400, price 200/250/350', () => {
    expect(
      OBJECT_SIZE_TABLE_REC.map((r) => [
        r.assetId,
        r.familyKey,
        r.profile,
        r.diameterMm,
        r.heightMm,
        r.glowMm,
        r.watts,
        r.lumen,
        r.price,
        r.isDefault,
        r.recess,
      ]),
    ).toEqual([
      [
        'spot-rec-80',
        REC,
        'recessed',
        80,
        60,
        52,
        8,
        700,
        200,
        false,
        { depthMm: 57, flangeMm: 3, cutMm: 64 },
      ],
      [
        'spot-rec-100',
        REC,
        'recessed',
        100,
        68,
        70,
        12,
        1000,
        250,
        true,
        { depthMm: 65, flangeMm: 3, cutMm: 84 },
      ],
      [
        'spot-rec-120',
        REC,
        'recessed',
        120,
        72,
        88,
        16,
        1400,
        350,
        false,
        { depthMm: 69, flangeMm: 3, cutMm: 104 },
      ],
    ]);
    for (const r of OBJECT_SIZE_TABLE_REC) {
      expect(r.price, r.assetId).toBe(objectPrice(r.lumen));
      // depth = H − t; cut-out = ring − 2 × 8 mm lip; every depth is below 80 mm (the flat-ceiling budget) and below the model height.
      expect(r.recess!.depthMm).toBe(r.heightMm - r.recess!.flangeMm);
      expect(r.recess!.cutMm).toBe(r.diameterMm - 2 * OBJECT_RECESS_RULES.lipM * 1000);
      expect(r.recess!.depthMm).toBeLessThan(80);
    }
    expect(objectPrice(1400)).toBe(350);
    expect(
      Object.isFrozen(OBJECT_SIZE_TABLE_REC) && Object.isFrozen(OBJECT_SIZE_TABLE_REC[0]!.recess),
    ).toBe(true);
    // The c1 table is untouched: nine rows, no recess.
    expect(OBJECT_SIZE_TABLE).toHaveLength(9);
    expect(OBJECT_SIZE_TABLE.some((r) => r.recess)).toBe(false);
  });
  it('mirrors the lumens in OBJECT_LUMEN_BY_ASSET (the scene-engine mirror test pins the product ids)', () => {
    expect(OBJECT_LUMEN_BY_ASSET['spot-rec-80']).toBe(700);
    expect(OBJECT_LUMEN_BY_ASSET['spot-rec-100']).toBe(1000);
    expect(OBJECT_LUMEN_BY_ASSET['spot-rec-120']).toBe(1400);
    expect(Object.keys(OBJECT_LUMEN_BY_ASSET)).toHaveLength(12);
  });
  it('listing: "Gömme Downlight LED Ø<D>", the cut-out and "gömme spot" in the description, never the legacy name, no photometrics', () => {
    for (const row of OBJECT_SIZE_TABLE_REC) {
      const l = objectListingFor(row);
      expect(l.nameTr).toBe(`Gömme Downlight LED Ø${row.diameterMm}`);
      expect(l.descriptionTr).toContain(`Ø ${row.diameterMm} × ${row.heightMm} mm`);
      expect(l.descriptionTr).toContain(`montaj deliği Ø${row.recess!.cutMm} mm`);
      expect(l.descriptionTr).toContain('gömme spot');
      expect(l.descriptionTr).toContain('Fiyat tahminidir');
      expect(`${l.nameTr} ${l.descriptionTr}`.toLowerCase()).not.toContain('gömme led spot');
      expect(`${l.nameTr} ${l.descriptionTr}`).not.toMatch(/\blm\b|lümen|CRI|\d K\b/);
      expect([l.categorySlug, l.mount]).toEqual(['spot', 'ceiling']);
    }
  });
  it('the generator params carry the same table and listing text (tools/catalog-cv216/blender/params-04g.json)', () => {
    const params = JSON.parse(
      readFileSync(
        new URL('../../../tools/catalog-cv216/blender/params-04g.json', import.meta.url),
        'utf8',
      ),
    ) as {
      setId: string;
      assets: {
        assetId: string;
        kind: string;
        build: Record<string, number | boolean>;
        listing: Record<string, unknown>;
        photometry: { lumen: number; watts: number };
      }[];
    };
    expect(params.setId).toBe(OBJECT_SET_ID_REC);
    expect(params.assets.map((a) => a.assetId)).toEqual(
      OBJECT_SIZE_TABLE_REC.map((r) => r.assetId),
    );
    const mm = (m: number | boolean) => Math.round(Number(m) * 1000);
    params.assets.forEach((a, i) => {
      const row = OBJECT_SIZE_TABLE_REC[i]!;
      expect(a.kind).toBe('spot_recessed');
      expect([
        mm(a.build.ringDiameter!),
        mm(a.build.height!),
        mm(a.build.flange!),
        mm(a.build.glowDiameter!),
      ]).toEqual([row.diameterMm, row.heightMm, row.recess!.flangeMm, row.glowMm]);
      expect(mm(a.build.recessDepth!)).toBe(row.recess!.depthMm);
      expect(mm(a.build.cutDiameter!)).toBe(row.recess!.cutMm);
      expect([a.photometry.watts, a.photometry.lumen]).toEqual([row.watts, row.lumen]);
      expect(a.listing).toEqual(objectListingFor(row));
    });
  });
});

describe('CV2-04g S3 records, family and set (§6)', () => {
  it('builds three SPOT/CEILING records carrying recess {depth, CIRCLE}, priced 200/250/350', () => {
    expect(records.map((r) => [r.assetId, r.price, r.recess, r.dims.height])).toEqual([
      ['spot-rec-80', 200, { depth: 0.057, shape: 'CIRCLE' }, 0.06],
      ['spot-rec-100', 250, { depth: 0.065, shape: 'CIRCLE' }, 0.068],
      ['spot-rec-120', 350, { depth: 0.069, shape: 'CIRCLE' }, 0.072],
    ]);
    for (const r of records)
      expect([r.categorySlug, r.mount, r.anchorType, r.fixtureType]).toEqual([
        'spot',
        'ceiling',
        'CEILING',
        'SPOT',
      ]);
  });
  it('one family of three (anchor and default Ø100, sort order by diameter, labels, SIZE axis) and a rec set id', () => {
    expect(loaded.set.setId).toBe(OBJECT_SET_ID_REC);
    expect(loaded.set.families).toEqual([
      {
        familyKey: REC,
        axis: 'SIZE',
        anchorAssetId: 'spot-rec-100',
        members: [
          { assetId: 'spot-rec-80', label: 'Ø80 mm', sortOrder: 0 },
          { assetId: 'spot-rec-100', label: 'Ø100 mm', sortOrder: 1 },
          { assetId: 'spot-rec-120', label: 'Ø120 mm', sortOrder: 2 },
        ],
      },
    ]);
    expect(
      expectedFamilyMembers(loaded.set.families[0]!, records).map((m) => [m.label, m.isDefault]),
    ).toEqual([
      ['Ø80 mm', false],
      ['Ø100 mm', true],
      ['Ø120 mm', false],
    ]);
    expect(objectFamiliesOf(records)).toEqual(loaded.set.families);
    // 3 x (GLB + mobile derivative + 2 renders) = 12 objects in the upload plan.
    expect(objectVerifyReport(loaded.set, loaded.setSha256).objects).toHaveLength(9 + 3);
  });
  it('family verify rules hold with all three: sizes strictly increasing, prices non-decreasing', () => {
    expect(() => loadObjectSetUnpinned(syntheticRecSetBytes())).not.toThrow();
    const cheap = structuredClone(records);
    cheap[2]!.price = 200;
    cheap[1]!.price = 250;
    // The price_order rule of the family verify fires before any plan (the sizes stay strictly increasing).
    expect(code(() => syntheticRecLoadedSet(cheap))).toBe('object_family_invalid:price_order');
    const swapped = structuredClone(records);
    swapped[2]!.dims.width = 0.09;
    expect(code(() => syntheticRecLoadedSet(swapped))).toBe('object_family_invalid:size_order');
  });
  it('the recess field is part of record_sha256: a depth or shape change moves it, and the set pin, and the verify report', () => {
    const base = objectRecordSha256(r100);
    expect(objectRecordSha256(withRecess(r100, { depth: 0.066 }))).not.toBe(base);
    expect(objectRecordSha256({ ...r100, recess: undefined })).not.toBe(base);
    const moved = structuredClone(records);
    moved[1] = withRecess(r100, { depth: 0.066 });
    const other = syntheticRecLoadedSet(moved);
    expect(other.setSha256).not.toBe(loaded.setSha256);
    expect(other.verifyReportSha256).not.toBe(loaded.verifyReportSha256);
    // The shape is a literal: anything but CIRCLE is not a record.
    expect(
      ObjectRecordSchema.safeParse(withRecess(r100, { shape: 'RECTANGLE' as 'CIRCLE' })).success,
    ).toBe(false);
    expect(ObjectRecordSchema.safeParse(withRecess(r100, { depth: 0 })).success).toBe(false);
    expect(ObjectRecordSchema.safeParse(withRecess(r100, { depth: 2 })).success).toBe(false);
    expect(
      ObjectRecordSchema.safeParse({ ...r100, recess: { ...r100.recess, extra: 1 } }).success,
    ).toBe(false);
  });
  it('the verify report of the rec set embeds the recess rules; a c1 report does not (its pin stays)', () => {
    const rec = objectVerifyReport(loaded.set, loaded.setSha256) as Record<string, unknown>;
    expect(rec.recessRules).toEqual(OBJECT_RECESS_RULES);
    expect(OBJECT_RECESS_RULES).toMatchObject({
      shape: 'CIRCLE',
      depthMinM: 0.005,
      depthMaxM: 1.5,
      lipM: 0.008,
      canMarginM: 0.004,
    });
    const c1 = syntheticLoadedObjectSet();
    expect('recessRules' in objectVerifyReport(c1.set, c1.setSha256)).toBe(false);
    // Changing a rule changes the report sha (a reviewed change moves the pin).
    expect(
      sha256(stableJson({ ...rec, recessRules: { ...OBJECT_RECESS_RULES, lipM: 0.01 } })),
    ).not.toBe(loaded.verifyReportSha256);
    expect(sha256(stableJson(rec))).toBe(loaded.verifyReportSha256);
  });
  it('a pinned size belongs to one wave: a c1 record in the rec set (and the reverse) is object_set_mixed; the wave check names the set', () => {
    const mixed = serializeObjectSet(
      buildObjectSet([...records, syntheticObjectRecords()[0]!], undefined, 'rec'),
    );
    expect(code(() => loadObjectSetUnpinned(mixed))).toBe('object_set_mixed');
    const reverse = serializeObjectSet(
      buildObjectSet([...syntheticObjectRecords(), r80], undefined, 'c1'),
    );
    expect(code(() => loadObjectSetUnpinned(reverse))).toBe('object_set_mixed');
    const pin = { setSha256: loaded.setSha256, verifyReportSha256: loaded.verifyReportSha256 };
    expect(loadObjectSet(syntheticRecSetBytes(), pin, 'rec').set.records).toHaveLength(3);
    // The default wave is c1: a rec set under the c1 default is refused, never imported as c1.
    expect(code(() => loadObjectSet(syntheticRecSetBytes(), pin))).toBe('object_set_wrong_wave');
  });
});

describe('CV2-04g S3 frozen c1 set and pins are untouched', () => {
  it('every c1 record hash is unchanged (the optional recess field is omitted when absent)', () => {
    const real = loadObjectSet();
    const raw = JSON.parse(OBJECT_SET_C1_BYTES!) as { records: unknown[] };
    expect(real.set.records.every((r) => r.recess === undefined)).toBe(true);
    expect(real.set.records.map((r) => objectRecordSha256(r))).toEqual(
      raw.records.map((r) => sha256(stableJson(r))),
    );
    expect(real.set.records.map((r) => [r.assetId, objectRecordSha256(r)])).toEqual([
      ['spot-slim-80', '06e0aa6fdf394441b561002727a45a8485321f6e8b2c5b2b4bd803feba5c3282'],
      ['spot-slim-100', '1141831045bc747b099d8b67f1ac6f643c908ba980a2dc8a02ec67dd25f98bd0'],
      ['spot-slim-120', '3db0c31ee30bed5b20d345320aab1b34fc6736f52cd43372d67cfa1cb45e7bb6'],
      ['spot-slim-150', '01c61ec88021b28c3927e8c9d0b0c62ceb9669622dca9c27ab1934b8419f81f7'],
      ['spot-slim-200', '319bb0417a5f4065c03bcb82f68edbfcf466a02110f42ab94a7c19b7749cf39d'],
      ['spot-cyl-60', 'd5d34a22ef40ce0c6b8ba362f5c0fce3474a7b3f7de43ab89aae805ab609b722'],
      ['spot-cyl-75', '84e503bd792eddd6a01fb1857a7719ebe44d0bec4c845568e58c93c7781ad729'],
      ['spot-cyl-90', '8b0f4d138be5993e25fe566220c946f15c5f5ef2cfee7d7338547d65c93d5852'],
      ['spot-cyl-110', '02149a844c77f27d957aa384bea4f810af98cbbe453724980af8884a2ce391b3'],
    ]);
    expect(OBJECT_SET_PINS.c1.setSha256).toBe(
      '85328db11fe18f4c9f5f844c255a77c777be0c00bd2c30c6d04e642633510f1d',
    );
    expect(loadObjectWave('c1').verifyReportSha256).toBe(OBJECT_SET_PINS.c1.verifyReportSha256);
  });
  it('the rec pin is the null placeholder until the ai-server run is frozen; the embedded copy follows the data file (or is null)', () => {
    const file = new URL('../data/object-set-cv216-04g.json', import.meta.url);
    if (existsSync(file)) {
      expect(OBJECT_SET_REC_BYTES).toBe(readFileSync(file, 'utf8'));
      expect(sha256(OBJECT_SET_REC_BYTES!)).toBe(OBJECT_SET_PINS.rec.setSha256);
      expect(loadObjectWave('rec').set.records.map((r) => r.assetId)).toEqual(
        OBJECT_SIZE_TABLE_REC.map((r) => r.assetId),
      );
    } else {
      expect(OBJECT_SET_REC_BYTES).toBeNull();
      expect(OBJECT_SET_PINS.rec).toEqual({ setSha256: null, verifyReportSha256: null });
      expect(code(() => loadObjectWave('rec'))).toBe('object_set_unpinned');
    }
  });
  it('pinObjectSetSource rewrites exactly the marked line of its wave and no other', () => {
    const source = readFileSync(new URL('./object-import.ts', import.meta.url), 'utf8');
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const rec = pinObjectSetSource(source, a, b, 'rec');
    expect(rec).toContain(`rec: { setSha256: '${a}', verifyReportSha256: '${b}' },`);
    expect(rec).toContain(OBJECT_SET_PINS.c1.setSha256!);
    expect(rec.split('\n')).toHaveLength(source.split('\n').length);
    expect(rec.split('\n').filter((l, i) => l !== source.split('\n')[i])).toHaveLength(1);
    const c1 = pinObjectSetSource(source, a, b);
    expect(c1).toContain(`c1: { setSha256: '${a}', verifyReportSha256: '${b}' },`);
    expect(c1).toContain('rec: { setSha256: null, verifyReportSha256: null },');
    expect(code(() => pinObjectSetSource('no marker', a, b, 'rec'))).toBe('pin_marker_missing');
  });
});

describe('CV2-04g S3 verify rules recess_invalid and cavity_open (§6)', () => {
  const violations = (
    r: ObjectRecord,
    mutate?: (m: ReturnType<typeof passingMeasured>) => void,
  ) => {
    const m = passingMeasured(r);
    // A closed can for any record (also one whose recess field a test removed), then the test's own mutation.
    m.cavity = syntheticCavity(r);
    mutate?.(m);
    return objectRecordViolations(r, m);
  };
  it('passes for the three sizes', () => {
    for (const r of records) expect(violations(r), r.assetId).toEqual([]);
  });
  it('a recessed size without recess, or with a depth that is not height − flange, is recess_invalid', () => {
    expect(violations({ ...r100, recess: undefined })).toEqual(['recess_invalid']);
    // depth == height − flange within 1 mm: 0.0645 passes, 0.0660 fails.
    expect(violations(withRecess(r100, { depth: 0.0645 }))).toEqual([]);
    expect(violations(withRecess(r100, { depth: 0.066 }))).toEqual(['recess_invalid']);
    expect(violations(withRecess(r100, { depth: 0.068 }))).toEqual(['recess_invalid']);
    expect(violations(withRecess(r100, { depth: 0.07 }))).toEqual(['recess_invalid']);
    expect(violations(withRecess(r100, { depth: 0.004 }))).toEqual(['recess_invalid']);
  });
  it('depth at or above the model height (declared or measured), wrong shape, mount and fixture are recess_invalid', () => {
    expect(
      objectRecessViolations(
        { ...r100, recess: { depth: 0.068, shape: 'CIRCLE' } },
        passingMeasured(r100),
      ),
    ).toEqual(['recess_invalid']);
    expect(
      objectRecessViolations(
        { ...r100, recess: { depth: 0.065, shape: 'RECTANGLE' as 'CIRCLE' } },
        passingMeasured(r100),
      ),
    ).toEqual(['recess_invalid']);
    expect(objectRecessViolations({ ...r100, mount: 'wall' }, passingMeasured(r100))).toEqual([
      'recess_invalid',
    ]);
    expect(
      objectRecessViolations({ ...r100, fixtureType: 'PANEL' }, passingMeasured(r100)),
    ).toEqual(['recess_invalid']);
    // The measured model is not taller than the depth.
    const flat = passingMeasured(r100);
    flat.primary.bounds.max[1] = 0.06;
    expect(objectRecessViolations(r100, flat)).toEqual(['recess_invalid']);
  });
  it('a plain c1 size with a recess is recess_invalid; its absence is fine', () => {
    const plain = syntheticObjectRecords()[1]!;
    expect(objectRecessViolations(plain, passingMeasured(plain))).toEqual([]);
    const bad = { ...plain, recess: { depth: 0.03, shape: 'CIRCLE' as const } };
    expect(
      objectRecessViolations(bad, {
        ...passingMeasured(plain),
        cavity: syntheticCavity(plain),
      }),
    ).toContain('recess_invalid');
  });
  it('an open cavity is cavity_open: no measured can, no top cap, a thin cap, a can narrower than the cut radius + 4 mm', () => {
    expect(violations(r100, (m) => (m.cavity = null))).toEqual(['cavity_open']);
    expect(violations(r100, (m) => delete m.cavity)).toEqual(['cavity_open']);
    expect(violations(r100, (m) => (m.cavity = syntheticCavity(r100, 0.047, 0)))).toEqual([
      'cavity_open',
    ]);
    expect(violations(r100, (m) => (m.cavity = syntheticCavity(r100, 0.047, 0.5)))).toEqual([
      'cavity_open',
    ]);
    // cut radius 42 mm + 4 mm: 46 passes, 45.9 does not.
    const cap = (r: ObjectRecord, radius: number) => syntheticCavity(r, radius, 1);
    expect(violations(r100, (m) => (m.cavity = cap(r100, 0.046)))).toEqual([]);
    expect(violations(r100, (m) => (m.cavity = cap(r100, 0.0459)))).toEqual(['cavity_open']);
    expect(violations(r80, (m) => (m.cavity = cap(r80, 0.0359)))).toEqual(['cavity_open']);
    expect(violations(r120, (m) => (m.cavity = cap(r120, 0.056)))).toEqual([]);
    // The silhouette: a cap without a side wall, a wrong flange step and a wrong ring Ø all fail.
    const noWall = (m: ReturnType<typeof passingMeasured>) => {
      m.cavity!.levels = m.cavity!.levels.filter((l) => !(l.y === 0.003 && l.radius !== 0.05));
    };
    expect(violations(r100, noWall)).toEqual(['cavity_open']);
    const wrongStep = (m: ReturnType<typeof passingMeasured>) => {
      m.cavity!.levels = m.cavity!.levels.map((l) => (l.y === 0.003 ? { ...l, y: 0.008 } : l));
    };
    expect(violations(r100, wrongStep)).toEqual(['cavity_open']);
    const wrongRing = (m: ReturnType<typeof passingMeasured>) => {
      m.cavity!.levels = m.cavity!.levels.map((l) =>
        l.radius === 0.05 ? { ...l, radius: 0.045 } : l,
      );
    };
    expect(violations(r100, wrongRing)).toEqual(['cavity_open']);
    expect(violations(r100, (m) => (m.cavity!.levels = []))).toEqual(['cavity_open']);
    // Both failures at once report both codes, in order.
    expect(violations({ ...r100, recess: undefined }, (m) => (m.cavity = null))).toEqual([
      'recess_invalid',
      'cavity_open',
    ]);
  });
});

describe('CV2-04g S3 plan (one family, canary chunk)', () => {
  it('three CREATE records and one CREATE family in chunk 0; NOOP on the same record_sha256; CONFLICT when the depth changed', () => {
    const empty = planObjectImport(emptySnapshot(), loaded);
    expect(empty.setId).toBe(OBJECT_SET_ID_REC);
    expect(empty.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(empty.familyCounts.CREATE).toBe(1);
    expect(empty.chunks).toBe(1);
    expect(empty.records.map((r) => r.chunk)).toEqual([0, 0, 0]);
    expect(empty.families[0]).toMatchObject({
      familyKey: REC,
      chunk: 0,
      anchorProductKey: 'renoda-blender:spot-rec-100',
    });
    const bound = Object.fromEntries(
      records.map((r) => [
        r.productKey,
        { id: 'sp', productId: objectIds(r).productId, recordSha256: objectRecordSha256(r) },
      ]),
    );
    const family = loaded.set.families[0]!;
    const noop = planObjectImport(
      emptySnapshot({
        sourceProducts: bound,
        productIds: records.map((r) => objectIds(r).productId),
        families: {
          [REC]: {
            source: {
              id: objectFamilyIds(REC).sourceFamilyId,
              familyId: objectFamilyIds(REC).familyId,
              anchorProductId: objectIds(r100).productId,
            },
            members: expectedFamilyMembers(family, records),
          },
        },
        memberFamilies: Object.fromEntries(
          records.map((r) => [objectIds(r).productId, objectFamilyIds(REC).familyId]),
        ),
      }),
      loaded,
    );
    expect(noop.counts.NOOP).toBe(3);
    // The same products with a later depth: the pinned record_sha256 differs, planned as source_revision_changed.
    const moved = structuredClone(records);
    moved[1] = withRecess(r100, { depth: 0.066 });
    const changed = planObjectImport(
      emptySnapshot({
        sourceProducts: bound,
        productIds: records.map((r) => objectIds(r).productId),
      }),
      syntheticRecLoadedSet(moved),
    );
    expect(changed.records.map((r) => [r.class, r.code])).toEqual([
      ['NOOP', null],
      ['CONFLICT', 'source_revision_changed'],
      ['NOOP', null],
    ]);
  });
  it('a recessed size whose record lost its recess, or a plain size that gained one, is a static BLOCK recess_invalid', () => {
    const bad = structuredClone(records);
    bad[0] = { ...r80, recess: undefined };
    const p = planObjectImport(emptySnapshot(), syntheticRecLoadedSet(bad, []));
    expect(p.records[0]).toMatchObject({ class: 'BLOCK', code: 'recess_invalid' });
    expect(p.records[1]).toMatchObject({ class: 'CREATE' });
    const plain = syntheticObjectRecords();
    plain[0] = { ...plain[0]!, recess: { depth: 0.02, shape: 'CIRCLE' } };
    const q = planObjectImport(emptySnapshot(), syntheticLoadedObjectSet(plain, []));
    expect(q.records[0]).toMatchObject({ class: 'BLOCK', code: 'recess_invalid' });
  });
});
