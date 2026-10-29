import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Route-level per-user throttle for the paid AI routes (AI-04 propose, AI-05 draft).
 *
 * Apply with `@UseGuards(AiUserThrottlerGuard)` plus `@Throttle({ default: { limit, ttl } })` on the route. Route guards run
 * after the global guards, so the JWT guard has already attached `req.user`; the global `ThrottlerGuard` runs before it and
 * can only track the IP. Counters are keyed by class and handler as well, so each route has its own per-user counter. The
 * storage is in memory per replica and throttling is skipped outside production (`rate-limit.module.ts`); the Redis lease is
 * the cross-replica control.
 */
@Injectable()
export class AiUserThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req.user as { id?: unknown } | undefined;
    return typeof user?.id === 'string' && user.id !== '' ? `user:${user.id}` : String(req.ip ?? 'unknown');
  }
}
