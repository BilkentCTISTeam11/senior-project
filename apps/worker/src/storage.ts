import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
