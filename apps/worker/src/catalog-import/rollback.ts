import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import type pg from 'pg';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { surfaceVariantId } from '@keyif/catalog-manifest/surface-import';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import { transaction, insert, vendorFingerprint } from './apply.js';
import { isLiveClass, type ImportTarget } from './profile.js';
import type { ObjectStore } from './target.js';
export interface BatchMutation {
  batchId: string;
  planSha256: string;
  yes: boolean;
  target: ImportTarget;
}
const ident = (value: string) => `"${value.replace(/"/g, '""')}"`;
/** Batch kinds that created anchor products (one model per product): the existing seed path (CV2-05v-6a, F3). */
export const SEED_BATCH_KINDS = ['SEED', 'BULK_ABO'] as const;
/** Batch kinds that attach sibling models to an existing anchor (wave 2; the attach rollback itself is 05v-6c). */
export const ATTACH_BATCH_KINDS = ['FAMILY_ATTACH'] as const;
/**
 * CV2-16b1a: batch kinds that created SURFACE products (no model rows: the source product binds the product; texture provenance in
 * `catalog_source_textures`). Always passed explicitly to `batch`, `rollback` and `changeStatus`; never a default.
 */
export const SURFACE_BATCH_KINDS = ['BULK_SURFACE'] as const;
/**
 * CV2-16c1: batch kinds that created CV2-16 OBJECT products (`--kind object`). They are model-bound like seed/bulk (one model row per
 * product), so `rollback` takes the model delete order with the retain rule and `changeStatus` binds via `catalog_source_models`.
 * Always passed explicitly; never mixed with another kind (`invalid_arguments`).
 */
export const OBJECT_BATCH_KINDS = ['BULK_OBJECT'] as const;
export type BatchKind = 'SEED' | 'BULK_ABO' | 'FAMILY_ATTACH' | 'BULK_SURFACE' | 'BULK_OBJECT';
const isSurfaceKinds = (kinds: readonly BatchKind[]) => kinds.includes('BULK_SURFACE');
/**
 * The surface and object kinds are always passed alone: a mixed list (e.g. BULK_OBJECT + BULK_SURFACE) would make one batch row take the
 * other kind's delete order or binding (CV2-16c1 §4).
 */
export function assertKindSet(kinds: readonly BatchKind[]) {
  for (const single of ['BULK_SURFACE', 'BULK_OBJECT'] as const)
    if (kinds.includes(single) && kinds.some((k) => k !== single))
      throw new Error('invalid_arguments');
}

/** Tables that must always show up in the discovered FK set; a smaller set aborts before any delete. */
const MINIMUM_REFERENCES: Readonly<Record<string, readonly string[]>> = {
  products: [
    'product_variants',
    'favorites',
    'product_reviews',
    'inquiry_threads',
    'model_requests',
    // CV2-05v-6a: family membership, the provenance model row of a product and the family a batch created.
    'product_family_members',
    'catalog_source_models',
    'catalog_source_families',
    // CV2-16b1a: the spec row of a SURFACE product (ON DELETE CASCADE; ignored by the surface rollback, never deleted explicitly).
    'product_surface_specs',
    // CV2-16d1-lite: the spec row of a seed door/window (ON DELETE CASCADE; ignored by the rollback, never deleted explicitly).
    'product_opening_specs',
    // CV2-21 21a0: the curtain type of a G3a curtain (ON DELETE CASCADE; ignored by the rollback, never deleted explicitly).
    'product_curtain_specs',
  ],
  assets_3d: ['catalog_source_models'],
  // CV2-16b1a: the thumbnail provenance row of a surface image must show up in the scan too.
  product_images: ['catalog_source_images', 'catalog_source_textures'],
  // CV2-16b1b review item 4: the importer's own colourway rows are scanned like images (nothing references them today; a future FK
  // to product_variants must keep the product instead of being deleted under it).
  product_variants: [],
  vendor_profiles: ['products', 'vendor_members', 'inquiry_threads'],
  users: ['designs', 'favorites', 'vendor_profiles'],
};
export interface Reference {
  table: string;
  column: string;
}
/**
 * Every single-column foreign key that points at `table`, from `pg_constraint` (needs no ownership; the
 * `information_schema` views are filtered by privilege and would silently hide references from a non-owner role).
 */
export async function referencingColumns(client: pg.Client, table: string): Promise<Reference[]> {
  const found = await client.query(
    `SELECT cl.relname AS table_name, a.attname AS column_name, array_length(c.conkey,1) AS width
     FROM pg_constraint c
     JOIN pg_class cl ON cl.oid=c.conrelid
     JOIN pg_namespace n ON n.oid=cl.relnamespace AND n.nspname='public'
     JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
     WHERE c.contype='f' AND c.confrelid=to_regclass($1)
     ORDER BY 1,2`,
    [`public.${table}`],
  );
  // Composite keys are not understood by the scan: refuse rather than under-report.
  if (found.rows.some((r) => r.width !== 1)) throw new Error('reference_scan_unsupported');
  const refs = found.rows.map((r) => ({
    table: r.table_name as string,
    column: r.column_name as string,
  }));
  const tables = new Set(refs.map((r) => r.table));
  for (const required of MINIMUM_REFERENCES[table] ?? [])
    if (!tables.has(required)) throw new Error('reference_scan_incomplete');
  return refs;
}
export type ReferenceMap = Readonly<Record<string, readonly Reference[]>>;
export async function loadReferences(client: pg.Client): Promise<ReferenceMap> {
  const result: Record<string, Reference[]> = {};
  for (const table of Object.keys(MINIMUM_REFERENCES))
    result[table] = await referencingColumns(client, table);
  return result;
}
/** Every FK is examined, so adding a new reference table cannot silently make rollback destructive. */
export async function referenced(
  client: pg.Client,
  refs: ReferenceMap,
  table: string,
  id: string,
  ignore: readonly string[],
) {
  for (const k of refs[table]!) {
    if (ignore.includes(k.table)) continue;
    const row = await client.query(
      `SELECT 1 FROM ${ident(k.table)} WHERE ${ident(k.column)}=$1 LIMIT 1`,
      [id],
    );
    if (row.rowCount) return true;
  }
  return false;
}
/** Rows of `table` owned by `productId` that anything other than the importer's provenance points at. */
export async function childReferenced(
  client: pg.Client,
  refs: ReferenceMap,
  table: 'assets_3d' | 'product_images',
  productId: string,
  surface = false,
) {
  const ids = await client.query(`SELECT id FROM ${ident(table)} WHERE product_id=$1`, [productId]);
  for (const row of ids.rows)
    if (
      await referenced(client, refs, table, row.id, [
        'catalog_source_models',
        'catalog_source_images',
        // CV2-16b1a: only a surface rollback ignores the thumbnail provenance row (it deletes it before the image); seed/bulk
        // rollbacks keep exactly their old ignore list, so a texture row on one of their images retains the product.
        ...(surface ? ['catalog_source_textures'] : []),
      ])
    )
      return true;
  return false;
}
export async function batch(
  client: pg.Client,
  input: BatchMutation,
  kinds: readonly BatchKind[] = SEED_BATCH_KINDS,
) {
  if (!input.yes || !/^[a-f0-9]{64}$/.test(input.planSha256))
    throw new Error('mutation_ack_required');
  const result = await client.query('SELECT * FROM catalog_import_batches WHERE id=$1 FOR UPDATE', [
    input.batchId,
  ]);
  const row = result.rows[0];
  if (!row || !kinds.includes(row.kind) || row.plan_sha256 !== input.planSha256)
    throw new Error('batch_mismatch');
  return row;
}
/**
 * Anchors that still carry family siblings: the source product has a model of another batch or of another product
 * (an attached sibling), or the family was created for it (`catalog_source_families`). Such an anchor is never
 * removed by the batch that created it; the retain rule must run BEFORE any provenance row is deleted.
 */
async function anchorsWithSiblings(client: pg.Client, batchId: string) {
  const rows = await client.query(
    `SELECT sp.product_id FROM catalog_source_products sp WHERE sp.batch_id=$1 AND (
       EXISTS (SELECT 1 FROM catalog_source_models m WHERE m.source_product_id=sp.id AND (m.batch_id<>$1 OR m.product_id<>sp.product_id))
       OR EXISTS (SELECT 1 FROM catalog_source_families f WHERE f.source=sp.source AND f.product_key=sp.product_key)
     )`,
    [batchId],
  );
  return new Set<string>(rows.rows.map((r) => r.product_id as string));
}
/**
 * Removes the batch's products that nothing references. Products that are referenced are kept and reported,
 * and then the batch stays `APPLIED` (the kill switch keeps working on them and a later `rollback` retries).
 * `ROLLED_BACK` is set only when nothing is left.
 */
export async function rollback(
  client: pg.Client,
  input: BatchMutation,
  kinds: readonly BatchKind[] = SEED_BATCH_KINDS,
) {
  assertKindSet(kinds);
  const surface = isSurfaceKinds(kinds);
  const object = kinds.includes('BULK_OBJECT');
  return transaction(client, input.target, async () => {
    const b = await batch(client, input, kinds);
    if (b.status === 'ROLLED_BACK') return { removed: [], retained: [], anchorHasSiblings: [] };
    const refs = await loadReferences(client);
    // CV2-16c1 rev 5 §11.10 item 3: the size families of an object batch first, before `anchorsWithSiblings`; every member id handled
    // there (removed or retained) is left out of the generic loop below.
    const families = object ? await rollbackObjectFamilies(client, refs, input.batchId) : null;
    // CV2-16g1a: the opening delta's size families (SEED batch, source `renoda-fixture`) go before any product of the batch.
    const openingFamilies =
      !object && !surface ? await rollbackOpeningFamilies(client, refs, input.batchId) : null;
    const products = await client.query(
      'SELECT p.id,p.product_id FROM catalog_source_products p JOIN products t ON t.id=p.product_id WHERE p.batch_id=$1 ORDER BY p.product_id FOR UPDATE OF t',
      [input.batchId],
    );
    const removed: string[] = [...(families?.removed ?? [])],
      retained: string[] = [...(families?.retained ?? [])],
      anchorHasSiblings: string[] = [];
    // Retain rule (CV2-05v-6a): decided for the whole batch before the first delete below.
    const withSiblings = await anchorsWithSiblings(client, input.batchId);
    // m3: one pass over `designs` for the whole batch instead of one scan per product.
    const inScenes = await scenesReferencing(
      client,
      products.rows.map((p) => p.product_id as string),
    );
    for (const product of products.rows) {
      if (families?.handled.has(product.product_id)) continue;
      if (withSiblings.has(product.product_id)) {
        retained.push(product.product_id);
        anchorHasSiblings.push(product.product_id);
        continue;
      }
      const scene = { rowCount: inScenes.has(product.product_id) ? 1 : 0 };
      // CV2-16b1b §6: a surface product's own colourways (ids derived from the DB, never from a set file) are ignored by the FK scan; any
      // other variant (an owner/admin one) keeps the product, and a retained product keeps ALL its variants. Decided before any write.
      const ownVariants = surface ? await ownSurfaceVariantIds(client, product.id) : [];
      // Ignored: only the importer's own provenance rows and the asset/image rows deleted below. Every
      // other FK (variants, favourites, reviews, bundles, requests, family membership, ...) keeps the product
      // (R2-1, F19). `catalog_source_models` is ignored here only because the retain rule above already kept
      // every anchor that has a model other than its own.
      if (
        scene.rowCount ||
        (await referenced(client, refs, 'products', product.product_id, [
          'catalog_source_products',
          'catalog_source_models',
          'assets_3d',
          'product_images',
          // CV2-16b1a: a surface product's own spec row goes with it (ON DELETE CASCADE).
          ...(surface ? ['product_surface_specs', 'product_variants'] : []),
          // CV2-16d1-lite: a seed door/window's own spec row goes with it (ON DELETE CASCADE); without this every door is retained.
          'product_opening_specs',
          // CV2-21 21a0: a typed curtain's own spec row goes with it (ON DELETE CASCADE).
          'product_curtain_specs',
        ])) ||
        (surface && (await foreignVariant(client, product.product_id, ownVariants))) ||
        (surface &&
          (await ownVariantKept(client, refs, ownVariants, b.counts as SurfaceBatchCounts))) ||
        (await childReferenced(client, refs, 'assets_3d', product.product_id)) ||
        (await childReferenced(client, refs, 'product_images', product.product_id, surface))
      ) {
        retained.push(product.product_id);
        continue;
      }
      if (surface) {
        // CV2-16b1a §6: texture rows first, explicitly (no FK scan of catalog_source_products: its composite FK from
        // catalog_source_families would make `referencingColumns` refuse every rollback); then the source product, the images and
        // the product. The spec row goes by ON DELETE CASCADE, which the delete guard and the deferred consistency trigger accept.
        await client.query('DELETE FROM catalog_source_textures WHERE source_product_id=$1', [
          product.id,
        ]);
        if (ownVariants.length)
          await client.query(
            'DELETE FROM product_variants WHERE product_id=$1 AND id=ANY($2::text[])',
            [product.product_id, ownVariants],
          );
        await client.query('DELETE FROM catalog_source_products WHERE id=$1', [product.id]);
        await client.query('DELETE FROM product_images WHERE product_id=$1', [product.product_id]);
        await client.query('DELETE FROM products WHERE id=$1', [product.product_id]);
        removed.push(product.product_id);
        continue;
      }
      await client.query(
        'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE source_product_id=$1 AND product_id=$2)',
        [product.id, product.product_id],
      );
      await client.query(
        'DELETE FROM catalog_source_models WHERE source_product_id=$1 AND product_id=$2',
        [product.id, product.product_id],
      );
      await client.query('DELETE FROM catalog_source_products WHERE id=$1', [product.id]);
      await client.query('DELETE FROM product_images WHERE product_id=$1', [product.product_id]);
      await client.query('DELETE FROM assets_3d WHERE product_id=$1', [product.product_id]);
      await client.query('DELETE FROM products WHERE id=$1', [product.product_id]);
      removed.push(product.product_id);
    }
    const vendors = await client.query(
      'SELECT b.* FROM catalog_import_vendors b JOIN vendor_profiles v ON v.id=b.vendor_profile_id WHERE b.batch_id=$1 ORDER BY v.id FOR UPDATE OF v',
      [input.batchId],
    );
    for (const v of vendors.rows) {
      await client.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [v.user_id]);
      // Q6 + owner decision 2026-10-28: an untouched placeholder only. ANY change to the profile or user row (a
      // changed credential included: the fingerprint was taken after the insert, so it covers the random hash) or
      // any referencing row protects the vendor.
      if (
        (await profileChanged(client, v.vendor_profile_id, b.counts)) ||
        (await referenced(client, refs, 'vendor_profiles', v.vendor_profile_id, [
          'catalog_import_vendors',
        ])) ||
        (await referenced(client, refs, 'users', v.user_id, [
          'vendor_profiles',
          'catalog_import_vendors',
        ]))
      )
        continue;
      await client.query('DELETE FROM catalog_import_vendors WHERE id=$1', [v.id]);
      await client.query('DELETE FROM vendor_profiles WHERE id=$1', [v.vendor_profile_id]);
      await client.query('DELETE FROM users WHERE id=$1', [v.user_id]);
    }
    const familyResult = families
      ? {
          familiesRemoved: families.familiesRemoved,
          familiesDetached: families.familiesDetached,
          familiesRetained: families.familiesRetained,
          detached: families.detached,
          detachedDeactivated: families.detachedDeactivated,
        }
      : {};
    // A retained family keeps the batch APPLIED even when it has no own product (security re-review #5). An object batch always records its
    // family outcome (re-review #1: the detached product ids), also when it becomes ROLLED_BACK.
    const keepApplied =
      retained.length > 0 ||
      (families?.familiesRetained.length ?? 0) > 0 ||
      (openingFamilies?.retained.length ?? 0) > 0;
    // A seed batch without opening families keeps the exact result shape of before.
    const openingResult = openingFamilies?.touched
      ? {
          openingFamiliesRemoved: openingFamilies.removed,
          openingFamiliesRetained: openingFamilies.retained,
        }
      : {};
    if (keepApplied || families)
      await client.query(
        'UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1',
        [
          b.id,
          JSON.stringify({
            rollback: { removed, retained, anchorHasSiblings, ...familyResult, ...openingResult },
          }),
        ],
      );
    if (!keepApplied)
      await client.query(
        "UPDATE catalog_import_batches SET status='ROLLED_BACK',rolled_back_at=now() WHERE id=$1",
        [b.id],
      );
    return { removed, retained, anchorHasSiblings, ...familyResult, ...openingResult };
  });
}
/**
 * CV2-16g1a: removes the opening delta's size families created by this batch (`catalog_source_families` rows with source `renoda-fixture`):
 * provenance row, then the members, then the family. A family any of whose members is referenced beyond the importer's own rows (a saved
 * scene, a favourite, ...) is kept whole, so the generic loop below retains those products through their family membership.
 */
async function rollbackOpeningFamilies(client: pg.Client, refs: ReferenceMap, batchId: string) {
  const removed: string[] = [];
  const retained: string[] = [];
  const rows = await client.query(
    "SELECT id,family_id FROM catalog_source_families WHERE batch_id=$1 AND source='renoda-fixture' ORDER BY id FOR UPDATE",
    [batchId],
  );
  for (const family of rows.rows) {
    // Fail closed: every member must be a product of the delta itself (it has a `renoda-fixture` source product). A foreign member someone added
    // to the family is never detached or left behind by this rollback; the operator resolves it first.
    const members = (
      await client.query(
        `SELECT m.product_id, (sp.id IS NOT NULL) AS own
           FROM product_family_members m
           LEFT JOIN catalog_source_products sp ON sp.product_id=m.product_id AND sp.source='renoda-fixture'
          WHERE m.family_id=$1 ORDER BY m.product_id FOR UPDATE OF m`,
        [family.family_id],
      )
    ).rows as { product_id: string; own: boolean }[];
    if (members.some((m) => !m.own)) throw new Error('opening_family_foreign_member');
    const ids = members.map((m) => m.product_id);
    const inScenes = await scenesReferencing(client, ids);
    let keep = false;
    for (const id of ids)
      if (
        inScenes.has(id) ||
        (await referenced(client, refs, 'products', id, [
          'catalog_source_products',
          'catalog_source_models',
          'catalog_source_families',
          'product_family_members',
          'assets_3d',
          'product_images',
          'product_opening_specs',
          'product_curtain_specs',
        ])) ||
        (await childReferenced(client, refs, 'assets_3d', id)) ||
        (await childReferenced(client, refs, 'product_images', id))
      ) {
        keep = true;
        break;
      }
    if (keep) {
      retained.push(family.family_id as string);
      continue;
    }
    await client.query('DELETE FROM catalog_source_families WHERE id=$1', [family.id]);
    await client.query(
      'DELETE FROM product_family_members WHERE family_id=$1 AND product_id=ANY($2::text[])',
      [family.family_id, ids],
    );
    await client.query('DELETE FROM product_families WHERE id=$1', [family.family_id]);
    removed.push(family.family_id as string);
  }
  return { removed, retained, touched: rows.rowCount! > 0 };
}
/**
 * CV2-16c1 rev 5 §11.10 items 1 and 3: the family-first step of an object batch's rollback. Per `catalog_source_families` row of the batch,
 * all-or-nothing over its OWN members (members whose `catalog_source_products.batch_id` is this batch; a foreign member is never deleted):
 * if any own member is referenced (a saved scene, or any FK beyond the importer's provenance, the family rows, its asset and images — the
 * `attach-rollback.ts` ignore list — or a child reference of its asset/images) the whole family is retained. Otherwise: source images →
 * models → `catalog_source_families` → `product_family_members` (all members: a foreign one is detached) → `product_families` → source
 * products → images → assets → products of the own members. A detached foreign member is recorded (`detached`) and set INACTIVE in the same
 * transaction (`detachedDeactivated`). A family with no own member whose members' batches are all live is retained (security re-review #5).
 */
async function rollbackObjectFamilies(client: pg.Client, refs: ReferenceMap, batchId: string) {
  const handled = new Set<string>();
  const removed: string[] = [];
  const retained: string[] = [];
  const familiesRemoved: string[] = [];
  const familiesDetached: string[] = [];
  const familiesRetained: string[] = [];
  const detached: string[] = [];
  const detachedDeactivated: string[] = [];
  const rows = await client.query(
    'SELECT id,family_id FROM catalog_source_families WHERE batch_id=$1 ORDER BY id FOR UPDATE',
    [batchId],
  );
  for (const family of rows.rows) {
    const members = (
      await client.query(
        `SELECT m.product_id,sp.id AS source_product_id,sp.batch_id,ob.status AS batch_status,
                t.status,t.deleted_at,t.content_version,t.content_updated_at
           FROM product_family_members m
           JOIN products t ON t.id=m.product_id LEFT JOIN catalog_source_products sp ON sp.product_id=m.product_id
           LEFT JOIN catalog_import_batches ob ON ob.id=sp.batch_id
         WHERE m.family_id=$1 ORDER BY m.product_id FOR UPDATE OF t`,
        [family.family_id],
      )
    ).rows as {
      product_id: string;
      source_product_id: string | null;
      batch_id: string | null;
      batch_status: string | null;
      status: string;
      deleted_at: unknown;
      content_version: unknown;
      content_updated_at: unknown;
    }[];
    const own = members.filter((m) => m.batch_id === batchId);
    const foreignMembers = members.filter((m) => m.batch_id !== batchId);
    const foreign = foreignMembers.length;
    // Security re-review #5: a family none of whose members this batch created, while every member's own batch is still live, is not
    // this batch's to drop: it is retained (only its provenance row names this batch).
    if (
      !own.length &&
      members.length &&
      foreignMembers.every((m) => m.batch_id !== null && m.batch_status !== 'ROLLED_BACK')
    ) {
      familiesRetained.push(family.family_id as string);
      continue;
    }
    for (const m of own) handled.add(m.product_id);
    const ids = own.map((m) => m.product_id);
    const inScenes = await scenesReferencing(client, ids);
    let keep = false;
    for (const id of ids)
      if (
        inScenes.has(id) ||
        (await referenced(client, refs, 'products', id, [
          'catalog_source_products',
          'catalog_source_models',
          'catalog_source_families',
          'product_family_members',
          'assets_3d',
          'product_images',
        ])) ||
        (await childReferenced(client, refs, 'assets_3d', id)) ||
        (await childReferenced(client, refs, 'product_images', id))
      ) {
        keep = true;
        break;
      }
    if (keep) {
      retained.push(...ids);
      familiesRetained.push(family.family_id as string);
      continue;
    }
    for (const m of own) {
      await client.query(
        'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE source_product_id=$1 AND product_id=$2)',
        [m.source_product_id, m.product_id],
      );
      await client.query(
        'DELETE FROM catalog_source_models WHERE source_product_id=$1 AND product_id=$2',
        [m.source_product_id, m.product_id],
      );
    }
    await client.query('DELETE FROM catalog_source_families WHERE id=$1', [family.id]);
    await client.query('DELETE FROM product_family_members WHERE family_id=$1', [family.family_id]);
    await client.query('DELETE FROM product_families WHERE id=$1', [family.family_id]);
    for (const m of own) {
      await client.query('DELETE FROM catalog_source_products WHERE id=$1', [m.source_product_id]);
      await client.query('DELETE FROM product_images WHERE product_id=$1', [m.product_id]);
      await client.query('DELETE FROM assets_3d WHERE product_id=$1', [m.product_id]);
      await client.query('DELETE FROM products WHERE id=$1', [m.product_id]);
      removed.push(m.product_id);
    }
    // Re-review #1: a detached foreign member is no family member any more; it must not stay an ACTIVE standalone card. It becomes INACTIVE
    // here (status is not a content edit: the version columns are restored as `changeStatus` does) and is recorded.
    for (const m of foreignMembers) {
      detached.push(m.product_id);
      if (m.status !== 'ACTIVE' || m.deleted_at !== null) continue;
      await client.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [m.product_id]);
      await client.query(
        'UPDATE products SET content_version=$2,content_updated_at=$3 WHERE id=$1',
        [m.product_id, m.content_version, m.content_updated_at],
      );
      detachedDeactivated.push(m.product_id);
    }
    (foreign ? familiesDetached : familiesRemoved).push(family.family_id as string);
  }
  return {
    handled,
    removed,
    retained,
    familiesRemoved,
    familiesDetached,
    familiesRetained,
    detached,
    detachedDeactivated,
  };
}
/**
 * CV2-16b1b §6: the importer's own variant ids of one surface source product, derived from the DB: `uuid5("surface:" || product_key ||
 * ":variant:" || variant_key)` over the DISTINCT non-null `variant_key`s of its texture rows (a unit test asserts this equals the set's ids).
 */
export async function ownSurfaceVariantIds(client: pg.Client, sourceProductId: string) {
  const rows = await client.query(
    `SELECT DISTINCT sp.product_key, t.variant_key FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id = t.source_product_id
      WHERE t.variant_key IS NOT NULL AND sp.id = $1 ORDER BY t.variant_key`,
    [sourceProductId],
  );
  return rows.rows.map((r) => surfaceVariantId(r.product_key as string, r.variant_key as string));
}
interface SurfaceBatchCounts {
  variantFingerprints?: Record<string, string>;
}
/**
 * An own variant that must not be deleted (decided before any write): any FK points at it (review item 4, every FK examined, like
 * `childReferenced` for images), or its row differs from what this batch wrote (security review L6: an owner/admin edit of the value,
 * SKU, name, availability, ...), or the batch recorded no fingerprint for it (fail closed). Any of these keeps the product.
 */
async function ownVariantKept(
  client: pg.Client,
  refs: ReferenceMap,
  own: readonly string[],
  counts: SurfaceBatchCounts | null,
) {
  if (!own.length) return false;
  for (const id of own) if (await referenced(client, refs, 'product_variants', id, [])) return true;
  const rows = await client.query(
    'SELECT id, md5(to_jsonb(v)::text) AS h FROM product_variants v WHERE id = ANY($1::text[])',
    [own],
  );
  const recorded = counts?.variantFingerprints ?? {};
  return rows.rows.some((r) => recorded[r.id as string] !== r.h);
}
/** A variant of the product that the importer did not create (an owner/admin one): it keeps the product. */
async function foreignVariant(client: pg.Client, productId: string, own: readonly string[]) {
  const row = await client.query(
    'SELECT 1 FROM product_variants WHERE product_id = $1 AND id <> ALL($2::text[]) LIMIT 1',
    [productId, own],
  );
  return !!row.rowCount;
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
/**
 * Product ids that appear anywhere in a saved design's scene JSON. One regexp pass for uuid ids (no regex
 * metacharacters possible); any non-uuid id falls back to a bound substring search. `designs.scene` is a soft
 * reference, so a design saved between this scan and COMMIT is not seen: run rollback after `deactivate`.
 */
export async function scenesReferencing(client: pg.Client, ids: readonly string[]) {
  const found = new Set<string>();
  const uuids = ids.filter((id) => UUID.test(id));
  if (uuids.length) {
    const rows = await client.query(
      `SELECT DISTINCT m[1] AS id FROM designs d CROSS JOIN LATERAL regexp_matches(d.scene::text, $1, 'g') AS m`,
      [`(${uuids.join('|')})`],
    );
    for (const r of rows.rows) found.add(r.id as string);
  }
  for (const id of ids.filter((x) => !UUID.test(x)))
    if (
      (
        await client.query('SELECT 1 FROM designs WHERE position($1 in scene::text) > 0 LIMIT 1', [
          id,
        ])
      ).rowCount
    )
      found.add(id);
  return found;
}
/** The only key shape the importer ever writes (D5): `products/<uuid>/(assets|images)/<file>`. */
const PURGE_KEY =
  /^products\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(assets|images)\/[A-Za-z0-9._-]+$/;
/**
 * Everything `rollback --purge-objects` needs to be true, checked BEFORE the rollback commits: a local profile, the
 * store of that profile, a SEED batch whose `upload_plan_sha256` equals the hash of the plan, and every plan key of
 * the importer's shape. Read-only; throws `purge_local_only`, `upload_plan_mismatch`.
 */
export async function assertPurgePreconditions(
  client: pg.Client,
  store: ObjectStore,
  target: ImportTarget,
  batchId: string,
  uploadPlan: readonly SeedObject[],
) {
  // CV2-16b1a: the throw-away `scratch` profile shares the local bucket with the developer's stacks; it never deletes objects.
  if (isLiveClass(target.profile) || target.profile === 'scratch' || target.bucket !== store.bucket)
    throw new Error('purge_local_only');
  const row = (
    await client.query(
      "SELECT upload_plan_sha256 FROM catalog_import_batches WHERE id=$1 AND kind IN ('SEED','BULK_ABO')",
      [batchId],
    )
  ).rows[0];
  if (!row || row.upload_plan_sha256 !== sha256(stableJson(uploadPlan)))
    throw new Error('upload_plan_mismatch');
  // The whole plan must have the importer's key shape before the first delete (nothing partial).
  if (uploadPlan.some((o) => !PURGE_KEY.test(o.key))) throw new Error('upload_plan_mismatch');
}
/**
 * `rollback --purge-objects` (§2.12, local profiles only): deletes exactly the keys of the batch's upload plan
 * whose product no longer exists AND whose object is the one the importer uploaded (length and `sha256` metadata
 * equal the plan). A key that holds anything else is reported as `foreign` and left alone. Runs after the rollback
 * commit and is idempotent (an already absent key is `gone`; retained products keep their objects).
 */
export async function purgeObjects(
  client: pg.Client,
  store: ObjectStore,
  target: ImportTarget,
  batchId: string,
  uploadPlan: readonly SeedObject[],
) {
  await assertPurgePreconditions(client, store, target, batchId, uploadPlan);
  const productOf = (key: string) => PURGE_KEY.exec(key)![1]!;
  const ids = [...new Set(uploadPlan.map((o) => productOf(o.key)))];
  const existing = new Set(
    (await client.query('SELECT id FROM products WHERE id=ANY($1::text[])', [ids])).rows.map(
      (r) => r.id as string,
    ),
  );
  let deleted = 0;
  let kept = 0;
  let gone = 0;
  let foreign = 0;
  for (const object of uploadPlan) {
    if (existing.has(productOf(object.key))) {
      kept++;
      continue;
    }
    const head = await store.client
      .send(new HeadObjectCommand({ Bucket: store.bucket, Key: object.key }))
      .then(
        (h) => h,
        (error: { $metadata?: { httpStatusCode?: number } }) => {
          if (error.$metadata?.httpStatusCode === 404) return null;
          throw new Error('object_head_failed', { cause: error });
        },
      );
    // A key already absent (an earlier, interrupted purge) is counted, not deleted again.
    if (!head) {
      gone++;
      continue;
    }
    if (head.ContentLength !== object.bytes || head.Metadata?.sha256 !== object.sha256) {
      foreign++;
      continue;
    }
    await store.client.send(new DeleteObjectCommand({ Bucket: store.bucket, Key: object.key }));
    deleted++;
  }
  return { deleted, kept, gone, foreign };
}
/**
 * True when the vendor's profile or user row differs in ANY column from what `apply` wrote (owner decision
 * 2026-10-28: company name, description and the rest all protect it; Q6). A batch without a recorded
 * fingerprint is treated as changed (fail closed).
 */
async function profileChanged(
  client: pg.Client,
  vendorProfileId: string,
  counts: { vendorFingerprints?: Record<string, string> } | null,
) {
  const expected = counts?.vendorFingerprints?.[vendorProfileId];
  return !expected || expected !== (await vendorFingerprint(client, vendorProfileId));
}
export async function changeStatus(
  client: pg.Client,
  input: BatchMutation,
  kind: 'DEACTIVATE' | 'REACTIVATE',
  kinds: readonly BatchKind[] = SEED_BATCH_KINDS,
) {
  assertKindSet(kinds);
  return transaction(client, input.target, async () => {
    const b = await batch(client, input, kinds);
    // Guarded on the provenance rows, not on the batch status: a batch that still has products (a partial
    // rollback) keeps its kill switch. The bound products are the products of the batch's model rows
    // (CV2-05v-6a): identical to the source products' for a seed batch (one model per product), and the siblings
    // (never their anchor) for an attach batch.
    // CV2-16b1a: a surface batch has no model rows; its products are bound through its source products. CV2-16c1: an object batch has
    // one model row per product, so it takes the model binding like seed/bulk.
    const bound = await client.query(
      isSurfaceKinds(kinds)
        ? 'SELECT product_id FROM catalog_source_products WHERE batch_id=$1 ORDER BY product_id'
        : 'SELECT product_id FROM catalog_source_models WHERE batch_id=$1 ORDER BY product_id',
      [b.id],
    );
    if (!bound.rowCount) throw new Error('batch_rolled_back');
    const boundIds: string[] = bound.rows.map((r) => r.product_id);
    // Products a DEACTIVATE actually changed and no REACTIVATE has released since (event order).
    const events = await client.query(
      "SELECT kind,counts FROM catalog_import_batches WHERE ref_batch_id=$1 AND kind IN ('DEACTIVATE','REACTIVATE') ORDER BY created_at,id",
      [b.id],
    );
    // CV2-16d1: a batch created hidden (`counts.initialStatus = 'INACTIVE'`, the opening delta's canary/batch 2) starts with all its
    // products pending, so `reactivate` is the ACTIVE flip; a later `deactivate` + `reactivate` pair still replays from the events.
    const pending = new Set<string>(b.counts?.initialStatus === 'INACTIVE' ? boundIds : []);
    for (const e of events.rows)
      for (const id of (e.counts?.productIds ?? []) as string[])
        if (e.kind === 'DEACTIVATE') pending.add(id);
        else pending.delete(id);
    // Status kill-switch is not a content edit. The existing BEFORE trigger includes status;
    // capture its metadata under row locks and restore only those metadata columns afterward.
    // The trigger ignores metadata-only UPDATE, all inside the same transaction.
    let candidates = kind === 'DEACTIVATE' ? boundIds : boundIds.filter((id) => pending.has(id));
    // CV2-05v-6c: a sibling that a partial attach rollback retained is a standalone product without a family membership; reviving it
    // would show it as its own card (the duplicate the whole wave is built to avoid). An attach batch therefore only reactivates
    // products that are still family members; the others stay INACTIVE and pending.
    if (kind === 'REACTIVATE' && kinds.includes('FAMILY_ATTACH') && candidates.length) {
      const members = await client.query(
        'SELECT product_id FROM product_family_members WHERE product_id=ANY($1::text[])',
        [candidates],
      );
      const kept = new Set<string>(members.rows.map((r) => r.product_id));
      candidates = candidates.filter((id) => kept.has(id));
    }
    const before = await client.query(
      'SELECT id,content_version,content_updated_at FROM products WHERE id=ANY($1::text[]) FOR UPDATE',
      [candidates],
    );
    const result =
      kind === 'DEACTIVATE'
        ? // Only what is live: never DRAFT/INACTIVE/DELETED rows a human set, never soft-deleted ones.
          await client.query(
            "UPDATE products SET status='INACTIVE' WHERE id=ANY($1::text[]) AND status='ACTIVE' AND deleted_at IS NULL RETURNING id",
            [candidates],
          )
        : await client.query(
            "UPDATE products SET status='ACTIVE' WHERE id=ANY($1::text[]) AND status='INACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL RETURNING id",
            [candidates],
          );
    const changed: string[] = result.rows.map((r) => r.id);
    for (const row of before.rows)
      if (changed.includes(row.id))
        await client.query(
          'UPDATE products SET content_version=$2,content_updated_at=$3 WHERE id=$1',
          [row.id, row.content_version, row.content_updated_at],
        );
    // DEACTIVATE records what it changed; REACTIVATE records the whole pending set it closes (restored or not),
    // so a later manual INACTIVE is never "undone" by a repeat.
    const recorded = kind === 'DEACTIVATE' ? changed : candidates;
    if (recorded.length)
      await insert(client, 'catalog_import_batches', {
        id: randomUUID(),
        kind,
        status: 'APPLIED',
        profile: b.profile,
        tool_commit: b.tool_commit,
        plan_sha256: b.plan_sha256,
        upload_plan_sha256: b.upload_plan_sha256,
        manifests_sha256: b.manifests_sha256,
        registry_sha256: b.registry_sha256,
        report_sha256: b.report_sha256,
        selection_sha256: b.selection_sha256,
        counts: JSON.stringify({ changed: changed.length, productIds: recorded }),
        ref_batch_id: b.id,
      });
    return { changed: changed.length };
  });
}
