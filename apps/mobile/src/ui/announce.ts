import { useEffect } from 'react';
import { AccessibilityInfo, AppState, findNodeHandle, Platform } from 'react-native';
import { scheduleTracked } from './pendingTimers';

/**
 * Android speaks the rendered live region; iOS needs an explicit announcement. A confirmation that has no live region of its own (a card
 * that closes at once) passes `android: true` so TalkBack speaks it too.
 */
export function announce(text: string, options?: { android?: boolean }): () => void {
  if (text && Platform.OS === 'android' && options?.android) {
    AccessibilityInfo.announceForAccessibility(text);
    return () => {};
  }
  if (!text || Platform.OS !== 'ios') return () => {};
  if (typeof AccessibilityInfo.announceForAccessibilityWithOptions === 'function') {
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
    return () => {};
  }
  // Older clients need time for a native modal's dismissal/focus transition to settle.
  return scheduleTracked(() => AccessibilityInfo.announceForAccessibility(text), 500);
}

/**
 * Announce after a delay, e.g. once a modal's dismissal or a focus move has settled. The speech is not tied to the caller's lifetime
 * (the card that asks often closes right after), so the timer is tracked rather than cleared on unmount. Returns the cancel function.
 */
export function announceAfter(text: string, delayMs: number, options?: { android?: boolean }): () => void {
  let cancelSpeech: (() => void) | undefined;
  const cancelWait = scheduleTracked(() => { cancelSpeech = announce(text, options); }, delayMs);
  return () => { cancelWait(); cancelSpeech?.(); };
}

/**
 * Move VoiceOver/TalkBack focus to a rendered element. Does nothing off device (web, tests) or when the element is gone, and never
 * throws: a late call (the screen was torn down, or react-native is stubbed) must not become an uncaught error.
 */
export function focusAccessibility(target: unknown): void {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
  try {
    if (typeof findNodeHandle !== 'function' || typeof AccessibilityInfo?.setAccessibilityFocus !== 'function') return;
    const handle = findNodeHandle(target as Parameters<typeof findNodeHandle>[0]);
    if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
  } catch {
    // Best effort: focus is a nicety, never a failure.
  }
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
