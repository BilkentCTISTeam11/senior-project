import { describe, expect, it } from 'vitest';
import { ACCOUNT_POLICY, LoginBackoff, PAIR_POLICY, waitAfter } from './login-backoff';

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe('M3 login backoff', () => {
  it('lets the first wrong passwords through, then waits 30 s, 1, 2, 4 ... minutes, at most 15', () => {
    expect([1, 2, 3, 4].map((n) => waitAfter(n, PAIR_POLICY))).toEqual([0, 0, 0, 0]);
    expect(waitAfter(5, PAIR_POLICY)).toBe(30_000);
    expect(waitAfter(6, PAIR_POLICY)).toBe(60_000);
    expect(waitAfter(7, PAIR_POLICY)).toBe(120_000);
    expect(waitAfter(12, PAIR_POLICY)).toBe(15 * 60_000);
    expect(waitAfter(500, PAIR_POLICY)).toBe(15 * 60_000);
    expect(waitAfter(1000, ACCOUNT_POLICY)).toBe(5 * 60_000);
  });

  it('keys on account and address: another address is not delayed by this one', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 4; i++) expect(b.fail('a@x.test', '1.1.1.1')).toBe(0);
    expect(b.retryAfterMs('a@x.test', '1.1.1.1')).toBe(0);
    expect(b.fail('A@X.test ', '1.1.1.1')).toBe(30_000); // the e-mail is normalised
    expect(b.retryAfterMs('a@x.test', '1.1.1.1')).toBe(30_000);
    expect(b.retryAfterMs('a@x.test', '2.2.2.2')).toBe(0);
    expect(b.retryAfterMs('b@x.test', '1.1.1.1')).toBe(0);
    c.advance(30_000);
    expect(b.retryAfterMs('a@x.test', '1.1.1.1')).toBe(0);
  });

  it('forgets after a correct password, and an hour after the last failure', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 5; i++) b.fail('a@x.test', '1.1.1.1');
    b.succeed('a@x.test', '1.1.1.1');
    expect(b.retryAfterMs('a@x.test', '1.1.1.1')).toBe(0);
    expect(b.fail('a@x.test', '1.1.1.1')).toBe(0);
    for (let i = 0; i < 4; i++) b.fail('a@x.test', '1.1.1.1');
    c.advance(61 * 60_000);
    expect(b.fail('a@x.test', '1.1.1.1')).toBe(0);
  });

  it('slows guessing spread over many addresses only after many failures, and only for minutes', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < ACCOUNT_POLICY.free - 1; i++) expect(b.fail('a@x.test', `10.0.0.${i}`)).toBe(0);
    expect(b.fail('a@x.test', '10.0.1.1')).toBe(60_000);
    expect(b.retryAfterMs('a@x.test', '192.0.2.1')).toBe(60_000);
    for (let i = 0; i < 50; i++) b.fail('a@x.test', `10.0.2.${i}`);
    expect(b.retryAfterMs('a@x.test', '192.0.2.1')).toBeLessThanOrEqual(5 * 60_000);
  });

  it('stays bounded: old entries are swept', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 100; i++) b.fail(`u${i}@x.test`, '1.1.1.1');
    expect(b.size).toBe(200);
    c.advance(2 * 60 * 60_000);
    b.fail('late@x.test', '1.1.1.1');
    expect(b.size).toBe(2);
  });
});
