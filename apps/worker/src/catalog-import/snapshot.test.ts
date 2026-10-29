import { describe, expect, it } from 'vitest';
import { EMPTY_SNAPSHOT } from '@keyif/catalog-manifest/seed-import';
import { cliFailure } from './cli.js';
import { requireVendorFreePlan } from './snapshot.js';

describe('vendor_free preflight', () => {
  it('passes a snapshot that has the plan and returns it unchanged', () => {
    const snap = { ...EMPTY_SNAPSHOT, vendorFreePlan: true };
    expect(requireVendorFreePlan(snap)).toBe(snap);
  });

  it('fails once with a stable code when the database was never bootstrapped', () => {
    expect(() => requireVendorFreePlan({ ...EMPTY_SNAPSHOT, vendorFreePlan: false })).toThrow(
      'plan_vendor_free_missing',
    );
  });

  it('prints that code (not the generic failure) and exits 2', () => {
    expect(cliFailure(new Error('plan_vendor_free_missing'))).toEqual({
      code: 'plan_vendor_free_missing',
      exitCode: 2,
    });
  });
});
