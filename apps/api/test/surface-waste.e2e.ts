import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * CV2-18 §6.2: waste_pct / pack_m2 constraints and the content-touch trigger. One transaction, rolled back at the end:
 * the database keeps no row. Every refused statement runs inside a SAVEPOINT.
 */
describe('CV2-18 surface waste and pack columns', () => {
  let db: Client;
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query('BEGIN');
    await db.query(readFileSync(join(__dirname, 'fixtures/chain-head.sql'), 'utf8'));
  });
  afterAll(async () => {
    await db.query('ROLLBACK');
    await db.end();
  });

  const refused = async (sql: string, constraint: string) => {
    await db.query('SAVEPOINT s');
    await expect(db.query(sql)).rejects.toMatchObject({ code: '23514', constraint });
    await db.query('ROLLBACK TO SAVEPOINT s');
  };
  const set = (id: string, assignments: string) =>
    `UPDATE product_surface_specs SET ${assignments} WHERE product_id = '${id}'`;
  const version = async () =>
    (
      await db.query('SELECT content_version v, content_updated_at t FROM products WHERE id = $1', [
        'chain-surf',
      ])
    ).rows[0] as { v: number; t: Date };

  it('adds both columns, NULL for the existing rows', async () => {
    const rows = (
      await db.query(
        'SELECT product_id, waste_pct, pack_m2 FROM product_surface_specs ORDER BY product_id',
      )
    ).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect([r.waste_pct, r.pack_m2]).toEqual([null, null]);
  });

  it('surface_spec_waste_range refuses 31 and -1; 0, 12.5 and 30 pass', async () => {
    await refused(set('chain-surf', 'waste_pct = 31'), 'surface_spec_waste_range');
    await refused(set('chain-surf', 'waste_pct = -1'), 'surface_spec_waste_range');
    for (const v of [0, 12.5, 30]) await db.query(set('chain-surf', `waste_pct = ${v}`));
  });

  it('surface_spec_pack_range refuses 0.05, 51 and 1.234; 1.2 passes', async () => {
    for (const v of [0.05, 51, 1.234])
      await refused(set('chain-surf', `pack_m2 = ${v}`), 'surface_spec_pack_range');
    await db.query(set('chain-surf', 'pack_m2 = 1.2'));
  });

  it('surface_spec_waste_pack_m2_only refuses a LITRE row with either column', async () => {
    await refused(set('chain-paint', 'waste_pct = 5'), 'surface_spec_waste_pack_m2_only');
    await refused(set('chain-paint', 'pack_m2 = 1.2'), 'surface_spec_waste_pack_m2_only');
    await db.query(set('chain-surf', 'waste_pct = 5, pack_m2 = 2.5'));
  });

  it('unit switch M2 -> LITRE passes only when both columns are cleared in the same statement', async () => {
    await db.query(set('chain-surf', 'waste_pct = 5, pack_m2 = 2.5'));
    await refused(
      set(
        'chain-surf',
        `price_unit = 'LITRE', paint_hex = '#aaaaaa', coverage_m2_per_litre = 10, color_map_url = NULL`,
      ),
      'surface_spec_waste_pack_m2_only',
    );
    await db.query(
      set(
        'chain-surf',
        `price_unit = 'LITRE', paint_hex = '#aaaaaa', coverage_m2_per_litre = 10, color_map_url = NULL, waste_pct = NULL, pack_m2 = NULL`,
      ),
    );
    await db.query(
      set(
        'chain-surf',
        `price_unit = 'M2', color_map_url = 'http://localhost/chain/color.jpg', paint_hex = NULL, coverage_m2_per_litre = NULL`,
      ),
    );
  });

  it('content-touch trigger: only waste_pct, only pack_m2 bump content_version; the same value does not', async () => {
    await db.query(set('chain-surf', 'waste_pct = NULL, pack_m2 = NULL'));
    const old = new Date('2020-01-01T00:00:00Z');
    const rewind = () =>
      db.query('UPDATE products SET content_updated_at = $1 WHERE id = $2', [old, 'chain-surf']);
    await rewind();
    const a = await version();
    await db.query(set('chain-surf', 'waste_pct = 12'));
    const b = await version();
    expect(b.v).toBe(a.v + 1);
    expect(b.t.getTime()).toBeGreaterThan(old.getTime());
    await db.query(set('chain-surf', 'pack_m2 = 1.5'));
    expect((await version()).v).toBe(b.v + 1);
    const c = await version();
    await db.query(set('chain-surf', 'waste_pct = 12, pack_m2 = 1.5'));
    expect((await version()).v).toBe(c.v);
  });
});
