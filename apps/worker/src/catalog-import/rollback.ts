import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { transaction, insert, vendorFingerprint, IMPORT_PASSWORD_HASH } from './apply.js';
import type { ImportTarget } from './profile.js';
export interface BatchMutation {
  batchId: string;
  planSha256: string;
  yes: boolean;
  target: ImportTarget;
}
const ident = (value: string) => `"${value.replace(/"/g, '""')}"`;

/** Tables that must always show up in the discovered FK set; a smaller set aborts before any delete. */
const MINIMUM_REFERENCES: Readonly<Record<string, readonly string[]>> = {
  products: [
    'product_variants',
    'favorites',
    'product_reviews',
    'inquiry_threads',
    'model_requests',
  ],
  assets_3d: ['catalog_source_models'],
  product_images: ['catalog_source_images'],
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
type ReferenceMap = Readonly<Record<string, readonly Reference[]>>;
async function loadReferences(client: pg.Client): Promise<ReferenceMap> {
  const result: Record<string, Reference[]> = {};
  for (const table of Object.keys(MINIMUM_REFERENCES))
    result[table] = await referencingColumns(client, table);
  return result;
}
/** Every FK is examined, so adding a new reference table cannot silently make rollback destructive. */
async function referenced(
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
async function childReferenced(
  client: pg.Client,
  refs: ReferenceMap,
  table: 'assets_3d' | 'product_images',
  productId: string,
) {
  const ids = await client.query(`SELECT id FROM ${ident(table)} WHERE product_id=$1`, [productId]);
  for (const row of ids.rows)
    if (
      await referenced(client, refs, table, row.id, [
        'catalog_source_models',
        'catalog_source_images',
      ])
    )
      return true;
  return false;
}
async function batch(client: pg.Client, input: BatchMutation) {
  if (!input.yes || !/^[a-f0-9]{64}$/.test(input.planSha256))
    throw new Error('mutation_ack_required');
  const result = await client.query('SELECT * FROM catalog_import_batches WHERE id=$1 FOR UPDATE', [
    input.batchId,
  ]);
  const row = result.rows[0];
  if (!row || row.kind !== 'SEED' || row.plan_sha256 !== input.planSha256)
    throw new Error('batch_mismatch');
  return row;
}
/**
 * Removes the batch's products that nothing references. Products that are referenced are kept and reported,
 * and then the batch stays `APPLIED` (the kill switch keeps working on them and a later `rollback` retries).
 * `ROLLED_BACK` is set only when nothing is left.
 */
export async function rollback(client: pg.Client, input: BatchMutation) {
  return transaction(client, input.target, async () => {
    const b = await batch(client, input);
    if (b.status === 'ROLLED_BACK') return { removed: [], retained: [] };
    const refs = await loadReferences(client);
    const products = await client.query(
      'SELECT p.id,p.product_id FROM catalog_source_products p JOIN products t ON t.id=p.product_id WHERE p.batch_id=$1 ORDER BY p.product_id FOR UPDATE OF t',
      [input.batchId],
    );
    const removed: string[] = [],
      retained: string[] = [];
    for (const product of products.rows) {
      const scene = await client.query('SELECT 1 FROM designs WHERE scene::text LIKE $1 LIMIT 1', [
        `%${product.product_id}%`,
      ]);
      // Ignored: only the importer's own provenance rows and the asset/image rows deleted below. Every
      // other FK (variants, favourites, reviews, bundles, requests, ...) keeps the product (R2-1, F19).
      if (
        scene.rowCount ||
        (await referenced(client, refs, 'products', product.product_id, [
          'catalog_source_products',
          'assets_3d',
          'product_images',
        ])) ||
        (await childReferenced(client, refs, 'assets_3d', product.product_id)) ||
        (await childReferenced(client, refs, 'product_images', product.product_id))
      ) {
        retained.push(product.product_id);
        continue;
      }
      await client.query(
        'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE source_product_id=$1)',
        [product.id],
      );
      await client.query('DELETE FROM catalog_source_models WHERE source_product_id=$1', [
        product.id,
      ]);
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
      const user = await client.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', [
        v.user_id,
      ]);
      // Q6 + owner decision 2026-10-28: an untouched placeholder only. A changed credential, ANY change to the
      // profile's own fields (vs. what apply wrote) or any referencing row protects the vendor.
      if (
        user.rows[0]?.password_hash !== IMPORT_PASSWORD_HASH ||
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
    if (retained.length)
      await client.query(
        'UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1',
        [b.id, JSON.stringify({ rollback: { removed, retained } })],
      );
    else
      await client.query(
        "UPDATE catalog_import_batches SET status='ROLLED_BACK',rolled_back_at=now() WHERE id=$1",
        [b.id],
      );
    return { removed, retained };
  });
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
) {
  return transaction(client, input.target, async () => {
    const b = await batch(client, input);
    // Guarded on the provenance rows, not on the batch status: a batch that still has products (a partial
    // rollback) keeps its kill switch.
    const bound = await client.query(
      'SELECT product_id FROM catalog_source_products WHERE batch_id=$1',
      [b.id],
    );
    if (!bound.rowCount) throw new Error('batch_rolled_back');
    const boundIds: string[] = bound.rows.map((r) => r.product_id);
    // Products a DEACTIVATE actually changed and no REACTIVATE has released since (event order).
    const events = await client.query(
      "SELECT kind,counts FROM catalog_import_batches WHERE ref_batch_id=$1 AND kind IN ('DEACTIVATE','REACTIVATE') ORDER BY created_at,id",
      [b.id],
    );
    const pending = new Set<string>();
    for (const e of events.rows)
      for (const id of (e.counts?.productIds ?? []) as string[])
        if (e.kind === 'DEACTIVATE') pending.add(id);
        else pending.delete(id);
    // Status kill-switch is not a content edit. The existing BEFORE trigger includes status;
    // capture its metadata under row locks and restore only those metadata columns afterward.
    // The trigger ignores metadata-only UPDATE, all inside the same transaction.
    const candidates = kind === 'DEACTIVATE' ? boundIds : boundIds.filter((id) => pending.has(id));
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
