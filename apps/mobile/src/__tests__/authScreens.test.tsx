import { ApiError } from '@keyif/api-client';
jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import LoginScreen from '../app/auth/login';
import ProfileScreen from '../app/(tabs)/profile';
import { safeReturnTo } from '../auth/returnTo';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { toast } from '../ui';

const renderScreen = (screen: ReactElement) => render(<SafeAreaProvider initialMetrics={{
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
}}>{screen}</SafeAreaProvider>);

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissAll: jest.fn(), canDismiss: jest.fn() },
  useLocalSearchParams: jest.fn(),
  useFocusEffect: jest.fn(),
}));
jest.mock('../api/client', () => ({ useMe: () => ({ data: undefined, isError: false, refetch: jest.fn() }) }));

beforeEach(() => {
  jest.clearAllMocks();
  (router.canGoBack as jest.Mock).mockReturnValue(false);
  (router.canDismiss as jest.Mock).mockReturnValue(true);
  (useLocalSearchParams as jest.Mock).mockReturnValue({ returnTo: '/profile' });
  useSession.setState({ status: 'guest', accessToken: null, accessExpiresAt: null, principal: null });
});

it('shows a login AppBar with a working back button', async () => {
  const screen = await renderScreen(<LoginScreen />);
  await fireEvent.press(screen.getByLabelText(i18n.t('common.back')));
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('passes the profile return path from the guest sign-in card', async () => {
  const screen = await renderScreen(<ProfileScreen />);
  await fireEvent.press(screen.getByText(i18n.t('auth.signIn')));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/login', params: { returnTo: '/profile' } });
});

it('accepts only in-app return paths and uses the safe one after login', async () => {
  expect(safeReturnTo('/profile')).toBe('/profile');
  expect(safeReturnTo('//evil.example')).toBe('/');
  expect(safeReturnTo('https://evil.example')).toBe('/');
  expect(safeReturnTo('/\\evil.example')).toBe('/');
  const login = jest.fn().mockResolvedValue(undefined);
  useSession.setState({ login });
  const screen = await renderScreen(<LoginScreen />);
  await fireEvent.changeText(screen.getByLabelText(i18n.t('fields.email')), 'user@example.com');
  await fireEvent.changeText(screen.getByLabelText(i18n.t('fields.password')), 'password');
  await fireEvent.press(screen.getByText(i18n.t('auth.signIn')));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/profile'));
  expect(login).toHaveBeenCalledWith('user@example.com', 'password');
});

it('returns to the requested Profile tab after a pushed login', async () => {
  (router.canGoBack as jest.Mock).mockReturnValue(true);
  const login = jest.fn().mockResolvedValue(undefined);
  useSession.setState({ login });
  const screen = await renderScreen(<LoginScreen />);
  await fireEvent.changeText(screen.getByLabelText(i18n.t('fields.email')), 'user@example.com');
  await fireEvent.changeText(screen.getByLabelText(i18n.t('fields.password')), 'password');
  await fireEvent.press(screen.getByText(i18n.t('auth.signIn')));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/profile'));
  expect(router.back).not.toHaveBeenCalled();
});

it('submits with Return in the password field and gives email a next action', async () => {
  const login = jest.fn().mockResolvedValue(undefined);
  useSession.setState({ login });
  const screen = await renderScreen(<LoginScreen />);
  const email = screen.getByLabelText(i18n.t('fields.email'));
  const password = screen.getByLabelText(i18n.t('fields.password'));
  expect(email.props.returnKeyType).toBe('next');
  expect(password.props.returnKeyType).toBe('go');
  expect(email.props.onSubmitEditing).toEqual(expect.any(Function));
  await fireEvent.changeText(email, 'user@example.com');
  await fireEvent.changeText(password, 'password');
  await fireEvent(password, 'submitEditing');
  await waitFor(() => expect(login).toHaveBeenCalledWith('user@example.com', 'password'));
});

it('shows a toast when logout fails while ending in guest state', async () => {
  useSession.setState({
    status: 'authenticated',
    principal: { id: '1', email: 'user@example.com', role: 'END_USER' },
    logout: async () => {
      useSession.setState({ status: 'guest', accessToken: null, accessExpiresAt: null, principal: null });
      throw new Error('offline');
    },
  });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const screen = await renderScreen(<ProfileScreen />);
  await fireEvent.press(screen.getByText(i18n.t('auth.signOut')));
  await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t('profile.signOutError')));
  expect(useSession.getState().status).toBe('guest');
  show.mockRestore();
});

it('rebuilds the root stack with vendor home and the requested thread after login', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ returnTo: '/messages/thread-123' });
  useSession.setState({ login: async () => {
    useSession.setState({ status: 'authenticated', principal: { id: 'vendor', email: 'vendor@example.com', role: 'VENDOR_USER' } });
  } });
  const screen = await renderScreen(<LoginScreen />);
  await fireEvent.changeText(screen.getByTestId('login-email'), 'vendor@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'password');
  await fireEvent.press(screen.getByText(i18n.t('auth.signIn')));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/messages/thread-123'));
  expect(router.dismissAll).toHaveBeenCalledTimes(1);
  expect(router.replace).toHaveBeenCalledWith('/(vendor)/vendor');
  expect((router.dismissAll as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan((router.replace as jest.Mock).mock.invocationCallOrder[0]!);
  expect((router.replace as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan((router.push as jest.Mock).mock.invocationCallOrder[0]!);
});

it('shows the suspended message inline on every login attempt without a suspended toast', async () => {
  const login = jest.fn().mockRejectedValue(new ApiError(403, 'ACCOUNT_SUSPENDED', 'Suspended'));
  useSession.setState({ login });
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const screen = await renderScreen(<LoginScreen />);
  await fireEvent.changeText(screen.getByTestId('login-email'), 'suspended@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'password');
  for (let attempt = 1; attempt <= 2; attempt++) {
    await fireEvent.press(screen.getByText(i18n.t('auth.signIn')));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(attempt));
    await waitFor(() => expect(screen.getByText(i18n.t('roleShell.accountSuspended'))).toBeTruthy());
  }
  expect(show).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  show.mockRestore();
});
