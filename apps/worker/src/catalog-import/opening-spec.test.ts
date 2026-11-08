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

describe('CV2-16d1 opening spec writer (seed path)', () => {
  const COLUMNS = [
    'product_id',
    'opening_type',
    'operation',
    'clear_width',
    'clear_height',
    'sill_height',
    'slide_depth',
    'stack_hint',
  ];
  const row = {
    product_id: 'p',
    opening_type: 'DOOR',
    operation: 'SINGLE_LEAF',
    clear_width: 0.9,
    clear_height: 2.1,
    sill_height: 0,
    slide_depth: null,
    stack_hint: null,
  };
  it('writes the type, operation and the five 16d0a columns through its own contract', async () => {
    expect(KIND_INSERT_COLUMNS['product_opening_specs:seed']).toEqual(COLUMNS);
    const { client, calls } = fakeClient();
    await insert(client, 'product_opening_specs', row, 'product_opening_specs:seed');
    expect(calls[0]!.sql).toBe(
      'INSERT INTO "product_opening_specs" ("product_id","opening_type","operation","clear_width","clear_height","sill_height","slide_depth","stack_hint") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    );
    expect(calls[0]!.values).toEqual(['p', 'DOOR', 'SINGLE_LEAF', 0.9, 2.1, 0, null, null]);
  });

  it('refuses any column drift (a missing or an extra column)', async () => {
    const { client, calls } = fakeClient();
    const { sill_height: _drop, ...missing } = row;
    void _drop;
    for (const bad of [
      missing,
      { ...row, extra_col: 1 },
      { product_id: 'p', opening_type: 'DOOR' },
    ])
      await expect(
        insert(client, 'product_opening_specs', bad, 'product_opening_specs:seed'),
      ).rejects.toThrow('insert_columns_changed');
    // The contract belongs to its table.
    await expect(insert(client, 'products', row, 'product_opening_specs:seed')).rejects.toThrow(
      'insert_columns_changed',
    );
    expect(calls).toHaveLength(0);
  });

  it('the writer decision: kapi/pencere get a row, cam-bolme and every other leaf none, a wrong mapping throws', () => {
    const nominal = { width: 0.9, height: 2.1 };
    expect(
      openingSpecOf({
        categorySlug: 'kapi',
        mount: 'wall',
        anchorType: 'WALL',
        opening: { type: 'DOOR', operation: 'SLIDING', nominal, slideDepth: 0.2 },
      }),
    ).toMatchObject({
      openingType: 'DOOR',
      operation: 'SLIDING',
      clearWidth: 0.9,
      slideDepth: 0.2,
    });
    expect(
      openingSpecOf({ categorySlug: 'cam-bolme', mount: 'floor', anchorType: 'FLOOR' }),
    ).toBeNull();
    expect(() =>
      openingSpecOf({
        categorySlug: 'kapi',
        mount: 'floor',
        anchorType: 'FLOOR',
        opening: { type: 'DOOR', operation: 'SLIDING', nominal },
      }),
    ).toThrow('opening_spec_anchor_not_wall');
  });
});

describe('CV2-16d1 constants copied from the scene engine', () => {
  it('equal the scene-engine exports (extrude.ts WALL_THICKNESS, geometry.ts OPENING_FRAME_DEPTH and WINDOW_SILL_INWARD_REACH)', () => {
    expect(OPENING_WALL_THICKNESS).toBe(WALL_THICKNESS);
    expect(OPENING_FRAME_DEPTH).toBe(SCENE_FRAME_DEPTH);
    expect(OPENING_WINDOW_SILL_INWARD_REACH).toBeCloseTo(WINDOW_SILL_INWARD_REACH, 12);
  });
});
