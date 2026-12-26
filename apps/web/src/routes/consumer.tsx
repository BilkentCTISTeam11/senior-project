import type { RouteObject } from 'react-router';
import { CommerceOnly, RequireAuth } from '../auth/RequireAuth';
import { EditorPage } from '../editor/EditorPage';
import { EmbedHost } from '../embed/EmbedHost';
import { AppLayout } from '../layouts/AppLayout';
import { ChangePasswordPage } from '../pages/auth/ChangePasswordPage';
import { AccountDeletedPage, DeleteAccountPage } from '../pages/auth/DeleteAccountPage';
import { BuildingPage } from '../pages/BuildingPage';
import { BuildingsPage } from '../pages/BuildingsPage';
import { BuyerCartPage } from '../pages/BuyerCartPage';
import { BuyerCheckoutPage } from '../pages/BuyerCheckoutPage';
import { CheckoutPaymentReturnPage } from '../pages/CheckoutPaymentReturnPage';
import { CreditsPage } from '../pages/CreditsPage';
import { DiscoverPage } from '../pages/DiscoverPage';
import { FavoritesPage } from '../pages/FavoritesPage';
import { HomeDesignPage } from '../pages/HomeDesignPage';
import { HomeDetailPage } from '../pages/HomeDetailPage';
import { InvitePage } from '../pages/InvitePage';
import { MapPage } from '../pages/MapPage';
import { MessagesPage } from '../pages/messages/MessagesPage';
import { NewMessagePage } from '../pages/messages/NewMessagePage';
import { ThreadPage } from '../pages/messages/ThreadPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { NotificationsPage } from '../pages/NotificationsPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { PlansPage } from '../pages/PlansPage';
import { ProductPage } from '../pages/ProductPage';
import { ProfilePage } from '../pages/ProfilePage';
import { ProfessionalPage } from '../pages/ProfessionalPage';
import { ProjectPage } from '../pages/ProjectPage';
import { ProjectsPage } from '../pages/ProjectsPage';
import { RoomConfiguratorPage } from '../pages/RoomConfiguratorPage';
import { RoomNewPage } from '../pages/RoomNewPage';
import { RoomsPage } from '../pages/RoomsPage';
import { RoomTemplatesPage } from '../pages/RoomTemplatesPage';
import { SearchPage } from '../pages/SearchPage';
import { SettingsPage } from '../pages/SettingsPage';
import { VendorPage } from '../pages/VendorPage';

/**
 * The end-user app (guest-browsable, FR-ACC-07; vendor and admin accounts are sent to their console) and the
 * full-screen editor. Served on the `consumer`, `app` and `all` surfaces. Its `*` child is the not-found page there.
 */
export function consumerRoutes(): RouteObject[] {
  return [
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
        { path: 'assistant', lazy: async () => ({ Component: (await import('../assistant/AssistantPage')).AssistantPage }) },
        { path: 'p/:slug', Component: ProductPage },
        { path: 'v/:slug', Component: VendorPage },
        { path: 'credits', Component: CreditsPage },
        { path: 'cart', element: <RequireAuth feature="checkout"><BuyerCartPage /></RequireAuth> },
        { path: 'checkout/payment', element: <RequireAuth feature="checkout"><CheckoutPaymentReturnPage /></RequireAuth> },
        { path: 'checkout/:checkoutId', element: <RequireAuth feature="checkout"><BuyerCheckoutPage /></RequireAuth> },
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
          path: 'projects',
          element: (
            <RequireAuth feature="rooms">
              <ProjectsPage />
            </RequireAuth>
          ),
        },
        {
          path: 'projects/:id',
          element: (
            <RequireAuth feature="rooms">
              <ProjectPage />
            </RequireAuth>
          ),
        },
        { path: 'projects/:id/moodboard', lazy: async () => ({ Component: (await import('../pages/ProjectMoodboardPage')).ProjectMoodboardPage }) },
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
        { path: 'profile/professional', Component: ProfessionalPage },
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
  ];
}
