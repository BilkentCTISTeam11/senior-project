import { pathToFileURL } from 'node:url';
import { pool } from './db.js';
import { config } from './config.js';
import { mobileGlbObjectKey } from './convert.js';
import { buildMobileDerivative, readGlb } from './glb.js';
import { getObject, putObject } from './storage.js';

export interface MobileBackfillPlan {
  mode: 'missing' | 'force' | 'all';
  planOnly: boolean;
  assetIds: string[];
  selectSql: string;
  selectParams: string[][];
  updateSql: string;
}

/** Pure CLI/query planning; importing this module never runs a backfill. */
export function planMobileBackfill(args: string[] = []): MobileBackfillPlan {
  let force = false, all = false, confirm = false;
  const ids: string[] = [];
  for (const arg of args) {
    if (arg === '--force') force = true;
    else if (arg === '--all') all = true;
    else if (arg === '--confirm') confirm = true;
    else if (arg.startsWith('--asset-id=')) {
      const id = arg.slice('--asset-id='.length).trim();
      if (!id) throw new Error('--asset-id requires a nonempty id');
      ids.push(id);
    } else throw new Error(`Unknown mobile backfill argument: ${arg}`);
  }
  const assetIds = [...new Set(ids)];
  if (all && (force || assetIds.length)) throw new Error('--all cannot be combined with --force or --asset-id');
  if (force && !assetIds.length) throw new Error('--force requires explicit --asset-id values');
  if (assetIds.length && !force) throw new Error('--asset-id requires --force');
  if (confirm && !all) throw new Error('--confirm requires --all');
  const mode = all ? 'all' : force ? 'force' : 'missing';
  const eligibility = mode === 'missing'
    ? "a.status = 'VALIDATED' AND a.mobile_glb_url IS NULL"
    : "a.status IN ('VALIDATED', 'ADMIN_REVIEW')";
  return {
    mode, planOnly: all && !confirm, assetIds,
    // Only OBJECT products have an object model; surface/opening products are skipped (main, catalogue v2 #25).
    selectSql: `SELECT a.id, a.product_id, a.status, a.glb_object_key, a.updated_at::text AS updated_at FROM assets_3d a
      JOIN products p ON p.id = a.product_id
      WHERE p.kind = 'OBJECT' AND ${eligibility} AND a.glb_object_key IS NOT NULL${force ? ' AND a.id = ANY($1::text[])' : ''}
      ORDER BY a.created_at, a.id`,
    selectParams: force ? [assetIds] : [],
    updateSql: `UPDATE assets_3d SET mobile_glb_url = $2, updated_at = now()
      WHERE id = $1 AND status = $3 AND glb_object_key = $4 AND updated_at = $5${mode === 'missing' ? ' AND mobile_glb_url IS NULL' : ''}`,
  };
}

interface PendingAsset {
  id: string;
  product_id: string;
  status: 'VALIDATED' | 'ADMIN_REVIEW';
  glb_object_key: string;
  // Keep PostgreSQL microseconds; pg's default Date parser truncates them.
  updated_at: string;
}

export async function backfillMobile(args: string[] = []): Promise<void> {
  const plan = planMobileBackfill(args);
  const { rows } = await pool.query<PendingAsset>(plan.selectSql, plan.selectParams);
  // Print the exact selected snapshot before any storage read or write.
  console.log(JSON.stringify({ type: 'plan', mode: plan.mode, planOnly: plan.planOnly, count: rows.length, assetIds: rows.map((asset) => asset.id) }));
  if (plan.mode === 'force' && (rows.length !== plan.assetIds.length || plan.assetIds.some((id) => !rows.some((asset) => asset.id === id)))) {
    throw new Error('Forced regeneration aborted: not all requested assets have an eligible stored GLB');
  }
  let updated = 0, failed = 0, skipped = 0, bytes = 0;
  const started = Date.now();
  if (!plan.planOnly) for (const asset of rows) {
    const start = Date.now();
    try {
      const original = await getObject(asset.glb_object_key);
      const { buffer, report } = await buildMobileDerivative(await readGlb(original), {
        maxTriangles: config.MOBILE_MAX_TRIANGLES,
        maxTexturePx: config.MOBILE_MAX_TEXTURE_PX,
      }, original.length);
      const key = mobileGlbObjectKey(asset.id, asset.product_id, buffer);
      const url = await putObject(key, buffer, 'model/gltf-binary');
      const result = await pool.query(plan.updateSql, [asset.id, url, asset.status, asset.glb_object_key, asset.updated_at]);
      const written = result.rowCount === 1;
      if (written) { updated++; bytes += buffer.length; } else skipped++;
      console.log(JSON.stringify({ type: 'asset', assetId: asset.id, result: written ? 'updated' : 'skipped', key, url, ...report, bytes: buffer.length, durationMs: Date.now() - start }));
    } catch (err) {
      failed++;
      console.error(JSON.stringify({ type: 'asset', assetId: asset.id, result: 'failed', bytes: 0, durationMs: Date.now() - start, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  console.log(JSON.stringify({ type: 'summary', mode: plan.mode, planOnly: plan.planOnly, planned: rows.length, updated, failed, skipped, bytes, durationMs: Date.now() - started }));
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void (async () => {
    try {
      await backfillMobile(process.argv.slice(2));
    } finally {
      await pool.end();
    }
  })().catch((err: unknown) => {
    console.error(JSON.stringify({ type: 'error', error: err instanceof Error ? err.message : String(err) }));
    process.exitCode = 1;
  });
}
