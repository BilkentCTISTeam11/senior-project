import { Global, Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { PerUserRateCounter } from './per-user-throttle';

/**
 * NFR-SEC-06: global rate limiting. Default budget applies to every route;
 * sensitive routes (auth, search, upload, messaging) declare tighter
 * `@Throttle()` limits locally. Storage is in-memory for now; swapped to Valkey
 * when the queue module lands so limits are shared across API replicas.
 */
@Global()
@Module({
  // M9-1a: the per-account fixed-window counter behind @ThrottlePerUser (one per application).
  providers: [{ provide: PerUserRateCounter, useFactory: () => new PerUserRateCounter() }],
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: config.isTest ? 10_000 : 300 }],
        // Local browser E2E suites replay registration dozens of times a minute;
        // RATE_LIMIT_ENABLED=false (never in production) turns the guard into a no-op.
        skipIf: () => !config.isProduction && !config.get('RATE_LIMIT_ENABLED'),
      }),
    }),
  ],
  // PerUserRateCounter: M9-1a @ThrottlePerUser. ThrottlerModule is re-exported so route-level guards in other modules
  // (AiUserThrottlerGuard) can inject the same options and storage.
  exports: [PerUserRateCounter, ThrottlerModule],
})
export class RateLimitModule {}
