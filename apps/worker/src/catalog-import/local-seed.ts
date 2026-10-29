/**
 * CV2-05b-3 `local-seed` (§2.15): plan and apply from the COMMITTED metadata only (no manifests, no bundle),
 * after making the assets reachable: `mirror` (download from the public R2 host into the local bucket under the
 * same keys), `remote` (rows carry the R2 URL, nothing downloaded) or `none` (objects already there).
 */
import type pg from 'pg';
import {
  planSeedImport,
  planSourceOf,
  type LoadedSeedMetadata,
  type SeedImportPlan,
} from '@keyif/catalog-manifest/seed-import';
import { apply, type HeadVerifier } from './apply.js';
import { mirrorObjects, type MirrorSource, type MirrorSummary } from './mirror.js';
import type { ImportTarget } from './profile.js';
import { scopeOfSource, snapshot } from './snapshot.js';
import type { ObjectStore } from './target.js';
import type { ConditionalMode } from './upload.js';

export type AssetsMode = 'mirror' | 'remote' | 'none';
export interface LocalSeedInput {
  client: pg.Client;
  target: ImportTarget;
  metadata: LoadedSeedMetadata;
  assets: AssetsMode;
  /** Required for `mirror`. */
  store?: ObjectStore;
  source?: MirrorSource;
  /** Seed only the first `n` records (small local subset). */
  limit?: number;
  /** `null`: read-only plan. Otherwise the digest the operator approved. */
  planSha256: string | null;
  yes: boolean;
  toolCommit: string;
  verifyPublicObject: HeadVerifier;
  mode?: ConditionalMode;
}
export function subsetMetadata(metadata: LoadedSeedMetadata, limit?: number): LoadedSeedMetadata {
  if (limit === undefined) return metadata;
  if (!Number.isInteger(limit) || limit < 1) throw new Error('invalid_arguments');
  return {
    ...metadata,
    file: { ...metadata.file, records: metadata.file.records.slice(0, limit) },
  };
}
export async function localSeedPlan(
  client: pg.Client,
  metadata: LoadedSeedMetadata,
): Promise<SeedImportPlan> {
  const scope = scopeOfSource(planSourceOf({ metadata, imageFormats: {} }));
  return planSeedImport({
    metadata,
    imageFormats: {},
    snapshot: await snapshot(client, false, scope),
  });
}
export async function localSeed(input: LocalSeedInput): Promise<{
  plan: SeedImportPlan;
  mirror: MirrorSummary | null;
  batchId: string | null;
}> {
  const metadata = subsetMetadata(input.metadata, input.limit);
  const plan = await localSeedPlan(input.client, metadata);
  // A forgotten digest must not read as success (review m7).
  if (input.yes && input.planSha256 === null) throw new Error('mutation_ack_required');
  if (!input.yes || input.planSha256 === null) return { plan, mirror: null, batchId: null };
  if (plan.planSha256 !== input.planSha256) throw new Error('plan_stale');
  if (plan.counts.BLOCK) throw new Error('plan_blocked');
  let mirror: MirrorSummary | null = null;
  if (input.assets === 'mirror') {
    if (!input.store || !input.source) throw new Error('mirror_source_required');
    // Only the objects of records that will be created; NOOP/CONFLICT records are not touched.
    const wanted = new Set(
      plan.records
        .filter((r) => r.class === 'CREATE')
        .flatMap((r) => [r.objectKeys.primary, r.objectKeys.mobile, ...r.objectKeys.images]),
    );
    mirror = await mirrorObjects({
      store: input.store,
      objects: plan.uploadPlan.filter((o) => wanted.has(o.key)),
      source: input.source,
      mode: input.mode,
    });
  }
  const result = await apply(input.client, {
    plan: {
      metadata,
      imageFormats: {},
      snapshot: undefined,
    },
    target: input.target,
    planSha256: plan.planSha256,
    yes: true,
    toolCommit: input.toolCommit,
    verifyPublicObject: input.verifyPublicObject,
  });
  return { plan, mirror, batchId: result.batchId };
}
