import { pool } from './db.js';
import { computeHeightMap, readGlb } from './glb.js';
import { getObject } from './storage.js';

interface AssetRow { id: string; glb_object_key: string }

async function main(): Promise<void> {
  const { rows } = await pool.query<AssetRow>(`
    SELECT a.id, a.glb_object_key FROM assets_3d a
    JOIN products p ON p.id = a.product_id
    WHERE p.kind = 'OBJECT' AND a.status = 'VALIDATED' AND a.height_map IS NULL AND a.glb_object_key IS NOT NULL
    ORDER BY a.created_at, a.id
  `);
  let updated = 0;
  let failed = 0;
  for (const asset of rows) {
    try {
      const map = computeHeightMap(await readGlb(await getObject(asset.glb_object_key)));
      await pool.query(
        `UPDATE assets_3d SET height_map = $2::jsonb, updated_at = now()
         WHERE id = $1 AND status = 'VALIDATED' AND height_map IS NULL`,
        [asset.id, JSON.stringify(map)],
      );
      updated++;
    } catch (error) {
      failed++;
      console.error(`Height map failed for ${asset.id}:`, error);
    }
  }
  console.log(`Height maps: ${updated} updated, ${failed} failed, ${rows.length} pending at start.`);
  await pool.end();
  if (failed) process.exitCode = 1;
}

void main().catch(async (error: unknown) => {
  console.error(error);
  await pool.end();
  process.exitCode = 1;
});
