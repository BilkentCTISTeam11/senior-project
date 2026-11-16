# M9-4 P1c: the editor side of the scan-to-editor matcher (spec rev 2, 2026-11-14; architect review applied: `M9-4-P1c-architect-review.md`)

Branch `feature/m9-5-editor` (cut from `feature/m9-5-matcher` 436d6954, plus `feature/lv-8b-editing` a99aedf2 merged for `resolveFloorPlacement`).
Parent spec: `M9-4-scan-to-editor-matcher-worker.md` (3.6 thresholds, 3.7/11.6 proposal v1, 3.8 editor UI, owner answers). Paths are repo-relative.
Scope: API (two routes, one capability, retention fix) and the web editor (also the phone WebView). P1d (calibration) and P2+ are out.

## 0. Rules this spec fixes (so the architect or the owner can overturn them)

1. **Auto-apply is a no-op today.** `T_auto` is null (3.6), so the proposal has no `AUTO` entry. Q4 says auto-apply starts only after the owner approves thresholds.
   The `approximate` CHOOSE entries (Q2a "yaklaşık") are **not** auto-placed: they are a "Yaklaşık" card in the review sheet, one tap places them (or "Tümünü yerleştir").
   The auto-apply path (claim, commit, save, undo) is built and tested with synthetic AUTO entries; the one switch `AUTO_APPLY_TIERS = ['AUTO']` (`match/matchPlan.ts`) is where P1d may add `approximate`.
   **This reinterprets owner answer Q2(a)** (parent 3.8 read with Q2a places the nearest-size "yaklaşık" product on a fresh design): it stays a card until the owner confirms it with the thresholds (Q4). Owner decision 2026-11-14: **"Yaklaşık" never auto-applies, even after the thresholds** (it stays a card; `AUTO_APPLY_TIERS` never contains `approximate`, and `autoPicks` also refuses any `approximate` entry).
2. **The scene is the durable marker.** A placed item carries `origin: 'MATCH'` and its captured object has `replacedByItemId` (existing shape); a hidden box is `capturedEdits.hidden`. Badges derive from the scene. Review state (accepted, kept, answers) and the apply claim live in **one row per design** (`room_match_design_state`, 2.2-2.4), so they outlive run supersede, prune and the photo-run purge.
3. **Never change what the user has touched.** The matcher writes only into a *fresh* design (4.1), and never an item or captured edit that exists. In a non-fresh design nothing is applied unless the user taps a row.
4. **Height of every FLOOR item comes from `resolveFloorPlacement`** (3.2). A `BLOCKED_*` result means the entry is not placed and the row shows the reason.

## 1. Verified facts (code read on this branch)

| # | Fact | Where |
|---|---|---|
| V1 | `GET /rooms/:id/match` returns `{stale, run}`; a SUPERSEDED run is never returned; retention deletes FAILED/SUPERSEDED rows beyond the newest 8 or older than 30 days, and `dropPhotoRunsWithoutCrops`/`dropRoomRuns` delete runs on consent withdrawal, purge and room delete | `capture/room-match/room-match.service.ts`, `room-match-enqueuer.ts:80-125` |
| V2 | The design save is compare-and-set on `design.version` (`updateMany where version = baseVersion`), declares scene capabilities by header, validates `origin` through `PlacementOriginSchema` (`['MANUAL','AI']` today) | `rooms/designs.service.ts:320-440`, `scene-schema/src/index.ts:431` |
| V3 | Every `SceneCapability` needs a flag in `SCENE_CAPABILITY_FLAGS`, a `SCENE_FEATURE_CHECKS` method and `requiredSceneCapabilities` support, else it does not compile | `scene-schema/src/capabilities.ts`, `designs.service.ts:124-144` |
| V4 | The replace flow = `buildPlacedItem` + `withCapturedEdit(replacedByItemId)` in one `commit`; it needs only that the product allows the scanned anchor (not the category) | `editor.store.ts:4082`, `capturedReplaceRefusal` `:1833` |
| V5 | `buildPlacedItem`'s FLOOR branch runs `resolveFloorPlacement` only when the room has raised areas, with `attract: true`, a 3 cm slide, and falls back to `floorElevationAt` on a straddle and in flat rooms. Wrong contract for MATCH | `editor/buildPlacedItem.ts` |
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
- `SCENE_FEATURE_CHECKS['match-origin-v1'] = 'assertMatchOrigin'`: with `ROOM_MATCH_ENABLED` off, a save in which an item's origin **becomes** `MATCH` (a new id, or the origin changed) is 422 `FEATURE_DISABLED {feature:'match-origin-v1', flag}`; stored MATCH items stay movable, editable and removable (the rule of `assertSkirting`); a design copy refuses them while the flag is off (`assertCopyFeatures`).
- Web `SUPPORTED_SCENE_CAPABILITIES` gains the key. An older web build does not know the key: it opens such a design editable and its first save is refused 409 `SCENE_CAPABILITY_REQUIRED` (it also cannot parse the origin); the risk is low because web and API deploy together from `main` and only ROOM_DETECTOR test accounts reach the matcher.
- `placeEventItems` also excludes items whose origin is `MATCH` (V9): a matcher placement is not a user's choice, so it logs no PLACE event and bumps no `placeCount`. A later user swap is `MANUAL` and logs.
- AI paths treat a `MATCH` item as an existing user item (never changed without approval); no change needed beyond the enum (`aiReview` filters on `'AI'`).

### 2.2 Review state table (migration `20261114140000_room_match_design_state`, additive)
`room_match_design_state(design_id text PK → designs ON DELETE CASCADE, room_id → rooms cascade, user_id → users cascade, applied jsonb NULL, entries jsonb NOT NULL DEFAULT '{}', updated_at)`, `CHECK (pg_column_size(entries) <= 65536)`. One row per design (created on first claim or PATCH). `applied = {runId, applyId, at, designVersion}`; `entries = {[capturedId]: {state, productId?, answer?, at}}`. It does not depend on any run row, so it outlives supersede, the 30-day prune and the purge of PHOTO runs; runs keep their original retention (no change to `pruneRoomRuns`). The matcher's role gets no grant on it.

### 2.3 Claim: `POST /rooms/:roomId/match/apply`
Body `{designId, runId, designVersion, applyId}` (`applyId` is a client nonce, reused on retry). Same guards as the GET (flag, ROOM_DETECTOR, owner, `no-store`, throttle 60/h/account). One transaction:
1. `SELECT … FROM designs WHERE id AND room_id AND user_id AND deleted_at IS NULL FOR UPDATE`, else 404 `NOT_FOUND`; the room is the caller's and live.
2. Insert-or-lock the design's state row. `applied` set: same `applyId` → 200 (idempotent replay, runs before every other check); another one → 409 `MATCH_APPLY_CLAIMED`.
3. The run belongs to the room, status `READY`/`PARTIAL`, has a proposal, and `doc_hash = md5(rooms.document::text)` now, else 409 `MATCH_RUN_STALE`.
4. `designs.version = designVersion`, else 409 `VERSION_CONFLICT {currentVersion}`.
5. The design is fresh (4.1): every item id is in `lighting.defaultSpotIds` and no `capturedEdits[].replacedByItemId`, else 409 `DESIGN_NOT_FRESH`.
6. Write `applied`. Response 200 `{claimed: true, runId, applyId}`.
Two editors on one design: the design-row lock serialises them; one wins, the other gets 409 and shows badges after a reload. The claim never writes the design: the editor saves it through the normal PUT (CAS on the version it claimed).

### 2.4 Review state: `PATCH /rooms/:roomId/match/decisions`
Body `{designId, runId, entries: [{capturedId, state, productId?, answer?}]}` (1..64). `state` is `accepted | swapped | kept | answered | reverted` (a hidden box is read from the scene, not stored). The run belongs to the room and has a proposal (any status). Every `capturedId` is in that proposal (or a `conflict.members` id), id shape `[\w-]{1,64}`; `productId` only with `swapped` and must be one of **that entry's candidates**; `answer` only with `answered` and one of that entry's `question.options`/`conflict.alternatives`; else 400 `DECISION_INVALID`. No free text. Merge into the design's state row under the row lock (new `at` per entry), cap 256 entries per design else 413 `DECISIONS_TOO_LARGE`. Idempotent. Response `{applied?, entries}` of that design. `applied` can never be written here. Throttle 600/h per account.

### 2.5 Reads
`GET` adds `designs: {[designId]: {applied?, entries}}` for the caller's live designs of the room (one query on the state table; a deleted design cascades away) ; `run.decisions` (the P1a column, now unused) stays `{}`. `RoomMatchResponse`, OpenAPI and `packages/api-client` are regenerated. **Photos:** no thumbnail route in P1c (V10); a signed-URL route touches the private bucket, consent and CSP and needs its own security review (9). The sheet shows the box silhouette with its size (parent 3.8 allows it).

## 3. Web: placement

### 3.1 Files (`apps/web/src/editor/match/`)
`matchTypes.ts` (proposal v1 type and a defensive parser: wrong `version`, a non-array, an unknown tier or kind make `null`, never a crash), `match.api.ts` (GET, claim, PATCH, `useRoomMatch`), `matchPlan.ts` (pure planner), `matchPlacement.ts` (pure item builder), `useMatchProposal.ts` (hook), `MatchBanner.tsx`, `sheets/MatchSheet.tsx`. Store: `Sheet` gains `'match'`; actions `applyMatchPicks`, `revertMatch`, `openCatalogForCaptured(id, branch)`; no other store change.

### 3.2 `buildMatchedItem(room, scene, product, object, opts)` (pure)
1. Non-FLOOR anchors (WALL, CEILING): `buildPlacedItem` as today, origin `'MATCH'`.
2. FLOOR: the centre is clamped into the room like `buildPlacedItem` (obstacles, rugs exempt) from the object's **effective pose** (a row tap on an edited object uses its move; `colorHex` is deliberately not carried), then `resolveFloorPlacement` always (a flat room answers `FLAT`, y 0), never `floorElevationAt`:
   - `observedBaseY = object.position.y` (V6). `previous = {levelId}` is derived from it: the raised level whose elevation is within `FLOOR_PLACEMENT.HINT_BAND` of it, `null` (the room floor) when it is within the band of 0, else absent. Without `previous` a crossing edge can only answer `BLOCKED_STRADDLE` (budget 0), and the observation would only break ties.
   - `slideBudget = MATCH_SLIDE_BUDGET` (named constant, 0.05 m, scan noise), `attract: false`, no `from`; `index = createLevelIndex(room)` once per apply; `ignoreStructures` for rugs.
   - `y` and the centre come from the result. A result level more than 0.10 m from `observedBaseY` is refused `LEVEL_MISMATCH` (an object seen on the floor is not put on a podium, nor the reverse).
3. `BLOCKED_STRADDLE | BLOCKED_WALL | BLOCKED_COLUMN | LEVEL_MISMATCH`: `{ok:false, reason}`; nothing is placed. Reasons map to Turkish row notes (5.4).
4. Yaw as the replace flow. A merged curtain run (`entry.place`): the leader is built at `place.x/z` and gets `replacedByItemId`; the other boxes of the run get `capturedEdits.hidden: true` (the schema allows one replacing item per scan only, `index.ts:851`) and no item. `replaceCaptured` (manual replace) is not changed.

### 3.3 `planMatchApply(ctx, picks)` (pure) and the store action
`picks` = list of `{entry, productId}` (a group is its entries, one product). For each pick, in proposal order, on a working scene:
refuse with a reason when the object is no longer in the room, hidden, already replaced, edited (has `move` or `colorHex`; a **row tap** may override that, an automatic apply never), `capturedReplaceRefusal`, the plan quota (`placementLimit - countedPlacements`; `undefined` limit: no apply at all), `buildMatchedItem` blocked, or the incremental `validateEditorScene` shows a new BLOCK (that pick is skipped, the others continue). Result `{scene, placed: [{capturedId, itemId}], skipped: [{capturedId, reason}]}`; the action `applyMatchPicks` commits the scene **once** (one undo step) and returns the plan. A group never half-applies for a quota or anchor reason it can know up front: it is placed member by member and each skipped member keeps its box.

### 3.4 Origin of taps, review state and revert
- Every item the matcher machinery creates has origin `MATCH` (no PLACE event). A **row tap** ("Yerleştir", "Bunu seç", an R1 catalogue pick) also writes decision `accepted` (or `swapped`) in the same batch: the user chose it. The bulk **Tümünü yerleştir** and the automatic apply write nothing: those items stay "Önerildi" until reviewed.
- **Tümünü geri al** (one commit): removes the MATCH items that are not `accepted`/`swapped`, clears their `replacedByItemId`, and un-hides the boxes of a merged curtain run. It keeps accepted items and items with guests (`guestsOf`; a cushion the user put on a matched sofa never vanishes) and the confirmation says how many stay ("{{n}} eşya kalacak: onayladığınız ya da üzerinde ürün olan"). Row-level "Kutuya dön" removes one row's items whatever their state and records `reverted`.
- Ctrl+Z after an apply restores it while the scene is still the applied one (4.1).

## 4. Web: client flow

### 4.1 When things run (`useMatchProposal(designId, editable)`)
- **Off unless** the web flag `VITE_ROOM_MATCH === '1'` (default off) and `room.capturedObjects.length > 0` and the design is editable. The server flag decides the rest: 404 `MATCH_DISABLED` makes the hook inert for the session (no retry, no UI).
- Query `GET /rooms/:roomId/match`, polled every 5 s while the run is QUEUED/RUNNING, at most 5 min, stopped on unmount and on tab hidden (the WebView's visibility events are unreliable, so the cap and the unmount matter); refetched after the editor changes the room.
- **Fresh design** = every item id is in `lighting.defaultSpotIds`, no `replacedByItemId`, and the design's state row (GET `designs[designId]`) has no `applied` and no `entries`. The default spots and doors of a new room therefore do not make a design non-fresh.
- **Auto-apply** (only `AUTO_APPLY_TIERS` entries, today none) runs once per (design, runId) per session, and only when **all** hold: fresh, run READY/PARTIAL and `stale` false, `aiPhase 'idle'`, `autosaveHold 0`, `!dirty`, `!roomSavePending`, no save in flight, `placementLimit` known, the sheet closed. Sequence:
  1. fetch the products of the AUTO entries (`fetchProductsBatch`), plan locally (3.3) and validate; nothing to place: stop, **no claim** (a failed fetch never burns the claim);
  2. claim (2.3). 409 of any kind: do not apply, show the banner (reload when `VERSION_CONFLICT`/`DESIGN_NOT_FRESH`);
  3. **re-check after the claim** that `store.scene` is still the scene the plan was made on (same reference), not dirty, AI idle, no autosave hold; otherwise abort (the claim stays) and show the banner. Then `applyMatchPicks` (one commit) and remember `appliedScene`;
  4. save through `runSave` with an option that never navigates (a quota refusal is a plain failure, no `/plans` redirect) and never reports success on a skipped save: success = `store.version` > the claimed `designVersion`. Failure: `undo()` only while `scene === appliedScene`, else remove exactly the placed item ids (`withoutItems`) and un-hide merged boxes; open the review sheet with "Kaydedilemedi, öneriler incelemeye bırakıldı"; the claim stays, nothing is applied twice;
  5. banner "{{n}} eşya katalogdan yerleştirildi · İncele · Geri al"; "Geri al" = `undo()` while `scene === appliedScene`, else the revert of 3.4.
- A proposal that arrives while the user edits only shows the banner (never auto-applies).

### 4.2 Decisions
Review taps (accept, swap, keep, answer, revert) update local state at once and `PATCH` (debounced 400 ms, batched, failures retried quietly; offline: the local state wins for the session). State comes from the GET (`designs`). "Hiçbiri" is a scene edit (`hidden`), not a decision; it shows an undo toast.

### 4.3 Stale and failure
`stale: true` (the room changed after the run): the banner says "Tarama değişti, öneriler yenileniyor"; the sheet rows are read-only until a fresh run is READY; nothing is applied. A FAILED or PARTIAL-without-proposal run shows nothing (quiet) in the editor; PARTIAL with a proposal behaves as READY and the sheet footer says "Bazı eşyalar için fotoğraf karşılaştırılamadı". An entry whose captured object is gone, hidden by the user or retyped since is dropped silently.

## 5. Web: UI (Turkish strings in `tr.json`, English in `en.json`)

### 5.1 Banner (`MatchBanner`; its status text is a live region that announces state changes only, never each poll; counts sit outside it)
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
Title "Hangisi?", the `reasonTr`, one button per `conflict.alternatives` labelled Davlumbaz / Klima / Avize / Tavan vantilatörü / **Hiçbiri**; **nothing is preselected** (R1 never has a default; for R2 the entry's `default` is shown only as the order, not as a selection).
- Choices are plain buttons (no radio group with nothing checked) with `aria-describedby` on the `reasonTr`.
- R1 (`which-one`, no candidates): Davlumbaz or Klima = decision `answered`, then the catalogue opens in replace mode for that captured object on the slug `matchCategoryForCaptureKey(key)` (never the retype route: it changes the room and makes the run stale). Hiçbiri = `capturedEdits.hidden` on the box (a design change, one commit; not a room change).
- R2 (`members [chandelier, fan]`): Avize hides the fan box, Tavan vantilatörü hides the chandelier box (each one commit), Hiçbiri hides both; the remaining object keeps its normal row.
- A `decided` R1 conflict shows no card (its entry is an ordinary row with the AC or hood candidates, reason "Ocak yok: kanıtlar klima diyor…" from `reasonTr`).

### 5.4 Row notes for blocked picks
`BLOCKED_STRADDLE` "Basamağın üzerine denk geliyor", `BLOCKED_WALL` "Duvar ile basamak arasında sığmıyor", `BLOCKED_COLUMN` "Kolona çarpıyor", `LEVEL_MISMATCH` "Taradığınız yükseklikle uyuşmuyor", anchor refused "Bu ürün bu yüzeye konamaz", `limit` "Plan sınırına ulaşıldı", `edited` "Bu eşyayı siz değiştirdiniz", `blocked` "Yerleşim kuralına aykırı".

## 6. Phone WebView
The sheet and banner are web components: the same code runs in the WebView, using `Sheet`'s phone snaps (the phone sheet opens at the middle snap; rows scroll; touch targets 44 px; the banner sits below the safe-area inset). The apply is the web editor's own and sends no host message; a phone and a web editor on one design are arbitrated by the claim (2.2). The phone **rooms-list status chip** ("Eşleştiriliyor…", parent 3.3) needs native code and is out of scope (9).

## 7. Flags and rollout
Server `ROOM_MATCH_ENABLED` (existing, default false; also the flag of `match-origin-v1`) plus the account feature ROOM_DETECTOR; web `VITE_ROOM_MATCH=1` build flag (default off; ordering: deploy web with the flag on, then enable the server flag). `ROOM_MATCH_AUTO_PUBLIC` does not exist yet (P1d); until then every account that can reach the matcher is a ROOM_DETECTOR test account.

## 8. Tests (all must pass; counts are reported)
- scene-schema: capability list, flag map, `requiredSceneCapabilities` with a MATCH item, enum parse. API unit: `assertMatchOrigin` (flag off new/removal), per-design state merge/validation, `placeEventItems` excludes MATCH, claim guards (pure parts).
- Also (architect 13): a merged curtain run through the real PUT (200, hidden members); a flag-off move of a MATCH item passes; the claim survives a crop purge and a newer run; a user edit during the claim aborts the apply; a save failure after a user edit removes only the placed ids; quota during auto-apply; an old client without the capability header gets 409; R2 hide plus undo is one step; a deleted design's state is gone.
- API e2e `room-match-apply.e2e.ts` (`node apps/api/test/run-e2e-m9.cjs …`, `keyif_m9_e2e`, API 3501, Redis 12; READY runs are inserted through Prisma): claim success, idempotent replay with the same `applyId`, second applyId 409, two parallel claims (one wins), stale run, version conflict, not fresh, claim survives a newer run, a prune and a crop purge, other user's design/room 404, PATCH validation (unknown capturedId, bad state, bad answer, cap), merged GET; the new routes in `room-match-off.e2e.ts`.
- Web unit (vitest): parser; `buildMatchedItem` (height from `resolveFloorPlacement`, observed base 0.15 chooses the podium, blocked straddle, flat room, rug); `planMatchApply` (quota, edited, skip-not-abort, group, curtain run); store actions (one undo step, revert keeps a matched item with guests); hook (auto-apply order claim→commit→save, save failure undoes, 409 shows banner, stale, polling stop); sheet (rows, chips, bulk, Hangisi?, a11y: roles, labels, focus, keyboard).
- Playwright `apps/web/e2e/match-review.spec.ts` with `page.route` mocks, on a **free port** checked with `lsof` and set through `WEB_DEV_PORT` (never 5173/5573/5384/5394): review sheet on phone and desktop, swap, Hangisi?, Tümünü geri al.
- `pnpm lint`, `pnpm typecheck`, scene-engine/scene-schema/api/web/worker unit suites.

## 9. Out of scope (recorded)
Photo thumbnails in the sheet (owner-only signed-URL route with OBJECT_PHOTOS consent, MATCH crops only, 60 s, `no-store`, CSP `img-src` check; needs its own security review); the native rooms-list chip; `kitchen-config` actions; openings (P2); surface items and lights (P3); geometry cards (P4); `T_auto` and `ROOM_MATCH_AUTO_PUBLIC` (P1d); RoomPlan attribute refinement; reading `lighting`/`ceilingAreas` beyond the floor placement.

## 10. For P1d (calibration page)
Needs: `AUTO_APPLY_TIERS` and `T_auto` per family (matcher `params`), whether `approximate` may auto-apply on a fresh design, a labels export from the review decisions (`accepted`, `swapped`, `kept` per object and run) and the owner's side-by-side page. This spec stores those decisions so P1d can read them.

## 11. After the reviews (code, web/editor UX+a11y, security/privacy; `M9-4-P1c-*-review.md`)
- **Removal never orphans guests:** a swap, "Kutuya dön", "Kutu kalsın" and the revert fallback refuse (row note "Üzerinde ürün var") for a matched item that carries guests; the bulk revert keeps them too. A swap that fails to place changes nothing.
- **Polling** is one module poller: it also polls while `stale`, survives a transient error, pauses while the tab is hidden, restarts with a fresh 5-minute cap after a room edit, an apply or a refused claim (`refreshMatch`), and shows "hâlâ sürüyor" when it gives up. Late results for another room are ignored.
- **Auto-apply:** the scene is captured before the product fetch and re-checked before the claim; "Geri al" remembers the scene the apply produced.
- **Review state:** the in-flight PATCH batch stays in the local state until it resolves, batches go in chunks of 64, 4xx is not retried, pending decisions are flushed on unmount. The crop purge clears the design state's `entries` (the claim stays), a room delete drops the rows; `decide` needs a run with a proposal status; reserved ids (`__proto__`) are refused; `user_id` is indexed. The matcher role's lack of any privilege on the table is asserted in `room-match.db-check.ts` (not run here: it needs the role).
- **Accepted, recorded:** `assertMatchOrigin` checks only the global flag, not ROOM_DETECTOR (an account without it could write `MATCH` items; the effect is skipped PLACE stats). A claim whose save never happens burns the design's auto-apply for good (support note).
- **UX/a11y fixes:** answered/hidden question rows say what was answered and can be reopened ("Yanıtı değiştir", "Kutuyu göster", one commit); focus moves to the row heading after an action and into/out of the revert dialog; row buttons carry the row name; one persistent status node announces the banner without counts; a "Göster" button selects the box or item in 3D; cards show "Yaklaşık", direction of the size delta, "Sığmayabilir" and the selected one; revert-all is disabled when nothing can go, says how many are removed and how many stay; the banner stays (no "×") while items await an OK or an auto-apply can be undone; contrast `ink-700`.
- **Not done (listed):** photo thumbnails (9), a persistent rail entry into the sheet beyond the banner, wording rewrites of the chips ("Önerildi" is the owner's word), the two Playwright keyboard/axe additions (focus is unit-tested).
- **Inherited:** typecheck needed two small fixes from the merged LV branch (`RoomView.shapesSupported`, a test import); `pnpm lint` still reports 12 unused-variable errors in `packages/scene-engine` and `apps/mobile` files that came with `feature/lv-8b-editing` (not touched here).

## 12. Owner decisions 2026-11-14 (after the hand-back)
- **Quota:** items with origin `MATCH` do not count against the plan's placement quota: `countedPlacements` (scene-engine) skips them, tested in the engine and in `DesignsService.save` (`assertUser(..., 'design.place', n)`). The abuse limit is `MATCH_PLACEMENT_CAP = 64` MATCH items per design (the planner stops at it, the server refuses more).
- **Origin is earned and stays earned (`assertMatchBacking`, 422 `MATCH_ORIGIN_INVALID {reason}`; review of 8cc06966 applied):** every `MATCH` item of a submitted scene is KEPT or EARNED, at most 64 per design (`cap`). *Kept*: the stored item is the same id, `MATCH`, same product and anchor, and still replaces a scanned object of this room (`replacedByItemId`); moving, rotating, deleting it is free and it survives a missing or superseded run. *Earned* (new item, swapped product, origin changed, link dropped): an account with ROOM_DETECTOR (`account`) and the item replaces a scanned object of THIS room that a READY, PARTIAL or SUPERSEDED run of this room names (entry or merged curtain member; `not-a-scan-replacement`). Detaching an item from its scan therefore ends its exemption, and a manual placement cannot be relabelled `MATCH`. Flag off stays 422 `FEATURE_DISABLED`. A design copy turns `MATCH` into `MANUAL` (so it counts for the recipient). `countedPlacements` is computed on the whole scene and only plain matcher items are taken off. The web maps the code to a text (`apiErrors.MATCH_ORIGIN_INVALID`). Not done: binding the product to the entry's candidates (R1 catalogue picks and swaps would fail), the AI propose paths still count every item (stricter, no bypass).
- **Surface guests (2026-11-15, supersedes "every MATCH item replaces a scanned object" above for guests):** see P3 rule 2 (`M9-4-P3-surface-lights-spec.md`). Review S1/S2 outcomes: an EARNING guest also needs its submitted parent item to be origin `MATCH` (a counted parent buys no free guests; the kept path stays lenient), a guest whose parent fails fails in the same pass, and one host holds at most `MATCH_GUESTS_PER_HOST = 8` MATCH guests (`cap`; the web makes the 9th one MANUAL). A re-parent or anchor change in the editor demotes a MATCH guest unless the new host is a MATCH host whose carrier lists the product.
- **Plan limit no longer gates the apply:** the auto-apply does not wait for `placementLimit`, and the planner has no plan-limit skip (its `limit` reason now means the 64 cap).
- **Worker tests:** `apps/worker/src/pipeline.test.ts` and `usdz.integration.test.ts` fail identically on the base `436d6954` (a fresh worktree, offline install, same commands): `Invalid worker environment` (worker env variables missing), so they are pre-existing and not caused by P1c.
- **Re-review of 8cc06966/a7e719f8 applied:** the backing reuses the already-loaded room document and reads only run proposals (no `take`); an earned item's product must be one of the scan's entry candidates (a merged curtain member shares its leader's; a question entry has none, so the product's category must be one of the question's classes); the kept path compares the stored edit's scanned object; the refusal lists `details.itemIds`; the editor demotes the listed items to MANUAL and saves once more (a quota refusal then follows the normal quota path); an ordinary `replaceItem`/family swap of a matcher item sets MANUAL (a swap among the candidates goes through the review sheet and keeps MATCH); `countedPlacements` and `placeEventItems` compute the default-spot exemption over non-MATCH items.
- **Review of cf996e90 applied (no bypass found):** one refusal now lists every failing item (unlinked, wrong product, no ROOM_DETECTOR) so the single demote-and-retry converges; an entry without candidates (a question, a box that stays) and a merged curtain member's scan earn nothing (those picks are the user's own placements; the category-class check was removed); remount and ceiling-fallback swaps set MANUAL like `replaceItem`; the demotion tells the user (`editor.match.demoted`); the runs query is capped at 10. Open (owner/UX): a colour or size family swap of a matcher item becomes a counted placement and is only checked at save; the demotion is a history entry; the locked-room recheck in save() does not repeat the scan-in-room check (the next save demotes).
