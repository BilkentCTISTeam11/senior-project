/**
 * Admin console navigation (Figma "04 Admin Wireframes"): quick links in the dark header and the tab bar under
 * each page title. Tabs switch on (`ready`) as their phase ships, so the bar never links to a missing screen.
 */
export interface AdminNavItem {
  to: string;
  key: string;
  end?: boolean;
  ready: boolean;
}

export const adminTabs: AdminNavItem[] = [
  { to: '/admin', key: 'admin.nav.overview', end: true, ready: false },
  { to: '/admin/vendors', key: 'admin.nav.vendors', ready: true },
  { to: '/admin/products', key: 'admin.nav.products', ready: false },
  { to: '/admin/moderation', key: 'admin.nav.moderation', ready: false },
  { to: '/admin/categories', key: 'admin.nav.categories', ready: false },
  { to: '/admin/showcase', key: 'admin.nav.showcase', ready: false },
  { to: '/admin/users', key: 'admin.nav.users', ready: false },
  { to: '/admin/settings', key: 'admin.nav.settings', ready: false },
];

export const adminQuickLinks: AdminNavItem[] = [
  { to: '/admin/vendors', key: 'admin.nav.vendors', ready: true },
  { to: '/admin/moderation', key: 'admin.nav.moderation', ready: false },
  { to: '/admin/audit-log', key: 'admin.nav.auditLog', ready: false },
];
