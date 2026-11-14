import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { AiError } from './ai.errors';

/**
 * S-3: one provider-spending request per user at a time. Without it a user with one credit (or a premium user) could fire
 * N concurrent requests, each passing the allowance preflight and each paying for a provider call while only one is debited.
 */
export interface AiLease {
  /** `user:<id>` or `vendor:<id>`. A call may only use a lease of its own subject. */
  readonly subject: string;
  /**
   * OC-10a part 5: how long this lease lives after it is taken or renewed. Every lease of `AiLeaseService` carries it; a capture
   * call under a caller-owned lease is held to it (a lease without it, as in a test double, is held to its scope's TTL).
   */
  readonly ttlMs?: number;
  /** Extends the lease; throws `AI_BUSY` when it expired or was lost, so the caller stops spending. */
  renew(): Promise<void>;
  /** Idempotent and never throws. */
  release(): Promise<void>;
}

/** Storage seam so tests (and a future in-process fallback) need no Redis. Values are compared by token. */
export interface AiLeaseStore {
  acquire(key: string, token: string, ttlMs: number): Promise<boolean>;
  renew(key: string, token: string, ttlMs: number): Promise<boolean>;
  release(key: string, token: string): Promise<void>;
  close(): Promise<void>;
}
export const AI_LEASE_STORE = Symbol('AI_LEASE_STORE');
/** The longest a lease may live without renewal, whatever asks for it (the env schema's own cap on AI_LEASE_TTL_SECONDS). */
export const MAX_LEASE_TTL_SECONDS = 900;

const RENEW_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0`;
const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

/** Lazily connected, so API start-up and CI never need Redis for this feature. Any Redis failure fails closed. */
export class RedisLeaseStore implements AiLeaseStore {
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

  async acquire(key: string, token: string, ttlMs: number): Promise<boolean> {
    return (await this.redis().set(key, token, 'PX', ttlMs, 'NX')) === 'OK';
  }
  async renew(key: string, token: string, ttlMs: number): Promise<boolean> {
    return Number(await this.redis().eval(RENEW_SCRIPT, 1, key, token, String(ttlMs))) === 1;
  }
  async release(key: string, token: string): Promise<void> {
    await this.redis().eval(RELEASE_SCRIPT, 1, key, token);
  }
  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    if (client) await client.quit().catch(() => client.disconnect());
  }
}

@Injectable()
export class AiLeaseService implements OnModuleDestroy {
  private readonly logger = new Logger(AiLeaseService.name);
  constructor(private readonly config: AppConfigService, @Inject(AI_LEASE_STORE) private readonly store: AiLeaseStore) {}

  /**
   * Rejects with `AI_BUSY` when another request of this subject is in flight, `AI_UNAVAILABLE` when the store is down.
   * OC-10a part 5: `ttlSeconds` is the lease's own TTL (a scope's, `AI_LEASE_SCOPES`); without it the global
   * `AI_LEASE_TTL_SECONDS`, as before. A renewal extends by the same TTL the lease was taken with.
   */
  async acquire(subject: string, options: { ttlSeconds?: number } = {}): Promise<AiLease> {
    const ttlSeconds = options.ttlSeconds ?? this.config.ai.leaseTtlSeconds;
    // At most 900 s, the ceiling of AI_LEASE_TTL_SECONDS itself: a lease that outlives a crashed holder blocks its subject that long.
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > MAX_LEASE_TTL_SECONDS) throw new AiError('AI_REQUEST_INVALID');
    const ttlMs = ttlSeconds * 1000;
    const key = `keyif:ai:lease:${subject}`;
    const token = randomUUID();
    let acquired: boolean;
    try {
      acquired = await this.store.acquire(key, token, ttlMs);
    } catch {
      this.logger.error({ code: 'AI_LEASE_STORE_FAILED' });
      throw new AiError('AI_UNAVAILABLE');
    }
    if (!acquired) throw new AiError('AI_BUSY');

    let expiresAt = Date.now() + ttlMs;
    let released = false;
    const store = this.store;
    const logger = this.logger;
    return {
      subject,
      ttlMs,
      async renew() {
        if (released || Date.now() >= expiresAt) throw new AiError('AI_BUSY');
        const started = Date.now();
        const ok = await store.renew(key, token, ttlMs).catch(() => {
          throw new AiError('AI_UNAVAILABLE');
        });
        if (!ok) throw new AiError('AI_BUSY');
        expiresAt = started + ttlMs;
      },
      async release() {
        if (released) return;
        released = true;
        try {
          await store.release(key, token);
        } catch {
          // The TTL frees it; never mask the caller's real outcome.
          logger.warn({ code: 'AI_LEASE_RELEASE_FAILED' });
        }
      },
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.store.close().catch(() => undefined);
  }
}
