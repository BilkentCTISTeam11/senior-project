import type { ExpoConfig } from 'expo/config';

const previous = { web: process.env.EXPO_PUBLIC_WEB_URL, asset: process.env.EXPO_PUBLIC_ASSET_URL };
beforeEach(() => { jest.resetModules(); delete process.env.EXPO_PUBLIC_WEB_URL; delete process.env.EXPO_PUBLIC_ASSET_URL; });
afterAll(() => {
  if (previous.web === undefined) delete process.env.EXPO_PUBLIC_WEB_URL; else process.env.EXPO_PUBLIC_WEB_URL = previous.web;
  if (previous.asset === undefined) delete process.env.EXPO_PUBLIC_ASSET_URL; else process.env.EXPO_PUBLIC_ASSET_URL = previous.asset;
});
const config = () => jest.requireActual<{ default: ExpoConfig }>('../../app.config').default;
it('does not inject a dev HTTP origin for an HTTPS web deployment', () => {
  process.env.EXPO_PUBLIC_WEB_URL = 'https://renoda.test';
  expect(config().ios?.infoPlist).not.toHaveProperty('KeyifARAssetOrigin');
});
it('does not inject an origin when neither URL is explicitly configured', () => {
  expect(config().ios?.infoPlist).not.toHaveProperty('KeyifARAssetOrigin');
});
it('derives only the dev HTTP origin from the configured web hostname', () => {
  process.env.EXPO_PUBLIC_WEB_URL = 'http://mac.local:5173';
  expect(config().ios?.infoPlist?.KeyifARAssetOrigin).toBe('http://mac.local:9000');
});
it('honors an explicitly configured asset URL', () => {
  process.env.EXPO_PUBLIC_WEB_URL = 'https://renoda.test';
  process.env.EXPO_PUBLIC_ASSET_URL = 'http://assets.local:9000/keyif';
  expect(config().ios?.infoPlist?.KeyifARAssetOrigin).toBe('http://assets.local:9000/keyif');
});
