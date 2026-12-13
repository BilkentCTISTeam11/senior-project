import { Logger } from '@nestjs/common';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { EvidenceStorage, EvidenceStorageError, evidenceKey, probeUrls } from './evidence-storage.service';
import { StorageService } from './storage.service';

/** Every S3 client the code builds, with its credentials and every command it sent. */
const clients = vi.hoisted(() => [] as { config: { credentials: { accessKeyId: string } }; sent: { name: string; input: { Bucket?: string; Key?: string } }[]; fail: (name: string) => unknown }[]);
vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  class S3Client {
    readonly entry: (typeof clients)[number];
    constructor(config: (typeof clients)[number]['config']) {
      this.entry = { config, sent: [], fail: () => undefined };
      clients.push(this.entry);
    }
    async send(command: { constructor: { name: string }; input: { Bucket?: string; Key?: string } }) {
      this.entry.sent.push({ name: command.constructor.name, input: command.input });
      const failure = this.entry.fail(command.constructor.name);
      if (failure) throw failure;
      if (command.constructor.name === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } };
      return {};
    }
  }
  return { ...actual, S3Client };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: vi.fn(async () => 'signed') }));

const ID = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80';
const main = { endpoint: 'http://localhost:9000', region: 'auto', bucket: 'keyif-assets', publicUrl: 'https://cdn.example/assets', accessKeyId: 'main-key', secretAccessKey: 'main-secret', forcePathStyle: true };
const evidence = { endpoint: 'https://acct.r2.example', region: 'auto', forcePathStyle: true, bucket: 'keyif-evidence', accessKeyId: 'evidence-key', secretAccessKey: 'evidence-secret', publicUrl: 'https://cdn.example/assets', probeUrlBases: [] as string[] };
let settings: typeof evidence = evidence;
const config = (on = true) => ({ s3: main, corsOrigins: [], assetCorsOrigins: [], evidenceStorage: on ? settings : null }) as unknown as AppConfigService;

let fetchCalls: string[];
let lines: string[];
function answer(status: (url: string) => number) {
  fetchCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetchCalls.push(url); return new Response('x', { status: status(url) }); }));
}
const evidenceClient = () => clients.find(c => c.config.credentials.accessKeyId === 'evidence-key')!;
const mainClient = () => clients.find(c => c.config.credentials.accessKeyId === 'main-key')!;

beforeEach(() => {
  settings = evidence;
  clients.length = 0;
  lines = [];
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => { lines.push(JSON.stringify(args)); });
  }
  answer(() => 403);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function ready(on = true) {
  const storage = new EvidenceStorage(config(on));
  storage.onModuleInit();
  await storage.whenReady();
  return storage;
}

describe('OC-05 evidence key builder', () => {
  it('builds evidence/<id>/00.jpg … 11.jpg and nothing else', () => {
    expect(evidenceKey(ID, 0)).toBe(`evidence/${ID}/00.jpg`);
    expect(evidenceKey(ID, 11)).toBe(`evidence/${ID}/11.jpg`);
    for (const frame of [-1, 12, 1.5, Number.NaN]) expect(() => evidenceKey(ID, frame)).toThrow(EvidenceStorageError);
    for (const id of ['../x', `${ID}/../../products`, ID.toUpperCase(), '', 'products/a']) expect(() => evidenceKey(id, 0)).toThrow(EvidenceStorageError);
  });
});

describe('OC-05 evidence storage: two clients, structurally apart', () => {
  it('the evidence client is built from the evidence key pair and only ever addresses the evidence bucket', async () => {
    const storage = await ready();
    await storage.putEvidence(ID, 0, Buffer.from('jpeg'));
    await storage.getEvidence(ID, 0);
    await storage.deleteEvidence(ID, 11);
    const sent = evidenceClient().sent;
    expect(sent.length).toBeGreaterThanOrEqual(5); // probe put + delete, put, get, delete
    expect(new Set(sent.map(c => c.input.Bucket))).toEqual(new Set(['keyif-evidence']));
    expect(sent.every(c => c.input.Key!.startsWith('evidence/'))).toBe(true);
    expect(sent.find(c => c.name === 'PutObjectCommand' && c.input.Key === `evidence/${ID}/00.jpg`)?.input).toMatchObject({ ContentType: 'image/jpeg', CacheControl: 'private, no-store' });
    // The evidence instance holds no reference to the main client and exposes no client or bucket at all.
    expect(Object.keys(storage)).not.toEqual(expect.arrayContaining(['client', 'bucket']));
    expect((storage as unknown as { client?: unknown }).client).toBeUndefined();
  });

  it('the main client never addresses the evidence bucket, and refuses the evidence prefix in the public bucket', async () => {
    const storage = await ready();
    const assets = new StorageService(config());
    await assets.onModuleInit();
    await assets.put('products/p/images/a.jpg', Buffer.from('x'), 'image/jpeg');
    await assets.delete('products/p/images/a.jpg');
    await assets.exists('products/p/images/a.jpg');
    await assets.ping();
    await expect(assets.put(`evidence/${ID}/00.jpg`, Buffer.from('x'), 'image/jpeg')).rejects.toThrow(/evidence prefix/);
    await expect(assets.presignPut(`evidence/${ID}/00.jpg`, 'image/jpeg')).rejects.toThrow(/evidence prefix/);
    await storage.putEvidence(ID, 1, Buffer.from('jpeg'));
    expect(clients).toHaveLength(2);
    expect(mainClient().sent.length).toBeGreaterThan(0);
    expect(mainClient().sent.every(c => c.input.Bucket === 'keyif-assets')).toBe(true);
    expect(evidenceClient().sent.every(c => c.input.Bucket === 'keyif-evidence')).toBe(true);
  });

  it('off (no settings): no client is built and every method refuses; nothing falls back to the asset bucket', async () => {
    const storage = await ready(false);
    expect(storage.enabled).toBe(false);
    expect(storage.state).toBe('off');
    expect(clients).toHaveLength(0);
    await expect(storage.putEvidence(ID, 0, Buffer.from('x'))).rejects.toMatchObject({ operation: 'off' });
    await expect(storage.deleteEvidence(ID, 0)).rejects.toMatchObject({ operation: 'off' });
    expect(storage.configured).toBe(false);
    expect(await storage.recheck()).toBe(false);
    expect(fetchCalls).toEqual([]);
  });
});

describe('OC-05 delete and error hygiene', () => {
  it('a missing object counts as deleted; any other failure throws a fixed error without cause', async () => {
    const storage = await ready();
    evidenceClient().fail = name => (name === 'DeleteObjectCommand' ? Object.assign(new Error('nope'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }) : undefined);
    await expect(storage.deleteEvidence(ID, 3)).resolves.toBeUndefined();
    evidenceClient().fail = name => (name === 'DeleteObjectCommand' ? Object.assign(new Error(`AccessDenied for https://acct.r2.example/keyif-evidence/evidence/${ID}/03.jpg`), { $metadata: { httpStatusCode: 403 } }) : undefined);
    const error = await storage.deleteEvidence(ID, 3).then(() => new Error('resolved'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(EvidenceStorageError);
    expect(error.message).toBe('capture evidence storage: delete failed');
    expect(error.cause).toBeUndefined();
    evidenceClient().fail = name => (name === 'PutObjectCommand' ? new Error(`PUT evidence/${ID}/00.jpg`) : undefined);
    const put = (await storage.putEvidence(ID, 0, Buffer.from('x')).then(() => new Error('resolved'), (e: unknown) => e as Error));
    expect(put.message).not.toMatch(/evidence\/|https?:/);
    expect(lines.join('\n')).not.toMatch(/evidence\/|https?:|keyif-evidence|evidence-key|evidence-secret/);
  });
});

/**
 * The anonymous routes are served by a real local HTTP server (redirects, statuses, a late answer), with the real `fetch`. The
 * asset domain is `/cdn/…`, the storage endpoint path-style `/s3/keyif-evidence/…`, an extra base `/dev/…`.
 */
describe('OC-05 start-up check', () => {
  type Route = 'cdn' | 's3' | 'dev';
  let server: Server;
  let base: string;
  let behaviour: Record<Route, (res: ServerResponse) => void>;
  const status = (code: number) => (res: ServerResponse) => { res.statusCode = code; res.end('x'); };
  const seen: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(req.url ?? '');
      if (req.url?.startsWith('/landing')) return status(200)(res);
      const route = (req.url ?? '').split('/')[1] as Route;
      (behaviour[route] ?? status(404))(res);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  beforeEach(() => {
    vi.unstubAllGlobals(); // real fetch against the local server
    seen.length = 0;
    behaviour = { cdn: status(404), s3: status(403), dev: status(401) };
    settings = { ...evidence, publicUrl: `${base}/cdn`, endpoint: `${base}/s3`, probeUrlBases: [`${base}/dev/`] };
    EvidenceStorage.timeouts = { ...EvidenceStorage.timeouts, probeFetch: 300 };
  });
  afterEach(() => { EvidenceStorage.timeouts = { ...EvidenceStorage.timeouts, probeFetch: 5_000 }; });

  it('clean 401/403/404 on every known address (asset domain, endpoint, S3_EVIDENCE_PROBE_URLS): writes on; the object is deleted', async () => {
    const storage = await ready();
    expect(storage.state).toBe('ready');
    expect(storage.enabled).toBe(true);
    expect(seen.map(url => url.split('/')[1]).sort()).toEqual(['cdn', 'dev', 's3']);
    expect(seen.find(url => url.startsWith('/s3/'))).toMatch(/^\/s3\/keyif-evidence\/evidence\/probe-/);
    const probe = evidenceClient().sent.filter(c => /^evidence\/probe-/.test(c.input.Key ?? ''));
    expect(probe.map(c => c.name)).toEqual(['PutObjectCommand', 'DeleteObjectCommand']);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/does not prove the bucket is private/);
    expect(lines.join('\n')).not.toMatch(/https?:|evidence\/|keyif-evidence|127\.0\.0\.1/);
  });

  it.each<[string, Route]>([['asset domain', 'cdn'], ['storage endpoint', 's3'], ['extra probe URL', 'dev']])('a 200 through the %s → public: writes closed until a restart, deletes still work', async (_label, route) => {
    behaviour[route] = status(200);
    const storage = await ready();
    expect(storage.state).toBe('public');
    await expect(storage.putEvidence(ID, 0, Buffer.from('x'))).rejects.toMatchObject({ operation: 'closed' });
    await expect(storage.deleteEvidence(ID, 0)).resolves.toBeUndefined();
    behaviour[route] = status(404);
    expect(await storage.recheck()).toBe(false); // not re-checked: public stays closed
    expect(storage.state).toBe('public');
    expect(lines.join('\n')).toMatch(/until a restart/);
    expect(lines.join('\n')).not.toMatch(/https?:|evidence\/|keyif-evidence|127\.0\.0\.1/);
  });

  it('a redirect to a 200 is followed and counts as readable', async () => {
    behaviour.cdn = (res) => { res.statusCode = 302; res.setHeader('location', '/landing/x'); res.end(); };
    expect((await ready()).state).toBe('public');
  });

  it('the 400 an R2 endpoint gives a request without credentials counts as closed: writes on', async () => {
    // What the live storage endpoint answered on the first deploy; with only 401/403/404 as closed, evidence stayed off.
    const r2 = '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InvalidArgument</Code><Message>Authorization</Message></Error>';
    behaviour.s3 = (res) => { res.statusCode = 400; res.setHeader('content-type', 'application/xml'); res.end(r2); };
    const storage = await ready();
    expect(storage.state).toBe('ready');
    expect(storage.enabled).toBe(true);
  });

  it.each<[string, (res: ServerResponse) => void]>([
    ['a 500', status(500)],
    ['a 400', status(400)],
    ['a 400 with another error document', (res) => { res.statusCode = 400; res.end('<Error><Code>InvalidArgument</Code><Message>Unknown</Message></Error>'); }],
    ['a 400 whose refusal comes only after two kilobytes of padding', (res) => { res.statusCode = 400; res.end(`${' '.repeat(4096)}<Error><Code>InvalidArgument</Code><Message>Authorization</Message></Error>`); }],
    ['a 500 with the refusal document', (res) => { res.statusCode = 500; res.end('<Error><Code>InvalidArgument</Code><Message>Authorization</Message></Error>'); }],
    ['a 200 after the timeout', (res) => { setTimeout(() => { if (!res.destroyed) status(200)(res); }, 1_000); }],
    ['a dropped connection', (res) => { res.socket?.destroy(); }],
  ])('%s → unverified: writes stay off', async (_label, answer) => {
    behaviour.s3 = answer;
    const storage = await ready();
    expect(storage.state).toBe('unverified');
    await expect(storage.putEvidence(ID, 0, Buffer.from('x'))).rejects.toMatchObject({ operation: 'closed' });
    await expect(storage.deleteEvidence(ID, 0)).resolves.toBeUndefined();
    expect(lines.join('\n')).toMatch(/could not be ruled out/);
  });

  it('unverified at start, then clean: the next recheck turns writes on without a restart', async () => {
    behaviour.dev = status(500);
    const storage = await ready();
    expect(storage.state).toBe('unverified');
    behaviour.dev = status(404);
    expect(await storage.recheck()).toBe(true);
    expect(storage.state).toBe('ready');
    // A recheck once ready does not probe again.
    const puts = evidenceClient().sent.filter(c => c.name === 'PutObjectCommand').length;
    expect(await storage.recheck()).toBe(true);
    expect(evidenceClient().sent.filter(c => c.name === 'PutObjectCommand').length).toBe(puts);
  });

  it('unreachable at start (the check object is refused), then reachable: recheck turns writes on', async () => {
    const storage = new EvidenceStorage(config());
    evidenceClient().fail = name => (name === 'PutObjectCommand' ? new Error('InvalidAccessKeyId evidence-key') : undefined);
    expect(await storage.whenReady()).toBe(false);
    expect(storage.state).toBe('unreachable');
    expect(seen).toEqual([]);
    await expect(storage.deleteEvidence(ID, 0)).resolves.toBeUndefined();
    expect(lines.join('\n')).not.toMatch(/evidence-key|keyif-evidence/);
    evidenceClient().fail = () => undefined;
    expect(await storage.recheck()).toBe(true);
    expect(storage.state).toBe('ready');
  });

  it('builds the virtual-hosted endpoint route and the extra bases', () => {
    expect(probeUrls({ ...evidence, forcePathStyle: false, probeUrlBases: ['https://pub-1.r2.dev', 'https://photos.example/x/'] }, 'evidence/probe-x.txt')).toEqual([
      'https://cdn.example/assets/evidence/probe-x.txt',
      'https://keyif-evidence.acct.r2.example/evidence/probe-x.txt',
      'https://pub-1.r2.dev/evidence/probe-x.txt',
      'https://photos.example/x/evidence/probe-x.txt',
    ]);
  });
});
