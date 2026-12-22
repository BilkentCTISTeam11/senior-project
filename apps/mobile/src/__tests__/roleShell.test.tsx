import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RoleMore } from '../account/RoleMore';
import { RoleOverview } from '../account/RoleOverview';
import { moreRows } from '../account/model';
import { loginDestination, settingsDestination, shellHome } from '../auth/roles';
import { useSession, type Principal } from '../auth/session';
import i18n from '../i18n';
import { router } from 'expo-router';

// OC-37: its own tests (vendorModels).
jest.mock('../objectCapture/VendorModelsCard', () => ({ VendorModelsCard: () => null }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { companyName: 'Test Store', slug: 'test-store', status: 'APPROVED', memberRole: 'OWNER', entitlements: { activeListings: { used: 1, limit: 10 }, plan: { name: 'Free' } }, _count: { inquiries: 0 } } }) }));
jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
const mockMe = { name: 'Store Owner', email: 'store@example.com', vendor: { companyName: 'Test Store', status: 'APPROVED' } };
jest.mock('../api/client', () => ({ useMe: () => ({ data: mockMe }) }));
let mockAdminAreas = ['audit'];
jest.mock('../panel/panel.api', () => ({ usePanelAdminMe: () => ({ data: { areas: mockAdminAreas } }) }));
const wrap = (screen: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{screen}</SafeAreaProvider>;

it.each([
  ['VENDOR_USER', '/(vendor)/vendor'], ['ADMIN', '/(admin)/admin'], ['END_USER', '/'], [undefined, '/'],
] as const)('maps %s to its shell home', (role, home) => {
  expect(shellHome(role)).toBe(home);
});

it.each(['VENDOR_USER', 'ADMIN'] as const)('ignores customer return paths for %s', (role) => {
  for (const route of ['/rooms', '/favorites', '/messages/new', '/search/results', '/product/chair', '/editor/design']) {
    expect(loginDestination(role, route)).toBe(shellHome(role));
  }
});

it('keeps customer and guest return paths with the existing safety validation', () => {
  expect(loginDestination('END_USER', '/rooms')).toBe('/rooms');
  expect(loginDestination(undefined, '/favorites')).toBe('/favorites');
  expect(loginDestination('END_USER', '//evil.example')).toBe('/');
});

it.each(['VENDOR_USER', 'ADMIN'] as const)('shows exactly the More account rows for %s', async (role) => {
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner', email: mockMe.email, role } as Principal });
  expect(moreRows(role)).toEqual(['account', 'password', 'language', 'privacy', 'signOut']);
  const screen = await render(wrap(<RoleMore />));
  expect(screen.getByRole('header', { name: 'More' })).toBeTruthy();
  expect(screen.getByText(mockMe.name)).toBeTruthy();
  expect(screen.getByText(mockMe.email)).toBeTruthy();
  expect(screen.getAllByRole('button')).toHaveLength(6);
  for (const label of ['Account information', 'Change password', 'Language', 'Help and contact', 'privacy notice', 'Sign out']) expect(screen.getByText(label)).toBeTruthy();
  expect(screen.queryByText('Plan & quota')).toBeNull();
  expect(screen.queryByText('Notifications')).toBeNull();
});

it.each([['en', true, 'Open the full web panel'], ['tr', false, 'Tam web panelini aç']] as const)('opens the %s authenticated web panel', async (language, vendor, label) => {
  await i18n.changeLanguage(language);
  const screen = await render(wrap(<RoleOverview vendor={vendor} />));
  await fireEvent.press(screen.getByText(label));
  expect(router.push).toHaveBeenCalledWith({ pathname: vendor ? '/vendor-panel' : '/admin-panel', params: { path: vendor ? '/vendor' : '/admin' } });
});

it('keeps only reachable vendor thread return paths and never returns an admin to a thread', () => {
  expect(loginDestination('VENDOR_USER', '/messages/thread-123')).toBe('/messages/thread-123');
  for (const path of ['/messages', '/messages/new', '/messages/', '/messages/thread-123/reply', '/messages/thread-123?next=rooms', '/messages/thread-123#reply', '//messages/thread-123', '/messages/\\thread']) {
    expect(loginDestination('VENDOR_USER', path)).toBe(shellHome('VENDOR_USER'));
  }
  expect(loginDestination('ADMIN', '/messages/thread-123')).toBe(shellHome('ADMIN'));
});

it('uses a distinct More route for each role', () => {
  expect(settingsDestination('VENDOR_USER')).toBe('/(vendor)/vendor-more');
  expect(settingsDestination('ADMIN')).toBe('/(admin)/admin-more');
  expect(settingsDestination('END_USER')).toBe('/settings');
});

it.each([
  [['audit'], ['Analytics', 'Audit log'], ['Policies', '3D model review', 'Categories', 'Admin team and roles']],
  [['catalog'], ['3D model review', 'Anchors and fixtures', 'Proxy meshes', 'Costs'], ['Policies', 'Analytics', 'Categories']],
  [['content'], ['Categories', 'Home showcase'], ['Costs', 'Policies', 'Audit log']],
  [[], [], ['Analytics', 'Policies', 'Categories', '3D model review']],
])('renders only admin tools in areas %p', async (areas, visible, hidden) => {
  mockAdminAreas = areas;
  await i18n.changeLanguage('en');
  const screen = await render(wrap(<RoleOverview />));
  for (const name of visible) expect(screen.getByRole('button', { name })).toBeTruthy();
  for (const name of hidden) expect(screen.queryByRole('button', { name })).toBeNull();
  await screen.unmount();
  mockAdminAreas = ['audit'];
});
