import type { ComponentType } from 'react';
import type { RouteObject } from 'react-router';
import type { AccountStatus } from '../components/ui/StatusBadge';
import { panelErrorElement } from '../embed/EmbedPanel';
import { ChangePasswordPage } from '../pages/auth/ChangePasswordPage';
import { PartnerLandingPage } from '../pages/partner/PartnerLandingPage';
import { PartnerRegisterAlias } from '../pages/partner/PartnerRegisterAlias';
import { type PanelOptions, PanelShell } from './panelShell';
// Type only: erased from the output, so the panel stays out of this chunk.
import type * as VendorPanelModule from './panels/vendorPanel';

/** The vendor portal, served under `/vendor` on the `partner`, `app` and `all` surfaces. Its code is one lazy chunk. */
type VendorPanel = typeof VendorPanelModule;
// One request for the layout and the page that open together; a failed fetch is not remembered, so the next try refetches.
let pending: Promise<VendorPanel> | undefined;
const load = (): Promise<VendorPanel> =>
  (pending ??= import('./panels/vendorPanel').catch((error: unknown) => {
    pending = undefined;
    throw error;
  }));

/** A portal page. */
function page(pick: (panel: VendorPanel) => ComponentType) {
  return async () => ({ Component: pick(await load()) });
}

/** A portal page behind the store-status guard. */
function gated(statuses: AccountStatus[], pick: (panel: VendorPanel) => ComponentType) {
  return async () => {
    const panel = await load();
    const { VendorRoute } = panel;
    const Page = pick(panel);
    return {
      element: (
        <VendorRoute statuses={statuses}>
          <Page />
        </VendorRoute>
      ),
    };
  };
}

const APPROVED: AccountStatus[] = ['APPROVED'];
const APPROVED_OR_SUSPENDED: AccountStatus[] = ['APPROVED', 'SUSPENDED'];

/**
 * The partner host's own pages (2.2, phase P5): the vendor landing at `/` and `/register` as an alias of the vendor
 * application. Only on the `partner` surface; `all` and `app` keep today's `/` and `/register`.
 */
export function partnerHomeRoutes(): RouteObject[] {
  return [
    { path: '/', Component: PartnerLandingPage },
    { path: 'register', Component: PartnerRegisterAlias },
  ];
}

/**
 * OC-37 §4: only the model, turnable, for the phone's bare webview. A sibling of the panel's layout route (its longer path
 * wins), so it has the panel's shell and none of its header, padding or banners. The API refuses an account that may not see it.
 */
export function vendorModelPreviewRoute(options: PanelOptions = {}): RouteObject {
  return {
    path: '/vendor/products/:id/photo-model/preview',
    errorElement: panelErrorElement(),
    lazy: async () => {
      const { VendorPhotoModelPreviewPage } = await load();
      return {
        element: (
          <PanelShell prefix="/vendor" roles={['VENDOR_USER']} embeddedOnly={options.embeddedOnly}>
            <VendorPhotoModelPreviewPage />
          </PanelShell>
        ),
      };
    },
  };
}

export function vendorPanelRoute(options: PanelOptions = {}): RouteObject {
  return {
    path: '/vendor',
    errorElement: panelErrorElement(),
    lazy: async () => {
      const { VendorLayout } = await load();
      return {
        element: (
          <PanelShell prefix="/vendor" roles={['VENDOR_USER']} embeddedOnly={options.embeddedOnly}>
            <VendorLayout />
          </PanelShell>
        ),
      };
    },
    children: [
      { index: true, lazy: page((p) => p.VendorHomePage) },
      { path: 'products', lazy: page((p) => p.VendorProductsPage) },
      // A new listing (one by one or from CSV) waits for the approval; existing drafts stay editable.
      { path: 'products/new', lazy: gated(APPROVED, (p) => p.VendorProductEditPage) },
      { path: 'products/:id', lazy: page((p) => p.VendorProductEditPage) },
      { path: 'products/:id/model', lazy: gated(APPROVED, (p) => p.VendorModelPage) },
      // OC-10a part 11: the model from photos. Under /vendor, so the mobile app's panel webview opens it like any vendor page.
      { path: 'products/:id/photo-model', lazy: gated(APPROVED, (p) => p.VendorPhotoModelPage) },
      { path: '3d-support', lazy: gated(APPROVED, (p) => p.Vendor3dSupportPage) },
      { path: 'stock', lazy: page((p) => p.VendorStockPage) },
      { path: 'stock/import', lazy: gated(APPROVED, (p) => p.VendorImportPage) },
      { path: 'inbox', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorInboxPage) },
      { path: 'inbox/:id', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorInboxPage) },
      { path: 'reviews', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorReviewsPage) },
      { path: 'reviews/products', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorProductReviewsPage) },
      { path: 'reviews/analytics', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorReviewAnalyticsPage) },
      { path: 'reviews/:id', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorReviewDetailPage) },
      { path: 'store-rating', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorStoreRatingPage) },
      { path: 'campaigns', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorCampaignsPage) },
      { path: 'plan', lazy: page((p) => p.VendorPlanPage) },
      { path: 'orders', lazy: page((p) => p.VendorCommerceOrdersPage) },
      { path: 'orders/payment-enrollment', lazy: gated(APPROVED, (p) => p.VendorSandboxEnrollmentPage) },
      { path: 'orders/:id', lazy: page((p) => p.VendorCommerceOrdersPage) },
      { path: 'analytics', lazy: page((p) => p.VendorAnalyticsPage) },
      { path: 'analytics/performance', lazy: page((p) => p.VendorPerformancePage) },
      { path: 'store', lazy: page((p) => p.VendorStorePage) },
      { path: 'store/locations', lazy: page((p) => p.VendorLocationsPage) },
      { path: 'settings', lazy: page((p) => p.VendorSettingsPage) },
      // z8tj1j04hq: the user's own profile settings; no VendorRoute, so every store status (PENDING too) reaches it.
      { path: 'profile', lazy: page((p) => p.VendorProfilePage) },
      { path: 'settings/password', element: <ChangePasswordPage backTo="/vendor/settings" /> },
      // GENEL-12: leads back to the settings while the server does not offer the sign-in code.
      { path: 'settings/two-step', lazy: page((p) => p.VendorTwoStepPage) },
      { path: 'appeal', lazy: page((p) => p.VendorAppealPage) },
      { path: 'inquiries', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorInquiriesPage) },
      { path: 'inquiries/:id', lazy: gated(APPROVED_OR_SUSPENDED, (p) => p.VendorInquiryDetailPage) },
    ],
  };
}
