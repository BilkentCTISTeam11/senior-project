import Constants from 'expo-constants';

export const API_URL: string =
  Constants.expoConfig?.extra?.apiUrl ?? 'http://localhost:3000/api/v1';
export const WEB_URL: string =
  Constants.expoConfig?.extra?.webUrl ?? 'http://localhost:5173';
// TF-11: the published support address (App Review 1.2).
export const SUPPORT_EMAIL: string =
  Constants.expoConfig?.extra?.supportEmail || 'info@renoda.app';
// P9: partner site for "Satıcı ol"; unset = in-app vendor registration (today).
export const PARTNER_URL: string | undefined =
  Constants.expoConfig?.extra?.partnerUrl || undefined;
