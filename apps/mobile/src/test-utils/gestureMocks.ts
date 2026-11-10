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
 *   synchronous (a real one runs later, after the gesture callback returns) unless a test turns on
 *   `setDeferScheduleOnRN(true)` and flushes the queue itself.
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

export type GestureKind = 'Tap' | 'Pinch' | 'Pan' | 'Manual' | 'Simultaneous' | 'Race' | 'Exclusive';
/** What a mocked gesture was built with: `enabled(...)` values, `on*` callbacks and any other builder call's args. */
export interface GestureRecord {
  kind: GestureKind;
  enabled: unknown[];
  handlers: Record<string, (...args: never[]) => unknown>;
  config: Record<string, unknown[]>;
  /** P3-2f8c: for a composed gesture (Simultaneous, Race, Exclusive), the records of the gestures it was built from. */
  children?: GestureRecord[];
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
/**
 * P3-2f8c: the most recent gesture of a kind whose builder recorded `configKey` (e.g. `lastGestureWith('Pan',
 * 'minPointers')` for the canvas pan, `'manualActivation'` for the span-handle pan, `'activeOffsetY'` for the sheet).
 */
export function lastGestureWith(kind: GestureKind, configKey: string): GestureRecord | undefined {
  for (let i = gestureRecords.length - 1; i >= 0; i--) {
    const record = gestureRecords[i]!;
    if (record.kind === kind && Object.prototype.hasOwnProperty.call(record.config, configKey)) return record;
  }
  return undefined;
}
/** P3-2f8c: a fake RNGH state manager for `onTouches*` handlers, passed by hand. */
export function fakeStateManager() {
  return { activate: jest.fn(), fail: jest.fn(), end: jest.fn(), begin: jest.fn() };
}

function gesture(kind: GestureKind, children?: unknown[]): object {
  const record: GestureRecord = { kind, enabled: [], handlers: {}, config: {},
    ...(children ? { children: children.map((child) => (child as { __record: GestureRecord }).__record) } : {}) };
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
      Tap: () => gesture('Tap'), Pinch: () => gesture('Pinch'), Pan: () => gesture('Pan'), Manual: () => gesture('Manual'),
      Simultaneous: (...gestures: unknown[]) => gesture('Simultaneous', gestures),
      Race: (...gestures: unknown[]) => gesture('Race', gestures),
      Exclusive: (...gestures: unknown[]) => gesture('Exclusive', gestures),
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

const animatedPropsLog = new Map<string, unknown>();
/** P3-2f8b: the `animatedProps` an animated component with this `testID` rendered with last (undefined if none). */
/** P3-2f8b: forget the recorded `animatedProps` (call it in `beforeEach`). */
export function resetAnimatedProps(): void {
  animatedPropsLog.clear();
}
export function animatedPropsOf<T = Record<string, unknown>>(testID: string): T | undefined {
  return animatedPropsLog.get(testID) as T | undefined;
}

export function reanimatedMock() {
  const { View } = jest.requireActual<typeof ReactNative>('react-native');
  const React = jest.requireActual<typeof ReactModule>('react');
  // P3-2f8b: an animated component records its last `animatedProps` by `testID` (see `animatedPropsOf`); react-native-svg
  // drops props such as `matrix` that the real Reanimated sends to the native view directly.
  const createAnimatedComponent = <C,>(component: C) => React.forwardRef<unknown, Record<string, unknown>>((props, ref) => {
    if (typeof props.testID === 'string') animatedPropsLog.set(props.testID, props.animatedProps);
    return React.createElement(component as never, { ...props, ref });
  });
  const { ScrollView } = jest.requireActual<typeof ReactNative>('react-native');
  // The real `Animated.ScrollView` takes the handler of `useAnimatedScrollHandler` as `onScroll`; here it is a plain ScrollView.
  const Animated = { createAnimatedComponent, View, ScrollView };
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
    /** P3-6j: the scroll handler gets the event's `nativeEvent` (as the UI-thread one does); a test calls it with `fireEvent.scroll`. */
    useAnimatedScrollHandler: (handler: ((event: { contentOffset: { y: number } }) => void) | { onScroll?: (event: { contentOffset: { y: number } }) => void }) =>
      (event: { nativeEvent: { contentOffset: { y: number } } }) => (typeof handler === 'function' ? handler(event.nativeEvent) : handler.onScroll?.(event.nativeEvent)),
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

let deferScheduled = false;
const scheduled: (() => void)[] = [];
/**
 * P3-2f8c: while on, `scheduleOnRN` queues its calls until `flushScheduledOnRN()` (as the real one runs them later, on
 * the JS thread); off (the default) it calls at once. Turning it off drops anything still queued.
 */
export function setDeferScheduleOnRN(value: boolean): void {
  deferScheduled = value;
  if (!value) scheduled.length = 0;
}
/** Runs the queued `scheduleOnRN` calls in order (including any they queue). */
export function flushScheduledOnRN(): void {
  while (scheduled.length) scheduled.shift()!();
}

export function workletsMock() {
  return {
    __esModule: true,
    scheduleOnRN: <A extends unknown[]>(fn: (...args: A) => unknown, ...args: A) => {
      if (deferScheduled) scheduled.push(() => { fn(...args); });
      else fn(...args);
    },
    runOnJS: <A extends unknown[], R>(fn: (...args: A) => R) => fn,
  };
}
