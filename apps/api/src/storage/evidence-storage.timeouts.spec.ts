import { Logger } from '@nestjs/common';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureEvidenceSweep } from '../capture-evidence/capture-evidence.sweep';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { EvidenceStorage } from './evidence-storage.service';
import { perfBudget } from '../testing/perfBudget';

/**
 * OC-05 review item 3: a store that accepts the request and never answers. The real S3 client (no mock) talks to a local server
 * that reads the request and then stays silent; every call must fail within the bound, and the sweep must run again afterwards.
 */
const ID = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80';
const BOUND_MS = 600;
let server: Server;
let base: string;
let mode: 'hang' | 'ok' = 'hang';
const held: IncomingMessage[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    held.push(req);
    req.resume();
    if (mode === 'ok' || req.method === 'GET' && !req.headers.authorization) { res.statusCode = mode === 'ok' && req.headers.authorization ? 200 : 403; res.end(); return; }
    // hang: never answer an authenticated (S3 SDK) request
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  EvidenceStorage.timeouts = { connection: 200, socket: BOUND_MS, request: BOUND_MS, operation: BOUND_MS, probeFetch: 300 };
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterAll(async () => {
  EvidenceStorage.timeouts = { connection: 5_000, socket: 20_000, request: 20_000, operation: 30_000, probeFetch: 5_000 };
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  vi.restoreAllMocks();
});
beforeEach(() => { mode = 'hang'; });

const config = () => ({
  evidenceStorage: {
    endpoint: base, region: 'auto', forcePathStyle: true, bucket: 'keyif-evidence', accessKeyId: 'evidence-key', secretAccessKey: 'evidence-secret',
    publicUrl: `${base}/cdn`, probeUrlBases: [],
  },
}) as unknown as AppConfigService;

async function timed<T>(promise: Promise<T>): Promise<{ ms: number; error: unknown }> {
  const started = Date.now();
  try { await promise; return { ms: Date.now() - started, error: null }; } catch (error) { return { ms: Date.now() - started, error }; }
}

describe('OC-05 evidence storage under a store that never answers', () => {
  it('the start-up check fails within the bound (unreachable), not stuck at probing', async () => {
    const storage = new EvidenceStorage(config());
    const { ms } = await timed(storage.whenReady());
    expect(storage.state).toBe('unreachable');
    expect(ms).toBeLessThan(perfBudget(BOUND_MS * 3)); // the check object's put, then the bounded delete of it
  });

  it('delete and put each fail within the bound with a fixed error', async () => {
    mode = 'ok';
    const storage = new EvidenceStorage(config());
    expect(await storage.whenReady()).toBe(true);
    mode = 'hang';
    const del = await timed(storage.deleteEvidence(ID, 0));
    expect(del.error).toMatchObject({ name: 'EvidenceStorageError' });
    expect(del.ms).toBeLessThan(perfBudget(BOUND_MS * 2));
    const put = await timed(storage.putEvidence(ID, 0, Buffer.from('jpeg')));
    expect(put.error).toMatchObject({ name: 'EvidenceStorageError' });
    expect(put.ms).toBeLessThan(perfBudget(BOUND_MS * 2));
  });

  it('the HTTP handler itself throws on its request timeout (not only the outer deadline)', async () => {
    mode = 'ok';
    EvidenceStorage.timeouts = { ...EvidenceStorage.timeouts, operation: 30_000 };
    try {
      const storage = new EvidenceStorage(config());
      expect(await storage.whenReady()).toBe(true);
      mode = 'hang';
      const del = await timed(storage.deleteEvidence(ID, 0));
      expect(del.error).toMatchObject({ name: 'EvidenceStorageError', operation: 'delete' });
      expect(del.ms).toBeLessThan(perfBudget(BOUND_MS * 2 * 2 + 500)); // two attempts of the request timeout, far below the 30 s deadline
    } finally {
      EvidenceStorage.timeouts = { ...EvidenceStorage.timeouts, operation: BOUND_MS };
    }
  });

  it('a sweep whose deletes hang finishes, and the next sweep runs', async () => {
    const storage = new EvidenceStorage(config());
    await storage.whenReady(); // unreachable: deletes are still attempted
    let claims = 0;
    const prisma = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        if (strings.join('?').includes('AS overdue')) return [{ overdue: 0 }];
        claims++;
        return claims % 2 === 1 ? [{ id: ID }] : [];
      }),
      $executeRaw: vi.fn(async () => 1),
    };
    const sweep = new CaptureEvidenceSweep(prisma as unknown as PrismaService, storage, { isTest: true } as AppConfigService);
    const first = await timed(sweep.runOnce());
    expect(first.error).toBeNull();
    expect(first.ms).toBeLessThan(perfBudget(BOUND_MS * 2));
    mode = 'ok';
    expect(await sweep.runOnce()).toMatchObject({ purged: 1, failed: 0 });
  });
});
