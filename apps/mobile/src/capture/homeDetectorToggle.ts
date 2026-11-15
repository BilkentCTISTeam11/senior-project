import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * M9-2 D7 / §12: the development-only switch of the round's OFF arm ("Ev taramasında dedektör"). It makes the home start omit every detector
 * and mark key and touches no data (no consent, model or crops). Absent = on. Per phone, not per account; production builds never read it.
 * The screen reads it once at mount into state, so starting a scan reads state synchronously (hard rule H2).
 */
export const HOME_DETECTOR_TOGGLE_KEY = 'keyif.dev.homeDetector';

export async function readHomeDetectorToggle(): Promise<boolean> {
  if (!__DEV__) return true;
  try {
    return (await AsyncStorage.getItem(HOME_DETECTOR_TOGGLE_KEY)) !== 'off';
  } catch {
    return true;
  }
}

export async function writeHomeDetectorToggle(on: boolean): Promise<void> {
  if (!__DEV__) return;
  try {
    if (on) await AsyncStorage.removeItem(HOME_DETECTOR_TOGGLE_KEY);
    else await AsyncStorage.setItem(HOME_DETECTOR_TOGGLE_KEY, 'off');
  } catch {
    // The toggle is a convenience of the test round; the screen state still holds the choice for this run.
  }
}
