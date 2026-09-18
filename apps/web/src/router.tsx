import { createBrowserRouter } from 'react-router';
import { RequireAuth, RequireRole } from './auth/RequireAuth';
import { EditorPage } from './editor/EditorPage';
import { MessagesPage } from './pages/messages/MessagesPage';
import { NewMessagePage } from './pages/messages/NewMessagePage';
import { ThreadPage } from './pages/messages/ThreadPage';
import { VendorInboxPage } from './pages/vendor/VendorInboxPage';
import { AdminLayout } from './layouts/AdminLayout';
import { AppLayout } from './layouts/AppLayout';
import { AuthLayout } from './layouts/AuthLayout';
import { VendorLayout } from './layouts/VendorLayout';
import { AdminVendorsPage } from './pages/admin/AdminVendorsPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterChoicePage } from './pages/auth/RegisterChoicePage';
import { RegisterUserPage } from './pages/auth/RegisterUserPage';
import { RegisterVendorPage } from './pages/auth/RegisterVendorPage';
import { VendorSubmittedPage } from './pages/auth/VendorSubmittedPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { MapPage } from './pages/MapPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProductPage } from './pages/ProductPage';
import { SearchPage } from './pages/SearchPage';
import { VendorPage } from './pages/VendorPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { PlansPage } from './pages/PlansPage';
import { ProfilePage } from './pages/ProfilePage';
import { RoomConfiguratorPage } from './pages/RoomConfiguratorPage';
import { RoomNewPage } from './pages/RoomNewPage';
import { RoomsPage } from './pages/RoomsPage';
import { RoomTemplatesPage } from './pages/RoomTemplatesPage';
import { VendorHomePage } from './pages/vendor/VendorHomePage';
import { VendorProductEditPage } from './pages/vendor/VendorProductEditPage';
import { VendorProductsPage } from './pages/vendor/VendorProductsPage';

/**
 * One web deployable, three experiences separated by route and role (CON-17):
 *   /          end-user (guest-browsable, FR-ACC-07)
 *   /vendor    vendor portal (VENDOR_USER)
 *   /admin     admin console (ADMIN)
 */
export const router = createBrowserRouter([
  {
    path: '/',
    Component: AppLayout,
    children: [
      { index: true, Component: DiscoverPage },
      { path: 'search', Component: SearchPage },
      { path: 'p/:slug', Component: ProductPage },
      { path: 'v/:slug', Component: VendorPage },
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
        path: 'messages',
        element: (
          <RequireAuth feature="messages">
            <MessagesPage />
          </RequireAuth>
        ),
      },
      {
        path: 'messages/new',
        element: (
          <RequireAuth feature="messages">
            <NewMessagePage />
          </RequireAuth>
        ),
      },
      {
        path: 'messages/:id',
        element: (
          <RequireAuth feature="messages">
            <ThreadPage scope="user" />
          </RequireAuth>
        ),
      },
      { path: 'profile', Component: ProfilePage },
      { path: 'plans', Component: PlansPage },
      { path: 'settings', element: <PlaceholderPage titleKey="profile.settings" /> },
      { path: 'privacy', element: <PlaceholderPage titleKey="profile.privacy" /> },
      { path: 'support', element: <PlaceholderPage titleKey="profile.help" /> },
      { path: '*', Component: NotFoundPage },
    ],
  },
  {
    // Full-screen editor (screen 10); needs an account (FR-ACC-08).
    path: '/editor/:designId',
    element: (
      <RequireAuth feature="rooms">
        <EditorPage />
      </RequireAuth>
    ),
  },
  {
    Component: AuthLayout,
    children: [
      { path: 'login', Component: LoginPage },
      { path: 'register', Component: RegisterChoicePage },
      { path: 'register/user', Component: RegisterUserPage },
      { path: 'register/vendor', Component: RegisterVendorPage },
      { path: 'register/vendor/submitted', Component: VendorSubmittedPage },
      { path: 'verify-email', Component: VerifyEmailPage },
      { path: 'forgot-password', element: <PlaceholderPage titleKey="login.forgot" /> },
    ],
  },
  {
    path: '/vendor',
    element: (
      <RequireRole roles={['VENDOR_USER']}>
        <VendorLayout />
      </RequireRole>
    ),
    children: [
      { index: true, Component: VendorHomePage },
      { path: 'products', Component: VendorProductsPage },
      { path: 'products/new', Component: VendorProductEditPage },
      { path: 'products/:id', Component: VendorProductEditPage },
      { path: 'inbox', Component: VendorInboxPage },
      { path: 'inbox/:id', element: <ThreadPage scope="vendor" /> },
    ],
  },
  {
    path: '/admin',
    element: (
      <RequireRole roles={['ADMIN']}>
        <AdminLayout />
      </RequireRole>
    ),
    children: [
      { index: true, Component: AdminVendorsPage },
      { path: 'vendors', Component: AdminVendorsPage },
    ],
  },
]);
