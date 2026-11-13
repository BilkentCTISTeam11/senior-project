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
  constructor(readonly operation: 'key' | 'off' | 'closed' | 'put' | 'get' | 'delete' | 'timeout') {
    super(`capture evidence storage: ${operation} failed`);
    this.name = 'EvidenceStorageError';
  }
}

/**
 * - `off`: no settings; nothing is written, read or deleted.
 * - `probing`: the start-up check runs; writes wait for it.
 * - `ready`: no anonymous read was possible at the addresses the API knows (the asset domain, the storage endpoint and
 *   S3_EVIDENCE_PROBE_URLS). That is NOT proof that the bucket is private: an address the API does not know may still serve it.
 * - `public`: one of those addresses served the probe object anonymously. Writes stay closed until a restart.
 * - `unverified`: an address answered something other than a clean 401/403/404 or the storage endpoint's refusal of an
 *   unsigned request (a timeout, a network error, another
 *   status), so readability could not be ruled out. Writes stay closed; the check runs again on each sweep.
 * - `unreachable`: the probe object could not be written. Writes stay closed; the check runs again on each sweep.
 * Deletes need only the credentials: they work in every state except `off`.
 */
export type EvidenceStorageState = 'off' | 'probing' | 'ready' | 'public' | 'unverified' | 'unreachable';

type Settings = NonNullable<AppConfigService['evidenceStorage']>;
type RouteVerdict = 'readable' | 'closed' | 'unknown';

/**
 * OC-05 §1: the private capture-evidence bucket, API only. Structurally separate from `StorageService`:
 *  - its S3 client is built here from the evidence key pair and held in a private field (`#client`), never exposed;
 *  - its bucket is a private field and every command names it; no method takes a bucket or a key, only an evidence id and a
 *    frame number (`evidenceKey`);
 *  - `StorageService` never receives the evidence settings, so the main client cannot address this bucket, and this class
 *    never receives the main bucket or key.
 * Every storage call is bounded (connection, socket and request timeouts in the HTTP handler, plus an abort deadline on the
 * whole operation, body included), so a hung store fails the call instead of holding an upload or the sweep for ever.
 */
@Injectable()
export class EvidenceStorage implements OnModuleInit {
  /** Bounds of every call, in ms. Mutable only so that tests can shorten them. */
  static timeouts = { connection: 5_000, socket: 20_000, request: 20_000, operation: 30_000, probeFetch: 5_000 };

  private readonly log = new Logger(EvidenceStorage.name);
  readonly #client: S3Client | null;
  readonly #settings: Settings | null;
  #state: EvidenceStorageState;
  /** The first check (memoized) and the one running now, if any. */
  #first: Promise<boolean> | null = null;
  #running: Promise<boolean> | null = null;

  constructor(config: AppConfigService) {
    this.#settings = config.evidenceStorage;
    this.#state = this.#settings ? 'probing' : 'off';
    const t = EvidenceStorage.timeouts;
    this.#client = this.#settings
      ? new S3Client({
          endpoint: this.#settings.endpoint,
          region: this.#settings.region,
          forcePathStyle: this.#settings.forcePathStyle,
          credentials: { accessKeyId: this.#settings.accessKeyId, secretAccessKey: this.#settings.secretAccessKey },
          maxAttempts: 2,
          // `requestTimeout` alone only warns in @smithy/node-http-handler 4.x; `throwOnRequestTimeout` makes it an error.
          requestHandler: { connectionTimeout: t.connection, socketTimeout: t.socket, requestTimeout: t.request, throwOnRequestTimeout: true },
        })
      : null;
  }

  /** Starts the check without holding up the boot; until it passed, `enabled` is false (the endpoint answers 503). */
  onModuleInit(): void {
    void this.whenReady();
  }

  get state(): EvidenceStorageState {
    return this.#state;
  }

  /** The settings exist: deletes are possible (the sweep runs) whatever the start-up check found. */
  get configured(): boolean {
    return this.#settings !== null;
  }

  /** Writes and reads are allowed: only after the check found no anonymous read at the addresses the API knows. */
  get enabled(): boolean {
    return this.#state === 'ready';
  }

  /** Resolves when the first check has finished: true when writes are allowed. */
  whenReady(): Promise<boolean> {
    if (!this.#settings) return Promise.resolve(false);
    this.#first ??= this.check();
    return this.#first;
  }

  private check(): Promise<boolean> {
    this.#running ??= this.runProbe().finally(() => { this.#running = null; });
    return this.#running;
  }

  /**
   * Runs the check again when it could not decide (`unreachable`, `unverified`), so writes come back without a restart. A
   * bucket found `public` stays closed for writes until a restart.
   */
  async recheck(): Promise<boolean> {
    if (!this.#settings) return false;
    await this.whenReady();
    if (this.#running) return this.#running;
    if (this.#state === 'unreachable' || this.#state === 'unverified') {
      this.#state = 'probing';
      return this.check();
    }
    return this.enabled;
  }

  async putEvidence(evidenceId: string, frame: number, body: Buffer): Promise<void> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open('write');
    await this.bounded('put', (abortSignal) =>
      client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'image/jpeg', CacheControl: 'private, no-store' }), { abortSignal }));
  }

  async getEvidence(evidenceId: string, frame: number): Promise<Buffer> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open('write');
    const data = await this.bounded('get', async (abortSignal) => {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
      if (!result.Body) throw new Error('empty');
      return Buffer.from(await result.Body.transformToByteArray());
    });
    if (!data) throw new EvidenceStorageError('get');
    return data;
  }

  /** Throws on failure; a missing object counts as deleted. Works in every state except `off`. Never logs a key or a link. */
  async deleteEvidence(evidenceId: string, frame: number): Promise<void> {
    const key = evidenceKey(evidenceId, frame);
    const { client, bucket } = this.open('delete');
    await this.bounded('delete', (abortSignal) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal }), isMissing);
  }

  private open(purpose: 'write' | 'delete'): { client: S3Client; bucket: string } {
    if (!this.#client || !this.#settings) throw new EvidenceStorageError('off');
    if (purpose === 'write' && !this.enabled) throw new EvidenceStorageError('closed');
    return { client: this.#client, bucket: this.#settings.bucket };
  }

  /**
   * One storage operation under a deadline: the abort signal stops the SDK request and the race guarantees the caller is
   * released even if a body read ignores the signal. Errors become a fixed `EvidenceStorageError`.
   */
  private async bounded<T>(operation: 'put' | 'get' | 'delete', run: (signal: AbortSignal) => Promise<T>, tolerated?: (error: unknown) => boolean): Promise<T | undefined> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new EvidenceStorageError('timeout')); }, EvidenceStorage.timeouts.operation);
    });
    try {
      return await Promise.race([run(controller.signal), deadline]);
    } catch (error) {
      if (error instanceof EvidenceStorageError && error.operation === 'timeout') throw error;
      if (tolerated?.(error)) return undefined;
      throw new EvidenceStorageError(operation);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Start-up check: writes a small object under `evidence/` (covered by the bucket's lifecycle rule should the clean-up fail),
   * then tries to read it without credentials through ASSET_PUBLIC_URL, the storage endpoint and every S3_EVIDENCE_PROBE_URLS
   * base, following redirects. Only a clean 401, 403 or 404 counts as "not readable there". Any 200 → `public`; anything else
   * (another status, a timeout, a network error) → `unverified`. Passing means only that no anonymous read was possible at the
   * addresses the API knows. The probe object is deleted in every case. No log line carries a key, a URL or a bucket name.
   */
  private async runProbe(): Promise<boolean> {
    const settings = this.#settings!;
    const key = `evidence/probe-${randomUUID()}.txt`;
    const client = this.#client!;
    try {
      await this.bounded('put', (abortSignal) =>
        client.send(new PutObjectCommand({ Bucket: settings.bucket, Key: key, Body: 'oc05-probe', ContentType: 'text/plain', CacheControl: 'private, no-store' }), { abortSignal }));
    } catch {
      this.#state = 'unreachable';
      this.log.error('Capture evidence writes are off: the evidence bucket did not accept the check object (bucket or key pair wrong, or storage down). Retried on each sweep.');
      return false;
    }
    try {
      const verdicts = await Promise.all(probeUrls(settings, key).map((url) => anonymousRead(url)));
      if (verdicts.includes('readable')) {
        this.#state = 'public';
        this.log.error('Capture evidence writes are off until a restart: the check object could be read anonymously at an address the API knows. Remove the bucket\'s public access (domain, development URL or policy). Expired photos are still deleted.');
        return false;
      }
      if (verdicts.includes('unknown')) {
        this.#state = 'unverified';
        this.log.error('Capture evidence writes are off: an anonymous read of the check object could not be ruled out at every address the API knows (timeout, network error or unexpected status). Retried on each sweep.');
        return false;
      }
      this.#state = 'ready';
      this.log.log('Capture evidence writes are on: no anonymous read was possible at the addresses the API knows. This does not prove the bucket is private.');
      return true;
    } finally {
      await this.bounded('delete', (abortSignal) => client.send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: key }), { abortSignal })).catch(() => {
        this.log.warn('Capture evidence: the check object could not be deleted; the bucket lifecycle rule removes it.');
      });
    }
  }
}

/** The anonymous routes to an object: the asset domain, the storage endpoint (path or virtual-host style) and the extra bases. */
export function probeUrls(settings: Pick<Settings, 'publicUrl' | 'endpoint' | 'forcePathStyle' | 'bucket' | 'probeUrlBases'>, key: string): string[] {
  const publicUrl = `${settings.publicUrl.replace(/\/$/, '')}/${key}`;
  const endpoint = new URL(settings.endpoint);
  const direct = settings.forcePathStyle
    ? `${endpoint.origin}${endpoint.pathname.replace(/\/$/, '')}/${settings.bucket}/${key}`
    : `${endpoint.protocol}//${settings.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/$/, '')}/${key}`;
  return [publicUrl, direct, ...settings.probeUrlBases.map((base) => `${base.replace(/\/$/, '')}/${key}`)];
}

/**
 * What Cloudflare R2's S3 endpoint answers a request that carries no credentials: 400 with this error document, for any
 * bucket and key. Nothing is served there without a signature, so it is as closed as a 403. (Found on the first live
 * deploy: with only 401/403/404 counted as closed, evidence could never be switched on against R2.)
 */
const UNSIGNED_REFUSED = /<Code>InvalidArgument<\/Code>\s*<Message>Authorization<\/Message>/;
const ERROR_DOCUMENT_BYTES = 2048;

/** The first bytes of a response as text; the rest is not read. */
async function head(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, limit).toString('utf8');
}

/**
 * Follows redirects. 200 = readable; a clean 401/403/404 = closed there, and so is the storage endpoint's refusal of an
 * unsigned request; anything else, a timeout or an error = unknown.
 */
async function anonymousRead(url: string): Promise<RouteVerdict> {
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(EvidenceStorage.timeouts.probeFetch) });
    if (response.status === 400) return UNSIGNED_REFUSED.test(await head(response, ERROR_DOCUMENT_BYTES)) ? 'closed' : 'unknown';
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 200) return 'readable';
    return [401, 403, 404].includes(response.status) ? 'closed' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function isMissing(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}
