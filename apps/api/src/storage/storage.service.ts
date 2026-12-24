import {
  CopyObjectCommand,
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
import {
  parsePhotoModelAgentKey, parsePhotoModelKey, PHOTO_MODEL_BUILD_MAX_BYTES, PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_RENDER_MAX_BYTES, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES,
  photoModelBuildKey, photoModelRunPrefix, type PhotoModelAgentKey,
} from '@keyif/jobs/photo-model';
import { isReviewObjectKey, reviewBucket, reviewKeySha256 } from './review-keys';

/** OC-08: a review render is a 256 px PNG of a few dozen kB; anything above this is not one. */
export const REVIEW_OBJECT_MAX_BYTES = 512 * 1024;
/** OC-08: the whole read of one review render, body included. */
export const REVIEW_READ_TIMEOUT_MS = 10_000;

export type ReviewObjectErrorCode =
  | 'REVIEW_STORAGE_UNAVAILABLE' | 'REVIEW_KEY_INVALID' | 'REVIEW_OBJECT_TOO_LARGE' | 'REVIEW_OBJECT_TIMEOUT'
  | 'REVIEW_OBJECT_UNREADABLE' | 'REVIEW_OBJECT_MISMATCH' | 'REVIEW_OBJECT_NOT_PNG' | 'REVIEW_OBJECT_NOT_GLB'
  /** OC-10a part 7 review: storage answered that there is no such object (not a fault of storage: the answer is 404, not 503). */
  | 'REVIEW_OBJECT_MISSING';

/** Whether an SDK error says "no such object" (S3's NoSuchKey, or a plain 404). Read from the error's name and status only. */
function isMissingObject(error: unknown): boolean {
  const e = error as { name?: unknown; Code?: unknown; $metadata?: { httpStatusCode?: unknown } } | null;
  return e?.name === 'NoSuchKey' || e?.Code === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

/** OC-10a part 7: the whole read of one file of a photo-model run (a render of up to 1.5 MiB, a GLB of up to 6 MiB), body included. */
export const PHOTO_MODEL_READ_TIMEOUT_MS = 20_000;
/** OC-10a part 7: one write of a version's `build.glb`, and one listing or delete call of the purge. */
export const PHOTO_MODEL_WRITE_TIMEOUT_MS = 60_000;

/** A file of a photo-model run as the API hands it on: a render (PNG) or the normalised model (binary glTF). */
export interface PhotoModelObject {
  data: Buffer;
  contentType: 'image/png' | 'model/gltf-binary';
}

/** OC-17: the most a transcript object may weigh (the request it becomes is capped at 2 MiB of JSON by `AiClient.converse`). */
export const PHOTO_MODEL_TRANSCRIPT_MAX_BYTES = 4 * 1024 * 1024;
/** OC-17: the byte cap of one object of a DETAILED round, by what its key says it is. */
export function photoModelAgentObjectMaxBytes(key: PhotoModelAgentKey): number {
  if (key.kind === 'transcript' || key.kind === 'check-transcript') return PHOTO_MODEL_TRANSCRIPT_MAX_BYTES;
  return PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[key.file];
}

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
/** OC-30: the largest runtime map of a library material (a 1024 px JPEG colour map is under 0.5 MiB). */
const LIBRARY_MAP_MAX_BYTES = 2 * 1_048_576;
/** PRO-V1-8: a picture in a project's presentation folder (`presentationPrefix`): `presentations/<user tag>/<project tag>/<folder>/<name>.webp`. */
const PRESENTATION_PICTURE_KEY = /^(presentations\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]{22}\/)[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.webp$/;
export const PRESENTATION_COPY_TIMEOUT_MS = 10_000;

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

  /**
   * PRO-V1-8: copies one picture of a project to another place in the same project's presentation folder, inside the public asset bucket, and
   * returns its public URL. Both keys must be files of one and the same `presentations/<user tag>/<project tag>/`; anything else is refused
   * before a request is made. The copy gets its own content type and cache control. Throws when storage fails or `timeoutMs` is over.
   */
  async copyPresentationObject(source: string, destination: string, contentType: string, cacheControl: string, timeoutMs = PRESENTATION_COPY_TIMEOUT_MS): Promise<string> {
    const project = PRESENTATION_PICTURE_KEY.exec(source)?.[1];
    if (!project || PRESENTATION_PICTURE_KEY.exec(destination)?.[1] !== project || source === destination) throw new Error('invalid presentation key');
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket, CopySource: `${this.bucket}/${source}`, Key: destination, MetadataDirective: 'REPLACE', ContentType: contentType, CacheControl: cacheControl,
      }),
      { abortSignal: AbortSignal.timeout(timeoutMs) },
    );
    return this.publicUrlFor(destination);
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

  /** GENEL-04: one small object of this bucket, or null when there is none. Bounded in size and time; errors name no key. */
  async readObject(key: string, maxBytes: number, timeoutMs = PHOTO_MODEL_READ_TIMEOUT_MS): Promise<Buffer | null> {
    try {
      return await this.readBounded(this.bucket, key, maxBytes, timeoutMs);
    } catch (error) {
      if (error instanceof ReviewObjectError && error.code === 'REVIEW_OBJECT_MISSING') return null;
      throw error;
    }
  }

  /** Short-lived link to an object of this bucket. This bucket is public on live: private files belong in PrivateStorageService. */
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

  // ------------------------------------------------------------------------------------- OC-10a part 7: photo-model files

  /**
   * OC-10a D8: a version's unnormalised GLB, the render job's input, written by the API into the private review bucket at
   * `photoModelBuildKey(runId, n)` (the key is made here from the run and the version, never taken from a caller). Refused:
   * no review bucket, bytes that are not a binary glTF, more than the worker would read (`PHOTO_MODEL_BUILD_MAX_BYTES`).
   * Never cached by anyone: the object holds photo pixels.
   */
  async putPhotoModelBuild(runId: string, n: number, glb: Uint8Array, timeoutMs = PHOTO_MODEL_WRITE_TIMEOUT_MS): Promise<void> {
    const bucket = reviewBucket(this.bucket);
    if (!bucket) throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE');
    const key = photoModelBuildKey(runId, n);
    if (glb.byteLength < 12 || Buffer.from(glb.buffer, glb.byteOffset, 4).toString('latin1') !== 'glTF') throw new ReviewObjectError('REVIEW_OBJECT_NOT_GLB');
    if (glb.byteLength > PHOTO_MODEL_BUILD_MAX_BYTES) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: glb, ContentType: 'model/gltf-binary', CacheControl: 'private, no-store' }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
    } catch {
      // Never surface an SDK error: its message can name the bucket and the key.
      throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
    }
  }

  /**
   * OC-10a D8: one stored file of a version for a proxied, authorised read: a render (`…/<sha256>-<view>.png`) or the
   * normalised model (`…/model-<sha256>.glb`). The key must be exactly one of those two forms (the shared validator,
   * `parsePhotoModelKey`) AND belong to `owner`, the run and version the caller has authorised: a key of another run, the
   * `build.glb`, or anything else is REVIEW_KEY_INVALID before any request is made. Bounded in time and size (1.5 MiB for a
   * render, 6 MiB for a model, declared or streamed); the bytes must hash to the sha256 in the key and start as a PNG or a
   * binary glTF. Never presigned: the caller sends the bytes itself, `private, no-store`.
   */
  async getPhotoModelObject(key: string, owner: { runId: string; n: number }, timeoutMs = PHOTO_MODEL_READ_TIMEOUT_MS): Promise<PhotoModelObject> {
    const bucket = reviewBucket(this.bucket);
    if (!bucket) throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE');
    const parsed = parsePhotoModelKey(key);
    if (!parsed || parsed.kind === 'build' || parsed.runId !== owner.runId || parsed.n !== owner.n) throw new ReviewObjectError('REVIEW_KEY_INVALID');
    const data = await this.readBounded(bucket, key, parsed.kind === 'render' ? PHOTO_MODEL_RENDER_MAX_BYTES : PHOTO_MODEL_GLB_MAX_BYTES, timeoutMs);
    if (createHash('sha256').update(data).digest('hex') !== parsed.sha256) throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH');
    if (parsed.kind === 'render') {
      if (!pngSize(data)) throw new ReviewObjectError('REVIEW_OBJECT_NOT_PNG');
      return { data, contentType: 'image/png' };
    }
    if (data.length < 12 || data.toString('latin1', 0, 4) !== 'glTF') throw new ReviewObjectError('REVIEW_OBJECT_NOT_GLB');
    return { data, contentType: 'model/gltf-binary' };
  }

  /**
   * OC-30 step 2: one runtime map of the material library (`matlib/<release>/<sha256>.<jpg|png>`), read whole and bounded; the
   * bytes must hash to the sha256 in the key. Any other key is refused before a request is made.
   */
  async getLibraryMap(key: string, timeoutMs = PHOTO_MODEL_READ_TIMEOUT_MS): Promise<Buffer> {
    const sha256 = /^matlib\/[a-z0-9][a-z0-9.-]{0,31}\/([0-9a-f]{64})\.(?:jpg|png)$/.exec(key)?.[1];
    if (!sha256) throw new ReviewObjectError('REVIEW_KEY_INVALID');
    const data = await this.readBounded(this.bucket, key, LIBRARY_MAP_MAX_BYTES, timeoutMs);
    if (createHash('sha256').update(data).digest('hex') !== sha256) throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH');
    return data;
  }

  // ------------------------------------------------------------------------- OC-17: a DETAILED round's files (spec §3)

  /**
   * OC-17: one object the API writes for a DETAILED round, in the private review bucket: a transcript (JSON), a build's
   * source (`b<k>/source.py` or `b<k>/script.forma`), or a version's `script.forma` / `source.py`. The key must be one of
   * those forms (`parsePhotoModelAgentKey`) of the run `owner` names; a job's output directory (`b<k>/w<wait>-<try>/`) is
   * the worker's to write and is refused here. Sizes are capped per kind (`photoModelAgentObjectMaxBytes`). Nothing
   * photo-derived is ever written through this method: transcripts hold images by reference only.
   */
  async putPhotoModelAgentObject(key: string, owner: { runId: string }, body: Uint8Array, timeoutMs = PHOTO_MODEL_WRITE_TIMEOUT_MS): Promise<void> {
    const bucket = reviewBucket(this.bucket);
    if (!bucket) throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE');
    const parsed = parsePhotoModelAgentKey(key);
    if (!parsed || parsed.runId !== owner.runId || parsed.kind === 'sculpt-output') throw new ReviewObjectError('REVIEW_KEY_INVALID');
    if (body.byteLength < 1 || body.byteLength > photoModelAgentObjectMaxBytes(parsed)) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
    const contentType = parsed.kind === 'transcript' || parsed.kind === 'check-transcript' ? 'application/json' : 'text/plain; charset=utf-8';
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: 'private, no-store' }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
    } catch {
      throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
    }
  }

  /**
   * OC-17: one object of a DETAILED round, read whole and bounded: a transcript, a build's source, a file of one try of a
   * build's job (`report.json`, `out.glb`, a preview, the evaluated `script.forma`), or a version's script or source. The
   * key must be one of those forms of the run `owner` names. An object that is not there is REVIEW_OBJECT_MISSING.
   */
  async getPhotoModelAgentObject(key: string, owner: { runId: string }, timeoutMs = PHOTO_MODEL_READ_TIMEOUT_MS): Promise<Buffer> {
    const bucket = reviewBucket(this.bucket);
    if (!bucket) throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE');
    const parsed = parsePhotoModelAgentKey(key);
    if (!parsed || parsed.runId !== owner.runId) throw new ReviewObjectError('REVIEW_KEY_INVALID');
    return this.readBounded(bucket, key, photoModelAgentObjectMaxBytes(parsed), timeoutMs);
  }

  /**
   * OC-10a D8, the purge: deletes every object under `review/photo-model/<runId>/` in the review bucket and returns how
   * many. Strict: a failed listing or delete throws (REVIEW_OBJECT_UNREADABLE), so the caller marks the run purged only when
   * nothing is left; a missing object is not a failure. The prefix is made here from the run id (a UUID), so it cannot reach
   * another run or another part of the bucket.
   */
  async deletePhotoModelRun(runId: string, timeoutMs = PHOTO_MODEL_WRITE_TIMEOUT_MS): Promise<number> {
    const bucket = reviewBucket(this.bucket);
    if (!bucket) throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE');
    const prefix = photoModelRunPrefix(runId);
    let deleted = 0;
    try {
      let token: string | undefined;
      do {
        const page = await this.client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }), { abortSignal: AbortSignal.timeout(timeoutMs) });
        for (const item of page.Contents ?? []) {
          if (!item.Key || !item.Key.startsWith(prefix)) continue;
          await this.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key }), { abortSignal: AbortSignal.timeout(timeoutMs) });
          deleted++;
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    } catch {
      throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
    }
    return deleted;
  }

  /** One object of the review bucket, at most `maxBytes` (declared or streamed) within `timeoutMs`; errors name no bucket or key. */
  private async readBounded(bucket: string, key: string, maxBytes: number, timeoutMs: number): Promise<Buffer> {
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
      if (typeof response.ContentLength === 'number' && response.ContentLength > maxBytes) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
      const body = response.Body as AsyncIterable<Uint8Array> | undefined;
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > maxBytes) throw new ReviewObjectError('REVIEW_OBJECT_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, size);
    })();
    read.catch(() => undefined);
    try {
      return await Promise.race([read, deadline]);
    } catch (error) {
      if (error instanceof ReviewObjectError) throw error;
      // An object that is not there is an answer, not a fault: the caller answers 404 for it, not 503.
      if (!abort.signal.aborted && isMissingObject(error)) throw new ReviewObjectError('REVIEW_OBJECT_MISSING');
      throw new ReviewObjectError(abort.signal.aborted ? 'REVIEW_OBJECT_TIMEOUT' : 'REVIEW_OBJECT_UNREADABLE');
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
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
