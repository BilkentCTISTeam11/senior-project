import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import {
  PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_RENDER_MAX_BYTES, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, parsePhotoModelAgentKey, parsePhotoModelKey,
  type PhotoModelSculptOutputFile,
} from '@keyif/jobs/photo-model';
import { config } from './config.js';

export const s3 = new S3Client({
  endpoint: config.S3_ENDPOINT,
  region: config.S3_REGION,
  forcePathStyle: config.S3_FORCE_PATH_STYLE,
  credentials: { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY },
});

export async function getObject(key: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }), signal ? { abortSignal: signal } : undefined);
  const bytes = await res.Body!.transformToByteArray();
  return Buffer.from(bytes);
}

export async function putObject(key: string, body: Buffer | Uint8Array, contentType: string, cacheControl = 'public, max-age=31536000, immutable', signal?: AbortSignal): Promise<string> {
  await s3.send(
    new PutObjectCommand({
      Bucket: config.S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: cacheControl,
    }),
    signal ? { abortSignal: signal } : undefined,
  );
  return publicUrl(key);
}

export const publicUrl = (key: string): string => `${config.ASSET_PUBLIC_URL.replace(/\/$/, '')}/${key}`;

/**
 * Private bucket for review previews, read at call time; undefined when it is not configured or names the public asset bucket
 * (previews then fail closed), the same rule as the API's `reviewBucket`.
 */
export const reviewBucket = (): string | undefined => {
  const bucket = process.env.S3_REVIEW_BUCKET?.trim();
  return bucket && bucket !== config.S3_BUCKET ? bucket : undefined;
};

/** Review bytes never enter the public asset bucket or ASSET_PUBLIC_URL route.
 * Provision this bucket privately out-of-band; missing configuration fails closed.
 */
export async function putReviewObject(key: string, body: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
  const bucket = reviewBucket();
  if (!bucket || bucket === config.S3_BUCKET || !/^review\/scan-repair\/[a-zA-Z0-9-]+\/(before|after)\/[a-f0-9]{64}-(front|back|left|right|top|bottom)\.png$/.test(key)) {
    throw new Error('Private review storage is not configured or key is invalid');
  }
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body,
    ContentType: contentType, CacheControl: 'private, max-age=31536000, immutable' }), signal ? { abortSignal: signal } : undefined);
}

/**
 * OC-11 slice 2a: a refinement run's candidates in the private review bucket, named by their own sha256: the model
 * (`review/refine/<child id>/<sha256>.glb`) and its six 512 px views (`…/<sha256>-<view>.png`, the sha256 of the PNG).
 */
export const REFINE_OBJECT_KEY = /^review\/refine\/[a-zA-Z0-9-]+\/[a-f0-9]{64}(\.glb|-(front|back|left|right|top|bottom)\.png)$/;
/** The largest candidate model the worker reads back (the asset budget's own file cap is lower). */
export const REFINE_MODEL_MAX_BYTES = 60 * 1024 * 1024;

function refineBucket(key: string): string {
  const bucket = reviewBucket();
  if (!bucket || bucket === config.S3_BUCKET || !REFINE_OBJECT_KEY.test(key)) throw new Error('Private review storage is not configured or key is invalid');
  return bucket;
}

/** Writes one refinement candidate file; the key must name the sha256 of these bytes (checked by the caller's key builder). */
export async function putRefineObject(key: string, body: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: refineBucket(key), Key: key, Body: body,
    ContentType: contentType, CacheControl: 'private, max-age=31536000, immutable' }), signal ? { abortSignal: signal } : undefined);
}

/** Reads one refinement candidate model back, capped; MISSING when the object is gone. */
export async function getRefineObject(key: string, signal?: AbortSignal): Promise<GuardedObject> {
  return readCapped(refineBucket(key), key, REFINE_MODEL_MAX_BYTES, signal);
}

/**
 * S3's answer for a key that holds nothing (R2 and MinIO say the same). By its code only: a 404 can also be
 * `NoSuchBucket` (a wrong bucket setting), which is a fault of ours and must be thrown, never read as "no such file".
 */
const isMissingObject = (error: unknown): boolean => {
  const e = error as { name?: unknown; Code?: unknown } | null;
  return !!e && typeof e === 'object' && (e.name === 'NoSuchKey' || e.Code === 'NoSuchKey');
};

/**
 * The body of an answer, read chunk by chunk: over `maxBytes` the stream is closed and nothing more is downloaded
 * (the header's length is not trusted alone), and an abort during the read closes it too and throws the signal's reason.
 */
async function readBodyCapped(body: unknown, maxBytes: number, signal?: AbortSignal): Promise<Buffer | 'TOO_LARGE'> {
  const stream = body as (AsyncIterable<Uint8Array> & { destroy?: (error?: Error) => void }) | { transformToByteArray(): Promise<Uint8Array> };
  if (!(Symbol.asyncIterator in (stream as object))) {
    // Not a Node stream (another runtime's body, a test's): the SDK's own reader, then the same cap.
    const bytes = Buffer.from(await (stream as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
    signal?.throwIfAborted();
    return bytes.length > maxBytes ? 'TOO_LARGE' : bytes;
  }
  const readable = stream as AsyncIterable<Uint8Array> & { destroy?: (error?: Error) => void };
  const onAbort = (): void => { readable.destroy?.(); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of readable) {
      signal?.throwIfAborted();
      total += chunk.length;
      if (total > maxBytes) {
        readable.destroy?.();
        return 'TOO_LARGE';
      }
      chunks.push(chunk);
    }
    signal?.throwIfAborted();
    return Buffer.concat(chunks, total);
  } catch (error) {
    // A stream we closed on abort ends with its own error: the caller is told its stop, not that.
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** What a guarded read gives: the bytes, or why there are none. Any other fault is thrown (the job is tried again). */
export type GuardedObject = Buffer | 'MISSING' | 'TOO_LARGE';

async function readCapped(bucket: string, key: string, maxBytes: number, signal?: AbortSignal): Promise<GuardedObject> {
  let res;
  try {
    res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), signal ? { abortSignal: signal } : undefined);
  } catch (error) {
    if (isMissingObject(error)) return 'MISSING';
    throw error;
  }
  if (typeof res.ContentLength === 'number' && res.ContentLength > maxBytes) {
    // Not read: close the stream instead of downloading what will be refused.
    (res.Body as { destroy?: () => void } | undefined)?.destroy?.();
    return 'TOO_LARGE';
  }
  return readBodyCapped(res.Body, maxBytes, signal);
}

/** A raw upload from the asset bucket, capped (OC-10a part 3c: the scan a photo-model run measures). */
export const getObjectCapped = (key: string, maxBytes: number, signal?: AbortSignal): Promise<GuardedObject> =>
  readCapped(config.S3_BUCKET, key, maxBytes, signal);

function photoModelBucket(): string {
  const bucket = reviewBucket();
  if (!bucket || bucket === config.S3_BUCKET) throw new Error('Private review storage is not configured');
  return bucket;
}

/**
 * OC-10a D8: the one photo-model object the worker reads, a version's `build.glb` (written by the API). Any other key,
 * a render or a normalised model included, is refused: the worker reads no file of a run but its own input.
 */
export async function getPhotoModelBuild(key: string, maxBytes: number, signal?: AbortSignal): Promise<GuardedObject> {
  if (parsePhotoModelKey(key)?.kind !== 'build') throw new Error('Photo-model read refused: not a build key');
  return readCapped(photoModelBucket(), key, maxBytes, signal);
}

/**
 * OC-10a D8: the worker's two kinds of photo-model objects, the normalised GLB and a render. The key must be one of
 * those two forms, carry the sha256 of exactly these bytes (so a redelivery writes the same object under the same
 * name and nothing is ever overwritten with other content) and stay within the kind's cap.
 */
export async function putPhotoModelObject(key: string, body: Buffer, signal?: AbortSignal): Promise<void> {
  const parsed = parsePhotoModelKey(key);
  if (!parsed || parsed.kind === 'build') throw new Error('Photo-model write refused: not a worker key');
  if (parsed.sha256 !== createHash('sha256').update(body).digest('hex')) throw new Error('Photo-model write refused: the key does not name these bytes');
  const cap = parsed.kind === 'glb' ? PHOTO_MODEL_GLB_MAX_BYTES : PHOTO_MODEL_RENDER_MAX_BYTES;
  if (body.length < 1 || body.length > cap) throw new Error('Photo-model write refused: size');
  await s3.send(new PutObjectCommand({ Bucket: photoModelBucket(), Key: key, Body: body,
    ContentType: parsed.kind === 'glb' ? 'model/gltf-binary' : 'image/png', CacheControl: 'private, no-store' }), signal ? { abortSignal: signal } : undefined);
}

/**
 * OC-17 part B1: the one object a build job reads, the source of its build (`b<k>/source.py` or `b<k>/script.forma`,
 * written by the API). Any other key is refused, a transcript and another try's output included.
 */
export async function getSculptSource(key: string, signal?: AbortSignal): Promise<GuardedObject> {
  const parsed = parsePhotoModelAgentKey(key);
  if (parsed?.kind !== 'sculpt-source') throw new Error('Sculpt read refused: not a build source key');
  return readCapped(photoModelBucket(), key, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[parsed.file], signal);
}

const SCULPT_OUTPUT_TYPES: Readonly<Record<PhotoModelSculptOutputFile, string>> = {
  'script.forma': 'text/plain; charset=utf-8', 'out.glb': 'model/gltf-binary', 'front.png': 'image/png', 'left.png': 'image/png', 'iso.png': 'image/png',
  'report.json': 'application/json',
};

/**
 * OC-17 part B1: one file of a build job's own directory (`b<k>/w<wait>-<try>/…`), within its name's cap. The key must
 * be that form: the job cannot write a source, a transcript, a version's file or anything outside the run's prefix.
 */
export async function putSculptOutput(key: string, body: Buffer, signal?: AbortSignal): Promise<void> {
  const parsed = parsePhotoModelAgentKey(key);
  if (parsed?.kind !== 'sculpt-output') throw new Error('Sculpt write refused: not a build output key');
  if (body.length < 1 || body.length > PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[parsed.file]) throw new Error('Sculpt write refused: size');
  await s3.send(new PutObjectCommand({ Bucket: photoModelBucket(), Key: key, Body: body, ContentType: SCULPT_OUTPUT_TYPES[parsed.file], CacheControl: 'private, no-store' }),
    signal ? { abortSignal: signal } : undefined);
}
