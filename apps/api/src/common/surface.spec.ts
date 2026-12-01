import { describe, expect, it } from 'vitest';
import {
  endpointAllowedOn,
  homeSurface,
  requestSurface,
  roleAllowedOn,
  type Surface,
  type SurfaceEndpoint,
  strictRequestSurface,
  strictSurfaceFromHeader,
  surfaceFromHeader,
  surfaceVerdict,
  wrongSurfaceError,
} from './surface';

const ROLES = ['END_USER', 'VENDOR_USER', 'ADMIN'] as const;
const ON: { appAdmin: boolean } = { appAdmin: true };
const OFF: { appAdmin: boolean } = { appAdmin: false };

describe('surface header readings', () => {
  it('the M1 reading is unchanged: missing or unknown = all', () => {
    expect(surfaceFromHeader(undefined)).toBe('all');
    expect(surfaceFromHeader('')).toBe('all');
    expect(surfaceFromHeader('nonsense')).toBe('all');
    expect(surfaceFromHeader(' Partner ')).toBe('partner');
    expect(surfaceFromHeader(['admin', 'consumer'])).toBe('admin');
    expect(requestSurface({ headers: {} })).toBe('all');
  });
  it('the strict reading keeps a missing or unknown header apart from an explicit all', () => {
    expect(strictSurfaceFromHeader(undefined)).toBeNull();
    expect(strictSurfaceFromHeader('')).toBeNull();
    expect(strictSurfaceFromHeader('ADMINS')).toBeNull();
    expect(strictSurfaceFromHeader('all')).toBe('all');
    expect(strictSurfaceFromHeader(' APP ')).toBe('app');
    expect(strictRequestSurface({ headers: { 'x-renoda-surface': 'consumer' } })).toBe('consumer');
    expect(strictRequestSurface({ headers: {} })).toBeNull();
  });
});

describe('role by surface (table 2.1)', () => {
  // Rows: surface; columns: END_USER, VENDOR_USER, ADMIN (APP_SURFACE_ADMIN on), ADMIN (off).
  const matrix: [Surface | null, boolean, boolean, boolean, boolean][] = [
    ['consumer', true, false, false, false],
    ['partner', false, true, false, false],
    ['admin', false, false, true, true],
    ['app', true, true, true, false],
    ['all', true, true, true, true],
    [null, false, false, false, false],
  ];
  it.each(matrix)('%s', (surface, endUser, vendor, admin, adminWithoutPhone) => {
    expect(roleAllowedOn('END_USER', surface, ON)).toBe(endUser);
    expect(roleAllowedOn('VENDOR_USER', surface, ON)).toBe(vendor);
    expect(roleAllowedOn('ADMIN', surface, ON)).toBe(admin);
    expect(roleAllowedOn('ADMIN', surface, OFF)).toBe(adminWithoutPhone);
    // APP_SURFACE_ADMIN only ever changes the admin column.
    expect(roleAllowedOn('END_USER', surface, OFF)).toBe(endUser);
    expect(roleAllowedOn('VENDOR_USER', surface, OFF)).toBe(vendor);
  });
  it('fails closed on a missing header and on an unknown role', () => {
    for (const role of ROLES) expect(roleAllowedOn(role, strictSurfaceFromHeader(undefined), ON)).toBe(false);
    for (const surface of ['consumer', 'partner', 'admin', 'app'] as const) expect(roleAllowedOn('SOMETHING_NEW', surface, ON)).toBe(false);
  });
  it('names each role its own surface', () => {
    expect(homeSurface('END_USER')).toBe('consumer');
    expect(homeSurface('VENDOR_USER')).toBe('partner');
    expect(homeSurface('ADMIN')).toBe('admin');
  });
});

describe('registration and invite endpoints (section 3.2)', () => {
  const matrix: [SurfaceEndpoint, Surface[]][] = [
    ['register', ['consumer', 'app', 'all']],
    ['register-vendor', ['partner', 'app', 'all']],
    ['vendor-invite', ['partner', 'app', 'all']],
    ['admin-invite', ['admin', 'all']],
  ];
  it.each(matrix)('%s', (endpoint, allowed) => {
    for (const surface of ['consumer', 'partner', 'admin', 'app', 'all'] as const) {
      expect(endpointAllowedOn(endpoint, surface), surface).toBe(allowed.includes(surface));
    }
    expect(endpointAllowedOn(endpoint, null)).toBe(false);
  });
});

describe('the switch', () => {
  it('off never evaluates the rule', () => {
    let asked = false;
    expect(surfaceVerdict('off', () => ((asked = true), false))).toBe('allow');
    expect(asked).toBe(false);
  });
  it('log lets a violation through, enforce refuses it, a kept rule is allowed in both', () => {
    expect(surfaceVerdict('log', () => false)).toBe('log');
    expect(surfaceVerdict('enforce', () => false)).toBe('refuse');
    expect(surfaceVerdict('log', () => true)).toBe('allow');
    expect(surfaceVerdict('enforce', () => true)).toBe('allow');
  });
  it('WRONG_SURFACE is a 403 naming where the account belongs', () => {
    const err = wrongSurfaceError('partner');
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
  });
});
