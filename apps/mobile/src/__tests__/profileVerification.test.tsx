jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
import { ApiError } from '@keyif/api-client';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { useFocusEffect } from 'expo-router';
import { useSession } from '../auth/session';
import ProfileScreen from '../app/(tabs)/profile';
import { resendVerification } from '../account/account.api';
import i18n from '../i18n';
import { toast } from '../ui';

const mockRefetch = jest.fn();
const mockMe = {
  name: 'Test User', email: 'test@example.com', emailVerified: false, role: 'END_USER',
  entitlements: { plan: { code: 'user_free', name: 'Ücretsiz' }, rooms: { used: 0, limit: 1 } },
};

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock('../api/client', () => ({ useMe: () => ({ data: mockMe, isError: false, refetch: mockRefetch }) }));
jest.mock('../account/account.api', () => ({ resendVerification: jest.fn() }));

beforeEach(async () => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: '1', email: mockMe.email, role: 'END_USER' } });
});

afterEach(() => { jest.useRealTimers(); });

it('disables resend for 60 seconds from the tap and updates the remaining time', async () => {
  (resendVerification as jest.Mock).mockResolvedValue(undefined);
  const screen = await render(<ProfileScreen />);
  const resend = screen.getByText(i18n.t('account.resendVerification'));
  await fireEvent.press(resend);
  await fireEvent.press(resend);
  expect(resendVerification).toHaveBeenCalledTimes(1);
  const countdown = screen.getByText(i18n.t('account.resendIn', { seconds: 60 }));
  expect(countdown.parent?.props.accessibilityState.disabled).toBe(true);
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(screen.getByText(i18n.t('account.resendIn', { seconds: 59 }))).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(59_000); });
  await fireEvent.press(screen.getByText(i18n.t('account.resendVerification')));
  expect(resendVerification).toHaveBeenCalledTimes(2);
});

it('explains a throttled response and retains the cooldown', async () => {
  (resendVerification as jest.Mock).mockRejectedValue(new ApiError(429, 'THROTTLED', 'Throttled'));
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  try {
    const screen = await render(<ProfileScreen />);
    await fireEvent.press(screen.getByText(i18n.t('account.resendVerification')));
    await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t('account.verificationThrottled')));
    expect(screen.getByText(i18n.t('account.resendIn', { seconds: 60 }))).toBeTruthy();
  } finally { show.mockRestore(); }
});

it('refetches me when the Profile tab gains focus', async () => {
  await render(<ProfileScreen />);
  const focusCallback = (useFocusEffect as jest.Mock).mock.calls[0]?.[0] as (() => void) | undefined;
  await act(async () => { focusCallback?.(); });
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('localizes a Turkish plan name by code', async () => {
  const screen = await render(<ProfileScreen />);
  expect(screen.getByText(/Free/)).toBeTruthy();
  expect(screen.queryByText(/Ücretsiz/)).toBeNull();
});

it('offers no way to show the introduction again', async () => {
  const screen = await render(<ProfileScreen />);
  expect(screen.getByText(i18n.t('nav.favorites'))).toBeTruthy();
  expect(screen.queryByText(/introduction/i)).toBeNull();
  expect(screen.queryByText('rooms.showIntroduction')).toBeNull();
});
