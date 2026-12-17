import { render } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import RootLayout from '../app/_layout';
import { useSession } from '../auth/session';

// OC-06: the root's scan-photo housekeeping has its own suite (objectCaptureOutbox).
jest.mock('../objectCapture/useEvidenceHousekeeping', () => ({ useEvidenceHousekeeping: jest.fn() }));
jest.mock('../capabilities', () => ({}));
jest.mock('../capture/DetectorConsentSweep', () => ({ DetectorConsentSweep: () => null }));
jest.mock('../capture/detectorState', () => ({ installDetectorModelSessionClear: jest.fn() }));
jest.mock('expo-splash-screen', () => ({ preventAutoHideAsync: jest.fn(), hideAsync: jest.fn() }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: ({ children }: { children: ReactNode }) => children }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: ({ children }: { children: ReactNode }) => children }));
jest.mock('../ui', () => ({ Screen: ({ children }: { children: ReactNode }) => children, Spinner: () => null, ToastViewport: () => null, toast: { show: jest.fn() } }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  const Stack = ({ children }: { children: ReactNode }) => children;
  Stack.Screen = ({ name }: { name: string }) => <Text>{name}</Text>;
  Stack.Protected = ({ guard, children }: { guard: boolean; children: ReactNode }) => guard ? children : null;
  return { Stack };
});

it('registers the detector-model sign-out clear when the root layout loads (M9-1a review fix 5)', () => {
  expect(jest.requireMock('../capture/detectorState').installDetectorModelSessionClear).toHaveBeenCalledTimes(1);
});

it.each(['VENDOR_USER', 'ADMIN'] as const)('excludes every customer screen before mount for %s', async (role) => {
  useSession.setState({ status: 'authenticated', principal: { id: 'account', email: 'account@example.com', role } });
  const screen = await render(<RootLayout />);
  expect(screen.getByText(role === 'VENDOR_USER' ? '(vendor)' : '(admin)')).toBeTruthy();
  for (const name of ['(tabs)', 'plans', 'favorites', 'notifications', 'messages/new', 'rooms/onboarding', 'rooms/new', 'rooms/capture', 'rooms/capture-review', 'rooms/[id]/scan-summary', 'rooms/templates', 'rooms/configurator', 'editor/[designId]', 'search/index', 'search/results', 'search/filters', 'search/sort', 'product/[slug]', 'product/[slug]/place', 'product/[slug]/media', 'vendor/[slug]', 'map']) {
    expect(screen.queryByText(name)).toBeNull();
  }
  expect(screen.queryByText('messages/[id]') !== null).toBe(role === 'VENDOR_USER');
  expect(screen.getByText('settings/account')).toBeTruthy();
  for (const route of ['vendor-scan/index', 'vendor-scan/status']) expect(!!screen.queryByText(route)).toBe(role === 'VENDOR_USER');
});

it.each(['END_USER', undefined] as const)('keeps the customer routes for %s', async (role) => {
  useSession.setState({ status: role ? 'authenticated' : 'guest', principal: role ? { id: 'customer', email: 'customer@example.com', role } : null });
  const screen = await render(<RootLayout />);
  expect(screen.getByText('(tabs)')).toBeTruthy();
  expect(screen.getByText('favorites')).toBeTruthy();
  expect(screen.queryByText('(vendor)')).toBeNull();
  expect(screen.queryByText('(admin)')).toBeNull();
  expect(screen.queryByText('vendor-scan/index')).toBeNull();
  expect(screen.queryByText('vendor-scan/status')).toBeNull();
});

it('does not mount routes until the session role is restored', async () => {
  const bootstrap = jest.spyOn(useSession.getState(), 'bootstrap').mockResolvedValue(undefined);
  useSession.setState({ status: 'booting', principal: null });
  const screen = await render(<RootLayout />);
  expect(screen.queryByText('(tabs)')).toBeNull();
  expect(screen.queryByText('(vendor)')).toBeNull();
  bootstrap.mockRestore();
});
