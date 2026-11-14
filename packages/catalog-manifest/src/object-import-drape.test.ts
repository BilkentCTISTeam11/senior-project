import { describe, expect, it } from 'vitest';
import {
  OBJECT_DRAPE_RULES,
  ObjectRecordSchema,
  objectIds,
  objectRecordSha256,
  objectRecordViolations,
  objectUploadPlan,
  objectUploadPlanSha256,
  objectVerifyReport,
  objectVerifyReportSha256,
  buildObjectRecord,
  type ObjectRecord,
} from './object-import';
import { sha256 } from './identity';
import {
  SYNTHETIC_ASSETS,
  blenderSource,
  passingMeasured,
  syntheticLoadedObjectSet,
  syntheticObjectRecords,
  syntheticRecLoadedSet,
  syntheticRecRecords,
} from './testing/object-synthetic';
import type { ObjectMeasured } from './object-import';

/** CV2-24 4c: the optional drape metadata and the folded model of an object record. Plain (c1, rec) records must not move. */
const plain = syntheticObjectRecords();
const base = plain[1]!;
const DRAPE = { version: 1, side: 0.02, foot: 0.02, down: 0.02, refW: 1, refL: 2 };
const sha = (tag: string) => sha256(`fold:${tag}`);
const foldOf = (record: ObjectRecord) => ({
  primary: { sha256: sha('primary'), bytes: 4321, triangles: 3000, bounds: structuredClone(record.primary.bounds) },
  mobile: { sha256: sha('mobile'), bytes: 1234, triangles: 1500 },
});
const withDrape = (over: Partial<ObjectRecord> = {}, record: ObjectRecord = base): ObjectRecord =>
  ObjectRecordSchema.parse({ ...structuredClone(record), drape: { ...DRAPE }, fold: foldOf(record), ...over });
const measuredWithFold = (record: ObjectRecord): ObjectMeasured => {
  const m = passingMeasured(record);
  const facts = (f: { sha256: string; bytes: number; triangles: number }, path: string) => ({
    ...m.primary,
    path,
    sha256: f.sha256,
    bytes: f.bytes,
    triangles: f.triangles,
    bounds: structuredClone(record.fold!.primary.bounds),
  });
  return {
    ...m,
    fold: {
      primary: facts(record.fold!.primary, 'fold-primary.glb'),
      mobile: facts(record.fold!.mobile, 'fold-mobile.glb'),
      rederivedMobileSha256: record.fold!.mobile.sha256,
    },
  };
};

describe('CV2-24 4c drape and fold in the object record', () => {
  it('plain records are byte-identical: no drape/fold key, the same record sha and upload plan', () => {
    for (const r of plain) {
      expect(Object.keys(r)).not.toContain('drape');
      expect(Object.keys(r)).not.toContain('fold');
    }
    // Pins of the plain synthetic records (computed without drape/fold keys): a change to the plain record shape moves them.
    expect(objectRecordSha256(plain[1]!)).toBe('b2c5d5e5d23079160d7a8c2d54999eec14f471caea7c7f3b6d5de0270e73f6b6');
    expect(objectRecordSha256(plain[7]!)).toBe('fb457180ef183d2fce338947d0393fa64b07fad8136aed46f7f0fac282e5bcd7');
    expect(objectUploadPlanSha256({ records: plain })).toBe('6c045e0245977837d3d69707da511a00fb8bfd5326b5b0cc008b2b44bc9abbb4');
    expect(objectUploadPlan({ records: plain })).toHaveLength(plain.length * 4);
    expect(objectVerifyReport(syntheticLoadedObjectSet().set, 'x')).not.toHaveProperty('drapeRules');
    expect(objectVerifyReport(syntheticRecLoadedSet().set, 'x')).not.toHaveProperty('drapeRules');
  });

  it('accepts a drape with a fold, and a drape alone; the record sha changes', () => {
    const draped = withDrape();
    expect(objectRecordSha256(draped)).not.toBe(objectRecordSha256(base));
    const { fold: _fold, ...noFold } = draped;
    expect(ObjectRecordSchema.parse(noFold).fold).toBeUndefined();
  });

  it('refuses a fold without a drape and a record that is both recessed and draped', () => {
    const { drape: _d, ...foldOnly } = withDrape();
    expect(() => ObjectRecordSchema.parse(foldOnly)).toThrow(/fold_needs_drape/);
    const rec = syntheticRecRecords()[0]!;
    expect(() => withDrape({}, rec)).toThrow(/recess_and_drape/);
  });

  it.each([
    ['version 0', { version: 0 }],
    ['negative side', { side: -0.001 }],
    ['side above 0.15', { side: 0.151 }],
    ['foot above 0.15', { foot: 0.151 }],
    ['down 0', { down: 0 }],
    ['down above 0.6', { down: 0.61 }],
    ['ref below 0.5', { refW: 0.49 }],
    ['ref above 2.5', { refL: 2.51 }],
    ['NaN side', { side: Number.NaN }],
    ['Infinity down', { down: Number.POSITIVE_INFINITY }],
    ['unknown key', { extra: 1 }],
  ])('refuses %s (the SQL CHECK ranges)', (_name, over) => {
    expect(() => withDrape({ drape: { ...DRAPE, ...over } as never })).toThrow();
  });

  it('accepts the boundary values of the SQL CHECKs', () => {
    expect(() => withDrape({ drape: { version: 32767, side: 0, foot: 0.15, down: 0.6, refW: 0.5, refL: 2.5 } })).not.toThrow();
  });

  it('keys the fold by its own sha and uploads it with the mobile derivative, contentType gltf', () => {
    const draped = withDrape();
    const ids = objectIds(draped);
    expect(ids.foldPrimaryKey).toMatch(new RegExp(`/${draped.fold!.primary.sha256}\\.glb$`));
    expect(ids.foldMobileKey).toMatch(new RegExp(`/${draped.fold!.mobile.sha256}\\.glb$`));
    expect(objectIds(base).foldPrimaryKey).toBeUndefined();
    const plan = objectUploadPlan({ records: [draped] });
    expect(plan).toHaveLength(6);
    for (const key of [ids.foldPrimaryKey, ids.foldMobileKey]) {
      expect(plan.find((o) => o.key === key)).toMatchObject({ contentType: 'model/gltf-binary' });
    }
    expect(plan.find((o) => o.key === ids.foldPrimaryKey)).toMatchObject({ bytes: 4321, sha256: draped.fold!.primary.sha256 });
    expect(objectUploadPlanSha256({ records: [draped] })).not.toBe(objectUploadPlanSha256({ records: [base] }));
    // a drape record without a fold uploads exactly the plain four objects
    const { fold: _f, ...noFold } = draped;
    expect(objectUploadPlan({ records: [ObjectRecordSchema.parse(noFold)] })).toHaveLength(4);
  });

  it('the verify report embeds the drape rules only when a record carries a drape', () => {
    const set = syntheticLoadedObjectSet([withDrape()], []);
    expect(objectVerifyReport(set.set, 'x').drapeRules).toEqual(OBJECT_DRAPE_RULES);
    expect(objectVerifyReportSha256(set.set, 'x')).not.toBe(objectVerifyReportSha256(syntheticLoadedObjectSet([base], []).set, 'x'));
  });

  it('passes with the measured fold, and names every fold violation', () => {
    const r = withDrape();
    expect(objectRecordViolations(r, measuredWithFold(r))).toEqual([]);
    expect(objectRecordViolations(r, passingMeasured(r))).toEqual(['fold_missing']);
    const mutate = (f: (m: ObjectMeasured) => void) => {
      const m = measuredWithFold(r);
      f(m);
      return objectRecordViolations(r, m);
    };
    expect(mutate((m) => (m.fold!.primary.bytes += 1))).toContain('fold_primary_mismatch');
    expect(mutate((m) => (m.fold!.primary.bounds.max[0] += 0.001))).toContain('fold_primary_mismatch');
    expect(mutate((m) => (m.fold!.mobile.sha256 = sha('other')))).toContain('fold_mobile_mismatch');
    expect(mutate((m) => (m.fold!.rederivedMobileSha256 = sha('other')))).toContain('fold_mobile_derivation_mismatch');
    expect(mutate((m) => (m.fold!.primary.triangles = 3000))).not.toContain('fold_triangles');
    const big = withDrape({ fold: { ...foldOf(base), primary: { ...foldOf(base).primary, triangles: 6001 } } });
    expect(objectRecordViolations(big, measuredWithFold(big))).toContain('fold_triangles');
    const huge = withDrape({ fold: { ...foldOf(base), primary: { ...foldOf(base).primary, bounds: { min: [-1.5, 0, -0.04], max: [1.5, 0.02, 0.04] } } } });
    expect(objectRecordViolations(huge, measuredWithFold(huge))).toContain('fold_bounds');
  });

  it('prefixes the gate violations of the folded pair (origin off by more than 5 mm)', () => {
    const r = withDrape();
    const m = measuredWithFold(r);
    m.fold!.primary.bounds = { min: [-0.044, 0, -0.05], max: [0.056, 0.035, 0.05] };
    r.fold!.primary.bounds = structuredClone(m.fold!.primary.bounds);
    expect(objectRecordViolations(r, m)).toContain('fold_primary_origin');
  });

  it('drape_invalid when the numbers do not fit the measured model (2 side < width, foot < depth, down < height)', () => {
    for (const bad of [{ side: 0.06 }, { foot: 0.11 }, { down: 0.04 }]) {
      const r = withDrape({ drape: { ...DRAPE, ...bad } });
      expect(objectRecordViolations(r, measuredWithFold(r)), JSON.stringify(bad)).toContain('drape_invalid');
    }
  });

  it('buildObjectRecord carries the facts it is given and nothing else', () => {
    const asset = SYNTHETIC_ASSETS[1]!;
    const plainRecord = buildObjectRecord(asset, blenderSource());
    expect(plainRecord).not.toHaveProperty('drape');
    const record = buildObjectRecord({ ...asset, drape: { ...DRAPE }, fold: foldOf(plainRecord) }, blenderSource());
    expect(record.drape).toEqual(DRAPE);
    expect(record.fold!.primary.sha256).toBe(sha('primary'));
  });
});
