# M8-12b — Review fixes

One read-only review (Code Reviewer); no MUST-FIX. Apply all items; the M8-12b rules still apply (guarded
`/tmp/keyif-m8-12b-e2e.cjs`, never the dev DB or the shared bucket, no seed, no install, no shared harness change, no
servers, no browser e2e, `/tmp/keyif-m8-12b-*`, do not edit `M8-qa-status.md`, no commit).

1. **Localised errors, one toast** (`editor.api.ts` ≈ 164–166): use `toErrorText(t, error)` (`lib/errorText.ts`); add
   `apiErrors.ROOM_CHANGED` (TR "Oda başka yerde değişti; güncel hali yüklendi, tekrar dene." / EN "The room changed
   elsewhere; it was refreshed, try again."), plus `RETYPE_KEY_INVALID`, `RETYPE_ANCHOR`, `CAPTURED_NOT_FOUND`. A 409 shows
   one toast even if the refetch fails. Web test for the TR text.
2. **The confirmation is announced** (`CapturedRetypeSheet.tsx` ≈ 107–110): render it as its own `role="alertdialog"`
   element mounted while confirming, with its own `aria-labelledby`/`aria-describedby`; focus Cancel inside it.
3. **Openings and surfaces cannot be retyped** (`retypeCapturedObject.ts` ≈ 15–24): reject when the **source** object's
   role (`toCaptureKey(object.category, undefined, object.rawCategory)`) is `opening` or `surface`, with
   `RETYPE_KEY_INVALID`. Schema test and e2e (a door object → 400).
4. **Keep the effective anchor** (orchestrator decision): a scanned object without a stored anchor keeps its current
   effective anchor when the new key allows it (stored explicitly); otherwise it takes the new key's default. Same rule
   for MANUAL is unchanged (400 when disallowed). Test: a FLOOR sofa retyped to a key whose default is WALL but allows
   FLOOR stays FLOOR and keeps its move buttons.
5. **No duplicate rows:** filter "Building parts" against the suggestions.
6. **Tests:** the e2e byte-identity check covers `ceilingAreas` and `ceilingFrame` with a fixture that has a ceiling
   area.

## Verify
scene-schema/scene-engine tests; web typecheck, lint, unit; API lint, typecheck, whole isolated e2e (unchanged wrapper),
`api-client check`. Add a "## Review fixes" section to `M8-12b-verification.md` and record the accepted follow-up:
`update()` has no `updatedAt` guard, so a parallel room edit can overwrite a retype.
