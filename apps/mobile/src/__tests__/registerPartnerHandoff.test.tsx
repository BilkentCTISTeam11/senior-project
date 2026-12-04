import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import RegisterChoice from '../app/auth/register';
import { partnerSignupUrl } from '../auth/partnerSignup';
import i18n from '../i18n';

jest.mock('../config', () => ({ ...jest.requireActual<object>('../config'), PARTNER_URL: undefined }));
const mockConfig = jest.requireMock<{ PARTNER_URL: string | undefined }>('../config');
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: jest.fn(),
  useFocusEffect: jest.fn(),
}));

const renderScreen = (screen: ReactElement) => render(<SafeAreaProvider initialMetrics={{
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
}}>{screen}</SafeAreaProvider>);
const inAppParams = { returnTo: '/profile' };

beforeEach(async () => {
  jest.clearAllMocks();
  mockConfig.PARTNER_URL = undefined;
  (router.canGoBack as jest.Mock).mockReturnValue(false);
  (useLocalSearchParams as jest.Mock).mockReturnValue({ returnTo: '/profile' });
  await i18n.changeLanguage('tr');
});
afterEach(() => jest.restoreAllMocks());

describe('partnerSignupUrl', () => {
  it('carries only lng and src=app, with or without a trailing slash', () => {
    expect(partnerSignupUrl('https://partner.renoda.app/', 'tr')).toBe('https://partner.renoda.app/?lng=tr&src=app');
    expect(partnerSignupUrl('https://partner.renoda.app', 'en')).toBe('https://partner.renoda.app/?lng=en&src=app');
    expect(partnerSignupUrl('http://partner.localhost:5173', 'de')).toBe('http://partner.localhost:5173/?lng=tr&src=app');
  });

  it('is off when unset, empty or not a plain http(s) base', () => {
    for (const base of [undefined, '', '  ', 'partner.renoda.app', 'javascript:alert(1)', 'renoda://x', 'https://partner.renoda.app/?a=1', 'https://partner.renoda.app/#x']) {
      expect(partnerSignupUrl(base, 'tr')).toBeNull();
    }
  });
});

describe('register choice "Satıcı ol"', () => {
  it('keeps today\'s in-app vendor registration when the partner URL is unset (default)', async () => {
    const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await renderScreen(<RegisterChoice />);
    await fireEvent.press(screen.getByTestId('register-choice-vendor'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/register/vendor', params: inAppParams });
    expect(external).not.toHaveBeenCalled();
  });

  it('opens the partner site in the system browser when configured, without returnTo', async () => {
    mockConfig.PARTNER_URL = 'https://partner.renoda.app/';
    const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await renderScreen(<RegisterChoice />);
    await fireEvent.press(screen.getByTestId('register-choice-vendor'));
    expect(external).toHaveBeenCalledTimes(1);
    expect(external).toHaveBeenCalledWith('https://partner.renoda.app/?lng=tr&src=app');
    expect(router.push).not.toHaveBeenCalled();
  });

  it('follows the current UI language', async () => {
    mockConfig.PARTNER_URL = 'https://partner.renoda.app/';
    await i18n.changeLanguage('en');
    const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await renderScreen(<RegisterChoice />);
    await fireEvent.press(screen.getByTestId('register-choice-vendor'));
    expect(external).toHaveBeenCalledWith('https://partner.renoda.app/?lng=en&src=app');
  });

  it('falls back to the in-app route when the browser cannot open', async () => {
    mockConfig.PARTNER_URL = 'https://partner.renoda.app/';
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    const screen = await renderScreen(<RegisterChoice />);
    await fireEvent.press(screen.getByTestId('register-choice-vendor'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/register/vendor', params: inAppParams }));
  });

  it('falls back to the in-app route when the configured value is invalid', async () => {
    mockConfig.PARTNER_URL = 'not a url';
    const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await renderScreen(<RegisterChoice />);
    await fireEvent.press(screen.getByTestId('register-choice-vendor'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/register/vendor', params: inAppParams });
    expect(external).not.toHaveBeenCalled();
  });

  it('leaves the consumer card unchanged in both modes', async () => {
    const external = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    for (const value of [undefined, 'https://partner.renoda.app/']) {
      mockConfig.PARTNER_URL = value;
      (router.push as jest.Mock).mockClear();
      const screen = await renderScreen(<RegisterChoice />);
      await fireEvent.press(screen.getByTestId('register-choice-user'));
      expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/register/user', params: inAppParams });
      screen.unmount();
    }
    expect(external).not.toHaveBeenCalled();
  });
});
