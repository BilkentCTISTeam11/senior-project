/*
 * OC-12 §23 replay gate: run the phone's pure-TS capture logic in plain Node (tsx) without React Native.
 * `guidedController.ts` value-imports modules that reach the native host, the session store and the app config; the replay
 * never calls them. This preload (`node --require`, Node >= 22.15 for `module.registerHooks`) answers those few imports
 * with inert in-memory stubs, for `import` and `require` alike; nothing else changes and nothing is written.
 * Only for apps/mobile/scripts/replay-capture.ts (the jest test runs under jest-expo with its own mocks).
 */
const { registerHooks } = require('node:module');

const STUBS = {
  expo: 'export const requireOptionalNativeModule = () => null; export default {};',
  'react-native': [
    "export const Platform = { OS: 'ios', select: (o) => (o && ('ios' in o ? o.ios : o.default)) };",
    'export const AppState = { addEventListener: () => ({ remove() {} }) };',
    'export default { Platform, AppState };',
  ].join('\n'),
  'expo-constants': 'export default { expoConfig: null };',
  session: 'export const useSession = { getState: () => ({ getValidAccessToken: async () => null }) }; export default {};',
};

registerHooks({
  resolve(specifier, context, next) {
    if (Object.prototype.hasOwnProperty.call(STUBS, specifier)) return { url: `replay-stub:${specifier}`, shortCircuit: true };
    if (/(^|\/)auth\/session(\.ts)?$/.test(specifier)) return { url: 'replay-stub:session', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('replay-stub:')) return { format: 'module', source: STUBS[url.slice('replay-stub:'.length)], shortCircuit: true };
    return next(url, context);
  },
});
