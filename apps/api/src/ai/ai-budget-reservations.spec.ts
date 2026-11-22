import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import {
  AiBudgetReservations, RESERVE_DEFAULT_TTL_MS, RedisBudgetStore, type AiBudgetScope,
} from './ai-budget-reservations';
import { AiError } from './ai.errors';

const redis = vi.hoisted(() => ({ eval: vi.fn(), get: vi.fn(), on: vi.fn(), quit: vi.fn(), disconnect: vi.fn(), ctor: vi.fn() }));
vi.mock('ioredis', () => ({
  Redis: class { constructor(...args: unknown[]) { redis.ctor(...args); } eval = redis.eval; get = redis.get; on = redis.on; quit = redis.quit; disconnect = redis.disconnect; },
}));

/** A scope whose recorded spend the test controls (`spent.value`), and whose reads are counted. */
function scope(name: string, ceiling: bigint, spent = { value: 0n }): AiBudgetScope & { spent: { value: bigint }; reads: ReturnType<typeof vi.fn> } {
  const reads = vi.fn(async () => spent.value);
  return { name, ceiling, recorded: reads, spent, reads };
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ok', (e: AiError) => e.code);

describe('AiBudgetReservations', () => {
  let store: MemoryBudgetStore;
  let service: AiBudgetReservations;
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store = new MemoryBudgetStore();
    service = new AiBudgetReservations(store);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('passes when recorded spend + other reserves + this worst case equals the ceiling, refuses one micro-USD above, and holds the reserve', async () => {
    const app = scope('app', 100n, { value: 40n });
    await expect(service.reserve([app], 61n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    expect(store.reserved('app')).toBe(0n);
    const first = await service.reserve([app], 60n);
    expect(store.reserved('app')).toBe(60n);
    // The recorded 40 and the live 60 already fill the ceiling: nothing else fits, not even 1.
    await expect(service.reserve([app], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    await first.release();
    await expect(service.reserve([app], 1n)).resolves.toBeDefined();
  });

  it('a zero ceiling refuses everything, and an unreadable recorded spend fails closed with nothing reserved', async () => {
    await expect(service.reserve([scope('app', 0n)], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    const broken: AiBudgetScope = { name: 'app', ceiling: 100n, recorded: async () => { throw new AiError('AI_ACCOUNTING_FAILED'); } };
    await expect(service.reserve([broken], 1n)).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
    expect(store.reserved('app')).toBe(0n);
  });

  it('reserves in every scope atomically, or in none: one scope over its ceiling leaves the others untouched', async () => {
    const app = scope('app', 1_000n);
    const chat = scope('chat', 50n, { value: 45n });
    const vendor = scope('capture:vendor:v1', 1_000n);
    await expect(service.reserve([app, chat, vendor], 10n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    expect([store.reserved('app'), store.reserved('chat'), store.reserved('capture:vendor:v1')]).toEqual([0n, 0n, 0n]);
    const held = await service.reserve([app, chat, vendor], 5n);
    expect([store.reserved('app'), store.reserved('chat'), store.reserved('capture:vendor:v1')]).toEqual([5n, 5n, 5n]);
    expect(store.vendorScopes).toBe(1);
    await held.release();
    expect([store.reserved('app'), store.reserved('chat'), store.reserved('capture:vendor:v1')]).toEqual([0n, 0n, 0n]);
    expect(store.vendorScopes).toBe(0);
  });

  it('keeps scopes apart: a reserve in the vendor scope of one vendor does not count against another vendor', async () => {
    const one = scope('capture:vendor:v1', 10n);
    const two = scope('capture:vendor:v2', 10n);
    await service.reserve([one], 10n);
    await expect(service.reserve([one], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    await expect(service.reserve([two], 10n)).resolves.toBeDefined();
  });

  it('release is idempotent, and never throws when the store fails (the TTL frees the reserve)', async () => {
    const app = scope('app', 100n);
    const held = await service.reserve([app], 30n);
    const release = vi.spyOn(store, 'release');
    await held.release(); await held.release();
    expect(release).toHaveBeenCalledOnce();
    const second = await service.reserve([app], 30n);
    release.mockRejectedValueOnce(new Error('connection lost'));
    await expect(second.release()).resolves.toBeUndefined();
    expect(store.reserved('app')).toBe(30n); // still held in the (down) store until its TTL
  });

  describe('resize (capture: output-only before the count, the counted prompt after)', () => {
    it('replaces the reserve, checking the new size against the OTHER reserves only, not against the call\'s own old one', async () => {
      const app = scope('app', 100n);
      const held = await service.reserve([app], 40n);
      await held.resize(100n); // 40 own + 60 free: fits because the own 40 is not counted twice
      expect(store.reserved('app')).toBe(100n);
      await held.resize(70n); // a shrink frees capacity
      expect(store.reserved('app')).toBe(70n);
      await expect(service.reserve([app], 31n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      await expect(service.reserve([app], 30n)).resolves.toBeDefined();
    });
    it('is refused when others hold the headroom, and then the old reserve stays until release', async () => {
      const app = scope('app', 100n);
      const first = await service.reserve([app], 40n);
      await service.reserve([app], 50n);
      await expect(first.resize(51n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(store.reserved('app')).toBe(90n);
      await first.release();
      expect(store.reserved('app')).toBe(50n);
    });
    it('re-reads the recorded spend of every scope at each resize, and a resize after release is refused', async () => {
      const app = scope('app', 100n); const vendor = scope('capture:vendor:v1', 100n);
      const held = await service.reserve([app, vendor], 10n);
      expect(app.reads).toHaveBeenCalledTimes(1);
      vendor.spent.value = 95n;
      await expect(held.resize(10n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect([app.reads.mock.calls.length, vendor.reads.mock.calls.length]).toEqual([2, 2]);
      await held.release();
      await expect(held.resize(1n)).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(store.reserved('app')).toBe(0n);
    });
  });

  describe('TTL (a crashed process must not leak a reserve forever)', () => {
    it('a reserve expires after its TTL, is pruned by the next check, and never before it', async () => {
      vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
      const app = scope('app', 100n);
      await service.reserve([app], 100n, 60_000); // the holder "crashes": no release
      vi.advanceTimersByTime(59_999);
      await expect(service.reserve([app], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      vi.advanceTimersByTime(1);
      const fresh = await service.reserve([app], 100n, 60_000);
      expect(store.reserved('app')).toBe(100n); // only the new one is live
      await fresh.release();
    });
    it('a resize extends the expiry', async () => {
      vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
      const app = scope('app', 100n);
      const held = await service.reserve([app], 10n, 60_000);
      vi.advanceTimersByTime(50_000);
      await held.resize(100n);
      vi.advanceTimersByTime(50_000);
      await expect(service.reserve([app], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    });
    it('defaults to ten minutes', async () => {
      vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
      const app = scope('app', 10n);
      await service.reserve([app], 10n);
      expect(RESERVE_DEFAULT_TTL_MS).toBe(600_000);
      vi.advanceTimersByTime(RESERVE_DEFAULT_TTL_MS - 1);
      expect(store.reserved('app')).toBe(10n);
      vi.advanceTimersByTime(1);
      expect(store.reserved('app')).toBe(0n);
    });
  });

  it('keys reserves per UTC month: last month\'s reserve never counts against the new month', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-31T23:59:30Z'));
    const app = scope('app', 10n);
    await service.reserve([app], 10n, 3_600_000);
    vi.setSystemTime(new Date('2026-11-01T00:00:30Z'));
    await expect(service.reserve([app], 10n, 3_600_000)).resolves.toBeDefined();
    await expect(service.reserve([app], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
  });

  describe('concurrency', () => {
    it('many concurrent reserves never exceed the ceiling: exactly as many pass as fit', async () => {
      const app = scope('app', 1_000n, { value: 100n });
      const results = await Promise.all(Array.from({ length: 40 }, () => codeOf(service.reserve([app], 100n))));
      expect(results.filter((r) => r === 'ok')).toHaveLength(9); // 100 recorded + 9 x 100 = 1 000
      expect(results.filter((r) => r === 'AI_BUDGET_EXCEEDED')).toHaveLength(31);
      expect(store.reserved('app')).toBe(900n);
    });
    it('concurrent multi-scope reserves respect the tightest scope, and no refused call leaves a partial reserve behind', async () => {
      const app = scope('app', 10_000n); const chat = scope('chat', 300n);
      const results = await Promise.all(Array.from({ length: 12 }, () => codeOf(service.reserve([app, chat], 100n))));
      expect(results.filter((r) => r === 'ok')).toHaveLength(3);
      expect([store.reserved('app'), store.reserved('chat')]).toEqual([300n, 300n]);
    });
    it('two processes (two services on one store) see each other\'s reserves', async () => {
      const other = new AiBudgetReservations(store);
      const app = scope('app', 100n);
      const results = await Promise.all([codeOf(service.reserve([app], 60n)), codeOf(other.reserve([app], 60n))]);
      expect(results.sort()).toEqual(['AI_BUDGET_EXCEEDED', 'ok']);
    });
    it('a reserve and release churn does not lose reserves: after every call released, the ledger is empty', async () => {
      const app = scope('app', 500n);
      await Promise.all(Array.from({ length: 30 }, async () => {
        const held = await service.reserve([app], 100n).catch(() => undefined);
        await held?.release();
      }));
      expect(store.reserved('app')).toBe(0n);
    });
  });

  describe('the recorded spend is read outside the atomic step: it is never under-counted', () => {
    it('re-reads the spend when a release landed between the epoch read and the script (the stale-epoch retry)', async () => {
      // Call X holds 60 of 100. A checker reads the spend (0: X has no row yet). Then X writes its row (spend 60) and releases.
      // Without the epoch the checker's script would see neither the stale spend nor the reserve and pass at 60 + 60 > 100.
      const app = scope('app', 100n);
      const x = await service.reserve([app], 60n);
      let first = true;
      const checker: AiBudgetScope = { name: 'app', ceiling: 100n, recorded: async () => {
        const seen = app.spent.value;
        if (first) { first = false; app.spent.value = 60n; await x.release(); } // X's row, then X's release, after this read
        return seen;
      } };
      await expect(service.reserve([checker], 60n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(store.reserved('app')).toBe(0n);
    });
    it('retries with a fresh spend and then passes when the freed capacity is real', async () => {
      const app = scope('app', 100n);
      const x = await service.reserve([app], 60n);
      let first = true;
      const checker: AiBudgetScope = { name: 'app', ceiling: 100n, recorded: async () => {
        const seen = app.spent.value;
        if (first) { first = false; await x.release(); } // X failed before any row: capacity is genuinely free
        return seen;
      } };
      await expect(service.reserve([checker], 60n)).resolves.toBeDefined();
    });
    it('gives up closed (AI_ACCOUNTING_FAILED) when the epoch keeps moving, and frees what it may have taken', async () => {
      const stale = vi.spyOn(store, 'reserve').mockResolvedValue('stale');
      const release = vi.spyOn(store, 'release');
      await expect(service.reserve([scope('app', 100n)], 1n)).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(stale).toHaveBeenCalledTimes(5);
      expect(release).toHaveBeenCalledOnce();
    });
    it('a refused check followed by a released-and-booked call double counts at worst: the row and a still-live reserve both count', async () => {
      const app = scope('app', 100n);
      const x = await service.reserve([app], 50n);
      app.spent.value = 50n; // X's row is written, X has not released yet: counted twice
      await expect(service.reserve([app], 1n)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' }); // 50 + 50 + 1 > 100: safe side
      await x.release();
      await expect(service.reserve([app], 50n)).resolves.toBeDefined(); // once released, the row alone is counted
    });
  });

  describe('when the store is down (Redis outage)', () => {
    it.each(['epoch', 'reserve'] as const)('fails closed with AI_ACCOUNTING_FAILED when %s throws, and never leaks the error text', async (method) => {
      vi.spyOn(store, method).mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
      const error: unknown = await service.reserve([scope('app', 100n)], 1n).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(AiError);
      expect(error).toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(JSON.stringify(error)).not.toContain('ECONNREFUSED');
      expect(Logger.prototype.error).toHaveBeenCalledWith({ code: 'AI_BUDGET_STORE_FAILED' });
    });
    it('fails a resize closed too, and keeps the old reserve for the release', async () => {
      const app = scope('app', 100n);
      const held = await service.reserve([app], 10n);
      vi.spyOn(store, 'reserve').mockRejectedValue(new Error('down'));
      await expect(held.resize(20n)).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(store.reserved('app')).toBe(10n);
    });
    it('closes the store on module destroy and ignores a failing close', async () => {
      const close = vi.spyOn(store, 'close').mockRejectedValue(new Error('x'));
      await expect(service.onModuleDestroy()).resolves.toBeUndefined();
      expect(close).toHaveBeenCalledOnce();
    });
  });
});

describe('MemoryBudgetStore (the stand-in has the Redis scripts\' semantics)', () => {
  const key = 'k:app';
  const request = (over: Partial<Parameters<MemoryBudgetStore['reserve']>[0]> = {}) => ({
    id: 'a', amount: 10n, nowMs: 1_000, expiresAtMs: 2_000, epochKey: 'e', epoch: '0', scopes: [{ key, allowance: 100n }], ...over,
  });
  it('refuses on a stale epoch without touching the ledger, and bumps the epoch on release and on a shrink only', async () => {
    const store = new MemoryBudgetStore();
    expect(await store.reserve(request({ epoch: '7' }))).toBe('stale');
    expect(store.reserved('app', 1_000)).toBe(0n);
    expect(await store.reserve(request())).toBe('reserved');
    expect(await store.epoch('e')).toBe('0'); // a reserve does not bump
    expect(await store.reserve(request({ amount: 20n }))).toBe('reserved'); // growth does not bump
    expect(await store.epoch('e')).toBe('0');
    expect(await store.reserve(request({ amount: 5n }))).toBe('reserved'); // a shrink does
    expect(await store.epoch('e')).toBe('1');
    await store.release('e', [key], 'a');
    expect(await store.epoch('e')).toBe('2');
  });
});

describe('RedisBudgetStore (command shape; the Lua itself needs a real Redis, see the report)', () => {
  beforeEach(() => { vi.clearAllMocks(); redis.quit.mockResolvedValue('OK'); });

  it('connects lazily with the lease store\'s settings and reads the epoch (missing = 0)', async () => {
    const store = new RedisBudgetStore('redis://x:6379');
    expect(redis.ctor).not.toHaveBeenCalled();
    redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce('4');
    expect(await store.epoch('e')).toBe('0');
    expect(await store.epoch('e')).toBe('4');
    expect(redis.ctor).toHaveBeenCalledOnce();
    expect(redis.ctor).toHaveBeenCalledWith('redis://x:6379', { lazyConnect: true, maxRetriesPerRequest: 1, commandTimeout: 2_000, connectTimeout: 2_000 });
  });
  it('passes the epoch key and every scope key as KEYS, and id, amounts, times, epoch and one allowance per scope as ARGV; maps 1/0/2', async () => {
    const store = new RedisBudgetStore('redis://x:6379');
    redis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    const input = { id: 'r1', amount: 7n, nowMs: 1_000, expiresAtMs: 61_000, epochKey: 'e', epoch: '3',
      scopes: [{ key: 'k:app', allowance: 11n }, { key: 'k:chat', allowance: 22n }] };
    expect(await store.reserve(input)).toBe('reserved');
    const call = redis.eval.mock.calls[0]!;
    expect(call.slice(1)).toEqual([3, 'e', 'k:app', 'k:chat', 'r1', '7', '1000', '61000', '3', '11', '22']);
    expect(String(call[0])).toContain("redis.call('hgetall'");
    expect(await store.reserve(input)).toBe('refused');
    expect(await store.reserve(input)).toBe('stale');
    await store.release('e', ['k:app', 'k:chat'], 'r1');
    expect(redis.eval.mock.calls[3]!.slice(1)).toEqual([3, 'e', 'k:app', 'k:chat', 'r1']);
  });
  it('closes the client it opened and tolerates a failing quit', async () => {
    const store = new RedisBudgetStore('redis://x:6379');
    await store.close(); expect(redis.quit).not.toHaveBeenCalled();
    redis.get.mockResolvedValue('0'); await store.epoch('e');
    redis.quit.mockRejectedValueOnce(new Error('x'));
    await store.close();
    expect(redis.disconnect).toHaveBeenCalledOnce();
  });
});
