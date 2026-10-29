/**
 * CV2-05b-3 `mirror` (§2.15): `local-seed` downloads the seed objects from the public R2 host and writes
 * them to the local bucket under the same keys. The only network access of the importer: https, the one host
 * `assets.renoda.app`, no redirect, size caps, streaming sha256 check, resume = rerun (equal objects are
 * skipped, different ones stop the run). Tests inject a loopback source (`loopbackForTests`).
 */
import { R2_HTTP_POLICY, LOCAL_HTTP_POLICY, httpRequest } from './public-http.js';
import { headObject, putVerified, type ConditionalMode } from './upload.js';
import type { ObjectStore } from './target.js';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';

export interface MirrorSource {
  get(key: string, maxBytes: number): Promise<{ status: number; body: Buffer | null }>;
}
/** GLB cap = importer file cap plus margin; images get a fixed cap. */
export const MIRROR_GLB_CAP = 64 * 1024 * 1024;
export const MIRROR_IMAGE_CAP = 32 * 1024 * 1024;

export function createHttpSource(options: {
  origin?: string;
  /** Test seam only: lets a loopback http server stand in for R2. Never set by the CLI. */
  loopbackForTests?: boolean;
}): MirrorSource {
  const origin = options.origin ?? 'https://assets.renoda.app';
  const policy = options.loopbackForTests ? LOCAL_HTTP_POLICY : R2_HTTP_POLICY;
  return {
    async get(key, maxBytes) {
      if (!/^products\/[A-Za-z0-9._/-]+$/.test(key) || key.includes('..'))
        throw new Error('mirror_key_invalid');
      const result = await httpRequest(`${origin.replace(/\/$/, '')}/${key}`, 'GET', policy, {
        maxBytes,
      });
      return { status: result.status, body: result.body };
    },
  };
}

export interface MirrorSummary {
  objects: number;
  downloaded: number;
  skipped: number;
}
export async function mirrorObjects(input: {
  store: ObjectStore;
  objects: readonly SeedObject[];
  source: MirrorSource;
  mode?: ConditionalMode;
}): Promise<MirrorSummary> {
  const { store, objects, source } = input;
  // Classify first: a different object is a stop, never an overwrite.
  const states = new Map<string, Awaited<ReturnType<typeof headObject>>>();
  for (const object of objects) states.set(object.key, await headObject(store, object));
  if ([...states.values()].includes('different')) throw new Error('object_exists_different');
  let downloaded = 0;
  for (const object of objects) {
    if (states.get(object.key) === 'equal') continue;
    const cap = object.contentType === 'model/gltf-binary' ? MIRROR_GLB_CAP : MIRROR_IMAGE_CAP;
    if (object.bytes > cap) throw new Error('mirror_object_too_large');
    const response = await source.get(object.key, cap);
    if (response.status !== 200 || !response.body)
      throw new Error(`mirror_http_status:${response.status}`);
    // putVerified re-hashes against the plan: a wrong length or sha256 never reaches the bucket.
    if (response.body.length !== object.bytes) throw new Error('mirror_hash_mismatch');
    try {
      await putVerified(store, object, response.body, input.mode ?? 'if-none-match');
    } catch (error) {
      throw new Error(
        (error as Error).message === 'upload_source_mismatch'
          ? 'mirror_hash_mismatch'
          : (error as Error).message,
        { cause: error },
      );
    }
    downloaded++;
  }
  return { objects: objects.length, downloaded, skipped: objects.length - downloaded };
}
