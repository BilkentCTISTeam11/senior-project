import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_RENDER_MAX_BYTES, parsePhotoModelKey } from '@keyif/jobs/photo-model';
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

/** Private bucket for review previews, read at call time; undefined when not configured (previews then fail closed). */
export const reviewBucket = (): string | undefined => process.env.S3_REVIEW_BUCKET || undefined;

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

/** S3's answer for a key that holds nothing (R2 and MinIO say the same). */
const isMissingObject = (error: unknown): boolean => {
  const e = error as { name?: unknown; Code?: unknown; $metadata?: { httpStatusCode?: unknown } } | null;
  return !!e && typeof e === 'object' && (e.name === 'NoSuchKey' || e.Code === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404);
};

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
  const bytes = Buffer.from(await res.Body!.transformToByteArray());
  return bytes.length > maxBytes ? 'TOO_LARGE' : bytes;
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
