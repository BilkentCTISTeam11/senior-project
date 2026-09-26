# Mobile agent rules

- Use Expo SDK 57 and pnpm. Add native dependencies with `pnpm --filter @keyif/mobile exec expo install`; never use npm or yarn.
- Keep routes under `src/app`. Do not add a `dev` script.
- From M0-02 onward, put every user-facing string in i18n.
- Use touch targets of at least 44 pt and give icon-only controls an `accessibilityLabel`.
- Only the native session refreshes tokens; the WebView must never refresh them.
- Run the Verify commands in `docs/tasks/mobile/M0-01-expo-scaffold.md`. Do not commit.
