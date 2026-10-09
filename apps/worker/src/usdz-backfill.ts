import { pathToFileURL } from 'node:url';
import { pool } from './db.js';
import { config } from './config.js';
import { glbToUsdz, usdzObjectKey } from './convert.js';
import { getObject, putObject } from './storage.js';

export const pendingUsdzSql = `
  SELECT id, product_id, glb_object_key FROM assets_3d
  WHERE status = 'VALIDATED' AND usdz_url IS NULL AND glb_object_key IS NOT NULL
  ORDER BY created_at, id
`;
interface PendingAsset {
  id: string;
  product_id: string;
  glb_object_key: string;
}

export async function backfillUsdz(options: { force?: boolean; assetIds?: string[] } = {}): Promise<void> {
  if (config.BLENDER_MODE === 'off') {
    console.log('USDZ backfill skipped: BLENDER_MODE=off. No database or storage writes.');
    return;
  }
  // Force is deliberately scoped: never rewrite every existing derivative accidentally.
  if (options.force && !options.assetIds?.length) throw new Error('--force requires explicit --asset-id values');
  const sql = options.force
    ? `SELECT id, product_id, glb_object_key FROM assets_3d
       WHERE status = 'VALIDATED' AND glb_object_key IS NOT NULL AND id = ANY($1::text[])
       ORDER BY created_at, id`
    : pendingUsdzSql;
  const { rows } = await pool.query<PendingAsset>(sql, options.force ? [options.assetIds] : undefined);
  if (options.force && rows.length !== new Set(options.assetIds).size) {
    throw new Error('Forced regeneration aborted: not all requested assets have a validated stored GLB');
  }
  let updated = 0;
  let failed = 0;
  let skipped = 0;
  let bytes = 0;
  const started = Date.now();
  for (const asset of rows) {
    const start = Date.now();
    try {
      const glb = await getObject(asset.glb_object_key);
      const buffer = await glbToUsdz(glb);
      const key = usdzObjectKey(asset.id, asset.product_id, buffer);
      const url = await putObject(key, buffer, 'model/vnd.usdz+zip');
      const result = await pool.query(
        `UPDATE assets_3d SET usdz_url = $2
         WHERE id = $1 AND status = 'VALIDATED'${options.force ? '' : ' AND usdz_url IS NULL'}`,
        [asset.id, url],
      );
      const written = result.rowCount === 1;
      if (written) { updated++; bytes += buffer.length; } else { skipped++; }
      console.log(JSON.stringify({ assetId: asset.id, result: written ? 'updated' : 'skipped', key, url, bytes: buffer.length, durationMs: Date.now() - start }));
    } catch (err) {
      failed++;
      console.error(JSON.stringify({ assetId: asset.id, result: 'failed', bytes: 0, durationMs: Date.now() - start, error: (err as Error).message }));
    }
  }
  console.log(`USDZ backfill: ${updated} updated, ${failed} failed, ${skipped} skipped, ${rows.length} pending at start; ${bytes} bytes, ${Date.now() - started} ms.`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const assetIds = args.filter((arg) => arg.startsWith('--asset-id=')).map((arg) => arg.slice('--asset-id='.length));
  void backfillUsdz({ force: args.includes('--force'), assetIds }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  }).finally(() => pool.end());
}
