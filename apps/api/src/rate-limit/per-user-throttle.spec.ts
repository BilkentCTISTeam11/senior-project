import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppConfigService } from '../config/app-config.service';
import { PerUserRateCounter, PerUserThrottlerGuard, perUserTracker, ThrottlePerUser } from './per-user-throttle';

/** M9-1a fix review finding 1: an own fixed-window counter, independent of @nestjs/throttler's shared timers. */
describe('PerUserRateCounter', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-10-30T12:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  it('one key blocking and its window expiring does not touch another key; counts reset per window', () => {
    const counter = new PerUserRateCounter();
    // B: 3 hits in its window (window 300 ms).
    for (let i = 0; i < 3; i++) expect(counter.hit('B', 20, 300).allowed).toBe(true);
    // A: limit 1, blocked on the second hit; its window (100 ms) then expires and A starts again.
    expect(counter.hit('A', 1, 100)).toMatchObject({ allowed: true, count: 1 });
    expect(counter.hit('A', 1, 100)).toMatchObject({ allowed: false, count: 1 });
    vi.advanceTimersByTime(150);
    expect(counter.hit('A', 1, 100)).toMatchObject({ allowed: true, count: 1 });
    // B is still in its own window with its own count …
    expect(counter.hit('B', 20, 300).count).toBe(4);
    // … and starts a fresh one after it ends (the @nestjs/throttler 6.5.0 storage kept B's hits here).
    vi.advanceTimersByTime(300);
    expect(counter.hit('B', 20, 300)).toMatchObject({ allowed: true, count: 1 });
  });

  it('isBlocked peeks without counting, and clear starts the key again', () => {
    const counter = new PerUserRateCounter();
    expect(counter.isBlocked('f', 2)).toBe(false);
    counter.hit('f', 2, 1000);
    expect(counter.isBlocked('f', 2)).toBe(false);
    counter.hit('f', 2, 1000);
    expect(counter.isBlocked('f', 2)).toBe(true);
    expect(counter.isBlocked('f', 2)).toBe(true);
    vi.advanceTimersByTime(1100);
    expect(counter.isBlocked('f', 2)).toBe(false);
    counter.hit('f', 2, 1000);
    counter.hit('f', 2, 1000);
    counter.clear('f');
    expect(counter.isBlocked('f', 2)).toBe(false);
  });

  it('refuses from limit + 1 until the window ends; refused hits do not extend it', () => {
    const counter = new PerUserRateCounter();
    const start = Date.now();
    for (let i = 0; i < 20; i++) expect(counter.hit('u', 20, 3_600_000).allowed).toBe(true);
    for (let i = 0; i < 5; i++) expect(counter.hit('u', 20, 3_600_000)).toEqual({ allowed: false, count: 20, resetAt: start + 3_600_000 });
    vi.advanceTimersByTime(3_600_000);
    expect(counter.hit('u', 20, 3_600_000)).toEqual({ allowed: true, count: 1, resetAt: start + 7_200_000 });
  });

  it('sweeps expired windows lazily', () => {
    const counter = new PerUserRateCounter();
    for (let i = 0; i < 50; i++) counter.hit(`k${i}`, 20, 1000);
    expect(counter.size).toBe(50);
    vi.advanceTimersByTime(61_000);
    counter.hit('fresh', 20, 1000);
    expect(counter.size).toBe(1);
  });
});

describe('PerUserThrottlerGuard', () => {
  class Controller {
    @ThrottlePerUser(2, 60_000)
    handler() {}
    plain() {}
  }
  const config = (production: boolean, enabled: boolean) =>
    ({ isProduction: production, get: (key: string) => (key === 'RATE_LIMIT_ENABLED' ? enabled : undefined) }) as unknown as AppConfigService;
  function context(handler: () => void, user?: { id: string }) {
    const headers: Record<string, string | number> = {};
    const ctx = {
      getHandler: () => handler,
      getClass: () => Controller,
      switchToHttp: () => ({ getRequest: () => ({ user, ip: '10.0.0.1' }), getResponse: () => ({ header: (n: string, v: string | number) => (headers[n] = v) }) }),
    } as unknown as ExecutionContext;
    return { ctx, headers };
  }

  it('counts per account with its own headers and answers 429 with Retry-After and no-store', () => {
    const guard = new PerUserThrottlerGuard(new Reflector(), config(true, true), new PerUserRateCounter());
    const handler = Controller.prototype.handler;
    for (let i = 0; i < 2; i++) expect(guard.canActivate(context(handler, { id: 'a' }).ctx)).toBe(true);
    const blocked = context(handler, { id: 'a' });
    expect(() => guard.canActivate(blocked.ctx)).toThrow(ThrottlerException);
    expect(blocked.headers).toMatchObject({ 'X-RateLimit-Limit-Account': 2, 'X-RateLimit-Remaining-Account': 0, 'Cache-Control': 'no-store' });
    expect(blocked.headers['Retry-After']).toBeGreaterThan(50);
    expect(Object.keys(blocked.headers)).not.toContain('X-RateLimit-Limit');
    const other = context(handler, { id: 'b' });
    expect(guard.canActivate(other.ctx)).toBe(true);
    expect(other.headers['X-RateLimit-Remaining-Account']).toBe(1);
  });

  it('is off with RATE_LIMIT_ENABLED=false outside production (never in production), and without the decorator', () => {
    const counter = new PerUserRateCounter();
    const off = new PerUserThrottlerGuard(new Reflector(), config(false, false), counter);
    for (let i = 0; i < 5; i++) expect(off.canActivate(context(Controller.prototype.handler, { id: 'a' }).ctx)).toBe(true);
    expect(counter.size).toBe(0);
    const prod = new PerUserThrottlerGuard(new Reflector(), config(true, false), counter);
    prod.canActivate(context(Controller.prototype.handler, { id: 'a' }).ctx);
    expect(counter.size).toBe(1);
    expect(prod.canActivate(context(Controller.prototype.plain).ctx)).toBe(true);
  });

  it('tracks the account, or the address without one', () => {
    expect(perUserTracker({ user: { id: 'u1' }, ip: '1.2.3.4' })).toBe('user:u1');
    expect(perUserTracker({ ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
  });
});
