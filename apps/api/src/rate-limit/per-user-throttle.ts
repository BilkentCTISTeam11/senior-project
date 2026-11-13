import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';

const PER_USER_THROTTLE = 'keyif:per-user-throttle';

interface PerUserLimit {
  limit: number;
  ttl: number;
}

export interface WindowHit {
  allowed: boolean;
  count: number;
  /** Epoch milliseconds at which this window ends and the count starts again. */
  resetAt: number;
}

/**
 * A fixed-window counter of its own, in process (the API runs one replica; there is no injectable Redis client). It does not
 * use @nestjs/throttler's storage: in 6.5.0 an expiring block there cancels the decay timers of every key with the same
 * throttler name (fix review finding 1). Each key has `{count, resetAt}`; a hit after `resetAt` starts a new window.
 * Expired windows are swept lazily, at most once per minute, so the map stays bounded by the keys active in the last window.
 * One instance per application, provided by RateLimitModule.
 */
export class PerUserRateCounter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private nextSweep = 0;

  constructor(readonly now: () => number = Date.now) {}

  hit(key: string, limit: number, windowMs: number): WindowHit {
    const now = this.now();
    if (now >= this.nextSweep) {
      for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
      this.nextSweep = now + 60_000;
    }
    let window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, window);
    }
    // Refused hits are not counted beyond the limit: the window ends when it ends, whatever the client does.
    if (window.count < limit) window.count += 1;
    else return { allowed: false, count: window.count, resetAt: window.resetAt };
    return { allowed: true, count: window.count, resetAt: window.resetAt };
  }

  /** True while `key` has used up `limit` hits in a live window (does not count a hit). */
  isBlocked(key: string, limit: number): boolean {
    const window = this.windows.get(key);
    return !!window && window.resetAt > this.now() && window.count >= limit;
  }

  /** Forgets `key` (a counter of failures starts again after a success). */
  clear(key: string): void {
    this.windows.delete(key);
  }

  /** Number of live keys (tests). */
  get size(): number {
    return this.windows.size;
  }
}

/** `user:<id>` for a signed-in request, `ip:<address>` otherwise. */
export function perUserTracker(req: Record<string, unknown>): string {
  const user = req.user as { id?: string } | undefined;
  return user?.id ? `user:${user.id}` : `ip:${String(req.ip)}`;
}

/**
 * A budget per signed-in account (M9-1a, code review finding 2): the global ThrottlerGuard runs before authentication and keys
 * on the client address, so every phone behind one NAT shares its budget. This route guard runs after JwtAuthGuard has set
 * `req.user`. The global per-address budget still applies on top. It is off like the global one when RATE_LIMIT_ENABLED=false
 * outside production. Its headers are `X-RateLimit-*-Account`, so they never overwrite the global `X-RateLimit-*`; a 429
 * carries `Retry-After` (seconds) and `Cache-Control: no-store`.
 */
@Injectable()
export class PerUserThrottlerGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: AppConfigService,
    private readonly counter: PerUserRateCounter,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const budget = this.reflector.getAllAndOverride<PerUserLimit | undefined>(PER_USER_THROTTLE, [context.getHandler(), context.getClass()]);
    if (!budget) return true;
    if (!this.config.isProduction && !this.config.get('RATE_LIMIT_ENABLED')) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Record<string, unknown>>();
    const res = http.getResponse<{ header(name: string, value: string | number): unknown }>();
    const key = `${context.getClass().name}.${context.getHandler().name}:${perUserTracker(req)}`;
    const hit = this.counter.hit(key, budget.limit, budget.ttl);
    const resetSeconds = Math.max(1, Math.ceil((hit.resetAt - this.counter.now()) / 1000));
    res.header('X-RateLimit-Limit-Account', budget.limit);
    res.header('X-RateLimit-Remaining-Account', Math.max(0, budget.limit - hit.count));
    res.header('X-RateLimit-Reset-Account', resetSeconds);
    if (!hit.allowed) {
      res.header('Retry-After', resetSeconds);
      res.header('Cache-Control', 'no-store');
      throw new ThrottlerException();
    }
    return true;
  }
}

/** `limit` calls per `ttl` milliseconds per account, on top of the global per-address budget. */
export const ThrottlePerUser = (limit: number, ttl: number): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(PER_USER_THROTTLE, { limit, ttl } satisfies PerUserLimit), UseGuards(PerUserThrottlerGuard));
