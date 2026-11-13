import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';
import { isReviewObjectKey, reviewBucket, reviewKeySha256 } from './review-keys';

/** OC-08: a review render is a 256 px PNG of a few dozen kB; anything above this is not one. */
export const REVIEW_OBJECT_MAX_BYTES = 512 * 1024;
/** OC-08: the whole read of one review render, body included. */
export const REVIEW_READ_TIMEOUT_MS = 10_000;

export type ReviewObjectErrorCode =
  | 'REVIEW_STORAGE_UNAVAILABLE' | 'REVIEW_KEY_INVALID' | 'REVIEW_OBJECT_TOO_LARGE' | 'REVIEW_OBJECT_TIMEOUT'
  | 'REVIEW_OBJECT_UNREADABLE' | 'REVIEW_OBJECT_MISMATCH' | 'REVIEW_OBJECT_NOT_PNG';

/** Names no bucket, key or SDK detail. */
export class ReviewObjectError extends Error {
  constructor(readonly code: ReviewObjectErrorCode) {
    // The presign's historical message, kept for its callers and tests.
    super(code === 'REVIEW_STORAGE_UNAVAILABLE' || code === 'REVIEW_KEY_INVALID' ? `Private review storage unavailable or invalid review key (${code})` : code);
    this.name = 'ReviewObjectError';
  }
}

export interface ReviewObject {
  data: Buffer;
  /** From the PNG header (IHDR), not from decoding the image. */
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Width and height from a PNG's first chunk, which must be IHDR; null when the bytes are not a PNG. */
export function pngSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 24 || !data.subarray(0, 8).equals(PNG_SIGNATURE) || data.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * S3-compatible object storage (Cloudflare R2 in production, RustFS locally).
 * Keys are namespaced per resource: products/<productId>/images/<id>.jpg, products/<productId>/assets/<id>.glb …
 * NFR-SEC-04: files are stored outside the executable path and validated by content before upload.
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly log = new Logger(StorageService.name);
  readonly client: S3Client;
  readonly bucket: string;
  private readonly publicUrl: string;
  private readonly corsOrigins: string[];

  constructor(config: AppConfigService) {
    const s3 = config.s3;
    this.corsOrigins = config.corsOrigins;
    this.bucket = s3.bucket;
    this.publicUrl = s3.publicUrl.replace(/\/$/, '');
    this.client = new S3Client({
      endpoint: s3.endpoint,
      region: s3.region,
      forcePathStyle: s3.forcePathStyle,
      credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.log.log(`created bucket ${this.bucket}`);
      } catch (err) {
        this.log.warn({ err }, `bucket ${this.bucket} not reachable; uploads will fail until storage is up`);
        return;
      }
    }
    // The editor fetches GLBs with XHR (three.js loaders), which needs CORS on the bucket —
    // <img> tags do not, which is why photos work without it. Applied on every boot so R2
    // and the local store stay in sync with CORS_ORIGINS.
    try {
      await this.client.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: this.corsOrigins,
                AllowedMethods: ['GET', 'HEAD'],
                AllowedHeaders: ['*'],
                ExposeHeaders: ['ETag', 'Content-Length'],
                MaxAgeSeconds: 86400,
              },
            ],
          },
        }),
      );
    } catch (err) {
      this.log.warn({ err }, 'could not apply bucket CORS; 3D assets may fail to load in the browser');
    }
  }

  publicUrlFor(key: string): string {
    return `${this.publicUrl}/${key}`;
  }

  newKey(prefix: string, ext: string): string {
    return `${prefix}/${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${ext.replace(/^\./, '')}`;
  }

  async put(key: string, body: Buffer | Uint8Array, contentType: string, cacheControl = 'public, max-age=31536000, immutable'): Promise<string> {
    assertNotEvidenceKey(key);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl }),
    );
    return this.publicUrlFor(key);
  }

  /** A18 "Sistem durumu": whether the bucket answers. */
  async ping(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })).catch((err) => {
      this.log.warn({ err, key }, 'delete failed');
    });
  }

  /** M9-3W: like `delete` but a failure is thrown, so a purge can tell "gone" from "still there" (a missing object is not a failure). */
  async deleteStrict(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** M9-3W: every key under `prefix` (all pages). The prefix must end in `/` so it cannot match a sibling. */
  async listKeys(prefix: string): Promise<string[]> {
    if (!prefix.endsWith('/') || prefix.startsWith('/') || prefix.includes('..')) throw new Error(`invalid prefix: ${JSON.stringify(prefix)}`);
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const item of res.Contents ?? []) if (item.Key) keys.push(item.Key);
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  /** Short-lived link to a private object (e.g. an appeal document); the bucket itself stays closed. */
  async presignGet(key: string, expiresInSeconds = 300): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: expiresInSeconds,
    });
  }

  /** Review PNGs require a separately provisioned private bucket, never the public asset route. */
  async presignReviewGet(key: string, expiresInSeconds = 300): Promise<string> {
    const bucket = this.reviewTarget(key);
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: Math.min(300, Math.max(1, expiresInSeconds)) });
  }

  /** OC-08: whether the private review bucket is set (and is not this public bucket). Without it no scan has renders to judge. */
  get reviewStorageConfigured(): boolean {
    return reviewBucket(this.bucket) !== null;
  }

  /**
   * OC-08: one review render, read for the API's own judge call; never sent to a client. Only a key of the review layout
   * (`review-keys.ts`, the check the presign uses) in the private review bucket, whose name carries `sha256`. The whole read,
   * body included, is bounded by `timeoutMs`; more than 512 kB (declared or streamed) is refused; the bytes must hash to
   * `sha256` and start with a PNG header, whose width and height are returned without decoding the image.
   */
  async getReviewObject(key: string, sha256: string, timeoutMs = REVIEW_READ_TIMEOUT_MS): Promise<ReviewObject> {
    const bucket = this.reviewTarget(key);
    if (reviewKeySha256(key) !== sha256) throw new ReviewObjectError('REVIEW_KEY_INVALID');
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new ReviewObjectError('REVIEW_OBJECT_TIMEOUT'));
      }, timeoutMs);
    });
    const read = (async () => {
      const response = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: abort.signal });
      if (typeof response.ContentLength === 'number' && response.ContentLength > REVIEW_OBJECT_MAX_BYTES) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
      const body = response.Body as AsyncIterable<Uint8Array> | undefined;
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > REVIEW_OBJECT_MAX_BYTES) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, size);
    })();
    // The read keeps running after the deadline has won only until the abort reaches it; its late failure is not unhandled.
    read.catch(() => undefined);
    let data: Buffer;
    try {
      data = await Promise.race([read, deadline]);
    } catch (error) {
      if (error instanceof ReviewObjectError) throw error;
      // Never surface an SDK error: its message can name the bucket and the key.
      throw new ReviewObjectError(abort.signal.aborted ? 'REVIEW_OBJECT_TIMEOUT' : 'REVIEW_OBJECT_UNREADABLE');
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    if (createHash('sha256').update(data).digest('hex') !== sha256) throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH');
    const size = pngSize(data);
    if (!size) throw new ReviewObjectError('REVIEW_OBJECT_NOT_PNG');
    return { data, ...size };
  }

  /** The private review bucket for a valid review key; throws otherwise (the presign's message, unchanged). */
  private reviewTarget(key: string): string {
    const bucket = reviewBucket(this.bucket);
    if (!bucket || !isReviewObjectKey(key)) throw new ReviewObjectError(!bucket ? 'REVIEW_STORAGE_UNAVAILABLE' : 'REVIEW_KEY_INVALID');
    return bucket;
  }

  /** Presigned PUT for large uploads (3D assets) so bytes never transit the API process. */
  async presignPut(key: string, contentType: string, expiresInSeconds = 900): Promise<string> {
    assertNotEvidenceKey(key);
    return getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
      { expiresIn: expiresInSeconds },
    );
  }
}

/** OC-05: capture evidence lives only in its own private bucket (`EvidenceStorage`); this public bucket never takes that prefix. */
function assertNotEvidenceKey(key: string): void {
  if (key === 'evidence' || key.startsWith('evidence/')) throw new Error('The evidence prefix is not writable in the asset bucket');
}
