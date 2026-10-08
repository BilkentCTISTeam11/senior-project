import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Renoda',
  slug: 'keyif',
  scheme: 'keyif',
  version: '0.1.0',
  userInterfaceStyle: 'light',
  ios: {
    bundleIdentifier: 'com.keyif.app',
  },
  android: {
    package: 'com.keyif.app',
  },
  plugins: [
    'expo-router',
    'expo-image',
    'expo-localization',
    'expo-secure-store',
    'expo-web-browser',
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
  },
};

export default config;
