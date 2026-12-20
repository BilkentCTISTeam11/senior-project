# iOS builds from a local checkout

Use a checkout whose **entire absolute path contains no spaces**, for example
`~/Developer/renoda-mobile`. Check with `pwd -P` before generating the native project.
A symlink may resolve back to a path with spaces.

The generated Expo Constants app config phase and the React Native
`react-native-xcode.sh` bundling phase can split a path at spaces. The former
can silently omit the configuration even when Xcode reports success.
Edits inside generated `ios/` are lost on regeneration.

1. Use a fresh checkout at a space-free path with the commits you want to test.
   Copy your local environment settings separately. Keep them out of Git.
2. Set `apps/mobile/.env.local` with `EXPO_PUBLIC_API_URL` pointing to the intended
   API including `/api/v1`. For a physical device use a reachable LAN address.
   Also check `EXPO_PUBLIC_WEB_URL` and `EXPO_PUBLIC_ASSET_URL`.
3. From the repo root run `corepack pnpm install --frozen-lockfile`,
   `corepack pnpm --workspace-concurrency=1 --filter './packages/*' build`,
   then `corepack pnpm --filter @keyif/mobile exec expo prebuild --platform ios`.
4. Check `corepack pnpm --filter @keyif/mobile exec expo config --type public`
   for the expected API URL. After building, verify both Xcode phases in the
   build log and confirm that the intended local API receives the app's requests.
   A successful build alone cannot verify the embedded configuration.

See [mobile setup](../../docs/ops/mobile.md) for prerequisites and [TestFlight build](../../docs/ops/mobile-testflight.md) for release builds.
