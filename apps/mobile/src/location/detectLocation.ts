import * as Location from 'expo-location';
import { reverseGeocode } from './location.api';

export type DetectionResult =
  | { status: 'success'; city: string; district: string | null }
  | { status: 'denied' | 'unavailable' | 'unresolved' };

/** Foreground, city-level detection only. Precise coordinates are sent once and never persisted. */
export async function detectCurrentCity(): Promise<DetectionResult> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== Location.PermissionStatus.GRANTED) return { status: 'denied' };
    if (!(await Location.hasServicesEnabledAsync())) return { status: 'unavailable' };

    const position = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    const result = await reverseGeocode(position.coords.latitude, position.coords.longitude);
    return result.city
      ? { status: 'success', city: result.city, district: result.district }
      : { status: 'unresolved' };
  } catch {
    // Expo web can reject when the browser API is missing; native services can also be unavailable.
    return { status: 'unavailable' };
  }
}
