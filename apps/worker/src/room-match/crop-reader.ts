import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { MatcherConfig } from './config.js';

/** A crop is at most 200 KB (MATCH) or 1 MB (GEN); anything larger than 2 MB is not a crop of ours. */
export const CROP_READ_MAX_BYTES = 2 * 1024 * 1024;
/** `u/<user>/rooms/<room>/crops/<objectRef>/[gen/]<index>.jpg` (apps/api/src/capture/object-crops.ts). */
const KEY = /^u\/([0-9a-f-]{36})\/rooms\/([0-9a-f-]{36})\/crops\/[0-9a-f-]{36}\/(?:gen-)?\d\.jpg$/;

/** A crop the reader refuses by rule (key outside the room prefix, object too large): deterministic, never retried. */
export class CropRefusedError extends Error {}

export interface CropReader {
  /** The bytes of one crop of the run's room. Refuses a key outside that room's crop prefix and an object larger than the cap. */
  read(storageKey: string, scope: { userId: string; roomId: string }, signal?: AbortSignal): Promise<Buffer>;
}

/** Pure, so it can be tested without a bucket: is `key` a crop key of exactly this account and room? */
export function isCropKeyOf(key: string, scope: { userId: string; roomId: string }): boolean {
  const m = KEY.exec(key);
  return !!m && m[1] === scope.userId && m[2] === scope.roomId;
}

type Send = (command: GetObjectCommand, options?: { abortSignal?: AbortSignal }) => Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> }; ContentLength?: number }>;

export function makeCropReader(bucket: string, send: Send): CropReader {
  return {
    async read(storageKey, scope, signal) {
      if (!isCropKeyOf(storageKey, scope)) throw new CropRefusedError('crop key outside the room prefix');
      const res = await send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }), signal ? { abortSignal: signal } : undefined);
      if ((res.ContentLength ?? 0) > CROP_READ_MAX_BYTES) throw new CropRefusedError('crop object too large');
      const bytes = Buffer.from((await res.Body?.transformToByteArray()) ?? []);
      if (bytes.length > CROP_READ_MAX_BYTES) throw new CropRefusedError('crop object too large');
      return bytes;
    },
  };
}

/** `undefined` when the private bucket and the matcher's key are not configured: the matcher then runs SIZE passes only. */
export function createCropReader(config: MatcherConfig): CropReader | undefined {
  if (!config.S3_PRIVATE_BUCKET || !config.S3_MATCHER_ACCESS_KEY_ID || !config.S3_MATCHER_SECRET_ACCESS_KEY) return undefined;
  const client = new S3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: config.S3_MATCHER_ACCESS_KEY_ID, secretAccessKey: config.S3_MATCHER_SECRET_ACCESS_KEY },
  });
  return makeCropReader(config.S3_PRIVATE_BUCKET, (command, options) => client.send(command, options) as ReturnType<Send>);
}
