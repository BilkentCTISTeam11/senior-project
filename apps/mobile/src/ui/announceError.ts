import { AccessibilityInfo, Platform } from 'react-native';

/** Web uses the rendered alert/live region; native screen readers need an announcement. */
export function announceError(message: string) {
  if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(message);
}
