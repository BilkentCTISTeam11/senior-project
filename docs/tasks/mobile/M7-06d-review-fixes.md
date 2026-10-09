# M7-06d review fixes (Code Reviewer)

Apply these to the uncommitted M7-06d work. Same rules: only the spec-listed `apps/web` files,
`/tmp/keyif-m7-06d-*` paths, do not commit.

1. **Stale DimensionsTab draft after a save** (`DimensionsTab.tsx` ≈ 157–166).
   - In the success branch, call `setName(null)` after `setSaved(true)`.
   - Otherwise a later rename from the menu is undone by the next dimensions save.
   - Add a test: save with an edited name, rename through the cache, save again → `name` is not sent.
2. **Focus after an Enter commit** (`EditorMenu.tsx` ≈ 66).
   - Use `readOnly` + `aria-busy` while pending, instead of `disabled`, so focus stays in the field.
3. **Keep the typed draft on an API error** (`EditorMenu.tsx` ≈ 50–52).
   - The draft stays, so the user can retry with Enter; the Alert is shown.
   - Escape still reverts.
   - Invalid input (empty / too long) also keeps the draft and shows the inline error, without calling the API.
4. Update the tests and `M7-06d-verification.md`.

Then run touched-file eslint, web typecheck and `pnpm --filter @keyif/web test`.
