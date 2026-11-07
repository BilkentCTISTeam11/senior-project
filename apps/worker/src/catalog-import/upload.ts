/**
 * CV2-05b-3 `upload` (§2.12): immutable content objects into an S3-compatible bucket. HEAD-classify every
 * planned key first (`missing | equal | different`), refuse the whole run on any `different`, then
 * `PutObject` with `If-None-Match: *` and verify by HEAD. There is **no delete, no list, no policy/CORS
 * call and no bucket creation** in this module (a test asserts the request log). Objects are never
 * overwritten: a key that exists with other bytes is `object_exists_different`.
 */
import { createHash } from 'node:crypto';
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import type { ObjectStore } from './target.js';

export type ObjectState = 'missing' | 'equal' | 'different';
export type ConditionalMode = 'if-none-match' | 'head-then-put';
export const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const sha = (buffer: Uint8Array) => createHash('sha256').update(buffer).digest('hex');

interface AwsLikeError {
  name?: string;
  $metadata?: { httpStatusCode?: number };
}
const status = (error: unknown) => (error as AwsLikeError).$metadata?.httpStatusCode;

/** HEAD one key. 404 is `missing`; every other failure is an error (never guessed as missing). */
export async function headObject(
  store: ObjectStore,
  object: Pick<SeedObject, 'key' | 'sha256' | 'bytes' | 'contentType'>,
): Promise<ObjectState> {
  try {
    const head = await store.client.send(
      new HeadObjectCommand({ Bucket: store.bucket, Key: object.key }),
    );
    // Length, the sha256 metadata the writer sets, and the content type (an object put by another tool with the
    // right metadata but another type is not "equal").
    return head.ContentLength === object.bytes &&
      head.Metadata?.sha256 === object.sha256 &&
      head.ContentType === object.contentType
      ? 'equal'
      : 'different';
  } catch (error) {
    if (status(error) === 404) return 'missing';
    throw new Error('object_head_failed', { cause: error });
  }
}

export async function classifyObjects(
  store: ObjectStore,
  objects: readonly SeedObject[],
): Promise<Map<string, ObjectState>> {
  const result = new Map<string, ObjectState>();
  for (const object of objects) result.set(object.key, await headObject(store, object));
  return result;
}

/** Reads the verified bytes of a planned object (bundle member, derived file, or a mirror download). */
export type ObjectBytes = (object: SeedObject) => Promise<Buffer>;

/**
 * Puts one object (bytes re-hashed against the plan first) and HEAD-verifies it. Returns `uploaded` or
 * `equal` (another writer put identical bytes first). A different object at the key is never replaced.
 */
export async function putVerified(
  store: ObjectStore,
  object: SeedObject,
  bytes: Buffer,
  mode: ConditionalMode = 'if-none-match',
): Promise<'uploaded' | 'equal'> {
  if (bytes.length !== object.bytes || sha(bytes) !== object.sha256)
    throw new Error('upload_source_mismatch');
  if (mode === 'head-then-put') {
    // Documented fallback with a race window; selected explicitly after the store probe says so.
    const state = await headObject(store, object);
    if (state === 'equal') return 'equal';
    if (state === 'different') throw new Error('object_exists_different');
  }
  try {
    await store.client.send(
      new PutObjectCommand({
        Bucket: store.bucket,
        Key: object.key,
        Body: bytes,
        ContentLength: bytes.length,
        ContentType: object.contentType,
        CacheControl: CACHE_CONTROL,
        Metadata: { sha256: object.sha256 },
        ...(mode === 'if-none-match' ? { IfNoneMatch: '*' } : {}),
      }),
    );
  } catch (error) {
    if (status(error) === 412) {
      const state = await headObject(store, object);
      if (state === 'equal') return 'equal';
      throw new Error('object_exists_different', { cause: error });
    }
    if (status(error) === 501) throw new Error('conditional_put_unsupported', { cause: error });
    throw new Error('object_put_failed', { cause: error });
  }
  if ((await headObject(store, object)) !== 'equal') throw new Error('object_verify_failed');
  return 'uploaded';
}

export interface UploadSummary {
  objects: number;
  bytes: number;
  uploaded: number;
  equal: number;
}
/** One bounded pool for every parallel step (HEAD classify, PUT, HEAD verify): never more than 8 requests in flight (no request-rate bucket). */
export const UPLOAD_CONCURRENCY_CAP = 8;
async function pool<T>(items: readonly T[], concurrency: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  let failure: unknown = null;
  const worker = async () => {
    // Stop taking work after the first failure: the run must not keep going after it reported failure.
    for (let item = queue.shift(); item !== undefined && failure === null; item = queue.shift()) {
      try {
        await work(item);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.allSettled(
    Array.from({ length: Math.max(1, Math.min(concurrency, UPLOAD_CONCURRENCY_CAP)) }, worker),
  );
  if (failure !== null) throw failure;
}
/** HEAD-classify in parallel under the shared cap (the bulk path; the seed's `classifyObjects` stays sequential). */
export async function classifyObjectsParallel(
  store: ObjectStore,
  objects: readonly SeedObject[],
  concurrency = UPLOAD_CONCURRENCY_CAP,
): Promise<Map<string, ObjectState>> {
  const states = new Map<string, ObjectState>();
  await pool(objects, concurrency, async (object) => {
    states.set(object.key, await headObject(store, object));
  });
  return states;
}
export async function uploadObjects(
  store: ObjectStore,
  uploadPlan: readonly SeedObject[],
  bytesOf: ObjectBytes,
  options: {
    yes: boolean;
    concurrency?: number;
    mode?: ConditionalMode;
    /** CV2-05f3 (B11): parallel HEAD classify and verify under one cap of 8, and a per-key record of what happened (`UploadDetail`). */
    bulk?: boolean;
  },
): Promise<UploadSummary & { detail?: UploadDetail }> {
  if (!options.yes) throw new Error('mutation_ack_required');
  const started = Date.now();
  const states = options.bulk
    ? await classifyObjectsParallel(
        store,
        uploadPlan,
        options.concurrency ?? UPLOAD_CONCURRENCY_CAP,
      )
    : await classifyObjects(store, uploadPlan);
  // Refuse before the first write when any key holds other bytes.
  if ([...states.values()].includes('different')) throw new Error('object_exists_different');
  const todo = uploadPlan.filter((o) => states.get(o.key) === 'missing');
  let uploaded = 0;
  const outcomes = new Map<string, 'uploaded' | 'equal'>();
  await pool(
    todo,
    options.bulk ? (options.concurrency ?? UPLOAD_CONCURRENCY_CAP) : (options.concurrency ?? 4),
    async (object) => {
      const outcome = await putVerified(
        store,
        object,
        await bytesOf(object),
        options.mode ?? 'if-none-match',
      );
      outcomes.set(object.key, outcome);
      if (outcome === 'uploaded') uploaded++;
    },
  );
  // Final verification of the whole plan, not only of what this run wrote.
  if (options.bulk)
    await pool(uploadPlan, options.concurrency ?? UPLOAD_CONCURRENCY_CAP, async (object) => {
      if ((await headObject(store, object)) !== 'equal') throw new Error('object_verify_failed');
    });
  else
    for (const object of uploadPlan)
      if ((await headObject(store, object)) !== 'equal') throw new Error('object_verify_failed');
  const summary: UploadSummary = {
    objects: uploadPlan.length,
    bytes: uploadPlan.reduce((n, o) => n + o.bytes, 0),
    uploaded,
    equal: uploadPlan.length - uploaded,
  };
  if (!options.bulk) return summary;
  return {
    ...summary,
    detail: {
      durationMs: Date.now() - started,
      keys: uploadPlan.map((o) => ({
        key: o.key,
        bytes: o.bytes,
        state: outcomes.get(o.key) === 'uploaded' ? 'uploaded' : 'equal',
      })),
    },
  };
}
/** What `out/upload-KKK.json` records: every key of the chunk, whether this run wrote it, its bytes, and the duration. */
export interface UploadDetail {
  durationMs: number;
  keys: { key: string; bytes: number; state: 'uploaded' | 'equal' }[];
}

/**
 * Store probe (F20): does the endpoint enforce `If-None-Match: *`? Writes ONE fixed key (`_probe/if-none-match`) twice
 * with different bytes; a store that enforces the condition answers 412 to the second write (and to both on a rerun).
 * Leaves the key (no delete here); the fixed name means repeated probes never accumulate objects, which matters on
 * real R2 where the key becomes publicly readable behind the asset host (list it in the 05c report).
 */
export const PROBE_KEY = '_probe/if-none-match';
export async function probeConditionalPut(
  store: ObjectStore,
): Promise<{ enforced: boolean; firstStatus: number; secondStatus: number }> {
  const put = async (body: string) => {
    try {
      const out = await store.client.send(
        new PutObjectCommand({
          Bucket: store.bucket,
          Key: PROBE_KEY,
          Body: body,
          IfNoneMatch: '*',
        }),
      );
      return out.$metadata.httpStatusCode ?? 0;
    } catch (error) {
      return status(error) ?? 0;
    }
  };
  const firstStatus = await put('first');
  const secondStatus = await put(`second ${firstStatus}`);
  return {
    enforced: (firstStatus === 200 || firstStatus === 412) && secondStatus === 412,
    firstStatus,
    secondStatus,
  };
}
