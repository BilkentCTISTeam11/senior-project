import { Global, Module } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AiUserThrottlerGuard } from './ai-throttle.guard';

@Global()
@Module({ providers: [{ provide: AppConfigService, useValue: { isTest: true, isProduction: false, get: () => false } }], exports: [AppConfigService] })
class ConfigStub {}
@Module({ imports: [RateLimitModule], providers: [AiUserThrottlerGuard] })
class AiLikeModule {}

describe('AiUserThrottlerGuard', () => {
  const guard = new AiUserThrottlerGuard([{ ttl: 60_000, limit: 5 }], {} as never, new Reflector());
  const tracker = (req: Record<string, unknown>) => (guard as unknown as { getTracker(r: unknown): Promise<string> }).getTracker(req);

  it('tracks per user: two users behind one IP get different trackers', async () => {
    const a = await tracker({ ip: '10.0.0.1', user: { id: 'u1' } });
    const b = await tracker({ ip: '10.0.0.1', user: { id: 'u2' } });
    expect(a).toBe('user:u1');
    expect(b).toBe('user:u2');
    expect(a).not.toBe(b);
  });
  it('falls back to the IP only when there is no authenticated user', async () => {
    expect(await tracker({ ip: '10.0.0.1' })).toBe('10.0.0.1');
    expect(await tracker({ ip: '10.0.0.1', user: {} })).toBe('10.0.0.1');
  });

  it('resolves from a feature module that imports RateLimitModule (the way AiModule wires it)', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ConfigStub, AiLikeModule] }).compile();
    expect(moduleRef.get(AiUserThrottlerGuard, { strict: false })).toBeInstanceOf(AiUserThrottlerGuard);
    await moduleRef.close();
  });
});
