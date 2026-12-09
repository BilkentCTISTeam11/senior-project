import { describe, expect, it } from 'vitest';
import {
  cookieOriginAllowed,
  endpointAllowedOn,
  normalizeOrigin,
  originRefusedError,
  surfaceCorsOrigins,
  surfaceExpectedOrigins,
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

// ───────────────────────── P3b ─────────────────────────

const PROD_CORS = ['https://renoda.app', 'https://m.renoda.app'];
const ALL_SURFACES: (Surface | null)[] = ['consumer', 'partner', 'admin', 'app', 'all', null];

describe('CORS allow-list per surface (section 3.3)', () => {
  it.each([
    ['consumer', []],
    ['partner', []],
    ['admin', []],
    ['app', PROD_CORS],
    ['all', PROD_CORS],
    [null, []],
  ] as [Surface | null, string[]][])('%s allows %j', (surface, expected) => {
    expect(surfaceCorsOrigins(surface, PROD_CORS)).toEqual(expected);
  });
  it('the browser surfaces never list a sibling host, whatever CORS_ORIGINS says', () => {
    const wide = [...PROD_CORS, 'https://partner.renoda.app', 'https://admin.renoda.app', 'http://localhost:8081'];
    for (const s of ['consumer', 'partner', 'admin'] as const) expect(surfaceCorsOrigins(s, wide)).toEqual([]);
    expect(surfaceCorsOrigins('app', wide)).toEqual(wide);
  });
  it('returns a copy, so a caller cannot change CORS_ORIGINS', () => {
    const list = surfaceCorsOrigins('all', PROD_CORS);
    list.push('https://evil.example');
    expect(PROD_CORS).toHaveLength(2);
  });
});

describe('expected origin of a cookie request (section 3.4)', () => {
  const stage2 = { web: 'https://renoda.app', partner: 'https://partner.renoda.app', admin: 'https://admin.renoda.app/', cors: PROD_CORS };
  it('is the public origin of the surface; app = CORS_ORIGINS, all = today\'s trusted origins; no header = none', () => {
    expect(surfaceExpectedOrigins('consumer', stage2)).toEqual(['https://renoda.app']);
    expect(surfaceExpectedOrigins('partner', stage2)).toEqual(['https://partner.renoda.app']);
    expect(surfaceExpectedOrigins('admin', stage2)).toEqual(['https://admin.renoda.app']);
    expect(surfaceExpectedOrigins('app', stage2)).toEqual(['https://renoda.app', 'https://m.renoda.app']);
    // the phone does not trust WEB_PUBLIC_URL by itself: narrowing CORS_ORIGINS to the phone host shuts renoda.app out
    expect(surfaceExpectedOrigins('app', { ...stage2, cors: ['https://m.renoda.app'] })).toEqual(['https://m.renoda.app']);
    expect(surfaceExpectedOrigins('all', { ...stage2, cors: ['https://m.renoda.app'] })).toEqual(['https://renoda.app', 'https://m.renoda.app']);
    expect(surfaceExpectedOrigins('all', stage2)).toEqual(['https://renoda.app', 'https://m.renoda.app']);
    expect(surfaceExpectedOrigins(null, stage2)).toEqual([]);
  });
  it('normalises origins and drops what is not one', () => {
    expect(normalizeOrigin('https://Partner.Renoda.app:443/x?y')).toBe('https://partner.renoda.app');
    expect(normalizeOrigin('http://localhost:5173/')).toBe('http://localhost:5173');
    for (const bad of [undefined, null, '', 'null', 'partner.renoda.app', 'file:///etc', 'chrome-extension://abc']) expect(normalizeOrigin(bad)).toBeNull();
  });
});

describe('cookie origin verdict (section 3.4)', () => {
  const expected = ['https://partner.renoda.app'];
  it('accepts the own origin, with or without Sec-Fetch-Site', () => {
    expect(cookieOriginAllowed({ origin: 'https://partner.renoda.app' }, expected)).toBe(true);
    expect(cookieOriginAllowed({ origin: 'https://partner.renoda.app', secFetchSite: 'same-origin' }, expected)).toBe(true);
  });
  it('refuses a sibling host, another site, Origin null and no header at all', () => {
    for (const origin of ['https://renoda.app', 'https://admin.renoda.app', 'https://assets.renoda.app', 'https://evil.example', 'null', 'http://partner.renoda.app']) {
      expect(cookieOriginAllowed({ origin }, expected), origin).toBe(false);
      expect(cookieOriginAllowed({ origin, secFetchSite: 'same-site' }, expected), origin).toBe(false);
    }
    expect(cookieOriginAllowed({}, expected)).toBe(false);
    expect(cookieOriginAllowed({ secFetchSite: 'cross-site' }, expected)).toBe(false);
    expect(cookieOriginAllowed({ secFetchSite: 'none' }, expected)).toBe(false);
  });
  it('accepts Sec-Fetch-Site: same-origin (a browser on this very host; a page cannot set it)', () => {
    expect(cookieOriginAllowed({ secFetchSite: 'same-origin' }, expected)).toBe(true);
    expect(cookieOriginAllowed({ secFetchSite: ['same-origin'] }, [])).toBe(true);
    // wider than the plan's "fall back": also with a mismatched Origin (only a misconfigured public URL produces that pair)
    expect(cookieOriginAllowed({ origin: 'https://renoda.app', secFetchSite: 'same-origin' }, expected)).toBe(true);
  });
  it('a missing surface expects nothing, so only Sec-Fetch-Site can pass', () => {
    for (const s of ALL_SURFACES) {
      const list = surfaceExpectedOrigins(s, { web: 'https://renoda.app', partner: 'https://renoda.app', admin: 'https://renoda.app', cors: ['https://renoda.app'] });
      expect(cookieOriginAllowed({ origin: 'https://renoda.app' }, list)).toBe(s !== null);
    }
  });
  it('ORIGIN_REFUSED is a 403', () => {
    const err = originRefusedError();
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'ORIGIN_REFUSED' });
  });
});
