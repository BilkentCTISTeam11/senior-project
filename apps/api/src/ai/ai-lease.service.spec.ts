import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { AiLeaseService, type AiLeaseStore } from './ai-lease.service';

/** In-memory stand-in with the same compare-by-token semantics as the Redis scripts. */
function memoryStore() {
  const held = new Map<string, { token: string; expires: number }>();
  const live = (key: string) => { const e = held.get(key); if (e && e.expires <= Date.now()) held.delete(key); return held.get(key); };
  const store: AiLeaseStore = {
    acquire: vi.fn(async (key, token, ttl) => { if (live(key)) return false; held.set(key, { token, expires: Date.now() + ttl }); return true; }),
    renew: vi.fn(async (key, token, ttl) => { const e = live(key); if (!e || e.token !== token) return false; e.expires = Date.now() + ttl; return true; }),
    release: vi.fn(async (key, token) => { if (live(key)?.token === token) held.delete(key); }),
    close: vi.fn(async () => undefined),
  };
  return { store, held };
}
const config = { ai: { leaseTtlSeconds: 60 } } as AppConfigService;

describe('AiLeaseService', () => {
  afterEach(() => vi.useRealTimers());

  it('OC-10a part 5: a lease takes the TTL it is given and renews by it; without one the global TTL, as before', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
    const { store } = memoryStore();
    const service = new AiLeaseService(config, store);
    const build = await service.acquire('vendor:v1:build', { ttlSeconds: 400 });
    const judge = await service.acquire('vendor:v1:judge');
    expect([build.ttlMs, judge.ttlMs]).toEqual([400_000, 60_000]);
    expect(vi.mocked(store.acquire).mock.calls.map(([key, , ttl]) => [key, ttl])).toEqual([['keyif:ai:lease:vendor:v1:build', 400_000], ['keyif:ai:lease:vendor:v1:judge', 60_000]]);
    // 61 s later the judge's lease is gone and the build's is alive; its renewal extends by 400 s again.
    vi.advanceTimersByTime(61_000);
    await expect(judge.renew()).rejects.toMatchObject({ code: 'AI_BUSY' });
    await build.renew();
    expect(vi.mocked(store.renew).mock.calls.at(-1)![2]).toBe(400_000);
    vi.advanceTimersByTime(399_000);
    await expect(service.acquire('vendor:v1:build')).rejects.toMatchObject({ code: 'AI_BUSY' });
    vi.advanceTimersByTime(2_000);
    await expect(build.renew()).rejects.toMatchObject({ code: 'AI_BUSY' });
    await expect(service.acquire('vendor:v1:build')).resolves.toMatchObject({ ttlMs: 60_000 });
  });
  it('OC-10a part 5: a TTL that is not a whole number of seconds from 1 to 900 (the env cap) is refused before the store is asked', async () => {
    const { store } = memoryStore();
    const service = new AiLeaseService(config, store);
    for (const ttlSeconds of [0, -1, 1.5, Number.NaN, 901, Number.POSITIVE_INFINITY]) await expect(service.acquire('vendor:v1:build', { ttlSeconds })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(store.acquire).not.toHaveBeenCalled();
    await expect(service.acquire('vendor:v1:build', { ttlSeconds: 900 })).resolves.toMatchObject({ ttlMs: 900_000 });
  });

  it('lets exactly one concurrent request per subject through, and other subjects proceed', async () => {
    const { store } = memoryStore();
    const service = new AiLeaseService(config, store);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => service.acquire('user:u1')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((x) => x.status === 'rejected')) expect(r.reason).toMatchObject({ code: 'AI_BUSY' });
    await expect(service.acquire('user:u2')).resolves.toMatchObject({ subject: 'user:u2' });
  });

  it('frees the subject on release, idempotently, and never lets a stale holder release a newer lease', async () => {
    const { store } = memoryStore();
    const service = new AiLeaseService(config, store);
    const first = await service.acquire('user:u1');
    await first.release(); await first.release();
    expect(store.release).toHaveBeenCalledOnce();
    const second = await service.acquire('user:u1');
    await first.release(); // already released: no-op
    await expect(service.acquire('user:u1')).rejects.toMatchObject({ code: 'AI_BUSY' });
    await second.release();
    await expect(service.acquire('user:u1')).resolves.toBeDefined();
  });

  it('expires by TTL, refuses to renew an expired or released lease, and renews a live one', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T12:00:00Z'));
    const { store } = memoryStore();
    const service = new AiLeaseService(config, store);
    const lease = await service.acquire('user:u1');
    vi.advanceTimersByTime(50_000);
    await lease.renew();
    vi.advanceTimersByTime(50_000); // 100s after acquire, 50s after renew: alive
    await lease.renew();
    vi.advanceTimersByTime(61_000);
    await expect(lease.renew()).rejects.toMatchObject({ code: 'AI_BUSY' });
    await expect(service.acquire('user:u1')).resolves.toBeDefined(); // TTL freed it for the next request
    const other = await service.acquire('user:u2');
    await other.release();
    await expect(other.renew()).rejects.toMatchObject({ code: 'AI_BUSY' });
  });

  it('loses the lease when the store no longer holds this token', async () => {
    const { store, held } = memoryStore();
    const service = new AiLeaseService(config, store);
    const lease = await service.acquire('user:u1');
    held.clear();
    await expect(lease.renew()).rejects.toMatchObject({ code: 'AI_BUSY' });
  });

  it('fails closed with a sanitized AI_UNAVAILABLE when the store is down, and swallows release errors', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { store } = memoryStore();
      const down = new AiLeaseService(config, { ...store, acquire: vi.fn().mockRejectedValue(new Error('redis://:secret@host')) });
      await expect(down.acquire('user:u1')).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: 'AI_UNAVAILABLE' });
      const flaky = new AiLeaseService(config, { ...store, release: vi.fn().mockRejectedValue(new Error('secret')) });
      const lease = await flaky.acquire('user:u2');
      await expect(lease.release()).resolves.toBeUndefined();
      expect(JSON.stringify([error.mock.calls, warn.mock.calls])).not.toContain('secret');
    } finally { error.mockRestore(); warn.mockRestore(); }
  });

  it('closes the store on shutdown', async () => {
    const { store } = memoryStore();
    await new AiLeaseService(config, store).onModuleDestroy();
    expect(store.close).toHaveBeenCalledOnce();
  });
});
