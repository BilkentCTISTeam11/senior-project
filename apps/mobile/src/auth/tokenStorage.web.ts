// Dev QA only: sessionStorage is not secure storage. Native builds use expo-secure-store.
const key = 'keyif.refreshToken';
const assertDev = () => {
  if (!__DEV__) throw new Error('Web token storage is available only in development QA builds.');
};
assertDev();

export const tokenStorage = {
  get: async () => { assertDev(); return sessionStorage.getItem(key); },
  set: async (token: string) => { assertDev(); sessionStorage.setItem(key, token); },
  clear: async () => { assertDev(); sessionStorage.removeItem(key); },
};
