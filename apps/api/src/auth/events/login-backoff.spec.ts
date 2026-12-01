import { describe, expect, it } from 'vitest';
import { ACCOUNT_ALARM, LoginBackoff, waitAfter } from './login-backoff';

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe('M3 login backoff', () => {
  it('lets the first wrong passwords through, then waits 30 s, 1, 2, 4 ... minutes, at most 15', () => {
    expect([1, 2, 3, 4].map((n) => waitAfter(n))).toEqual([0, 0, 0, 0]);
    expect(waitAfter(5)).toBe(30_000);
    expect(waitAfter(6)).toBe(60_000);
    expect(waitAfter(7)).toBe(120_000);
    expect(waitAfter(12)).toBe(15 * 60_000);
    expect(waitAfter(500)).toBe(15 * 60_000);
  });

  it('keys on account and network: another network is not delayed by this one', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 4; i++) expect(b.fail('a@x.test', '198.51.100.1').waitMs).toBe(0);
    expect(b.retryAfterMs('a@x.test', '198.51.100.1')).toBe(0);
    expect(b.fail('A@X.test ', '198.51.100.1').waitMs).toBe(30_000); // the e-mail is normalised
    expect(b.retryAfterMs('a@x.test', '198.51.100.1')).toBe(30_000);
    expect(b.retryAfterMs('a@x.test', '198.51.100.200')).toBe(30_000); // same /24
    expect(b.retryAfterMs('a@x.test', '203.0.113.9')).toBe(0);
    expect(b.retryAfterMs('b@x.test', '198.51.100.1')).toBe(0);
    c.advance(30_000);
    expect(b.retryAfterMs('a@x.test', '198.51.100.1')).toBe(0);
  });

  it('does not reset when the address rotates inside one IPv6 /48', () => {
    const b = new LoginBackoff(clock().now);
    for (let i = 0; i < 5; i++) b.fail('a@x.test', `2001:db8:abcd:${i}::1`);
    expect(b.retryAfterMs('a@x.test', '2001:db8:abcd:ffff::9')).toBe(30_000);
    expect(b.retryAfterMs('a@x.test', '2001:db8:abce::1')).toBe(0);
  });

  it('forgets after a correct password, and an hour after the last failure', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 5; i++) b.fail('a@x.test', '198.51.100.1');
    b.succeed('a@x.test', '198.51.100.1');
    expect(b.retryAfterMs('a@x.test', '198.51.100.1')).toBe(0);
    expect(b.fail('a@x.test', '198.51.100.1').waitMs).toBe(0);
    for (let i = 0; i < 4; i++) b.fail('a@x.test', '198.51.100.1');
    c.advance(61 * 60_000);
    expect(b.fail('a@x.test', '198.51.100.1').waitMs).toBe(0);
  });

  it('never refuses because of failures from other networks; it only raises the alarm once', () => {
    const b = new LoginBackoff(clock().now);
    const alarms: boolean[] = [];
    for (let i = 0; i < ACCOUNT_ALARM + 20; i++) alarms.push(b.fail('a@x.test', `10.${i}.0.1`).alarm);
    expect(alarms.filter(Boolean)).toHaveLength(1);
    expect(alarms[ACCOUNT_ALARM - 1]).toBe(true);
    expect(b.retryAfterMs('a@x.test', '192.0.2.1')).toBe(0);
  });

  it('stays bounded: old entries are swept', () => {
    const c = clock();
    const b = new LoginBackoff(c.now);
    for (let i = 0; i < 100; i++) b.fail(`u${i}@x.test`, '198.51.100.1');
    expect(b.size).toBe(200);
    c.advance(2 * 60 * 60_000);
    b.fail('late@x.test', '198.51.100.1');
    expect(b.size).toBe(2);
  });
});
