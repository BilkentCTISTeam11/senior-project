import { describe, expect, it } from 'vitest';
import { type AdminArea, adminTabs, navTarget, settingsNav, vendorsNav } from './nav';

/** Mirrors ROLE_AREAS in apps/api/src/admin/admin-access.ts. */
const ALL: AdminArea[] = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'];
const ROLES: Record<string, AdminArea[]> = {
  SUPER_ADMIN: ALL,
  MODERATOR: ['moderation', 'catalog', 'users', 'audit'],
  VENDOR_OPS: ['vendors', 'catalog', 'audit'],
  CONTENT_EDITOR: ['content', 'audit'],
  ANALYST: ALL,
};
const settingsTab = adminTabs.find((tab) => tab.key === 'admin.nav.settings')!;
const visible = (areas: AdminArea[], commerceAvailable = false) => settingsNav
  .filter((item) => navTarget(item, areas, commerceAvailable) !== null)
  .map((item) => item.to);

describe('admin Ayarlar navigation (profile settings)', () => {
  it('leads roles that cover the settings area to the system settings', () => {
    expect(navTarget(settingsTab, ROLES.SUPER_ADMIN)).toBe('/admin/settings');
    expect(navTarget(settingsTab, ROLES.ANALYST)).toBe('/admin/settings');
  });

  it.each(['MODERATOR', 'VENDOR_OPS', 'CONTENT_EDITOR'])('leads %s to its own profile settings', (role) => {
    expect(navTarget(settingsTab, ROLES[role])).toBe('/admin/account');
  });

  it('keeps the tab highlighted on the profile pages', () => {
    expect(settingsTab.also).toContain('/admin/account');
  });

  it('shows the commission link when commerce and the settings area are available', () => {
    const path = '/admin/settings/commissions';
    expect(visible(ROLES.SUPER_ADMIN!, true)).toContain(path);
    expect(visible(ROLES.SUPER_ADMIN!)).not.toContain(path);
    expect(visible(ROLES.CONTENT_EDITOR!, true)).not.toContain(path);
  });

  it('lists the profile settings for every role and the system pages only for the roles that cover them', () => {
    for (const areas of Object.values(ROLES)) expect(visible(areas)).toContain('/admin/account');
    expect(visible(ROLES.SUPER_ADMIN!)).toEqual(['/admin/settings', '/admin/settings/policies', '/admin/settings/plans', '/admin/settings/costs', '/admin/account']);
    expect(visible(ROLES.CONTENT_EDITOR!)).toEqual(['/admin/account']);
    expect(visible(ROLES.MODERATOR!)).toEqual(['/admin/settings/costs', '/admin/account']);
  });
});

describe('admin Vendorlar navigation (PRO-V1-8)', () => {
  const links = (areas: AdminArea[]) => vendorsNav.map((item) => navTarget(item, areas));

  it('leads the vendor roles to the applications and the supplier report, and nobody else', () => {
    expect(links(ROLES.VENDOR_OPS!)).toEqual(['/admin/vendors', '/admin/external-suppliers']);
    expect(links(ROLES.MODERATOR!)).toEqual([null, null]);
  });

  it('keeps the tab highlighted on the report', () => {
    expect(adminTabs.find((tab) => tab.key === 'admin.nav.vendors')!.also).toContain('/admin/external-suppliers');
  });
});
