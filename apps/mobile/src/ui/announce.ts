import { useEffect } from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';

/** Android speaks the rendered live region; iOS needs an explicit announcement. */
export function announce(text: string): () => void {
  if (!text || Platform.OS !== 'ios') return () => {};
  if (typeof AccessibilityInfo.announceForAccessibilityWithOptions === 'function') {
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
    return () => {};
  }
  // Older clients need time for a native modal's dismissal/focus transition to settle.
  const timer = setTimeout(() => AccessibilityInfo.announceForAccessibility(text), 500);
  return () => clearTimeout(timer);
}

/** Speak a new inline message once, waiting for foreground if native UI interrupted the app. */
export function useAnnouncement(text: string | null) {
  useEffect(() => {
    if (!text || Platform.OS !== 'ios') return;
    let pending = true;
    let cancelSpeech: (() => void) | undefined;
    const speak = () => {
      if (!pending) return;
      pending = false;
      cancelSpeech = announce(text);
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') speak();
    });
    if (AppState.currentState === 'active') speak();
    return () => { pending = false; cancelSpeech?.(); subscription.remove(); };
  }, [text]);
}
