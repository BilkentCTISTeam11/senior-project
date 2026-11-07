/**
 * CV2-05v-6c `attachSnapshot`: the read side of the wave-2 attach. Fills `AttachSnapshot` (packages/catalog-manifest
 * `family-attach-types.ts`) exactly as documented there; the planner trusts it. Same conventions as `snapshot.ts`: every query is a
 * plain READ COMMITTED read, so a plan is not a point in time; that is safe because apply recomputes the chunk's slice under the
 * advisory lock with `FOR SHARE` (`locked = true`) and the database constraints are the backstop.
 */
import type pg from 'pg';
import { sha256 } from '@keyif/catalog-manifest';
import {
  attachFamilyId,
  attachProductId,
  type AttachFamilyInput,
  type AttachFamilySnapshot,
  type AttachSnapshot,
} from '@keyif/catalog-manifest/family-attach';

/** What the plan can collide with. Only these rows are read; customer data is never scanned. */
export interface AttachScope {
  /** Family keys (`abo:family:<hex>`) of the families the plan looks at. */
  productKeys: readonly string[];
  /** Every model key of those families, anchors included. */
  modelKeys: readonly string[];
}
export const EMPTY_ATTACH_SCOPE: AttachScope = { productKeys: [], modelKeys: [] };

/** Families with at least two models are the plan's business (single-model families are skipped by the planner). */
export function attachScope(
  families: readonly Pick<AttachFamilyInput, 'productKey' | 'members'>[],
): AttachScope {
  const multi = families.filter((f) => f.members.length >= 2);
  return {
    productKeys: multi.map((f) => f.productKey),
    modelKeys: multi.flatMap((f) => [...f.members]),
  };
}

/** `sha256(modelKey)[:8]` is the suffix of every sibling slug (`seedSlug`), so a slug that could collide ends in `-<suffix>`. */
const slugSuffix = (modelKey: string) => `-${sha256(modelKey).slice(0, 8)}`;

export async function attachSnapshot(
  client: pg.Client,
  locked = false,
  scope: AttachScope = EMPTY_ATTACH_SCOPE,
): Promise<AttachSnapshot> {
  const share = (of: string) => (locked ? ` FOR SHARE OF ${of}` : '');
  const categories = await client.query(
    `SELECT c.slug,c.status,NOT EXISTS(SELECT 1 FROM categories x WHERE x.parent_id=c.id) AS leaf FROM categories c${share('c')}`,
  );
  const rules = await client.query(
    `SELECT c.slug,r.allowed_anchors::text[] AS allowed_anchors FROM category_placement_rules r JOIN categories c ON c.id=r.category_id${share('r')}`,
  );
  const plan = await client.query(
    `SELECT id FROM plan_definitions WHERE code='vendor_free' ${locked ? 'FOR SHARE' : ''}`,
  );
  // The bound source product of each family key (abo only: `catalog_source_families` accepts nothing else).
  const sources = await client.query(
    "SELECT sp.id,sp.product_key,sp.product_id FROM catalog_source_products sp WHERE sp.source='abo' AND sp.product_key=ANY($1::text[])",
    [scope.productKeys],
  );
  const sourceByKey = new Map(sources.rows.map((r) => [r.product_key as string, r]));
  // Anchor models: the models whose own product is the source product's product (a sibling model names the sibling).
  const anchorModels = await client.query(
    "SELECT m.model_key,sp.product_key FROM catalog_source_models m JOIN catalog_source_products sp ON sp.id=m.source_product_id WHERE sp.source='abo' AND sp.product_key=ANY($1::text[]) AND m.product_id=sp.product_id ORDER BY m.model_key",
    [scope.productKeys],
  );
  const anchorModelKeys = new Map<string, string[]>();
  for (const r of anchorModels.rows)
    anchorModelKeys.set(r.product_key, [
      ...(anchorModelKeys.get(r.product_key) ?? []),
      r.model_key,
    ]);
  // The anchors as the database has them now.
  const anchorIds = sources.rows.map((r) => r.product_id as string);
  const anchors = await client.query(
    `SELECT p.id,p.status,p.deleted_at IS NOT NULL AS deleted,p.taken_down_at IS NOT NULL AS taken_down,p.vendor_id,v.status AS vendor_status,p.kind::text AS kind,p.is_bundle,c.slug AS category_slug,p.name FROM products p JOIN vendor_profiles v ON v.id=p.vendor_id JOIN categories c ON c.id=p.category_id WHERE p.id=ANY($1::text[])${share('p, v')}`,
    [anchorIds],
  );
  const anchorById = new Map(anchors.rows.map((r) => [r.id as string, r]));
  // The family that contains each anchor, with all its member rows (whoever created them).
  const familyRows = await client.query(
    `SELECT a.product_id AS anchor_id,f.id AS family_id,f.vendor_id,m.product_id,m.label,m.sort_order,m.is_default FROM product_family_members a JOIN product_families f ON f.id=a.family_id JOIN product_family_members m ON m.family_id=f.id WHERE a.product_id=ANY($1::text[]) ORDER BY a.product_id,m.sort_order,m.product_id${share('f, m')}`,
    [anchorIds],
  );
  const familyByAnchor = new Map<string, NonNullable<AttachFamilySnapshot['family']>>();
  const memberRows = new Map<
    string,
    Array<NonNullable<AttachFamilySnapshot['family']>['members'][number]>
  >();
  for (const r of familyRows.rows) {
    const members = memberRows.get(r.anchor_id) ?? [];
    members.push({
      productId: r.product_id,
      label: r.label,
      sortOrder: r.sort_order,
      isDefault: r.is_default,
    });
    memberRows.set(r.anchor_id, members);
    if (!familyByAnchor.has(r.anchor_id))
      familyByAnchor.set(r.anchor_id, { familyId: r.family_id, vendorId: r.vendor_id, members });
  }
  const families: Record<string, AttachFamilySnapshot> = {};
  for (const key of scope.productKeys) {
    const source = sourceByKey.get(key);
    if (!source) continue; // not bound: the planner reads a missing entry as "wave 1 has not imported the anchor"
    const row = anchorById.get(source.product_id);
    families[key] = {
      sourceProductId: source.id,
      anchorModelKeys: anchorModelKeys.get(key) ?? [],
      anchor: row
        ? {
            productId: row.id,
            status: row.status,
            deleted: row.deleted,
            takenDown: row.taken_down,
            vendorId: row.vendor_id,
            vendorStatus: row.vendor_status,
            kind: row.kind,
            isBundle: row.is_bundle,
            categorySlug: row.category_slug,
            name: row.name,
          }
        : null,
      family: familyByAnchor.get(source.product_id) ?? null,
    };
  }
  // Provenance models of every batch, by model key.
  const models = await client.query(
    'SELECT m.model_key,m.product_id,m.record_sha256,sp.product_key FROM catalog_source_models m JOIN catalog_source_products sp ON sp.id=m.source_product_id WHERE m.model_key=ANY($1::text[])',
    [scope.modelKeys],
  );
  // Rows a created product, slug or family could collide with, bound or not.
  const plannedIds = scope.modelKeys.map(attachProductId);
  const existing = await client.query(
    `SELECT id,slug FROM products WHERE id=ANY($1::text[]) OR right(slug,9)=ANY($2::text[])${locked ? ' FOR SHARE' : ''}`,
    [plannedIds, scope.modelKeys.map(slugSuffix)],
  );
  // CV2-17: former slugs with a planned suffix are taken too (never re-minted).
  const formerSlugs = await client.query(
    'SELECT old_slug FROM product_slug_redirects WHERE right(old_slug,9)=ANY($1::text[])',
    [scope.modelKeys.map(slugSuffix)],
  );
  const plannedIdSet = new Set(plannedIds);
  const familyIdRows = await client.query(
    `SELECT id FROM product_families WHERE id=ANY($1::text[])${locked ? ' FOR SHARE' : ''}`,
    [scope.productKeys.map(attachFamilyId)],
  );
  return {
    categories: Object.fromEntries(
      categories.rows.map((c) => [c.slug, { leaf: c.leaf, active: c.status === 'ACTIVE' }]),
    ),
    placementRules: Object.fromEntries(rules.rows.map((r) => [r.slug, r.allowed_anchors])),
    vendorFreePlan: plan.rowCount === 1,
    families,
    boundModels: Object.fromEntries(
      models.rows.map((m) => [
        m.model_key,
        { sourceProductKey: m.product_key, productId: m.product_id, recordSha256: m.record_sha256 },
      ]),
    ),
    // Only the ids the plan can mint (the slug-suffix match also returns unrelated products, whose ids are not a collision).
    productIds: existing.rows.map((p) => p.id as string).filter((id) => plannedIdSet.has(id)),
    productSlugs: [
      ...existing.rows.map((p) => p.slug as string),
      ...formerSlugs.rows.map((r) => r.old_slug as string),
    ],
    familyIds: familyIdRows.rows.map((r) => r.id as string),
  };
}

/** Like the seed's `requireVendorFreePlan`: one stable code instead of thousands of per-member BLOCKs. */
export function requireAttachVendorFreePlan(snap: AttachSnapshot): AttachSnapshot {
  if (!snap.vendorFreePlan) throw new Error('plan_vendor_free_missing');
  return snap;
}
