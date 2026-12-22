import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { AiError } from './ai.errors';

/**
 * One shared ledger of in-flight worst-case reserves, so every monthly budget check is atomic across API processes and across
 * concurrent calls. The recorded spend stays in Postgres (`ai_calls`); this ledger holds only what calls that passed a check
 * may still spend and have not yet booked (their row is written, or they failed). A check passes when, for every scope the call
 * touches, `recorded spend + live reserves of other calls + this call's worst case <= ceiling`, and on success the reserve is
 * added to all those scopes in the same atomic step. Before this ledger the whole-app and chat checks reserved nothing (N
 * concurrent calls passed on the same headroom) and the capture tally (`CaptureReserves`) covered one process only.
 *
 * Scopes are named by the caller (`app`, `chat`, `capture`, `capture:vendor:<id>`, `capture:build`) and keyed per UTC month, so
 * a month's keys never carry into the next one.
 *
 * Crash safety: every reserve carries an expiry (`ttlMs`). A process that dies between reserve and release leaks its reserve
 * only until then; expired entries are pruned by the next script run. The TTL must outlive the call (deadline plus the ledger
 * write), otherwise a live call could lose its reserve and the budget would be under-counted: callers size it from their
 * deadline.
 *
 * What the ledger can not do alone: the recorded spend is read from Postgres, outside the atomic script. Two orderings can
 * go wrong there, and they are closed differently:
 *  - A row written after the read while its call's reserve is still live is counted twice (row and reserve). That is safe
 *    (it errs towards refusing) and is the only double count; the reserve is released after the row.
 *  - A call that writes its row AND releases between this check's spend read and its script run would be counted nowhere
 *    (neither in the stale read nor in the live reserves): an under-count. Every release (and every shrink) therefore bumps a
 *    per-month epoch; the check reads the epoch BEFORE the spend and the script refuses to run when the epoch moved ("stale"),
 *    so the check re-reads the spend and tries again (`MAX_ATTEMPTS`). Whatever was released before the epoch read has its
 *    row in the spend read; whatever is released after makes the epoch differ.
 *
 * Known remaining edges: a call that straddles UTC midnight keeps its reserve in the old month's keys, so a call that starts
 * just after midnight does not see it (at most one in-flight worst case per scope, once a month); sums use Lua doubles, exact
 * far beyond any micro-USD ceiling (2^53 micro-USD is about 9 billion USD); one Redis (no cluster): the script touches several
 * keys.
 */
export interface AiBudgetScope {
  /** `app`, `chat`, `capture`, `capture:vendor:<id>` or `capture:build`; part of the Redis key. */
  readonly name: string;
  /** The month's ceiling for this scope, micro-USD. 0 refuses everything. */
  readonly ceiling: bigint;
  /** The recorded spend of this scope in the current UTC month (a Postgres read; its failure fails the check closed). */
  readonly recorded: () => Promise<bigint>;
}

export interface AiBudgetReservation {
  /**
   * Replaces this reserve by `amount` in every scope, with the same check as the first one (the call's own old reserve is not
   * counted against it). On `AI_BUDGET_EXCEEDED` the old reserve stays until `release`.
   */
  resize(amount: bigint): Promise<void>;
  /** Idempotent and never throws; the TTL frees the reserve if the store is down. Call it after the ledger row was written. */
  release(): Promise<void>;
}

export interface AiBudgetStoreReserve {
  /** The reservation id; reserving again with the same id replaces that entry. */
  readonly id: string;
  readonly amount: bigint;
  readonly nowMs: number;
  readonly expiresAtMs: number;
  readonly epochKey: string;
  /** The epoch read before the spend; the script runs only if it is still current. */
  readonly epoch: string;
  /** Per scope: the most the OTHER live reserves may total for this call to fit (`ceiling - recorded - amount`, never negative). */
  readonly scopes: readonly { readonly key: string; readonly allowance: bigint }[];
}
export type AiBudgetStoreResult = 'reserved' | 'refused' | 'stale';

/** Storage seam so tests need no Redis. `reserve` and `release` must each be atomic (one Lua script in Redis). */
export interface AiBudgetStore {
  epoch(epochKey: string): Promise<string>;
  reserve(request: AiBudgetStoreReserve): Promise<AiBudgetStoreResult>;
  release(epochKey: string, keys: readonly string[], id: string): Promise<void>;
  /** Read only: the sum of the live (unexpired at `nowMs`) reserves of each scope key, in the order given. Writes nothing. */
  held(keys: readonly string[], nowMs: number): Promise<bigint[]>;
  close(): Promise<void>;
}
export const AI_BUDGET_STORE = Symbol('AI_BUDGET_STORE');

/**
 * KEYS[1] epoch key, KEYS[2..] scope hashes (field = reservation id, value = "amount|expiresAtMs").
 * ARGV: 1 id, 2 amount, 3 nowMs, 4 expiresAtMs, 5 expected epoch, 6.. one allowance per scope. Returns 1 reserved, 0 refused, 2 stale.
 * Prunes expired entries, sums the other live reserves per scope, and writes the entry to every scope only if all fit.
 * The key's own expiry is garbage collection only (entries expire by their own timestamp), with a minute of slack for clock skew.
 * A replacement by a smaller amount frees capacity, so it bumps the epoch like a release does.
 */
const RESERVE_SCRIPT = `
if (redis.call('get', KEYS[1]) or '0') ~= ARGV[5] then return 2 end
local now = tonumber(ARGV[3])
local previous = 0
for i = 2, #KEYS do
  local others = 0
  local entries = redis.call('hgetall', KEYS[i])
  for j = 1, #entries, 2 do
    local amount, expires = string.match(entries[j + 1], '^(%d+)|(%d+)$')
    if (not amount) or tonumber(expires) <= now then
      redis.call('hdel', KEYS[i], entries[j])
    elseif entries[j] == ARGV[1] then
      previous = math.max(previous, tonumber(amount))
    else
      others = others + tonumber(amount)
    end
  end
  if others > tonumber(ARGV[4 + i]) then return 0 end
end
local value = ARGV[2] .. '|' .. ARGV[4]
for i = 2, #KEYS do
  redis.call('hset', KEYS[i], ARGV[1], value)
  redis.call('pexpireat', KEYS[i], tonumber(ARGV[4]) + 60000)
end
if previous > tonumber(ARGV[2]) then
  redis.call('incr', KEYS[1])
  redis.call('pexpire', KEYS[1], 5184000000)
end
return 1`;
/** KEYS as above; ARGV[1] is the id. Drops the entry from every scope and bumps the epoch (capacity was freed). */
const RELEASE_SCRIPT = `
for i = 2, #KEYS do redis.call('hdel', KEYS[i], ARGV[1]) end
redis.call('incr', KEYS[1])
redis.call('pexpire', KEYS[1], 5184000000)
return 1`;

/** Lazily connected, so API start-up and CI never need Redis for this feature. Any Redis failure fails closed (see the service). */
export class RedisBudgetStore implements AiBudgetStore {
  private client?: Redis;
  constructor(private readonly url: string) {}

  private redis(): Redis {
    if (!this.client) {
      const client = new Redis(this.url, { lazyConnect: true, maxRetriesPerRequest: 1, commandTimeout: 2_000, connectTimeout: 2_000 });
      client.on('error', () => undefined); // surfaced per command; an unhandled 'error' event would crash the process
      this.client = client;
    }
    return this.client;
  }

  async epoch(epochKey: string): Promise<string> {
    return (await this.redis().get(epochKey)) ?? '0';
  }
  async reserve(request: AiBudgetStoreReserve): Promise<AiBudgetStoreResult> {
    const keys = request.scopes.map((scope) => scope.key);
    const result = Number(await this.redis().eval(
      RESERVE_SCRIPT, 1 + keys.length, request.epochKey, ...keys,
      request.id, String(request.amount), String(request.nowMs), String(request.expiresAtMs), request.epoch,
      ...request.scopes.map((scope) => String(scope.allowance)),
    ));
    return result === 1 ? 'reserved' : result === 2 ? 'stale' : 'refused';
  }
  async release(epochKey: string, keys: readonly string[], id: string): Promise<void> {
    await this.redis().eval(RELEASE_SCRIPT, 1 + keys.length, epochKey, ...keys, id);
  }
  async held(keys: readonly string[], nowMs: number): Promise<bigint[]> {
    const redis = this.redis();
    const sums: bigint[] = [];
    // Plain reads, one per scope: a look-ahead needs no atomicity (it reserves nothing; the real check is the reserve script).
    for (const key of keys) {
      let sum = 0n;
      for (const value of await redis.hvals(key)) {
        const match = /^(\d+)\|(\d+)$/.exec(value);
        if (match && Number(match[2]) > nowMs) sum += BigInt(match[1]!);
      }
      sums.push(sum);
    }
    return sums;
  }
  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    if (client) await client.quit().catch(() => client.disconnect());
  }
}

/**
 * How long a reserve lives when the caller names no TTL. Callers pass their deadline plus `RESERVE_TTL_MARGIN_MS`; a call that
 * outlives its TTL is no longer reserved for (see the class doc), which the deadline makes impossible.
 */
export const RESERVE_DEFAULT_TTL_MS = 10 * 60_000;
/** Added to a call's deadline: covers the ledger write and the release after the call, and clock skew between processes. */
export const RESERVE_TTL_MARGIN_MS = 5 * 60_000;
/** Stale-epoch retries of one check. Each retry needs a release to have landed in between, so this is never reached in practice. */
const MAX_ATTEMPTS = 5;

function scopeKey(month: string, scope: string): string {
  return `keyif:ai:budget:${month}:${scope}`;
}

function utcMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

@Injectable()
export class AiBudgetReservations implements OnModuleDestroy {
  private readonly logger = new Logger(AiBudgetReservations.name);
  constructor(@Inject(AI_BUDGET_STORE) private readonly store: AiBudgetStore) {}

  /**
   * Checks every scope and, if all fit, reserves `amount` in all of them atomically (or in none). Rejects with
   * `AI_BUDGET_EXCEEDED` when a scope would cross its ceiling, with `AI_ACCOUNTING_FAILED` when the store is down (fail closed,
   * like an unreadable spend: a call that can not be accounted for is not made) or a spend read fails.
   */
  async reserve(scopes: readonly AiBudgetScope[], amount: bigint, ttlMs: number = RESERVE_DEFAULT_TTL_MS): Promise<AiBudgetReservation> {
    const id = randomUUID();
    const month = utcMonth(new Date());
    const epochKey = `keyif:ai:budget-epoch:${month}`;
    const keys = scopes.map((scope) => scopeKey(month, scope.name));
    const store = this.store;
    const logger = this.logger;

    const place = async (next: bigint): Promise<void> => {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        // The epoch first, the spend second: see the class doc.
        const epoch = await this.guard(() => store.epoch(epochKey));
        const recorded = await Promise.all(scopes.map((scope) => scope.recorded()));
        const allowances = scopes.map((scope, i) => scope.ceiling - recorded[i]! - next);
        if (allowances.some((allowance) => allowance < 0n)) throw new AiError('AI_BUDGET_EXCEEDED');
        const nowMs = Date.now();
        const result = await this.guard(() => store.reserve({
          id, amount: next, nowMs, expiresAtMs: nowMs + ttlMs, epochKey, epoch,
          scopes: scopes.map((scope, i) => ({ key: keys[i]!, allowance: allowances[i]! > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : allowances[i]! })),
        }));
        if (result === 'reserved') return;
        if (result === 'refused') throw new AiError('AI_BUDGET_EXCEEDED');
      }
      logger.error({ code: 'AI_BUDGET_STORE_STALE' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    };

    try {
      await place(amount);
    } catch (error) {
      // The script may have run although its answer was lost: free it now rather than at the TTL (best effort, never throws).
      if (error instanceof AiError && error.code === 'AI_ACCOUNTING_FAILED') await store.release(epochKey, keys, id).catch(() => undefined);
      throw error;
    }
    let released = false;
    return {
      resize: async (next) => {
        if (released) throw new AiError('AI_ACCOUNTING_FAILED');
        await place(next);
      },
      release: async () => {
        if (released) return;
        released = true;
        try {
          await store.release(epochKey, keys, id);
        } catch {
          // The TTL frees it; never mask the caller's real outcome.
          logger.warn({ code: 'AI_BUDGET_RELEASE_FAILED' });
        }
      },
    };
  }

  /**
   * A look-ahead (P0 merge; it replaces the in-process `CaptureReserves` tally the capture runners read): per scope, the
   * recorded spend and the live reserves of all calls in flight, in every process. It reserves nothing, so its answer can be
   * outdated by the time the caller acts; the binding check is still `reserve`. The reserves are read BEFORE the spend: a call
   * that books its row and releases between the two reads is then counted in both (the refusing side), never in neither.
   * Fails like `reserve` does: `AI_ACCOUNTING_FAILED` when the store or a spend read is down.
   */
  async inFlight(scopes: readonly AiBudgetScope[]): Promise<{ recorded: bigint; held: bigint }[]> {
    const month = utcMonth(new Date());
    const held = await this.guard(() => this.store.held(scopes.map((scope) => scopeKey(month, scope.name)), Date.now()));
    const recorded = await Promise.all(scopes.map((scope) => scope.recorded()));
    return scopes.map((_, i) => ({ recorded: recorded[i]!, held: held[i] ?? 0n }));
  }

  /** A store failure is sanitised and fails closed, like the lease store, but as an accounting failure (the check itself failed). */
  private async guard<R>(run: () => Promise<R>): Promise<R> {
    try {
      return await run();
    } catch {
      this.logger.error({ code: 'AI_BUDGET_STORE_FAILED' });
      throw new AiError('AI_ACCOUNTING_FAILED');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.store.close().catch(() => undefined);
  }
}
