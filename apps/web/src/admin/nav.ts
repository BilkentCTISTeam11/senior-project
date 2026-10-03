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
  { to: '/admin/products', key: 'admin.nav.products', ready: true },
  { to: '/admin/moderation', key: 'admin.nav.moderation', ready: true },
  { to: '/admin/categories', key: 'admin.nav.categories', ready: true },
  { to: '/admin/showcase', key: 'admin.nav.showcase', ready: true },
  { to: '/admin/users', key: 'admin.nav.users', ready: false },
  { to: '/admin/settings', key: 'admin.nav.settings', ready: true },
];

export const adminQuickLinks: AdminNavItem[] = [
  { to: '/admin/vendors', key: 'admin.nav.vendors', ready: true },
  { to: '/admin/moderation', key: 'admin.nav.moderation', ready: true },
  { to: '/admin/audit-log', key: 'admin.nav.auditLog', ready: true },
];

/** Moderasyon: reported reviews (A06/A07), reply pre-approval (A21), the activity log (A08). */
export const moderationNav: AdminNavItem[] = [
  { to: '/admin/moderation', key: 'admin.nav.reports', end: true, ready: true },
  { to: '/admin/moderation/replies', key: 'admin.nav.replies', ready: true },
  { to: '/admin/audit-log', key: 'admin.nav.auditLog', ready: true },
];

/** Ürünler: listing review (A10/A11), 3D models and Tier 1 (A20), placement (A22), proxy meshes (A23). */
export const productsNav: AdminNavItem[] = [
  { to: '/admin/products', key: 'admin.nav.productQueue', end: true, ready: true },
  { to: '/admin/products/models', key: 'admin.nav.models', ready: true },
  { to: '/admin/products/placement', key: 'admin.nav.placement', ready: true },
  { to: '/admin/products/proxy-meshes', key: 'admin.nav.proxyMeshes', ready: true },
];

/** Ayarlar: system settings and status (A18), policies (A17); limits (A19) and costs (A26) follow in Faz 6. */
export const settingsNav: AdminNavItem[] = [
  { to: '/admin/settings', key: 'admin.nav.systemSettings', end: true, ready: true },
  { to: '/admin/settings/policies', key: 'admin.nav.policies', ready: true },
];
