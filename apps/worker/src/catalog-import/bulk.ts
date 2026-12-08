/**
 * CV2-05f3 `plan | upload | apply | report | rollback | deactivate | reactivate --kind bulk` (spec 4.7-4.9): the wave-1 importer.
 *
 * Mirrors the wave-2 attach (`attach.ts`), not the seed's single transaction:
 *  - the approved plan digest is recomputed from a fresh read-only snapshot and must be equal (`plan_stale`), the plan must name the stage and the
 *    export index the worker loaded (`plan_stage_unbound`), and a BLOCK anywhere stops the run before any write (`plan_blocked`);
 *  - chunks run in plan order (chunk 0 is the canary), one transaction each under the importer advisory lock; a chunk whose records are all NOOP
 *    writes nothing (no batch row); before every chunk's BEGIN (outside the lock) every object of its CREATE records is HEAD-checked through the
 *    public URL;
 *  - inside the transaction, AFTER the advisory lock, the wave's halt latch is read (`bulk_halted`), the chunk is re-planned with FOR SHARE and its
 *    slice must equal the approved one (`plan_stale`: this chunk writes nothing, earlier chunks stay committed);
 *  - only INSERTs of the same column contract as the seed (`insertRecord`), then the product is marked moderated as in the seed.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { HeightMapSchema, uuid5, type SeedObject } from '@keyif/catalog-manifest/seed-import';
import {
  assertBulkPlanBound,
  bulkChunkWork,
  bulkStageRecord,
  planBulkImport,
  summarizeBulkPlan,
  type BulkImportPlan,
  type BulkMetadataRecord,
  type BulkPlanRecord,
  type BulkSnapshot,
} from '@keyif/catalog-manifest/bulk-import';
import {
  insert,
  preflightCheckReason,
  preflightErrorReason,
  publicPreflightFailed,
  SQL_NOW,
  transaction,
  type HeadVerifier,
  type PreflightFailure,
} from './apply.js';
import { openBulkBundle, readBulkMember, verifyBulkBundle } from './bulk-bundle.js';
import { assertBulkNotHalted, clearBulkHalt, haltBulk, type WaveIdentity } from './bulk-latch.js';
import { assertStageFormatsMatchIndex } from './bulk-stage.js';
import type { BulkSet } from './bulk-set.js';
import type { ImportTarget } from './profile.js';
import { buildReport } from './report.js';
import { batch as loadBatch, changeStatus, rollback, type BatchMutation } from './rollback.js';
import { requireVendorFreePlan, scopeOfBulk, snapshot } from './snapshot.js';
import type { ObjectStore } from './target.js';
import { uploadObjects, type ConditionalMode } from './upload.js';
import { flagTestListing } from './test-listing.js';

const PLACEMENT_MIGRATION = '20261031090000_catalog_mount_widening_bulk';
const HEAD_CONCURRENCY = 8;

/** The wave identity of a loaded set: the r4 bulk selection and the run-2 report (both columns of every `BULK_ABO` batch row). */
export const waveOf = (set: Pick<BulkSet, 'verified'>): WaveIdentity => ({
  selectionSha256: set.verified.hashes.selectionR4Bulk,
  reportSha256: set.verified.hashes.report,
});

/* ------------------------------------------------------------------ plan */

export interface BulkPlanned {
  plan: BulkImportPlan;
  snapshot: BulkSnapshot;
}
/** Whether the 05f3a placement migration is a finished row of `_prisma_migrations`: an information message only (spec 4.4, B8). */
export async function placementMigrationState(client: pg.Client): Promise<'present' | 'absent'> {
  const rows = await client.query(
    'SELECT 1 FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL',
    [PLACEMENT_MIGRATION],
  );
  return rows.rowCount ? 'present' : 'absent';
}

/**
 * The plan of the set against the live snapshot. `only` restricts the snapshot's product-id and slug lookups to those product keys (the per-chunk
 * re-plan reads only what its chunk can collide with); chunks, canary and slugs are pure functions of the whole frozen set either way.
 */
export async function planBulk(
  client: pg.Client,
  set: BulkSet,
  options: { locked?: boolean; only?: ReadonlySet<string> } = {},
): Promise<BulkPlanned> {
  const vendor = set.verified.defaults.vendors.find((v) => v.sources.includes('abo'))!;
  const records = [...set.records.values()].filter(
    (r) => !options.only || options.only.has(r.productKey),
  );
  const snap = requireVendorFreePlan(
    await snapshot(client, options.locked ?? false, scopeOfBulk(vendor, records)),
  ) as BulkSnapshot;
  if (!options.locked) snap.placementMigration = await placementMigrationState(client);
  return {
    plan: planBulkImport({
      verified: set.verified,
      stage: set.stage,
      snapshot: snap,
      chunkProducts: set.chunkProducts,
    }),
    snapshot: snap,
  };
}

/** The operator-facing output of `plan --kind bulk` (spec 4.4 "Output"). */
export function bulkSummary(planned: BulkPlanned, set: BulkSet) {
  const summary = summarizeBulkPlan(planned.plan, set.verified, planned.snapshot);
  return {
    ...summary,
    objects: summary.totalObjects,
    bytes: summary.totalBytes,
    issues: planned.plan.records
      .filter((r) => r.class === 'CONFLICT' || r.class === 'BLOCK')
      .slice(0, 200)
      .map((r) => ({ productKey: r.productKey, class: r.class, code: r.code })),
  };
}
export const bulkExitCode = (plan: BulkImportPlan) =>
  plan.counts.BLOCK ? 2 : plan.counts.CONFLICT ? 3 : 0;

/* ---------------------------------------------------------------- upload */

/** The objects of one chunk (every record's keys, NOOP ones included), in plan order. */
export function chunkObjects(plan: BulkImportPlan, chunk: number): SeedObject[] {
  const byKey = new Map(plan.uploadPlan.map((o) => [o.key, o]));
  const keys = new Set<string>();
  for (const r of plan.records) {
    if (r.chunk !== chunk) continue;
    for (const key of [r.objectKeys.primary, r.objectKeys.mobile, ...r.objectKeys.images])
      if (byKey.has(key)) keys.add(key);
  }
  return [...keys].sort().map((k) => byKey.get(k)!);
}

/**
 * `upload --kind bulk` (spec 4.8, B11): per chunk, HEAD-classify in parallel, PUT what is missing (`If-None-Match: *`), HEAD-verify, and write
 * `out/upload-KKK.json`. One concurrency cap (8) bounds HEADs and PUTs. Resume = rerun (equal objects are skipped); `object_exists_different`
 * stops the run; nothing is ever overwritten or deleted. Needs no database: the object plan does not depend on the live state.
 */
export async function uploadBulk(
  store: ObjectStore,
  set: BulkSet,
  plan: BulkImportPlan,
  options: { yes: boolean; chunk?: number; mode?: ConditionalMode; outDir: string },
) {
  if (!options.yes) throw new Error('mutation_ack_required');
  assertBulkPlanBound(plan, set.stage);
  if (!set.scratch) throw new Error('scratch_required');
  const bundle = await openBulkBundle(join(set.scratch, 'bundle'));
  if (bundle.indexSha256 !== set.stage.exportIndexSha256) throw new Error('stage_bundle_mismatch');
  verifyBulkBundle(bundle, set.verified);
  assertStageFormatsMatchIndex(set.stage.stage.imageFormats, bundle.index);
  const chunks = plan.chunks.map((c) => c.index);
  if (options.chunk !== undefined && !chunks.includes(options.chunk))
    throw new Error('invalid_arguments');
  const todo = options.chunk === undefined ? chunks : [options.chunk];
  await mkdir(options.outDir, { recursive: true, mode: 0o700 });
  const results: {
    chunk: number;
    objects: number;
    bytes: number;
    uploaded: number;
    equal: number;
  }[] = [];
  for (const chunk of todo) {
    const objects = chunkObjects(plan, chunk);
    const result = await uploadObjects(
      store,
      objects,
      (object) => readBulkMember(bundle, object.sha256),
      { yes: true, mode: options.mode, bulk: true },
    );
    const { detail, ...summary } = result;
    const name = `upload-${String(chunk).padStart(3, '0')}.json`;
    const temp = join(options.outDir, `.${name}.${process.pid}.tmp`);
    await writeFile(temp, `${JSON.stringify({ chunk, ...summary, ...detail })}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temp, join(options.outDir, name));
    results.push({ chunk, ...summary });
  }
  return {
    chunks: results,
    objects: results.reduce((n, r) => n + r.objects, 0),
    bytes: results.reduce((n, r) => n + r.bytes, 0),
  };
}

/* ----------------------------------------------------------------- apply */

export interface BulkApplyInput {
  set: BulkSet;
  target: ImportTarget;
  /** The approved digest of the whole plan. */
  planSha256: string;
  yes: boolean;
  toolCommit: string;
  verifyPublicObject?: HeadVerifier;
  /** Stop after this many chunks WITH work (the canary is `--max-chunks 1`). */
  maxChunks?: number;
  /**
   * More than one chunk in one run needs the batch id of a COMMITTED, not rolled back canary batch of the same wave identity
   * (`selection_sha256` = r4 bulk sha, `report_sha256` = run-2 report sha, `counts.canary = true`).
   */
  afterCanary?: string;
}
export interface BulkChunkResult {
  index: number;
  batchId: string;
  canary: boolean;
  created: number;
  /**
   * Wall time of the chunk (G-B1, the 60 s budget of spec 4.7): `preflightMs` is the public-object HEAD pass before BEGIN, `txMs` the whole transaction
   * (advisory lock, halt latch, the FULL per-chunk re-plan under FOR SHARE, the inserts, COMMIT), `ms` both together.
   */
  ms: number;
  preflightMs: number;
  txMs: number;
}
export interface BulkApplyResult {
  chunks: BulkChunkResult[];
  /** Chunks with work that were not run (`maxChunks`). */
  remainingChunks: number;
  counts: BulkImportPlan['counts'];
}
const sliceOf = (plan: BulkImportPlan, chunk: number) =>
  stableJson(plan.records.filter((r) => r.chunk === chunk));

/**
 * HEAD every object of the chunk's CREATE records through the public URL; any miss, status other than 200 or length mismatch stops before BEGIN.
 * Deviation from spec 4.7, on purpose: the spec also names the sha256 metadata, which only the object store answers (an authenticated HEAD). The public host
 * does not, and `apply` holds no S3 credentials (least privilege: the wrapper blanks them for every mode but upload, probe and report). The sha256 is
 * covered earlier and elsewhere: `upload` HEAD-verifies key, length, content type and sha256 metadata of every object, the plan binds the keys and
 * lengths, and `report` re-checks every key (and re-hashes a sample) after the apply.
 */
export async function preflightBulkChunk(
  plan: BulkImportPlan,
  chunk: number,
  publicUrl: string,
  verify: HeadVerifier,
): Promise<number> {
  const byKey = new Map(plan.uploadPlan.map((o) => [o.key, o]));
  const wanted: SeedObject[] = [];
  for (const r of bulkChunkWork(plan, chunk))
    for (const key of [r.objectKeys.primary, r.objectKeys.mobile, ...r.objectKeys.images]) {
      const object = byKey.get(key);
      if (!object) throw publicPreflightFailed({ key, reason: 'not_in_upload_plan' });
      wanted.push(object);
    }
  return preflightObjects(wanted, publicUrl, verify);
}
/**
 * CV2-16b1a: the public HEAD pass of `preflightBulkChunk`, extracted for the surface path. Every object is HEAD-checked through
 * `<publicUrl>/<key>` (bounded concurrency 8); the first miss, non-200 or length mismatch is `public_object_preflight_failed`.
 */
export async function preflightObjects(
  wanted: readonly Pick<SeedObject, 'key' | 'bytes'>[],
  publicUrl: string,
  verify: HeadVerifier,
): Promise<number> {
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

export async function applyBulk(
  client: pg.Client,
  input: BulkApplyInput,
): Promise<BulkApplyResult> {
  if (
    !input.yes ||
    !/^[a-f0-9]{64}$/.test(input.planSha256) ||
    !/^[a-f0-9]{7,40}$/.test(input.toolCommit)
  )
    throw new Error('mutation_ack_required');
  if (input.maxChunks !== undefined && (!Number.isInteger(input.maxChunks) || input.maxChunks < 1))
    throw new Error('invalid_arguments');
  const { set } = input;
  const wave = waveOf(set);
  const { plan: early } = await planBulk(client, set);
  if (early.planSha256 !== input.planSha256) throw new Error('plan_stale');
  // The plan must name the very stage and export index this worker loaded: its height maps and measured bounds are what is written.
  assertBulkPlanBound(early, set.stage);
  if (early.counts.BLOCK) throw new Error('plan_blocked');
  const withWork = early.chunks
    .map((c) => c.index)
    .filter((k) => bulkChunkWork(early, k).length > 0);
  const todo = withWork.slice(0, input.maxChunks ?? withWork.length);
  // A kill switch that has been thrown stops the run before anything is read from the bucket.
  await assertBulkNotHalted(client, wave);
  // Any chunk after the canary needs the acknowledgement: this covers repeated `--max-chunks 1` runs after the canary and a canary chunk that has no
  // CREATE work (nothing of this wave may then be applied without a committed canary batch).
  if (todo.some((k) => k !== 0)) {
    if (!input.afterCanary) throw new Error('canary_required');
    const canary = await client.query(
      "SELECT 1 FROM catalog_import_batches WHERE id=$1 AND kind='BULK_ABO' AND status='APPLIED' AND selection_sha256=$2 AND report_sha256=$3 AND counts->>'canary'='true'",
      [input.afterCanary, wave.selectionSha256, wave.reportSha256],
    );
    if (!canary.rowCount) throw new Error('canary_unacknowledged');
  }
  // The stage facts of EVERY chunk are validated before the first write (cheap, no I/O).
  for (const chunk of todo)
    for (const r of bulkChunkWork(early, chunk)) {
      const staged = bulkStageRecord(set.stage, r.modelKey);
      if (!HeightMapSchema.safeParse(staged.heightMap).success)
        throw new Error('height_map_invalid');
      if (!set.records.has(r.modelKey)) throw new Error('stage_required');
    }
  const results: BulkChunkResult[] = [];
  for (const chunk of todo) {
    if (results.length) await assertBulkNotHalted(client, wave);
    if (!input.verifyPublicObject) throw new Error('public_object_preflight_unavailable');
    const started = Date.now();
    // Outside the lock and before BEGIN: no network I/O while the advisory lock is held.
    await preflightBulkChunk(early, chunk, input.target.publicUrl, input.verifyPublicObject);
    const keys = new Set(early.records.filter((r) => r.chunk === chunk).map((r) => r.productKey));
    const txStarted = Date.now();
    const written = await transaction(client, input.target, async () => {
      // Inside the lock: a kill switch thrown while this chunk was being HEAD-checked is seen here (it is serialised with us).
      await assertBulkNotHalted(client, wave);
      const { plan: current } = await planBulk(client, set, { locked: true, only: keys });
      if (sliceOf(current, chunk) !== sliceOf(early, chunk)) throw new Error('plan_stale');
      return writeChunk(client, input, early, chunk, wave);
    });
    const done = Date.now();
    results.push({
      ...written,
      ms: done - started,
      preflightMs: txStarted - started,
      txMs: done - txStarted,
    });
  }
  return { chunks: results, remainingChunks: withWork.length - todo.length, counts: early.counts };
}

/** Everything one chunk writes, inside the caller's transaction. */
async function writeChunk(
  client: pg.Client,
  input: BulkApplyInput,
  plan: BulkImportPlan,
  chunk: number,
  wave: WaveIdentity,
): Promise<BulkChunkResult> {
  const { set } = input;
  const members = plan.records.filter((r) => r.chunk === chunk);
  const creates = members.filter((r) => r.class === 'CREATE');
  const batchId = randomUUID();
  const url = (key: string) => `${input.target.publicUrl.replace(/\/$/, '')}/${key}`;
  await insert(client, 'catalog_import_batches', {
    id: batchId,
    kind: 'BULK_ABO',
    status: 'APPLIED',
    profile: input.target.profile,
    tool_commit: input.toolCommit,
    plan_sha256: input.planSha256,
    upload_plan_sha256: plan.uploadPlanSha256,
    manifests_sha256: plan.inputs.manifestsSha256,
    registry_sha256: plan.inputs.registrySha256,
    report_sha256: wave.reportSha256,
    selection_sha256: wave.selectionSha256,
    metadata_sha256: sha256(
      stableJson({
        manifestPart: set.manifestPartSha256,
        stageSha256: set.stage.sha256,
        exportIndexSha256: set.stage.exportIndexSha256,
        models: creates.map((r) => r.modelKey).sort(),
      }),
    ),
    counts: JSON.stringify({
      CREATE: creates.length,
      NOOP: members.filter((r) => r.class === 'NOOP').length,
      chunk,
      chunks: plan.chunks.length,
      canary: chunk === 0,
    }),
  });
  const vendor = await client.query(
    'SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1',
    [plan.vendor.slug],
  );
  if (vendor.rowCount !== 1) throw new Error('bulk_vendor_not_bound');
  const categories = new Map<string, string>();
  for (const r of creates) {
    if (!categories.has(r.categorySlug))
      categories.set(
        r.categorySlug,
        (await client.query('SELECT id FROM categories WHERE slug=$1', [r.categorySlug])).rows[0]
          .id,
      );
    await insertBulkRecord(client, {
      record: set.records.get(r.modelKey)!,
      planRecord: r,
      batchId,
      vendorId: vendor.rows[0].vendor_profile_id,
      categoryId: categories.get(r.categorySlug)!,
      heightMap: bulkStageRecord(set.stage, r.modelKey).heightMap,
      url,
    });
  }
  return {
    index: chunk,
    batchId,
    canary: chunk === 0,
    created: creates.length,
    ms: 0,
    preflightMs: 0,
    txMs: 0,
  };
}

async function insertBulkRecord(
  client: pg.Client,
  c: {
    record: BulkMetadataRecord;
    planRecord: BulkPlanRecord;
    batchId: string;
    vendorId: string;
    categoryId: string;
    heightMap: unknown;
    url: (key: string) => string;
  },
) {
  const m = c.record;
  await insert(client, 'products', {
    id: m.ids.productId,
    kind: 'OBJECT',
    vendor_id: c.vendorId,
    category_id: c.categoryId,
    name: m.publicName,
    slug: m.slug,
    description: '',
    price: m.price,
    currency: 'TRY',
    width: m.dimensions.width,
    depth: m.dimensions.depth,
    height: m.dimensions.height,
    anchor_type: m.anchorType,
    fixture_type: m.fixtureType,
    materials: [],
    colours: [],
    style_tags: [],
    status: 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  await flagTestListing(client, m.ids.productId, m.publicName);
  await insert(client, 'assets_3d', {
    id: m.ids.assetId,
    product_id: m.ids.productId,
    tier: 'TIER1_TEAM',
    source_format: 'GLB',
    raw_object_key: m.primary.key,
    glb_object_key: m.primary.key,
    glb_url: c.url(m.primary.key),
    mobile_glb_url: c.url(m.mobile.key),
    triangle_count: m.primary.triangles,
    file_size: m.primary.bytes,
    bounds_width: m.primary.bounds.max[0] - m.primary.bounds.min[0],
    bounds_height: m.primary.bounds.max[1] - m.primary.bounds.min[1],
    bounds_depth: m.primary.bounds.max[2] - m.primary.bounds.min[2],
    height_map: JSON.stringify(c.heightMap),
    version: 1,
    status: 'VALIDATED',
    is_current: true,
    updated_at: SQL_NOW,
  });
  const sourceId = uuid5(`source:${m.productKey}`);
  const modelId = uuid5(`source:${m.modelKey}`);
  await insert(client, 'catalog_source_products', {
    id: sourceId,
    batch_id: c.batchId,
    source: m.source,
    product_key: m.productKey,
    product_id: m.ids.productId,
    family_original_key: c.planRecord.familyOriginalKey,
  });
  await insert(client, 'catalog_source_models', {
    id: modelId,
    batch_id: c.batchId,
    source_product_id: sourceId,
    product_id: m.ids.productId,
    model_key: m.modelKey,
    upstream_item_id: m.upstreamItemId,
    asset_id: m.ids.assetId,
    category_slug: m.categorySlug,
    mount: m.mount,
    record_sha256: m.recordSha256,
    private_name: null,
    licence: JSON.stringify(m.licence),
    attribution: m.licence.model.attribution,
    licence_id: m.licence.model.id,
    licence_url: m.licence.model.termsUrl,
    author: m.licence.model.author,
    changes: m.licence.model.changes,
    photo_provenance: m.licence.photoProvenance ? JSON.stringify(m.licence.photoProvenance) : null,
    scale_evidence: m.scaleEvidence,
    // Credits and audits read "numeric gates only, not reviewed" from here (spec 4.6), never "reviewed".
    derivation: JSON.stringify({
      mobile: m.mobile,
      assetRevision: m.assetRevision,
      gate: {
        profile: m.provenance.profile,
        policySha256: m.provenance.policySha256,
        front: m.provenance.front,
        appearance: m.provenance.appearance,
        frontUnscreened: m.provenance.frontUnscreened,
      },
    }),
  });
  for (const [i, image] of m.images.entries()) {
    await insert(client, 'product_images', {
      id: m.ids.imageIds[i],
      product_id: m.ids.productId,
      url: c.url(image.key),
      object_key: image.key,
      width: image.width,
      height: image.height,
      sort_order: i,
    });
    await insert(client, 'catalog_source_images', {
      id: uuid5(`source:${m.modelKey}:${image.sha256}`),
      source_model_id: modelId,
      sha256: image.sha256,
      role: image.role,
      product_image_id: m.ids.imageIds[i],
      licence: JSON.stringify(image.licence),
      author: image.licence.author,
      source_url: image.licence.sourceUrl,
      changes: image.licence.changes,
    });
  }
  // Moderated exactly like the seed (owner Q5); it is the importer's own new row, not an update of an existing one.
  await client.query(
    "UPDATE products SET moderated_version=content_version,moderated_at=(now() AT TIME ZONE 'UTC') WHERE id=$1",
    [m.ids.productId],
  );
}

/* ---------------------------------------------------------------- report */

/** `report --kind bulk` (spec 4.9): plan against database and bucket, every key HEAD in parallel, N primaries fetched and re-hashed. */
export async function reportBulk(
  client: pg.Client,
  store: ObjectStore,
  target: ImportTarget,
  set: BulkSet,
  plan: BulkImportPlan,
  options: { sample?: number },
) {
  const records = plan.records
    .map((r) => set.records.get(r.modelKey))
    .filter((m): m is BulkMetadataRecord => !!m);
  const vendor = set.verified.defaults.vendors.find((v) => v.sources.includes('abo'))!;
  const base = await buildReport(
    client,
    store,
    target,
    plan,
    { records: records.map((record) => ({ record })), vendors: [{ slug: vendor.slug }] },
    { sample: options.sample },
  );
  // Plan records that cannot be created (BLOCK image_set_insufficient) are not in `planned`; any BLOCK or CONFLICT makes the report not ok.
  const bad = plan.records.filter((r) => r.class === 'BLOCK' || r.class === 'CONFLICT').length;
  const perCategory: Record<string, number> = {};
  for (const m of records) perCategory[m.categorySlug] = (perCategory[m.categorySlug] ?? 0) + 1;
  return { ...base, ok: base.ok && bad === 0, perCategory, blockedOrConflict: bad };
}

/* --------------------------------------------------- rollback / kill switch */

export type BulkSwitchMode = 'deactivate' | 'reactivate' | 'rollback';
export interface BulkSwitchInput {
  target: ImportTarget;
  yes: boolean;
  /** With `batchId`: that batch's `plan_sha256`; with `wave`: the r4 bulk selection sha (the wave identity). */
  planSha256: string;
  batchId?: string;
  wave?: WaveIdentity;
  onBatch?: (batch: { batchId: string; result: Record<string, unknown> }) => void;
}
export interface BulkSwitchResult {
  batches: { batchId: string; result: Record<string, unknown> }[];
  halted: boolean;
  cleared: boolean;
}
/** The batches the wave-level switch walks: not rolled back, one wave identity, newest first. */
export async function bulkBatchesOf(
  client: pg.Client,
  wave: WaveIdentity,
  includeRolledBack = false,
) {
  const rows = await client.query(
    "SELECT id,plan_sha256 FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1 AND report_sha256=$2 AND ($3::boolean OR status<>'ROLLED_BACK') ORDER BY created_at DESC,id DESC",
    [wave.selectionSha256, wave.reportSha256, includeRolledBack],
  );
  return rows.rows.map((r) => ({ id: r.id as string, planSha256: r.plan_sha256 as string }));
}

/**
 * `deactivate | reactivate | rollback --kind bulk [--batch ID | --wave]`. A batch id acts on that chunk (the digest is the batch's plan sha). `wave` walks
 * every not-rolled-back batch of the wave identity, newest first, one transaction each, idempotently (the digest is the r4 bulk selection sha).
 * `deactivate --wave` and `rollback --wave` set the halt latch BEFORE they walk; `reactivate --wave` removes it after. An anchor with siblings
 * is retained by `rollback` (`anchor_has_siblings`, 6a) and reported.
 */
export async function bulkKillSwitch(
  client: pg.Client,
  mode: BulkSwitchMode,
  input: BulkSwitchInput,
): Promise<BulkSwitchResult> {
  if (!input.yes || !/^[a-f0-9]{64}$/.test(input.planSha256))
    throw new Error('mutation_ack_required');
  if (!!input.batchId === !!input.wave) throw new Error('invalid_arguments');
  const run = async (batchId: string, planSha256: string): Promise<Record<string, unknown>> => {
    const mutation: BatchMutation = { batchId, planSha256, yes: true, target: input.target };
    if (mode === 'rollback') return { ...(await rollback(client, mutation)) };
    try {
      return {
        ...(await changeStatus(
          client,
          mutation,
          mode === 'deactivate' ? 'DEACTIVATE' : 'REACTIVATE',
        )),
      };
    } catch (error) {
      if (input.wave && error instanceof Error && error.message === 'batch_rolled_back')
        return { skipped: 'batch_rolled_back' };
      throw error;
    }
  };
  const out: BulkSwitchResult = { batches: [], halted: false, cleared: false };
  const record = (b: { batchId: string; result: Record<string, unknown> }) => {
    out.batches.push(b);
    input.onBatch?.(b);
  };
  if (input.batchId) {
    // Selects the row first so a wrong digest or kind is `batch_mismatch` before anything else happens.
    await loadBatch(client, { ...input, batchId: input.batchId, yes: true });
    record({ batchId: input.batchId, result: await run(input.batchId, input.planSha256) });
    return out;
  }
  const wave = input.wave!;
  if (input.planSha256 !== wave.selectionSha256) throw new Error('batch_mismatch');
  // An empty wave: `deactivate` still throws the latch (so a later apply is refused until `reactivate --wave`) and reports 0 batches; `rollback` has
  // nothing to roll back (`no_matching_batches`); `reactivate` is judged below (it succeeds when it cleared a latch).
  if (mode === 'rollback' && !(await bulkBatchesOf(client, wave, true)).length)
    throw new Error('no_matching_batches');
  if (mode !== 'reactivate') {
    await haltBulk(client, input.target, wave, mode);
    out.halted = true;
  }
  for (const row of await bulkBatchesOf(client, wave))
    record({ batchId: row.id, result: await run(row.id, row.planSha256) });
  if (mode === 'reactivate') out.cleared = await clearBulkHalt(client, input.target, wave);
  if (mode === 'reactivate' && !out.batches.length && !out.cleared)
    throw new Error('no_matching_batches');
  return out;
}
