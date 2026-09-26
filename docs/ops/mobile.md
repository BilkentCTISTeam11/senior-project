# Mobile development

The mobile app is an Expo SDK 57 workspace at `apps/mobile`. Install Node 22+ and pnpm 12.3.4. For iOS, install Xcode and CocoaPods. For Android, install Android Studio and set `JAVA_HOME` to its bundled JBR.

From the repository root:

```bash
pnpm install
pnpm --filter './packages/*' build
pnpm --filter @keyif/mobile ios
pnpm --filter @keyif/mobile android
pnpm --filter @keyif/mobile web
```

Run one platform command at a time. The iOS and Android commands generate native projects locally; those folders are ignored. The app uses a development client.

For a physical device, create `apps/mobile/.env.local` from `apps/mobile/.env.example`. Set `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_WEB_URL` to your computer's LAN IP, because device `localhost` points to the device itself. Set `EXPO_PUBLIC_MAPTILER_KEY` when map support is added. For Expo web, the API's root `.env` must include `http://localhost:8081` in `CORS_ORIGINS`.

Verify from the repository root with `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @keyif/mobile exec expo-doctor`, and Expo web and iOS exports. Build the shared packages first if their `dist` directories are missing.
