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
import { randomBytes } from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';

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
    this.corsOrigins = config.assetCorsOrigins;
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
    // and the local store stay in sync with ASSET_CORS_ORIGINS (unset = CORS_ORIGINS, subdomains P3b).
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
    const bucket = process.env.S3_REVIEW_BUCKET;
    if (!bucket || bucket === this.bucket || !/^review\/scan-repair\/[A-Za-z0-9-]+\/(before|after)\/[a-f0-9]{64}-(front|back|left|right|top|bottom)\.png$/.test(key)) {
      throw new Error('Private review storage unavailable or invalid review key');
    }
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: Math.min(300, Math.max(1, expiresInSeconds)) });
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
