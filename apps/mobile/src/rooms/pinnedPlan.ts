import { useEffect, useState } from 'react';
import { Keyboard, useWindowDimensions } from 'react-native';

/** True from `keyboardWillShow` (or `keyboardDidShow` on Android) until `keyboardDidHide`. */
export function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener('keyboardWillShow', () => setVisible(true)),
      Keyboard.addListener('keyboardDidShow', () => setVisible(true)),
      Keyboard.addListener('keyboardDidHide', () => setVisible(false)),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, []);
  return visible;
}

/**
 * P3-2l F2 (R1): in portrait the sheets pin their `FloorPlanCanvas` between the header and the scroll view; in landscape
 * the plan stays the first scroll child (and the scroll lock stays wired). `FloorPlanCanvas` is `width × 0.8` high, so the
 * panel caps the width instead of the height: at most 40% of the window height (30% under 700 pt), i.e. `share × height × 600/480`.
 * `showPanel` is false while the keyboard is visible, so the scroll area keeps its room.
 */
export function usePinnedPlan() {
  const { width, height } = useWindowDimensions();
  const keyboard = useKeyboardVisible();
  const pinned = height > width;
  return { pinned, showPanel: pinned && !keyboard, maxWidth: (height < 700 ? 0.3 : 0.4) * height * (600 / 480) };
}
