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
  OBJECT_FAMILY_ORDER,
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
  objectCutoutTooSmall,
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
const REC_A = 'renoda-blender:spot-rec';
const REC_B = 'renoda-blender:spot-rec-deep';
const records = syntheticRecRecords();
const loaded = syntheticRecLoadedSet();
const [r80, r100, r120, , , d60, d75, d90, d110] = records as ObjectRecord[] as [
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
  ObjectRecord,
];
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

describe('CV2-04g S3 size table, listing and prices (rev 6 §6.1)', () => {
  it('pins nine sizes in two SIZE families: A Ø80/100/120/150/200 (default Ø100), B cut-out Ø60/75/90/110 (default Ø75, ring = cut-out + 16)', () => {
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
        r.recess!.depthMm,
        r.recess!.cutMm,
        r.recess!.ringMm,
        r.recess!.lensAboveMm,
      ]),
    ).toEqual([
      ['spot-rec-80', REC_A, 'recessed', 80, 60, 52, 8, 700, 200, false, 57, 64, 80, 8],
      ['spot-rec-100', REC_A, 'recessed', 100, 68, 70, 12, 1000, 250, true, 65, 84, 100, 10],
      ['spot-rec-120', REC_A, 'recessed', 120, 72, 88, 16, 1400, 350, false, 69, 104, 120, 12],
      ['spot-rec-150', REC_A, 'recessed', 150, 76, 114, 22, 2000, 550, false, 73, 134, 150, 14],
      ['spot-rec-200', REC_A, 'recessed', 200, 80, 158, 30, 3000, 800, false, 77, 184, 200, 16],
      ['spot-recd-60', REC_B, 'recessed-deep', 60, 88, 46, 5, 400, 100, false, 85, 60, 76, 60],
      ['spot-recd-75', REC_B, 'recessed-deep', 75, 98, 61, 7, 600, 150, true, 95, 75, 91, 70],
      ['spot-recd-90', REC_B, 'recessed-deep', 90, 108, 76, 9, 800, 200, false, 105, 90, 106, 85],
      [
        'spot-recd-110',
        REC_B,
        'recessed-deep',
        110,
        123,
        96,
        13,
        1200,
        300,
        false,
        120,
        110,
        126,
        100,
      ],
    ]);
    for (const r of OBJECT_SIZE_TABLE_REC) {
      expect(r.price, r.assetId).toBe(objectPrice(r.lumen));
      // depth = H − t; cut-out = ring − 2 × 8 mm lip; no cut-out under the 50 mm floor; depth never above 0.12.
      expect(r.recess!.depthMm).toBe(r.heightMm - r.recess!.flangeMm);
      expect(r.recess!.cutMm).toBe(r.recess!.ringMm - 2 * OBJECT_RECESS_RULES.lipM * 1000);
      expect(r.recess!.cutMm).toBeGreaterThanOrEqual(OBJECT_RECESS_RULES.minCutoutM * 1000);
      expect(r.recess!.depthMm).toBeLessThanOrEqual(120);
      // Family A nominal = ring Ø; Family B nominal = cut-out Ø.
      expect(r.diameterMm).toBe(r.profile === 'recessed-deep' ? r.recess!.cutMm : r.recess!.ringMm);
      if (r.profile === 'recessed-deep') {
        // The lens is deep in the can: 60-100 mm above the plane and at least 10 mm under the top.
        expect(r.recess!.lensAboveMm).toBeGreaterThanOrEqual(60);
        expect(r.recess!.lensAboveMm).toBeLessThanOrEqual(100);
        expect(r.heightMm - (r.recess!.flangeMm + r.recess!.lensAboveMm)).toBeGreaterThanOrEqual(
          10,
        );
      } else {
        // Family A fits a flat ceiling (0.08 available).
        expect(r.recess!.depthMm).toBeLessThan(80);
      }
    }
    expect([200, 250, 350, 550, 800, 100, 150, 200, 300]).toEqual(
      OBJECT_SIZE_TABLE_REC.map((r) => r.price),
    );
    expect(
      Object.isFrozen(OBJECT_SIZE_TABLE_REC) && Object.isFrozen(OBJECT_SIZE_TABLE_REC[0]!.recess),
    ).toBe(true);
    // The c1 table is untouched: nine rows, no recess.
    expect(OBJECT_SIZE_TABLE).toHaveLength(9);
    expect(OBJECT_SIZE_TABLE.some((r) => r.recess)).toBe(false);
  });
  it('the 50 mm cut-out floor: ring 65 (cut-out 49) is too small, ring 66 (50) passes; synthetic, no real product reaches it', () => {
    expect(objectCutoutTooSmall(0.065)).toBe(true);
    expect(objectCutoutTooSmall(0.066)).toBe(false);
    expect(OBJECT_SIZE_TABLE_REC.every((r) => !objectCutoutTooSmall(r.recess!.ringMm / 1000))).toBe(
      true,
    );
    // The verify rule: a record whose ring gives a 49 mm cut-out is recess_invalid (the pinned row does not match either).
    expect(
      objectRecessViolations(
        { ...d60, dims: { ...d60.dims, width: 0.065, depth: 0.065 } },
        passingMeasured(d60),
      ),
    ).toContain('recess_invalid');
  });
  it('mirrors the nine lumens in OBJECT_LUMEN_BY_ASSET (the scene-engine mirror test pins the product ids)', () => {
    expect(OBJECT_SIZE_TABLE_REC.map((r) => OBJECT_LUMEN_BY_ASSET[r.assetId])).toEqual([
      700, 1000, 1400, 2000, 3000, 400, 600, 800, 1200,
    ]);
    expect(Object.keys(OBJECT_LUMEN_BY_ASSET)).toHaveLength(18);
  });
  it('listing A: "Gömme Downlight LED Ø<ring>"; B: "Derin Işık Kesici Gömme Spot Ø<cut-out>" with the ring, depth and "asma tavan gerektirir"; never the legacy name, no photometrics', () => {
    for (const row of OBJECT_SIZE_TABLE_REC) {
      const l = objectListingFor(row);
      const text = `${l.nameTr} ${l.descriptionTr}`;
      expect(l.descriptionTr).toContain(`montaj deliği Ø${row.recess!.cutMm} mm`);
      expect(l.descriptionTr).toContain('gömme spot');
      expect(l.descriptionTr).toContain('Fiyat tahminidir');
      expect(text.toLowerCase()).not.toContain('gömme led spot');
      expect(text).not.toMatch(/\blm\b|lümen|CRI|\d K\b/);
      expect([l.categorySlug, l.mount]).toEqual(['spot', 'ceiling']);
      if (row.profile === 'recessed-deep') {
        expect(l.nameTr).toBe(`Derin Işık Kesici Gömme Spot Ø${row.diameterMm}`);
        expect(l.descriptionTr).toContain(`dış halka Ø${row.recess!.ringMm} mm`);
        expect(l.descriptionTr).toContain(`derinlik ${row.recess!.depthMm} mm`);
        expect(l.descriptionTr).toContain('asma tavan gerektirir');
      } else {
        expect(l.nameTr).toBe(`Gömme Downlight LED Ø${row.diameterMm}`);
        expect(l.descriptionTr).toContain(`Ø ${row.diameterMm} × ${row.heightMm} mm`);
        expect(l.descriptionTr).not.toContain('asma tavan');
      }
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
      expect(a.kind).toBe(row.profile === 'recessed-deep' ? 'spot_recessed_deep' : 'spot_recessed');
      expect([
        mm(a.build.ringDiameter!),
        mm(a.build.height!),
        mm(a.build.flange!),
        mm(a.build.glowDiameter!),
      ]).toEqual([row.recess!.ringMm, row.heightMm, row.recess!.flangeMm, row.glowMm]);
      expect(mm(a.build.recessDepth!)).toBe(row.recess!.depthMm);
      expect(mm(a.build.cutDiameter!)).toBe(row.recess!.cutMm);
      expect(mm(a.build.glowAbovePlane!)).toBe(row.recess!.lensAboveMm);
      expect([a.photometry.watts, a.photometry.lumen]).toEqual([row.watts, row.lumen]);
      expect(a.listing).toEqual(objectListingFor(row));
    });
  });
});

describe('CV2-04g S3 records, families and set (rev 6 §6.1)', () => {
  it('builds nine SPOT/CEILING records carrying recess {depth, CIRCLE}, priced per spec; width = the ring Ø', () => {
    expect(records.map((r) => [r.assetId, r.price, r.recess, r.dims.width, r.dims.height])).toEqual(
      [
        ['spot-rec-80', 200, { depth: 0.057, shape: 'CIRCLE' }, 0.08, 0.06],
        ['spot-rec-100', 250, { depth: 0.065, shape: 'CIRCLE' }, 0.1, 0.068],
        ['spot-rec-120', 350, { depth: 0.069, shape: 'CIRCLE' }, 0.12, 0.072],
        ['spot-rec-150', 550, { depth: 0.073, shape: 'CIRCLE' }, 0.15, 0.076],
        ['spot-rec-200', 800, { depth: 0.077, shape: 'CIRCLE' }, 0.2, 0.08],
        ['spot-recd-60', 100, { depth: 0.085, shape: 'CIRCLE' }, 0.076, 0.088],
        ['spot-recd-75', 150, { depth: 0.095, shape: 'CIRCLE' }, 0.091, 0.098],
        ['spot-recd-90', 200, { depth: 0.105, shape: 'CIRCLE' }, 0.106, 0.108],
        ['spot-recd-110', 300, { depth: 0.12, shape: 'CIRCLE' }, 0.126, 0.123],
      ],
    );
    for (const r of records)
      expect([r.categorySlug, r.mount, r.anchorType, r.fixtureType]).toEqual([
        'spot',
        'ceiling',
        'CEILING',
        'SPOT',
      ]);
  });
  it('two families, A then B (A the canary): anchors Ø100 and Ø75, sort order by diameter, labels Ø<nominal> mm, SIZE axis, one rec set id', () => {
    expect(loaded.set.setId).toBe(OBJECT_SET_ID_REC);
    expect(loaded.set.families).toEqual([
      {
        familyKey: REC_A,
        axis: 'SIZE',
        anchorAssetId: 'spot-rec-100',
        members: [
          { assetId: 'spot-rec-80', label: 'Ø80 mm', sortOrder: 0 },
          { assetId: 'spot-rec-100', label: 'Ø100 mm', sortOrder: 1 },
          { assetId: 'spot-rec-120', label: 'Ø120 mm', sortOrder: 2 },
          { assetId: 'spot-rec-150', label: 'Ø150 mm', sortOrder: 3 },
          { assetId: 'spot-rec-200', label: 'Ø200 mm', sortOrder: 4 },
        ],
      },
      {
        familyKey: REC_B,
        axis: 'SIZE',
        anchorAssetId: 'spot-recd-75',
        members: [
          { assetId: 'spot-recd-60', label: 'Ø60 mm', sortOrder: 0 },
          { assetId: 'spot-recd-75', label: 'Ø75 mm', sortOrder: 1 },
          { assetId: 'spot-recd-90', label: 'Ø90 mm', sortOrder: 2 },
          { assetId: 'spot-recd-110', label: 'Ø110 mm', sortOrder: 3 },
        ],
      },
    ]);
    for (const f of loaded.set.families)
      expect(expectedFamilyMembers(f, records).filter((m) => m.isDefault)).toHaveLength(1);
    expect(objectFamiliesOf(records)).toEqual(loaded.set.families);
    // 9 x (GLB + mobile derivative + 2 renders) = 36 objects in the upload plan.
    expect(objectVerifyReport(loaded.set, loaded.setSha256).objects).toHaveLength(36);
    expect(objectVerifyReport(loaded.set, loaded.setSha256).families.map((f) => f.members)).toEqual(
      [5, 4],
    );
  });
  it('the family order is the RELATIVE order of OBJECT_FAMILY_ORDER: B before A is refused, either family alone loads', () => {
    expect(OBJECT_FAMILY_ORDER).toEqual([
      'renoda-blender:spot-slim',
      'renoda-blender:spot-cyl',
      REC_A,
      REC_B,
    ]);
    expect(code(() => syntheticRecLoadedSet(records, [...loaded.set.families].reverse()))).toBe(
      'object_family_invalid:order',
    );
    expect(code(() => syntheticRecLoadedSet(records, [loaded.set.families[1]!]))).toBe('no error');
    expect(code(() => syntheticRecLoadedSet(records, [loaded.set.families[0]!]))).toBe('no error');
  });
  it('family verify rules hold with all nine: sizes strictly increasing, prices non-decreasing (200/250/350/550/800 and 100/150/200/300)', () => {
    expect(() => loadObjectSetUnpinned(syntheticRecSetBytes())).not.toThrow();
    const cheap = structuredClone(records);
    cheap[4]!.price = 300;
    expect(code(() => syntheticRecLoadedSet(cheap))).toBe('object_family_invalid:price_order');
    const cheapB = structuredClone(records);
    cheapB[8]!.price = 100;
    expect(code(() => syntheticRecLoadedSet(cheapB))).toBe('object_family_invalid:price_order');
    const swapped = structuredClone(records);
    swapped[2]!.dims.width = 0.09;
    expect(code(() => syntheticRecLoadedSet(swapped))).toBe('object_family_invalid:size_order');
    const swappedB = structuredClone(records);
    swappedB[7]!.dims.width = 0.08;
    expect(code(() => syntheticRecLoadedSet(swappedB))).toBe('object_family_invalid:size_order');
  });
  it('the recess field is part of record_sha256: a depth or shape change moves it, and the set pin, and the verify report', () => {
    const base = objectRecordSha256(r100);
    expect(objectRecordSha256(withRecess(r100, { depth: 0.066 }))).not.toBe(base);
    expect(objectRecordSha256({ ...r100, recess: undefined })).not.toBe(base);
    const moved = structuredClone(records);
    moved[6] = withRecess(d75, { depth: 0.096 });
    const other = syntheticRecLoadedSet(moved);
    expect(other.setSha256).not.toBe(loaded.setSha256);
    expect(other.verifyReportSha256).not.toBe(loaded.verifyReportSha256);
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
      minCutoutM: 0.05,
      deepLensMinM: 0.06,
      deepLensMaxM: 0.1,
    });
    const c1 = syntheticLoadedObjectSet();
    expect('recessRules' in objectVerifyReport(c1.set, c1.setSha256)).toBe(false);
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
    expect(loadObjectSet(syntheticRecSetBytes(), pin, 'rec').set.records).toHaveLength(9);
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
  it('the rec pin is the frozen 2026-11-08 set; the embedded copy follows the data file (or is null)', () => {
    const file = new URL('../data/object-set-cv216-04g.json', import.meta.url);
    if (existsSync(file)) {
      expect(OBJECT_SET_REC_BYTES).toBe(readFileSync(file, 'utf8'));
      expect(sha256(OBJECT_SET_REC_BYTES!)).toBe(OBJECT_SET_PINS.rec.setSha256);
      // Frozen 2026-11-08 from the owner-approved ai-server run (paramsSha256 fffcc405...).
      expect(OBJECT_SET_PINS.rec).toEqual({
        setSha256: '8ca269d4c5b4a5128261c6600b2a57f57ef32e68c4e86a5572b076cbf5abfe03',
        verifyReportSha256: 'ed64f71e1bcb63109717bd53b8da2c7706bc1612578fc1c68a0f30091197c420',
      });
      expect(loadObjectWave('rec').verifyReportSha256).toBe(OBJECT_SET_PINS.rec.verifyReportSha256);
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
    expect(c1).toContain(
      `rec: { setSha256: '${OBJECT_SET_PINS.rec.setSha256}', verifyReportSha256: '${OBJECT_SET_PINS.rec.verifyReportSha256}' },`,
    );
    expect(code(() => pinObjectSetSource('no marker', a, b, 'rec'))).toBe('pin_marker_missing');
  });
});

describe('CV2-04g S3 verify rules recess_invalid and cavity_open (rev 6 §6.1)', () => {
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
  it('passes for the nine sizes of both families', () => {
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
  it('Family B: depth 0.085-0.120 is valid, the pinned ring and cut-out are enforced, a wrong ring is recess_invalid', () => {
    for (const r of [d60, d75, d90, d110]) expect(violations(r), r.assetId).toEqual([]);
    expect(violations(withRecess(d110, { depth: 0.12 }))).toEqual([]);
    expect(violations(withRecess(d110, { depth: 0.1215 }))).toEqual(['recess_invalid']);
    // ring = cut-out + 16: a Ø75 model with a Ø86 ring is not the pinned size.
    expect(violations({ ...d75, dims: { ...d75.dims, width: 0.086, depth: 0.086 } })).toContain(
      'recess_invalid',
    );
  });
  it('the lens: above the plane at the pinned height; Family B 60-100 mm up and at least 10 mm under the can top', () => {
    const lens = (r: ObjectRecord, y: number | null) => (m: ReturnType<typeof passingMeasured>) => {
      m.cavity = { ...syntheticCavity(r), lensY: y };
    };
    expect(violations(r100, lens(r100, null))).toEqual(['cavity_open']);
    expect(violations(r100, lens(r100, 0.003))).toEqual(['cavity_open']); // not above the plane
    expect(violations(r100, lens(r100, 0.003 + 0.02))).toEqual(['cavity_open']); // not the pinned 10 mm
    expect(violations(d75, lens(d75, 0.003 + 0.07))).toEqual([]);
    expect(violations(d75, lens(d75, 0.003 + 0.05))).toEqual(['cavity_open']); // too shallow for Family B
    expect(violations(d75, lens(d75, 0.003 + 0.09))).toEqual(['cavity_open']); // not the pinned 70 mm
    // Within 10 mm of the top: Ø110 lens at 100 mm up is 20 mm under the top (passes), a lens at 118 mm up is not under the top clearance.
    expect(violations(d110, lens(d110, 0.003 + 0.1))).toEqual([]);
    expect(violations(d110, lens(d110, 0.003 + 0.118))).toEqual(['cavity_open']);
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
    // Family B (ring = cut-out + 16): the can radius, the ring step and the same silhouette rules hold with the smaller rings.
    // Ø75: ring 91 (R 45.5), cut R 37.5 -> can R >= 41.5 passes, 41.4 does not.
    expect(violations(d75, (m) => (m.cavity = cap(d75, 0.0415)))).toEqual([]);
    expect(violations(d75, (m) => (m.cavity = cap(d75, 0.0414)))).toEqual(['cavity_open']);
    expect(violations(d60, noWall)).toEqual(['cavity_open']);
    expect(violations(d110, wrongStep)).toEqual(['cavity_open']);
    expect(
      violations(d90, (m) => {
        m.cavity!.levels = m.cavity!.levels.map((l) =>
          l.radius === 0.053 ? { ...l, radius: 0.05 } : l,
        );
      }),
    ).toEqual(['cavity_open']);
    // Both failures at once report both codes, in order.
    expect(violations({ ...r100, recess: undefined }, (m) => (m.cavity = null))).toEqual([
      'recess_invalid',
      'cavity_open',
    ]);
  });
});

describe('CV2-04g S3 plan (two families: A canary chunk 0, B chunk 1)', () => {
  const bound = () =>
    Object.fromEntries(
      records.map((r) => [
        r.productKey,
        { id: 'sp', productId: objectIds(r).productId, recordSha256: objectRecordSha256(r) },
      ]),
    );
  it('nine CREATE records and two CREATE families, A in chunk 0 (canary) and B in chunk 1; NOOP on the same record_sha256; CONFLICT when a depth changed', () => {
    const empty = planObjectImport(emptySnapshot(), loaded);
    expect(empty.setId).toBe(OBJECT_SET_ID_REC);
    expect(empty.counts).toEqual({ CREATE: 9, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(empty.familyCounts.CREATE).toBe(2);
    expect(empty.chunks).toBe(2);
    expect(empty.records.map((r) => r.chunk)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(empty.families.map((f) => [f.familyKey, f.chunk, f.anchorProductKey])).toEqual([
      [REC_A, 0, 'renoda-blender:spot-rec-100'],
      [REC_B, 1, 'renoda-blender:spot-recd-75'],
    ]);
    const states = Object.fromEntries(
      loaded.set.families.map((f) => {
        const anchor = records.find((r) => r.assetId === f.anchorAssetId)!;
        return [
          f.familyKey,
          {
            source: {
              id: objectFamilyIds(f.familyKey).sourceFamilyId,
              familyId: objectFamilyIds(f.familyKey).familyId,
              anchorProductId: objectIds(anchor).productId,
            },
            members: expectedFamilyMembers(f, records),
          },
        ];
      }),
    );
    const noop = planObjectImport(
      emptySnapshot({
        sourceProducts: bound(),
        productIds: records.map((r) => objectIds(r).productId),
        families: states,
        memberFamilies: Object.fromEntries(
          loaded.set.families.flatMap((f) =>
            expectedFamilyMembers(f, records).map((m) => [
              m.productId,
              objectFamilyIds(f.familyKey).familyId,
            ]),
          ),
        ),
      }),
      loaded,
    );
    expect(noop.counts.NOOP).toBe(9);
    expect(noop.familyCounts.NOOP).toBe(2);
    const moved = structuredClone(records);
    moved[1] = withRecess(r100, { depth: 0.066 });
    moved[7] = withRecess(d90, { depth: 0.106 });
    const changed = planObjectImport(
      emptySnapshot({
        sourceProducts: bound(),
        productIds: records.map((r) => objectIds(r).productId),
      }),
      syntheticRecLoadedSet(moved),
    );
    expect(changed.records.map((r) => [r.class, r.code])).toEqual([
      ['NOOP', null],
      ['CONFLICT', 'source_revision_changed'],
      ['NOOP', null],
      ['NOOP', null],
      ['NOOP', null],
      ['NOOP', null],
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
