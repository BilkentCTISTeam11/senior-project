/**
 * CV2-05b-3 `report` (§2.11, §2.13): read-only comparison of what the plan says with what the database, the
 * bucket and (sampled) the public URL actually hold. Never writes. `ok` is true only when every check passed.
 */
import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import { classifyObjectsParallel } from './upload.js';
import type { ObjectStore } from './target.js';
import { isLiveClass, type ImportTarget } from './profile.js';
import { httpRequest, LOCAL_HTTP_POLICY, R2_HTTP_POLICY } from './public-http.js';

export interface ReportOptions {
  /** How many primary GLBs to fetch through the public URL and re-hash (0 = none). */
  sample?: number;
  remoteAssets?: boolean;
}
/** The facts of a planned record the report compares (the seed metadata record and the bulk one both have them). */
export interface ReportEntry {
  source: string;
  slug: string;
  modelKey: string;
  recordSha256: string;
  vendorSlug: string;
  ids: { productId: string; assetId: string };
  primary: { key: string; triangles: number };
  mobile: { key: string };
  images: ReadonlyArray<{ key: string }>;
}
export interface ReportSource {
  records: ReadonlyArray<{ record: ReportEntry }>;
  vendors: ReadonlyArray<{ slug: string }>;
}
export async function buildReport(
  client: pg.Client,
  store: ObjectStore,
  target: ImportTarget,
  plan: { uploadPlan: readonly SeedObject[] },
  source: ReportSource,
  options: ReportOptions = {},
) {
  const base = target.publicUrl.replace(/\/$/, '');
  const problems: string[] = [];
  const note = (code: string) => {
    if (problems.length < 50) problems.push(code);
  };
  const entries = source.records.map((s) => s.record);
  const productIds = entries.map((m) => m.ids.productId);
  const products = await client.query(
    'SELECT id,status,vendor_id,slug,deleted_at,moderated_version=content_version AS moderated FROM products WHERE id=ANY($1::text[])',
    [productIds],
  );
  const productById = new Map(products.rows.map((r) => [r.id as string, r]));
  const assets = await client.query(
    'SELECT id,product_id,status,is_current,version,glb_url,mobile_glb_url,glb_object_key,triangle_count,height_map IS NOT NULL AS has_map FROM assets_3d WHERE product_id=ANY($1::text[])',
    [productIds],
  );
  const images = await client.query(
    'SELECT id,product_id,url,object_key,sort_order FROM product_images WHERE product_id=ANY($1::text[]) ORDER BY product_id,sort_order',
    [productIds],
  );
  const provenance = await client.query(
    'SELECT m.model_key,m.record_sha256,m.private_name,m.asset_id FROM catalog_source_models m WHERE m.asset_id=ANY($1::text[])',
    [entries.map((m) => m.ids.assetId)],
  );
  const provenanceByModel = new Map(provenance.rows.map((r) => [r.model_key as string, r]));
  const bySource: Record<string, number> = {};
  let present = 0;
  let active = 0;
  let urlsOk = 0;
  for (const m of entries) {
    const product = productById.get(m.ids.productId);
    if (!product) {
      note(`product_missing:${m.slug}`);
      continue;
    }
    present++;
    bySource[m.source] = (bySource[m.source] ?? 0) + 1;
    if (product.status === 'ACTIVE' && !product.deleted_at) active++;
    const asset = assets.rows.find((a) => a.id === m.ids.assetId);
    if (
      !asset ||
      asset.status !== 'VALIDATED' ||
      !asset.is_current ||
      asset.version !== 1 ||
      !asset.has_map ||
      asset.triangle_count !== m.primary.triangles
    )
      note(`asset_state:${m.slug}`);
    const wantImages = m.images.map((i) => `${base}/${i.key}`);
    const gotImages = images.rows.filter((i) => i.product_id === m.ids.productId);
    if (
      asset?.glb_url === `${base}/${m.primary.key}` &&
      asset.mobile_glb_url === `${base}/${m.mobile.key}` &&
      asset.glb_object_key === m.primary.key &&
      gotImages.length === wantImages.length &&
      gotImages.every((i, n) => i.url === wantImages[n] && i.object_key === m.images[n]!.key)
    )
      urlsOk++;
    else note(`url_mismatch:${m.slug}`);
    const row = provenanceByModel.get(m.modelKey);
    if (!row || row.record_sha256 !== m.recordSha256 || row.private_name !== null)
      note(`provenance:${m.slug}`);
  }
  const vendors = await client.query(
    'SELECT v.id,v.slug FROM vendor_profiles v JOIN catalog_import_vendors b ON b.vendor_profile_id=v.id WHERE v.slug=ANY($1::text[])',
    [source.vendors.map((v) => v.slug)],
  );
  // Every product belongs to the bound importer vendor of its source (review n2).
  const vendorIdBySlug = new Map(vendors.rows.map((v) => [v.slug as string, v.id as string]));
  for (const m of entries) {
    const product = productById.get(m.ids.productId);
    if (product && product.vendor_id !== vendorIdBySlug.get(m.vendorSlug))
      note(`vendor_mismatch:${m.slug}`);
  }
  // Bucket: HEAD every planned object (length + sha256 metadata).
  const objects = { checked: 0, equal: 0, missing: 0, different: 0 };
  // Parallel under the shared cap of 8 (a bulk plan has tens of thousands of keys); the counts do not depend on the order.
  for (const state of (await classifyObjectsParallel(store, plan.uploadPlan)).values()) {
    objects.checked++;
    objects[state]++;
  }
  if (objects.equal !== objects.checked) note('objects_not_equal');
  // Public URL: a deterministic sample of primary GLBs fetched and re-hashed.
  const sample = { requested: options.sample ?? 0, ok: 0, failed: 0 };
  if (sample.requested > 0) {
    const policy =
      options.remoteAssets || isLiveClass(target.profile) ? R2_HTTP_POLICY : LOCAL_HTTP_POLICY;
    const glbs = plan.uploadPlan.filter((o) => o.contentType === 'model/gltf-binary');
    const step = Math.max(1, Math.floor(glbs.length / sample.requested));
    for (let i = 0; i < glbs.length && sample.ok + sample.failed < sample.requested; i += step) {
      const object = glbs[i]!;
      try {
        const response = await httpRequest(`${base}/${object.key}`, 'GET', policy, {
          maxBytes: object.bytes + 1,
        });
        const good =
          response.status === 200 &&
          response.body !== null &&
          response.body.length === object.bytes &&
          createHash('sha256').update(response.body).digest('hex') === object.sha256;
        if (good) sample.ok++;
        else sample.failed++;
      } catch {
        sample.failed++;
      }
    }
    if (sample.failed || sample.ok < Math.min(sample.requested, glbs.length)) note('public_sample');
  }
  const expected = entries.length;
  const ok =
    problems.length === 0 &&
    present === expected &&
    active === expected &&
    urlsOk === expected &&
    vendors.rowCount === source.vendors.length;
  return {
    ok,
    target: { database: target.database, bucket: target.bucket },
    planned: expected,
    products: { present, active, bySource },
    urlsOk,
    vendorsBound: vendors.rowCount,
    objects,
    publicSample: sample,
    problems,
  };
}
