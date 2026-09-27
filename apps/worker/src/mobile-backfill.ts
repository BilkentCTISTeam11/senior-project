import { pool } from './db.js';
import { config } from './config.js';
import { buildMobileDerivative, readGlb } from './glb.js';
import { getObject, putObject } from './storage.js';

interface PendingAsset {
  id: string;
  product_id: string;
  glb_object_key: string;
}

async function main(): Promise<void> {
  const { rows } = await pool.query<PendingAsset>(`
    SELECT id, product_id, glb_object_key FROM assets_3d
    WHERE status = 'VALIDATED' AND mobile_glb_url IS NULL AND glb_object_key IS NOT NULL
    ORDER BY created_at, id
  `);
  const results: Record<string, string | number>[] = [];
  let failed = 0;
  for (const asset of rows) {
    try {
      const original = await getObject(asset.glb_object_key);
      const { buffer, report } = await buildMobileDerivative(await readGlb(original), {
        maxTriangles: config.MOBILE_MAX_TRIANGLES,
        maxTexturePx: config.MOBILE_MAX_TEXTURE_PX,
      }, original.length);
      const url = await putObject(`products/${asset.product_id}/assets/${asset.id}.mobile.glb`, buffer, 'model/gltf-binary');
      await pool.query(
        `UPDATE assets_3d SET mobile_glb_url = $2, updated_at = now()
         WHERE id = $1 AND status = 'VALIDATED' AND mobile_glb_url IS NULL`,
        [asset.id, url],
      );
      results.push({
        assetId: asset.id,
        trisBefore: report.trianglesBefore,
        trisAfter: report.trianglesAfter,
        maxPxBefore: report.maxTexturePxBefore,
        maxPxAfter: report.maxTexturePxAfter,
        bytesBefore: report.bytesBefore,
        bytesAfter: report.bytesAfter,
      });
    } catch (err) {
      failed++;
      console.error(`Mobile derivative failed for ${asset.id}:`, err);
    }
  }
  console.table(results);
  console.log(`Backfill: ${results.length} updated, ${failed} failed, ${rows.length} pending at start.`);
  await pool.end();
  if (failed) process.exitCode = 1;
}

void main().catch(async (err: unknown) => {
  console.error(err);
  await pool.end();
  process.exitCode = 1;
});
