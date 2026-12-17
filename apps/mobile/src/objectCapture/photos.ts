import { requireOptionalNativeModule } from 'expo';
// Types only: the packages themselves are required lazily (see photoModulesPresent).
import type * as ImageManipulatorModule from 'expo-image-manipulator';
import type * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

/**
 * OC-06 06f: the phone's own photos for the pre-check and for a close-up the leave check asks for.
 *
 * Release gate: the pre-check screen and the close-up are reachable only in a build made with
 * `EXPO_PUBLIC_OBJECT_CAPTURE_PRECHECK=1` (never through `__DEV__`: the owner's own device build is a Debug build, and the
 * screen's new sentences need his reading first), on a native build that holds the camera and resize modules, and then only
 * where the scan itself is offered (iOS with Object Capture, an approved vendor) and the user's consent is current.
 */
export function precheckBuildEnabled(): boolean {
  return process.env.EXPO_PUBLIC_OBJECT_CAPTURE_PRECHECK === '1';
}

/**
 * The native modules of `expo-image-picker` and `expo-image-manipulator` are in this build. A dev client older than the
 * JavaScript bundle has neither; importing the packages there would throw at load, so they are required only after this.
 */
export function photoModulesPresent(): boolean {
  return Platform.OS === 'ios' && !!requireOptionalNativeModule('ExponentImagePicker') && !!requireOptionalNativeModule('ExpoImageManipulator');
}

export function phonePhotosEnabled(): boolean {
  return precheckBuildEnabled() && photoModulesPresent();
}

/** The long side a phone photo is sent at, and its JPEG quality (06c "Limits": the server stores 1280 px; this is headroom). */
export const PHOTO_MAX_EDGE = 1600;
export const PHOTO_QUALITY = 0.85;

export type PhonePhoto = { uri: string; width: number; height: number };

/** The size a photo is resized to: at most `maxEdge` on its long side, never enlarged. */
export function photoTargetSize(width: number, height: number, maxEdge = PHOTO_MAX_EDGE): { width: number; height: number } | null {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Takes one photo with the camera and writes it as an upright JPEG of at most 1600 px. Null when the vendor cancels, the
 * camera is not allowed, or anything fails: taking a photo never blocks a scan. Not stored anywhere but the app's cache.
 */
export async function takePhonePhoto(): Promise<PhonePhoto | null> {
  if (!phonePhotosEnabled()) return null;
  try {
    // Required here, not imported: see photoModulesPresent.
    /* eslint-disable @typescript-eslint/no-require-imports */
    const picker = require('expo-image-picker') as typeof ImagePicker;
    const manipulator = require('expo-image-manipulator') as typeof ImageManipulatorModule;
    /* eslint-enable @typescript-eslint/no-require-imports */
    const permission = await picker.requestCameraPermissionsAsync();
    if (!permission.granted) return null;
    const result = await picker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false, allowsEditing: false });
    const asset = result.canceled ? undefined : result.assets[0];
    if (!asset) return null;
    const target = photoTargetSize(asset.width, asset.height);
    const actions = target && (target.width !== asset.width || target.height !== asset.height) ? [{ resize: target }] : [];
    const out = await manipulator.manipulateAsync(asset.uri, actions, { compress: PHOTO_QUALITY, format: manipulator.SaveFormat.JPEG });
    return { uri: out.uri, width: out.width, height: out.height };
  } catch { return null; }
}
