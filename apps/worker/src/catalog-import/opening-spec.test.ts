import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import {
  OPENING_FRAME_DEPTH,
  OPENING_WALL_THICKNESS,
  OPENING_WINDOW_SILL_INWARD_REACH,
  openingSpecOf,
} from '@keyif/catalog-manifest';
import {
  OPENING_FRAME_DEPTH as SCENE_FRAME_DEPTH,
  WALL_THICKNESS,
  WINDOW_SILL_INWARD_REACH,
} from '@keyif/scene-engine';
import { KIND_INSERT_COLUMNS, insert } from './apply.js';

function fakeClient() {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows: [], rowCount: 1 };
    },
  } as unknown as pg.Client;
  return { client, calls };
}

describe('CV2-16d1-lite opening spec writer (seed path)', () => {
  it('writes only product_id, opening_type and operation through its own contract', async () => {
    expect(KIND_INSERT_COLUMNS['product_opening_specs:seed']).toEqual([
      'product_id',
      'opening_type',
      'operation',
    ]);
    const { client, calls } = fakeClient();
    await insert(
      client,
      'product_opening_specs',
      { product_id: 'p', opening_type: 'DOOR', operation: 'SINGLE_LEAF' },
      'product_opening_specs:seed',
    );
    expect(calls[0]!.sql).toBe(
      'INSERT INTO "product_opening_specs" ("product_id","opening_type","operation") VALUES ($1,$2,$3)',
    );
    expect(calls[0]!.values).toEqual(['p', 'DOOR', 'SINGLE_LEAF']);
  });

  it('refuses the 16d0a columns and any column drift', async () => {
    const { client, calls } = fakeClient();
    const row = { product_id: 'p', opening_type: 'DOOR', operation: 'SINGLE_LEAF' };
    for (const extra of [{ sill_height: 0 }, { clear_width: 0.9 }]) {
      await expect(
        insert(client, 'product_opening_specs', { ...row, ...extra }, 'product_opening_specs:seed'),
      ).rejects.toThrow('insert_columns_changed');
    }
    await expect(
      insert(
        client,
        'product_opening_specs',
        { product_id: 'p', opening_type: 'DOOR' },
        'product_opening_specs:seed',
      ),
    ).rejects.toThrow('insert_columns_changed');
    // The contract belongs to its table.
    await expect(insert(client, 'products', row, 'product_opening_specs:seed')).rejects.toThrow(
      'insert_columns_changed',
    );
    expect(calls).toHaveLength(0);
  });

  it('the writer decision: kapi/pencere get a row, cam-bolme and every other leaf none, a wrong mapping throws', () => {
    expect(
      openingSpecOf({
        categorySlug: 'kapi',
        mount: 'wall',
        anchorType: 'WALL',
        opening: { type: 'DOOR', operation: 'SLIDING' },
      }),
    ).toEqual({ openingType: 'DOOR', operation: 'SLIDING' });
    expect(
      openingSpecOf({ categorySlug: 'cam-bolme', mount: 'floor', anchorType: 'FLOOR' }),
    ).toBeNull();
    expect(() =>
      openingSpecOf({
        categorySlug: 'kapi',
        mount: 'floor',
        anchorType: 'FLOOR',
        opening: { type: 'DOOR', operation: 'SLIDING' },
      }),
    ).toThrow('opening_spec_anchor_not_wall');
  });
});

describe('CV2-16d1-lite constants copied from the scene engine', () => {
  it('equal the scene-engine exports (extrude.ts WALL_THICKNESS, geometry.ts OPENING_FRAME_DEPTH and WINDOW_SILL_INWARD_REACH)', () => {
    expect(OPENING_WALL_THICKNESS).toBe(WALL_THICKNESS);
    expect(OPENING_FRAME_DEPTH).toBe(SCENE_FRAME_DEPTH);
    expect(OPENING_WINDOW_SILL_INWARD_REACH).toBeCloseTo(WINDOW_SILL_INWARD_REACH, 12);
  });
});
