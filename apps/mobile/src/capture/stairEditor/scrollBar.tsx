import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../../theme';
import { AppBar } from '../../ui';
import { barScrollStep } from './barScroll';

/** The AppBar row is 56 pt (its `minHeight`); the safe-area inset above it stays, so content never slides under the status bar. */
export const BAR_ROW_HEIGHT = 56;
const SLIDE_MS = 180;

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
    const next = barScrollStep({ anchor: anchor.get(), shown: shown.get() }, event.contentOffset.y, { pinned: pinnedValue.get(), settling: !shown.get() && progress.get() > 0 });
    anchor.set(next.anchor);
    if (next.shown === shown.get()) return;
    shown.set(next.shown);
    const target = next.shown ? 1 : 0;
    progress.set(reducedValue.get() ? target : withTiming(target, { duration: SLIDE_MS }));
  });
  const barStyle = useAnimatedStyle(() => ({ height: BAR_ROW_HEIGHT * progress.get() }));
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateY: (progress.get() - 1) * BAR_ROW_HEIGHT }] }));
  return { onScroll, barStyle, slideStyle };
}

/** The editor's top bar: the status-bar inset stays, the 56 pt row slides up and releases its space. */
export function HidingBar({ style, slideStyle, title, onBack }: {
  style: ReturnType<typeof useHidingBar>['barStyle']; slideStyle: ReturnType<typeof useHidingBar>['slideStyle']; title: string; onBack: () => void;
}) {
  const insets = useSafeAreaInsets();
  return <View testID="stair-top-bar" style={{ paddingTop: insets.top, backgroundColor: colors.ink[50] }}>
    <Animated.View testID="stair-top-bar-row" style={[{ overflow: 'hidden' }, style]}>
      <Animated.View style={[{ height: BAR_ROW_HEIGHT }, slideStyle]}>
        <AppBar title={title} back onBack={onBack} safeArea={false} />
      </Animated.View>
    </Animated.View>
  </View>;
}
