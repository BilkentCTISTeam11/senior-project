import { useEffect } from 'react';
import { View } from 'react-native';
import type { ReactNode } from 'react';
import Animated, { type SharedValue, useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../../theme';
import { AppBar } from '../../ui';
import { BAR_SLIDE_MS, barScrollStep, barSettling, nextRowHeight } from './barScroll';
import { dismissKeyboardOnPressIn } from './controls';

/** The AppBar row is 56 pt (its `minHeight`); the safe-area inset above it stays, so content never slides under the status bar. */
export const BAR_ROW_HEIGHT = 56;
const SLIDE_MS = BAR_SLIDE_MS;

/**
 * P3-6j: hides the editor's top bar while the person scrolls down and brings it back on a scroll up. Reanimated on the UI
 * thread: the scroll handler writes the shared value, no React state changes per scroll event. `pinned` (a dialog is open, a
 * screen reader runs) keeps the bar shown; with reduced motion it appears and disappears without the slide.
 */
export function useHidingBar(pinned: boolean) {
  const reduced = useReducedMotion();
  const progress = useSharedValue(1); // 1: shown, 0: hidden
  const shown = useSharedValue(true);
  const anchor = useSharedValue(0);
  const changedAt = useSharedValue(0); // when the last hide / show started (ms): `settling` runs from there
  const pinnedValue = useSharedValue(pinned);
  const reducedValue = useSharedValue(reduced);
  useEffect(() => {
    pinnedValue.set(pinned);
    reducedValue.set(reduced);
    if (!pinned) return;
    shown.set(true);
    progress.set(reduced ? 1 : withTiming(1, { duration: SLIDE_MS }));
  }, [pinned, reduced, pinnedValue, reducedValue, shown, progress]);
  const onScroll = useAnimatedScrollHandler((event) => {
    const now = Date.now();
    // The offset is clamped to the scroll range inside the step (the rubber band past either end is ignored); `contentSize` and
    // `layoutMeasurement` are always there on a device, the optional access only keeps a bare test event working.
    const next = barScrollStep({ anchor: anchor.get(), shown: shown.get() }, event.contentOffset.y, {
      pinned: pinnedValue.get(), settling: barSettling(now, changedAt.get()), contentHeight: event.contentSize?.height, layoutHeight: event.layoutMeasurement?.height,
    });
    anchor.set(next.anchor);
    if (next.shown === shown.get()) return;
    shown.set(next.shown);
    changedAt.set(now);
    const target = next.shown ? 1 : 0;
    progress.set(reducedValue.get() ? target : withTiming(target, { duration: SLIDE_MS }));
  });
  const barStyle = useAnimatedStyle(() => ({ height: BAR_ROW_HEIGHT * progress.get() }));
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateY: (progress.get() - 1) * BAR_ROW_HEIGHT }] }));
  return { onScroll, barStyle, slideStyle, progress };
}

/**
 * The editor's view toggles (Plan / 3D, lower / upper floor) hide and return with the top bar: the same `progress` shared value
 * (1 shown, 0 hidden) drives the height, so the plan below moves up. The natural height is measured on layout (not per scroll),
 * the content slides up while the row collapses. `paddingBottom` + the equal negative `marginBottom` fold the parent's flex gap
 * into the collapsing height, so a hidden row leaves no gap behind. Until measured, a shown row has its natural height.
 */
export const HIDING_ROW_GAP = 8;
export function HidingRow({ progress, testID, children }: { progress: SharedValue<number>; testID?: string; children: ReactNode }) {
  const measured = useSharedValue(-1);
  const rowStyle = useAnimatedStyle(() => {
    const h = measured.get();
    const p = progress.get();
    if (h < 0) return p >= 1 ? {} : { height: 0 };
    return { height: h * p };
  });
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -(1 - progress.get()) * Math.max(measured.get(), 0) }] }));
  return <Animated.View testID={testID} style={[{ overflow: 'hidden', marginBottom: -HIDING_ROW_GAP }, rowStyle]}>
    <Animated.View onLayout={(e) => measured.set(nextRowHeight(measured.get(), e.nativeEvent.layout.height, progress.get()))} style={[{ paddingBottom: HIDING_ROW_GAP, flexShrink: 0 }, slideStyle]}>{children}</Animated.View>
  </Animated.View>;
}

/** The editor's top bar: the status-bar inset stays, the 56 pt row slides up and releases its space. */
export function HidingBar({ style, slideStyle, title, onBack }: {
  style: ReturnType<typeof useHidingBar>['barStyle']; slideStyle: ReturnType<typeof useHidingBar>['slideStyle']; title: string; onBack: () => void;
}) {
  const insets = useSafeAreaInsets();
  return <View testID="stair-top-bar" style={{ paddingTop: insets.top, backgroundColor: colors.ink[50] }}>
    <Animated.View testID="stair-top-bar-row" style={[{ overflow: 'hidden' }, style]}>
      {/* A touch on the bar (the back button) blurs a focused number field first, so its typed value counts as a change when Back reads the draft. */}
      <Animated.View onTouchStart={dismissKeyboardOnPressIn} style={[{ height: BAR_ROW_HEIGHT }, slideStyle]}>
        <AppBar title={title} back onBack={onBack} safeArea={false} />
      </Animated.View>
    </Animated.View>
  </View>;
}
