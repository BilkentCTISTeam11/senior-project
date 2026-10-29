# M8-05 — Review fixes

Code review (2026-10-12) found no blockers. Apply the items below to the same uncommitted change.

**Rules:** the same as in [M8-05-captured-object-keys.md](M8-05-captured-object-keys.md): isolated API e2e only,
no servers, `/tmp/keyif-m8-05-*` paths, do not commit.

## Must fix
1. **A new top-level key must not fail the save** (`room.dto.ts` ≈ 180–187). When `rawCategory` is present, accept
   any well-formed key: `/^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/` and ≤ 40 characters. Unknown keys are read as
   `unknown`, so storing one is safe.
   - Update the e2e: `foo.bar` is accepted and stored, and is read as `unknown` by `toCaptureKey`. `Foo Bar!`,
     `a..b` and `a.b.c.d` are rejected.
   - A newer app can then send a new root key without an API deploy first.
2. **Normalise `category` on the way in.** When `rawCategory` is present, a `@Transform` trims and lowercases
   `category` before validation, so `' SEATING.SOFA '` is stored as `seating.sofa`. Update the e2e at
   `capture.e2e.ts` ≈ 120. Legacy bodies (no `rawCategory`) are stored exactly as today.
3. **`effectiveAnchor` never throws** (`taxonomy/index.ts` ≈ 90).
   - In `toCaptureKey`, return `resolveCaptureKey(roomPlanBaseKey(value, attributes))`.
   - In `effectiveAnchor`, use `getCaptureKeyDef(...)?.defaultAnchor ?? 'FLOOR'`.
   - Add a test that every possible `roomPlanBaseKey` output is a live, non-deprecated key.

## Should fix
4. **The name of a new `unknown` item** (`captureCategoryName.ts` ≈ 10).
   - For a new record with `category: 'unknown'`, show the raw label only when `rawCategory` is not `unknown`;
     otherwise show the translated `unknown` name.
   - Test both the TR and the EN name.
5. **Hot path** (`validation.ts` ≈ 33): check `position.y <= CAPTURED_FLOOR_TOUCH` before calling
   `effectiveAnchor`.
6. **Locale helper.** Replace the duplicated `i18n.language.startsWith('tr') ? 'tr' : 'en'` in both screens with
   one `captureLocale()` helper next to `captureCategoryName`.
7. **Formatting:** remove the double blank lines before the new test blocks (`validation.test.ts` ≈ 527,
   `captureFlow.test.tsx` ≈ 1358).

## Notes for the verification doc
- The web floor plan still draws every visible captured object, including ceiling lights and TVs, while validation
  ignores non-obstacles. This is intended; the editor work is deferred.
- For new records the summary name ignores the summary attributes: the key wins (code review item 10).
- **M8-06 must:**
  - keep `rawCategory` on retype, because it marks the record as new;
  - clear any explicit `anchor` that is not in the new key's `allowedAnchors`;
  - compare keys only through `toCaptureKey` / `resolveCaptureKey`.

## Verify
- scene-schema and scene-engine: typecheck and tests;
- API: lint, typecheck, the isolated e2e (whole suite) and `api-client check` (expected diff);
- mobile: eslint, typecheck and full jest;
- web: typecheck and the editor tests.

Add a "Review fixes" section to `M8-05-verification.md`. Make sure the temporary e2e worker is stopped at the end.
