/**
 * CV2-05v-6c `report --kind attach` (spec 9.7): read-only comparison of what the plan says with what the database, the bucket and
 * (sampled) the public URL hold. Never writes. A family counts as *applied* when the plan finds at least one of its siblings already
 * attached (NOOP); the families still waiting (class ATTACH) are only counted. `ok` is true only when nothing was found wrong and
 * at least one family is applied.
 */
import { createHash } from 'node:crypto';
import type pg from 'pg';
import {
  GLB_CONTENT_TYPE,
  seedObjectKeys,
  type SeedObject,
} from '@keyif/catalog-manifest/seed-import';
import type {
  AttachMemberSource,
  AttachPlanFamily,
  AttachPlanMember,
  FamilyAttachPlan,
} from '@keyif/catalog-manifest/family-attach';
import type { AttachPlanBase } from './attach.js';
import { isLiveClass, type ImportTarget } from './profile.js';
import { httpRequest, LOCAL_HTTP_POLICY, R2_HTTP_POLICY } from './public-http.js';
import type { ObjectStore } from './target.js';
import { headObject } from './upload.js';

export interface AttachReportOptions {
  /** How many primary GLBs to fetch through the public URL and re-hash (0 = none). */
  sample?: number;
}

/** The objects an attached member must have in the bucket: primary, mobile and images, keyed like `seedObjectKeys`. */
export function attachedObjects(
  family: AttachPlanFamily,
  member: AttachPlanMember,
  src: AttachMemberSource,
  derivedMobile: AttachPlanBase['derivedMobile'],
): SeedObject[] {
  const keys = seedObjectKeys(
    {
      productKey: family.productKey,
      modelKey: member.modelKey,
      productId: member.productId,
      assetId: member.assetId,
      imageIds: member.imageIds,
    },
    src.images.map((i) => i.ext),
  );
  const mobile = src.mobile ?? derivedMobile?.[member.modelKey];
  if (!mobile) throw new Error('attach_member_source_missing');
  return [
    {
      key: keys.primary,
      sha256: src.primary.sha256,
      bytes: src.primary.bytes,
      contentType: GLB_CONTENT_TYPE,
    },
    { key: keys.mobile, sha256: mobile.sha256, bytes: mobile.bytes, contentType: GLB_CONTENT_TYPE },
    ...src.images.map((image, i) => ({
      key: keys.images[i]!,
      sha256: image.sha256,
      bytes: image.bytes,
      contentType: image.contentType,
    })),
  ];
}

export async function buildAttachReport(
  client: pg.Client,
  store: ObjectStore,
  target: ImportTarget,
  plan: FamilyAttachPlan,
  base: AttachPlanBase,
  options: AttachReportOptions = {},
) {
  const root = target.publicUrl.replace(/\/$/, '');
  const problems: string[] = [];
  const note = (code: string) => {
    if (problems.length < 50) problems.push(code);
  };
  const sources = new Map(base.members.map((m) => [m.modelKey, m]));
  const applied = plan.families.filter((f) => f.members.some((m) => m.class === 'NOOP'));
  const pending = plan.families.filter((f) => f.class === 'ATTACH');
  const attached = applied.flatMap((f) =>
    f.members.filter((m) => m.class === 'NOOP').map((m) => ({ family: f, member: m })),
  );
  const productIds = attached.map((a) => a.member.productId);
  const anchorIds = applied.map((f) => f.anchorProductId).filter((id): id is string => id !== null);
  const familyIds = applied.map((f) => f.familyId).filter((id): id is string => id !== null);

  const products = await client.query(
    'SELECT id,status,vendor_id,slug,deleted_at,taken_down_at,moderated_version=content_version AS moderated FROM products WHERE id=ANY($1::text[])',
    [[...productIds, ...anchorIds]],
  );
  const productById = new Map(products.rows.map((r) => [r.id as string, r]));
  const assets = await client.query(
    'SELECT id,product_id,status,is_current,version,glb_url,mobile_glb_url,glb_object_key,triangle_count,height_map IS NOT NULL AS has_map FROM assets_3d WHERE product_id=ANY($1::text[])',
    [productIds],
  );
  const assetByProduct = new Map(assets.rows.map((r) => [r.product_id as string, r]));
  const images = await client.query(
    'SELECT id,product_id,url,object_key,sort_order FROM product_images WHERE product_id=ANY($1::text[]) ORDER BY product_id,sort_order',
    [productIds],
  );
  const imagesByProduct = new Map<string, typeof images.rows>();
  for (const r of images.rows)
    imagesByProduct.set(r.product_id, [...(imagesByProduct.get(r.product_id) ?? []), r]);
  const models = await client.query(
    'SELECT m.model_key,m.product_id,m.record_sha256,m.private_name,m.asset_id,sp.product_key FROM catalog_source_models m JOIN catalog_source_products sp ON sp.id=m.source_product_id WHERE m.product_id=ANY($1::text[])',
    [productIds],
  );
  const modelByProduct = new Map(models.rows.map((r) => [r.product_id as string, r]));
  const memberRows = await client.query(
    'SELECT family_id,product_id,label,axis::text AS axis,colour_hex,is_default,sort_order FROM product_family_members WHERE family_id=ANY($1::text[]) ORDER BY family_id,sort_order,product_id',
    [familyIds],
  );
  const membersByFamily = new Map<string, typeof memberRows.rows>();
  for (const r of memberRows.rows)
    membersByFamily.set(r.family_id, [...(membersByFamily.get(r.family_id) ?? []), r]);
  const familyRows = await client.query(
    'SELECT f.id,f.vendor_id,sf.family_id IS NOT NULL AS importer_owned FROM product_families f LEFT JOIN catalog_source_families sf ON sf.family_id=f.id WHERE f.id=ANY($1::text[])',
    [familyIds],
  );
  const familyById = new Map(familyRows.rows.map((r) => [r.id as string, r]));

  const familiesOut: Array<{ productKey: string; familyId: string; members: number }> = [];
  for (const family of applied) {
    const key = family.productKey;
    const rows = family.familyId ? (membersByFamily.get(family.familyId) ?? []) : [];
    const familyRow = family.familyId ? familyById.get(family.familyId) : undefined;
    const noop = family.members.filter((m) => m.class === 'NOOP');
    if (!familyRow || !family.anchorProductId) {
      note(`family_missing:${key}`);
      continue;
    }
    familiesOut.push({ productKey: key, familyId: family.familyId!, members: rows.length });
    // member count: the anchor plus every attached sibling (an importer-owned family holds nothing else)
    if (rows.length !== 1 + noop.length) note(`family_members:${key}`);
    if (new Set(rows.map((r) => r.label)).size !== rows.length) note(`family_labels:${key}`);
    if (rows.filter((r) => r.is_default).length !== 1) note(`family_default:${key}`);
    const anchorRow = rows.find((r) => r.product_id === family.anchorProductId);
    if (!anchorRow) note(`family_anchor:${key}`);
    else if (familyRow.importer_owned && (anchorRow.sort_order !== 0 || !anchorRow.is_default))
      note(`family_anchor:${key}`);
    if (familyRow.vendor_id !== productById.get(family.anchorProductId)?.vendor_id)
      note(`vendor_mismatch:${key}`);
    for (const member of noop) {
      const tag = member.modelKey;
      const product = productById.get(member.productId);
      const row = rows.find((r) => r.product_id === member.productId);
      if (!product) {
        note(`product_missing:${tag}`);
        continue;
      }
      if (product.status !== 'ACTIVE' || product.deleted_at || product.taken_down_at)
        note(`not_active:${tag}`);
      if (!product.moderated) note(`not_moderated:${tag}`);
      if (product.vendor_id !== familyRow.vendor_id) note(`vendor_mismatch:${tag}`);
      if (
        !row ||
        row.label !== member.label ||
        row.axis !== member.axis ||
        (row.colour_hex ?? null) !== member.colourHex ||
        row.sort_order !== member.sortOrder ||
        row.is_default
      )
        note(`membership:${tag}`);
      const model = modelByProduct.get(member.productId);
      if (
        !model ||
        model.model_key !== member.modelKey ||
        model.record_sha256 !== member.recordSha256 ||
        model.private_name !== null ||
        model.product_key !== key ||
        model.asset_id !== member.assetId
      )
        note(`provenance:${tag}`);
      const src = sources.get(member.modelKey);
      if (!src) {
        note(`source_missing:${tag}`);
        continue;
      }
      const asset = assetByProduct.get(member.productId);
      if (
        !asset ||
        asset.status !== 'VALIDATED' ||
        !asset.is_current ||
        asset.version !== 1 ||
        !asset.has_map ||
        asset.triangle_count !== src.primary.triangles
      )
        note(`asset_state:${tag}`);
      const wanted = attachedObjects(family, member, src, base.derivedMobile);
      const wantImages = wanted.slice(2);
      const got = imagesByProduct.get(member.productId) ?? [];
      if (
        asset?.glb_url === `${root}/${wanted[0]!.key}` &&
        asset.mobile_glb_url === `${root}/${wanted[1]!.key}` &&
        asset.glb_object_key === wanted[0]!.key &&
        got.length === wantImages.length &&
        got.every(
          (i, n) =>
            i.url === `${root}/${wantImages[n]!.key}` && i.object_key === wantImages[n]!.key,
        )
      ) {
        /* urls ok */
      } else note(`url_mismatch:${tag}`);
    }
  }

  // Bucket: HEAD every object of every attached member (length, sha256 metadata and content type).
  const objects = { checked: 0, equal: 0, missing: 0, different: 0 };
  const glbs: SeedObject[] = [];
  for (const { family, member } of attached) {
    const src = sources.get(member.modelKey);
    if (!src) continue;
    for (const object of attachedObjects(family, member, src, base.derivedMobile)) {
      objects.checked++;
      objects[await headObject(store, object)]++;
      if (object.contentType === GLB_CONTENT_TYPE) glbs.push(object);
    }
  }
  if (objects.equal !== objects.checked) note('objects_not_equal');
  // Public URL: a deterministic sample of GLBs fetched and re-hashed.
  const sample = { requested: options.sample ?? 0, ok: 0, failed: 0 };
  if (sample.requested > 0) {
    const policy = isLiveClass(target.profile) ? R2_HTTP_POLICY : LOCAL_HTTP_POLICY;
    const step = Math.max(1, Math.floor(glbs.length / sample.requested));
    for (let i = 0; i < glbs.length && sample.ok + sample.failed < sample.requested; i += step) {
      const object = glbs[i]!;
      try {
        const response = await httpRequest(`${root}/${object.key}`, 'GET', policy, {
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
  if (applied.length === 0) note('nothing_attached');
  return {
    ok: problems.length === 0,
    target: { database: target.database, bucket: target.bucket },
    families: { applied: applied.length, pending: pending.length },
    members: {
      attached: attached.length,
      pending: pending.reduce((n, f) => n + f.created, 0),
    },
    // per product: the family id and its member count, for the operations log
    perFamily: familiesOut,
    objects,
    publicSample: sample,
    problems,
  };
}
