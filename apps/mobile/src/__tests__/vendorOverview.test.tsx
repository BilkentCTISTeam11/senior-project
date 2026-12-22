import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import type { VendorMe } from '@keyif/api-client';
import { VendorOverview } from '../vendor/VendorOverview';
import i18n from '../i18n';
import { Platform } from 'react-native';
import { getObjectCaptureSupport } from '../objectCapture/objectCapture';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

jest.mock('../objectCapture/objectCapture', () => ({ getObjectCaptureSupport: jest.fn() }));
// OC-19: the guided capture's own gate has its tests (objectCaptureVendorBuild); here only whether its entry shows.
let mockGuidedShown = false;
jest.mock('../objectCapture/depthCapture', () => ({
  ...jest.requireActual('../objectCapture/depthCapture'),
  guidedEntryShown: (status: string | undefined) => mockGuidedShown && status === 'APPROVED',
  guidedCaptureBuild: () => (mockGuidedShown || mockLibraryShown ? 'vendor' : null),
}));
// OC-28 §11: the library-only path's own gate (an iPhone without LiDAR); its rules are tested in objectCaptureLibraryPhotos.
let mockLibraryShown = false;
// OC-28 §11.7: whether the library entry's wording applies (its rules: objectCaptureLibraryPhotos); here only the wiring.
let mockLibraryWording = false;
jest.mock('../objectCapture/libraryPhotos', () => ({
  photoEntryShown: (status: string | undefined) => (mockGuidedShown || mockLibraryShown) && status === 'APPROVED',
  libraryOnlyEntry: (status: string | undefined) => !mockGuidedShown && mockLibraryShown && status === 'APPROVED',
  libraryEntryWording: (libraryOnly: boolean) => libraryOnly && mockLibraryWording,
}));
// OC-37: its own tests (vendorModels).
jest.mock('../objectCapture/VendorModelsCard', () => ({ VendorModelsCard: () => null }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));
const mockRefetch = jest.fn();
const mockUnreadRefetch = jest.fn();
let mockVendor: VendorMe | undefined;
let mockUnread: { unread: number } | undefined;
let mockError = false;
let mockPending = false;
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: mockVendor, isError: mockError, isPending: mockPending, refetch: mockRefetch }) }));
jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: mockUnread, refetch: mockUnreadRefetch }) }));
const wrap = () => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><VendorOverview /></SafeAreaProvider>;
beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(getObjectCaptureSupport).mockReturnValue('unsupported');
  await i18n.changeLanguage('en');
  mockPending = false; mockError = false; mockUnread = { unread: 2 };
  mockVendor = { id: 'vendor', companyName: 'Test Store', slug: 'test-store', status: 'APPROVED', memberRole: 'OWNER', decisionReason: null, decidedAt: null, locations: [], _count: { products: 4, inquiries: 9 }, entitlements: { plan: { name: 'Vendor Free', code: 'vendor_free' }, activeListings: { used: 4, limit: 10 }, planHidden: false, scanCredits: { balance: 0, monthly: 0 } } };
});
it.each(['APPROVED', 'PENDING', 'REJECTED', 'SUSPENDED'] as const)('renders the %s banner for both membership roles', async (status) => {
  for (const memberRole of ['OWNER', 'MEMBER'] as const) {
    mockVendor = { ...mockVendor!, status, memberRole, decisionReason: 'Decision details', decidedAt: '2026-10-08T12:00:00Z' };
    const screen = await render(wrap());
    expect(screen.getByTestId('vendor-status-banner').props.children).toBe(i18n.t(`vendorOverview.banner.${status}`));
    expect(screen.getByText('Decision reason: Decision details')).toBeTruthy();
    expect(screen.getByText(/^Decision date:/)).toBeTruthy();
    expect(!!screen.queryByTestId('vendor-documents')).toBe(memberRole === 'OWNER' && status === 'PENDING');
    expect(!!screen.queryByTestId('vendor-appeal')).toBe(memberRole === 'OWNER' && ['REJECTED', 'SUSPENDED'].includes(status));
    if (screen.queryByTestId('vendor-documents')) {
      await fireEvent.press(screen.getByTestId('vendor-documents'));
      expect(router.push).toHaveBeenLastCalledWith({ pathname: '/vendor-panel', params: { path: '/vendor' } });
    }
    if (screen.queryByTestId('vendor-appeal')) {
      await fireEvent.press(screen.getByTestId('vendor-appeal'));
      expect(router.push).toHaveBeenLastCalledWith({ pathname: '/vendor-panel', params: { path: '/vendor/appeal' } });
    }
    await screen.unmount();
  }
});
it.each([0, 2, undefined])('uses unread count %s or falls back to inquiries and opens the Inbox tab', async (unread) => {
  mockUnread = unread === undefined ? undefined : { unread };
  const screen = await render(wrap());
  expect(screen.getByText('Test Store')).toBeTruthy();
  expect(screen.getByText('/test-store')).toBeTruthy();
  expect(screen.getByText('4 / 10')).toBeTruthy();
  expect(screen.getByText('Vendor Starter')).toBeTruthy();
  expect(screen.getByText(`New inquiries: ${unread ?? 9}`)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('vendor-new-inquiries'));
  expect(router.navigate).toHaveBeenCalledWith('/(vendor)/inbox');
});
it('S6-5: shows the plan name and scan-credit balance on a plan with scan credits; hides it without any', async () => {
  let screen = await render(wrap());
  expect(screen.queryByTestId('vendor-scan-credits')).toBeNull();
  await screen.unmount();
  mockVendor!.entitlements.plan = { code: 'vendor_pro_monthly', name: 'Satıcı Pro (Aylık)' };
  mockVendor!.entitlements.scanCredits = { balance: 190, monthly: 200 };
  screen = await render(wrap());
  expect(screen.getByTestId('vendor-plan').props.children).toBe('Vendor Pro (Monthly)');
  expect(screen.getByTestId('vendor-scan-credits').props.children).toBe('190 credits (200 a month)');
  await screen.unmount();
  await i18n.changeLanguage('tr');
  screen = await render(wrap());
  expect(screen.getByTestId('vendor-scan-credits').props.children).toBe('190 kredi (ayda 200)');
  expect(screen.getByText('Tarama kredisi')).toBeTruthy();
});
it('hides the demo plan and its scan credits while preserving listing usage', async () => {
  mockVendor!.entitlements.planHidden = true;
  mockVendor!.entitlements.scanCredits = { balance: 190, monthly: 200 };
  const screen = await render(wrap());
  expect(screen.queryByTestId('vendor-plan')).toBeNull();
  expect(screen.queryByTestId('vendor-scan-credits')).toBeNull();
  expect(screen.getByText('4 / 10')).toBeTruthy();
});
it('shows unlimited quota and preserves web tools', async () => {
  mockVendor!.entitlements.activeListings.limit = null;
  const screen = await render(wrap());
  expect(screen.getByText('4 / ∞')).toBeTruthy();
  expect(screen.getByText('Web tools')).toBeTruthy();
  await fireEvent.press(screen.getByText('Open the full web panel'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: '/vendor' } });
});
it('retries both overview requests after an error and shows loading', async () => {
  mockVendor = undefined; mockPending = true;
  const screen = await render(wrap());
  expect(screen.queryByTestId('vendor-status-banner')).toBeNull();
  mockPending = false; mockError = true;
  await screen.rerender(wrap());
  await fireEvent.press(screen.getByText('Retry'));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(mockUnreadRefetch).toHaveBeenCalledTimes(1);
});
it('uses Turkish banners and next steps', async () => {
  await i18n.changeLanguage('tr'); mockVendor!.status = 'PENDING';
  const screen = await render(wrap());
  expect(screen.getByText(i18n.t('vendorOverview.banner.PENDING'))).toBeTruthy();
  expect(screen.getByText(i18n.t('vendorOverview.nextSteps.PENDING'))).toBeTruthy();
});

it('falls back to the API name for a custom vendor plan', async () => {
  mockVendor!.entitlements.plan = { code: 'custom_vendor_plan', name: 'Custom Plan' };
  const screen = await render(wrap());
  expect(screen.getByText('Custom Plan')).toBeTruthy();
});

it('keeps stale overview data with a small refresh retry instead of the full error block', async () => {
  mockError = true;
  const screen = await render(wrap());
  expect(screen.getByText('Test Store')).toBeTruthy();
  expect(screen.queryByText(i18n.t('common.error'))).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await fireEvent.press(screen.getByTestId('vendor-refresh-error'));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(mockUnreadRefetch).toHaveBeenCalledTimes(1);
});

it.each(['OWNER', 'MEMBER'] as const)('shows the scan card for an approved iOS %s without changing web tools', async (memberRole) => {
  const originalOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  try {
    mockVendor!.memberRole = memberRole;
    jest.mocked(getObjectCaptureSupport).mockReturnValue('supported');
    const screen = await render(wrap());
    await fireEvent.press(screen.getByTestId('scan-product-entry'));
    expect(router.push).toHaveBeenCalledWith('/vendor-scan');
    expect(screen.getByText('Web tools')).toBeTruthy();
    await screen.unmount();
  } finally { Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }); }
});
it('OC-19: hides the scan card on a supported iPhone while the scan build flag is off; the guided capture entry stays', async () => {
  const originalOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  delete process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN;
  try {
    jest.mocked(getObjectCaptureSupport).mockReturnValue('supported');
    mockGuidedShown = true;
    const screen = await render(wrap());
    expect(screen.getByText('Test Store')).toBeTruthy();
    expect(screen.queryByTestId('scan-product-entry')).toBeNull();
    // The launch build: the guided photo capture's entry stays.
    expect(screen.getByTestId('guided-capture-entry')).toBeTruthy();
    await screen.unmount();
  } finally {
    mockGuidedShown = false;
    process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  }
});
it('OC-28 §11: the guided entry also shows where only the library-only path is open (an iPhone without LiDAR)', async () => {
  mockLibraryShown = true;
  try {
    const screen = await render(wrap());
    await fireEvent.press(screen.getByTestId('guided-capture-entry'));
    expect(router.push).toHaveBeenCalledWith('/vendor-scan/guided');
    await screen.unmount();
  } finally { mockLibraryShown = false; }
});
it('OC-28 §11.7: a library-only phone reads the library entry\'s title and hint once released; held, the approved vendor ones', async () => {
  mockLibraryShown = true;
  try {
    // Held (the shipped state): the vendor build's approved title and hint.
    mockGuidedShown = false;
    let screen = await render(wrap());
    expect(screen.getByTestId('guided-capture-entry-hint').props.children).toBe(i18n.t('objectCapture.guided.vendorEntryHint'));
    expect(screen.getByText(i18n.t('objectCapture.guided.vendorTitle'))).toBeTruthy();
    await screen.unmount();
    // Released: the library entry's own sentences, and the button still opens the guided screen.
    mockLibraryWording = true;
    screen = await render(wrap());
    expect(screen.getByTestId('guided-capture-entry-hint').props.children).toBe(i18n.t('objectCapture.libraryEntry.hint'));
    expect(screen.getByText(i18n.t('objectCapture.libraryEntry.title'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('guided-capture-entry'));
    expect(router.push).toHaveBeenCalledWith('/vendor-scan/guided');
    await screen.unmount();
    // A phone with the guided capture keeps the approved wording whatever the flag.
    mockGuidedShown = true;
    screen = await render(wrap());
    expect(screen.getByTestId('guided-capture-entry-hint').props.children).toBe(i18n.t('objectCapture.guided.vendorEntryHint'));
    expect(screen.queryByText(i18n.t('objectCapture.libraryEntry.title'))).toBeNull();
    await screen.unmount();
  } finally { mockLibraryShown = false; mockLibraryWording = false; mockGuidedShown = false; }
});
it.each(['web', 'android'] as const)('hides the card on %s even with a supported native mock', async (os) => {
  const originalOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  try {
    jest.mocked(getObjectCaptureSupport).mockReturnValue('supported');
    const screen = await render(wrap());
    expect(screen.queryByTestId('scan-product-entry')).toBeNull();
    expect(getObjectCaptureSupport).not.toHaveBeenCalled();
    await screen.unmount();
  } finally { Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }); }
});

it.each(['PENDING', 'SUSPENDED'] as const)('hides the scan card for a supported iOS %s vendor', async (status) => {
  const originalOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  try {
    mockVendor!.status = status;
    jest.mocked(getObjectCaptureSupport).mockReturnValue('supported');
    const screen = await render(wrap());
    expect(getObjectCaptureSupport).toHaveBeenCalled(); expect(screen.queryByTestId('scan-product-entry')).toBeNull();
    await screen.unmount();
  } finally { Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }); }
});
