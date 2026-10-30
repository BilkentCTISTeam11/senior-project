import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { INSERT_COLUMNS, insert } from './apply.js';
import { ATTACH_BATCH_KINDS, SEED_BATCH_KINDS } from './rollback.js';
import { snapshot } from './snapshot.js';

/** CV2-05v-6a, DB-free parts (the DB proofs are in test/catalog-import.db-check.ts). */
describe('model provenance INSERT contract', () => {
  const recorder = () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        return { rows: [], rowCount: 0 };
      },
    } as unknown as pg.Client;
    return { client, calls };
  };
  const full = () =>
    Object.fromEntries(INSERT_COLUMNS.catalog_source_models.map((c) => [c, `v-${c}`]));

  it('pins product_id and the family tables', () => {
    expect(INSERT_COLUMNS.catalog_source_models).toContain('product_id');
    expect(INSERT_COLUMNS.product_families).toEqual(['id', 'vendor_id']);
    expect(INSERT_COLUMNS.product_family_members).toEqual([
      'product_id',
      'family_id',
      'label',
      'axis',
      'colour_hex',
      'is_default',
      'sort_order',
    ]);
  });

  it('writes a complete model row including product_id', async () => {
    const { client, calls } = recorder();
    await insert(client, 'catalog_source_models', full());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/^INSERT INTO "catalog_source_models" \(.*"product_id".*\)/);
    expect(calls[0]!.values).toContain('v-product_id');
  });

  it('refuses a model row without product_id, or with a column the contract does not know, before any SQL', async () => {
    const { client, calls } = recorder();
    const { product_id: _missing, ...without } = full();
    await expect(insert(client, 'catalog_source_models', without)).rejects.toThrow(
      'insert_columns_changed',
    );
    await expect(
      insert(client, 'catalog_source_models', { ...full(), surprise: 1 }),
    ).rejects.toThrow('insert_columns_changed');
    expect(calls).toEqual([]);
  });
});

describe('seed snapshot reads anchor models only (F2)', () => {
  it("filters the bound models to the source product's own product", async () => {
    const queries: string[] = [];
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as unknown as pg.Client;
    await snapshot(client);
    const models = queries.find((q) => q.includes('FROM catalog_source_models'))!;
    expect(models.replace(/\s+/g, '')).toContain('WHEREm.product_id=p.product_id');
    // exactly one model query; sibling models are read by the attach snapshot, never here
    expect(queries.filter((q) => q.includes('catalog_source_models'))).toHaveLength(1);
  });
});

describe('batch kinds', () => {
  it('keeps seed and attach paths disjoint', () => {
    expect([...SEED_BATCH_KINDS]).toEqual(['SEED', 'BULK_ABO']);
    expect([...ATTACH_BATCH_KINDS]).toEqual(['FAMILY_ATTACH']);
  });
});
