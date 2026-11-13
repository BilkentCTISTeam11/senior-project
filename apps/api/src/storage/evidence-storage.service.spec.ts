import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const evidence = { endpoint: 'https://acct.r2.example', region: 'auto', forcePathStyle: true, bucket: 'keyif-evidence', accessKeyId: 'evidence-key', secretAccessKey: 'evidence-secret', publicUrl: 'https://cdn.example/assets' };
const config = (on = true) => ({ s3: main, corsOrigins: [], evidenceStorage: on ? evidence : null }) as unknown as AppConfigService;

let fetchCalls: string[];
let lines: string[];
function answer(status: (url: string) => number) {
  fetchCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetchCalls.push(url); return new Response('x', { status: status(url) }); }));
}
const evidenceClient = () => clients.find(c => c.config.credentials.accessKeyId === 'evidence-key')!;
const mainClient = () => clients.find(c => c.config.credentials.accessKeyId === 'main-key')!;

beforeEach(() => {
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

describe('OC-05 boot probe', () => {
  it('both anonymous routes refused: evidence is on, the probe object is deleted, nothing is logged', async () => {
    const storage = await ready();
    expect(storage.state).toBe('ready');
    expect(storage.enabled).toBe(true);
    expect(fetchCalls).toHaveLength(2);
    const probe = evidenceClient().sent.filter(c => /^evidence\/probe-/.test(c.input.Key ?? ''));
    expect(probe.map(c => c.name)).toEqual(['PutObjectCommand', 'DeleteObjectCommand']);
    expect(probe[0]!.input.Key).toBe(probe[1]!.input.Key);
    expect(fetchCalls.map(url => url.endsWith(probe[0]!.input.Key!))).toEqual([true, true]);
    expect(fetchCalls[0]!.startsWith('https://cdn.example/assets/evidence/probe-')).toBe(true);
    expect(fetchCalls[1]!.startsWith('https://acct.r2.example/keyif-evidence/evidence/probe-')).toBe(true);
    expect(lines).toEqual([]);
  });

  it.each(['public domain', 'storage endpoint'])('an anonymous 200 through the %s switches evidence off, logs once without a URL, deletes the probe', async (route) => {
    answer(url => ((route === 'public domain') === url.startsWith('https://cdn.example') ? 200 : 403));
    const storage = await ready();
    expect(storage.enabled).toBe(false);
    expect(storage.state).toBe('public');
    await expect(storage.putEvidence(ID, 0, Buffer.from('x'))).rejects.toMatchObject({ operation: 'off' });
    expect(evidenceClient().sent.map(c => c.name)).toEqual(['PutObjectCommand', 'DeleteObjectCommand']);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/anonymous read/);
    expect(lines.join('\n')).not.toMatch(/https?:|evidence\/|keyif-evidence|cdn\.example/);
  });

  it('a network error or timeout on the anonymous fetch is not a 200', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED https://cdn.example'); }));
    expect((await ready()).enabled).toBe(true);
  });

  it('a probe write that fails leaves evidence off (unreachable) and fetches nothing', async () => {
    const storage = new EvidenceStorage(config());
    evidenceClient().fail = name => (name === 'PutObjectCommand' ? new Error('InvalidAccessKeyId evidence-key') : undefined);
    expect(await storage.whenReady()).toBe(false);
    expect(storage.state).toBe('unreachable');
    expect(fetchCalls).toEqual([]);
    expect(lines.join('\n')).not.toMatch(/evidence-key|keyif-evidence/);
  });

  it('virtual-hosted style puts the bucket in the host', () => {
    expect(probeUrls({ ...evidence, forcePathStyle: false }, 'evidence/probe-x.txt')).toEqual([
      'https://cdn.example/assets/evidence/probe-x.txt',
      'https://keyif-evidence.acct.r2.example/evidence/probe-x.txt',
    ]);
  });
});
