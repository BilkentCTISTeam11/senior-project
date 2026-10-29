# AI-06 spec review (editor AI panel)

Read-only architecture review of `docs/tasks/ai/AI-06-editor-panel.md` (commit `f63aa07`, worktree `keyif-ai`, branch `feature/ai-assistant`), 2026-10-29. Every claim was checked against the code in this worktree. The owner decisions O1–O7 at the end of the spec are final; findings that touch them only reconcile the body of the spec with them.

## Verdict

**Approve with fixes: 7 must-fix, 17 should-fix, 13 nits.** The architecture holds up: one `commit`, a pure delta merge shared by preview and apply, replay by the exact body, alternatives that use code only, and no `useMutation` for propose. Most line references are correct. The must-fix items are concrete bugs the implementer would write if they followed the spec literally:

- The lock as specified blocks the apply itself, saves and product loading.
- The AI state survives a design switch.
- The retry and polling schedule hits the propose throttle, and the error handling can switch to a new key, which risks a double charge.
- The body still uses pins, which O4 removes.
- The PICK_ONLY "Ekle" button is dead under the lock.
- The S2 tag lookup fails for every finish slot.
- The finish merge can write a `variantId` that `PUT` refuses.

## Must-fix

### M1. The lock predicate blocks `commit`, `markSaved` and `addProducts`, so apply is a no-op and saves leave the version stale
- **Spec:** §2 "Editing lock"; §5 store action steps 4–5; §3 "Data".
- **Code:** `apps/web/src/editor/editor.store.ts:2926-2929`. The loop wraps **every** function in `state` that is not in `VIEWER_ACTIONS` (`:1184`), and that includes `commit` (`:1750`), `markSaved` (`:2710`), `addProducts` (`:1441`), `setHoveredItem` (`:1575`) and `redo`.
- **Why:**
  - With the predicate changed to `readOnly || aiPhase !== 'idle'`, `applyAiProposal` reaches its own step 4 `get().commit(() => merged)` while `aiPhase === 'review'`. The guarded `commit` returns `undefined` and nothing is applied. Step 5 then sets `aiPhase: 'idle'` and the action reports `{ok: true}`.
  - `markSaved` becomes a no-op while locked:
    - A save during review, which D4 allows, writes version N+1 on the server, but the editor keeps N. The next save fails with `VERSION_CONFLICT`.
    - The same happens to a save that was already in flight when the user tapped "Öner" (`EditorPage.tsx:72-78`). `doSave` only checks `save.isPending` at its start.
  - `addProducts` (§3 "Data", the review product batch, and the swap products) is a no-op while locked. The preview therefore renders items whose products are unknown, and the store action refuses with `productsMissing`.
- **Spec change:** Replace the "Editing lock" predicate sentence with:
  > The `readOnly` guard is unchanged. A second guard, `aiLocked = () => get().aiPhase !== 'idle'`, wraps every action that is not in `VIEWER_ACTIONS ∪ AI_ACTIONS ∪ AI_LOCK_EXEMPT`, where `AI_LOCK_EXEMPT = {'markSaved', 'addProducts', 'setHoveredItem', 'commit'}`. `commit` is exempt because every user-facing mutation is itself locked; it stays guarded by `readOnly`.

  In §5, swap steps 4 and 5:
  > 4. `set({ aiPhase: 'idle', aiPreview: null, selectedId: null })`; 5. **one** `get().commit(() => merged)` (synchronous, no interleaving).

  Add to §11 store test 7:
  > while locked, `markSaved(v)` updates `version`, `addProducts` adds, and `applyAiProposal` produces exactly one `past` entry; a save resolving during `pending` updates `version`.

### M2. AI state is global and survives a design switch, so the lock can persist on another design
- **Spec:** §2 "Editing lock", D2, §9.
- **Code:**
  - `useEditorStore` is a module singleton.
  - `load` (`editor.store.ts:1376-1438`) resets selection and history but would not reset the new `aiPhase`/`aiPreview`.
  - `EditorPage.tsx:33,41-65` reloads only when `designId` differs.
- **Why:** Start a request, navigate to My Rooms (SPA, no reload), then open another design. `load()` installs the new design while `aiPhase === 'pending'` remains, so the new editor is inert. When the response arrives, `ai.store` moves to `review` with a proposal for the first design. `applyAiProposal` refuses on `designId`, but the lock, the preview (`aiPreview ?? scene` renders design A's merge over design B's room) and the status pill are wrong until the user taps "Vazgeç".
- **Spec change:** Add to §2:
  > `load()` resets `aiPhase: 'idle'` and `aiPreview: null`. `ai.store` is keyed by `designId`: its state and in-flight request belong to `request.designId`. When the editor's `designId` changes, the panel state is dropped (the in-flight fetch is aborted; the resume entry is kept, so the result can be fetched for free later). A response whose `designId` differs from the editor's is only written to the resume entry, never to `review`.

  Add tests:
  > `load` of another design while pending → editor unlocked, no preview. A late response for design A while design B is open → no review state.

### M3. The retry/poll schedule exceeds the 5-per-minute propose throttle, and several "definitive" answers switch to a new key, which can charge twice
- **Spec:** §2 "Retry rules" 2 and 4; §7 retry column (`RATE_LIMITED`/`AI_RATE_LIMITED` "N after wait", `AI_INTERNAL` "N", `AI_ABORTED` "N").
- **Code:**
  - `propose.controller.ts:23-24`: `AiUserThrottlerGuard` plus `@Throttle({limit: 5, ttl: 60_000})`, per user, counted **before** the service, so replays count too. `ai-throttle.guard.ts:1-19` adds that throttling is skipped outside production, so no dev or CI test will see this.
  - `api/client.ts:107-118`: an empty or HTML body from Caddy or Cloudflare (`infra/Caddyfile.tunnel`; a 502 while the API restarts, or a Cloudflare 524) becomes either a `JSON.parse` `SyntaxError` or `ApiError{code:'ERROR'}`.
- **Why:**
  - Attempt 1, two automatic retries, then `AI_BUSY` polling every 8 s for 8 polls is up to 11 sends in about 2 minutes. The 6th send in a minute gets `429 RATE_LIMITED`, which the table marks as "N": a new key on the next click. Meanwhile the original request is still running (it holds the lease) and finalizes and charges. A new key then runs and charges a second proposal.
  - `ERROR`/5xx with no AI code, `AI_INTERNAL` (500) and `AI_ABORTED` are also "N". `AI_INTERNAL` can be raised after `consumeAiProposal` (for example if `forUser` fails at `propose.service.ts:162`).
  - Resending the same key with an identical body is never worse than a new key. The server replays when a receipt exists and runs fresh when none does (`propose.service.ts:81,119`). The only cost of the same key is that the user cannot change inputs, and changing inputs already means a new body.
- **Spec change:** Replace "Retry rules" 1–4 and the table's Retry column with:
  > **Key rule:** a new `requestKey` is generated only when the body changes (the user edits brief, band, mode or consent, or the scene changed and the user asks again). Every retry of an unchanged body — automatic or "Tekrar dene" — reuses the key.
  >
  > **Send budget:** at most 4 sends per rolling 60 s per design (below the 5/min route throttle), scheduled at 0 s, then +5 s, +20 s, +40 s for unknown outcomes; `AI_BUSY` after the first send means "our own request is running": wait 15 s between sends within the same budget, for at most 120 s, then show "Tekrar dene" (same key) and "Sonra getir" (see S5).
  >
  > **Unknown outcome (same key, scheduled resend):** network error, timeout, non-JSON body, any 5xx (including `ERROR`, `AI_INTERNAL`, gateway 502/503/504/524), `429` of any code, `AI_ABORTED`.
  >
  > **Definitive (no resend, resume entry deleted):** a 4xx with a known AI-04 code other than 429/408 (`VALIDATION_FAILED`, `NOTHING_TO_PLACE`, `SCENE_*`, `PAYLOAD_TOO_LARGE`, `FEATURE_NOT_IN_PLAN`, `QUOTA_EXCEEDED`, `NOT_FOUND`, `VERSION_CONFLICT`, `AI_IDEMPOTENCY_CONFLICT`, `AI_PROPOSAL_FAILED` 422, `AI_REFUSAL`, `AI_INPUT_TOO_LARGE`, `AI_DAILY_LIMIT`, `AI_USER_BUDGET_EXCEEDED`). `AI_PROPOSAL_FAILED` with status 502/504 (`RETRIES_EXHAUSTED`, `COST_CAP`, `SAVE_RULES`, `WALL_TIME`), `AI_OUTPUT_FAILED`, `AI_TIMEOUT`, `AI_UNAVAILABLE`, `AI_BUDGET_EXCEEDED` are definitive for display but "Tekrar dene" still reuses the key.

  Add a unit test:
  > the scheduler never issues more than 4 sends in any 60 s window, and no error path generates a new key for an unchanged body.

### M4. The spec body contradicts O4: pins and the catalogue pin mode are still specified, and "Hepsini yerleştirt" depends on them
- **Spec:** §1 "Mode extras" (PLACE_ONLY pin list, `CatalogSheet mode='pin'`, "Öner disabled until … a pin"); §2 body `pinnedProductIds`; §3 "PICK_ONLY rows" ("Hepsini yerleştirt" pre-fills pins); §10 (`CatalogSheet.tsx` edited); §11 tests; Plan correction 10; O4 vs O5.
- **Code:** `propose.service.ts:97-102`. In PLACE_ONLY the server adds exactly the pinned products. Without pins it can only move existing items (`allowMoveManual && working.items.length > 0`).
- **Why:** O4 says there is no catalogue pin mode in v1. "Hepsini yerleştirt" (approved in O5) cannot work without pins, because the picked products are not in the scene.
- **Spec change:** Delete the pin list, the "Ürün seç" button, `CatalogSheet mode='pin'` and its edit in §10 and tests, and Plan correction 10. Replace the PLACE_ONLY gating with:
  > "Öner" is enabled only when `moveConsent` is confirmed and `1 <= scene.items.length <= 64` (else inline text: "Odanda düzenlenecek ürün yok" / "En fazla 64 ürün yeniden düzenlenebilir").

  Keep `pinnedProductIds` **only** as an internal field filled by "Hepsini yerleştirt" (no picker UI). It is consistent with O4, which removes the catalogue mode, not the API field. Fill it with the PICKED OBJECT product ids, at most 12 (if more: "İlk 12 ürün yerleştirilecek"), and `allowMoveManual` off unless the user also confirms consent.

  Also flag to the owner, one line: "Hepsini yerleştirt uses API pins internally; no catalogue pin picker (O4)".

### M5. PICK_ONLY "Ekle" calls `addItem` during review, which the lock turns into a no-op
- **Spec:** §3 "PICK_ONLY rows".
- **Code:** `addItem` (`editor.store.ts:1777`) is a guarded action. Under the review lock (§2) it returns the fallback `''`.
- **Why:** The button silently does nothing. Unlocking for it would also break the D3 premise (no edits during review).
- **Spec change:** Replace with:
  > PICKED object rows are informational during review. After "Uygula" (surfaces/openings applied) the `applied` state lists the picked products with "Ekle" (`addItem`, `origin: 'MANUAL'`) and "Hepsini yerleştirt". If the user discards instead, the rows are gone with the proposal.

  Add a component test:
  > "Ekle" adds an item in the `applied` state.

### M6. S2 reads the current product's tags through `pinnedFor`, which refuses every finish product
- **Spec:** §8 S2 ("read once through `pinnedFor([currentId])`"); §4 Flow (FINISH slots are swappable).
- **Code:** `apps/api/src/ai/candidate-query.service.ts:143-163`. `pinnedFor` returns `{reject: 'UNSUPPORTED_KIND'}` for `kind !== 'OBJECT'` or `opening !== null`, and `NO_FIT`/`NOT_AVAILABLE` for others, without tags.
- **Why:** Floor, wall, ceiling, door and window swaps (the most common "başka öner") would rank without the current product's tags, or the implementation would throw.
- **Spec change:** Replace with:
  > reads the current product's tags with `products.aiCandidateTagsByIds([currentId])` (the same row `pinnedFor` uses at `:147`), independent of kind or availability.

  Add an S2 test:
  > a FLOOR slot and a DOOR slot return ranked alternatives.

### M7. The finish merge can write values the save rejects (`variantId: null`, a stale opening `variantId`, a lost `key`)
- **Spec:** §5 merge step 4; §4 ("`selection.swaps[slotId] = {productId, variantId: null}`").
- **Code:**
  - `packages/scene-schema/src/index.ts:256-261`: `MaterialRef.variantId` is `z.string().uuid().optional()`.
  - `index.ts:368-375`: `OpeningFinish.variantId` is the same; `null` fails `SceneDocumentSchema`, so `PUT` answers `SCENE_INVALID`.
  - `designs.service.ts:287-310` refuses an opening `variantId` that is not a variant of the new product (`OPENING_PRODUCT_INVALID`).
  - `compose.ts:287-288` drops the old `variantId`; `:290-294` keeps `key` (ceiling default `ceiling/white`).
- **Why:** "FLOOR sets floor", "an opening upserts … keeping the current style and color" and "a swap replaces productId/variantId" can be implemented in three wrong ways, and all three fail at save time while the client validator, which does not run the zod schema or the product rules, passes them.
- **Spec change:** Replace step 4 with:
  > For each kept FINISH slot copy the proposal's value **verbatim**: `floor ← proposal.scene.floor`, `ceiling ← proposal.scene.ceiling`, `defaultWall ← proposal.scene.defaultWall`, the `walls[]` entry with `wallIndex === target.accentWallIndex` from `proposal.scene.walls`, the `openings[]` entry with `openingId === target.openingId` from `proposal.scene.openings` (whole object; `style`/`color` there are already the sent scene's). A swap then sets `productId` and **deletes** `variantId` (never writes `null`) via `productSurfaceRef(ref, productId)` (`surfaceProducts.ts:75`).

  Add to store test 3:
  > a swapped floor and a swapped door leave no `variantId` key, and `SceneDocumentSchema.parse(merged)` succeeds.

## Should-fix

### S1. Define the merge as a property of the contract fixture: "everything selected, `current = body.scene`" must equal `proposal.scene`
- **Spec:** §11. **Code:** `compose.ts:278` (the one documented difference).
- **Why:** This is the single test that proves the client merge cannot diverge from what the server validated, which is what the owner's acceptance line ("`PUT` must not give `PLACEMENT_BLOCKED`") rests on.
- **Spec change:** Add to §11:
  > `mergeAiProposal({current: fixture.request.scene, proposal: fixture.response, selection: ALL})` deep-equals `fixture.response.scene` except `walls` (compose.ts:33) — the fixture carries the request body too. Also run `validateEditorScene` on it with no BLOCK.

### S2. Moved items: closure over `parentItemId`, and drift
- **Spec:** §5 step 2; §3 "Taşınan ürünlerin".
- **Code:** `PlacedItemSchema.parentItemId` (`index.ts:250`); `pipeline.ts:116,364-371` (all `working.items` are movable).
- **Why:**
  - Reverting a moved host leaves a kept moved guest, or a new AI guest, floating at the proposal pose.
  - After a resume, a moved item the user moved since the request is silently moved back.
- **Spec change:** Add:
  > Reverting a moved item also reverts every moved item whose `parentItemId` chain reaches it and drops every new AI item hosted on it (fixpoint, the same pass as host removal). On resume, a moved item whose current pose differs from its pose in `request.body.scene` starts toggled **off**.

### S3. `fixtureItemId` must not change unless a kept AI light drives it
- **Spec:** §5 step 5.
- **Code:** `compose.ts:304-307`. `fixtureItemId` is set to the first fixture item of the **whole** scene, which can be one of the user's existing lamps, even when the AI placed no light.
- **Spec change:**
  > `lighting.fixtureItemId` = the proposal's value only when it is a kept **new AI** item; otherwise the current value (cleared if that item no longer exists).

### S4. Budget and "Apply never disabled" are inconsistent with swaps and toggles
- **Spec:** §3 totals ("removals and filtered swaps only lower it"); §4 `maxUnitPrice`.
- **Code:** `budget.ts` S5 fix (`AI-04-05web-review.md:126`). Surface candidates mix `M2` and `LITRE`, so a per-unit cap is not a TRY cap.
- **Why:**
  - A swap uses the headroom computed with some rows off. Turning those rows back on then exceeds `max`.
  - A surface `maxUnitPrice` is meaningless across units.
- **Spec change:**
  > Send `maxUnitPrice` only for OBJECT and opening slots. For every card, compute the new total with `costOf(merge with swap)` and label it "+X TL" or "Bütçeyi X TL aşar". The totals bar shows "Bütçeyi X TL aşıyor" (warning, not blocking) whenever `added > band.max`.

  Delete "the band never disables Apply … only lower it".

### S5. Error state and the lock: define it, and give the user a way out of a long pending state
- **Spec:** §1 states table; §2 lock; D3 ("bounded … 90 s").
- **Why:**
  - `aiPhase` has no `error` value. The spec never says whether an error unlocks.
  - With retries the pending lock can last several minutes without a cancel, which is not the "bounded 90 s" D3 claims.
- **Spec change:**
  > The `error` panel state sets `aiPhase: 'idle'` (unlocked, saves allowed). For unknown outcomes the resume entry is kept and the error view offers "Tekrar dene" (same key) and "Sonra getir" (closes, banner later). From the second send on, the pending view also shows "Sonra getir", which aborts the fetch, unlocks, and keeps the resume entry.

  Fix D3's "bounded" sentence accordingly.

### S6. `VERSION_CONFLICT` after the user's own save is not "changed elsewhere"
- **Spec:** §2 rule 3; §7 row `VERSION_CONFLICT`.
- **Why:** After S5 unlocks on error (or after a resume), the user may save, and a same-key resend of the old body without a receipt then meets `VERSION_CONFLICT`. Telling the user to reload is wrong, because nothing was lost.
- **Spec change:**
  > If `details.currentVersion === editor.version` (the editor itself saved since), drop the key and show "Tasarım değişti; öneriyi güncel tasarımla yeniden iste" with "Yeniden iste" (new key, current scene); otherwise the existing `editor.conflict` + reload.

### S7. A superseded attempt must be aborted and its late response ignored
- **Spec:** §2 rule 1 ("or at once when `visibilityState` becomes visible"); §9 "Suspension".
- **Why:** On iOS resume the first fetch may still be pending. The spec sends a second one, and two responses (or a response and an `AI_BUSY`) then race.
- **Spec change:**
  > Each send gets an attempt id; before a resend the previous `AbortController` is aborted; only the latest attempt's settlement is handled.

### S8. Resume entry: scope it to the user, purge it on logout, and lengthen its life
- **Spec:** §2 "Resume across reloads".
- **Code:** `apps/mobile/src/app/editor/[designId].tsx:121` (`domStorageEnabled`, persistent). The mobile logout (`apps/mobile/src/auth/session.ts:208`) does not clear WebView storage.
- **Why:**
  - The entry holds the brief, which is user text, and the full scene. It outlives logout on a shared browser or phone.
  - Receipts never expire server-side, so a 30-minute cut-off throws away a paid proposal.
- **Spec change:**
  > Key `keyif.ai.pending.v1.<userId>.<designId>`; deleted for all designs on web logout; entries older than 24 h pruned on every write; the banner is shown only when `entry.userId === principal.id`.

### S9. `setAiPhase('pending')` must clear transient editing state
- **Spec:** §2.
- **Code:**
  - `Viewport.tsx:99-103` draws `structureDrafts` instead of the room.
  - `PlacedItemMesh.tsx:276-290` keeps a selection toolbar.
  - `surfacePick`, `wallPick`, `replaceTarget` and `deleteTarget` are other half-done edits.
- **Spec change:**
  > Entering `pending` sets `selectedId`, `selectedCapturedId`, `surfacePick`, `replaceTarget`, `deleteTarget`, `structureDrafts`, `placementNotice` to null and `wallPick` to false (drafts are discarded with the same confirm the structures tab uses, or "Öner" is disabled while drafts exist).

### S10. The preview is more than "a two-line change"
- **Spec:** D8; §6.
- **Code:**
  - `Viewport.tsx:116` sets `editable` from `readOnly` and the mode, so preview items stay draggable and selectable (the actions are no-ops).
  - `Viewport.tsx:107-112` colours BLOCK/WARNING from the real `validation`, not the preview.
  - `Viewport.tsx:51-67` `CaptureView`: `ShareDialog.tsx:286` would share an image of the unapplied preview.
- **Spec change:** Add to §6:
  > `editable` is also false while `aiPhase !== 'idle'`; the store keeps `aiPreviewValidation` (set with `aiPreview`) and the Viewport reads `aiPreviewValidation ?? validation`; the share entry is disabled while a preview is shown.

### S11. Drop `proposal.warnings` from the panel; show the merged preview's own warnings
- **Spec:** §3 "Warnings and blockers".
- **Code:**
  - `propose.types.ts:54` warnings are `{code, itemIds}` with no `message` or `details`.
  - `issues.ts:10-22` `issueText` needs `issue.details` for interpolation and uses `issue.message` as the fallback, so unknown codes render empty or raw.
  - The panel already runs `validateEditorScene` on the merged scene.
- **Spec change:**
  > List the WARNING issues of the merged preview that the current scene does not have, via `issueText`; `REPAIR_SKIPPED` is the only code read from `proposal.warnings`.

### S12. Error copy needs its own namespace for `AI_PROPOSAL_FAILED` reasons and the missing codes
- **Spec:** §7.
- **Code:** `lib/errorText.ts:8-19` looks up `<scope>.errors.<CODE>` only, and `AI_PROPOSAL_FAILED` is a single code with `details.reason`. Nesting reasons under `editor.ai.errors.AI_PROPOSAL_FAILED` makes that key an object (i18next returns the "returned an object" string).
- **Spec change:**
  - `aiErrors.ts` resolves `AI_PROPOSAL_FAILED` through `editor.ai.proposalFailed.<REASON>` (fallback `.generic`) and `QUOTA_EXCEEDED` through `editor.ai.quota.<ai_propose|design_place>` before calling `toErrorText`.
  - Add rows for `AI_PROPOSAL_INVALID` (400, `entitlements.service.ts:200-207`, generic, same key) and for the alternatives endpoint (`SLOT_PINNED`, `NOT_FOUND`, `FEATURE_NOT_IN_PLAN`, 429: "Şu an başka öneri getirilemedi").
  - Use the same interpolation names in both languages: `{{name}}`/`{{reason}}` (tr row `PINNED_UNUSABLE` uses `{{neden}}`). Pin rows are unreachable in v1 except via "Hepsini yerleştirt" (M4).
  - Add a test that every `{{var}}` set is equal between tr and en.

### S13. i18n is incomplete for non-error strings
- **Spec:** §1, §3, §4, §7 (allowance and upsell).
- **Why:** Only the error table has en copy. The progress texts, group names, rationale chips, unplaced reasons, mode texts, consent text, banners and confirms are tr only. The key-set equality test catches missing keys, not English written in a hurry.
- **Spec change:** Add a key table (`editor.ai.progress.*`, `.groups.*`, `.reason.*`, `.unplaced.*`, `.mode.*`, `.consent.*`, `.resume.*`, `.confirm.*`, `.upsell.*`) with tr and en for each.

### S14. Software keyboard: `dvh` does not track the iOS keyboard
- **Spec:** §1 "Layout"; §9 "Keyboard and layout".
- **Why:** `dvh` follows the browser UI bars, not the virtual keyboard. In WKWebView the keyboard overlays the layout viewport, so a `sticky bottom-0` footer sits under the keyboard.
- **Spec change:**
  > In the form, "Öner" is placed directly after the band fields in normal flow (not sticky); the sticky footer is used only in review (no text input there). Optionally a `visualViewport` resize listener sets `--kb-inset` for the sheet's bottom padding.

  Keep checklist item 6.

### S15. S2 query parameters: the cheapest-first query and the style filter decide what can be offered
- **Spec:** §8 S2.
- **Code:** `candidate-query.service.ts:81-95`: `sort: PRICE_ASC` and `limit 20`; `style`, `colour`, `material` and `anchorType` become hard filters when given.
- **Why:** With `priceMin: 0`, the 20 rows are the 20 cheapest, so "closest price" ranks only bargain products. Passing `summary.style` filters instead of ranking. Leaving out `anchorType` returns products that the client's trial swap then disables (`replaceItem` anchor rule, `editor.store.ts:1996`).
- **Spec change:**
  > `priceMin: round(0.5 × current unit price)`, `style/colour/material: []` (ranking only), `anchorType` = the slot's first item's anchor for OBJECT slots.

### S16. S2 authorization: use the receipt only, never `assertUser('ai.propose')`
- **Spec:** §8 S2 ("the plan must have `aiEnabled`").
- **Code:** `entitlements.service.ts:133-138`. `assertUser('ai.propose')` also throws `QUOTA_EXCEEDED` at allowance 0, which is exactly the user who just spent their last proposal.
- **Spec change:**
  > Authorization = `designs.owned` + the caller's receipt for `requestKey` with matching `designId`; no entitlement call (the receipt proves the paid proposal). Remove `403 FEATURE_NOT_IN_PLAN` from S2 errors.

  Add a test:
  > allowance 0 → alternatives still 200.

### S17. S1: the web must tolerate receipts without `target`, and the S2 response should shrink to ids
- **Spec:** §8 S1 and S2; §5 step 4.
- **Code:** `propose.types.ts:46-50` (`.strict()` slots). Resume replays receipts written before S1.
- **Spec change:**
  - S1, add:
    > a FINISH slot without `target` is shown as one row "Kaplamalar" applied by copying every finish field of `proposal.scene` that differs from `request.body.scene` (no per-slot toggle, no swap).
  - S2: the response is `{alternatives: [{productId, unitPrice}], more}`. The client already needs the full `EditorProduct` from `fetchProductsBatch` for the thumbnail and for `computeReplacement`, so drop `name`, `kind`, `variants`, `dimsM`, `allowedAnchors`, `assetVersion` and `priceUnit`.

## Nits

1. **Wrong line references.**
   - `replaceItem` writes `variantId: null` at `editor.store.ts:2032`, not `:2048`.
   - `accept()` is `propose.service.ts:180-199`.
   - `LAYERS` is `propose.types.ts:19`; `UNPLACED_CODES` is `:12-17`.
   - `fetchProductsBatch` is `editor.api.ts:124-135`.
2. **State ownership.** D2 says AI state lives in `ai.store.ts`, while §2 adds `aiPhase` and `aiPreview` to `editor.store.ts`. State in one sentence that `ai.store` owns the state and the editor store mirrors it only through `setAiPhase`/`setAiPreview`.
3. **S3 DTO and deploy order.** S3 must be a nested DTO (`@ValidateNested() @Type(() => AppliedDto)`) because the global pipe has `forbidNonWhitelisted: true` (`apps/api/src/main.ts:29-31`). Deploy the API before the web, or accept will 400; the web ignores that 400, but the counts would be lost.
4. **S1 rollback.** Once S1 receipts exist, rolling the API back makes the old strict `StoredProposalSchema` reject them on replay (500). Note it in the deploy notes.
5. **Cut for v1:**
   - the preview banner's duplicate Uygula/Vazgeç buttons (keep the text);
   - the drag handle (keep a tap toggle for 46/78 %);
   - `focusAiItem` (already optional);
   - the Maestro flow, which needs a stub API that does not exist (the owner's checklist is the gate).
6. **Close button size.** The shared `Sheet` close button is `size-9` (36 px, `Sheet.tsx:58`), below the spec's 44 px rule. Give the AI sheet a 44 px close button.
7. **Rail height.** With the new Fab the rail ends at about 352 px (48+12+48+12+48+12+96 from 76). In landscape (about 360–390 px tall) it overlaps the bottom row. Hide the zoom pill under 480 px height, or accept it and keep checklist item 7.
8. **Validation cost.** Debounce the preview `validateEditorScene` (about 150 ms) on phones; 100–200 items with the walkway check on every toggle is noticeable.
9. **Initial selection.** State that the initial selection has every row on except `available === false` products (`removedSlots`/`removedItems` pre-filled).
10. **Price sources.** Row prices come from `slots[].unitPrice`, but totals come from `costOf` with current catalogue prices; they can disagree after a price change. Show `costOf` per row as well, or note the source.
11. **Moved items.** Classify an item as "moved" only when `request.body.mode === 'PLACE_ONLY' && allowMoveManual`. This guards against a re-offered resume entry after an apply whose entry deletion failed.
12. **Multiple tabs.** Two desktop tabs share the resume entry and may both show "Getir". This is harmless, because the second save gets `VERSION_CONFLICT`. Optionally hide the banner while `sentAt` is under 120 s old.
13. **Unlit fixtures.** `unlitFixtureItemIds` is not used by the panel. Either show "N lamba ışık bütçesi nedeniyle sönük" in the Aydınlatma group, or say explicitly that it is ignored.

## Checked and correct

- `isSaveMutation` and the reason not to use `useMutation`.
- Replay before the version check, and the hash built from the DTO.
- `commit` is the only mutation path, and one `past` push gives one `undo`.
- `Sheet.tsx:43` dim layer.
- Viewport/FloorPlanView read the single `scene`.
- `QUOTA_EXCEEDED.details.action` is present: `http-exception.filter.ts:55-57` moves extra keys into `details`.
- `mapWebPathToRoute` handles `/plans` with `state.reason === 'quota'`.
- The `requestKey` fallback charset.
- Body size (Express default, no limit set in `main.ts`).
- `hangCurtains` predicate at `:470-472`.
- The solver writes `origin: 'AI'` (`candidates.ts:251`).
- `pipeline.respond` slot statuses; moved items are absent from `slots[]`.
