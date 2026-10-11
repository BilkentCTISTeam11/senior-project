# M8-04 review fixes (Code Reviewer)

Apply these to the uncommitted M8-04 work. Same rules:
- no dependencies, no native changes, no servers;
- `/tmp/keyif-m8-04-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

1. **Blocker: the i18n keys are in the wrong place.**
   - `configurator.OPENING` and `configurator.swings.NONE` were added under `rooms.openings.*` (en ≈ 372 / 383,
     tr ≈ 369 / 380).
   - Move them into the top-level `configurator` block, next to `WINDOW` and `swings.INWARD_LEFT`, in both locales.
   - Drop the `rooms.openings` copies unless something uses them.
   - Make a test assert **literal** strings, e.g. after `changeLanguage('en')`, `getByRole('button', { name:
     /^Opening/ })`, and the swing choice shows "Unknown" / "Bilinmiyor". Add a key-existence check for both keys
     in both locales.
   - Fix `M8-04-verification.md` ≈ 20.
2. **Split mode must not get stuck** (`OpeningCorrections.tsx` ≈ 98): disable the toggle only when turning split
   on: `disabled={disabled || (!splitMode && (draft.width < 0.6 || !Number.isFinite(draft.width)))}`.
3. **Entrance note only when relevant** (≈ 67 / 115): show it when `isEntrance && draft.type !== 'DOOR'`, and next to
   Hide as "Hiding this changes the entrance" / "Gizlersen giriş kapısı değişir". The `createsEntrance` path stays.
4. **Splitting a passage** (`openingEdits.ts` ≈ 26–32): the remainder keeps the **original type**. A split WINDOW
   gives WINDOW + DOOR; a split OPENING gives OPENING + DOOR (sill 0, swing NONE). Update the tests and the copy
   ("Split into door + rest").
5. **Announce the save summary on iOS** (`capture-review.tsx` ≈ 182): call `announceError` once in a `useEffect`
   keyed on the reasons string.
6. **Choice label** (`OpeningEditors.tsx` ≈ 23): `accessibilityLabel={`${value}, ${label}`}`. Check that the
   configurator tests still pass.

Then run mobile eslint, typecheck and full jest. Update the verification doc.
