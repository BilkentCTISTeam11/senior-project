import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { type PrivateS3Options } from '../config/private-storage.config';

/** Provider token of the private bucket settings (null = off); StorageModule fills it from AppConfigService.privateS3. */
export const PRIVATE_S3_OPTIONS = Symbol('PRIVATE_S3_OPTIONS');

/** The longest presigned read the private store hands out (M9-1a §5: five minutes). */
export const PRIVATE_PRESIGN_MAX_SECONDS = 300;

export class PrivateStorageDisabledError extends Error {
  constructor() {
    super('The private store is off (S3_PRIVATE_BUCKET is not set).');
    this.name = 'PrivateStorageDisabledError';
  }
}

/** A conditional put (`ifNoneMatch`) found an object under the key already; nothing was written. */
export class PrivateObjectExistsError extends Error {
  constructor(readonly key: string) {
    super(`a private object already exists at ${key}`);
    this.name = 'PrivateObjectExistsError';
  }
}

export interface PrivateObjectHead {
  bytes: number;
  contentType: string | undefined;
  /** User metadata, lower-case keys (S3 returns them that way). */
  metadata: Record<string, string>;
}

const isMissing = (error: unknown): boolean => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.$metadata?.httpStatusCode === 404 || ['NotFound', 'NoSuchBucket', 'NoSuchKey'].includes(e.name ?? '');
};

/** Relative keys only: no leading slash, no empty, `.` or `..` segment. */
function assertKey(key: string): void {
  if (!key || key.length > 1024 || key.startsWith('/') || key.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`invalid private object key: ${JSON.stringify(key)}`);
  }
}

/**
 * M9-1a §4: the private bucket (detector models; M9-1b adds user crops and generated GLBs). Unlike StorageService it has no
 * public-URL method, writes no public cache header, never applies CORS or a bucket policy, and hands objects
 * out only through short presigned links. It creates its bucket only outside production; in production the owner provisions it (no custom domain,
 * r2.dev off, its own Object Read & Write token). When `S3_PRIVATE_BUCKET` is unset it is disabled: `enabled` is false and
 * every operation throws PrivateStorageDisabledError, so callers check `enabled` first.
 */
@Injectable()
export class PrivateStorageService implements OnModuleInit {
  private readonly log = new Logger(PrivateStorageService.name);
  private readonly client: S3Client | null;
  readonly bucket: string | null;
  private readonly production: boolean;

  constructor(@Inject(PRIVATE_S3_OPTIONS) options: PrivateS3Options | null) {
    this.bucket = options?.bucket ?? null;
    this.production = options?.production ?? false;
    this.client = options
      ? new S3Client({
          endpoint: options.endpoint,
          region: options.region,
          forcePathStyle: options.forcePathStyle,
          credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
        })
      : null;
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      this.log.log('private storage off (S3_PRIVATE_BUCKET is not set)');
      return;
    }
    // Production: no bucket-level call at boot. A bucket-scoped Object Read & Write token may not be allowed HeadBucket, and
    // the owner provisions the bucket; object reads and writes prove access when they happen.
    if (this.production) {
      this.log.log(`private storage on (bucket ${this.bucket})`);
      return;
    }
    try {
      await this.ensureBucket();
    } catch (err) {
      this.log.warn({ err }, `private bucket ${this.bucket} not reachable; private reads and writes fail until it is`);
    }
  }

  /** HeadBucket; outside production a missing bucket is created. Never a CORS rule or a policy: the bucket stays closed. */
  async ensureBucket(): Promise<void> {
    const { client, bucket } = this.target();
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (this.production || !isMissing(error)) throw error;
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      this.log.log(`created private bucket ${bucket}`);
    }
  }

  /**
   * Stores an object and returns its key (never a URL). `private, no-store`: no shared cache may keep it. With `ifNoneMatch`
   * the write is conditional (`If-None-Match: *`): an existing object is left alone and PrivateObjectExistsError is thrown.
   */
  async put(
    key: string,
    body: Buffer | Uint8Array,
    contentType: string,
    options: { metadata?: Record<string, string>; ifNoneMatch?: boolean } = {},
  ): Promise<string> {
    assertKey(key);
    const { client, bucket } = this.target();
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'private, no-store',
          Metadata: options.metadata,
          ...(options.ifNoneMatch ? { IfNoneMatch: '*' } : {}),
        }),
      );
    } catch (error) {
      const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      // 412: the object exists. 409 ConditionalRequestConflict: a concurrent conditional write to the same key is in flight
      // (fix review 7); the caller re-reads the object either way.
      const status = e.$metadata?.httpStatusCode;
      if (options.ifNoneMatch && (status === 412 || status === 409 || e.name === 'PreconditionFailed' || e.name === 'ConditionalRequestConflict')) {
        throw new PrivateObjectExistsError(key);
      }
      throw error;
    }
    return key;
  }

  /**
   * A presigned GET valid for at most PRIVATE_PRESIGN_MAX_SECONDS from `signingDate` (default now). SigV4 dates have whole
   * seconds, so a caller that reports the expiry passes a date rounded down to the second and adds the ttl to it.
   */
  async presignGet(key: string, expiresInSeconds: number = PRIVATE_PRESIGN_MAX_SECONDS, signingDate?: Date): Promise<string> {
    assertKey(key);
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > PRIVATE_PRESIGN_MAX_SECONDS) {
      throw new RangeError(`presign ttl must be 1-${PRIVATE_PRESIGN_MAX_SECONDS} s`);
    }
    const { client, bucket } = this.target();
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: expiresInSeconds, signingDate });
  }

  /** The object's size, type and metadata, or null when it does not exist. Other errors are thrown. */
  async head(key: string): Promise<PrivateObjectHead | null> {
    assertKey(key);
    const { client, bucket } = this.target();
    try {
      const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return { bytes: res.ContentLength ?? 0, contentType: res.ContentType, metadata: res.Metadata ?? {} };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** GENEL-04: a whole object of at most `maxBytes`, or null when it does not exist (the move compares a copy with its original). */
  async read(key: string, maxBytes: number): Promise<Buffer | null> {
    assertKey(key);
    const { client, bucket } = this.target();
    try {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if ((res.ContentLength ?? 0) > maxBytes) throw new Error(`private object larger than ${maxBytes} bytes`);
      return Buffer.from(await res.Body!.transformToByteArray());
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** Deletes an object; errors are thrown (unlike StorageService.delete), a missing object is not one. */
  async delete(key: string): Promise<void> {
    assertKey(key);
    const { client, bucket } = this.target();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  /**
   * Every key under `prefix` (all pages). The prefix must end in `/` so it cannot match a sibling. Without `max` the listing is
   * complete; with `max` it throws when more keys exist (a silent cut-off would make a purge look finished).
   */
  async list(prefix: string, max?: number): Promise<string[]> {
    assertKey(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
    if (!prefix.endsWith('/')) throw new Error(`invalid private prefix (must end in "/"): ${JSON.stringify(prefix)}`);
    const { client, bucket } = this.target();
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
      for (const item of res.Contents ?? []) if (item.Key) keys.push(item.Key);
      if (max !== undefined && keys.length > max) throw new Error(`more than ${max} objects under ${prefix}`);
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  private target(): { client: S3Client; bucket: string } {
    if (!this.client || !this.bucket) throw new PrivateStorageDisabledError();
    return { client: this.client, bucket: this.bucket };
  }
}
