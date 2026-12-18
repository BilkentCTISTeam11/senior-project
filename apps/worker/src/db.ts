import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { RepairAlgorithmVersion, RepairAssetJob } from '@keyif/jobs';
import { config } from './config.js';
import type { HeightMap } from './glb.js';

/** Asset and room capture workers use plain SQL, independent of the API's Prisma client. */
export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 4 });

/** Invalid queued identity is rejected without exposing storage keys or mutating asset state. */
export class AssetTargetError extends Error {
  readonly code = 'ASSET_TARGET_INVALID';

  constructor() {
    super('Asset target must belong to the supplied OBJECT product');
    this.name = 'AssetTargetError';
  }
}

interface AssetTarget { product_id: string; kind: string }

function requireObjectTarget(target: AssetTarget | undefined, productId: string): void {
  if (!target || target.product_id !== productId || target.kind !== 'OBJECT') {
    throw new AssetTargetError();
  }
}

/** assetId, not the separately supplied productId/kind, determines the authoritative parent. */
export async function assertObjectAssetTarget(assetId: string, productId: string): Promise<void> {
  const { rows } = await pool.query<AssetTarget>(`
    SELECT a.product_id, p.kind FROM assets_3d a
    JOIN products p ON p.id = a.product_id WHERE a.id = $1
  `, [assetId]);
  requireObjectTarget(rows[0], productId);
}

export interface AssetUpdate {
  status: 'CONVERTING' | 'VALIDATING' | 'ADMIN_REVIEW' | 'VALIDATED' | 'REJECTED' | 'FAILED';
  rejectionReason?: string | null;
  glbObjectKey?: string | null;
  glbUrl?: string | null;
  mobileGlbUrl?: string | null;
  usdzUrl?: string | null;
  thumbnailUrl?: string | null;
  triangleCount?: number | null;
  fileSize?: number | null;
  bounds?: { width: number; depth: number; height: number } | null;
  heightMap?: HeightMap | null;
  processingMs?: number | null;
  isCurrent?: boolean;
}

export async function updateAsset(assetId: string, u: AssetUpdate): Promise<void> {
  const sets: string[] = ['status = $2', 'updated_at = now()'];
  const values: unknown[] = [assetId, u.status];
  const add = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (u.rejectionReason !== undefined) add('rejection_reason', u.rejectionReason);
  if (u.glbObjectKey !== undefined) add('glb_object_key', u.glbObjectKey);
  if (u.glbUrl !== undefined) add('glb_url', u.glbUrl);
  if (u.mobileGlbUrl !== undefined) add('mobile_glb_url', u.mobileGlbUrl);
  if (u.usdzUrl !== undefined) add('usdz_url', u.usdzUrl);
  if (u.thumbnailUrl !== undefined) add('thumbnail_url', u.thumbnailUrl);
  if (u.triangleCount !== undefined) add('triangle_count', u.triangleCount);
  if (u.fileSize !== undefined) add('file_size', u.fileSize);
  if (u.bounds !== undefined) {
    add('bounds_width', u.bounds?.width ?? null);
    add('bounds_depth', u.bounds?.depth ?? null);
    add('bounds_height', u.bounds?.height ?? null);
  }
  if (u.heightMap !== undefined) add('height_map', u.heightMap === null ? null : JSON.stringify(u.heightMap));
  if (u.processingMs !== undefined) add('processing_ms', u.processingMs);
  if (u.isCurrent !== undefined) add('is_current', u.isCurrent);
  await pool.query(`UPDATE assets_3d SET ${sets.join(', ')} WHERE id = $1`, values);
}

/** The promotion would replace a drape asset (CV2-24 4c) with one that has no drape metadata. */
export class AssetDrapeMetadataError extends Error {
  constructor() {
    super('Promotion refused: the product carries drape metadata that the new version lacks');
    this.name = 'AssetDrapeMetadataError';
  }
}

/** Makes this asset the product's current one (FR-AST-07: older versions stay for existing designs). */
export async function promoteAsset(assetId: string, productId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize worker promotions of the same product before taking any target-asset lock.
    const product = await client.query<{ kind: string }>(
      'SELECT kind FROM products WHERE id = $1 FOR UPDATE', [productId],
    );
    if (product.rows[0]?.kind !== 'OBJECT') throw new AssetTargetError();
    const target = await client.query<AssetTarget>(`
      SELECT a.product_id, p.kind FROM assets_3d a
      JOIN products p ON p.id = a.product_id WHERE a.id = $1 FOR UPDATE OF a
    `, [assetId]);
    requireObjectTarget(target.rows[0], productId);
    // CV2-24 4c: the drape columns describe one mesh and are never carried over; a version without them must not replace a drape asset.
    const drape = await client.query<{ lost: boolean }>(`
      SELECT EXISTS (SELECT 1 FROM assets_3d WHERE product_id = $1 AND is_current AND id <> $2 AND drape_version IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM assets_3d WHERE id = $2 AND drape_version IS NOT NULL) AS lost
    `, [productId, assetId]);
    if (drape.rows[0]?.lost) throw new AssetDrapeMetadataError();
    await client.query('UPDATE assets_3d SET is_current = false WHERE product_id = $1 AND id <> $2', [productId, assetId]);
    const promoted = await client.query(
      'UPDATE assets_3d SET is_current = true WHERE id = $1 AND product_id = $2', [assetId, productId],
    );
    if (promoted.rowCount !== 1) throw new AssetTargetError();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface ScanTarget {
  id: string;
  productId: string;
  tier: string;
  status: string;
  repairSourceAssetId: string | null;
  glbObjectKey: string | null;
  repairMetadata: Record<string, unknown>;
  /** OC-07 07e: what the phone shot, as the API stored it; null = unknown (an app without the facts). */
  captureFacts?: unknown;
  declared: { width: number; depth: number; height: number };
}

/** Authoritative product dimensions and eligibility, never supplied by the queue. */
export async function getScanTarget(assetId: string, productId: string): Promise<ScanTarget> {
  const { rows } = await pool.query(`SELECT a.id, a.product_id, a.tier, a.status,
    a.repair_source_asset_id, a.glb_object_key, a.repair_metadata, a.capture_facts, p.kind, p.width, p.depth, p.height
    FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE a.id = $1`, [assetId]);
  const row = rows[0];
  requireObjectTarget(row, productId);
  return {
    id: row.id, productId: row.product_id, tier: row.tier, status: row.status,
    repairSourceAssetId: row.repair_source_asset_id, glbObjectKey: row.glb_object_key,
    repairMetadata: row.repair_metadata ?? {},
    captureFacts: row.capture_facts ?? null,
    declared: { width: Number(row.width), depth: Number(row.depth), height: Number(row.height) },
  };
}

/**
 * OC-25 (F3 of the OC-17 end-to-end test): whether a root scan has a complete, live photo set beside it (the phone sends its
 * capture evidence after the upload, by the asset's id). The refinement layer reads nothing else, so without it a refine run
 * can only wait and end EVIDENCE_MISSING.
 */
export async function hasCaptureEvidence(assetId: string): Promise<boolean> {
  const { rows } = await pool.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM capture_evidence
      WHERE asset_id = $1 AND purged_at IS NULL AND expires_at > now() AND jsonb_array_length(frames) = frame_count) AS ok`, [assetId]);
  return rows[0]?.ok === true;
}

/** Only roots receive analysis metadata through this unfenced helper. */
export async function saveRepairMetadata(id: string, metadata: Record<string, unknown>): Promise<void> {
  await pool.query(`UPDATE assets_3d SET repair_metadata = COALESCE(repair_metadata, '{}'::jsonb) || $2::jsonb,
    updated_at = now() WHERE id = $1 AND repair_source_asset_id IS NULL`, [id, JSON.stringify(metadata)]);
}

/**
 * SQL literal of each repair version. The key is checked against this closed map (never caller text), so v1's
 * statements keep exactly today's text and parameters.
 */
const VERSION_SQL: Readonly<Record<RepairAlgorithmVersion, string>> = Object.freeze({ 'heuristic-v1': "'heuristic-v1'", 'heuristic-v2': "'heuristic-v2'", 'refine-v1': "'refine-v1'" });
/** OC-11 slice 2a: the versions whose stored analysis is a v2 report (a refine child is made from v2's analysis). */
const usesV2Analysis = (version: string | null | undefined): boolean => version === 'heuristic-v2' || version === 'refine-v1';
function versionSql(version: RepairAlgorithmVersion): string {
  if (!Object.prototype.hasOwnProperty.call(VERSION_SQL, version)) throw new AssetTargetError();
  return VERSION_SQL[version];
}
/** Strategy names a child of each version may carry (OC-07: v2 has no mirroring). */
const CHILD_STRATEGIES: Readonly<Record<RepairAlgorithmVersion, readonly string[]>> = {
  'heuristic-v1': ['cap_base', 'fill_holes', 'mirror_x', 'mirror_z', 'combo'],
  'heuristic-v2': ['cap_back', 'fill_holes', 'cap_base', 'remove_floor', 'combo'],
  // OC-11 slice 2a: a refine child is made whatever v2's strategy says, `none` included (R7.1: INSPECT may still find faults).
  'refine-v1': ['cap_back', 'fill_holes', 'cap_base', 'remove_floor', 'combo', 'none'],
};
const hasPartialScan = (metadata: unknown): boolean => {
  const partial = (metadata as { partialScan?: unknown } | null | undefined)?.partialScan;
  return partial !== null && typeof partial === 'object' && !Array.isArray(partial);
};

export interface RepairChildInput {
  sourceAssetId: string;
  productId: string;
  inputHash: string;
  normalizedInputKey: string;
  analysis: unknown;
  before?: unknown;
  declared: ScanTarget['declared'];
  strategy?: unknown;
  /** Default v1. Chooses the strategy whitelist and the existing-child lookup. */
  algorithmVersion?: RepairAlgorithmVersion;
}
export interface RepairChild { id: string; status: string; repairMetadata: Record<string, unknown> }

/** Lock order matches API upload/approval: product, then source, then version allocation. */
export async function createRepairChild(input: RepairChildInput): Promise<RepairChild> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await client.query('SELECT kind FROM products WHERE id = $1 FOR UPDATE', [input.productId]);
    if (product.rows[0]?.kind !== 'OBJECT') throw new AssetTargetError();
    const { rows } = await client.query(`SELECT * FROM assets_3d WHERE id = $1 AND product_id = $2 FOR UPDATE`, [input.sourceAssetId, input.productId]);
    const child = await insertRepairChild(client, input, rows[0]);
    await client.query('COMMIT');
    return child;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export interface PartialScanSource {
  /** The source's normalised model, already in storage; becomes `glb_object_key` (its public `glb_url` stays null). */
  normalizedInputKey: string;
  /** Root repair metadata merged into the source; must carry `partialScan`. */
  metadata: Record<string, unknown>;
}

/**
 * OC-07 D1, in one transaction: a source already REJECTED by the size check keeps its normalised model and partial-scan
 * metadata, and gets its v2 child. Either all of it commits or none of it does, so a failure leaves today's rejection.
 */
export async function createPartialScanChild(input: RepairChildInput, partial: PartialScanSource): Promise<RepairChild> {
  if (input.algorithmVersion !== 'heuristic-v2' || !hasPartialScan(partial.metadata) || partial.normalizedInputKey !== input.normalizedInputKey) throw new AssetTargetError();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const product = await client.query('SELECT kind FROM products WHERE id = $1 FOR UPDATE', [input.productId]);
    if (product.rows[0]?.kind !== 'OBJECT') throw new AssetTargetError();
    const locked = await client.query(`SELECT * FROM assets_3d WHERE id = $1 AND product_id = $2 FOR UPDATE`, [input.sourceAssetId, input.productId]);
    const source = locked.rows[0];
    // Only the worker's own rejection: an admin's decision carries reviewed_at, the worker never sets it.
    if (!source || source.tier !== 'TIER3_VENDOR_SCAN' || source.repair_source_asset_id || source.status !== 'REJECTED' || source.reviewed_at) throw new AssetTargetError();
    await client.query(`UPDATE assets_3d SET glb_object_key = $2, glb_url = NULL,
      repair_metadata = COALESCE(repair_metadata, '{}'::jsonb) || $3::jsonb, updated_at = now()
      WHERE id = $1 AND status = 'REJECTED' AND repair_source_asset_id IS NULL AND reviewed_at IS NULL`, [input.sourceAssetId, partial.normalizedInputKey, JSON.stringify(partial.metadata)]);
    const { rows } = await client.query(`SELECT * FROM assets_3d WHERE id = $1 AND product_id = $2 FOR UPDATE`, [input.sourceAssetId, input.productId]);
    const child = await insertRepairChild(client, input, rows[0]);
    await client.query('COMMIT');
    return child;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

/** The root's `closedSide` record as a spreadable fragment, or nothing. */
function closedSideOfSource(metadata: unknown): { closedSide?: Record<string, unknown> } {
  const record = (metadata as { closedSide?: unknown } | null | undefined)?.closedSide;
  return record !== null && typeof record === 'object' && !Array.isArray(record) ? { closedSide: record as Record<string, unknown> } : {};
}

/** Runs inside the caller's transaction, after the product and the source row are locked. */
async function insertRepairChild(client: pg.PoolClient, input: RepairChildInput, source: Record<string, unknown> | undefined): Promise<RepairChild> {
  const version = input.algorithmVersion ?? 'heuristic-v1';
  const versionLiteral = versionSql(version);
  // A REJECTED root is a v2 partial scan (OC-07 D1) and only with its partialScan record.
  const eligibleStatus = ['ADMIN_REVIEW', 'VALIDATED'].includes(source?.status as string) ||
    (version === 'heuristic-v2' && source?.status === 'REJECTED' && hasPartialScan(source.repair_metadata));
  if (!source || source.tier !== 'TIER3_VENDOR_SCAN' || source.repair_source_asset_id ||
      !eligibleStatus || source.glb_object_key !== input.normalizedInputKey ||
      !/^[a-f0-9]{64}$/.test(input.inputHash)) throw new AssetTargetError();
  const existing = await client.query(`SELECT id, status, repair_metadata FROM assets_3d
      WHERE repair_source_asset_id = $1 AND repair_input_hash = $2 AND repair_algorithm_version = ${versionLiteral}`, [input.sourceAssetId, input.inputHash]);
  if (existing.rows[0]) {
    return { id: existing.rows[0].id, status: existing.rows[0].status, repairMetadata: existing.rows[0].repair_metadata ?? {} };
  }
  const analysis = input.analysis as { strategy?: unknown; selector?: unknown };
  // A v2 (or refine) child only from a v2 analysis, and a v1 child never from one.
  if (usesV2Analysis(version) !== (analysis?.selector === 'heuristic-v2')) throw new AssetTargetError();
  const metadata = {
    schemaVersion: 1, state: 'PENDING', normalizedInputKey: input.normalizedInputKey,
    analysis: input.analysis, ...(input.before === undefined ? {} : { before: input.before }),
    declared: input.declared, strategy: input.strategy ?? analysis?.strategy,
    enqueuePending: true, attempt: 0,
    // OC-07 07e: the child that goes to review carries its root's closed-side flag (the source row is locked above).
    ...closedSideOfSource(source.repair_metadata),
  };
  const strategy = metadata.strategy as { strategy?: string } | string | undefined;
  const strategyName = typeof strategy === 'string' ? strategy : strategy?.strategy;
  if (!strategyName || !CHILD_STRATEGIES[version].includes(strategyName)) throw new AssetTargetError();
  const id = randomUUID();
  await client.query(`INSERT INTO assets_3d
      (id, product_id, tier, source_format, raw_object_key, version, status, is_current,
       repair_source_asset_id, repair_input_hash, repair_algorithm_version, repair_strategy, repair_metadata,
       recess_depth, recess_shape, created_at, updated_at)
      SELECT $1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3,
        COALESCE(MAX(version), 0) + 1, 'PENDING', false, $4, $5, ${versionLiteral}, $6, $7::jsonb, $8, $9, now(), now()
      FROM assets_3d WHERE product_id = $2`,
  [id, input.productId, source.raw_object_key, input.sourceAssetId, input.inputHash, strategyName,
    JSON.stringify(metadata), source.recess_depth, source.recess_shape]);
  return { id, status: 'PENDING', repairMetadata: metadata };
}

export interface RepairTarget extends ScanTarget {
  sourceAssetId: string;
  inputHash: string;
  normalizedInputKey: string;
  analysis: unknown;
  strategy: unknown;
}

/** Refuse changed provenance and recursive repairs before claiming or touching storage. */
export async function getRepairTarget(job: RepairAssetJob): Promise<RepairTarget> {
  const target = await getScanTarget(job.assetId, job.productId);
  const { rows } = await pool.query(`SELECT c.repair_input_hash, c.repair_algorithm_version,
    c.repair_strategy, s.id AS source_id, s.product_id, s.tier, s.repair_source_asset_id, s.glb_object_key
    FROM assets_3d c JOIN assets_3d s ON s.id = c.repair_source_asset_id WHERE c.id = $1`, [job.assetId]);
  const row = rows[0];
  const m = target.repairMetadata;
  const declared = m.declared as ScanTarget['declared'] | undefined;
  if (!row || target.tier !== 'TIER3_VENDOR_SCAN' || target.repairSourceAssetId !== job.sourceAssetId ||
      row.source_id !== job.sourceAssetId || row.product_id !== job.productId || row.tier !== 'TIER3_VENDOR_SCAN' || row.repair_source_asset_id ||
      !Object.prototype.hasOwnProperty.call(VERSION_SQL, job.algorithmVersion) || row.repair_algorithm_version !== job.algorithmVersion ||
      !/^[a-f0-9]{64}$/.test(job.inputHash) || row.repair_input_hash !== job.inputHash ||
      typeof m.normalizedInputKey !== 'string' || row.glb_object_key !== m.normalizedInputKey ||
      !declared || ![declared.width, declared.depth, declared.height].every(v => Number.isFinite(v) && v > 0)) throw new AssetTargetError();
  const strategy = m.strategy as { strategy?: string } | string | undefined;
  const analysis = m.analysis as { inputHash?: string; selector?: string; strategy?: { strategy?: string } } | undefined;
  if ((typeof strategy === 'string' ? strategy : strategy?.strategy) !== row.repair_strategy ||
      analysis?.strategy?.strategy !== row.repair_strategy || analysis?.inputHash !== job.inputHash ||
      // The stored analysis belongs to the job's version (a v2 report never runs as v1, nor the reverse).
      usesV2Analysis(job.algorithmVersion) !== (analysis?.selector === 'heuristic-v2')) throw new AssetTargetError();
  return { ...target, sourceAssetId: row.source_id, inputHash: row.repair_input_hash,
    normalizedInputKey: m.normalizedInputKey, analysis: m.analysis, strategy, declared };
}

/**
 * OC-11 slice 2a: whether this database has the refine tables at their newest shape (the column of migration
 * 20261214160900). Until then this worker never names them in a statement: with the flags off it may start before its
 * migration, or against a database without it, and the order of build and migration does not matter. A catalog read, never
 * the tables; cached once true (a rollback first deploys an older build, R7.3 rollback order).
 */
let refineTables = false;
export async function refineTablesPresent(): Promise<boolean> {
  if (refineTables) return true;
  const { rows } = await pool.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('capture_refine_runs') AND attname = 'worker_lease_until' AND NOT attisdropped)
    AND to_regclass('capture_refine_steps') IS NOT NULL AS ok`);
  refineTables = rows[0]?.ok === true;
  return refineTables;
}

/**
 * OC-11 slice 2a: a refine child whose run exists has passed PREPARE; from then on the run, not the repair lease, owns it, so
 * neither a re-delivered job nor the reconciliation sweep may claim it again (PREPARE would run twice).
 */
const REFINE_NOT_STARTED = `
      AND NOT EXISTS (SELECT 1 FROM capture_refine_runs r WHERE r.child_asset_id = assets_3d.id)`;

/** Single conditional update is the lease claim; no read-then-write race. The row must carry the job's version. */
export async function claimRepair(id: string, version: RepairAlgorithmVersion = 'heuristic-v1'): Promise<string | null> {
  const versionLiteral = versionSql(version);
  const token = randomUUID();
  const result = await pool.query(`UPDATE assets_3d SET status = 'CONVERTING', updated_at = now(),
    repair_metadata = repair_metadata || jsonb_build_object('state', 'PROCESSING', 'token', $2::text,
      'leaseExpiresAt', now() + interval '300 seconds', 'enqueuePending', false,
      'attempt', COALESCE((repair_metadata->>'attempt')::int, 0) + 1)
    WHERE id = $1 AND repair_source_asset_id IS NOT NULL
      AND repair_algorithm_version = ${versionLiteral}
      AND COALESCE((repair_metadata->>'attempt')::int, 0) < 2${version === 'refine-v1' ? REFINE_NOT_STARTED : ''}
      AND (status IN ('PENDING', 'FAILED') OR (status = 'CONVERTING'
        AND (repair_metadata->>'leaseExpiresAt')::timestamptz <= now())) RETURNING id`, [id, token]);
  return result.rowCount === 1 ? token : null;
}

export async function heartbeatRepair(id: string, token: string): Promise<boolean> {
  const result = await pool.query(`UPDATE assets_3d SET repair_metadata = repair_metadata ||
    jsonb_build_object('leaseExpiresAt', now() + interval '300 seconds'), updated_at = now()
    WHERE id = $1 AND status = 'CONVERTING' AND repair_metadata->>'token' = $2
      AND (repair_metadata->>'leaseExpiresAt')::timestamptz > now()`, [id, token]);
  return result.rowCount === 1;
}

/** Final geometry and metadata commit together; a reclaimed/admin-decided row cannot be overwritten. */
export async function finishRepair(id: string, token: string, update: AssetUpdate, metadata: Record<string, unknown>): Promise<boolean> {
  if (!['ADMIN_REVIEW', 'REJECTED', 'FAILED'].includes(update.status) || update.isCurrent) throw new AssetTargetError();
  const values: unknown[] = [id, token, update.status, JSON.stringify({ ...metadata, state: metadata.state ?? update.status, enqueuePending: update.status === 'FAILED' })];
  const sets = ['status = $3', "repair_metadata = (repair_metadata - 'token' - 'leaseExpiresAt') || $4::jsonb", 'updated_at = now()', 'is_current = false'];
  const add = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
  const fields = { rejectionReason: 'rejection_reason', glbObjectKey: 'glb_object_key', glbUrl: 'glb_url',
    mobileGlbUrl: 'mobile_glb_url', usdzUrl: 'usdz_url', thumbnailUrl: 'thumbnail_url',
    triangleCount: 'triangle_count', fileSize: 'file_size', processingMs: 'processing_ms' } as const;
  for (const [key, column] of Object.entries(fields)) {
    const value = update[key as keyof typeof fields];
    if (value !== undefined) add(column, value);
  }
  if (update.bounds !== undefined) {
    add('bounds_width', update.bounds?.width ?? null); add('bounds_depth', update.bounds?.depth ?? null); add('bounds_height', update.bounds?.height ?? null);
  }
  if (update.heightMap !== undefined) add('height_map', update.heightMap === null ? null : JSON.stringify(update.heightMap));
  const result = await pool.query(`UPDATE assets_3d SET ${sets.join(', ')} WHERE id = $1
    AND status = 'CONVERTING' AND repair_metadata->>'token' = $2
    AND (repair_metadata->>'leaseExpiresAt')::timestamptz > now()`, values);
  return result.rowCount === 1;
}

/** Bounded outbox/lease recovery, without changing a terminal admin decision. */
export async function pendingRepairJobs(limit = 20): Promise<RepairAssetJob[]> {
  const bounded = Math.max(1, Math.min(100, Math.trunc(limit) || 20));
  await pool.query(`WITH exhausted AS (
    SELECT id FROM assets_3d WHERE repair_source_asset_id IS NOT NULL
      AND COALESCE((repair_metadata->>'attempt')::int, 0) >= 2
      AND (status = 'FAILED' OR (status = 'CONVERTING' AND (repair_metadata->>'leaseExpiresAt')::timestamptz <= now()))
      AND COALESCE(repair_metadata->>'state', '') <> 'EXHAUSTED' LIMIT $1 FOR UPDATE SKIP LOCKED)
    UPDATE assets_3d SET status = 'FAILED', updated_at = now(), repair_metadata =
      (repair_metadata - 'token' - 'leaseExpiresAt') || '{"state":"EXHAUSTED","enqueuePending":false}'::jsonb
    WHERE id IN (SELECT id FROM exhausted)`, [bounded]);
  // Every stored version is reconciled, whatever SCAN_REPAIR_VERSION says: a child keeps the version it was made with.
  // OC-11 slice 2a: a refine child is reconciled only until its run exists (PREPARE done); the run has its own recovery. On a
  // database without the refine tables (this build before its migration) no refine child can have a run, and none is named.
  const refine = await refineTablesPresent();
  const versions = refine ? `'heuristic-v1', 'heuristic-v2', 'refine-v1'` : `'heuristic-v1', 'heuristic-v2'`;
  const refineNotStarted = refine
    ? `AND (repair_algorithm_version <> 'refine-v1' OR NOT EXISTS (SELECT 1 FROM capture_refine_runs r WHERE r.child_asset_id = assets_3d.id))`
    : '';
  const { rows } = await pool.query(`SELECT id, product_id, repair_source_asset_id, repair_input_hash, repair_algorithm_version
    FROM assets_3d WHERE repair_source_asset_id IS NOT NULL AND repair_algorithm_version IN (${versions})
      ${refineNotStarted}
      AND COALESCE((repair_metadata->>'attempt')::int, 0) < 2
      AND COALESCE(repair_metadata->>'state', '') <> 'SKIPPED_BLENDER_UNAVAILABLE'
      AND ((status = 'PENDING' AND repair_metadata->>'enqueuePending' = 'true') OR status = 'FAILED'
        OR (status = 'CONVERTING' AND (repair_metadata->>'leaseExpiresAt')::timestamptz <= now()))
    ORDER BY updated_at ASC, id ASC LIMIT $1`, [bounded]);
  return rows.map(row => ({ type: 'repair-asset', assetId: row.id, productId: row.product_id,
    sourceAssetId: row.repair_source_asset_id, inputHash: row.repair_input_hash,
    algorithmVersion: row.repair_algorithm_version === 'heuristic-v2' || row.repair_algorithm_version === 'refine-v1' ? row.repair_algorithm_version : 'heuristic-v1' }));
}

export async function markRepairEnqueued(id: string): Promise<void> {
  await pool.query(`UPDATE assets_3d SET repair_metadata = repair_metadata || '{"enqueuePending":false}'::jsonb,
    updated_at = now() WHERE id = $1 AND repair_source_asset_id IS NOT NULL AND status IN ('PENDING', 'FAILED', 'CONVERTING')`, [id]);
}

/** Disabled workers do not claim a lease/consume an infrastructure attempt or spin retries. */
export async function markRepairUnavailable(id: string): Promise<void> {
  await pool.query(`UPDATE assets_3d SET repair_metadata = repair_metadata ||
    '{"state":"SKIPPED_BLENDER_UNAVAILABLE","enqueuePending":false}'::jsonb, updated_at = now()
    WHERE id = $1 AND repair_source_asset_id IS NOT NULL AND status IN ('PENDING', 'FAILED')`, [id]);
}
