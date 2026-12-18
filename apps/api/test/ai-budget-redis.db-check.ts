/**
 * P0 merge review B4: `RedisBudgetStore` (the shared ledger of in-flight AI reserves) against a real Redis: the reserve and
 * release scripts, and the read-only `held` the look-ahead uses (`AiBudgetReservations.inFlight`, `AiClient.captureCeilings`):
 * live entries summed per scope in the order given, expired and malformed entries ignored, nothing written, a release back to 0.
 *
 * Opt-in, like the other db-checks: skipped unless AI_BUDGET_REDIS_CHECK_URL names a throwaway Redis on localhost that is EMPTY
 * when the file starts (it refuses anything else, so it can never touch a shared or live ledger). For example:
 *   docker run -d --rm --name ai-budget-check-valkey -p 127.0.0.1:6491:6379 valkey/valkey:8-alpine
 *   AI_BUDGET_REDIS_CHECK_URL=redis://127.0.0.1:6491/0 pnpm --filter @keyif/api test:ai-budget-redis:reviewed
 *   docker rm -f ai-budget-check-valkey
 * Every scope name carries this run's id; the file deletes its own keys afterwards.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiBudgetReservations, RedisBudgetStore, type AiBudgetScope } from '../src/ai/ai-budget-reservations';

const url = process.env.AI_BUDGET_REDIS_CHECK_URL ?? '';
const local = /^redis:\/\/(localhost|127\.0\.0\.1):\d+(\/\d+)?$/.test(url);
const run = randomUUID().slice(0, 8);
const month = (() => { const now = new Date(); return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`; })();
const key = (scope: string) => `keyif:ai:budget:${month}:${scope}`;
const scope = (name: string, ceiling: bigint, recorded = 0n): AiBudgetScope => ({ name: `check-${run}:${name}`, ceiling, recorded: async () => recorded });

describe.skipIf(!local)('RedisBudgetStore against a real Redis (P0 merge review B4)', () => {
  let raw: Redis;
  let store: RedisBudgetStore;
  let ledger: AiBudgetReservations;

  beforeAll(async () => {
    raw = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await raw.connect();
    // A throwaway Redis only: refuse one that already holds anything.
    expect(await raw.dbsize()).toBe(0);
    store = new RedisBudgetStore(url);
    ledger = new AiBudgetReservations(store);
  });
  afterAll(async () => {
    if (raw) {
      const keys = await raw.keys(`keyif:ai:budget:${month}:check-${run}:*`);
      if (keys.length > 0) await raw.del(...keys);
      await raw.quit();
    }
    await store?.close();
  });

  it('held: the live reserves per scope, in the order given; 0 for a scope with none; writes nothing', async () => {
    const [a, b, c] = [scope('a', 1_000_000n), scope('b', 1_000_000n), scope('c', 1_000_000n)];
    const first = await ledger.reserve([a, b], 300n, 60_000);
    const second = await ledger.reserve([b], 50n, 60_000);
    const keys = [key(c.name), key(b.name), key(a.name)];
    const before = await Promise.all(keys.map((k) => raw.hgetall(k)));
    expect(await store.held(keys, Date.now())).toEqual([0n, 350n, 300n]);
    expect(await Promise.all(keys.map((k) => raw.hgetall(k)))).toEqual(before);
    // A release takes the entry out of every scope: back to 0.
    await first.release();
    expect(await store.held(keys, Date.now())).toEqual([0n, 50n, 0n]);
    await second.release();
    expect(await store.held(keys, Date.now())).toEqual([0n, 0n, 0n]);
  });

  it('held: an entry past its expiry, or one that is not "amount|expiresAtMs", is not counted (and not pruned by the read)', async () => {
    const d = scope('d', 1_000_000n);
    const now = Date.now();
    await raw.hset(key(d.name), 'live', `700|${now + 60_000}`, 'expired', `900|${now - 1}`, 'at-now', `40|${now}`, 'bad', 'not-a-reserve', 'neg', `-5|${now + 60_000}`);
    expect(await store.held([key(d.name)], now)).toEqual([700n]);
    expect(await raw.hlen(key(d.name))).toBe(5);
    // The reserve script prunes what has expired (and the malformed entry) when it next runs on the scope.
    const held = await ledger.reserve([d], 1n, 60_000);
    expect(await raw.hkeys(key(d.name))).toEqual(expect.arrayContaining(['live']));
    expect(await raw.hexists(key(d.name), 'expired')).toBe(0);
    expect(await raw.hexists(key(d.name), 'bad')).toBe(0);
    expect(await store.held([key(d.name)], Date.now())).toEqual([701n]);
    await held.release();
  });

  it('inFlight through the real store: the recorded spend and the live reserves of each scope; a reserve over the ceiling is refused', async () => {
    const e = scope('e', 1_000n, 400n);
    const f = scope('f', 10_000n, 0n);
    const held = await ledger.reserve([e, f], 500n, 60_000);
    expect(await ledger.inFlight([e, f])).toEqual([{ recorded: 400n, held: 500n }, { recorded: 0n, held: 500n }]);
    // 400 recorded + 500 held + 101 > 1000: refused, and nothing is added.
    await expect(ledger.reserve([e, f], 101n, 60_000)).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    expect(await ledger.inFlight([e, f])).toEqual([{ recorded: 400n, held: 500n }, { recorded: 0n, held: 500n }]);
    // A resize replaces the call's own reserve (it is not counted against itself).
    await held.resize(600n);
    expect((await ledger.inFlight([e]))[0]!.held).toBe(600n);
    await held.release();
    expect(await ledger.inFlight([e, f])).toEqual([{ recorded: 400n, held: 0n }, { recorded: 0n, held: 0n }]);
  });
});
