import { createHash } from 'node:crypto';

/**
 * M3 (docs/architecture/mobile-admin-vendor-access.md O6): a growing wait after repeated wrong passwords, on top of the
 * per-address limit of the login route. Never a hard lock: a hard per-account lock would let a stranger lock an admin out.
 *
 * Two keys per attempt, both keyed on the normalised e-mail (hashed), so an address without an account behaves exactly like
 * one with an account:
 *  - account + client address: after {@link PAIR_POLICY}.free wrong passwords the next attempt waits 30 s, then 1, 2, 4 ...
 *    minutes, at most 15;
 *  - the account from every address (slow, distributed guessing): only after many more failures, and the wait stays short
 *    ({@link ACCOUNT_POLICY}), so the owner is never kept out for long.
 * A correct password clears the pair key. Counts are forgotten an hour after the last failure. In process, like the other
 * counters (one API replica); a restart forgets them, which only ever shortens a wait.
 */
export interface BackoffPolicy {
  free: number;
  baseMs: number;
  maxMs: number;
  forgetMs: number;
}

export const PAIR_POLICY: BackoffPolicy = { free: 5, baseMs: 30_000, maxMs: 15 * 60_000, forgetMs: 60 * 60_000 };
export const ACCOUNT_POLICY: BackoffPolicy = { free: 30, baseMs: 60_000, maxMs: 5 * 60_000, forgetMs: 60 * 60_000 };

interface Entry {
  failures: number;
  lastFailureAt: number;
  blockedUntil: number;
}

/** The wait after the `failures`-th wrong password (0 while still within the free attempts). */
export function waitAfter(failures: number, policy: BackoffPolicy): number {
  if (failures < policy.free) return 0;
  return Math.min(policy.maxMs, policy.baseMs * 2 ** Math.min(20, failures - policy.free));
}

export const emailKey = (email: string) => createHash('sha256').update(email.toLowerCase().trim()).digest('hex').slice(0, 32);

export class LoginBackoff {
  private readonly entries = new Map<string, Entry>();
  private nextSweep = 0;

  constructor(
    readonly now: () => number = Date.now,
    private readonly pair: BackoffPolicy = PAIR_POLICY,
    private readonly account: BackoffPolicy = ACCOUNT_POLICY,
  ) {}

  private keys(email: string, ip: string | undefined) {
    const acct = emailKey(email);
    return { pairKey: `p:${acct}:${ip ?? '-'}`, accountKey: `a:${acct}` };
  }

  /** Milliseconds the caller still has to wait (0 = may try now). Does not count anything. */
  retryAfterMs(email: string, ip: string | undefined): number {
    const now = this.now();
    const { pairKey, accountKey } = this.keys(email, ip);
    const wait = (key: string) => Math.max(0, (this.entries.get(key)?.blockedUntil ?? 0) - now);
    return Math.max(wait(pairKey), wait(accountKey));
  }

  /** Counts a wrong password; returns the wait it starts (0 = none) so the caller can record that a delay began. */
  fail(email: string, ip: string | undefined): number {
    const now = this.now();
    this.sweep(now);
    const { pairKey, accountKey } = this.keys(email, ip);
    const bump = (key: string, policy: BackoffPolicy) => {
      let e = this.entries.get(key);
      if (!e || now - e.lastFailureAt > policy.forgetMs) e = { failures: 0, lastFailureAt: now, blockedUntil: 0 };
      e.failures += 1;
      e.lastFailureAt = now;
      const wait = waitAfter(e.failures, policy);
      if (wait) e.blockedUntil = now + wait;
      this.entries.set(key, e);
      return wait;
    };
    return Math.max(bump(pairKey, this.pair), bump(accountKey, this.account));
  }

  /** A correct password: this address starts again. The account-wide count stays (it is a distributed signal). */
  succeed(email: string, ip: string | undefined): void {
    this.entries.delete(this.keys(email, ip).pairKey);
  }

  private sweep(now: number): void {
    if (now < this.nextSweep) return;
    const forget = Math.max(this.pair.forgetMs, this.account.forgetMs);
    for (const [k, e] of this.entries) if (now - e.lastFailureAt > forget && e.blockedUntil <= now) this.entries.delete(k);
    this.nextSweep = now + 60_000;
  }

  get size(): number {
    return this.entries.size;
  }
}
