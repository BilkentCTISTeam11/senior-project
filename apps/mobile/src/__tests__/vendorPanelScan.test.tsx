import type * as ReactModule from 'react';
import type * as NativeModule from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import type { PanelWebViewProps } from '../panel/PanelWebView';
import { VendorPanelWebView } from '../panel/VendorPanelRoute';
import * as capture from '../objectCapture/objectCapture';
import i18n from '../i18n';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

const id = '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6';
let mockProps: PanelWebViewProps;
const mockVendor = { data: { id: 'v1', status: 'APPROVED' } };
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => mockVendor }));
jest.mock('../objectCapture/objectCapture', () => ({ getObjectCaptureSupport: jest.fn() }));
jest.mock('../panel/PanelWebView', () => ({ PanelWebView: (props: PanelWebViewProps) => {
  mockProps = props;
  return jest.requireActual<typeof ReactModule>('react').createElement(jest.requireActual<typeof NativeModule>('react-native').View, null, props.headerActions);
} }));
const originalOS = Platform.OS;
beforeEach(async () => {
  jest.clearAllMocks(); mockVendor.data.status = 'APPROVED'; Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue('supported');
  await i18n.changeLanguage('tr');
});
afterEach(() => Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }));

it('shows "3D tara" on a product page and opens the scan for that product', async () => {
  const screen = await render(<VendorPanelWebView path="/vendor/products" title="Panel" close={jest.fn()} />);
  expect(screen.queryByRole('button', { name: '3D tara' })).toBeNull();
  await act(() => mockProps.onPanelPath?.(`/vendor/products/${id}`));
  await fireEvent.press(screen.getByRole('button', { name: '3D tara' }));
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/vendor-scan', params: { productId: id } });
  await act(() => mockProps.onPanelPath?.('/vendor/products/new'));
  expect(screen.queryByRole('button', { name: '3D tara' })).toBeNull();
  mockProps.onScanProduct?.(id);
  expect(router.push).toHaveBeenCalledTimes(2);
});

it('OC-19: offers no scan (button or page message) while the scan build flag is off', async () => {
  delete process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN;
  try {
    const screen = await render(<VendorPanelWebView path={`/vendor/products/${id}/model`} title="Panel" close={jest.fn()} />);
    expect(screen.queryByRole('button', { name: '3D tara' })).toBeNull();
    expect(mockProps.onScanProduct).toBeUndefined();
  } finally { process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1'; }
});

it.each([
  ['android', 'supported', 'APPROVED'], ['ios', 'unsupported', 'APPROVED'], ['ios', 'supported', 'PENDING'],
] as const)('offers no scan on %s / %s / %s', async (os, support, status) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue(support);
  mockVendor.data.status = status;
  const screen = await render(<VendorPanelWebView path={`/vendor/products/${id}/model`} title="Panel" close={jest.fn()} />);
  expect(screen.queryByRole('button', { name: '3D tara' })).toBeNull();
  expect(mockProps.onScanProduct).toBeUndefined();
});
