import eas from '../../eas.json';

/** TF-09: what the TestFlight/App Store build turns on, and the test-stack flags it must never carry. */
describe('eas.json production profile', () => {
  const env: Record<string, string> = eas.build.production.env;

  it('points at https hosts', () => {
    expect(env.EXPO_PUBLIC_API_URL).toMatch(/^https:\/\//);
    expect(env.EXPO_PUBLIC_WEB_URL).toMatch(/^https:\/\//);
  });

  it('turns on home capture and the vendor guided photo capture', () => {
    expect(env.EXPO_PUBLIC_HOME_CAPTURE).toBe('1');
    expect(env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE).toBe('1');
  });

  it('keeps test-stack flags and the Object Capture scan off', () => {
    for (const name of ['EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE', 'EXPO_PUBLIC_OBJECT_CAPTURE_POSES', 'EXPO_PUBLIC_OBJECT_CAPTURE_SCAN']) {
      expect(env[name]).toBeUndefined();
    }
  });
});
