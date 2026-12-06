import { EmbedPanel, panelErrorElement } from './embed/EmbedPanel';
import { createBrowserRouter } from 'react-router';
import { CommerceOnly, RequireAuth, RequireRole } from './auth/RequireAuth';
import { BuildingPage } from './pages/BuildingPage';
import { BuildingsPage } from './pages/BuildingsPage';
import { HomeDesignPage } from './pages/HomeDesignPage';
import { HomeDetailPage } from './pages/HomeDetailPage';
import { SharePage } from './pages/SharePage';
import { PrivacyPage } from './pages/legal/PrivacyPage';
import { InvitePage } from './pages/InvitePage';
import { EditorPage } from './editor/EditorPage';
import { EmbedHost } from './embed/EmbedHost';
import { MessagesPage } from './pages/messages/MessagesPage';
import { NewMessagePage } from './pages/messages/NewMessagePage';
import { ThreadPage } from './pages/messages/ThreadPage';
import { VendorInboxPage } from './pages/vendor/VendorInboxPage';
import { AdminLayout } from './layouts/AdminLayout';
import { AppLayout } from './layouts/AppLayout';
import { AuthLayout } from './layouts/AuthLayout';
import { VendorLayout } from './layouts/VendorLayout';
import { AdminAuditLogPage } from './pages/admin/AdminAuditLogPage';
import { AdminCategoriesPage } from './pages/admin/AdminCategoriesPage';
import { AdminCustomersPage } from './pages/admin/AdminCustomersPage';
import { AdminAnalyticsPage } from './pages/admin/AdminAnalyticsPage';
import { AdminCostsPage } from './pages/admin/AdminCostsPage';
import { AdminMessageReportsPage } from './pages/admin/AdminMessageReportsPage';
import { AdminOverviewPage } from './pages/admin/AdminOverviewPage';
import { AdminPlansPage } from './pages/admin/AdminPlansPage';
import { AdminModelDetailPage } from './pages/admin/AdminModelDetailPage';
import { AdminModelsPage } from './pages/admin/AdminModelsPage';
import { AdminModerationPage } from './pages/admin/AdminModerationPage';
import { AdminPlacementPage } from './pages/admin/AdminPlacementPage';
import { AdminPoliciesPage } from './pages/admin/AdminPoliciesPage';
import { AdminQueuePage } from './pages/admin/AdminQueuePage';
import { AdminProductDetailPage } from './pages/admin/AdminProductDetailPage';
import { AdminProductsPage } from './pages/admin/AdminProductsPage';
import { AdminProfilePage } from './pages/admin/AdminProfilePage';
import { AdminProxyMeshesPage } from './pages/admin/AdminProxyMeshesPage';
import { AdminReplyQueuePage } from './pages/admin/AdminReplyQueuePage';
import { AdminReportDetailPage } from './pages/admin/AdminReportDetailPage';
import { AdminSettingsPage } from './pages/admin/AdminSettingsPage';
import { AdminShowcasePage } from './pages/admin/AdminShowcasePage';
import { AdminTeamPage } from './pages/admin/AdminTeamPage';
import { AdminVendorDetailPage } from './pages/admin/AdminVendorDetailPage';
import { AdminVendorReviewPage } from './pages/admin/AdminVendorReviewPage';
import { AdminVendorsPage } from './pages/admin/AdminVendorsPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterChoicePage } from './pages/auth/RegisterChoicePage';
import { RegisterUserPage } from './pages/auth/RegisterUserPage';
import { RegisterVendorPage } from './pages/auth/RegisterVendorPage';
import { VendorSubmittedPage } from './pages/auth/VendorSubmittedPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';
import {
  ForgotPasswordPage,
  ForgotPasswordSentPage,
  ResetPasswordPage,
} from './pages/auth/ForgotPasswordPages';
import { DiscoverPage } from './pages/DiscoverPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { MapPage } from './pages/MapPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { CreditsPage } from './pages/CreditsPage';
import { ProductPage } from './pages/ProductPage';
import { SearchPage } from './pages/SearchPage';
import { VendorPage } from './pages/VendorPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { SettingsPage } from './pages/SettingsPage';
import { ChangePasswordPage } from './pages/auth/ChangePasswordPage';
import { AccountDeletedPage, DeleteAccountPage } from './pages/auth/DeleteAccountPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { PlansPage } from './pages/PlansPage';
import { ProfilePage } from './pages/ProfilePage';
import { RoomConfiguratorPage } from './pages/RoomConfiguratorPage';
import { RoomNewPage } from './pages/RoomNewPage';
import { RoomsPage } from './pages/RoomsPage';
import { RoomTemplatesPage } from './pages/RoomTemplatesPage';
import { VendorHomePage } from './pages/vendor/VendorHomePage';
import { VendorProductEditPage } from './pages/vendor/VendorProductEditPage';
import { Vendor3dSupportPage } from './pages/vendor/Vendor3dSupportPage';
import { VendorImportPage } from './pages/vendor/VendorImportPage';
import { VendorInquiriesPage } from './pages/vendor/VendorInquiriesPage';
import { VendorInquiryDetailPage } from './pages/vendor/VendorInquiryDetailPage';
import { VendorModelPage } from './pages/vendor/VendorModelPage';
import { VendorProductReviewsPage } from './pages/vendor/VendorProductReviewsPage';
import { VendorProductsPage } from './pages/vendor/VendorProductsPage';
import { VendorReviewAnalyticsPage } from './pages/vendor/VendorReviewAnalyticsPage';
import { VendorReviewDetailPage } from './pages/vendor/VendorReviewDetailPage';
import { VendorReviewsPage } from './pages/vendor/VendorReviewsPage';
import { VendorStoreRatingPage } from './pages/vendor/VendorStoreRatingPage';
import { VendorAnalyticsPage } from './pages/vendor/VendorAnalyticsPage';
import { VendorAppealPage } from './pages/vendor/VendorAppealPage';
import { VendorPerformancePage } from './pages/vendor/VendorPerformancePage';
import { VendorCampaignsPage } from './pages/vendor/VendorCampaignsPage';
import { VendorPlanPage } from './pages/vendor/VendorPlanPage';
import { VendorLocationsPage } from './pages/vendor/VendorLocationsPage';
import { VendorStorePage } from './pages/vendor/VendorStorePage';
import { VendorSettingsPage } from './pages/vendor/VendorSettingsPage';
import { VendorProfilePage } from './pages/vendor/VendorProfilePage';
import { VendorInvitePage } from './pages/auth/VendorInvitePage';
import { AdminInvitePage } from './pages/auth/AdminInvitePage';
import { VendorStockPage } from './pages/vendor/VendorStockPage';
import { VendorRoute } from './vendor/components/VendorRoute';
import { buildingPerfRoutes } from './buildings/buildingPerfRoutes';

/**
 * One web deployable, three experiences separated by route and role (CON-17):
 *   /          end-user (guest-browsable, FR-ACC-07; vendor accounts are sent to /vendor)
 *   /vendor    vendor portal (VENDOR_USER)
 *   /admin     admin console (ADMIN)
 */
export const router = createBrowserRouter([
  // LV-8i-1d: the render harness (real editor three components + the real render session, no API, no login). Dev server only.
  ...(import.meta.env.DEV
    ? [
        {
          path: '/dev/render-harness',
          lazy: async () => ({ Component: (await import('./dev/render-harness/RenderHarnessPage')).RenderHarnessPage }),
        },
        { path: '/dev/visual-eval', lazy: async () => ({ Component: (await import('./dev/visual-eval/VisualEvalPage')).VisualEvalPage }) },
      ]
    : []),
  { path: '/share/:token', Component: SharePage },
  // M9-3 §6: the privacy notice is public and outside the app shell (the phone opens it without signing in).
  { path: '/privacy', Component: PrivacyPage },
  { path: '/privacy/v/:version', Component: PrivacyPage },
  {
    path: '/embed/product/:slug',
    lazy: async () => ({
      Component: (await import('./pages/ProductPreviewPage')).ProductPreviewPage,
    }),
  },
  // MOD-3a: the standalone modular sofa configurator (web, and the WebView in the app).
  ...['/configure/:systemSlug', '/embed/configure/:systemSlug'].map((path) => ({
    path,
    lazy: async () => ({ Component: (await import('./configurator/ConfiguratorPage')).ConfiguratorPage }),
  })),
  {
    path: '/embed/home/:id',
    lazy: async () => {
      const { EmbedHomeView } = await import('./embed/EmbedHomeView');
      return { Component: EmbedHomeView };
    },
  },
  // P3-8a R3-8: the read-only 3D building view in the phone's WebView (outside the app it redirects to /buildings/:id).
  {
    path: '/embed/building/:id',
    lazy: async () => {
      const { EmbedBuildingView } = await import('./embed/EmbedBuildingView');
      return { Component: EmbedBuildingView };
    },
  },
  // P3-8a R3-9: the building perf page (/dev/building-perf), development only. Keep the guard literal: Vite folds `import.meta.env.DEV`
  // to `false` in a production build, which drops the factory and the page's chunk (asserted by buildings/buildingPerfRoute.test.tsx).
  ...(import.meta.env.DEV ? buildingPerfRoutes() : []),
  {
    path: '/',
    element: (
      <CommerceOnly>
        <AppLayout />
      </CommerceOnly>
    ),
    children: [
      { index: true, Component: DiscoverPage },
      { path: 'search', Component: SearchPage },
      { path: 'assistant', lazy: async () => ({ Component: (await import('./assistant/AssistantPage')).AssistantPage }) },
      { path: 'p/:slug', Component: ProductPage },
      { path: 'v/:slug', Component: VendorPage },
      { path: 'credits', Component: CreditsPage },
      { path: 'map', Component: MapPage },
      {
        path: 'rooms',
        element: (
          <RequireAuth feature="rooms">
            <RoomsPage />
          </RequireAuth>
        ),
      },
      {
        path: 'buildings',
        element: (
          <RequireAuth feature="rooms">
            <BuildingsPage />
          </RequireAuth>
        ),
      },
      {
        path: 'buildings/:id',
        element: (
          <RequireAuth feature="rooms">
            <BuildingPage />
          </RequireAuth>
        ),
      },
      {
        path: 'homes/:id',
        element: (
          <RequireAuth feature="rooms">
            <HomeDetailPage />
          </RequireAuth>
        ),
      },
      {
        path: 'homes/:id/designs/:setId',
        element: (
          <RequireAuth feature="rooms">
            <HomeDesignPage />
          </RequireAuth>
        ),
      },
      {
        path: 'rooms/new',
        element: (
          <RequireAuth feature="rooms">
            <RoomNewPage />
          </RequireAuth>
        ),
      },
      {
        path: 'rooms/new/configurator',
        element: (
          <RequireAuth feature="rooms">
            <RoomConfiguratorPage />
          </RequireAuth>
        ),
      },
      {
        path: 'rooms/new/templates',
        element: (
          <RequireAuth feature="rooms">
            <RoomTemplatesPage />
          </RequireAuth>
        ),
      },
      {
        path: 'favorites',
        element: (
          <RequireAuth feature="favorites">
            <FavoritesPage />
          </RequireAuth>
        ),
      },
      {
        path: 'messages',
        element: (
          <RequireAuth feature="messages">
            <MessagesPage />
          </RequireAuth>
        ),
        children: [{ path: ':id', element: <ThreadPage scope="user" /> }],
      },
      {
        path: 'messages/new',
        element: (
          <RequireAuth feature="messages">
            <NewMessagePage />
          </RequireAuth>
        ),
      },
      { path: 'profile', Component: ProfilePage },
      { path: 'plans', Component: PlansPage },
      {
        path: 'invite/:code',
        element: (
          <RequireAuth>
            <InvitePage />
          </RequireAuth>
        ),
      },
      {
        path: 'settings',
        element: (
          <RequireAuth feature="profile">
            <SettingsPage />
          </RequireAuth>
        ),
      },
      {
        path: 'settings/password',
        element: (
          <RequireAuth feature="profile">
            <ChangePasswordPage />
          </RequireAuth>
        ),
      },
      {
        path: 'settings/delete-account',
        element: (
          <RequireAuth feature="profile">
            <DeleteAccountPage />
          </RequireAuth>
        ),
      },
      { path: 'account-deleted', element: <AccountDeletedPage /> },
      {
        path: 'notifications',
        element: (
          <RequireAuth feature="profile">
            <NotificationsPage />
          </RequireAuth>
        ),
      },
      { path: 'support', element: <PlaceholderPage titleKey="profile.help" /> },
      { path: '*', Component: NotFoundPage },
    ],
  },
  {
    // Full-screen editor (screen 10); needs an account (FR-ACC-08).
    path: '/editor/:designId',
    element: (
      <EmbedHost>
        <CommerceOnly>
          <RequireAuth feature="rooms">
            <EditorPage />
          </RequireAuth>
        </CommerceOnly>
      </EmbedHost>
    ),
  },
  {
    Component: AuthLayout,
    children: [
      { path: 'login', Component: LoginPage },
      { path: 'register', Component: RegisterChoicePage },
      { path: 'register/user', Component: RegisterUserPage },
      { path: 'register/vendor', Component: RegisterVendorPage, handle: { wide: true } },
      { path: 'register/vendor/submitted', Component: VendorSubmittedPage },
      { path: 'verify-email', Component: VerifyEmailPage },
      { path: 'forgot-password', Component: ForgotPasswordPage },
      { path: 'forgot-password/sent', Component: ForgotPasswordSentPage },
      { path: 'reset-password', Component: ResetPasswordPage },
      { path: 'vendor-invite', Component: VendorInvitePage },
      { path: 'admin-invite', Component: AdminInvitePage },
    ],
  },
  {
    path: '/vendor',
    errorElement: panelErrorElement(),
    element: (
      <EmbedPanel prefix="/vendor">
        <RequireRole roles={['VENDOR_USER']}>
          <VendorLayout />
        </RequireRole>
      </EmbedPanel>
    ),
    children: [
      { index: true, Component: VendorHomePage },
      { path: 'products', Component: VendorProductsPage },
      {
        // A new listing (one by one or from CSV) waits for the approval; existing drafts stay editable.
        path: 'products/new',
        element: (
          <VendorRoute statuses={['APPROVED']}>
            <VendorProductEditPage />
          </VendorRoute>
        ),
      },
      { path: 'products/:id', Component: VendorProductEditPage },
      {
        path: 'products/:id/model',
        element: (
          <VendorRoute statuses={['APPROVED']}>
            <VendorModelPage />
          </VendorRoute>
        ),
      },
      {
        path: '3d-support',
        element: (
          <VendorRoute statuses={['APPROVED']}>
            <Vendor3dSupportPage />
          </VendorRoute>
        ),
      },
      { path: 'stock', Component: VendorStockPage },
      {
        path: 'stock/import',
        element: (
          <VendorRoute statuses={['APPROVED']}>
            <VendorImportPage />
          </VendorRoute>
        ),
      },
      {
        path: 'inbox',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorInboxPage />
          </VendorRoute>
        ),
      },
      {
        path: 'inbox/:id',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorInboxPage />
          </VendorRoute>
        ),
      },
      {
        path: 'reviews',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorReviewsPage />
          </VendorRoute>
        ),
      },
      {
        path: 'reviews/products',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorProductReviewsPage />
          </VendorRoute>
        ),
      },
      {
        path: 'reviews/analytics',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorReviewAnalyticsPage />
          </VendorRoute>
        ),
      },
      {
        path: 'reviews/:id',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorReviewDetailPage />
          </VendorRoute>
        ),
      },
      {
        path: 'store-rating',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorStoreRatingPage />
          </VendorRoute>
        ),
      },
      {
        path: 'campaigns',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorCampaignsPage />
          </VendorRoute>
        ),
      },
      { path: 'plan', Component: VendorPlanPage },
      { path: 'analytics', Component: VendorAnalyticsPage },
      { path: 'analytics/performance', Component: VendorPerformancePage },
      { path: 'store', Component: VendorStorePage },
      { path: 'store/locations', Component: VendorLocationsPage },
      { path: 'settings', Component: VendorSettingsPage },
      // z8tj1j04hq: the user's own profile settings; no VendorRoute, so every store status (PENDING too) reaches it.
      { path: 'profile', Component: VendorProfilePage },
      { path: 'settings/password', element: <ChangePasswordPage backTo="/vendor/settings" /> },
      { path: 'appeal', Component: VendorAppealPage },
      {
        path: 'inquiries',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorInquiriesPage />
          </VendorRoute>
        ),
      },
      {
        path: 'inquiries/:id',
        element: (
          <VendorRoute statuses={['APPROVED', 'SUSPENDED']}>
            <VendorInquiryDetailPage />
          </VendorRoute>
        ),
      },
    ],
  },
  {
    path: '/admin',
    errorElement: panelErrorElement(),
    element: (
      <EmbedPanel prefix="/admin">
        <RequireRole roles={['ADMIN']}>
          <AdminLayout />
        </RequireRole>
      </EmbedPanel>
    ),
    children: [
      // A09: every role opens on the overview.
      { index: true, Component: AdminOverviewPage },
      { path: 'analytics', Component: AdminAnalyticsPage },
      { path: 'vendors', Component: AdminVendorsPage },
      { path: 'vendors/:id', Component: AdminVendorDetailPage },
      { path: 'vendors/:id/review', Component: AdminVendorReviewPage },
      { path: 'moderation', Component: AdminModerationPage },
      { path: 'moderation/reports/:id', Component: AdminReportDetailPage },
      { path: 'moderation/replies', Component: AdminReplyQueuePage },
      { path: 'moderation/queue', Component: AdminQueuePage },
      { path: 'moderation/messages', Component: AdminMessageReportsPage },
      { path: 'audit-log', Component: AdminAuditLogPage },
      { path: 'products', Component: AdminProductsPage },
      { path: 'products/models', Component: AdminModelsPage },
      { path: 'products/models/:id', Component: AdminModelDetailPage },
      { path: 'products/placement', Component: AdminPlacementPage },
      { path: 'products/proxy-meshes', Component: AdminProxyMeshesPage },
      { path: 'products/:id', Component: AdminProductDetailPage },
      // MOD-2: the modular authoring pages are lazy (the detail page pulls in the preview's three.js only when opened).
      {
        path: 'modular-systems',
        lazy: async () => ({ Component: (await import('./pages/admin/AdminModularSystemsPage')).AdminModularSystemsPage }),
      },
      {
        path: 'modular-systems/new',
        lazy: async () => ({ Component: (await import('./pages/admin/AdminModularNewPage')).AdminModularNewPage }),
      },
      {
        path: 'modular-systems/:id',
        lazy: async () => ({ Component: (await import('./pages/admin/AdminModularSystemPage')).AdminModularSystemPage }),
      },
      // M9-4 P1d: the owner's calibration page (flag-gated; the API answers 404 to anyone else).
      {
        path: 'match-calibration',
        lazy: async () => ({ Component: (await import('./pages/admin/AdminMatchCalibrationPage')).AdminMatchCalibrationPage }),
      },
      { path: 'categories', Component: AdminCategoriesPage },
      { path: 'showcase', Component: AdminShowcasePage },
      { path: 'settings', Component: AdminSettingsPage },
      { path: 'settings/policies', Component: AdminPoliciesPage },
      { path: 'settings/plans', Component: AdminPlansPage },
      { path: 'settings/costs', Component: AdminCostsPage },
      { path: 'account', Component: AdminProfilePage },
      { path: 'account/password', element: <ChangePasswordPage backTo="/admin/account" /> },
      { path: 'users', Component: AdminCustomersPage },
      { path: 'users/admins', Component: AdminTeamPage },
    ],
  },
]);
