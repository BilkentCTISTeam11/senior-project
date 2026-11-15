/**
 * @keyif/jobs — BullMQ contracts between the API (producer) and the worker (consumer).
 * Keep payloads small and serialisable; the worker re-reads rows from the database.
 */

export const ASSET_QUEUE = 'asset-pipeline';

export type AssetSourceFormat = 'GLB' | 'GLTF' | 'OBJ' | 'FBX' | 'USDZ' | 'GENERATED';

/** FR-AST-02: convert (if needed) → validate against CON-06 → store derivatives. */
export interface ProcessAssetJob {
  type: 'process-asset';
  assetId: string;
  productId: string;
  /** Object key of the raw upload in the bucket. */
  rawObjectKey: string;
  sourceFormat: Exclude<AssetSourceFormat, 'GENERATED'>;
  /** Vendor-declared dimensions (metres) for the scale sanity check. */
  declared: { width: number; depth: number; height: number };
}

/** FR-AST-03: Tier 2 parametric placeholder from dimensions (+ optional photo texture). */
export interface GenerateParametricJob {
  type: 'generate-parametric';
  assetId: string;
  productId: string;
  declared: { width: number; depth: number; height: number };
  anchorType: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  /** Public URL of the product photo to use as the front-face texture, if any. */
  photoUrl?: string;
}

/** Repair algorithms a stored child can carry. A child keeps the version it was made with (OC-07). */
export const REPAIR_ALGORITHM_VERSIONS = ['heuristic-v1', 'heuristic-v2'] as const;
export type RepairAlgorithmVersion = typeof REPAIR_ALGORITHM_VERSIONS[number];

/** Immutable child identity; source bytes and strategy are re-read from persisted rows. */
export interface RepairAssetJob {
  type: 'repair-asset';
  assetId: string;
  productId: string;
  sourceAssetId: string;
  inputHash: string;
  algorithmVersion: RepairAlgorithmVersion;
}

/** The v1 id is unchanged, so queued v1 jobs keep deduplicating against the ids they were added with. */
export const repairJobId = (assetId: string, version: RepairAlgorithmVersion = 'heuristic-v1'): string => `repair-${assetId}-${version}`;
export type AssetJob = ProcessAssetJob | GenerateParametricJob | RepairAssetJob;

export interface AssetJobResult {
  assetId: string;
  /** ADMIN_REVIEW: a vendor scan that passed the automatic checks and waits for an admin (V26). */
  status: 'VALIDATED' | 'ADMIN_REVIEW' | 'REJECTED' | 'FAILED';
  reason?: string;
  glbObjectKey?: string;
  triangleCount?: number;
  fileSize?: number;
  bounds?: { width: number; depth: number; height: number };
  processingMs: number;
  repairedAssetId?: string;
  repairState?: string;
}

/** CON-06 budget; the API passes its configured values so both sides agree. */
export interface AssetBudget {
  maxTriangles: number;
  maxFileBytes: number;
  maxTexturePx: number;
}

export const DEFAULT_ASSET_BUDGET: AssetBudget = {
  maxTriangles: 50_000,
  maxFileBytes: 5 * 1024 * 1024,
  maxTexturePx: 2048,
};

/** Job options shared by producers so retries/backoff are consistent. */
export const ASSET_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** Capture validation is advisory and isolated from saving a room. */
export const ROOM_CAPTURE_QUEUE = 'room-capture';
export interface ValidateRoomCaptureJob {
  type: 'validate-room-capture';
  roomId: string;
}
export const ROOM_CAPTURE_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

// OC-10a part 3c: the photo-model run's two worker jobs and the key scheme of its files are the entry
// `@keyif/jobs/photo-model` (src/photo-model.ts). They are not re-exported here: this file is bundled alone into the
// offline catalogue inspector (apps/worker/scripts/build-catalog-inspector.mjs), which admits no other file and no zod.
