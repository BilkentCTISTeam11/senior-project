import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONSENT_POLICY } from './consent';
import { ConsentStateService } from './consent-state.service';

function service(opts: { enforced: boolean | undefined; production?: boolean; rows?: { textVersion: number | null; withdrawnAt: Date | null }[] }) {
  const db = { userConsent: { findMany: vi.fn(async () => opts.rows ?? []) } };
  const config = { get: vi.fn(() => opts.enforced), isProduction: opts.production ?? false };
  return { db, s: new ConsentStateService(db as never, config as never, DEFAULT_CONSENT_POLICY, 2) };
}
afterEach(() => vi.restoreAllMocks());

describe('ConsentStateService.allows (DETECTOR_CONSENT_ENFORCED)', () => {
  it('a current consent is allowed either way and nothing is counted', async () => {
    for (const enforced of [true, false]) {
      const { s } = service({ enforced, rows: [{ textVersion: 1, withdrawnAt: null }] });
      expect(await s.allows('u', 'DETECTOR')).toBe(true);
      expect(s.counts()).toEqual({});
    }
  });
  it('enforced: a missing or outdated consent is refused', async () => {
    expect(await service({ enforced: true }).s.allows('u', 'DETECTOR')).toBe(false);
    expect(await service({ enforced: true, rows: [{ textVersion: 1, withdrawnAt: new Date() }] }).s.allows('u', 'DETECTOR')).toBe(false);
  });
  it('not enforced (the default): the would-be refusal is allowed, counted and logged without any id', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { s } = service({ enforced: false });
    expect(await s.allows('user-id-1', 'OBJECT_PHOTOS')).toBe(true);
    expect(await s.allows('user-id-2', 'OBJECT_PHOTOS')).toBe(true);
    expect(s.counts()).toEqual({ 'would_block:OBJECT_PHOTOS': 2 });
    expect(log).toHaveBeenCalledWith({ event: 'consent.would_block', type: 'OBJECT_PHOTOS', n: 1, enforced: false });
    expect(JSON.stringify(log.mock.calls)).not.toContain('user-id');
  });
  it('unset: enforced in production, log-only elsewhere; an explicit value always wins', async () => {
    expect(service({ enforced: undefined, production: true }).s.enforced).toBe(true);
    expect(service({ enforced: undefined, production: false }).s.enforced).toBe(false);
    expect(service({ enforced: false, production: true }).s.enforced).toBe(false);
    expect(await service({ enforced: undefined, production: true }).s.allows('u', 'DETECTOR')).toBe(false);
  });
});
