/**
 * CV2-05v-6c `plan | apply --kind attach` (wave 2 spec 9.3-9.4).
 *
 * Attach is a separate path from the seed import: a sibling model of a family becomes an ordinary product that is a member of its
 * anchor's `ProductFamily`. `planAttach` is the planner (pure, 6b) fed by the attach snapshot (6c); `applyAttach` writes it:
 *
 *  - the approved plan digest is recomputed from a fresh read-only snapshot and must be equal (`plan_stale`);
 *  - BLOCK or CONFLICT anywhere in the plan stops the run before any write;
 *  - chunks run in plan order, one transaction each under the importer advisory lock; before every chunk's BEGIN (outside the lock)
 *    the primary and the mobile GLB of every CREATE member of that chunk are HEAD-checked through the public URL (B3);
 *  - inside the transaction the chunk's families are re-planned with FOR SHARE and their slice must equal the approved slice
 *    (class and desired rows); any drift aborts that chunk with no write and stops the run (earlier chunks stay committed);
 *  - only INSERTs: no existing product, source product, family or membership row is updated;
 *  - `maxChunks` stops after N chunks (the canary is `--max-chunks 1`).
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { HeightMapSchema, uuid5, type SeedObject } from '@keyif/catalog-manifest/seed-import';
import {
  attachPlanExitCode,
  planFamilyAttach,
  type AttachPlanFamily,
  type AttachPlanInput,
  type AttachPlanMember,
  type AttachMemberSource,
  type FamilyAttachPlan,
} from '@keyif/catalog-manifest/family-attach';
import {
  insert,
  preflightCheckReason,
  preflightErrorReason,
  publicPreflightFailed,
  SQL_NOW,
  transaction,
  type HeadVerifier,
  type PreflightFailure,
  type StagedRecord,
} from './apply.js';
import { assertNotHalted } from './attach-latch.js';
import { attachScope, attachSnapshot, requireAttachVendorFreePlan } from './attach-snapshot.js';
import { assertImportableCategory } from './reserved-categories.js';
import type { ImportTarget } from './profile.js';
import { flagTestListing } from './test-listing.js';

/** The plan input without the snapshot (the snapshot is read per run and per chunk). */
export type AttachPlanBase = Omit<AttachPlanInput, 'snapshot'>;

export async function planAttach(
  client: pg.Client,
  base: AttachPlanBase,
  options: { locked?: boolean; only?: ReadonlySet<string> } = {},
): Promise<FamilyAttachPlan> {
  const families = options.only
    ? base.families.filter((f) => options.only!.has(f.productKey))
    : base.families;
  const snapshot = requireAttachVendorFreePlan(
    await attachSnapshot(client, options.locked ?? false, attachScope(families)),
  );
  return planFamilyAttach({ ...base, families, snapshot });
}

/** The operator-facing summary of a plan (printed by `plan --kind attach`). */
export function attachSummary(plan: FamilyAttachPlan) {
  return {
    counts: plan.counts,
    planSha256: plan.planSha256,
    uploadPlanSha256: plan.uploadPlanSha256,
    // G-R1: the objects/bytes figure the owner is quoted, and the formula it comes from.
    objects: plan.uploadPlan.length,
    bytes: plan.uploadPlan.reduce((n, o) => n + o.bytes, 0),
    chunks: plan.chunks.map((c) => ({
      index: c.index,
      wave: c.wave,
      canary: c.canary,
      families: c.families.length,
      created: c.created,
    })),
    canary: plan.canary,
    issues: plan.families
      .filter((f) => f.class === 'BLOCK' || f.class === 'CONFLICT')
      .flatMap((f) =>
        f.members
          .filter((m) => m.class === 'BLOCK' || m.class === 'CONFLICT')
          .map((m) => ({
            productKey: f.productKey,
            modelKey: m.modelKey,
            class: m.class,
            code: m.code,
          })),
      ),
  };
}
export const attachExitCode = attachPlanExitCode;

export interface AttachApplyInput {
  base: AttachPlanBase;
  target: ImportTarget;
  /** The approved digest of the whole plan. */
  planSha256: string;
  yes: boolean;
  toolCommit: string;
  /** Height map and mobile facts per sibling model (`stage.json`). */
  staged: Readonly<Record<string, StagedRecord>>;
  verifyPublicObject?: HeadVerifier;
  /** Stop after this many chunks (the canary is 1). */
  maxChunks?: number;
  /**
   * R3: running more than one chunk needs the batch id of a COMMITTED canary batch (chunk 0 of a plan of this families file, not
   * rolled back), so a forgotten `--max-chunks 1` at the canary gate cannot apply the whole plan under a one-chunk approval.
   */
  afterCanary?: string;
}
export interface AttachChunkResult {
  index: number;
  batchId: string;
  wave: string;
  families: number;
  created: number;
}
export interface AttachApplyResult {
  chunks: AttachChunkResult[];
  /** Chunks of the approved plan that were not run (`maxChunks`). */
  remainingChunks: number;
  counts: FamilyAttachPlan['counts'];
}

const HEAD_CONCURRENCY = 8;
/** A family slice without its chunk index (a re-plan of one chunk numbers it 0). */
const sliceOf = (family: AttachPlanFamily) => stableJson({ ...family, chunk: null });

/**
 * B3: HEAD the primary and the mobile GLB (and, R4, every image) of every CREATE member of the chunk through the public URL. Any miss,
 * status other than 200 or length mismatch stops before a write (`public_object_preflight_failed`).
 */
export async function preflightChunkObjects(
  families: readonly AttachPlanFamily[],
  uploadPlan: readonly SeedObject[],
  publicUrl: string,
  verify: HeadVerifier,
): Promise<number> {
  const byKey = new Map(uploadPlan.map((o) => [o.key, o]));
  const wanted: SeedObject[] = [];
  for (const family of families)
    for (const member of family.members) {
      if (member.class !== 'CREATE') continue;
      for (const key of [
        member.desired!.objectKeys.primary,
        member.desired!.objectKeys.mobile,
        ...member.desired!.objectKeys.images,
      ]) {
        const object = byKey.get(key);
        if (!object) throw publicPreflightFailed({ key, reason: 'not_in_upload_plan' });
        wanted.push(object);
      }
    }
  const base = publicUrl.replace(/\/$/, '');
  let failed: PreflightFailure | undefined;
  const queue = [...wanted];
  const worker = async () => {
    for (let object = queue.shift(); object && !failed; object = queue.shift()) {
      let reason: string | undefined;
      try {
        const check = await verify({
          url: `${base}/${object.key}`,
          key: object.key,
          bytes: object.bytes,
        });
        if (check.status !== 200 || check.bytes !== object.bytes)
          reason = preflightCheckReason(check, object.bytes);
      } catch (error) {
        reason = preflightErrorReason(error);
      }
      if (reason && !failed) failed = { key: object.key, reason };
    }
  };
  await Promise.all(Array.from({ length: HEAD_CONCURRENCY }, worker));
  if (failed) throw publicPreflightFailed(failed);
  return wanted.length;
}

export async function applyAttach(
  client: pg.Client,
  input: AttachApplyInput,
): Promise<AttachApplyResult> {
  if (
    !input.yes ||
    !/^[a-f0-9]{64}$/.test(input.planSha256) ||
    !/^[a-f0-9]{7,40}$/.test(input.toolCommit)
  )
    throw new Error('mutation_ack_required');
  if (input.maxChunks !== undefined && (!Number.isInteger(input.maxChunks) || input.maxChunks < 1))
    throw new Error('invalid_arguments');
  const early = await planAttach(client, input.base);
  if (early.planSha256 !== input.planSha256) throw new Error('plan_stale');
  if (early.counts.families.BLOCK || early.counts.members.BLOCK) throw new Error('plan_blocked');
  if (early.counts.families.CONFLICT || early.counts.members.CONFLICT)
    throw new Error('plan_conflict');
  const sources = new Map(input.base.members.map((m) => [m.modelKey, m]));
  const familyOf = new Map(early.families.map((f) => [f.productKey, f]));
  const todo = early.chunks.slice(0, input.maxChunks ?? early.chunks.length);
  const familiesSha = early.inputs.selectionR4FamiliesSha256;
  // R2: a kill switch that has been thrown stops the run before anything is read from the bucket.
  for (const wave of new Set(todo.map((c) => c.wave)))
    await assertNotHalted(client, familiesSha, wave);
  // R3: more than one chunk in one run needs a committed canary batch of this families file, named by the operator.
  if (todo.length > 1) {
    if (!input.afterCanary) throw new Error('canary_required');
    const canary = await client.query(
      "SELECT 1 FROM catalog_import_batches WHERE id=$1 AND kind='FAMILY_ATTACH' AND status='APPLIED' AND selection_sha256=$2 AND counts->>'canary'='true'",
      [input.afterCanary, familiesSha],
    );
    if (!canary.rowCount) throw new Error('canary_unacknowledged');
  }
  // N1: the stage facts of EVERY chunk are validated before the first write (cheap, no I/O), so a bad entry of chunk 3 cannot
  // surface after chunks 0-2 are committed.
  for (const chunk of todo)
    for (const key of chunk.families)
      for (const member of familyOf.get(key)!.members) {
        if (member.class !== 'CREATE') continue;
        const staged = Object.hasOwn(input.staged, member.modelKey)
          ? input.staged[member.modelKey]
          : undefined;
        if (!staged) throw new Error('stage_required');
        if (!HeightMapSchema.safeParse(staged.heightMap).success)
          throw new Error('height_map_invalid');
        const src = sources.get(member.modelKey)!;
        if (
          src.mobile === null &&
          (!input.base.derivedMobile?.[member.modelKey] ||
            input.base.derivedMobile[member.modelKey]!.sha256 !== staged.mobile.sha256 ||
            input.base.derivedMobile[member.modelKey]!.bytes !== staged.mobile.bytes)
        )
          throw new Error('stage_mobile_mismatch');
      }
  const results: AttachChunkResult[] = [];
  for (const chunk of todo) {
    const approved = chunk.families.map((key) => familyOf.get(key)!);
    const creates = approved.flatMap((f) => f.members.filter((m) => m.class === 'CREATE'));
    if (results.length) await assertNotHalted(client, familiesSha, chunk.wave);
    if (creates.length > 0) {
      if (!input.verifyPublicObject) throw new Error('public_object_preflight_unavailable');
      // Outside the lock and before BEGIN: no network I/O while the advisory lock is held.
      await preflightChunkObjects(
        approved,
        early.uploadPlan,
        input.target.publicUrl,
        input.verifyPublicObject,
      );
    }
    const result = await transaction(client, input.target, async () => {
      // R2, inside the lock: a kill switch thrown while this chunk was being HEAD-checked is seen here (it is serialised with us).
      await assertNotHalted(client, familiesSha, chunk.wave);
      const current = await planAttach(client, input.base, {
        locked: true,
        only: new Set(chunk.families),
      });
      const now = new Map(current.families.map((f) => [f.productKey, f]));
      for (const family of approved) {
        const same = now.get(family.productKey);
        if (!same || sliceOf(same) !== sliceOf(family)) throw new Error('plan_stale');
      }
      if (now.size !== approved.length) throw new Error('plan_stale');
      return writeChunk(
        client,
        input,
        early,
        chunk.index,
        chunk.wave,
        chunk.canary,
        approved,
        sources,
      );
    });
    results.push(result);
  }
  return {
    chunks: results,
    remainingChunks: early.chunks.length - todo.length,
    counts: early.counts,
  };
}

const memberCounts = (families: readonly AttachPlanFamily[]) => {
  const counts: Record<string, number> = { CREATE: 0, NOOP: 0, STAGED: 0, CONFLICT: 0, BLOCK: 0 };
  for (const f of families) for (const m of f.members) counts[m.class] = (counts[m.class] ?? 0) + 1;
  return counts;
};

/** Everything one chunk writes, inside the caller's transaction. Inserts only. */
async function writeChunk(
  client: pg.Client,
  input: AttachApplyInput,
  plan: FamilyAttachPlan,
  index: number,
  wave: string,
  canary: boolean,
  families: readonly AttachPlanFamily[],
  sources: ReadonlyMap<string, AttachMemberSource>,
): Promise<AttachChunkResult> {
  const url = (key: string) => `${input.target.publicUrl.replace(/\/$/, '')}/${key}`;
  const batchId = randomUUID();
  const created = families.reduce((n, f) => n + f.created, 0);
  const createdModels = families.flatMap((f) =>
    f.members.filter((m) => m.class === 'CREATE').map((m) => m.modelKey),
  );
  await insert(client, 'catalog_import_batches', {
    id: batchId,
    kind: 'FAMILY_ATTACH',
    status: 'APPLIED',
    profile: input.target.profile,
    tool_commit: input.toolCommit,
    plan_sha256: input.planSha256,
    upload_plan_sha256: plan.uploadPlanSha256,
    manifests_sha256: plan.inputs.manifestsSha256,
    registry_sha256: plan.inputs.registrySha256,
    report_sha256: plan.inputs.reportSha256,
    // The kill switch walks the batches of one families file: this is its digest.
    selection_sha256: plan.inputs.selectionR4FamiliesSha256,
    metadata_sha256: sha256(
      stableJson(
        Object.fromEntries(
          [...createdModels].sort().map((k) => {
            const s = input.staged[k]!;
            return [k, { heightMap: s.heightMap, mobile: s.mobile }];
          }),
        ),
      ),
    ),
    counts: JSON.stringify({
      ...memberCounts(families),
      wave,
      canary,
      chunk: { index, of: plan.chunks.length, families: families.length, created },
    }),
  });
  const categoryIds = new Map<string, string>();
  const categoryId = async (slug: string) => {
    if (!categoryIds.has(slug))
      categoryIds.set(
        slug,
        (await client.query('SELECT id FROM categories WHERE slug=$1', [assertImportableCategory(slug)])).rows[0].id,
      );
    return categoryIds.get(slug)!;
  };
  for (const family of families) {
    const source = await client.query(
      "SELECT id FROM catalog_source_products WHERE source='abo' AND product_key=$1",
      [family.productKey],
    );
    if (source.rowCount !== 1) throw new Error('plan_stale');
    const sourceProductId: string = source.rows[0].id;
    if (family.createdFamily) {
      await insert(client, 'product_families', { id: family.familyId, vendor_id: family.vendorId });
      const a = family.anchorMember!;
      await insert(client, 'product_family_members', {
        product_id: a.productId,
        family_id: family.familyId,
        label: a.label,
        axis: a.axis,
        colour_hex: a.colourHex,
        is_default: true,
        sort_order: 0,
      });
      await insert(client, 'catalog_source_families', {
        id: uuid5(`${family.productKey}:source-family`),
        batch_id: batchId,
        source: 'abo',
        product_key: family.productKey,
        family_id: family.familyId,
        anchor_product_id: family.anchorProductId,
      });
    }
    for (const member of family.members) {
      if (member.class !== 'CREATE') continue;
      await insertSibling(client, {
        family,
        member,
        src: sources.get(member.modelKey)!,
        staged: input.staged[member.modelKey]!,
        batchId,
        sourceProductId,
        categoryId: await categoryId(member.desired!.categorySlug),
        url,
      });
    }
  }
  return { index, batchId, wave, families: families.length, created };
}

async function insertSibling(
  client: pg.Client,
  c: {
    family: AttachPlanFamily;
    member: AttachPlanMember;
    src: AttachMemberSource;
    staged: StagedRecord;
    batchId: string;
    sourceProductId: string;
    categoryId: string;
    url: (key: string) => string;
  },
) {
  const { family, member: m, src } = c;
  const d = m.desired!;
  await insert(client, 'products', {
    id: m.productId,
    kind: 'OBJECT',
    vendor_id: family.vendorId,
    category_id: c.categoryId,
    name: d.name,
    slug: d.slug,
    description: '',
    price: d.price,
    currency: 'TRY',
    width: d.width,
    depth: d.depth,
    height: d.height,
    anchor_type: d.anchorType,
    fixture_type: d.fixtureType,
    materials: [],
    colours: m.colours,
    style_tags: [],
    status: 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  await flagTestListing(client, m.productId, d.name);
  const bounds = src.primary.bounds;
  await insert(client, 'assets_3d', {
    id: m.assetId,
    product_id: m.productId,
    tier: 'TIER1_TEAM',
    source_format: 'GLB',
    raw_object_key: d.objectKeys.primary,
    glb_object_key: d.objectKeys.primary,
    glb_url: c.url(d.objectKeys.primary),
    mobile_glb_url: c.url(d.objectKeys.mobile),
    triangle_count: src.primary.triangles,
    file_size: src.primary.bytes,
    bounds_width: bounds.max[0] - bounds.min[0],
    bounds_height: bounds.max[1] - bounds.min[1],
    bounds_depth: bounds.max[2] - bounds.min[2],
    height_map: JSON.stringify(c.staged.heightMap),
    version: 1,
    status: 'VALIDATED',
    is_current: true,
    updated_at: SQL_NOW,
  });
  await insert(client, 'product_family_members', {
    product_id: m.productId,
    family_id: family.familyId,
    label: m.label,
    axis: m.axis,
    colour_hex: m.colourHex,
    is_default: false,
    sort_order: m.sortOrder,
  });
  const modelId = uuid5(`source:${m.modelKey}`);
  await insert(client, 'catalog_source_models', {
    id: modelId,
    batch_id: c.batchId,
    // The anchor's source product, so that the credits and the provenance of the family stay together; `product_id` is the sibling.
    source_product_id: c.sourceProductId,
    product_id: m.productId,
    model_key: m.modelKey,
    upstream_item_id: src.upstreamItemId,
    asset_id: m.assetId,
    category_slug: src.categorySlug,
    mount: src.mount,
    record_sha256: src.recordSha256,
    private_name: null,
    licence: JSON.stringify(src.licence),
    attribution: src.licence.model.attribution,
    licence_id: src.licence.model.id,
    licence_url: src.licence.model.termsUrl,
    author: src.licence.model.author,
    changes: src.licence.model.changes,
    photo_provenance: src.licence.photoProvenance
      ? JSON.stringify(src.licence.photoProvenance)
      : null,
    scale_evidence: src.scaleEvidence,
    derivation: JSON.stringify({ mobile: src.mobile ?? c.staged.mobile }),
  });
  for (const [i, image] of src.images.entries()) {
    await insert(client, 'product_images', {
      id: m.imageIds[i],
      product_id: m.productId,
      url: c.url(d.objectKeys.images[i]!),
      object_key: d.objectKeys.images[i],
      width: image.width,
      height: image.height,
      sort_order: i,
    });
    await insert(client, 'catalog_source_images', {
      id: uuid5(`source:${m.modelKey}:${image.sha256}`),
      source_model_id: modelId,
      sha256: image.sha256,
      role: image.role,
      product_image_id: m.imageIds[i],
      licence: JSON.stringify(image.licence),
      author: image.licence.author,
      source_url: image.licence.sourceUrl,
      changes: image.licence.changes,
    });
  }
  // The created product starts moderated (no moderation queue flood). It is the importer's own new row, not an update of an existing one.
  await client.query(
    "UPDATE products SET moderated_version=content_version,moderated_at=(now() AT TIME ZONE 'UTC') WHERE id=$1",
    [m.productId],
  );
}
