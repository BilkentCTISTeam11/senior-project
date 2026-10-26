import type { FocusManager } from '@tanstack/react-query';
import { AppState, Platform } from 'react-native';

it('passes native AppState changes to TanStack Query focus and removes the listener', () => {
  const originalOS = Platform.OS;
  const originalState = AppState.currentState;
  const listeners: Array<(state: string) => void> = [];
  const remove = jest.fn();
  const subscribe = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.push(listener as (state: string) => void);
    return { remove };
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  try {
    jest.isolateModules(() => {
      const { focusManager } = jest.requireActual('@tanstack/react-query') as { focusManager: FocusManager };
      jest.requireActual('../api/queryClient');
      expect(subscribe).toHaveBeenCalledWith('change', expect.any(Function));
      expect(focusManager.isFocused()).toBe(true);
      listeners[0]?.('background');
      expect(focusManager.isFocused()).toBe(false);
      listeners[0]?.('active');
      expect(focusManager.isFocused()).toBe(true);
      // Replacing the listener exercises the cleanup function returned by our bridge.
      focusManager.setEventListener(() => undefined);
      expect(remove).toHaveBeenCalledTimes(1);
    });
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: originalState });
    subscribe.mockRestore();
  }
});
