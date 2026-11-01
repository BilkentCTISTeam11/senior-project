/**
 * P3-2f7c (F4): one shared mock for gesture-handler, reanimated and worklets, used by every suite that renders the
 * opening editor or a plan. Each suite calls, at the top level:
 *
 *   jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
 *   jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
 *   jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
 *
 * The factories require React and React Native lazily, so this module is safe to load inside `jest.mock`.
 *
 * Blind spots (what these mocks cannot show; check them on a phone):
 * - No gesture recognition: tests call the recorded `on*` handlers by hand, so activation offsets, `failOffsetX`,
 *   `hitSlop`, simultaneous/competing gestures and the order the native side calls handlers in are never exercised.
 * - Worklets run on the JS thread at once: no UI-thread timing, no closure serialisation, and `scheduleOnRN` is
 *   synchronous (a real one runs later, after the gesture callback returns).
 * - Animations finish instantly: `withSpring` / `withTiming` return their target (calls are logged in
 *   `animationLog`), so an interrupted or in-flight animation is never seen.
 * - `useAnimatedStyle` / `useAnimatedProps` run only on render: a shared value changed without a re-render is not
 *   reflected in the rendered style or props until something re-renders.
 * - `useAnimatedReaction` runs after every commit, not on every shared-value change.
 * - `GestureHandlerRootView` renders a Fragment, so a missing root view (Android in a Modal) is not detected.
 * - `useReducedMotion` is false unless a test calls `setReducedMotion(true)`.
 */

import type * as ReactModule from 'react';
import type { ReactNode } from 'react';
import type * as ReactNative from 'react-native';

export type GestureKind = 'Tap' | 'Pinch' | 'Pan' | 'Simultaneous';
/** What a mocked gesture was built with: `enabled(...)` values, `on*` callbacks and any other builder call's args. */
export interface GestureRecord {
  kind: GestureKind;
  enabled: unknown[];
  handlers: Record<string, (...args: never[]) => unknown>;
  config: Record<string, unknown[]>;
}

/** Every gesture built since the last `resetGestures()`, oldest first. */
export const gestureRecords: GestureRecord[] = [];
export function resetGestures(): void {
  gestureRecords.length = 0;
}
/** The most recent gesture of a kind (a re-render builds new ones). */
export function lastGesture(kind: GestureKind): GestureRecord | undefined {
  for (let i = gestureRecords.length - 1; i >= 0; i--) if (gestureRecords[i]!.kind === kind) return gestureRecords[i];
  return undefined;
}

function gesture(kind: GestureKind): object {
  const record: GestureRecord = { kind, enabled: [], handlers: {}, config: {} };
  gestureRecords.push(record);
  const proxy: object = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === '__record') return record;
      // Not a thenable, and nothing for symbol lookups (React and the test renderer probe some).
      if (typeof prop !== 'string' || prop === 'then' || prop === 'toJSON') return undefined;
      if (prop === 'enabled') return (value: unknown) => { record.enabled.push(value); return proxy; };
      if (prop.startsWith('on')) return (callback: (...args: never[]) => unknown) => { record.handlers[prop] = callback; return proxy; };
      return (...args: unknown[]) => { record.config[prop] = args; return proxy; };
    },
  });
  return proxy;
}

export function gestureHandlerMock() {
  const { View } = jest.requireActual<typeof ReactNative>('react-native');
  const React = jest.requireActual<typeof ReactModule>('react');
  return {
    __esModule: true,
    GestureHandlerRootView: ({ children }: { children?: ReactNode }) => React.createElement(React.Fragment, null, children),
    GestureDetector: View,
    Gesture: {
      Tap: () => gesture('Tap'), Pinch: () => gesture('Pinch'), Pan: () => gesture('Pan'),
      Simultaneous: (..._gestures: unknown[]) => gesture('Simultaneous'),
    },
  };
}

export interface MockSharedValue<T> { value: T; get(): T; set(next: T): void }
/** Every shared value created since the last `resetSharedValues()`, in creation (hook) order. */
export const sharedValues: MockSharedValue<unknown>[] = [];
export function resetSharedValues(): void {
  sharedValues.length = 0;
}
function sharedValue<T>(initial: T): MockSharedValue<T> {
  const value: MockSharedValue<T> = { value: initial, get() { return this.value; }, set(next: T) { this.value = next; } };
  sharedValues.push(value as MockSharedValue<unknown>);
  return value;
}

/** Every `withSpring` / `withTiming` call since the last `resetAnimationLog()`. */
export const animationLog: { kind: 'spring' | 'timing'; target: unknown }[] = [];
export function resetAnimationLog(): void {
  animationLog.length = 0;
}
let reducedMotion = false;
/** What the mocked `useReducedMotion()` returns (reset it after the test). */
export function setReducedMotion(value: boolean): void {
  reducedMotion = value;
}

export function reanimatedMock() {
  const { View } = jest.requireActual<typeof ReactNative>('react-native');
  const React = jest.requireActual<typeof ReactModule>('react');
  const Animated = { createAnimatedComponent: <C,>(component: C) => component, View };
  return {
    __esModule: true,
    default: Animated,
    ...Animated,
    // Stable per component, like the real hook, so a re-render keeps the value.
    useSharedValue: <T,>(initial: T) => {
      const ref = React.useRef<MockSharedValue<T> | null>(null);
      ref.current ??= sharedValue(initial);
      return ref.current;
    },
    useAnimatedProps: <T,>(worklet: () => T) => worklet(),
    useAnimatedStyle: <T,>(worklet: () => T) => worklet(),
    withSpring: <T,>(target: T) => { animationLog.push({ kind: 'spring', target }); return target; },
    withTiming: <T,>(target: T) => { animationLog.push({ kind: 'timing', target }); return target; },
    useReducedMotion: () => reducedMotion,
    /** Runs the reaction after each commit with the current value (and the previous one), never during render. */
    useAnimatedReaction: <T,>(prepare: () => T, react: (current: T, previous: T | null) => void) => {
      const previous = React.useRef<T | null>(null);
      React.useEffect(() => {
        const current = prepare();
        react(current, previous.current);
        previous.current = current;
      });
    },
  };
}

export function workletsMock() {
  return {
    __esModule: true,
    scheduleOnRN: <A extends unknown[]>(fn: (...args: A) => unknown, ...args: A) => { fn(...args); },
    runOnJS: <A extends unknown[], R>(fn: (...args: A) => R) => fn,
  };
}
