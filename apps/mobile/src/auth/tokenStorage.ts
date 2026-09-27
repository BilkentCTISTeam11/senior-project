import * as SecureStore from 'expo-secure-store';

const key = 'keyif.refreshToken';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const tokenStorage = {
  get: () => SecureStore.getItemAsync(key),
  set: (token: string) => SecureStore.setItemAsync(key, token, options),
  clear: () => SecureStore.deleteItemAsync(key),
};
