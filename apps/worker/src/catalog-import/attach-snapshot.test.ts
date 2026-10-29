import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import { attachFamilyId, attachProductId } from '@keyif/catalog-manifest/family-attach';
import { attachScope, attachSnapshot, requireAttachVendorFreePlan } from './attach-snapshot.js';

/** DB-free parts of `attachSnapshot`; the contract against a real database is proved by test/catalog-attach.db-check.ts. */
const recorder = (answer: (sql: string, values: unknown[]) => unknown[] = () => []) => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      const rows = answer(sql, values);
      return { rows, rowCount: rows.length };
    },
  } as unknown as pg.Client;
  return { client, calls };
};
const key = (n: number) => `abo:family:${String(n).padStart(32, '0')}`;
const model = (n: number, i: number) => `abo:model:M${n}${i}`;

describe('attachScope', () => {
  it('keeps only families with at least two models and lists every model key', () => {
    const scope = attachScope([
      { productKey: key(1), members: [model(1, 0), model(1, 1)] },
      { productKey: key(2), members: [model(2, 0)] },
    ]);
    expect(scope).toEqual({ productKeys: [key(1)], modelKeys: [model(1, 0), model(1, 1)] });
  });
});

describe('attachSnapshot queries', () => {
  const scope = attachScope([{ productKey: key(1), members: [model(1, 0), model(1, 1)] }]);

  it('is read-only unless locked: FOR SHARE appears only with locked = true', async () => {
    const plain = recorder();
    await attachSnapshot(plain.client, false, scope);
    expect(plain.calls.some((c) => /FOR SHARE/.test(c.sql))).toBe(false);
    const locked = recorder();
    await attachSnapshot(locked.client, true, scope);
    const shared = locked.calls.filter((c) => /FOR SHARE/.test(c.sql));
    // anchors + vendors, family and member rows, existing products, family ids, categories, rules, plan
    expect(shared.length).toBeGreaterThanOrEqual(7);
    expect(locked.calls.every((c) => !/FOR UPDATE|INSERT|UPDATE |DELETE/.test(c.sql))).toBe(true);
  });

  it('returns placement rules as a real text array (the enum array would arrive as the string "{FLOOR}")', async () => {
    const probe = recorder();
    await attachSnapshot(probe.client, false, scope);
    const calls = probe.calls;
    expect(calls.some((c) => /allowed_anchors::text\[\]/.test(c.sql))).toBe(true);
  });

  it('asks only for the scoped keys, the deterministic ids and the slug suffixes of the planned models', async () => {
    const { client, calls } = recorder();
    await attachSnapshot(client, false, scope);
    const flat = JSON.stringify(calls.map((c) => c.values));
    expect(flat).toContain(key(1));
    expect(flat).toContain(model(1, 1));
    expect(flat).toContain(attachProductId(model(1, 1)));
    expect(flat).toContain(attachFamilyId(key(1)));
    expect(flat).toContain(`-${sha256(model(1, 1)).slice(0, 8)}`);
  });

  it('maps rows to the contract: no source product = no entry; productIds keep only ids the plan can mint', async () => {
    const minted = attachProductId(model(1, 1));
    const { client } = recorder((sql) => {
      if (/FROM catalog_source_products sp WHERE sp.source='abo'/.test(sql))
        return [{ id: 'sp-1', product_key: key(1), product_id: 'anchor-1' }];
      if (/m.product_id=sp.product_id/.test(sql))
        return [{ model_key: model(1, 0), product_key: key(1) }];
      if (/FROM products p JOIN vendor_profiles/.test(sql))
        return [
          {
            id: 'anchor-1',
            status: 'ACTIVE',
            deleted: false,
            taken_down: false,
            vendor_id: 'v1',
            vendor_status: 'APPROVED',
            kind: 'OBJECT',
            is_bundle: false,
            category_slug: 'sehpa',
            name: 'Anchor',
          },
        ];
      if (/FROM product_family_members a/.test(sql))
        return [
          {
            anchor_id: 'anchor-1',
            family_id: 'f1',
            vendor_id: 'v1',
            product_id: 'anchor-1',
            label: 'A',
            sort_order: 0,
            is_default: true,
          },
          {
            anchor_id: 'anchor-1',
            family_id: 'f1',
            vendor_id: 'v1',
            product_id: minted,
            label: 'B',
            sort_order: 1,
            is_default: false,
          },
        ];
      if (
        /FROM catalog_source_models m JOIN catalog_source_products sp ON sp.id=m.source_product_id WHERE m.model_key/.test(
          sql,
        )
      )
        return [
          { model_key: model(1, 1), product_id: minted, record_sha256: 'r', product_key: key(1) },
        ];
      if (/SELECT id,slug FROM products/.test(sql))
        return [
          { id: minted, slug: 's-1' },
          { id: 'unrelated', slug: 's-2' },
        ];
      if (/FROM product_families WHERE id/.test(sql)) return [{ id: attachFamilyId(key(1)) }];
      if (/FROM categories c/.test(sql)) return [{ slug: 'sehpa', status: 'ACTIVE', leaf: true }];
      if (/category_placement_rules/.test(sql))
        return [{ slug: 'sehpa', allowed_anchors: ['FLOOR'] }];
      if (/plan_definitions/.test(sql)) return [{ id: 'p' }];
      return [];
    });
    const snap = await attachSnapshot(client, false, scope);
    expect(snap.families[key(1)]).toEqual({
      sourceProductId: 'sp-1',
      anchorModelKeys: [model(1, 0)],
      anchor: {
        productId: 'anchor-1',
        status: 'ACTIVE',
        deleted: false,
        takenDown: false,
        vendorId: 'v1',
        vendorStatus: 'APPROVED',
        kind: 'OBJECT',
        isBundle: false,
        categorySlug: 'sehpa',
        name: 'Anchor',
      },
      family: {
        familyId: 'f1',
        vendorId: 'v1',
        members: [
          { productId: 'anchor-1', label: 'A', sortOrder: 0, isDefault: true },
          { productId: minted, label: 'B', sortOrder: 1, isDefault: false },
        ],
      },
    });
    expect(snap.boundModels[model(1, 1)]).toEqual({
      sourceProductKey: key(1),
      productId: minted,
      recordSha256: 'r',
    });
    expect(snap.productIds).toEqual([minted]);
    expect(snap.productSlugs).toEqual(['s-1', 's-2']);
    expect(snap.familyIds).toEqual([attachFamilyId(key(1))]);
    expect(snap.vendorFreePlan).toBe(true);
    expect(snap.placementRules).toEqual({ sehpa: ['FLOOR'] });
    expect(snap.categories).toEqual({ sehpa: { leaf: true, active: true } });
  });

  it('an unbound key has no entry; an empty scope reads nothing family-related', async () => {
    const { client } = recorder();
    const snap = await attachSnapshot(client, false, scope);
    expect(snap.families).toEqual({});
    expect(snap.vendorFreePlan).toBe(false);
    expect((await attachSnapshot(client)).boundModels).toEqual({});
  });
});

describe('requireAttachVendorFreePlan', () => {
  it('fails once with a stable code when the database was never bootstrapped', async () => {
    const { client } = recorder();
    const snap = await attachSnapshot(client);
    expect(() => requireAttachVendorFreePlan(snap)).toThrow('plan_vendor_free_missing');
    expect(requireAttachVendorFreePlan({ ...snap, vendorFreePlan: true }).vendorFreePlan).toBe(
      true,
    );
  });
});
