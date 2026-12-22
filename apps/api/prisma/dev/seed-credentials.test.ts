import { describe, expect, it, vi } from 'vitest';

// The real former defaults are only kept as digests in src/bootstrap/admin.ts; a stand-in proves the wiring.
vi.mock('../../src/bootstrap/admin', () => ({
  isKnownDevPassword: (password: string) => password === 'stand-in-former-default',
}));

import { randomSeedPassword, seedPassword } from './seed-credentials';

describe('seedPassword (dev seed accounts, no hard-coded password)', () => {
  it('uses the environment value as is when it is set', () => {
    expect(seedPassword('ADMIN_PASSWORD', 'my-own-local-password')).toEqual({
      value: 'my-own-local-password',
      generated: false,
    });
  });

  it('treats unset and blank alike: a random value, flagged so the seed prints it', () => {
    for (const raw of [undefined, '', '   ']) {
      expect(seedPassword('ADMIN_PASSWORD', raw, () => 'from-the-generator')).toEqual({
        value: 'from-the-generator',
        generated: true,
      });
    }
  });

  it('makes a different, long random value on every call', () => {
    const a = seedPassword('ADMIN_PASSWORD', undefined).value;
    const b = seedPassword('ADMIN_PASSWORD', undefined).value;
    expect(a).not.toBe(b);
    expect(randomSeedPassword()).toMatch(/^[A-Za-z0-9_-]{24}$/);
  });

  it('refuses a former hard-coded dev default and names the variable', () => {
    expect(() => seedPassword('SEED_VENDOR_PASSWORD', 'stand-in-former-default')).toThrow(
      /SEED_VENDOR_PASSWORD is a former hard-coded development password/,
    );
  });
});
