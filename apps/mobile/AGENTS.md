# Mobile agent rules

- Use Expo SDK 57 and pnpm. Add native dependencies with `pnpm --filter @keyif/mobile exec expo install`; never use npm or yarn.
- Keep routes under `src/app`. Do not add a `dev` script.
- From M0-02 onward, put every user-facing string in i18n.
- Use touch targets of at least 44 pt and give icon-only controls an `accessibilityLabel`.
- Only the native session refreshes tokens; the WebView must never refresh them.
- Run the Verify commands in `docs/tasks/mobile/M0-01-expo-scaffold.md`. Do not commit.

## Scope discipline

- Do not modify `apps/web`, `apps/api`, `apps/worker` or `packages/*` unless the task spec explicitly lists
  those files. Known failures on `main` (web lint `apps/web/src/components/ui/Field.tsx:105`, web typecheck
  `apps/web/src/catalog/favorites.api.ts`) are fixed on another team branch — leave them and report them.
- Tests never go inside `src/app/` (every file there becomes a route).
