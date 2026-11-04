/**
 * CV2-17 §5.1: `refold-slugs` database side (`--kind slug-refold`). The pure planner is `@keyif/catalog-manifest/slug-refold`; this
 * module reads the snapshot, applies a plan in one transaction under the importer advisory lock, and reverts a run from the database
 * (the `slug_refold_runs` row and its `product_slug_redirects` rows are the audit record; the JSON printed by the CLI is extra).
 *
 *   plan    read-only: snapshot → plan; prints counts, rows and `planSha256` (digest over rows + classes, SKIP rows included)
 *   apply   re-plans under the lock, refuses a stale digest (`plan_stale`, exit 4) or any CONFLICT (exit 3), then per RENAME row a
 *           compare-and-set `UPDATE products SET slug=new WHERE id AND slug=old` + the redirect row; all or nothing. A unique violation
 *           (another writer took a slug after the plan) rolls back and is `slug_taken` (exit 3): re-plan and re-quote.
 *   revert  by run id: per redirect row of the run a compare-and-set `slug=new_slug → old_slug`, then the redirect row is deleted; a row
 *           whose slug changed since is skipped, reported and keeps its redirect (run PARTIALLY_REVERTED, exit 3)
 */
import { randomUUID } from 'node:crypto';
import {
  importerRefoldPairs,
  planImporterRefold,
  planVendorRefold,
  refoldRowsSha256,
  type RefoldPlan,
  type RefoldScope,
  type RefoldSnapshot,
} from '@keyif/catalog-manifest/slug-refold';
import type pg from 'pg';
import type { ImportTarget } from './profile.js';

const REASON: Record<RefoldScope, string> = {
  importer: 'tr_fold_import',
  vendor: 'tr_fold_vendor',
};

async function snapshotRefold(
  client: pg.Client,
  scope: RefoldScope,
  pairs: ReturnType<typeof importerRefoldPairs>,
): Promise<RefoldSnapshot> {
  const products =
    scope === 'importer'
      ? await client.query(
          `SELECT p.id, p.name, p.slug, p.deleted_at IS NOT NULL AS deleted, s.product_key AS bound_key
             FROM products p LEFT JOIN catalog_source_products s ON s.product_id = p.id
            WHERE p.id = ANY($1::text[]) ORDER BY p.id`,
          [pairs.map((p) => p.productId)],
        )
      : await client.query(
          `SELECT p.id, p.name, p.slug, false AS deleted, NULL AS bound_key FROM products p
            WHERE p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM catalog_source_products s WHERE s.product_id = p.id)
            ORDER BY p.id`,
        );
  const holders = await client.query('SELECT id, slug FROM products');
  const redirects = await client.query(
    'SELECT old_slug, new_slug, product_id FROM product_slug_redirects ORDER BY old_slug',
  );
  return {
    products: products.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      slug: r.slug as string,
      deleted: r.deleted === true,
      boundKey: (r.bound_key as string | null) ?? null,
    })),
    slugHolders: Object.fromEntries(holders.rows.map((r) => [r.slug as string, r.id as string])),
    redirects: redirects.rows.map((r) => ({
      oldSlug: r.old_slug as string,
      newSlug: r.new_slug as string,
      productId: r.product_id as string,
    })),
  };
}

/** The plan against the database as it is now (read-only queries). */
export async function planRefold(
  client: pg.Client,
  scope: RefoldScope,
  only: string | null,
): Promise<RefoldPlan> {
  const pairs = scope === 'importer' ? importerRefoldPairs() : [];
  const snapshot = await snapshotRefold(client, scope, pairs);
  return scope === 'importer'
    ? planImporterRefold(pairs, snapshot, only)
    : planVendorRefold(snapshot, only);
}

export const refoldSummary = (plan: RefoldPlan) => ({
  scope: plan.scope,
  only: plan.only,
  counts: plan.counts,
  planSha256: plan.planSha256,
  rows: plan.rows,
});
export const refoldExitCode = (plan: RefoldPlan) => (plan.counts.CONFLICT ? 3 : 0);

async function inTransaction<T>(
  client: pg.Client,
  target: ImportTarget,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '300s'");
    const {
      rows: [row],
    } = await client.query('SELECT current_database() AS db');
    if (row.db !== target.database) throw new Error('unexpected_target');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('catalog-import'))");
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    // §9 S5: a slug another writer took after the plan (products.slug or product_slug_redirects.old_slug unique) → re-plan.
    if ((error as { code?: unknown } | null)?.code === '23505')
      throw new Error('slug_taken', { cause: error });
    throw error;
  }
}

export interface RefoldApplyInput {
  scope: RefoldScope;
  only: string | null;
  planSha256: string;
  yes: boolean;
  toolCommit: string;
  target: ImportTarget;
}
export interface RefoldApplyResult {
  runId: string | null;
  rowsSha256: string | null;
  renamed: number;
  counts: RefoldPlan['counts'];
  planSha256: string;
}

export async function applyRefold(
  client: pg.Client,
  input: RefoldApplyInput,
): Promise<RefoldApplyResult> {
  if (!input.yes) throw new Error('mutation_ack_required');
  if (!/^[a-f0-9]{64}$/.test(input.planSha256)) throw new Error('invalid_arguments');
  return inTransaction(client, input.target, async () => {
    const plan = await planRefold(client, input.scope, input.only);
    if (plan.planSha256 !== input.planSha256) throw new Error('plan_stale');
    if (plan.counts.CONFLICT) throw new Error('plan_conflict');
    const renames = plan.rows.filter((r) => r.class === 'RENAME');
    if (renames.length === 0)
      return {
        runId: null,
        rowsSha256: null,
        renamed: 0,
        counts: plan.counts,
        planSha256: plan.planSha256,
      };
    const runId = randomUUID();
    const rowsSha256 = refoldRowsSha256(plan.rows);
    await client.query(
      `INSERT INTO slug_refold_runs (id, scope, plan_sha256, rows_sha256, status, tool_commit, counts)
       VALUES ($1, $2, $3, $4, 'APPLIED', $5, $6::jsonb)`,
      [
        runId,
        input.scope,
        plan.planSha256,
        rowsSha256,
        input.toolCommit,
        JSON.stringify({ ...plan.counts, renamed: renames.length }),
      ],
    );
    for (const r of renames) {
      const updated = await client.query(
        'UPDATE products SET slug = $3 WHERE id = $1 AND slug = $2',
        [r.productId, r.old, r.new],
      );
      if (updated.rowCount !== 1) throw new Error('slug_changed_during_apply');
      await client.query(
        `INSERT INTO product_slug_redirects (old_slug, new_slug, product_id, run_id, reason) VALUES ($1, $2, $3, $4, $5)`,
        [r.old, r.new, r.productId, runId, REASON[input.scope]],
      );
    }
    return {
      runId,
      rowsSha256,
      renamed: renames.length,
      counts: plan.counts,
      planSha256: plan.planSha256,
    };
  });
}

export interface RefoldRevertInput {
  runId: string;
  rowsSha256: string;
  yes: boolean;
  target: ImportTarget;
}
export interface RefoldRevertResult {
  runId: string;
  status: 'REVERTED' | 'PARTIALLY_REVERTED';
  reverted: number;
  skipped: { productId: string; oldSlug: string; newSlug: string; code: string }[];
}

export async function revertRefold(
  client: pg.Client,
  input: RefoldRevertInput,
): Promise<RefoldRevertResult> {
  if (!input.yes) throw new Error('mutation_ack_required');
  return inTransaction(client, input.target, async () => {
    const run = await client.query(
      'SELECT id, rows_sha256, status FROM slug_refold_runs WHERE id = $1 FOR UPDATE',
      [input.runId],
    );
    if (!run.rows[0]) throw new Error('refold_run_unknown');
    if (run.rows[0].rows_sha256 !== input.rowsSha256) throw new Error('refold_run_mismatch');
    if (run.rows[0].status === 'REVERTED') throw new Error('refold_run_reverted');
    const rows = await client.query(
      `SELECT old_slug, new_slug, product_id FROM product_slug_redirects WHERE run_id = $1 ORDER BY product_id, old_slug FOR UPDATE`,
      [input.runId],
    );
    let reverted = 0;
    const skipped: RefoldRevertResult['skipped'] = [];
    for (const r of rows.rows) {
      const ref = {
        productId: r.product_id as string,
        oldSlug: r.old_slug as string,
        newSlug: r.new_slug as string,
      };
      await client.query('SAVEPOINT refold_row');
      try {
        const updated = await client.query(
          'UPDATE products SET slug = $3 WHERE id = $1 AND slug = $2',
          [ref.productId, ref.newSlug, ref.oldSlug],
        );
        if (updated.rowCount !== 1) {
          await client.query('ROLLBACK TO SAVEPOINT refold_row');
          skipped.push({ ...ref, code: 'slug_changed' });
          continue;
        }
        await client.query(
          'DELETE FROM product_slug_redirects WHERE old_slug = $1 AND run_id = $2',
          [ref.oldSlug, input.runId],
        );
        await client.query('RELEASE SAVEPOINT refold_row');
        reverted++;
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== '23505') throw error;
        await client.query('ROLLBACK TO SAVEPOINT refold_row');
        skipped.push({ ...ref, code: 'old_slug_taken' });
      }
    }
    const status = skipped.length ? 'PARTIALLY_REVERTED' : 'REVERTED';
    await client.query(
      `UPDATE slug_refold_runs SET status = $2, reverted_at = now() WHERE id = $1`,
      [input.runId, status],
    );
    return { runId: input.runId, status, reverted, skipped };
  });
}
