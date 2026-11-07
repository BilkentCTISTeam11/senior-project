import type pg from 'pg';
import {
  seedSlug,
  type PlanSource,
  type SeedSnapshot,
  type VerifiedSeedInputs,
} from '@keyif/catalog-manifest/seed-import';
/** What the plan can collide with. Only these rows are read; customer data (emails, products) is never scanned. */
export interface SnapshotScope {
  vendorSlugs: readonly string[];
  vendorEmails: readonly string[];
  productIds: readonly string[];
  productSlugs: readonly string[];
}
export const EMPTY_SCOPE: SnapshotScope = {
  vendorSlugs: [],
  vendorEmails: [],
  productIds: [],
  productSlugs: [],
};
export function snapshotScope(verified: VerifiedSeedInputs): SnapshotScope {
  return {
    vendorSlugs: verified.defaults.vendors.map((v) => v.slug),
    vendorEmails: verified.defaults.vendors.map((v) => v.email.toLowerCase()),
    productIds: verified.selected.map((s) => s.ids.productId),
    productSlugs: verified.selected.map((s) => seedSlug(s.publicName, s.productKey)),
  };
}
/** Same scope from a plan source (verified manifests or committed metadata). */
export function scopeOfSource(source: PlanSource): SnapshotScope {
  return {
    vendorSlugs: source.vendors.map((v) => v.slug),
    vendorEmails: source.vendors.map((v) => v.email.toLowerCase()),
    productIds: source.records.map((s) => s.record.ids.productId),
    productSlugs: source.records.map((s) => s.record.slug),
  };
}
/** Scope of a bulk plan (CV2-05f3): the one vendor and the anchors' product ids and slugs; the snapshot query itself is the anchor-only one below. */
export function scopeOfBulk(
  vendor: { slug: string; email: string },
  records: ReadonlyArray<{ ids: { productId: string }; slug: string }>,
): SnapshotScope {
  return {
    vendorSlugs: [vendor.slug],
    vendorEmails: [vendor.email.toLowerCase()],
    productIds: records.map((r) => r.ids.productId),
    productSlugs: records.map((r) => r.slug),
  };
}
/**
 * Preflight: a database without the `vendor_free` plan was never bootstrapped, so every record would BLOCK with
 * `plan_vendor_free_missing`. Say so once, with one stable code, instead of thousands of per-record issues. The
 * remedy is `seed:bootstrap` (docs/tasks/catalog/CV2-05h-ops-runbook.md, step 2.1). Runs before any write.
 */
export function requireVendorFreePlan(snap: SeedSnapshot): SeedSnapshot {
  if (!snap.vendorFreePlan) throw new Error('plan_vendor_free_missing');
  return snap;
}
/**
 * Read-only description of the target for the plan. Each query runs in READ COMMITTED, so this is not a
 * single point in time; that is safe because `apply` recomputes the plan under the advisory lock with FOR SHARE
 * and unique constraints are the backstop (worst case `plan_stale` or a rolled-back transaction).
 * Caller owns transaction and advisory lock when locked=true.
 */
export async function snapshot(
  client: pg.Client,
  locked = false,
  scope: SnapshotScope = EMPTY_SCOPE,
): Promise<SeedSnapshot> {
  const categories = await client.query(
    `SELECT c.id,c.slug,c.status,NOT EXISTS(SELECT 1 FROM categories x WHERE x.parent_id=c.id) AS leaf FROM categories c ${locked ? 'FOR SHARE OF c' : ''}`,
  );
  const rules = await client.query(
    `SELECT c.slug,r.allowed_anchors FROM category_placement_rules r JOIN categories c ON c.id=r.category_id ${locked ? 'FOR SHARE OF r' : ''}`,
  );
  const plan = await client.query(
    `SELECT id FROM plan_definitions WHERE code='vendor_free' ${locked ? 'FOR SHARE' : ''}`,
  );
  const products = await client.query('SELECT product_key,product_id FROM catalog_source_products');
  // Anchor models only (CV2-05v-6a): a model whose own product is its source product's product. The models of
  // attached family siblings (`m.product_id <> p.product_id`) belong to the attach snapshot; the seed/bulk planner
  // would otherwise report every anchor as `family_has_unseen_child` the moment a sibling exists.
  const models = await client.query(
    'SELECT m.model_key,m.record_sha256,p.product_key FROM catalog_source_models m JOIN catalog_source_products p ON p.id=m.source_product_id WHERE m.product_id=p.product_id',
  );
  const existing = await client.query(
    'SELECT id,slug FROM products WHERE id=ANY($1::text[]) OR slug=ANY($2::text[])',
    [scope.productIds, scope.productSlugs],
  );
  // CV2-17: a former slug (product_slug_redirects) is taken like a live one (`slug_taken`), so it is never re-minted.
  const formerSlugs = await client.query(
    'SELECT old_slug FROM product_slug_redirects WHERE old_slug=ANY($1::text[])',
    [scope.productSlugs],
  );
  const vendors = await client.query(
    `SELECT v.slug,v.id,v.user_id,b.vendor_profile_id,b.user_id AS bound_user FROM vendor_profiles v LEFT JOIN catalog_import_vendors b ON b.slug=v.slug WHERE v.slug=ANY($1::text[])`,
    [scope.vendorSlugs],
  );
  const users = await client.query(
    'SELECT lower(email) AS email FROM users WHERE lower(email)=ANY($1::text[])',
    [scope.vendorEmails],
  );
  const state: Record<string, 'bound' | 'unbound'> = Object.fromEntries(
    vendors.rows.map((v) => [
      v.slug,
      v.vendor_profile_id === v.id && v.bound_user === v.user_id ? 'bound' : 'unbound',
    ]),
  );
  // A user holding a vendor's planned email without a profile+binding is a collision too.
  const emailOf = new Map(scope.vendorSlugs.map((slug, i) => [scope.vendorEmails[i]!, slug]));
  for (const u of users.rows) {
    const slug = emailOf.get(u.email);
    if (slug && !Object.hasOwn(state, slug)) state[slug] = 'unbound';
  }
  return {
    categories: Object.fromEntries(
      categories.rows.map((c) => [c.slug, { leaf: c.leaf, active: c.status === 'ACTIVE' }]),
    ),
    placementRules: Object.fromEntries(rules.rows.map((r) => [r.slug, r.allowed_anchors])),
    vendorFreePlan: plan.rowCount === 1,
    boundProducts: Object.fromEntries(
      products.rows.map((p) => [p.product_key, { productId: p.product_id }]),
    ),
    boundModels: Object.fromEntries(
      models.rows.map((m) => [
        m.model_key,
        { productKey: m.product_key, recordSha256: m.record_sha256 },
      ]),
    ),
    productIds: existing.rows.map((p) => p.id),
    productSlugs: [
      ...existing.rows.map((p) => p.slug),
      ...formerSlugs.rows.map((r) => r.old_slug as string),
    ],
    vendors: state,
  };
}
