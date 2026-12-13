import { describe, expect, it } from 'vitest';
import { surfaceFromHeader } from '../common/surface';
import { AdminRole } from '../generated/prisma/client';
import { ADMIN_AREAS, adminMay, effectiveAreas, ROLE_AREAS } from './admin-access';
import { DEFAULT_APP_ADMIN_AREAS, parseAdminAreas } from './admin-areas';

const phone = { phoneAreas: DEFAULT_APP_ADMIN_AREAS };

describe('M1 adminMay by surface', () => {
  it('off the phone nothing changes: SUPER_ADMIN may everything, including routes without an area', () => {
    expect(adminMay(AdminRole.SUPER_ADMIN, undefined, 'POST')).toBe(true);
    expect(adminMay(AdminRole.SUPER_ADMIN, ['admins'], 'DELETE')).toBe(true);
    expect(adminMay(AdminRole.SUPER_ADMIN, ['settings'], 'PUT', {})).toBe(true);
    expect(adminMay(AdminRole.MODERATOR, ['moderation'], 'POST')).toBe(true);
    expect(adminMay(AdminRole.MODERATOR, ['vendors'], 'GET')).toBe(false);
  });

  it('on the phone the SUPER_ADMIN shortcut is gone: routes without an area and the areas kept on the computer are refused', () => {
    expect(adminMay(AdminRole.SUPER_ADMIN, undefined, 'GET', phone)).toBe(false);
    expect(adminMay(AdminRole.SUPER_ADMIN, [], 'GET', phone)).toBe(false);
    expect(adminMay(AdminRole.SUPER_ADMIN, ['admins'], 'GET', phone)).toBe(false);
    expect(adminMay(AdminRole.SUPER_ADMIN, ['settings'], 'GET', phone)).toBe(false);
    expect(adminMay(AdminRole.SUPER_ADMIN, ['vendors'], 'POST', phone)).toBe(true);
    // One allowed area is enough, as off the phone.
    expect(adminMay(AdminRole.SUPER_ADMIN, ['settings', 'catalog'], 'GET', phone)).toBe(true);
    expect(adminMay(AdminRole.SUPER_ADMIN, [...ADMIN_AREAS], 'GET', phone)).toBe(true);
  });

  it('on the phone a role keeps only the intersection of its areas and the phone list; ANALYST stays read-only', () => {
    expect(adminMay(AdminRole.ANALYST, ['settings'], 'GET', phone)).toBe(false);
    expect(adminMay(AdminRole.ANALYST, ['vendors'], 'GET', phone)).toBe(true);
    expect(adminMay(AdminRole.ANALYST, ['vendors'], 'POST', phone)).toBe(false);
    expect(adminMay(AdminRole.VENDOR_OPS, ['vendors'], 'POST', { phoneAreas: ['catalog'] })).toBe(false);
    expect(adminMay(AdminRole.VENDOR_OPS, ['catalog'], 'POST', { phoneAreas: ['catalog'] })).toBe(true);
  });

  it('effectiveAreas: full role list off the phone, the reduced list on it (what /admin/me reports)', () => {
    expect(effectiveAreas(AdminRole.SUPER_ADMIN)).toEqual(ROLE_AREAS[AdminRole.SUPER_ADMIN]);
    expect(effectiveAreas(AdminRole.SUPER_ADMIN, phone)).toEqual(['vendors', 'catalog', 'moderation', 'content', 'users', 'audit']);
    expect(effectiveAreas(AdminRole.CONTENT_EDITOR, phone)).toEqual(['content', 'audit']);
    expect(effectiveAreas(AdminRole.VENDOR_OPS, { phoneAreas: ['content'] })).toEqual([]);
  });

  it('MD1 default set leaves out admin team and settings', () => {
    expect(DEFAULT_APP_ADMIN_AREAS).not.toContain('admins');
    expect(DEFAULT_APP_ADMIN_AREAS).not.toContain('settings');
  });

  it('parseAdminAreas reports unknown names and drops duplicates', () => {
    expect(parseAdminAreas(' vendors, catalog ,vendors')).toEqual({ areas: ['vendors', 'catalog'], unknown: [] });
    expect(parseAdminAreas('vendors,costs').unknown).toEqual(['costs']);
  });
});

describe('surfaceFromHeader', () => {
  it('reads known values, anything else is the legacy `all`', () => {
    expect(surfaceFromHeader('app')).toBe('app');
    expect(surfaceFromHeader(' ADMIN ')).toBe('admin');
    expect(surfaceFromHeader(['partner', 'admin'])).toBe('partner');
    expect(surfaceFromHeader(undefined)).toBe('all');
    expect(surfaceFromHeader('')).toBe('all');
    expect(surfaceFromHeader('root')).toBe('all');
  });
});
