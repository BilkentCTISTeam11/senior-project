import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';

/**
 * NFR-SEC-06: global rate limiting. Default budget applies to every route;
 * sensitive routes (auth, search, upload, messaging) declare tighter
 * `@Throttle()` limits locally. Storage is in-memory for now; swapped to Valkey
 * when the queue module lands so limits are shared across API replicas.
 */
@Module({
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
  // Re-exported so route-level guards in other modules (AiUserThrottlerGuard) can inject the same options and storage.
  exports: [ThrottlerModule],
})
export class RateLimitModule {}
