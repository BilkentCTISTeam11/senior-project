/**
 * CV2-16b1a §6 `generate | verify | snapshot | plan | upload | apply | report | deactivate | reactivate | rollback --kind surface`: the
 * SURFACE importer (W1a: the 60-colour paint set), built on the 05f primitives.
 *
 *  - The input is the committed, pinned frozen set (`@keyif/catalog-manifest/surface-import`); the scratch directory only carries the
 *    thumbnail objects (`objects/<sha256>.<ext>`) and `out/` (`verify.json`, `upload.json`, the sample sheet).
 *  - `apply` mirrors `applyBulk`: the approved plan digest is recomputed (`plan_stale`), a BLOCK stops it (`plan_blocked`), chunks of 25 in set
 *    order, chunk 0 is the canary and later chunks need `--after-canary` of an APPLIED canary batch of the same wave; every object of a chunk's
 *    CREATE records is HEAD-checked through the public URL BEFORE BEGIN; in each chunk transaction, after the advisory lock: the halt latch
 *    (`surface_halted`), a locked re-plan of the chunk keys (`plan_stale`), then per CREATE record `products`, `product_surface_specs`,
 *    `product_images`, `catalog_source_products` (contract `catalog_source_products:surface`, with `record_sha256`) and
 *    `catalog_source_textures`; the shared `surfaceReadiness` + category eligibility SQL must pass (`surface_not_ready`, the chunk rolls
 *    back); the deferred spec trigger re-checks product + spec at COMMIT.
 *
 * `BULK_SURFACE` batch row, columns repurposed for this kind (also in the runbook):
 *   selection_sha256 = frozen set sha, report_sha256 = its verify-report sha (together the WAVE IDENTITY; they do not move when
 *   `sources-cv216.json` grows), manifests_sha256 = `sources-cv216.json` sha, registry_sha256 = `seed-import-defaults-cv216.json` sha,
 *   upload_plan_sha256 = object-list sha, metadata_sha256 = palette file sha, counts = {create, noop, conflict, canary, chunk, chunks}.
 */
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { vendorId as vendorIdOf } from '@keyif/catalog-manifest/seed-import';
import {
  SURFACE_ROOT_SLUG,
  surfaceCategoryEligiblePgSql,
  surfaceReadiness,
} from '@keyif/catalog-manifest/surface-spec';
import {
  PAINT_PALETTE_SHA256,
  PAINT_THUMBNAIL_PX,
  SURFACE_INPUT_SHAS,
  buildPaintSet,
  loadPaintPalette,
  loadSurfaceSet,
  pinSurfaceSetSource,
  planSurfaceImport,
  serializeSurfaceSet,
  serializeVerifyReport,
  surfaceChunkWork,
  surfaceIds,
  surfaceUploadPlan,
  surfaceVendorDefaults,
  surfaceVerifyReport,
  type LoadedSurfaceSet,
  type PaintPalette,
  type SurfaceObject,
  type SurfacePlan,
  type SurfacePlanRecord,
  type SurfaceRecord,
  type SurfaceSnapshot,
  type SurfaceVendorState,
} from '@keyif/catalog-manifest/surface-import';
import {
  createImporterVendor,
  insert,
  randomUnusablePasswordHash,
  SQL_NOW,
  transaction,
  vendorFingerprint,
  type HeadVerifier,
} from './apply.js';
import { preflightObjects } from './bulk.js';
import {
  assertBulkNotHalted,
  clearBulkHalt,
  haltBulk,
  SURFACE_LATCH,
  type WaveIdentity,
} from './bulk-latch.js';
import { ensurePrivateDir, readRegular, writeNewFile } from './fsutil.js';
import type { ImportTarget } from './profile.js';
import {
  batch as loadBatch,
  changeStatus,
  rollback,
  SURFACE_BATCH_KINDS,
  type BatchMutation,
} from './rollback.js';
import type { ObjectStore } from './target.js';
import { headObject, uploadObjects, type ConditionalMode } from './upload.js';

/** The wave identity of a loaded set: (frozen set sha, verify-report sha), the `selection_sha256` / `report_sha256` of every batch. */
export const surfaceWaveOf = (loaded: Pick<LoadedSurfaceSet, 'setSha256' | 'verifyReportSha256'>) =>
  ({ selectionSha256: loaded.setSha256, reportSha256: loaded.verifyReportSha256 }) as WaveIdentity;

/* ---------------------------------------------------------------- render */

/** The fixed light of the thumbnails (top-left, towards the viewer), unit length. */
const LIGHT = (() => {
  const v = [-0.3, 0.4, 0.866];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return v.map((x) => x / n) as [number, number, number];
})();
export interface NormalMap {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}
/** sharp (libvips) is loaded only by the render path (generate / render), never by plan, apply or the kill switch. */
const loadSharp = async () => (await import('sharp')).default;
export async function readNormalMap(bytes: Buffer): Promise<NormalMap> {
  const sharp = await loadSharp();
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
/**
 * §7 thumbnail: 512 × 512 WebP q85, every pixel `hex × (0.85 + 0.15·max(0, n·l))` with `n` the shared normal map (sampled at the
 * pixel, wrapped) and `l` a fixed light. Same machine, same bytes (pure arithmetic, then libwebp with fixed options).
 */
export async function renderPaintThumbnail(hex: string, normal: NormalMap): Promise<Buffer> {
  const size = PAINT_THUMBNAIL_PX;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const out = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const o = ((y % normal.height) * normal.width + (x % normal.width)) * normal.channels;
      const nx = (normal.data[o]! / 255) * 2 - 1;
      const ny = (normal.data[o + 1]! / 255) * 2 - 1;
      const nz = (normal.data[o + 2]! / 255) * 2 - 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      const dot = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / len;
      const f = 0.85 + 0.15 * Math.max(0, dot);
      const p = (y * size + x) * 3;
      for (let c = 0; c < 3; c++) out[p + c] = Math.min(255, Math.round(rgb[c]! * f));
    }
  const sharp = await loadSharp();
  return sharp(out, { raw: { width: size, height: size, channels: 3 } })
    .webp({ quality: 85, effort: 4, smartSubsample: false })
    .toBuffer();
}

/* -------------------------------------------------------------- generate */

export interface SurfaceGenerateResult {
  setPath: string;
  setSha256: string;
  verifyReportSha256: string;
  records: number;
  objects: number;
  bytes: number;
}
const thumbnailFile = (scratch: string, object: Pick<SurfaceObject, 'sha256' | 'key'>) =>
  join(scratch, 'objects', `${object.sha256}.${object.key.slice(object.key.lastIndexOf('.') + 1)}`);

/** Renders every thumbnail and builds the set (pure apart from the normal map read and the render). */
export async function buildPaintSetWithThumbnails(palette: PaintPalette, normalBytes: Buffer) {
  if (sha256(normalBytes) !== palette.sharedMap.normalSha256)
    throw new Error('surface_map_mismatch');
  const normal = await readNormalMap(normalBytes);
  const files = new Map<string, Buffer>();
  const facts: Record<string, { sha256: string; bytes: number }> = {};
  for (const colour of palette.colours) {
    const webp = await renderPaintThumbnail(colour.hex, normal);
    const sha = sha256(webp);
    files.set(sha, webp);
    facts[colour.key] = { sha256: sha, bytes: webp.length };
  }
  return { set: buildPaintSet(palette, facts), files };
}

/**
 * `generate --kind surface` (Mac only, offline, paint only): renders the 60 thumbnails into `<scratch>/objects/`, writes the frozen set
 * `packages/catalog-manifest/data/surface-set-cv216-w1a.json` (refuses to overwrite: a regeneration is a reviewed act) and rewrites the
 * marked `SURFACE_SET_PIN` line of `surface-import.ts` with the set and verify-report shas, plus `<scratch>/out/sample-sheet.html` for the
 * owner's signature. Run `node scripts/generate-seed-data.mjs` afterwards so the embedded copy follows the file.
 */
export async function generateSurface(input: {
  repoRoot: string;
  scratch: string;
}): Promise<SurfaceGenerateResult> {
  const palette = loadPaintPalette();
  const roughness = await readRegular(join(input.repoRoot, palette.sharedMap.roughnessPath));
  if (sha256(roughness) !== palette.sharedMap.roughnessSha256)
    throw new Error('surface_map_mismatch');
  const normalBytes = await readRegular(join(input.repoRoot, palette.sharedMap.normalPath));
  const { set, files } = await buildPaintSetWithThumbnails(palette, normalBytes);
  const text = serializeSurfaceSet(set);
  const setSha256 = sha256(text);
  const verifyReportSha256 = sha256(serializeVerifyReport(surfaceVerifyReport(set, setSha256)));
  const pkg = join(input.repoRoot, 'packages', 'catalog-manifest');
  const sourcePath = join(pkg, 'src', 'surface-import.ts');
  // Dry-run the pin rewrite before any write so a missing marker leaves nothing behind.
  const pinned = pinSurfaceSetSource(
    await readFile(sourcePath, 'utf8'),
    setSha256,
    verifyReportSha256,
  );
  const setPath = join(pkg, 'data', 'surface-set-cv216-w1a.json');
  if (existsSync(setPath)) throw new Error('generate_exists');
  await ensurePrivateDir(join(input.scratch, 'objects'));
  await ensurePrivateDir(join(input.scratch, 'out'));
  const objects = surfaceUploadPlan(set);
  for (const object of objects) {
    const path = thumbnailFile(input.scratch, object);
    const bytes = files.get(object.sha256)!;
    if (existsSync(path)) {
      if (!(await readRegular(path)).equals(bytes))
        throw new Error('surface_object_exists_different');
    } else await writeNewFile(path, bytes);
  }
  await writeNewFile(setPath, text);
  const temp = `${sourcePath}.${process.pid}.tmp`;
  await writeFile(temp, pinned, { flag: 'wx' });
  await rename(temp, sourcePath);
  const sheet = join(input.scratch, 'out', 'sample-sheet.html');
  if (!existsSync(sheet)) await writeNewFile(sheet, sampleSheet(set, palette));
  return {
    setPath,
    setSha256,
    verifyReportSha256,
    records: set.records.length,
    objects: objects.length,
    bytes: objects.reduce((n, o) => n + o.bytes, 0),
  };
}
/**
 * `render --kind surface` (offline, verify-only; review item 7): re-renders every thumbnail of the pinned set from the palette and the
 * committed shared map into `<scratch>/objects/` and compares each with the pinned sha. Nothing in the repository is written; a file
 * that already exists must hold the same bytes; any other result is `surface_render_mismatch` (another machine's libwebp: use the Mac
 * scratch copy, never a re-render, for the wave).
 */
export async function renderSurface(input: {
  repoRoot: string;
  scratch: string;
  loaded?: LoadedSurfaceSet;
}) {
  const loaded = input.loaded ?? loadSurfaceSet();
  const palette = loadPaintPalette();
  const roughness = await readRegular(join(input.repoRoot, palette.sharedMap.roughnessPath));
  if (sha256(roughness) !== palette.sharedMap.roughnessSha256)
    throw new Error('surface_map_mismatch');
  const normalBytes = await readRegular(join(input.repoRoot, palette.sharedMap.normalPath));
  const { files } = await buildPaintSetWithThumbnails(palette, normalBytes);
  const objects = surfaceUploadPlan(loaded.set);
  const missing = objects.filter((o) => !files.has(o.sha256));
  if (missing.length)
    throw new Error('surface_render_mismatch', {
      cause: { mismatched: missing.length, first: missing[0]!.key },
    });
  await ensurePrivateDir(join(input.scratch, 'objects'));
  let written = 0;
  for (const object of objects) {
    const path = thumbnailFile(input.scratch, object);
    const bytes = files.get(object.sha256)!;
    if (existsSync(path)) {
      if (!(await readRegular(path)).equals(bytes))
        throw new Error('surface_object_exists_different');
    } else {
      await writeNewFile(path, bytes);
      written++;
    }
  }
  return {
    ok: true,
    setSha256: loaded.setSha256,
    objects: objects.length,
    matched: objects.length,
    written,
    bytes: objects.reduce((n, o) => n + o.bytes, 0),
  };
}
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** One printable page: 60 swatches with name, code and price, for the owner's signature before G-R1. */
export function sampleSheet(
  set: { records: SurfaceRecord[] },
  palette: Pick<PaintPalette, 'codeNote' | 'revision'>,
) {
  const cells = set.records
    .map((r) => {
      const spec = r.spec as { paintHex: string; paintCode: string };
      return `<div class="c"><img src="../objects/${r.images[0]!.sha256}.webp" alt=""><b>${escapeHtml(spec.paintCode)}</b> ${escapeHtml(r.nameTr.replace(/^.*– /, ''))}<br>${escapeHtml(spec.paintHex)} · ${r.price} TL/L (tahmini)</div>`;
    })
    .join('\n');
  return `<!doctype html><html lang="tr"><meta charset="utf-8"><title>Renoda Stüdyo boya paleti ${escapeHtml(palette.revision)}</title>
<style>body{font:10px sans-serif;margin:12mm}.g{display:grid;grid-template-columns:repeat(10,1fr);gap:4px}.c img{width:100%;display:block}</style>
<h1>Renoda Stüdyo iç cephe boya paleti (${set.records.length} renk)</h1><p>${escapeHtml(palette.codeNote)}</p>
<div class="g">${cells}</div><p>Onay (Ulaş): ____________________ Tarih: __________</p></html>\n`;
}

/* ---------------------------------------------------------------- verify */

/**
 * `verify --kind surface` (offline): the pinned set loads (pins, schema, allow-list via the plan's static rules), every object of the
 * upload plan is read from `<scratch>/objects/` and must have its bytes and sha256; writes `out/verify.json` (exclusive; an existing file
 * must hold the same bytes) whose sha must equal the pinned `verifyReportSha256`.
 */
export async function verifySurface(scratch: string, loaded: LoadedSurfaceSet = loadSurfaceSet()) {
  const objects = surfaceUploadPlan(loaded.set);
  let bytes = 0;
  for (const object of objects) {
    const data = await readRegular(thumbnailFile(scratch, object), 16 * 1024 * 1024);
    if (data.length !== object.bytes || sha256(data) !== object.sha256)
      throw new Error('surface_object_mismatch');
    bytes += data.length;
  }
  const report = serializeVerifyReport(surfaceVerifyReport(loaded.set, loaded.setSha256));
  if (sha256(report) !== loaded.verifyReportSha256)
    throw new Error('surface_verify_report_mismatch');
  const out = join(scratch, 'out');
  await ensurePrivateDir(out);
  const path = join(out, 'verify.json');
  try {
    await writeNewFile(path, report);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if ((await readRegular(path)).toString('utf8') !== report)
      throw new Error('surface_verify_exists_different', { cause: error });
  }
  return {
    ok: true,
    setSha256: loaded.setSha256,
    verifyReportSha256: loaded.verifyReportSha256,
    paletteSha256: PAINT_PALETTE_SHA256,
    records: loaded.set.records.length,
    objects: objects.length,
    bytes,
  };
}

/* -------------------------------------------------------------- snapshot */

/**
 * Read-only description of what the plan depends on. With `locked` (inside the caller's transaction, after the advisory lock) the rows are
 * read FOR SHARE. `only` restricts the per-record lookups to those product keys (a chunk's re-plan).
 */
export async function snapshotSurface(
  client: pg.Client,
  loaded: Pick<LoadedSurfaceSet, 'set'>,
  options: { locked?: boolean; only?: ReadonlySet<string> } = {},
): Promise<SurfaceSnapshot> {
  const lock = options.locked ? ' FOR SHARE' : '';
  const records = loaded.set.records.filter((r) => !options.only || options.only.has(r.productKey));
  const vendorSlug = loaded.set.vendorSlug;
  const vendorDefaults = surfaceVendorDefaults(vendorSlug);
  const binding = await client.query(
    `SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1${lock}`,
    [vendorSlug],
  );
  let state: SurfaceVendorState = 'absent';
  let vendorProfileId: string | null = null;
  if (binding.rowCount) {
    state = 'bound';
    vendorProfileId = binding.rows[0].vendor_profile_id as string;
  } else {
    // A vendor with the slug, or a user with the placeholder e-mail, that the importer did not create: never adopted.
    const taken = await client.query(
      'SELECT 1 FROM vendor_profiles WHERE slug=$1 UNION ALL SELECT 1 FROM users WHERE lower(email)=lower($2) LIMIT 1',
      [vendorSlug, vendorDefaults.email],
    );
    if (taken.rowCount) state = 'unbound';
    else if (
      !(await client.query("SELECT 1 FROM plan_definitions WHERE code='vendor_free'")).rowCount
    )
      throw new Error('plan_vendor_free_missing');
  }
  const keys = records.map((r) => r.productKey);
  const sources = await client.query(
    `SELECT id,product_key,product_id,record_sha256 FROM catalog_source_products WHERE product_key=ANY($1::text[]) ORDER BY id${lock}`,
    [keys],
  );
  const ids = records.map((r) => surfaceIds(r));
  const products = await client.query(
    `SELECT id,slug FROM products WHERE id=ANY($1::text[]) OR slug=ANY($2::text[]) ORDER BY id${lock}`,
    [ids.map((i) => i.productId), ids.map((i) => i.slug)],
  );
  const wanted = new Set(ids.map((i) => i.productId));
  const categories: Record<string, { id: string; eligible: boolean }> = {};
  for (const slug of [...new Set(loaded.set.records.map((r) => r.categorySlug))].sort()) {
    const row = await client.query(`SELECT id FROM categories WHERE slug=$1${lock}`, [slug]);
    if (!row.rowCount) continue;
    const id = row.rows[0].id as string;
    categories[slug] = { id, eligible: await categoryEligible(client, id) };
  }
  return {
    vendor: { slug: vendorSlug, state, vendorProfileId },
    sourceProducts: Object.fromEntries(
      sources.rows.map((r) => [
        r.product_key as string,
        {
          id: r.id as string,
          productId: r.product_id as string,
          recordSha256: (r.record_sha256 as string | null) ?? null,
        },
      ]),
    ),
    productIds: products.rows.filter((r) => wanted.has(r.id)).map((r) => r.id as string),
    slugs: Object.fromEntries(products.rows.map((r) => [r.slug as string, r.id as string])),
    categories,
  };
}
/** The shared eligibility rule (§3): `$1` category id (twice), `$2` the surface root slug. */
export async function categoryEligible(client: pg.Client, categoryId: string): Promise<boolean> {
  const row = await client.query(`SELECT ${surfaceCategoryEligiblePgSql()} AS ok`, [
    categoryId,
    SURFACE_ROOT_SLUG,
  ]);
  return row.rows[0]?.ok === true;
}

export interface SurfacePlanned {
  plan: SurfacePlan;
  snapshot: SurfaceSnapshot;
}
export async function planSurface(
  client: pg.Client,
  loaded: LoadedSurfaceSet,
  options: { locked?: boolean; only?: ReadonlySet<string> } = {},
): Promise<SurfacePlanned> {
  const snap = await snapshotSurface(client, loaded, options);
  // With `only`, the snapshot is restricted but the plan is still computed for the whole set (set order, chunk numbers); the caller
  // compares only the slice of its chunk.
  return { plan: planSurfaceImport(snap, loaded), snapshot: snap };
}
/** The operator-facing output of `plan --kind surface`. */
export function surfaceSummary(planned: SurfacePlanned) {
  const { plan } = planned;
  return {
    setId: plan.setId,
    setSha256: plan.setSha256,
    verifyReportSha256: plan.verifyReportSha256,
    planSha256: plan.planSha256,
    uploadPlanSha256: plan.uploadPlanSha256,
    vendor: plan.vendor,
    counts: plan.counts,
    chunks: plan.chunks,
    issues: plan.records
      .filter((r) => r.class === 'CONFLICT' || r.class === 'BLOCK')
      .map((r) => ({ productKey: r.productKey, class: r.class, code: r.code })),
  };
}
export const surfaceExitCode = (plan: SurfacePlan) =>
  plan.counts.BLOCK ? 2 : plan.counts.CONFLICT ? 3 : 0;

/* ---------------------------------------------------------------- upload */

/** `upload --kind surface`: the thumbnails from `<scratch>/objects/` into the profile's bucket (HEAD/PUT/HEAD, never overwrite). */
export async function uploadSurface(
  store: ObjectStore,
  loaded: LoadedSurfaceSet,
  scratch: string,
  options: { yes: boolean; mode?: ConditionalMode },
) {
  if (!options.yes) throw new Error('mutation_ack_required');
  const objects = surfaceUploadPlan(loaded.set);
  const result = await uploadObjects(
    store,
    objects,
    async (object) => {
      const data = await readRegular(thumbnailFile(scratch, object), 16 * 1024 * 1024);
      if (data.length !== object.bytes || sha256(data) !== object.sha256)
        throw new Error('surface_object_mismatch');
      return data;
    },
    { yes: true, mode: options.mode, bulk: true },
  );
  const { detail, ...summary } = result;
  const out = join(scratch, 'out');
  await ensurePrivateDir(out);
  const name = `upload-${Date.now()}.json`;
  await writeNewFile(join(out, name), `${JSON.stringify({ ...summary, ...detail })}\n`);
  return { ...summary, record: `out/${name}` };
}

/* ----------------------------------------------------------------- apply */

export interface SurfaceApplyInput {
  loaded: LoadedSurfaceSet;
  target: ImportTarget;
  planSha256: string;
  yes: boolean;
  toolCommit: string;
  verifyPublicObject?: HeadVerifier;
  /** Stop after this many chunks WITH work (the canary is `--max-chunks 1`). */
  maxChunks?: number;
  /** Batch id of a COMMITTED, not rolled back canary batch of the same wave (needed by any chunk after chunk 0). */
  afterCanary?: string;
  /** Test seams (never reachable from argv). */
  faults?: {
    /** Skip the spec insert: the deferred trigger must refuse the COMMIT. */
    omitSpec?: boolean;
    /** Runs inside the chunk transaction after the inserts, before the readiness check. */
    beforeReadiness?: (client: pg.Client) => Promise<void>;
    /** Runs between two chunks (outside any transaction). */
    betweenChunks?: (client: pg.Client) => Promise<void>;
  };
}
export interface SurfaceChunkResult {
  index: number;
  batchId: string;
  canary: boolean;
  created: number;
  ms: number;
}
export interface SurfaceApplyResult {
  chunks: SurfaceChunkResult[];
  remainingChunks: number;
  counts: SurfacePlan['counts'];
}
const sliceOf = (plan: SurfacePlan, chunk: number, vendorState: SurfaceVendorState) =>
  stableJson({ vendor: vendorState, records: plan.records.filter((r) => r.chunk === chunk) });

export async function applySurface(
  client: pg.Client,
  input: SurfaceApplyInput,
): Promise<SurfaceApplyResult> {
  if (
    !input.yes ||
    !/^[a-f0-9]{64}$/.test(input.planSha256) ||
    !/^[a-f0-9]{7,40}$/.test(input.toolCommit)
  )
    throw new Error('mutation_ack_required');
  if (input.maxChunks !== undefined && (!Number.isInteger(input.maxChunks) || input.maxChunks < 1))
    throw new Error('invalid_arguments');
  const { loaded } = input;
  const wave = surfaceWaveOf(loaded);
  const { plan: early } = await planSurface(client, loaded);
  if (early.planSha256 !== input.planSha256) throw new Error('plan_stale');
  if (early.counts.BLOCK) throw new Error('plan_blocked');
  const withWork = Array.from({ length: early.chunks }, (_, k) => k).filter(
    (k) => surfaceChunkWork(early, k).length > 0,
  );
  const todo = withWork.slice(0, input.maxChunks ?? withWork.length);
  await assertBulkNotHalted(client, wave, SURFACE_LATCH);
  if (todo.some((k) => k !== 0)) {
    if (!input.afterCanary) throw new Error('canary_required');
    const canary = await client.query(
      "SELECT 1 FROM catalog_import_batches WHERE id=$1 AND kind='BULK_SURFACE' AND status='APPLIED' AND selection_sha256=$2 AND report_sha256=$3 AND counts->>'canary'='true'",
      [input.afterCanary, wave.selectionSha256, wave.reportSha256],
    );
    if (!canary.rowCount) throw new Error('canary_unacknowledged');
  }
  const byKey = new Map(surfaceUploadPlan(loaded.set).map((o) => [o.key, o]));
  // Hashing is slow: before any transaction, and only when the plan will create the vendor.
  const passwordHash =
    early.vendor.state === 'absent' && todo.length ? await randomUnusablePasswordHash() : null;
  let vendorState = early.vendor.state;
  const results: SurfaceChunkResult[] = [];
  for (const chunk of todo) {
    if (results.length) {
      await input.faults?.betweenChunks?.(client);
      await assertBulkNotHalted(client, wave, SURFACE_LATCH);
    }
    if (!input.verifyPublicObject) throw new Error('public_object_preflight_unavailable');
    const started = Date.now();
    const work = surfaceChunkWork(early, chunk);
    // Outside the lock and before BEGIN: no network I/O while the advisory lock is held.
    await preflightObjects(
      work.map((r) => byKey.get(r.thumbnailKey)!),
      input.target.publicUrl,
      input.verifyPublicObject,
    );
    const keys = new Set(early.records.filter((r) => r.chunk === chunk).map((r) => r.productKey));
    const expectedVendor = vendorState;
    const written = await transaction(client, input.target, async () => {
      await assertBulkNotHalted(client, wave, SURFACE_LATCH);
      const { plan: current, snapshot } = await planSurface(client, loaded, {
        locked: true,
        only: keys,
      });
      if (sliceOf(current, chunk, snapshot.vendor.state) !== sliceOf(early, chunk, expectedVendor))
        throw new Error('plan_stale');
      return writeSurfaceChunk(client, input, early, chunk, snapshot, passwordHash);
    });
    if (vendorState === 'absent') vendorState = 'bound';
    results.push({ ...written, ms: Date.now() - started });
  }
  return { chunks: results, remainingChunks: withWork.length - todo.length, counts: early.counts };
}

/** Everything one chunk writes, inside the caller's transaction. */
async function writeSurfaceChunk(
  client: pg.Client,
  input: SurfaceApplyInput,
  plan: SurfacePlan,
  chunk: number,
  snapshot: SurfaceSnapshot,
  passwordHash: string | null,
): Promise<Omit<SurfaceChunkResult, 'ms'>> {
  const { loaded, target } = input;
  const members = plan.records.filter((r) => r.chunk === chunk);
  const creates = members.filter((r) => r.class === 'CREATE');
  const batchId = randomUUID();
  const url = (key: string) => `${target.publicUrl.replace(/\/$/, '')}/${key}`;
  await insert(client, 'catalog_import_batches', {
    id: batchId,
    kind: 'BULK_SURFACE',
    status: 'APPLIED',
    profile: target.profile,
    tool_commit: input.toolCommit,
    plan_sha256: input.planSha256,
    upload_plan_sha256: plan.uploadPlanSha256,
    manifests_sha256: SURFACE_INPUT_SHAS.sourcesSha256,
    registry_sha256: SURFACE_INPUT_SHAS.defaultsSha256,
    report_sha256: loaded.verifyReportSha256,
    selection_sha256: loaded.setSha256,
    metadata_sha256: loaded.paletteSha256,
    counts: JSON.stringify({
      create: creates.length,
      noop: members.filter((r) => r.class === 'NOOP').length,
      conflict: members.filter((r) => r.class === 'CONFLICT').length,
      canary: chunk === 0,
      chunk,
      chunks: plan.chunks,
    }),
  });
  let vendorId = snapshot.vendor.vendorProfileId;
  let created: string | null = null;
  if (snapshot.vendor.state === 'absent') {
    // Only on a database without the importer vendor (a scratch copy): the 05b helper, exactly as the seed creates it.
    const v = surfaceVendorDefaults(loaded.set.vendorSlug);
    created = vendorId = vendorIdOf(v.slug);
    if (!passwordHash) throw new Error('surface_vendor_unbound');
    await createImporterVendor(client, {
      batchId,
      id: created,
      slug: v.slug,
      name: v.name,
      email: v.email,
      description: v.description,
      passwordHash,
    });
  }
  if (snapshot.vendor.state === 'unbound' || !vendorId) throw new Error('surface_vendor_unbound');
  const records = new Map(loaded.set.records.map((r) => [r.productKey, r]));
  for (const row of creates)
    await insertSurfaceRecord(client, {
      record: records.get(row.productKey)!,
      planRecord: row,
      batchId,
      vendorId,
      categoryId: snapshot.categories[records.get(row.productKey)!.categorySlug]!.id,
      url,
      omitSpec: input.faults?.omitSpec === true,
    });
  await input.faults?.beforeReadiness?.(client);
  // Readiness by the shared rules (§3): the record's own spec and price, the category verdict read now (inside the transaction).
  for (const row of creates) {
    const record = records.get(row.productKey)!;
    const eligible = await categoryEligible(client, snapshot.categories[record.categorySlug]!.id);
    const verdict = surfaceReadiness({
      spec: record.spec,
      price: record.price,
      categoryEligible: eligible,
      active: true,
    });
    if (!verdict.ok) throw new Error('surface_not_ready', { cause: verdict.failures });
  }
  if (created) {
    const fingerprint = await vendorFingerprint(client, created);
    await client.query(
      'UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1',
      [batchId, JSON.stringify({ vendorFingerprints: { [created]: fingerprint } })],
    );
  }
  return { index: chunk, batchId, canary: chunk === 0, created: creates.length };
}

async function insertSurfaceRecord(
  client: pg.Client,
  c: {
    record: SurfaceRecord;
    planRecord: SurfacePlanRecord;
    batchId: string;
    vendorId: string;
    categoryId: string;
    url: (key: string) => string;
    omitSpec: boolean;
  },
) {
  const r = c.record;
  const ids = surfaceIds(r);
  if (ids.productId !== c.planRecord.productId || ids.imageId !== c.planRecord.imageId)
    throw new Error('plan_stale');
  const spec = r.spec as {
    targets: ('FLOOR' | 'WALL' | 'CEILING')[];
    priceUnit: 'M2' | 'LITRE';
    repeatWidth: number;
    repeatHeight: number;
    colorMapUrl?: string | null;
    normalMapUrl?: string | null;
    roughnessMapUrl?: string | null;
    paintHex?: string | null;
    paintCode?: string | null;
    coverageM2PerLitre?: number | null;
    coats?: number;
  };
  await insert(client, 'products', {
    id: ids.productId,
    kind: 'SURFACE',
    vendor_id: c.vendorId,
    category_id: c.categoryId,
    name: r.nameTr,
    slug: ids.slug,
    description: r.descriptionTr,
    price: r.price,
    currency: 'TRY',
    width: 1,
    depth: 1,
    height: 0.01,
    anchor_type: spec.targets[0],
    fixture_type: 'NONE',
    materials: [...r.materials],
    colours: [...r.colours],
    style_tags: [...r.styleTags],
    status: 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  if (!c.omitSpec)
    await insert(client, 'product_surface_specs', {
      product_id: ids.productId,
      targets: spec.targets,
      price_unit: spec.priceUnit,
      repeat_width: spec.repeatWidth,
      repeat_height: spec.repeatHeight,
      color_map_url: spec.colorMapUrl ?? null,
      normal_map_url: spec.normalMapUrl ?? null,
      roughness_map_url: spec.roughnessMapUrl ?? null,
      paint_hex: spec.paintHex ?? null,
      paint_code: spec.paintCode ?? null,
      coverage_m2_per_litre: spec.coverageM2PerLitre ?? null,
      coats: spec.coats ?? 2,
    });
  const image = r.images[0]!;
  await insert(client, 'product_images', {
    id: ids.imageId,
    product_id: ids.productId,
    url: c.url(ids.thumbnailKey),
    object_key: ids.thumbnailKey,
    width: image.width,
    height: image.height,
    sort_order: 0,
  });
  await insert(
    client,
    'catalog_source_products',
    {
      id: ids.sourceProductId,
      batch_id: c.batchId,
      source: r.source,
      product_key: r.productKey,
      product_id: ids.productId,
      record_sha256: c.planRecord.recordSha256,
    },
    'catalog_source_products:surface',
  );
  for (const t of r.textures) {
    const objectKey = t.shared
      ? null
      : t.slot === 'thumbnail'
        ? ids.thumbnailKey
        : `catalog/surfaces/${r.source}/${r.assetId}/${t.sha256}.${t.ext}`;
    await insert(client, 'catalog_source_textures', {
      id: ids.textureIds[t.slot],
      batch_id: c.batchId,
      source_product_id: ids.sourceProductId,
      slot: t.slot,
      variant_key: null,
      shared: t.shared,
      sha256: t.sha256,
      object_key: objectKey,
      product_image_id: t.slot === 'thumbnail' ? ids.imageId : null,
      source: t.source,
      asset_id: t.assetId,
      licence_id: t.licence.id,
      licence_url: t.licence.url,
      author: t.licence.author,
      source_url: t.licence.sourceUrl,
      changes: t.licence.changes,
    });
  }
  // Pre-reviewed by the owner's signed sample sheet (§6), moderated exactly like the seed (`apply.ts`).
  await client.query(
    "UPDATE products SET moderated_version=content_version,moderated_at=(now() AT TIME ZONE 'UTC') WHERE id=$1",
    [ids.productId],
  );
}

/* ---------------------------------------------------------------- report */

/**
 * `report --kind surface`: the plan against the target (every record should be NOOP), the rows of every bound record (product SURFACE,
 * one spec, one image, the source product with its `record_sha256`, one texture row per record texture) and every object HEAD-checked in
 * the store (length, sha256 metadata, content type).
 */
export async function reportSurface(
  client: pg.Client,
  store: ObjectStore,
  loaded: LoadedSurfaceSet,
  plan: SurfacePlan,
) {
  const problems: { productKey: string; problem: string }[] = [];
  const status: Record<string, number> = {};
  for (const record of loaded.set.records) {
    const ids = surfaceIds(record);
    const row = (
      await client.query(
        `SELECT p.kind,p.status,
           (SELECT count(*) FROM product_surface_specs s WHERE s.product_id=p.id)::int AS specs,
           (SELECT count(*) FROM product_images i WHERE i.product_id=p.id AND i.id=$2)::int AS images,
           (SELECT sp.record_sha256 FROM catalog_source_products sp WHERE sp.product_id=p.id AND sp.product_key=$3) AS record_sha256,
           (SELECT count(*) FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id=t.source_product_id WHERE sp.product_id=p.id)::int AS textures
         FROM products p WHERE p.id=$1`,
        [ids.productId, ids.imageId, record.productKey],
      )
    ).rows[0];
    if (!row) {
      problems.push({ productKey: record.productKey, problem: 'product_missing' });
      continue;
    }
    status[row.status] = (status[row.status] ?? 0) + 1;
    if (row.kind !== 'SURFACE') problems.push({ productKey: record.productKey, problem: 'kind' });
    if (row.specs !== 1) problems.push({ productKey: record.productKey, problem: 'spec' });
    if (row.images !== 1) problems.push({ productKey: record.productKey, problem: 'image' });
    if (row.textures !== record.textures.length)
      problems.push({ productKey: record.productKey, problem: 'textures' });
    if (
      row.record_sha256 !==
      plan.records.find((r) => r.productKey === record.productKey)!.recordSha256
    )
      problems.push({ productKey: record.productKey, problem: 'record_sha256' });
  }
  const objects = surfaceUploadPlan(loaded.set);
  let missing = 0;
  for (const object of objects) if ((await headObject(store, object)) !== 'equal') missing++;
  return {
    ok: !problems.length && !missing && plan.counts.NOOP === plan.records.length,
    counts: plan.counts,
    status,
    objects: objects.length,
    objectsNotEqual: missing,
    problems: problems.slice(0, 200),
  };
}

/* --------------------------------------------------- rollback / kill switch */

export type SurfaceSwitchMode = 'deactivate' | 'reactivate' | 'rollback';
export interface SurfaceSwitchInput {
  target: ImportTarget;
  yes: boolean;
  /** With `batchId`: that batch's `plan_sha256`; with `wave`: the frozen set sha (`selection_sha256`). */
  planSha256: string;
  batchId?: string;
  wave?: WaveIdentity;
  onBatch?: (batch: { batchId: string; result: Record<string, unknown> }) => void;
}
export async function surfaceBatchesOf(
  client: pg.Client,
  wave: WaveIdentity,
  includeRolledBack = false,
) {
  const rows = await client.query(
    "SELECT id,plan_sha256 FROM catalog_import_batches WHERE kind='BULK_SURFACE' AND selection_sha256=$1 AND report_sha256=$2 AND ($3::boolean OR status<>'ROLLED_BACK') ORDER BY created_at DESC,id DESC",
    [wave.selectionSha256, wave.reportSha256, includeRolledBack],
  );
  return rows.rows.map((r) => ({ id: r.id as string, planSha256: r.plan_sha256 as string }));
}
/**
 * `deactivate | reactivate | rollback --kind surface [--batch ID | --wave]`, exactly the bulk switch with the surface kinds passed
 * explicitly on every call and the surface latch: `deactivate --wave` / `rollback --wave` set the latch first, `reactivate --wave` clears it.
 */
export async function surfaceKillSwitch(
  client: pg.Client,
  mode: SurfaceSwitchMode,
  input: SurfaceSwitchInput,
) {
  if (!input.yes || !/^[a-f0-9]{64}$/.test(input.planSha256))
    throw new Error('mutation_ack_required');
  if (!!input.batchId === !!input.wave) throw new Error('invalid_arguments');
  const run = async (batchId: string, planSha256: string): Promise<Record<string, unknown>> => {
    const mutation: BatchMutation = { batchId, planSha256, yes: true, target: input.target };
    if (mode === 'rollback') return { ...(await rollback(client, mutation, SURFACE_BATCH_KINDS)) };
    try {
      return {
        ...(await changeStatus(
          client,
          mutation,
          mode === 'deactivate' ? 'DEACTIVATE' : 'REACTIVATE',
          SURFACE_BATCH_KINDS,
        )),
      };
    } catch (error) {
      if (input.wave && error instanceof Error && error.message === 'batch_rolled_back')
        return { skipped: 'batch_rolled_back' };
      throw error;
    }
  };
  const out = {
    batches: [] as { batchId: string; result: Record<string, unknown> }[],
    halted: false,
    cleared: false,
  };
  const record = (b: { batchId: string; result: Record<string, unknown> }) => {
    out.batches.push(b);
    input.onBatch?.(b);
  };
  if (input.batchId) {
    await loadBatch(client, { ...input, batchId: input.batchId, yes: true }, SURFACE_BATCH_KINDS);
    record({ batchId: input.batchId, result: await run(input.batchId, input.planSha256) });
    return out;
  }
  const wave = input.wave!;
  if (input.planSha256 !== wave.selectionSha256) throw new Error('batch_mismatch');
  if (mode === 'rollback' && !(await surfaceBatchesOf(client, wave, true)).length)
    throw new Error('no_matching_batches');
  if (mode !== 'reactivate') {
    await haltBulk(client, input.target, wave, mode, SURFACE_LATCH);
    out.halted = true;
  }
  for (const row of await surfaceBatchesOf(client, wave))
    record({ batchId: row.id, result: await run(row.id, row.planSha256) });
  if (mode === 'reactivate')
    out.cleared = await clearBulkHalt(client, input.target, wave, SURFACE_LATCH);
  if (mode === 'reactivate' && !out.batches.length && !out.cleared)
    throw new Error('no_matching_batches');
  return out;
}
