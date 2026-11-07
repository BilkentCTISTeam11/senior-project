# AI-06 independent review (editor AI panel)

Reviewer: independent (did not write the code). Date 2026-10-29. Branch `feature/ai-assistant`, commits `5f31bd5` (part A, `apps/api`) and `bf8204c` (part B, `apps/web`). Read against `AI-06-editor-panel.md` (incl. "Owner decisions", "Implementation split", "Review disposition") and the must-fix list of `AI-06-spec-review.md` (M1-M7).

Checks run (no installs, no DB, no edits): `vitest run src/ai/propose` in `apps/api` (12 files, 153 tests pass); full `vitest run` in `apps/web` (103 files, 1083 pass, 1 skipped); `tsc --noEmit` on `apps/web` (`tsconfig.app.json`) and `apps/api` (clean); `vite build` to a scratch dir (ok, bundle inspected for module order). The Playwright mobile spec was not run (needs API + DB); nothing in this review is based on it.

## Verdict

- **Part A (`5f31bd5`, API): approve.** 0 must-fix. The alternatives endpoint is clean and the S1/S3 changes are additive and tested.
- **Part B (`bf8204c`, web): request changes.** 3 must-fix, 8 should-fix, 7 nits. The money paths are sound (no path can double-charge an unchanged body), M1-M7 of the spec review are honoured in the code, but three user-visible defects remain: a lock the user cannot leave, a paid proposal that cannot be fetched at allowance 0, and "Yeniden öner" returning the old proposal.

## Answers to the review priorities

1. **Money / allowance: sound, with one wrinkle (S1 below).**
   - A new `requestKey` is generated in exactly one place, `submit()` (`ai.store.ts` `const reuse = ... sameBody(...) ? s.request.requestKey : null`), plus `renew()` (VERSION_CONFLICT after our own save) and after `discard()`. `retrySame`, `fetchResume`, the scheduler and every unknown-outcome path reuse the key and the frozen body.
   - Unknown outcomes (`classifyAiError`): non-`ApiError` (network, abort, `JSON.parse` `SyntaxError` of an HTML 502), any 5xx, 408, `AI_ABORTED`, every 429 except `AI_DAILY_LIMIT`/`AI_USER_BUDGET_EXCEEDED`. All resend the same key.
   - The send budget is enforced in one place: `schedule()` takes `max(at, budgetFreeAt(now))`, and `send()` is only reached from that timer. `retrySame`, `fetchResume`, `pokeSchedule` and the `AI_BUSY` poll all go through `schedule()`, so no path exceeds 4 sends in a rolling 60 s. A superseded attempt is ignored by attempt id.
   - Double click on "Öner" is blocked synchronously (`phase === 'pending'` is set inside `start`).
   - Alternatives endpoint (`alternatives.service.ts`): constructor deps are `designs, candidates, products, prisma` only. No `AiClient`, lease, usage or entitlement service, and no write. Authorised by `designs.owned(userId, id)` plus `aiProposalReceipt.findUnique({userId_requestKey})` (the key is per user) plus `snapshot.designId === :id`. A second user's key or another design is 404 before any catalogue query. Works at allowance 0. Throttle 20/min per user on its own handler counter (but skipped outside production, like propose).
2. **Editor integrity:** lock and merge are mostly right; see M1 for the one stuck-lock path. Details under "What I verified".
3. **Circular import `editor.store.ts` <-> `ai/mergeProposal.ts`: safe.** See the section below. Minimal hygiene fix suggested, not required.
4. **Resume entry:** user-scoped, 24 h TTL, design-scoped, purged on web logout and revoked session. Not purging on `auth.store.clear()` from a failed refresh is safe for correctness. See S6 for the residual privacy point.
5. **Preview:** editing, selection, share-image and the menu share entry are disabled; the preview has its own validation (`aiPreviewValidation`). OK, with nit N4.
6. **Phone:** modeless sheet and keyboard inset are implemented. Two problems: landscape (S7), and the panel-stuck states (S2).
7. **i18n: complete.** See the section below.

## Must-fix

### M1. The review "loading" and "error" states have no way out, so the editor lock can become permanent
- `apps/web/src/editor/sheets/AiReview.tsx:262-281` (`AiReview`) and `ai.store.ts` `loadProducts`/`initReview`.
- `AiReview` returns early while `productsStatus` is `idle`/`loading` (a spinner only) and when it is `error` or `review === null` (an alert and a "Tekrar dene" button only). "Vazgeç" and "Yeniden öner" live in `ReviewBody`, which is not rendered in these states. At that moment `aiPhase === 'review'` is already set (`onSuccess` calls `setAiPhase('review')` before `loadProducts`), so every editing action, undo/redo and every sheet except `ai`/`cost` is locked.
- Failure scenario: the batch request `fetchProductsBatch` fails deterministically (a product of the proposal was deleted and the batch answers 4xx, or `buildReview` throws inside the `try`, which is also caught as `productsStatus: 'error'`). The only control is "Tekrar dene", which fails the same way. Closing the sheet leaves the status pill, which only reopens the same panel. The user cannot edit, undo or discard until they reload the page (the resume entry then brings the same state back). A hanging `fetchProductsBatch` (no timeout) gives the same result with a spinner.
- Fix: render "Vazgeç" (calls `discard`) and "Sonra getir"/close (calls `backToForm`, which unlocks and keeps the resume entry) in the loading and error branches too; give `fetchProductsBatch` in `loadProducts` a timeout (for example 20 s -> `productsStatus: 'error'`). Add a test: `fetchProductsBatch` rejects, assert a discard control exists and `aiPhase` returns to `idle` after it.

### M2. At allowance 0 the form is replaced by the upsell, so the resume banner (the free replay of a paid proposal) is unreachable
- `apps/web/src/editor/sheets/AiForm.tsx:56`: `if (!allowance.enabled || allowance.exhausted) return <AiUpsell .../>;` comes before the `showResume` block.
- Scenario: the user spends their last proposal; the response is lost (suspended WebView, reload, tab killed). `AiRuntime` reads the entry, but on the next open `allowance.exhausted` is true, so the panel shows "hakkın bitti" and no "Getir" button. The server replays "even when the allowance is gone" (`propose.service.ts` "Replay first" comment), so the proposal exists and is paid, and the UI cannot reach it. The same happens after "Sonra getir" when the last proposal was in flight. This is the exact case the resume design exists for.
- Fix: render the resume alert above the upsell (`showResume` must not depend on the allowance); for `enabled === false` plans only, keep the upsell alone (no receipt can exist). Add a test with `aiAllowanceRemaining: 0` and a stored entry.

### M3. "Yeniden öner" re-sends the same key, so it only ever replays the same proposal
- `ai.store.ts` `backToForm` does not clear `request`; `submit()` then finds `sameBody(request.body, draft)` (same brief, band, mode, scene and version) and reuses `request.requestKey`. The server replays the stored proposal (`replayOf` before everything), so the user gets the identical result, no new proposal, no allowance charge.
- This contradicts owner decision O5 ("Yeniden öner ... costs 1 allowance") and the confirm text `editor.ai.confirm.again` ("Yeni bir öneri 1 hak harcar"). The user is told one thing and gets another; the only way to get a different proposal is to edit the brief or the band. Not a money loss, but a primary action of the review that does not do what it says.
- Fix: the "again" path (confirm button in `AiReview.tsx:~436`) must start a new request on purpose: a store action `again()` that sets `request: null` (new key at the next submit) and keeps the old resume entry until the new body is written. Add a store test "again with an unchanged form uses a new key". Keep the same-key behaviour for `later`, `retrySame`, `fetchResume`.

## Should-fix

### S1. A changed body submitted while an earlier request is unresolved overwrites its resume entry and can charge twice
- `ai.store.ts` `start` -> `writeResume` writes under one key per design. After an unknown-outcome error or "Sonra getir", the entry of K1 is kept and the form shows the "Yarım kalan bir öneri var" banner. If the user ignores it, edits the brief and presses "Öner", K2 is sent and K1's entry is overwritten. K1 may still be running on the server (the lease makes K2 wait with `AI_BUSY`, then K2 runs) or already stored: two proposals are charged and the first is unreachable.
- This follows the spec's key rule (a changed body is a new request), so it is not a deviation, but it is the one realistic double-charge path left.
- Fix: when `resume !== null` and the draft body differs, ask first ("Önceki öneri hâlâ getirilebilir. Yine de yenisini iste?" with "Önce getir" as the default action); or store entries per `requestKey` and show the oldest first.

### S2. Error view has no way back for `upsell`, `plans`, `renew` and `reload`
- `apps/web/src/editor/sheets/AiError.tsx`: the back-to-form button renders only for `edit`, `none` and `setBudget`.
- Scenario: `QUOTA_EXCEEDED` with `action: 'design.place'` (item quota of the plan) -> `plans`: the only button opens the plans page. The panel stays in `phase: 'error'`; the user removes items, reopens the AI panel and still sees the same error, with no button to return to the form. The lock is not involved (the editor is unlocked), but the panel is stuck until reload. Same for `upsell` (after the user upgrades in another tab).
- Fix: always show the back button except for `reload`.

### S3. The contract fixture is hand-built, and the "merge-all" test compares against it in a way that hides the real divergence
- `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json`; test `mergeProposal.test.ts` "merging everything onto the request scene equals the server scene" does `expect(merged).toEqual(proposal.scene)`.
- The test does compare against `proposal.scene` (good), but the fixture's `response.scene.walls` is `[user wall 3, accent wall 1]`. The real server (`compose.ts:32`) sets `scene.walls = []` whenever a default-wall pick exists and then adds only the accent entries, so a real `proposal.scene.walls` would be `[accent wall 1]`. The fixture was shaped so that the merge (which keeps the user's walls) equals it exactly; the spec's own statement "equals `proposal.scene` except `walls`" is therefore never exercised, and the fixture would not catch a server-side change.
- The API-side spec that parses this fixture with `ProposalResponseSchema` (spec "Contract fixture", integration step) is not in part A; neither side checks that the fixture is something the server could emit.
- Fix: set `response.scene.walls` to what `composeFinishes` really returns for that request (accent only), assert `{...merged, walls: proposal.scene.walls}` equals `proposal.scene` except for walls, and add `apps/api/src/ai/propose/contract-fixture.spec.ts` reading the web fixture (precedent `vocabulary.spec.ts`). Better: generate `response` once from the API `pipeline.spec` world instead of by hand.

### S4. `VERSION_CONFLICT` -> "renew" deletes the entry of a request that may still be running
- `showError`: `VERSION_CONFLICT` is `definitive` with action `renew`, so `keepEntry` is false and the entry is deleted; the next submit uses a new key. If K1 was still running when the conflict came back (conflicts are answered before the lease, so K1's lease can be held), K1 finishes, is charged and is unreachable, and K2 charges again.
- Fix: do not delete the entry on `renew`; the K2 write replaces it anyway. Combine with S1's confirm.

### S5. Logout or user switch does not reset `ai.store`
- `useLogout` and `endSessionIfRevoked` purge storage but not the in-memory store. A pending request keeps its timer: after A logs out and B logs in within the retry window, the scheduled resend goes out with B's token (404 for B, harmless but a stray call), and A's brief, scene and proposal stay in memory until a design switch.
- Fix: call `useAiStore.getState().reset()` (and `useEditorStore` reset if you have one) next to `purgeAllResume()`.

### S6. Entries of an expired session stay in `localStorage` (answer to priority 4)
- Not purging on `auth.store.clear()` is safe for correctness: the key contains the user id, `readResume` checks `entry.userId === userId`, the TTL is 24 h, and a failed refresh keeps the entry useful for the same user logging in again. Logout and the revoked-session path do purge.
- Residual: after a refresh failure or on the mobile app (whose logout does not clear WebView storage) the brief and the full scene of user A remain readable on the device for up to 24 h. Cheap hardening: in `AiRuntime`'s mount effect delete every `RESUME_PREFIX` entry whose user id is not the current principal.

### S7. Landscape phones are not usable
- `Sheet.tsx`: `md:` rules apply from 768 px width, so a phone in landscape (iPhone 844 x 390) gets the floating 420 px panel with `md:max-h-[calc(100vh-200px)]` = about 190 px of height for the review. A narrower phone (< 768) in landscape gets `max-h-[46%]` of about 360 px = 165 px, with a header of about 56 px. The review list and its sticky footer do not fit.
- Fix: a `(max-height: 480px)` rule that makes the AI sheet full height (or a side panel at 40 % width with full height), and keep the modeless behaviour. Not tested because the Playwright spec was not run; please add a landscape case.

### S8. Review has no timeout and the first send has no cancel
- Pending shows "Sonra getir" only from the second send (`attempts >= 2`). The first send can last 90 s (client timeout) with a locked editor and no exit. Spec S5 accepts this; flagging because with the M1 hang the user has no escape at all. Consider showing "Sonra getir" after about 20 s.

## Nits

- N1. `AI_LOCK_EXEMPT` contains `commit`, which is the only mutation entry. It is reachable only from locked actions today (verified: no component calls `commit`; the `commit` names in `PlacedItemMesh`/`StyleSheets`/`CapturedObjectToolbar` are local functions). A later component that calls the store `commit` directly would bypass the lock silently. `applyAiProposal` could use an internal unguarded helper instead, which makes the exempt set `{markSaved, addProducts, setHoveredItem}`.
- N2. `setName` is locked, so typing in the design-name field during pending/review does nothing and the controlled input snaps back. Allow it or disable the field.
- N3. A moved-item row shows `product.price` as its subtotal (`aiReview.ts` `unitPrice: product?.price`) although moving costs nothing; the group subtotal is overstated. The totals bar is correct (it uses `costOf`).
- N4. `SpacingLines` (`MeasurementOverlay.tsx:183`) and `CameraRig` read `s.scene`/`s.validation`, so with spacing on and a hovered preview item the lines come from the real scene (none for new items, stale for moved ones). Hide the overlay while `aiPreview !== null`.
- N5. Alternatives ranking lowercases with `toLowerCase()` (`norm` in `alternatives.service.ts`): `İ`/`I` differ in Turkish; harmless today because both sides use the same function.
- N6. Rollback note (already in the spec review, nit 4): after S1 receipts exist, rolling the API back to a build with the old `.strict()` slot schema makes replay of those receipts fail. Put it in the deploy notes.
- N7. `swapped` link uses `min-h-8` (32 px), `AiReview.tsx` line ~176; the rest meet 44 px.

## What I verified (no finding)

### Part A (`5f31bd5`)
- Route: `POST designs/:id/ai/alternatives`, 200, `@CustomerOnly` (controller), `AiErrorFilter`, `AiUserThrottlerGuard` with its own 20/min counter (`THROTTLER:LIMITdefault` test); propose keeps 5/min.
- DTOs: `AlternativesDto` bounds (key charset, slot id, `exclude` <= 40 UUIDs, `maxUnitPrice` > 0, `limit` 1..4) and nested `AppliedDto` under `forbidNonWhitelisted` are tested with the real pipe options.
- Slot rules: pinned `p\d+` -> `SLOT_PINNED` before any query; unknown/empty/legacy no-target/vanished opening -> `VALIDATION_FAILED` with a `rule`, no catalogue call. Surface slots use `kind: 'SURFACE'` + `surfaceTarget`, opening slots use `openingId`/`openingKind`, object slots use the first item's anchor. Style/colour/material stay empty (ranking only), price window `0.5x..1.5x`, `maxUnitPrice` overrides the top. Tags read with `aiCandidateTagsByIds` (not `pinnedFor`): spec M6 honoured.
- Accept: `applied` is optional and nested; the first call wins (receipt id as event id, P2002 = success); absent `applied` keeps today's metadata.
- Receipts: `target` is optional in the response schema; an old receipt without it replays (tested).

### Part B
- **M1 (lock predicate):** `commit`, `markSaved`, `addProducts`, `setHoveredItem` are exempt, `applyAiProposal` is in `AI_ACTIONS` and returns a typed refusal when guarded. Tests assert one `past` entry and one `undo` restoring the scene exactly.
- **M2 (design switch):** `load()` resets `aiPhase`/`aiPreview`; `wire()` subscribes to `designId` changes and calls `reset()`, which aborts the fetch, clears timers, bumps the attempt id and unlocks. Late response for another design: ignored by attempt id (and by the `designId` check in `onSuccess`). Unmount without a design change keeps state in the singleton stores; the status pill brings the panel back, so it is not stuck (the only stuck path is M1).
- **M3 (retries):** see priority 1. Tests cover the 4-per-60-s window, `AI_BUSY` 15 s / 120 s, superseded attempts, timeout as unknown, definitive 4xx clears the entry.
- **M4 (pins):** no pin picker; `pins` are filled only by `placePicked`, at most 12, and `submitBlockers` skips consent/NO_ITEMS for pinned requests.
- **M5 (PICK_ONLY "Ekle"):** picked rows are informational in review; `AiApplied` offers "Ekle" through `addItem` after the lock is released.
- **M6:** see Part A.
- **M7 (merge vs save rules), by reading `mergeProposal.ts`:**
  - Finishes are copied verbatim from `proposal.scene`; a swap goes through `productSurfaceRef` (key kept, no `variantId` key) and, for openings, `withoutVariant`. `variantId: null` is never written to a `MaterialRef` or `OpeningFinish`; tests assert `'variantId' in x === false` and `SceneDocumentSchema.safeParse(merged)`.
  - Ceiling keeps `proposed.ceiling.key` (so `ceiling/white` is not lost).
  - Accent walls are upserted by `wallIndex` into the current `walls[]`; the proposal's cleared `walls` is not copied (consequence in S3).
  - Baseboard honours `skipBaseboard`; light preset honours `skipLightPreset`; `fixtureItemId` is the proposal's value only for a kept new AI item, otherwise the current one if it still exists, otherwise null; `lighting.fixtures` entries of vanished items are filtered.
  - New curtain rails survive only while a kept curtain hangs on them (`railCarrying`, the same predicate as `hangCurtains`), existing rails are untouched, then `hangCurtains` runs.
  - Moved items: kept = proposal pose with `origin: 'AI'`, reverted = untouched current item; reverting a host reverts its moved guests and drops new AI guests (fixpoint). Without `allowMove` such ids are ignored.
  - `merged` returns `current` by identity when nothing differs.
- **One undo step:** `applyAiProposal` runs `set({aiPhase:'idle', ...})` then exactly one `commit(() => merged)`; the state subscription that fires during that commit recomputes the preview against the new scene and ends with `previewScene = null` (benign).
- **Preview:** `Viewport`/`FloorPlanView` read `aiPreview ?? scene` and `aiPreviewValidation ?? validation`; `editable` is false while locked; plan items are not selectable; the menu share entry and the share-image button are disabled while `aiPreview !== null`. `captureImage` has no other caller. Preview validation is debounced on touch devices and "Uygula" is disabled until it exists; `applyAiProposal` validates again.
- **Auth purge:** `useLogout.onSettled` and `endSessionIfRevoked` call `purgeAllResume()` before `clear()`.

## Circular import `editor.store.ts` <-> `ai/mergeProposal.ts` (priority 3)

- `editor.store.ts` imports `mergeAiProposal`, `AiMergeError`, `newBlockIssues` from `mergeProposal.ts`; `mergeProposal.ts` imports `computeReplacement`, `hangCurtains`, `railCarrying` from `editor.store.ts`.
- Safe, for two reasons: (a) neither module uses an import of the other at module top level (only inside function bodies: `applyAiProposal`, `mergeAiProposal`); (b) the cross-imports are function declarations (hoisted) except `class AiMergeError`, which the store touches only inside `applyAiProposal` (`error instanceof AiMergeError`), after both modules have evaluated.
- Checked in the production bundle (`vite build`, scratch dir): `AiMergeError` is emitted as `var WD = class extends Error` at byte 1,184,223, before the store state init (`aiPhase: 'idle'`) at 1,210,594, and `computeReplacement` is a hoisted function. The WebView loads the same bundle. Either evaluation order is safe because of (a).
- Hygiene fix (optional, small): move `AiMergeError` and `newBlockIssues`/`newWarningIssues` to a leaf (`ai/mergeErrors.ts` or into `ai.types.ts`) and move `computeReplacement`, `hangCurtains`, `railCarrying` to a leaf (`placementCore.ts`, they need `wallsOf` and a few engine imports only). That removes the cycle and any dependence on evaluation order; it is a pure move.

## i18n completeness (priority 7)

- `tr.json` and `en.json` both have 188 `editor.ai.*` keys; the key sets are identical, interpolation variable sets are identical for every key, no Turkish diacritics in the English values, and no English value equals its Turkish value except the neutral counter `{{count}} / {{max}}`.
- Every literal `editor.ai.*` key used in non-test code (99) exists in both files.
- Dynamic keys, checked against the value sets in the code: `progress.{read,pick,place,slow,long,retry,busy,elapsed,closePanel}`, `reason.*` (6 non-OTHER reasons), `proposalFailed.*` (13 incl. `generic`), `quota.{ai_propose,design_place}`, `groups.*` (14), `mode.*` + `*Hint`, `examples.0-2`, `lightPreset.*`, `unplaced.*` (all `UNPLACED_CODES` that matter plus `generic`; other codes fall back through `defaultValue`), `errors.*` (all 27 codes in `ERROR_CODES`). Codes outside the list (`ERROR`, `UNAUTHORIZED`, `FORBIDDEN`) fall back to `apiErrors.*`/`common.error` through `toErrorText`; acceptable.

## Tests: what they do not cover

The store, merge and sheet tests are real (they drive the stores and the real merge, not mocks of themselves) and cover the money rules well. Missing, each tied to a finding above: products batch failure / no exit (M1), resume entry with allowance 0 (M2), "again" with an unchanged form (M3), submit with a changed body while a resume entry exists (S1), logout with a pending request (S5), landscape layout (S7).

## One-line verdict

Part A: approve. Part B: request changes (3 must-fix: M1 permanent lock on a failed product batch, M2 resume unreachable at allowance 0, M3 "Yeniden öner" replays the old proposal).

## Fixes applied (2026-10-29)

Scope: `apps/web/**` plus, for S3 only, `apps/api/src/ai/propose/contract-fixture.spec.ts` and `__fixtures__/contract-fixture.ts` (kept under `__fixtures__` so `tsconfig.build.json` excludes it from the production build). Not committed.

| Finding | Fix |
|---|---|
| M1 | `AiReview` loading and error branches render `ReviewExit`: "Vazgeç" (`discard`), "Sonra getir" (`backToForm`, unlocks, keeps the resume entry) and, on error, "Tekrar dene" for the batch. `loadProducts` races `fetchProductsBatch` against `PRODUCTS_TIMEOUT_MS` (20 s) and ends in `productsStatus: 'error'`; a missing room or scene also ends in `error` instead of an endless spinner. Tests: store (failing and hanging batch, both exits return `aiPhase` to `idle`) and sheet. |
| M2 | `AiForm` shows the resume alert ("Getir" and "Yoksay") above the upsell when the allowance is 0; a plan without AI still shows the upsell alone. Test: allowance 0 plus a stored entry, "Getir" replays with the stored key. |
| M3 | New store action `again()` (`backToForm` plus `request: null`): the next submit gets a new `requestKey` (charged, as O5 and the confirm text say). Resume, `retrySame`, the unknown-outcome resend and `later` keep the key. Tests: store (new key with an unchanged form, network resend keeps that new key) and sheet (confirm dialog, then a different key on the wire). |
| S1 | `submit` refuses a body with a new key while a stored entry of this user and design is unresolved (`entry.requestKey` is neither the key about to be sent nor `resolvedKey`, the key whose proposal reached the review in this session). It sets `resumeBlocked`; the form says "fetch or dismiss first" and the alert gets "Yoksay" (`discardResume`). An unchanged body (same key) is still allowed, and `again` after a seen proposal may replace its entry. Tests: store and sheet. |
| S2 | `AiError` shows the back button for every action except `reload`; `reload` gets a "Paneli kapat" button (new optional `onClose`). Tests for plans, upsell, renew, retry and reload. |
| S3 | `contract-fixture.spec.ts` runs the real pipeline (A1 to A6, solver, compose, budget, validation) over the in-memory `World` with `FakeAi`, wraps it like `ProposeService.finalize`, and asserts the committed `proposal.full-room.json` equals it (no rewrite unless `UPDATE_AI_CONTRACT_FIXTURE=1`; the command is in the helper's header). Also asserts the server schema accepts it with and without `slots[].target` and that every layer is present. The web fixture is regenerated from it (room, products, request, response, `responseWithoutTarget`). The merge-all contract test now asserts `merged` equals `proposal.scene` except `walls`, that the server's `walls` are exactly the accent wall (it clears them when it paints the default wall) and that the merged walls are the user's walls plus that accent wall. The real fixture needed NO change to `mergeProposal.ts`: every other field, including curtain rails, lighting and opening style/colour, was already equal. The other web tests, which used hand-made ids, now look ids up by category through `aiTestKit` (`slotIdOf`, `itemIdOf`, `chosenProductOf`, `otherProductOf`, `unitPriceOf`). The Playwright spec was adapted the same way (not run). |
| S4 | `VERSION_CONFLICT` (action `renew`) keeps the entry; `renew` is the explicit supersede (skips the unresolved check), and the new write replaces the entry. Test: back out of a renew error and the entry is still fetchable; renew replaces it. |
| S5 | `ai.store` subscribes to the auth store: when the principal id changes (logout, revoked session, another user) it calls `reset()` (aborts, clears timers, unlocks, clears memory). Storage entries stay (user-scoped). Test: sign out during a pending retry, no further sends. |
| S6 | `purgeForeignResume(userId)` in `aiResume.ts`, called from `AiRuntime` whenever a principal is known: removes entries of other users. It does nothing while the principal is null, so the stale-token rehydrate case (`onRehydrateStorage` clears an expired token; the same user's entry must survive until the session is refreshed) is intact. Test covers null and a known user. |
| S7 | `Sheet` detects a short viewport (`(max-height: 480px)`) and renders a full-height side panel (`top-2 bottom-2 right-2`, width `min(420px, 55%)`, no dim layer) instead of the bottom sheet or the 190 px floating panel. Unit test on the layout; not seen on a device. |
| S8 | `AiPending` shows "Sonra getir" from the first send. Test updated; a new test covers first-send "Sonra getir" then the resume alert. |

Nits done with the fixes: N2 (`setName` is lock-exempt; the name is not part of the scene a proposal was made for), N3 (a moved row's subtotal is 0), N4 (`SpacingLines` hidden while `aiPreview !== null`), N7 (`min-h-11` on the swapped link). Not done: N1 (internal commit helper), N5, N6 (deploy note).

New i18n keys (tr and en): `editor.ai.resume.discard`, `editor.ai.resume.blocked`.

Checks: web `tsc -b --noEmit` plus e2e typecheck clean; full web vitest 103 files, 1105 tests pass, 1 skipped; `eslint apps/web/src apps/api/src/ai --max-warnings 0` clean; web `vite build` ok; API `tsc --noEmit` clean; `vitest run src/ai` in `apps/api` 28 files, 434 tests pass (3 are the new contract-fixture spec). The Playwright spec was adapted but not run (needs API and DB).
