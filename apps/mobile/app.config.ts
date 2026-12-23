import type { ExpoConfig } from 'expo/config';
import cameraEnglish from './locales/en.json';

const assetUrl = process.env.EXPO_PUBLIC_ASSET_URL;
const easProjectId = process.env.EAS_PROJECT_ID;

// TestFlight/App Store builds must talk to a real HTTPS host; the localhost fallback below is for local dev only.
if (process.env.EAS_BUILD_PROFILE === 'production') {
  for (const name of ['EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_WEB_URL'] as const) {
    const value = process.env[name];
    if (!value || !value.startsWith('https://')) throw new Error(`${name} must be an https URL for a production build (got ${value ?? 'nothing'})`);
  }
}
const webUrl = process.env.EXPO_PUBLIC_WEB_URL;
const arAssetOrigin = assetUrl || (webUrl && new URL(webUrl).protocol === 'http:'
  ? `http://${new URL(webUrl).hostname}:9000` : undefined);

const config: ExpoConfig = {
  name: 'Renoda',
  slug: 'keyif',
  // P3-2i: 'renoda' for new links; 'keyif' stays as a legacy alias (Maestro flows, links already sent) until a cleanup.
  scheme: ['renoda', 'keyif'],
  version: '0.1.0',
  userInterfaceStyle: 'light',
  // S2 brand mark, rendered from assets/brand/renoda-icon.svg (docs/tasks/branding/S2-brand-mark.md).
  icon: './assets/brand/icon.png',
  ios: {
    bundleIdentifier: 'com.renoda.app',
    infoPlist: {
      NSCameraUsageDescription: cameraEnglish.NSCameraUsageDescription,
      // M5: the admin and vendor lock screen (expo-local-authentication).
      NSFaceIDUsageDescription: cameraEnglish.NSFaceIDUsageDescription,
      // GENEL-09: "Save Image" in the share sheet of a rendered picture; iOS closes the app without this text.
      NSPhotoLibraryAddUsageDescription: cameraEnglish.NSPhotoLibraryAddUsageDescription,
      CFBundleAllowMixedLocalizations: true,
      // Only HTTPS and the system keychain: exempt from export compliance, so App Store Connect stops asking per build.
      ITSAppUsesNonExemptEncryption: false,
      // Explicit HTTP exception for the configured dev asset origin; HTTPS assets work everywhere.
      ...(arAssetOrigin ? { KeyifARAssetOrigin: arAssetOrigin } : {}),
    },
  },
  locales: { en: './locales/en.json', tr: './locales/tr.json' },
  android: {
    package: 'com.renoda.app',
    adaptiveIcon: {
      foregroundImage: './assets/brand/adaptive-icon.png',
      monochromeImage: './assets/brand/adaptive-icon-monochrome.png',
      backgroundColor: '#f7f4ef',
    },
  },
  plugins: [
    'expo-router',
    'expo-image',
    'expo-localization',
    [
      'expo-location',
      {
        locationWhenInUsePermission:
          'Renoda uses your location to show stores in your city.',
      },
    ],
    'expo-secure-store',
    ['expo-local-authentication', { faceIDPermission: cameraEnglish.NSFaceIDUsageDescription }],
    'expo-web-browser',
    [
      'expo-splash-screen',
      { image: './assets/brand/splash-icon.png', imageWidth: 120, resizeMode: 'contain', backgroundColor: '#f7f4ef' },
    ],
    '@maplibre/maplibre-react-native',
    [
      'expo-build-properties',
      {
        ios: { deploymentTarget: '17.0', enableSceneSupport: true },
      },
    ],
  ],
  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1',
    webUrl: process.env.EXPO_PUBLIC_WEB_URL ?? 'http://localhost:5173',
    // P9: partner site for "Satıcı ol". Unset or empty = today's in-app vendor registration.
    partnerUrl: process.env.EXPO_PUBLIC_PARTNER_URL || undefined,
    // TF-11: published support address (App Review 1.2); unset = info@renoda.app.
    supportEmail: process.env.EXPO_PUBLIC_SUPPORT_EMAIL || undefined,
    // Set by `eas init` / the EAS project; kept out of the repo so forks and local builds need no Expo account.
    ...(easProjectId ? { eas: { projectId: easProjectId } } : {}),
  },
};

export default config;
