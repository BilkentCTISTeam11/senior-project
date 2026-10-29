# CV2-09a1 code and web/editor review

Date: 2026-10-27. Reviewer: independent code + web/editor reviewer (did not write the code). Scope: the uncommitted
working tree on `feature/catalog-v2` (base `810cd90`), checked against `CV2-09a1-recess-data-api.md`, the index
`CV2-09-recessed-items.md`, owner decisions D1-D8/E1/E2 in `CV2-09-architect-review.md`, and
`CV2-09a1-validation.md` (deviations 1-5). No file edited except this one; no commit, no DB, no server action.

## Verdict: ACCEPT WITH FIXES

No blocker. The resolver is correct and the slice is inert as specified. Five small fixes (R-01..R-05) are worth
doing before the commit; the rest are nits or notes for 09a2/09b1.

## Checks run (live, this review)

| Command | Result |
| --- | --- |
| `pnpm typecheck` | exit 0 (jobs, api-client, scene-schema, scene-engine, web, mobile, catalog-manifest, worker, api) |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0, no output |
| `packages/scene-engine` vitest | 22 files, 367 passed |
| `apps/web` vitest | 43 files, 349 passed |
| `apps/mobile` jest | 40 suites, 473 passed |

Numbers match the implementer's table. API vitest/e2e were not part of the requested run and were not re-run.

## What is good

- `recessMetadata.ts` is small, pure, flag-free and has one responsibility per function. `pickCurrentValidated`
  does the strict pick with no `rows[0]` fallback; the gate lives only in `apps/api/src/catalog/recess.ts`
  (`assembleRecess`), applied once, so the resolver stays testable in both states.
- Raw `0` precedence, fallback opt-in only for an authored RECTANGLE, `recessAdmission` shared by resolve and by every
  write/promotion path, NaN/Infinity excluded in app code and in the DB CHECKs: all as spec §2/§3.
- Real services in the gate spec: the fixture applies the `where`/`orderBy`/`take` the services actually send, so a
  select that forgets `isCurrent/status` would fail. The getter-spy test for non-current raw metadata is meaningful
  for `editorBatch`.
- Inertness is true by construction and by test: `dims.set(...)` in `catalogFor` is untouched, the only new thing is
  the extra `recess` map; `messaging.service` (the only other caller) destructures `priced` only; the web
  `editor.store.ts` is untouched (only `editor.api.ts` types changed); `validateScene` output is deep-equal to a
  no-metadata product with the gate off and on.
- Web: one shared `AssetRecessControls` for admin and vendor, controlled draft keyed by `asset.id:updatedAt` so a new
  revision re-reads the server row, decimal comma accepted, explicit three-way inherit/0/positive model, and the
  vendor page keys the panel by version.
- TR and EN key sets are mirrored 1:1 (3 `apiErrors`, 1 audit label, 4 placement, 17 `assetRecess` keys; the dynamic
  `assetRecess.${mode}` keys all exist).

## Deviations 1-5

| # | Verdict | Reasoning |
| --- | --- | --- |
| 1 web `dimsOf` not in parity matrix | Accept | `dimsOf` (editor.store.ts:359) has no recess input by design; adding one would break 09a1's "no validator wiring". Condition: 09a2 acceptance must carry the web column of the matrix (spec §6 lists it) and build both server dims and `dimsOf` from the same recess mapper. Note that `dimsOf` reads `p.asset?.heightMap` (legacy newest-validated fallback) while the server reads the current row; that pre-existing divergence is exactly D6/C5 and 09a2 must close it. |
| 2 `recess` map in `catalogFor` instead of `ProductDims` | Accept | Keeps `dims` byte-identical, so inertness is provable. Cost for 09a2 is one mapping line (`ProductDims.recess?`) fed from the same map; `recessAssetId/Version/Shape` are already there. Risk is only two parallel structures drifting; see R-08 note. The return type change is additive and only one other caller exists. |
| 3 null raw fields on a non-current fallback | Accept | Meets "non-current raw metadata never leaves the API". Caveat for 09b1: on that row `asset.recessDepth === null` is indistinguishable from a real "inherit". 09b1 and 09b2 must read only `currentValidatedAsset` and the resolved fields, never `asset.recess*` (R-07 asks for a comment on the type). Detail's `asset` is always current+VALIDATED, so no masking is needed there. |
| 4 card select `{id,isCurrent,status}` | Accept | Behaviour identical (the `where` already filters), no raw field leaks into cards. |
| 5 files outside allowlist | Accept | Mobile: two one-line, type-driven edits. `cardFromDetail` adds `acceptsRecessed: detail.acceptsRecessed` (required by the regenerated types; an older API simply yields `undefined`, harmless) and the test fixture gets the new fields. Minimal and safe. `recess.ts`, `AssetRecessControls.tsx`, `vendor/products.api.ts` (exports `assetsKey`, adds the fields) and the three e2e files are necessary. Commit hygiene: the working tree also holds unrelated untracked `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/`; keep them out of this commit. |

## Findings

### R-01 (medium) RECESS_INVALID is not surfaced on approve and make-current

- `apps/web/src/pages/admin/AdminModelDetailPage.tsx:220` shows the generic `admin.decision.failed` for any
  approve failure. `apps/web/src/pages/vendor/VendorModelPage.tsx:361` calls `makeCurrent.mutate` and the page never
  renders `makeCurrent.isError` at all.
- Scenario: stored recess metadata no longer fits the measured height (worker re-measure, direct DB edit). Admin presses
  Approve and sees "failed" with no reason; the vendor presses "make current" and nothing visibly happens. Both new
  400 `RECESS_INVALID` paths are invisible. Rare, but these are exactly the checks 09a1 added.
- Fix: render `toErrorText(t, decide.error)` in the approve alert (the code already has a TR/EN `apiErrors.RECESS_INVALID`
  text) and add an `Alert` for `makeCurrent.isError` using `toErrorText`.

### R-02 (low) Admin RecessCard keeps mutation state across assets

- `AdminModelDetailPage.tsx:70` renders `<RecessCard asset={a} />` without a key; `save` (`useSetAssetRecess`) lives in it.
  The draft is safe (keyed inside the control), but `save.isSuccess`/`save.isError` are not.
- Scenario: admin saves asset A, uses "Next model" to a cached asset B. The component stays mounted, B shows
  "Saved." (condition `saved && !error && !dirty`) or A's error text. When B is not cached the early loading branch
  unmounts the card, so this only shows for cached pages.
- Fix: `<RecessCard key={a.id} .../>` (the vendor page already does this).

### R-03 (low) `take: 1` without `orderBy` weakens parity if two current rows ever exist

- `designs.service.ts:243`, `products.service.ts:379` (detail): `where isCurrent && VALIDATED, take: 1`, no order. `editorBatch`
  loads all VALIDATED ordered `version desc` and `pickCurrentValidated` takes the first current. There is no unique
  index on `(product_id) WHERE is_current` (only `@@index([productId, isCurrent])`), and the worker promotes with
  raw SQL (`apps/worker/src/db.ts:90-92`). With a transient or corrupt double-current state the three paths can pick
  different rows and the parity triple diverges. Same exposure existed before for dims, but 09a1 is the slice that
  promises parity.
- Fix: add `orderBy: { version: 'desc' }` to those two `take: 1` selects so all three agree, and add a two-current-rows case
  to the parity matrix.

### R-04 (low) Recess form a11y and early error

`apps/web/src/components/catalog/AssetRecessControls.tsx:105-121`, `AdminPlacementPage.tsx` (`pl-recess` input):
- `aria-invalid` is set but the error `<p>` has no id and the input no `aria-describedby`; the hint and error are not
  announced. The depth/rect error messages have no live region (only the server error has `role="alert"`).
- Switching to "Recessed" with an empty depth shows `invalidDepth` immediately, before the user typed anything.
- Fix: give hint/error ids and reference them from the input, show the depth error only after the field is touched or
  non-empty, and use `role="alert"` or `aria-live="polite"` on the inline errors. The radiogroup and the labels are fine.

### R-05 (low) Misleading copy for a vendor that cannot edit

`VendorModelPage.tsx:319` passes `editable={canPublish && status === 'ADMIN_REVIEW'}`; `AssetRecessControls.tsx:94`
then says "Only an admin can change the recess depth of this version" also for a read-only vendor role on an
ADMIN_REVIEW version, where an admin is not the reason. Fix: pass a reason (`readOnlyReason: 'status' | 'role'`) or
add a second string ("You do not have permission to edit models"). Both TR/EN strings are needed.

### R-06 (nit) Resolve and issue verdicts differ on an unreachable shape, comment overclaims

`recessMetadata.ts:90-92` says resolution "reaches the same verdicts" as `recessMetadataIssue`. A stored non-RECTANGLE shape
with raw `null`/`0` is `recess-shape` in `recessMetadataIssue` (line 96) but ordinary in `resolveRecessMetadata` (lines 137,
142-144); an invalid rule default is checked before the shape (line 143) so a round asset gets a failure instead of
ordinary. Unreachable today because the DB CHECK allows only NULL/RECTANGLE and rule defaults are CHECKed, so no
behaviour bug. Fix: soften the comment, or drive both from one internal function.

Related design note (not a defect, for 09a2 and the evye enable step): `recessMetadataIssue`, used by approve/make-current,
looks only at raw metadata. A RECTANGLE asset with raw `null` whose `boundsHeight <= defaultRecessDepth` passes promotion
but resolves to `recess-depth` (a placement failure, per spec "ineligible positive request"). That is the flip C3
described; the enable-step preflight must list such assets (min evye boundsHeight is already in the spec).

### R-07 (nit) Constants and types duplicated; document the masked field

- The 1.5 cap exists as `RECESS_MAX_DEPTH` in scene-engine (used by the API DTOs), again in `AssetRecessControls.tsx:6`, and as a
  literal in `AdminPlacementPage.tsx:176`; `RECESS_REASONS` in `product.response.ts:6` repeats the engine union. Web already
  depends on `@keyif/scene-engine`: import the constant (and export a `RECESS_PLACEMENT_REASONS` array from the engine) so the cap
  and reasons cannot drift between layers.
- `editor.api.ts`: add a one-line comment on `asset.recessDepth/recessShape` that they are null on a non-current fallback and
  that recess consumers must use `currentValidatedAsset` (deviation 3 caveat).

### R-08 (nit) Depth parsing is looser than the message

`AssetRecessControls.tsx:27` and `AdminPlacementPage.tsx:175` use `Number(text.replace(',', '.'))`, which accepts `0x1`, `1e-1`,
` 1_0`-style oddities that the placeholder text does not suggest. The server validates, so there is no safety issue; use
`/^\d+([.,]\d+)?$/` first. Also the fallback input displays `String(0.2)` ("0.2") while the TR hint talks about "1,5".
Third copy of the parse logic: extract `parseMetres` into the controls module and reuse it in the placement page.
Note for 09a2: keep the `recess` map in `catalogFor` and `ProductDims` fed by one mapper function so the two never diverge.

## Tests

Coverage quality is good for the engine and services: truth table, gate off/on, parity matrix (3 asset states x 2 defaults
across `catalogFor`, detail, `editorBatch`), bundle members, select propagation, no `placementRule` leak. Gaps:

- T-1: no parity row for an invalid positive current asset (e.g. raw 0.3 against height 0.3) across the three paths, and none for
  two current rows (R-03).
- T-2: the non-current "never read" spy is by construction for `catalogFor`/detail (the fixture `where` already removes the row);
  it only proves something for `editorBatch`. Fine, but the test title overstates it.
- T-3: the "cards" test sits under "gate off" but builds the world with `enabled: true`; cards are never gated, so the case is correct but
  mislabelled.
- T-4: web: no test for the 409 path (vendor `onError` invalidation, draft discarded, message shown), for `RECESS_INVALID`
  display (R-01), for decimal comma, or for the Reset button's disabled state. Accessibility (R-04) is untested.
- T-5: browser behaviour is jsdom only (declared in the validation doc); acceptable for an inert slice, but a screenshot or Playwright
  pass of the admin/vendor panel should be done before the enable step.

## Editor behaviour and inertness

- `apps/web/src/editor/editor.store.ts` and every editor component untouched; `editor.api.ts` gets optional additive fields only.
- With the gate off the three resolved fields are `0/false/null`; raw fields and `acceptsRecessed` ship but nothing reads them in 09a1.
- Gate on: `validateScene` input (`dims`) and output unchanged until 09a2 wires the `recess` map; asserted in the gate spec.
- UX on 409: vendor invalidates and re-reads (the user's draft is discarded and the stale-revision text is shown, which is acceptable
  but could be gentler); admin invalidates through `useCatalogMutation`. Error text goes through `toErrorText` with TR/EN codes
  `ASSET_REVISION_STALE`/`ASSET_NOT_EDITABLE`/`RECESS_INVALID`.

## Style

Consistent with surrounding code (Tailwind tokens, `AdminWrite`, `AdminCard`, `useCatalogMutation`, `toErrorText`). The new TR strings use a
straight apostrophe (`0'dan`) while neighbouring strings use `’` (`%50’den`); cosmetic. Long single-line `assembleRecess({...})` calls and select
objects in the services follow the existing style but are hard to read.

## Summary table

| ID | Severity | Where | Fix |
| --- | --- | --- | --- |
| R-01 | medium | AdminModelDetailPage.tsx:220, VendorModelPage.tsx:361 | surface `RECESS_INVALID`; alert for make-current failure |
| R-02 | low | AdminModelDetailPage.tsx:70 | `key={a.id}` on RecessCard |
| R-03 | low | designs.service.ts:243, products.service.ts:379 | `orderBy version desc`; add two-current parity case |
| R-04 | low | AssetRecessControls.tsx:105-121, AdminPlacementPage.tsx | aria-describedby, live errors, no error before input |
| R-05 | low | VendorModelPage.tsx:319, AssetRecessControls.tsx:94 | distinct read-only copy |
| R-06 | nit | recessMetadata.ts:90-92,143 | soften comment or unify; enable-step preflight note |
| R-07 | nit | AssetRecessControls.tsx:6, AdminPlacementPage.tsx:176, product.response.ts:6, editor.api.ts | import shared constants; comment masked field |
| R-08 | nit | AssetRecessControls.tsx:27, AdminPlacementPage.tsx:175 | stricter shared parser |
| T-1..T-5 | low | tests | see Tests |

Verdict: ACCEPT WITH FIXES. R-01 to R-05 should be fixed before the local commit; R-06 to R-08 and T-1..T-5 can follow with 09a2.
