import type { ComponentType } from 'react';
import type { RouteObject } from 'react-router';
import { panelErrorElement } from '../embed/EmbedPanel';
import { ChangePasswordPage } from '../pages/auth/ChangePasswordPage';
import { type PanelOptions, PanelShell } from './panelShell';
// Type only: erased from the output, so the panel stays out of this chunk.
import type * as AdminPanelModule from './panels/adminPanel';

/** The admin console, served under `/admin` on the `admin`, `app` and `all` surfaces. Its code is one lazy chunk. */
type AdminPanel = typeof AdminPanelModule;
// One request for the layout and the page that open together; a failed fetch is not remembered, so the next try refetches.
let pending: Promise<AdminPanel> | undefined;
const load = (): Promise<AdminPanel> =>
  (pending ??= import('./panels/adminPanel').catch((error: unknown) => {
    pending = undefined;
    throw error;
  }));

function page(pick: (panel: AdminPanel) => ComponentType) {
  return async () => ({ Component: pick(await load()) });
}

export function adminPanelRoute(options: PanelOptions = {}): RouteObject {
  return {
    path: '/admin',
    errorElement: panelErrorElement(),
    lazy: async () => {
      const { AdminLayout } = await load();
      return {
        element: (
          <PanelShell prefix="/admin" roles={['ADMIN']} embeddedOnly={options.embeddedOnly}>
            <AdminLayout />
          </PanelShell>
        ),
      };
    },
    children: [
      // A09: every role opens on the overview.
      { index: true, lazy: page((p) => p.AdminOverviewPage) },
      { path: 'analytics', lazy: page((p) => p.AdminAnalyticsPage) },
      { path: 'vendors', lazy: page((p) => p.AdminVendorsPage) },
      { path: 'vendors/:id', lazy: page((p) => p.AdminVendorDetailPage) },
      { path: 'vendors/:id/review', lazy: page((p) => p.AdminVendorReviewPage) },
      { path: 'moderation', lazy: page((p) => p.AdminModerationPage) },
      { path: 'moderation/reports/:id', lazy: page((p) => p.AdminReportDetailPage) },
      { path: 'moderation/replies', lazy: page((p) => p.AdminReplyQueuePage) },
      { path: 'moderation/queue', lazy: page((p) => p.AdminQueuePage) },
      { path: 'moderation/messages', lazy: page((p) => p.AdminMessageReportsPage) },
      { path: 'audit-log', lazy: page((p) => p.AdminAuditLogPage) },
      { path: 'products', lazy: page((p) => p.AdminProductsPage) },
      { path: 'products/models', lazy: page((p) => p.AdminModelsPage) },
      { path: 'products/models/:id', lazy: page((p) => p.AdminModelDetailPage) },
      { path: 'products/placement', lazy: page((p) => p.AdminPlacementPage) },
      { path: 'products/proxy-meshes', lazy: page((p) => p.AdminProxyMeshesPage) },
      { path: 'products/:id', lazy: page((p) => p.AdminProductDetailPage) },
      // MOD-2: the modular authoring pages are lazy (the detail page pulls in the preview's three.js only when opened).
      {
        path: 'modular-systems',
        lazy: async () => ({ Component: (await import('../pages/admin/AdminModularSystemsPage')).AdminModularSystemsPage }),
      },
      {
        path: 'modular-systems/new',
        lazy: async () => ({ Component: (await import('../pages/admin/AdminModularNewPage')).AdminModularNewPage }),
      },
      {
        path: 'modular-systems/:id',
        lazy: async () => ({ Component: (await import('../pages/admin/AdminModularSystemPage')).AdminModularSystemPage }),
      },
      // M9-4 P1d: the owner's calibration page (flag-gated; the API answers 404 to anyone else).
      {
        path: 'match-calibration',
        lazy: async () => ({ Component: (await import('../pages/admin/AdminMatchCalibrationPage')).AdminMatchCalibrationPage }),
      },
      { path: 'categories', lazy: page((p) => p.AdminCategoriesPage) },
      { path: 'showcase', lazy: page((p) => p.AdminShowcasePage) },
      { path: 'settings', lazy: page((p) => p.AdminSettingsPage) },
      { path: 'settings/policies', lazy: page((p) => p.AdminPoliciesPage) },
      { path: 'settings/plans', lazy: page((p) => p.AdminPlansPage) },
      { path: 'settings/costs', lazy: page((p) => p.AdminCostsPage) },
      { path: 'account', lazy: page((p) => p.AdminProfilePage) },
      { path: 'account/password', element: <ChangePasswordPage backTo="/admin/account" /> },
      { path: 'users', lazy: page((p) => p.AdminCustomersPage) },
      { path: 'users/admins', lazy: page((p) => p.AdminTeamPage) },
    ],
  };
}
