# iOS: TestFlight build

Bundle id: `com.renoda.app` (iOS and Android). Build profiles live in `apps/mobile/eas.json`.

## One-time setup (owner)

1. Apple Developer Program membership on the team that will own the app.
2. App Store Connect: register the bundle id `com.renoda.app` and create the app "Renoda".
3. Expo account, then from `apps/mobile`: `npx eas-cli@latest login` and `npx eas-cli@latest init`.
   `app.config.ts` is dynamic, so `init` cannot write the project id. Put it in the EAS project's
   environment variables and in your shell as `EAS_PROJECT_ID`.
4. If maps are needed, add `EXPO_PUBLIC_MAPTILER_KEY` to the EAS environment (not to `eas.json`).

## Each build

From `apps/mobile`, with `EAS_PROJECT_ID` exported:

```sh
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --profile production --latest
```

- The `production` profile sets `EXPO_PUBLIC_API_URL=https://m.renoda.app/api/v1` and
  `EXPO_PUBLIC_WEB_URL=https://m.renoda.app`. `app.config.ts` refuses a production build whose API or web URL
  is missing or not https, so a build can never fall back to `localhost`.
- `eas-build-post-install` builds the workspace packages the app imports (`@keyif/mobile^...`).
- The build number is kept by EAS (`appVersionSource: remote`, `autoIncrement`).
- `ITSAppUsesNonExemptEncryption` is `false`, so App Store Connect does not ask about encryption per build.
- `production` turns on home capture (`EXPO_PUBLIC_HOME_CAPTURE=1`) and the vendor guided photo capture
  (`EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1`). The photo capture's model step also needs `PHOTO_MODEL_ENABLED` (and
  `PHOTO_MODEL_VENDOR_IDS`) on the API.
- Off in `production`: the Object Capture scan (`EXPO_PUBLIC_OBJECT_CAPTURE_SCAN`, owner decision 2026-12-14; it also needs
  `OBJECT_CAPTURE_SCAN_ENABLED` on the API) and the test-stack flags `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE` and
  `EXPO_PUBLIC_OBJECT_CAPTURE_POSES`. `src/__tests__/easProductionProfile.test.ts` checks this.

## Testers

- Internal testing: up to 100 App Store Connect team members, no Apple review.
- External testing: the first build goes through Beta App Review. Give a demo account (user and approved
  vendor), a public privacy policy URL, and a note that room scanning needs a LiDAR iPhone.

## Changing the bundle id

The id moved from `com.keyif.app` to `com.renoda.app`. A dev client built with the old id stays installed as a
separate app; delete it by hand. Maestro flows in `apps/mobile/e2e/maestro` use the new id.
