import { render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Plans from '../app/plans';
import i18n from '../i18n';

/** TF-10 (App Review 2.1 / 3.1.1): the iOS build shows no prices, no paid tiers and no "coming soon". */
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), router: { push: jest.fn() } }));
jest.mock('../api/client', () => ({ useMe: () => ({ data: { role: 'END_USER', entitlements: { plan: { code: 'user_free', name: 'Free' } } } }) }));
const mockPlan = (code: string, name: string, price: number, sortOrder: number, period: 'NONE' | 'MONTHLY') => ({
  code, name, currency: 'TRY', period, price, sortOrder, modes: ['auto'], isDefault: code === 'user_free', captureEnabled: true,
  monthlyCredits: 10, roomQuota: 3, placementQuota: null, placementTotalQuota: null, priceUsdCents: price ? 999 : null,
});
const mockCatalogue = {
  addon: { blockCredits: 100, blockPriceTry: 50, blockPriceUsdCents: 199, webUsageCapUsdCents: 0 },
  defaultMode: 'auto',
  plans: [mockPlan('user_free', 'Free', 0, 0, 'NONE'), mockPlan('user_studio', 'Studio', 499, 1, 'MONTHLY')],
  jobModes: {},
  creditCosts: {},
};
jest.mock('../account/account.api', () => ({ usePlanCatalogue: () => ({ data: mockCatalogue, refetch: jest.fn() }), switchPlan: jest.fn() }));

const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><Plans /></SafeAreaProvider>);
const originalOS = Platform.OS;
beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true }); });
const setOS = (os: string) => { Object.defineProperty(Platform, 'OS', { value: os, configurable: true }); };

test('iOS: no paid tier, no price, no coming soon, no payment note', async () => {
  setOS('ios');
  const screen = await renderScreen();
  expect(screen.getByText(i18n.t('plans.yourPlan'))).toBeTruthy();
  expect(screen.queryByText(/499/)).toBeNull();
  expect(screen.queryByText(/₺|TRY|\$/)).toBeNull();
  expect(screen.queryByText(i18n.t('common.comingSoon'))).toBeNull();
  expect(screen.queryByText(i18n.t('plans.noPayment'))).toBeNull();
  expect(screen.queryByLabelText(i18n.t('plans.billingPeriod'))).toBeNull();
});

test('Android keeps the full mockCatalogue', async () => {
  setOS('android');
  const screen = await renderScreen();
  expect(screen.getByText(i18n.t('plans.title'))).toBeTruthy();
  expect(screen.getByText(i18n.t('plans.noPayment'))).toBeTruthy();
  expect(screen.getByText(i18n.t('common.comingSoon'))).toBeTruthy();
  expect(screen.getAllByText(/499/).length).toBeGreaterThan(0);
});
