import { createHash } from 'node:crypto';
import { ipPrefix } from './client-info';

/**
 * M3 (docs/architecture/mobile-admin-vendor-access.md O6): a growing wait after repeated wrong passwords, on top of the
 * per-address limit of the login route. Never a lock: a per-account lock would let a stranger keep an admin out.
 *
 * The wait is keyed on the account (normalised e-mail, hashed, so an address without an account behaves exactly like one with
 * an account) **and** the client's network (IPv4 /24, IPv6 /48, so rotating addresses inside one IPv6 block does not reset it).
 * After {@link PAIR_POLICY}.free wrong passwords the next attempt from that network waits 30 s, then 1, 2, 4 ... minutes, at
 * most 15. Other networks are never held up, so the owner can always sign in from their own.
 *
 * Wrong passwords for the account from every network together are only counted: at {@link ACCOUNT_ALARM} within the hour
 * {@link LoginBackoff.fail} reports `alarm` once, and the caller writes a record (slow, distributed guessing is visible in the
 * sign-in log; the second factor, MD2, is what stops it).
 *
 * A correct password clears that network's count. Counts are forgotten an hour after the last failure. In process, like the
 * other counters (one API replica); a restart forgets them, which only ever shortens a wait.
 */
export interface BackoffPolicy {
  free: number;
  baseMs: number;
  maxMs: number;
  forgetMs: number;
}

export const PAIR_POLICY: BackoffPolicy = { free: 5, baseMs: 30_000, maxMs: 15 * 60_000, forgetMs: 60 * 60_000 };
export const ACCOUNT_ALARM = 30;

interface Entry {
  failures: number;
  lastFailureAt: number;
  blockedUntil: number;
}

/** The wait after the `failures`-th wrong password (0 while still within the free attempts). */
export function waitAfter(failures: number, policy: BackoffPolicy = PAIR_POLICY): number {
  if (failures < policy.free) return 0;
  return Math.min(policy.maxMs, policy.baseMs * 2 ** Math.min(20, failures - policy.free));
}

export const emailKey = (email: string) => createHash('sha256').update(email.toLowerCase().trim()).digest('hex').slice(0, 32);

export class LoginBackoff {
  private readonly entries = new Map<string, Entry>();
  private nextSweep = 0;

  constructor(
    readonly now: () => number = Date.now,
    private readonly policy: BackoffPolicy = PAIR_POLICY,
  ) {}

  private keys(email: string, ip: string | undefined) {
    const acct = emailKey(email);
    return { pairKey: `p:${acct}:${ipPrefix(ip) ?? ip ?? '-'}`, accountKey: `a:${acct}` };
  }

  /** Milliseconds the caller still has to wait (0 = may try now). Does not count anything. */
  retryAfterMs(email: string, ip: string | undefined): number {
    const until = this.entries.get(this.keys(email, ip).pairKey)?.blockedUntil ?? 0;
    return Math.max(0, until - this.now());
  }

  /** Counts a wrong password: the wait it starts for this network (0 = none), and whether the account-wide alarm just fired. */
  fail(email: string, ip: string | undefined): { waitMs: number; alarm: boolean } {
    const now = this.now();
    this.sweep(now);
    const { pairKey, accountKey } = this.keys(email, ip);
    const bump = (key: string) => {
      let e = this.entries.get(key);
      if (!e || now - e.lastFailureAt > this.policy.forgetMs) e = { failures: 0, lastFailureAt: now, blockedUntil: 0 };
      e.failures += 1;
      e.lastFailureAt = now;
      this.entries.set(key, e);
      return e;
    };
    const pair = bump(pairKey);
    const waitMs = waitAfter(pair.failures, this.policy);
    if (waitMs) pair.blockedUntil = now + waitMs;
    const account = bump(accountKey);
    return { waitMs, alarm: account.failures === ACCOUNT_ALARM };
  }

  /** A correct password: this network starts again. */
  succeed(email: string, ip: string | undefined): void {
    this.entries.delete(this.keys(email, ip).pairKey);
  }

  private sweep(now: number): void {
    if (now < this.nextSweep) return;
    for (const [k, e] of this.entries) if (now - e.lastFailureAt > this.policy.forgetMs && e.blockedUntil <= now) this.entries.delete(k);
    this.nextSweep = now + 60_000;
  }

  get size(): number {
    return this.entries.size;
  }
}
