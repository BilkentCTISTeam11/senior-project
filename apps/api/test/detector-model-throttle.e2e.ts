import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// The throttler is what this file tests, so it is on (the other suites turn it off).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'true';
});

/**
 * M9-1a §5: GET /v1/capture/detector-model allows 20 calls per hour per account (code review finding 2: phones behind one NAT
 * share an address), on top of a looser per-address budget of the global throttler.
 */
const ROUTE = '/api/v1/capture/detector-model';
let t: TestApp;
const emails: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  if (emails.length) await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  await t?.close();
});

it('answers 429 (no-store) from the 21st call of one account within the hour; another account on the same address is not affected', async () => {
  const a = await registerUser(t);
  const b = await registerUser(t);
  emails.push(a.email, b.email);
  for (let i = 0; i < 20; i++) {
    const res = await t.http().get(ROUTE).set(bearer(a.accessToken)).expect(404);
    expect(res.body.code).toBe('DETECTOR_DISABLED');
  }
  const limited = await t.http().get(ROUTE).set(bearer(a.accessToken)).expect(429);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(3000);
  expect(limited.headers['x-ratelimit-remaining-account']).toBe('0');
  expect(limited.body.code).toBe('RATE_LIMITED');
  expect(limited.headers['cache-control']).toBe('no-store');
  // Same client address, another account: its own budget.
  const other = await t.http().get(ROUTE).set(bearer(b.accessToken)).expect(404);
  expect(other.headers['x-ratelimit-limit-account']).toBe('20');
  expect(other.headers['x-ratelimit-remaining-account']).toBe('19');
  // The global per-address headers are its own and are not overwritten: 22 calls from this address so far.
  expect(other.headers['x-ratelimit-limit']).toBe('120');
  expect(other.headers['x-ratelimit-remaining']).toBe('98');
  // The budget is the route's own: other routes still answer.
  await t.http().get('/api/v1/users/me').set(bearer(a.accessToken)).expect(200);
});

it('a request without a session never reaches the per-account budget (401 first)', async () => {
  await t.http().get(ROUTE).expect(401);
});
