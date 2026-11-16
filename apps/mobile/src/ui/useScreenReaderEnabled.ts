import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * P3-2f7f: whether a screen reader runs; `undefined` until `isScreenReaderEnabled()` first answers (and if it
 * fails), so callers can wait for a known `false` before showing gesture-only controls.
 */
export function useScreenReaderEnabled(): boolean | undefined {
  const [enabled, setEnabled] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isScreenReaderEnabled().then((value) => { if (active) setEnabled(value); }, () => {});
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', (value: boolean) => { if (active) setEnabled(value); });
    return () => { active = false; subscription?.remove(); };
  }, []);
  return enabled;
}
