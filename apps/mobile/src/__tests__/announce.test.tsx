import { act, render } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Platform, type AppStateStatus } from 'react-native';
import { announce } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { toast, ToastViewport, useToastStore } from '../ui/Toast';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const originalOS = Platform.OS;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  AppState.currentState = 'active';
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  jest.useRealTimers();
});

it.each(['ios', 'android', 'web'])('announces directly only on iOS (%s)', (os) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  announce('Try again');
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(os === 'ios' ? 1 : 0);
  if (os === 'ios') expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith('Try again', { queue: true });
});

it('a confirmation with no live region of its own can ask TalkBack to speak (android: true), and only on Android', () => {
  const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  announce('Consent saved.');
  expect(speak).not.toHaveBeenCalled();
  announce('Consent saved.', { android: true });
  expect(speak).toHaveBeenCalledWith('Consent saved.');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  announce('Consent saved.', { android: true });
  expect(speak).toHaveBeenCalledTimes(1);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(1);
});

it.each(['ios', 'android'])('toast.show uses the iOS helper without duplicating Android live speech (%s)', (os) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  jest.useFakeTimers();
  useToastStore.setState({ items: [] });
  toast.show('Could not save');
  expect(useToastStore.getState().items[0]?.message).toBe('Could not save');
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(os === 'ios' ? 1 : 0);
  jest.runAllTimers();
});

it('announces an inline iOS error once per text change and cancels a pending message on unmount', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  let change!: (state: AppStateStatus) => void;
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, callback) => { change = callback; return { remove }; });
  const screen = await render(<ErrorText>Could not save</ErrorText>);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(1);
  await screen.rerender(<ErrorText>Could not save</ErrorText>);
  await act(() => { change('background'); change('active'); });
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(1);
  AppState.currentState = 'background';
  await screen.rerender(<ErrorText>Try again</ErrorText>);
  await screen.unmount();
  await act(() => change('active'));
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(2);
});

it('delays speech 500 ms when the queued API is unavailable, allowing a modal to close', () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const queued = AccessibilityInfo.announceForAccessibilityWithOptions;
  Object.defineProperty(AccessibilityInfo, 'announceForAccessibilityWithOptions', { configurable: true, value: undefined });
  const speech = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    announce('Try again');
    jest.advanceTimersByTime(499);
    expect(speech).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(speech).toHaveBeenCalledTimes(1);
    expect(speech).toHaveBeenCalledWith('Try again');
  } finally { Object.defineProperty(AccessibilityInfo, 'announceForAccessibilityWithOptions', { configurable: true, value: queued }); }
});

it('cancels delayed legacy speech when an inline message clears', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const queued = AccessibilityInfo.announceForAccessibilityWithOptions;
  Object.defineProperty(AccessibilityInfo, 'announceForAccessibilityWithOptions', { configurable: true, value: undefined });
  const speech = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const screen = await render(<ErrorText>Try again</ErrorText>);
    await screen.rerender(<ErrorText>{null}</ErrorText>);
    await act(() => jest.advanceTimersByTime(500));
    expect(speech).not.toHaveBeenCalled();
  } finally { Object.defineProperty(AccessibilityInfo, 'announceForAccessibilityWithOptions', { configurable: true, value: queued }); }
});

it('keeps the Android inline live region mounted before, during and after its message', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const screen = await render(<ErrorText testID="region">{null}</ErrorText>);
  const region = screen.getByTestId('region');
  expect(region.props.accessibilityLiveRegion).toBe('assertive');
  expect(region.props.children).toBe('');
  await screen.rerender(<ErrorText testID="region">Try again</ErrorText>);
  expect(screen.getByTestId('region')).toBe(region);
  expect(region.props.children).toBe('Try again');
  await screen.rerender(<ErrorText testID="region">{null}</ErrorText>);
  expect(screen.getByTestId('region')).toBe(region);
  expect(region.props.children).toBe('');
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
});

it('keeps the toast live container mounted before an Android message appears', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  jest.useFakeTimers();
  useToastStore.setState({ items: [] });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><ToastViewport /></SafeAreaProvider>);
  const region = screen.getByTestId('toast-live-region');
  expect(region.props.accessibilityLiveRegion).toBe('assertive');
  expect(region.props.accessibilityLabel).toBe('');
  await act(() => toast.show('Try again'));
  expect(screen.getByTestId('toast-live-region')).toBe(region);
  expect(region.props.accessibilityLabel).toBe('Try again');
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
  await act(() => jest.runAllTimers());
});
