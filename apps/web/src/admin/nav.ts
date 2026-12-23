import {
  FolderTree,
  History,
  LayoutDashboard,
  LayoutTemplate,
  type LucideIcon,
  Package,
  Settings,
  ShieldAlert,
  Store,
  Users,
} from 'lucide-react';

/**
 * Admin console navigation (Figma "04 Admin Wireframes"): every section, the activity log included, in one bar fixed
 * to the bottom of the screen (the same pattern as the vendor portal). Tabs switch on (`ready`) as their phase ships, so the bar never links to a missing screen.
 * `areas` mirrors the API's console areas (apps/api/src/admin/admin-access.ts): an item shows when the signed-in
 * admin's role covers one of them (A14). The API enforces the same rule on every request.
 */
export type AdminArea = 'vendors' | 'catalog' | 'moderation' | 'content' | 'users' | 'settings' | 'admins' | 'audit';

export interface AdminNavItem {
  to: string;
  key: string;
  end?: boolean;
  ready: boolean;
  requiresCommerce?: boolean;
  areas: AdminArea[];
  /** Other paths that belong to the tab (it stays highlighted on them). */
  also?: string[];
  /** Icon of the section in the bottom bar. */
  Icon?: LucideIcon;
  /** Where the tab leads when the role covers only some of its sub-pages. */
  alternatives?: { to: string; areas: AdminArea[] }[];
}

export const adminTabs: AdminNavItem[] = [
  { to: '/admin', key: 'admin.nav.overview', end: true, ready: true, areas: ['audit'], Icon: LayoutDashboard, also: ['/admin/analytics'] },
  { to: '/admin/vendors', key: 'admin.nav.vendors', ready: true, areas: ['vendors'], Icon: Store, also: ['/admin/external-suppliers'] },
  { to: '/admin/products', key: 'admin.nav.products', ready: true, areas: ['catalog'], Icon: Package },
  {
    to: '/admin/moderation',
    key: 'admin.nav.moderation',
    ready: true,
    areas: ['moderation', 'vendors'],
    Icon: ShieldAlert,
    alternatives: [{ to: '/admin/moderation/queue', areas: ['vendors'] }],
  },
  { to: '/admin/categories', key: 'admin.nav.categories', ready: true, areas: ['content'], Icon: FolderTree },
  { to: '/admin/showcase', key: 'admin.nav.showcase', ready: true, areas: ['content'], Icon: LayoutTemplate },
  {
    to: '/admin/users',
    key: 'admin.nav.users',
    ready: true,
    areas: ['users', 'admins'],
    Icon: Users,
    alternatives: [{ to: '/admin/users/admins', areas: ['admins'] }],
  },
  {
    // Every role reaches its own profile settings here ('audit' is the area every role has); the system settings
    // stay with the roles that cover 'settings'.
    to: '/admin/settings',
    key: 'admin.nav.settings',
    ready: true,
    areas: ['settings', 'audit'],
    Icon: Settings,
    also: ['/admin/settings', '/admin/account'],
    alternatives: [{ to: '/admin/account', areas: ['audit'] }],
  },
  { to: '/admin/audit-log', key: 'admin.nav.auditLog', ready: true, areas: ['audit'], Icon: History },
];

/** Vendorlar: applications and stores (A01), the off-platform suppliers of client projects (PRO-V1-8; shown while the feature is on). */
export const vendorsNav: AdminNavItem[] = [
  { to: '/admin/vendors', key: 'admin.nav.vendorList', ready: true, areas: ['vendors'] },
  { to: '/admin/external-suppliers', key: 'admin.nav.externalSuppliers', ready: true, areas: ['vendors'] },
];

/**
 * Moderasyon: reported reviews (A06/A07), reply pre-approval (A21), the reports & appeals queue (A15), message
 * reports (A28). The activity log (A08) is its own section in the bottom bar.
 */
export const moderationNav: AdminNavItem[] = [
  { to: '/admin/moderation', key: 'admin.nav.reports', end: true, ready: true, areas: ['moderation'] },
  { to: '/admin/moderation/replies', key: 'admin.nav.replies', ready: true, areas: ['moderation'] },
  { to: '/admin/moderation/queue', key: 'admin.nav.queue', ready: true, areas: ['moderation', 'vendors'] },
  { to: '/admin/moderation/messages', key: 'admin.nav.messageReports', ready: true, areas: ['moderation'] },
];

/** Ürünler: listing review (A10/A11), 3D models and Tier 1 (A20), placement (A22), proxy meshes (A23), modular systems (MOD-2). */
export const productsNav: AdminNavItem[] = [
  { to: '/admin/products', key: 'admin.nav.productQueue', end: true, ready: true, areas: ['catalog'] },
  { to: '/admin/products/models', key: 'admin.nav.models', ready: true, areas: ['catalog'] },
  { to: '/admin/products/placement', key: 'admin.nav.placement', ready: true, areas: ['catalog'] },
  { to: '/admin/products/proxy-meshes', key: 'admin.nav.proxyMeshes', ready: true, areas: ['catalog'] },
  { to: '/admin/modular-systems', key: 'admin.nav.modularSystems', ready: true, areas: ['catalog'] },
];

/**
 * Ayarlar: system settings and status (A18), policies (A17), plans and limits (A19), costs and infrastructure (A26),
 * and the signed-in admin's own profile settings (every role: 'audit' is the area all roles have).
 */
export const settingsNav: AdminNavItem[] = [
  { to: '/admin/settings', key: 'admin.nav.systemSettings', end: true, ready: true, areas: ['settings'] },
  { to: '/admin/settings/policies', key: 'admin.nav.policies', ready: true, areas: ['settings'] },
  { to: '/admin/settings/plans', key: 'admin.nav.plans', ready: true, areas: ['settings'] },
  { to: '/admin/settings/commissions', key: 'commerce.commissionRules', ready: true, areas: ['settings'], requiresCommerce: true },
  { to: '/admin/settings/costs', key: 'admin.nav.costs', ready: true, areas: ['settings', 'catalog'] },
  { to: '/admin/account', key: 'admin.nav.profile', ready: true, areas: ['audit'] },
];

/** Özet: the overview (A09) and platform analytics (A16); every role reads both. */
export const overviewNav: AdminNavItem[] = [
  { to: '/admin', key: 'admin.nav.overview', end: true, ready: true, areas: ['audit'] },
  { to: '/admin/analytics', key: 'admin.nav.analytics', ready: true, areas: ['audit'] },
];

/** Kullanıcılar: customers (A24), verified-professional applications (PRO-V1-1), the admin team and roles (A14). */
export const usersNav: AdminNavItem[] = [
  { to: '/admin/users', key: 'admin.nav.customers', end: true, ready: true, areas: ['users'] },
  { to: '/admin/users/professionals', key: 'admin.nav.professionals', ready: true, areas: ['users'] },
  { to: '/admin/users/admins', key: 'admin.nav.adminTeam', ready: true, areas: ['admins'] },
];

/** The link an item leads to for this admin, or null when the role covers none of it. */
export function navTarget(item: AdminNavItem, areas: readonly AdminArea[] | undefined, commerceAvailable = false): string | null {
  if (!item.ready || (item.requiresCommerce && !commerceAvailable)) return null;
  // Until /admin/me has answered, show everything (the API still refuses what the role does not cover).
  if (!areas) return item.to;
  if (item.areas.some((a) => areas.includes(a))) {
    const primary = item.alternatives ? item.areas.filter((a) => !item.alternatives!.some((alt) => alt.areas.includes(a))) : item.areas;
    if (primary.some((a) => areas.includes(a))) return item.to;
    return item.alternatives?.find((alt) => alt.areas.some((a) => areas.includes(a)))?.to ?? item.to;
  }
  return null;
}
