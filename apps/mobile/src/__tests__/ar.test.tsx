import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import { ARButton } from '../product/ARButton';
import { arAvailability, arErrorKey, sceneViewerUrl, viewInAR, cancelARQuickLook, type ARProduct } from '../product/ar';
import * as webAR from '../product/ar.web';
import i18n from '../i18n';
import { toast } from '../ui/Toast';
import type { ButtonProps } from '../ui/Button';

jest.mock('../ui/Button', () => {
  const actual = jest.requireActual('../ui/Button');
  return { Button: jest.fn(actual.Button) };
});
const { Button } = jest.requireMock('../ui/Button') as { Button: jest.Mock };
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../ui/Toast', () => ({ toast: { show: jest.fn() } }));
const { requireOptionalNativeModule } = jest.requireMock('expo') as { requireOptionalNativeModule: jest.Mock };
const native = { isARSupported: jest.fn(), presentARQuickLook: jest.fn(), cancelARQuickLook: jest.fn() };
const product: ARProduct = { name: 'Chair & blue / 50%', asset: {
  id: 'asset', version: 1, tier: 'TIER1_TEAM', thumbnailUrl: null, triangleCount: 100,
  boundsWidth: null, boundsHeight: null, boundsDepth: null, heightMap: null, recessDepth: null, recessShape: null,
  glbUrl: 'https://cdn.test/full.glb', mobileGlbUrl: 'https://cdn.test/mobile chair.glb?x=1&y=2', usdzUrl: 'https://cdn.test/chair.usdz',
} };
const originalOS = Platform.OS;
function platform(os: string) { Object.defineProperty(Platform, 'OS', { configurable: true, value: os }); }
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  jest.clearAllMocks(); platform('ios');
  requireOptionalNativeModule.mockReturnValue(native);
  native.isARSupported.mockReturnValue(true);
  native.presentARQuickLook.mockResolvedValue(undefined);
  native.cancelARQuickLook.mockResolvedValue(undefined);
  jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});
afterEach(() => { platform(originalOS); jest.restoreAllMocks(); });

it('encodes the exact approved HTTPS Scene Viewer entry with occlusion disabled and prefers mobile GLB', () => {
  expect(sceneViewerUrl(product)).toBe('https://arvr.google.com/scene-viewer/1.2?file=https%3A%2F%2Fcdn.test%2Fmobile%20chair.glb%3Fx%3D1%26y%3D2&mode=ar_preferred&resizable=false&title=Chair%20%26%20blue%20%2F%2050%25&disable_occlusion=true');
  expect(sceneViewerUrl({ ...product, asset: { ...product.asset!, mobileGlbUrl: null } })).toContain('file=https%3A%2F%2Fcdn.test%2Ffull.glb');
});
it('shows the accessible iOS button only with USDZ and world tracking', async () => {
  const screen = await render(<ARButton product={product} />);
  expect(screen.getByRole('button', { name: 'View in your room in AR' })).toBeTruthy();
  expect(screen.queryByTestId('ar-unavailable')).toBeNull();
  native.isARSupported.mockReturnValue(false);
  await screen.rerender(<ARButton product={{ ...product }} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.getByTestId('ar-unavailable')).toHaveTextContent('AR is not available on this phone.');
  native.isARSupported.mockReturnValue(true);
  await screen.rerender(<ARButton product={{ ...product, asset: { ...product.asset!, usdzUrl: null } }} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.getByTestId('ar-unavailable')).toHaveTextContent('The AR view of this product is not ready yet.');
  // The full-screen viewer keeps to the model, and a product without any 3D model has nothing to explain.
  await screen.rerender(<ARButton inset product={{ ...product, asset: { ...product.asset!, usdzUrl: null } }} />);
  expect(screen.queryByTestId('ar-unavailable')).toBeNull();
  await screen.rerender(<ARButton product={{ ...product, asset: null }} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.queryByTestId('ar-unavailable')).toBeNull();
});
it('handles older dev clients without AR support', async () => {
  requireOptionalNativeModule.mockReturnValue(null);
  expect(await arAvailability(product)).toBe('NO_DEVICE_SUPPORT');
  await expect(viewInAR(product)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  requireOptionalNativeModule.mockReturnValue({ getCapabilityClass: () => 'A' });
  expect(await arAvailability(product)).toBe('NO_DEVICE_SUPPORT');
});
it('opens the native USDZ once for rapid taps, displays progress, and unlocks on dismissal', async () => {
  let dismiss!: () => void;
  native.presentARQuickLook.mockReturnValue(new Promise<void>((resolve) => { dismiss = resolve; }));
  const screen = await render(<ARButton product={product} />);
  const props = Button.mock.calls.at(-1)![0] as ButtonProps;
  const onPress = props.onPress as () => void;
  await act(() => { onPress(); onPress(); });
  expect(native.presentARQuickLook).toHaveBeenCalledTimes(1);
  expect(native.presentARQuickLook).toHaveBeenCalledWith(product.asset!.usdzUrl, product.name);
  expect(screen.getByText('Opening AR…')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Opening AR…' })).toBeTruthy();
  expect(screen.getByTestId('view-in-ar').props.accessibilityState.busy).toBe(true);
  await act(() => dismiss());
  expect(screen.getByTestId('view-in-ar').props.accessibilityState.busy).toBe(false);
  expect(toast.show).not.toHaveBeenCalled();
});

it.each(['en', 'tr'])('keeps the AR accessible name aligned with its visible idle and busy text in %s', async (language) => {
  await act(async () => { await i18n.changeLanguage(language); });
  try {
    let dismiss!: () => void;
    native.presentARQuickLook.mockReturnValue(new Promise<void>((resolve) => { dismiss = resolve; }));
    const screen = await render(<ARButton product={product} />);
    expect(i18n.t('ar.accessibilityLabel').startsWith(i18n.t('ar.viewInRoom'))).toBe(true);
    expect(screen.getByRole('button', { name: i18n.t('ar.accessibilityLabel') })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('view-in-ar'));
    expect(screen.getByRole('button', { name: i18n.t('ar.opening') })).toBeTruthy();
    expect(screen.getByText(i18n.t('ar.opening'))).toBeTruthy();
    await act(() => dismiss());
  } finally { await act(async () => { await i18n.changeLanguage('en'); }); }
});
it.each([
  ['UNSUPPORTED', 'AR is not available on this device'],
  ['DOWNLOAD_FAILED', 'The AR model could not be downloaded. Try again.'],
  ['INVALID_FILE', 'This model cannot be opened in AR.'],
  ['INTERRUPTED', "Couldn't open AR. Try again."],
  ['BUSY', 'Close the current preview or room scan, then try again.'],
])('maps iOS %s into a translated toast and allows a retry', async (code, message) => {
  native.presentARQuickLook.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
  const screen = await render(<ARButton product={product} />);
  await fireEvent.press(screen.getByTestId('view-in-ar'));
  await waitFor(() => expect(toast.show).toHaveBeenCalledWith(message));
  await fireEvent.press(screen.getByTestId('view-in-ar'));
  expect(native.presentARQuickLook).toHaveBeenCalledTimes(2);
});
it('checks Android URL availability and opens the approved https link without the native module', async () => {
  platform('android');
  expect(await arAvailability(product)).toBe('READY');
  expect(Linking.canOpenURL).toHaveBeenCalledWith(sceneViewerUrl(product));
  const screen = await render(<ARButton product={product} />);
  await fireEvent.press(screen.getByTestId('view-in-ar'));
  expect(Linking.openURL).toHaveBeenCalledWith(sceneViewerUrl(product));
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
  const noGLB = { ...product, asset: { ...product.asset!, glbUrl: null, mobileGlbUrl: null } };
  await screen.rerender(<ARButton product={noGLB} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.getByTestId('ar-unavailable')).toHaveTextContent('The AR view of this product is not ready yet.');
  jest.mocked(Linking.canOpenURL).mockResolvedValue(false);
  await screen.rerender(<ARButton product={{ ...product }} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.getByTestId('ar-unavailable')).toHaveTextContent('AR is not available on this phone.');
});
it('hides Android AR on a rejected availability check and shows a toast on rejected open', async () => {
  platform('android');
  jest.mocked(Linking.canOpenURL).mockRejectedValueOnce(new Error('no handler'));
  expect(await arAvailability(product)).toBe('NO_DEVICE_SUPPORT');
  jest.mocked(Linking.openURL).mockRejectedValue(new Error('no handler'));
  const screen = await render(<ARButton product={product} />);
  await fireEvent.press(screen.getByTestId('view-in-ar'));
  expect(toast.show).toHaveBeenCalledWith('AR is not available on this device');
  expect(arErrorKey(null)).toBe('ar.errors.unsupported');
});
it('never exposes AR on web and its stub cannot invoke any native module', async () => {
  platform('web');
  const screen = await render(<ARButton product={product} />);
  expect(screen.queryByTestId('view-in-ar')).toBeNull();
  expect(screen.queryByTestId('ar-unavailable')).toBeNull();
  expect(await arAvailability(product)).toBe('NO_MODEL');
  expect(await webAR.arAvailability(product)).toBe('NO_MODEL');
  await expect(webAR.viewInAR(product)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  await expect(viewInAR(product)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(requireOptionalNativeModule).not.toHaveBeenCalled(); expect(Linking.openURL).not.toHaveBeenCalled();
});

it('cancels only its in-flight request on unmount and ignores CANCELLED', async () => {
  let cancel!: (error: unknown) => void;
  native.presentARQuickLook.mockReturnValue(new Promise<void>((_resolve, reject) => { cancel = reject; }));
  native.cancelARQuickLook.mockImplementation(() => {
    cancel(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }));
    return Promise.resolve();
  });
  const screen = await render(<ARButton product={product} />);
  await fireEvent.press(screen.getByTestId('view-in-ar'));
  expect(native.cancelARQuickLook).not.toHaveBeenCalled();
  await screen.unmount();
  expect(native.cancelARQuickLook).toHaveBeenCalledTimes(1);
  expect(toast.show).not.toHaveBeenCalled();
  expect(arErrorKey({ code: 'CANCELLED' })).toBeNull();
});
it('does not cancel another request when this button is idle or already settled', async () => {
  const idle = await render(<ARButton product={product} />);
  await idle.unmount();
  expect(native.cancelARQuickLook).not.toHaveBeenCalled();
  const settled = await render(<ARButton product={product} />);
  await fireEvent.press(settled.getByTestId('view-in-ar'));
  await settled.unmount();
  expect(native.cancelARQuickLook).not.toHaveBeenCalled();
});
it('cancel is a no-op on Android, web and older iOS clients', async () => {
  platform('android'); await cancelARQuickLook();
  platform('web'); await cancelARQuickLook(); await webAR.cancelARQuickLook();
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
  platform('ios'); requireOptionalNativeModule.mockReturnValue(null); await cancelARQuickLook();
  requireOptionalNativeModule.mockReturnValue({ isARSupported: () => true }); await cancelARQuickLook();
  expect(native.cancelARQuickLook).not.toHaveBeenCalled();
});
