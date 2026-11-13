import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';

/** OC-05: at most 12 frames per set; the keys 00 … 11 are the only ones that exist. */
export const EVIDENCE_MAX_FRAMES = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The only key builder of the evidence bucket: `evidence/<evidenceId>/00.jpg` … `11.jpg`. Anything else throws, so a caller
 * cannot address another object of the bucket (or, through a crafted id, another prefix).
 */
export function evidenceKey(evidenceId: string, frame: number): string {
  if (!UUID.test(evidenceId)) throw new EvidenceStorageError('key');
  if (!Number.isInteger(frame) || frame < 0 || frame >= EVIDENCE_MAX_FRAMES) throw new EvidenceStorageError('key');
  return `evidence/${evidenceId}/${String(frame).padStart(2, '0')}.jpg`;
}

/**
 * A storage failure with a fixed message and no `cause`: SDK errors can carry the bucket, the key or a request URL, and the
 * global exception filter logs whatever reaches it. Nothing of the original error leaves this module.
 */
export class EvidenceStorageError extends Error {
  constructor(readonly operation: 'key' | 'off' | 'put' | 'get' | 'delete') {
    super(`capture evidence storage: ${operation} failed`);
    this.name = 'EvidenceStorageError';
  }
}

/** Why evidence is off for this process, for one log line at boot (no values). */
export type EvidenceStorageState = 'off' | 'probing' | 'ready' | 'public' | 'unreachable';

const PROBE_TIMEOUT_MS = 5_000;

type Settings = NonNullable<AppConfigService['evidenceStorage']>;

/**
 * OC-05 §1: the private capture-evidence bucket, API only. Structurally separate from `StorageService`:
 *  - its S3 client is built here from the evidence key pair and held in a private field (`#client`), never exposed;
 *  - its bucket is a private field and every command names it; no method takes a bucket or a key, only an evidence id and a
 *    frame number (`evidenceKey`);
 *  - `StorageService` never receives the evidence settings, so the main client cannot address this bucket, and this class
 *    never receives the main bucket or key.
 * Off (no settings, or the boot probe failed): every method throws `EvidenceStorageError('off')`; nothing falls back to
 * another bucket.
 */
@Injectable()
export class EvidenceStorage implements OnModuleInit {
  private readonly log = new Logger(EvidenceStorage.name);
  readonly #client: S3Client | null;
  readonly #settings: Settings | null;
  #state: EvidenceStorageState;
  #probe: Promise<boolean> | null = null;

  constructor(config: AppConfigService) {
    this.#settings = config.evidenceStorage;
    this.#state = this.#settings ? 'probing' : 'off';
    this.#client = this.#settings
      ? new S3Client({
          endpoint: this.#settings.endpoint,
          region: this.#settings.region,
          forcePathStyle: this.#settings.forcePathStyle,
          credentials: { accessKeyId: this.#settings.accessKeyId, secretAccessKey: this.#settings.secretAccessKey },
          maxAttempts: 2,
          requestHandler: { requestTimeout: 30_000, connectionTimeout: 5_000 },
        })
      : null;
  }

  /** Starts the probe without holding up the boot; until it passed, `enabled` is false (the endpoint answers 503). */
  onModuleInit(): void {
    void this.whenReady();
  }

  get state(): EvidenceStorageState {
    return this.#state;
  }

  /** True only once the boot probe passed. */
  get enabled(): boolean {
    return this.#state === 'ready';
  }

  /** Resolves when the probe has finished: true when evidence is on for this process. */
  whenReady(): Promise<boolean> {
    if (!this.#settings) return Promise.resolve(false);
    this.#probe ??= this.runProbe();
    return this.#probe;
  }

  async putEvidence(evidenceId: string, frame: number, body: Buffer): Promise<void> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open();
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'image/jpeg', CacheControl: 'private, no-store' }));
    } catch {
      throw new EvidenceStorageError('put');
    }
  }

  async getEvidence(evidenceId: string, frame: number): Promise<Buffer> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open();
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body) throw new Error('empty');
      return Buffer.from(await result.Body.transformToByteArray());
    } catch {
      throw new EvidenceStorageError('get');
    }
  }

  /** Throws on failure; a missing object counts as deleted. Never logs a key or a link. */
  async deleteEvidence(evidenceId: string, frame: number): Promise<void> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open();
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch (error) {
      if (isMissing(error)) return;
      throw new EvidenceStorageError('delete');
    }
  }

  private open(): { client: S3Client; bucket: string } {
    if (!this.enabled || !this.#client || !this.#settings) throw new EvidenceStorageError('off');
    return { client: this.#client, bucket: this.#settings.bucket };
  }

  /**
   * Boot probe: writes a small object under `evidence/` (covered by the bucket's lifecycle rule should the clean-up fail),
   * then fetches it without credentials through ASSET_PUBLIC_URL and through the storage endpoint. A 200 on either means the
   * bucket is readable by anyone: evidence stays off and one error line says so. A failed write also leaves it off. The
   * probe object is deleted in every case. No log line carries a key, a URL or a bucket name.
   */
  private async runProbe(): Promise<boolean> {
    const settings = this.#settings!;
    const client = this.#client!;
    const key = `evidence/probe-${randomUUID()}.txt`;
    try {
      await client.send(new PutObjectCommand({ Bucket: settings.bucket, Key: key, Body: 'oc05-probe', ContentType: 'text/plain', CacheControl: 'private, no-store' }));
    } catch {
      this.#state = 'unreachable';
      this.log.error('Capture evidence is off: the evidence bucket did not accept the probe object (bucket or key pair wrong, or storage down).');
      return false;
    }
    try {
      const anonymous = await Promise.all(probeUrls(settings, key).map((url) => answersOk(url)));
      if (anonymous.some(Boolean)) {
        this.#state = 'public';
        this.log.error('Capture evidence is off: the evidence bucket answered an anonymous read. Remove its public access (domain, development URL or policy) and restart.');
        return false;
      }
      this.#state = 'ready';
      return true;
    } finally {
      await client.send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: key })).catch(() => {
        this.log.warn('Capture evidence: the probe object could not be deleted; the bucket lifecycle rule removes it.');
      });
    }
  }
}

/** The two anonymous routes to an object: the public asset domain, and the storage endpoint (path or virtual-host style). */
export function probeUrls(settings: Pick<Settings, 'publicUrl' | 'endpoint' | 'forcePathStyle' | 'bucket'>, key: string): string[] {
  const publicUrl = `${settings.publicUrl.replace(/\/$/, '')}/${key}`;
  const endpoint = new URL(settings.endpoint);
  const direct = settings.forcePathStyle
    ? `${endpoint.origin}${endpoint.pathname.replace(/\/$/, '')}/${settings.bucket}/${key}`
    : `${endpoint.protocol}//${settings.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/$/, '')}/${key}`;
  return [publicUrl, direct];
}

/** True only for an HTTP 200; a network error, a timeout or any other status is "not readable". */
async function answersOk(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    await response.body?.cancel().catch(() => undefined);
    return response.status === 200;
  } catch {
    return false;
  }
}

function isMissing(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}
