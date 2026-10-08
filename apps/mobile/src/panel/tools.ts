
export type AdminArea = 'vendors' | 'catalog' | 'moderation' | 'content' | 'users' | 'settings' | 'admins' | 'audit';
export interface PanelTool { key: string; path: string; areas?: readonly AdminArea[] }

// Verified against web/router.tsx: models live on each product, team on settings, decisions on overview.
export const vendorTools: readonly PanelTool[] = [
  { key: 'products', path: '/vendor/products' },
  { key: 'newProduct', path: '/vendor/products/new' },
  { key: 'csvImport', path: '/vendor/stock/import' },
  { key: 'campaigns', path: '/vendor/campaigns' },
  { key: 'store', path: '/vendor/store' },
  { key: 'locations', path: '/vendor/store/locations' },
  { key: 'team', path: '/vendor/settings' },
  { key: 'settings', path: '/vendor/settings' },
  { key: 'models', path: '/vendor/products' },
  { key: 'support3d', path: '/vendor/3d-support' },
  { key: 'reviewAnalytics', path: '/vendor/reviews/analytics' },
  { key: 'analytics', path: '/vendor/analytics' },
  { key: 'performance', path: '/vendor/analytics/performance' },
  { key: 'decision', path: '/vendor' },
  { key: 'appeal', path: '/vendor/appeal' },
  { key: 'plan', path: '/vendor/plan' },
];

// Areas mirror the web sub-navigation, including catalog access to costs.
export const adminTools: readonly PanelTool[] = [
  { key: 'modelReview', path: '/admin/products/models', areas: ['catalog'] },
  { key: 'placement', path: '/admin/products/placement', areas: ['catalog'] },
  { key: 'proxyMeshes', path: '/admin/products/proxy-meshes', areas: ['catalog'] },
  { key: 'categories', path: '/admin/categories', areas: ['content'] },
  { key: 'showcase', path: '/admin/showcase', areas: ['content'] },
  { key: 'adminTeam', path: '/admin/users/admins', areas: ['admins'] },
  { key: 'policies', path: '/admin/settings/policies', areas: ['settings'] },
  { key: 'settings', path: '/admin/settings', areas: ['settings'] },
  { key: 'plans', path: '/admin/settings/plans', areas: ['settings'] },
  { key: 'costs', path: '/admin/settings/costs', areas: ['settings', 'catalog'] },
  { key: 'analytics', path: '/admin/analytics', areas: ['audit'] },
  { key: 'auditLog', path: '/admin/audit-log', areas: ['audit'] },
];

export function adminToolsForAreas(areas: readonly AdminArea[] | undefined): readonly PanelTool[] {
  return areas ? adminTools.filter((tool) => tool.areas?.some((area) => areas.includes(area))) : [];
}

