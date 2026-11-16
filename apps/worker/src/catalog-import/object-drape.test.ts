import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import {
  ObjectRecordSchema,
  loadObjectSet,
  objectIds,
  type ObjectRecord,
} from '@keyif/catalog-manifest/object-import';
import { INSERT_COLUMNS, KIND_INSERT_COLUMNS, insert } from './apply.js';
import { insertObjectRecord, objectDrapeColumnProblems } from './object.js';

/** CV2-24 4c: the importer writes the drape and fold columns through their own named contract; reports compare them. */
const base = loadObjectSet().set.records[1]!;
const sha = (c: string) => c.repeat(64);
const DRAPE = { version: 1, side: 0.02, foot: 0.02, down: 0.02, refW: 1, refL: 2 };
const fold = (record: ObjectRecord) => ({
  primary: { sha256: sha('a'), bytes: 4321, triangles: 3000, bounds: { min: [-0.04, 0, -0.05] as [number, number, number], max: [0.04, 0.02, 0.05] as [number, number, number] } },
  mobile: { sha256: sha('b'), bytes: 1234, triangles: 1500 },
  _: record.assetId,
});
const make = (withFold: boolean): ObjectRecord => {
  const { _, ...f } = fold(base);
  void _;
  return ObjectRecordSchema.parse({ ...structuredClone(base), drape: { ...DRAPE }, ...(withFold ? { fold: f } : {}) });
};
const DRAPE_COLUMNS = [
  'drape_version', 'drape_side', 'drape_foot', 'drape_down', 'drape_ref_w', 'drape_ref_l',
  'fold_glb_url', 'fold_mobile_glb_url', 'fold_bounds_width', 'fold_bounds_depth', 'fold_bounds_height', 'fold_triangle_count', 'fold_file_size',
];

function capture() {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = { query: async (sql: string, values: unknown[] = []) => void calls.push({ sql, values }) } as unknown as pg.Client;
  return { calls, client };
}
const write = async (record: ObjectRecord) => {
  const { calls, client } = capture();
  const ids = objectIds(record);
  await insertObjectRecord(client, {
    record,
    planRecord: { productId: ids.productId, slug: ids.slug, recordSha256: 'x'.repeat(64) } as never,
    batchId: 'b',
    vendorId: 'v',
    categoryId: 'c',
    url: (key) => `https://assets.example/${key}`,
  });
  const assetCall = calls.find((c) => c.sql.startsWith('INSERT INTO "assets_3d"'))!;
  return { calls, assetCall, ids, byName: columnsOf(assetCall) };
};
/** column name -> bound value (a column filled from SQL, like updated_at, is absent). */
const columnsOf = (call: { sql: string; values: unknown[] }) => {
  const m = /^INSERT INTO "assets_3d" \((.*)\) VALUES \((.*)\)$/.exec(call.sql)!;
  const names = m[1]!.split(',').map((n) => n.replace(/"/g, ''));
  const slots = m[2]!.split(',');
  const out = new Map<string, unknown>();
  names.forEach((n, i) => {
    const slot = /^\$(\d+)$/.exec(slots[i]!.trim());
    if (slot) out.set(n, call.values[Number(slot[1]) - 1]);
  });
  return out;
};

describe('assets_3d:object-drape contract', () => {
  it('is the base columns plus all thirteen drape and fold columns, in that order', () => {
    expect(KIND_INSERT_COLUMNS['assets_3d:object-drape']).toEqual([...INSERT_COLUMNS.assets_3d, ...DRAPE_COLUMNS]);
    expect(DRAPE_COLUMNS).toHaveLength(13);
  });
  it('the base contract and the recess contract refuse the drape columns; the drape contract refuses a missing fold column', async () => {
    const { client } = capture();
    const row = Object.fromEntries([...INSERT_COLUMNS.assets_3d, ...DRAPE_COLUMNS].map((n) => [n, null]));
    await insert(client, 'assets_3d', row, 'assets_3d:object-drape');
    await expect(insert(client, 'assets_3d', row)).rejects.toThrow('insert_columns_changed');
    await expect(insert(client, 'assets_3d', row, 'assets_3d:object-recess')).rejects.toThrow('insert_columns_changed');
    const { fold_file_size: _x, ...partial } = row;
    await expect(insert(client, 'assets_3d', partial, 'assets_3d:object-drape')).rejects.toThrow('insert_columns_changed');
  });
});

describe('insertObjectRecord with drape', () => {
  it('writes the drape numbers and the folded model columns through the named contract', async () => {
    const record = make(true);
    const { assetCall, ids, byName } = await write(record);
    expect(assetCall.sql).toContain('"drape_version"');
    expect(byName.get('drape_version')).toBe(1);
    expect(byName.get('drape_down')).toBe(0.02);
    expect(byName.get('drape_ref_l')).toBe(2);
    expect(byName.get('fold_glb_url')).toBe(`https://assets.example/${ids.foldPrimaryKey}`);
    expect(byName.get('fold_mobile_glb_url')).toBe(`https://assets.example/${ids.foldMobileKey}`);
    expect(byName.get('fold_bounds_width')).toBeCloseTo(0.08, 12);
    expect(byName.get('fold_bounds_height')).toBeCloseTo(0.02, 12);
    expect(byName.get('fold_bounds_depth')).toBeCloseTo(0.1, 12);
    expect(byName.get('fold_triangle_count')).toBe(3000);
    expect(byName.get('fold_file_size')).toBe(4321);
  });
  it('a drape without a fold writes all thirteen columns with the fold ones null', async () => {
    const { byName } = await write(make(false));
    expect(byName.get('drape_version')).toBe(1);
    for (const n of DRAPE_COLUMNS.slice(6)) expect(byName.get(n), n).toBeNull();
  });
  it('a plain record keeps the base contract (no drape column is written)', async () => {
    const { assetCall } = await write(base);
    expect(assetCall.sql).not.toMatch(/drape_|fold_/);
    expect(assetCall.values).toHaveLength(INSERT_COLUMNS.assets_3d.length - 1); // updated_at comes from SQL
  });
});

describe('objectDrapeColumnProblems (report)', () => {
  const record = make(true);
  const ids = objectIds(record);
  const good = () => ({
    drape_version: 1, drape_side: 0.02, drape_foot: 0.02, drape_down: 0.02, drape_ref_w: 1, drape_ref_l: 2,
    fold_glb_url: `https://x/${ids.foldPrimaryKey}`, fold_mobile_glb_url: `https://x/${ids.foldMobileKey}`,
    fold_bounds_width: 0.08, fold_bounds_depth: 0.1, fold_bounds_height: 0.02, fold_triangle_count: 3000, fold_file_size: 4321,
  });
  it('is clean for matching columns', () => expect(objectDrapeColumnProblems(record, ids, good())).toEqual([]));
  it('flags a missing drape, a changed number, a wrong fold url and a lost fold', () => {
    expect(objectDrapeColumnProblems(record, ids, { ...good(), drape_version: null })).toContain('drape_columns');
    expect(objectDrapeColumnProblems(record, ids, { ...good(), drape_down: 0.03 })).toContain('drape_columns');
    expect(objectDrapeColumnProblems(record, ids, { ...good(), fold_glb_url: 'https://x/other.glb' })).toContain('fold_columns');
    expect(objectDrapeColumnProblems(record, ids, { ...good(), fold_file_size: null })).toContain('fold_columns');
    expect(objectDrapeColumnProblems(record, ids, null)).toEqual(['drape_columns', 'fold_columns']);
  });
  it('a plain record must have every drape and fold column null', () => {
    const plainIds = objectIds(base);
    const empty = Object.fromEntries(DRAPE_COLUMNS.map((n) => [n, null]));
    expect(objectDrapeColumnProblems(base, plainIds, empty)).toEqual([]);
    expect(objectDrapeColumnProblems(base, plainIds, { ...empty, drape_version: 1 })).toEqual(['drape_unexpected']);
  });
  it('a drape without a fold requires null fold columns', () => {
    const noFold = make(false);
    const empty = Object.fromEntries(DRAPE_COLUMNS.slice(6).map((n) => [n, null]));
    expect(objectDrapeColumnProblems(noFold, objectIds(noFold), { ...good(), ...empty })).toEqual([]);
    expect(objectDrapeColumnProblems(noFold, objectIds(noFold), good())).toEqual(['fold_columns']);
  });
});

describe('measureObject with a folded pair', () => {
  it('measures the fold bytes and re-derives the folded mobile from the folded primary', async () => {
    const { measureObject } = await import('./object.js');
    const { spotGlb } = await import('./testing/object-fixtures.js');
    const { sha256 } = await import('@keyif/catalog-manifest');
    const { buildMobile, MOBILE_DERIVATION_BUDGET } = await import('./derive-mobile.js');
    const primary = await spotGlb({ diameter: 0.1, height: 0.035 });
    const foldPrimary = await spotGlb({ diameter: 0.08, height: 0.02 });
    const foldMobile = await buildMobile(foldPrimary, MOBILE_DERIVATION_BUDGET);
    const mobile = await buildMobile(primary, MOBILE_DERIVATION_BUDGET);
    const m = await measureObject({ primary, mobile, images: [], fold: { primary: foldPrimary, mobile: foldMobile } });
    expect(m.fold!.primary.sha256).toBe(sha256(foldPrimary));
    expect(m.fold!.mobile.sha256).toBe(sha256(foldMobile));
    expect(m.fold!.rederivedMobileSha256).toBe(sha256(foldMobile));
    // without a fold nothing is measured, so a plain record's measured facts are unchanged
    expect((await measureObject({ primary, mobile, images: [] })).fold).toBeUndefined();
  });
});
