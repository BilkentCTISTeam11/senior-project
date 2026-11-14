# M9-4 P1c: the editor side of the scan-to-editor matcher (spec rev 1, 2026-11-14)

Branch `feature/m9-5-editor` (cut from `feature/m9-5-matcher` 436d6954, plus `feature/lv-8b-editing` a99aedf2 merged for `resolveFloorPlacement`).
Parent spec: `M9-4-scan-to-editor-matcher-worker.md` (3.6 thresholds, 3.7/11.6 proposal v1, 3.8 editor UI, owner answers). Paths are repo-relative.
Scope: API (two routes, one capability, retention fix) and the web editor (also the phone WebView). P1d (calibration) and P2+ are out.

## 0. Rules this spec fixes (so the architect or the owner can overturn them)

1. **Auto-apply is a no-op today.** `T_auto` is null (3.6), so the proposal has no `AUTO` entry. Q4 says auto-apply starts only after the owner approves thresholds.
   The `approximate` CHOOSE entries (Q2a "yaklaşık") are **not** auto-placed: they are a "Yaklaşık" card in the review sheet, one tap places them (or "Tümünü yerleştir").
   The auto-apply path (claim, commit, save, undo) is built and tested with synthetic AUTO entries; the one switch `AUTO_APPLY_TIERS = ['AUTO']` (`match/matchPlan.ts`) is where P1d may add `approximate`.
2. **The scene is the durable marker, not `decisions`.** A placed item carries `origin: 'MATCH'` and its captured object has `replacedByItemId` (existing shape).
   Badges and "Tümünü geri al" derive from the scene. `decisions` hold only review state (accepted, kept, answers) and the claim, and are merged across all runs of the room at read time (4.2).
3. **Never change what the user has touched.** The matcher writes only into a *fresh* design (4.1), and never an item or captured edit that exists. In a non-fresh design nothing is applied unless the user taps a row.
4. **Height of every FLOOR item comes from `resolveFloorPlacement`** (3.2). A `BLOCKED_*` result means the entry is not placed and the row shows the reason.

## 1. Verified facts (code read on this branch)

| # | Fact | Where |
|---|---|---|
| V1 | `GET /rooms/:id/match` returns `{stale, run}`; `run.decisions` is the raw column of the chosen run; a SUPERSEDED run is never returned; retention deletes FAILED/SUPERSEDED rows beyond the newest 8 | `capture/room-match/room-match.service.ts`, `room-match-enqueuer.ts:80-95` |
| V2 | The design save is compare-and-set on `design.version` (`updateMany where version = baseVersion`), declares scene capabilities by header, validates `origin` through `PlacementOriginSchema` (`['MANUAL','AI']` today) | `rooms/designs.service.ts:320-440`, `scene-schema/src/index.ts:431` |
| V3 | Every `SceneCapability` needs a flag in `SCENE_CAPABILITY_FLAGS`, a `SCENE_FEATURE_CHECKS` method and `requiredSceneCapabilities` support, else it does not compile | `scene-schema/src/capabilities.ts`, `designs.service.ts:124-144` |
| V4 | The replace flow = `buildPlacedItem` + `withCapturedEdit(replacedByItemId)` in one `commit`; it needs only that the product allows the scanned anchor (not the category) | `editor.store.ts:4082`, `capturedReplaceRefusal` `:1833` |
| V5 | `buildPlacedItem`'s FLOOR branch runs `resolveFloorPlacement` with `attract: true`, a 3 cm slide, falls back to `floorElevationAt` on a straddle and uses no function at all in a flat room's non-raised path. Wrong contract for MATCH | `editor/buildPlacedItem.ts` |
| V6 | A captured object's `position.y` is the box **bottom** above the room floor (`y = centre.y - height/2 - floorY`) | `apps/mobile/src/capture/normalizeCapture.ts:648` |
| V7 | `commit` is one undo step (`UNDO_DEPTH` 30); `applyAiProposal` is the model (one commit, validation gate `newBlockIssues`) | `editor.store.ts:3811, 4505` |
| V8 | EditorPage adds default ceiling spots for a new room and holds autosave during the default-door sequence (`autosaveHold`); `flushDesignSave` is the page's save | `EditorPage.tsx`, `usePlaceProduct.ts` |
| V9 | `placeEventItems` already excludes auto-placed default spots from PLACE events and `placeCount` | `rooms/place-events.ts` |
| V10 | `GET …/object-crops` returns metadata only; there is no thumbnail route | `capture/object-crops.controller.ts:110` |
| V11 | The phone editor is the web editor in a WebView (`embed/`); a capability or sheet needs no host message | `web/src/embed/host.ts` |
| V12 | `startReplaceCaptured` forces `catalogBranch: null`; `openCatalog(branch)` takes a slug; `matchCategoryForCaptureKey(key)` gives the slug | `editor.store.ts:4080,4207`, `scene-schema/taxonomy/catalog.ts:186` |

## 2. API

### 2.1 Scene capability for origin `MATCH` (schema, API, web)
- `PlacementOriginSchema = ['MANUAL','AI','MATCH']`. New `SceneCapability` **`match-origin-v1`**, flag key `ROOM_MATCH_ENABLED` (added to `FeatureFlagKey`), needed by `requiredSceneCapabilities` when any item has `origin 'MATCH'`.
- `SCENE_FEATURE_CHECKS['match-origin-v1'] = 'assertMatchOrigin'`: with `ROOM_MATCH_ENABLED` off, a save that adds or changes an item with origin `MATCH` is 422 `FEATURE_DISABLED {feature:'match-origin-v1', flag}`; stored items and removal-only edits pass (the rule of `assertSkirting`).
- Web `SUPPORTED_SCENE_CAPABILITIES` gains the key. An older web build that does not declare it gets 409 `SCENE_CAPABILITY_REQUIRED` on write and opens the design read-only (existing path); deploy order is web before the flag (parent spec 7, P1c row).
- `placeEventItems` also excludes items whose origin is `MATCH` (V9): a matcher placement is not a user's choice, so it logs no PLACE event and bumps no `placeCount`. A later user swap is `MANUAL` and logs.
- AI paths treat a `MATCH` item as an existing user item (never changed without approval); no change needed beyond the enum (`aiReview` filters on `'AI'`).

### 2.2 Claim: `POST /rooms/:roomId/match/apply`
Body `{designId: uuid, runId: uuid, designVersion: int, applyId: uuid}` (`applyId` is a client nonce, new per attempt sequence, reused on retry). Same guards as the GET (flag, ROOM_DETECTOR, owner, `no-store`, throttle 60/h/account). One transaction:
1. `SELECT … FROM designs WHERE id = :designId FOR UPDATE`: the design is the caller's, in this room, not deleted. Else 404 `NOT_FOUND`.
2. The run belongs to the room and user, status `READY` or `PARTIAL`, and `doc_hash = md5(rooms.document::text)` now. Else 409 `MATCH_RUN_STALE`.
3. `designs.version = designVersion`, else 409 `VERSION_CONFLICT {currentVersion}`.
4. The design is fresh (4.1): every item id is in `lighting.defaultSpotIds` and no `capturedEdits[].replacedByItemId`. Else 409 `DESIGN_NOT_FRESH`.
5. No run of the room holds `decisions[designId].applied`. If one holds it with the **same `applyId`**: 200 (idempotent replay, same body). Else 409 `MATCH_APPLY_CLAIMED`.
6. Write `decisions[designId].applied = {runId, applyId, at, designVersion}` on that run (run row `FOR UPDATE`).
Response 200 `{claimed: true, runId, applyId}`. Two editors on one design: the design-row lock serialises them, exactly one wins, the other gets 409 and shows badges after a reload.
Neither the claim nor the matcher writes the design; the editor saves it through the normal PUT (CAS on the same `designVersion`, which the claim did not change).

### 2.3 Review state: `PATCH /rooms/:roomId/match/decisions`
Body `{designId, runId, entries: [{capturedId, state, productId?, answer?}]}` (1..64 entries). `state` is an enum `accepted | swapped | kept | hidden | answered | reverted`; `productId` (id-shaped, ≤64) only with `swapped`; `answer` only with `answered` and must be one of that proposal entry's `question.options` / `conflict.alternatives`. Every `capturedId` must be in the named run's proposal (entry id or `conflict.members`), else 400 `DECISION_INVALID`; no free text is stored. Merge under `FOR UPDATE` of the run row; each stored entry gets `at`. Cap: 256 entries per design and 64 KB for the column, else 413 `DECISIONS_TOO_LARGE`. Idempotent (same entries, same result). Response: the merged decisions of that design (4.2). The `applied` key can never be written here.

### 2.4 Reads and retention
- `GET` `decisions` becomes the **merge over all runs of the room including SUPERSEDED**: `{[designId]: {applied?: {...}, entries: {[capturedId]: {state, productId?, answer?, at}}}}`, newest `at` wins per key, `applied` from any run. Only designs the owner has are returned.
- Retention never deletes a run whose `decisions != '{}'` (a claim must outlive supersede and a 30-day prune, else "Geri al" followed by a new run would re-apply).
- `RoomMatchResponse.decisions` type and OpenAPI are updated; `packages/api-client` `openapi.json` and `schema.d.ts` are regenerated (`pnpm --filter @keyif/api-client check`).
- **Photos:** no thumbnail route in P1c (V10). A signed-URL route touches the private bucket, consent and CSP and is its own security review; the sheet shows the box silhouette with its size (parent 3.8 allows it). See 9.

## 3. Web: placement

### 3.1 Files (`apps/web/src/editor/match/`)
`matchTypes.ts` (proposal v1 type and a defensive parser: wrong `version`, a non-array, an unknown tier or kind make `null`, never a crash), `match.api.ts` (GET, claim, PATCH, `useRoomMatch`), `matchPlan.ts` (pure planner), `matchPlacement.ts` (pure item builder), `useMatchProposal.ts` (hook), `MatchBanner.tsx`, `sheets/MatchSheet.tsx`. Store: `Sheet` gains `'match'`; actions `applyMatchPicks`, `revertMatch`, `openCatalogForCaptured(id, branch)`; no other store change.

### 3.2 `buildMatchedItem(room, scene, product, object, observedPose)` (pure)
1. Non-FLOOR anchors (WALL, CEILING): `buildPlacedItem` as today (wall snap, structures, lowest ceiling), origin set to `'MATCH'`.
2. FLOOR: the xz centre is clamped into the room like `buildPlacedItem` (obstacles, rugs exempt), then **always**
   `resolveFloorPlacement({room, footprint, observedBaseY: object.position.y, index: createLevelIndex(room) (once per apply), ignoreStructures for rugs})` with `attract` false, no `slideBudget`, no `from`/`previous`. `y` and the centre come from the result, never from `floorElevationAt`; a flat room also goes through it (returns `FLAT`, y 0).
3. A `BLOCKED_STRADDLE | BLOCKED_WALL | BLOCKED_COLUMN` result: `{ok:false, reason}`; nothing is placed and nothing is moved. Reasons map to Turkish row notes (6.3).
4. The yaw is `capturedYawToGlbFront(object.rotationY)` as the replace flow (open phone-QA question, unchanged). A merged curtain run (`entry.place`): the leader is built at `place.x/z`; the other members of the run get `replacedByItemId` of the leader's item (the box disappears) and no item.
`replaceCaptured` (the existing manual replace) is **not** changed.

### 3.3 `planMatchApply(ctx, picks)` (pure) and the store action
`picks` = list of `{entry, productId}` (a group is its entries, one product). For each pick, in proposal order, on a working scene:
refuse with a reason when the object is no longer in the room, hidden, already replaced, edited (has `move` or `colorHex`; a **row tap** may override that, an automatic apply never), `capturedReplaceRefusal`, the plan quota (`placementLimit - countedPlacements`; `undefined` limit: no apply at all), `buildMatchedItem` blocked, or the incremental `validateEditorScene` shows a new BLOCK (that pick is skipped, the others continue). Result `{scene, placed: [{capturedId, itemId}], skipped: [{capturedId, reason}]}`; the action `applyMatchPicks` commits the scene **once** (one undo step) and returns the plan. A group never half-applies for a quota or anchor reason it can know up front: it is placed member by member and each skipped member keeps its box.

### 3.4 Review state and revert
- `matchedItems(scene)`: items with `origin 'MATCH'`. "Unreviewed" = no `accepted|swapped|kept` decision for its captured object.
- **Tümünü geri al** (`revertMatch`, one commit): removes every MATCH item and clears its `replacedByItemId` (boxes return), via the store's `withoutItems`, **except** an item that has guests (`guestsOf`): it stays and is counted ("{{n}} eşya üzerinde ürün olduğu için bırakıldı"); a guest the user put on a matched sofa never vanishes. Row-level "Kutuya dön" is the same for one row.
- Ordinary Ctrl+Z after the apply also restores everything (one step). After a reload the persistent path is the scene-based revert above.

## 4. Web: client flow

### 4.1 When things run (`useMatchProposal(designId, editable)`)
- **Off unless** the web flag `VITE_ROOM_MATCH === '1'` (default off) and `room.capturedObjects.length > 0` and the design is editable. The server flag decides the rest: 404 `MATCH_DISABLED` makes the hook inert for the session (no retry, no UI).
- Query `GET /rooms/:roomId/match`, polled every 5 s while the run is QUEUED/RUNNING, at most 5 min, stopped on tab hidden; refetched after the editor changes the room.
- **Fresh design** = every item id is in `lighting.defaultSpotIds`, no `replacedByItemId`, and `decisions[designId]` has no `applied` and no `entries`. The default spots and doors of a new room therefore do not make a design non-fresh.
- **Auto-apply** (only `AUTO_APPLY_TIERS` entries, today none) runs once per (design, runId) per session, and only when **all** hold: fresh, run READY/PARTIAL and `stale` false, `aiPhase 'idle'`, `autosaveHold 0`, `!dirty`, `!roomSavePending`, no save in flight, `placementLimit` known, the sheet closed. Sequence:
  1. fetch the products of the AUTO entries (`fetchProductsBatch`), plan locally (3.3) and validate; nothing to place: stop, **no claim** (a failed fetch never burns the claim);
  2. claim (2.2). 409 of any kind: do not apply, show the banner (reload when `VERSION_CONFLICT`/`DESIGN_NOT_FRESH`);
  3. `applyMatchPicks` (one commit), then `flushDesignSave()`. Save failed: `undo()` (the one commit), open the review sheet with "Kaydedilemedi, öneriler incelemeye bırakıldı"; the claim stays and nothing is applied twice;
  4. banner "{{n}} eşya katalogdan yerleştirildi · İncele · Geri al"; "Geri al" = `undo()` while it is the last step, else `revertMatch`.
- A proposal that arrives while the user edits only shows the banner (never auto-applies). A user action never waits for the claim.

### 4.2 Decisions
Review taps (accept, swap, keep, hide, answer) update local state at once and `PATCH` (debounced 400 ms, batched, failures retried quietly; offline: the local state wins for the session). Decisions are loaded from the GET.

### 4.3 Stale and failure
`stale: true` (the room changed after the run): the banner says "Tarama değişti, öneriler yenileniyor"; the sheet rows are read-only until a fresh run is READY; nothing is applied. A FAILED or PARTIAL-without-proposal run shows nothing (quiet) in the editor; PARTIAL with a proposal behaves as READY and the sheet footer says "Bazı eşyalar için fotoğraf karşılaştırılamadı". An entry whose captured object is gone, hidden by the user or retyped since is dropped silently.

## 5. Web: UI (Turkish strings in `tr.json`, English in `en.json`)

### 5.1 Banner (`MatchBanner`, a status region `aria-live="polite"`, under the top bar)
Running: "Taranan eşyalar eşleştiriliyor…". Ready with open work: "Taranan eşyalar için öneriler hazır ({{count}}) · İncele". After auto-apply: see 4.1. Hidden while another sheet is open, in the walkthrough and in read-only. Buttons are 44 px on touch.

### 5.2 Review sheet "Taranan eşyalar" (`Sheet` id `match-panel`, non-modal like the guest list)
Header: summary "{{placed}} yerleştirildi · {{open}} seçilebilir · {{questions}} soru"; bulk row: **Tümünü yerleştir** (top candidate of every open CHOOSE row, one commit, quota-limited), **Tümünü kabul** (marks unreviewed MATCH items reviewed; no scene change), **Tümünü geri al** (3.4, asks "Taramadaki kutular geri gelsin mi?" with Evet/Vazgeç).
Rows, one per **group** (6 identical chairs = "Sandalye × 6"), sorted: questions, CHOOSE, placed, GENERIC, KEEP. Each row:
- left: the **box silhouette** (a footprint rectangle with w×d×h cm; no photo in P1c) and the captured label; selecting a row highlights the box or the placed item in 3D (`setHoveredCaptured` / `setHoveredItem`, `selectCaptured`).
- chips: **Yaklaşık** (`approximate`: "en yakın ürün; ölçü {{n}} cm farklı"), **Önerildi** (a MATCH item not reviewed), **Genel model** (GENERIC), **Kutu kalsın** (KEEP), **Yerleştirilemedi: {{reason}}**.
- up to 3 candidate cards: product name, thumbnail (`product.thumbnailUrl`), size and the delta from `sizeDeltaCm`, **Yerleştir** (or **Bunu seç** on a placed row = swap: one commit, new item origin `MANUAL`, decision `swapped`). No numeric score is shown (scores are uncalibrated until P1d).
- GENERIC and KEEP rows: "Genel model" is what the editor already draws (no scene change); **Kutu kalsın** records `kept`; a placed row also offers **Kutuya dön** and **Tamam**.
`reasonTr` of the entry is the row's explanation line. Rows of `kitchen-config` entries are not listed (out of scope). Empty/open-work count = rows that need a decision.

### 5.3 "Hangisi?" cards (R1 and R2, first in the sheet)
Title "Hangisi?", the `reasonTr`, one button per `conflict.alternatives` with the labels Davlumbaz / Klima / Avize / Tavan vantilatörü / **Hiçbiri**; **nothing is preselected** (R1 never has a default; for R2 the entry's `default` is shown only as the order, not as a selection).
- R1 (`which-one`, no candidates): Davlumbaz or Klima = decision `answered`, then the catalogue opens in replace mode for that captured object on the slug `matchCategoryForCaptureKey(key)` (never the retype route: it changes the room and makes the run stale). Hiçbiri = `capturedEdits.hidden` on the box (a design change, one commit; not a room change).
- R2 (`members [chandelier, fan]`): Avize hides the fan box, Tavan vantilatörü hides the chandelier box (each one commit), Hiçbiri hides both; the remaining object keeps its normal row.
- A `decided` R1 conflict shows no card (its entry is an ordinary row with the AC or hood candidates, reason "Ocak yok: kanıtlar klima diyor…" from `reasonTr`).

### 5.4 Row notes for blocked picks
`BLOCKED_STRADDLE` "Basamağın üzerine denk geliyor", `BLOCKED_WALL` "Duvar ile basamak arasında sığmıyor", `BLOCKED_COLUMN` "Kolona çarpıyor", anchor refused "Bu ürün bu yüzeye konamaz", `limit` "Plan sınırına ulaşıldı", `edited` "Bu eşyayı siz değiştirdiniz", `blocked` "Yerleşim kuralına aykırı".

## 6. Phone WebView
The sheet and banner are web components: the same code runs in the WebView, using `Sheet`'s phone snaps (the phone sheet opens at the middle snap; rows scroll; touch targets 44 px; the banner sits below the safe-area inset). The apply is the web editor's own and sends no host message; a phone and a web editor on one design are arbitrated by the claim (2.2). The phone **rooms-list status chip** ("Eşleştiriliyor…", parent 3.3) needs native code and is out of scope (9).

## 7. Flags and rollout
Server `ROOM_MATCH_ENABLED` (existing, default false; also the flag of `match-origin-v1`) plus the account feature ROOM_DETECTOR; web `VITE_ROOM_MATCH=1` build flag (default off; ordering: deploy web with the flag on, then enable the server flag). `ROOM_MATCH_AUTO_PUBLIC` does not exist yet (P1d); until then every account that can reach the matcher is a ROOM_DETECTOR test account.

## 8. Tests (all must pass; counts are reported)
- scene-schema: capability list, flag map, `requiredSceneCapabilities` with a MATCH item, enum parse. API unit: `assertMatchOrigin` (flag off new/removal), decisions merge, `placeEventItems` excludes MATCH, claim guards (pure parts).
- API e2e `room-match-apply.e2e.ts` (`node apps/api/test/run-e2e-m9.cjs …`, `keyif_m9_e2e`, API 3501, Redis 12; READY runs are inserted through Prisma): claim success, idempotent replay with the same `applyId`, second applyId 409, two parallel claims (one wins), stale run, version conflict, not fresh, claim survives a newer run and a prune, other user's design/room 404, PATCH validation (unknown capturedId, bad state, bad answer, cap), merged GET; the new routes in `room-match-off.e2e.ts`.
- Web unit (vitest): parser; `buildMatchedItem` (height from `resolveFloorPlacement`, observed base 0.15 chooses the podium, blocked straddle, flat room, rug); `planMatchApply` (quota, edited, skip-not-abort, group, curtain run); store actions (one undo step, revert keeps a matched item with guests); hook (auto-apply order claim→commit→save, save failure undoes, 409 shows banner, stale, polling stop); sheet (rows, chips, bulk, Hangisi?, a11y: roles, labels, focus, keyboard).
- Playwright `apps/web/e2e/match-review.spec.ts` with `page.route` mocks, on a **free port** checked with `lsof` and set through `WEB_DEV_PORT` (never 5173/5573/5384/5394): review sheet on phone and desktop, swap, Hangisi?, Tümünü geri al.
- `pnpm lint`, `pnpm typecheck`, scene-engine/scene-schema/api/web/worker unit suites.

## 9. Out of scope (recorded)
Photo thumbnails in the sheet (owner-only signed-URL route with OBJECT_PHOTOS consent, MATCH crops only, 60 s, `no-store`, CSP `img-src` check; needs its own security review); the native rooms-list chip; `kitchen-config` actions; openings (P2); surface items and lights (P3); geometry cards (P4); `T_auto` and `ROOM_MATCH_AUTO_PUBLIC` (P1d); RoomPlan attribute refinement; reading `lighting`/`ceilingAreas` beyond the floor placement.

## 10. For P1d (calibration page)
Needs: `AUTO_APPLY_TIERS` and `T_auto` per family (matcher `params`), whether `approximate` may auto-apply on a fresh design, a labels export from the review decisions (`accepted`, `swapped`, `kept` per object and run) and the owner's side-by-side page. This spec stores those decisions so P1d can read them.
