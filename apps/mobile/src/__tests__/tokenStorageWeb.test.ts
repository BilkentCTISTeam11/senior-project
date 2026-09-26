import { tokenStorage } from '../auth/tokenStorage.web';

it('rejects all web token-storage operations in production', async () => {
  const dev = __DEV__;
  (globalThis as typeof globalThis & { __DEV__: boolean }).__DEV__ = false;
  try {
    await expect(tokenStorage.get()).rejects.toThrow('only in development QA builds');
    await expect(tokenStorage.set('secret')).rejects.toThrow('only in development QA builds');
    await expect(tokenStorage.clear()).rejects.toThrow('only in development QA builds');
  } finally {
    (globalThis as typeof globalThis & { __DEV__: boolean }).__DEV__ = dev;
  }
});

it('refuses to load the web token store in a production build', () => {
  const dev = __DEV__;
  (globalThis as typeof globalThis & { __DEV__: boolean }).__DEV__ = false;
  try {
    expect(() => jest.isolateModules(() => { jest.requireActual('../auth/tokenStorage.web'); }))
      .toThrow('only in development QA builds');
  } finally {
    (globalThis as typeof globalThis & { __DEV__: boolean }).__DEV__ = dev;
  }
});
