# OC-16b: a failed run can be retried (spec, rev 2); stored captures for a product deferred (B2)

Date 2026-12-13. Status: rev 2 after the architect review (APPROVE WITH CHANGES) and the owner's decisions of 2026-12-13.
Line numbers are at HEAD 7ae61496c (clean tree). Anything marked **(to verify)** has not been read or run yet. Drafted by a
planning sub-agent; orchestrated and recorded by Claude.

**Launch scope (owner, 2026-12-13).** Only Problem 2 (§4) ships for the 25 Dec launch. Problem 1 (§3, "Bu ürün için
kullan") is **deferred to after the launch** as B2 in `OC-BACKLOG.md`; its text is kept below for that work, marked
"Deferred (B2)", and none of its code is written now. N1/N2 (§5) are not added now. Everything tagged **[B2]** below belongs
to the deferred part.

**Source.** Owner phone test 2026-12-13 of OC-15 P2 (9ed8bb3b3, `OC-15-p2-capture-to-model-spec.md`):

1. "Stored photos can't be selected." The screen lists `Çekim bitti: 10 kare kaydedildi.` (and 6, 5) with only "Sil".
2. The 12-frame capture was uploaded (set `8ad5cbcf…`, 19:25) and started. The run then FAILED with `AI_PROVIDER_AUTH`
   and the row vanished, so the phone offers no retry. (The test-stack key has since been fixed: a later run on the same
   product reached READY at 20:04.)

JS only: no native, server or schema change.

## 0. Rules that apply

- Workflow (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push.
- Rule 22 / rule 29: a new vendor-build sentence is not shown before the owner reads it. Problem 2 uses only approved keys
  (§5), so it needs no hold constant. ([B2] would add one, because `PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED` is already
  `true`, `unreadSentences.ts:44`.)
- OC-15 P2's shared in-flight guard (`photoBusy()`) and consent rules hold: the failed row sits behind the same consent
  gate as the pending row (`consent.state === 'granted'`; the vendor build's consent is always PRODUCT_PHOTOS, the test
  build's is scanFrames until a product is picked), and every retry path goes through the guard.
- CLO (c) unchanged: no AI call. Uploads stay the vendor's explicit "Yükle".

## 1. Facts (verified in code)

**Problem 1: unbound finished rows [B2, deferred]**

1. A row shows when the capture is bound and pending, or (vendor build only) when it is unbound and has no native
   `productId` (`GuidedCaptureScreen.tsx:1078-1079`). An unbound row prints `guided.result.finished` and offers only
   `removeFinished` (`:1130-1137`). Unbound means the native entry has no `productId` (`depthCapture.ts:398-403`): the
   capture was taken without a product, or by the pre-P2 build.
2. **The stills are there for every finished guided capture, product or not.** `listStills` reads `manifest.json`
   frames whose `image.file` is `NNN.jpg` (`ProductDepthCaptureStore.swift:867-901`). It needs no product and no P2 field.
   The manifest v2 writer has written `role`, `target`, `image.file`, `sharpness`, `auto` and `transform`, and refused
   frames without them, since OC-12 S4R-1 (bf97b2785, 2026-11-26; `ProductDepthCaptureStore.swift:361-398`). So
   pre-P2 guided captures list in the grid: the face comes from the manifest, the azimuth from the transform about the box
   (`reviewStills`, `GuidedCaptureScreen.tsx:199-207`).
   - Edge: a row whose `role`/`target` falls outside today's vocabulary is dropped by `stillOf` (`depthCapture.ts:622-636`).
     A capture can then list **zero stills**, and the grid has no empty state. §3.1 step 3 covers that.
   - The bridge functions are in the P2 native binary. Without them `productCaptureStillSource()` is null, and the line
     is `review.prepareFailed` (UNSUPPORTED).
   - Phone retention is 14 days (`ProductDepthCaptureStore.swift:39`).
   - (to verify on device) The owner's 10/6/5-frame captures open in the grid. A 5-frame capture may lack a required
     view: the grid then says so, and "Bir fotoğraf daha çek" appends. Without a saved AR map, the append shows the
     approved `skeleton.appendFailed.NOT_FOUND`.
3. `openReview` has no guard of its own (`:758-775`). `photoBusy()` (`:463`) covers pending, start, run, upload and
   startModel. The replace warning's "Devam et" calls `start(true)`, which opens the camera (`:1123`).
4. A replace warning is asked only for a live run (`preflight` → `canCancel`, `:719-726`). A set without a run is
   replaced silently (P2 §2.5).

**Problem 2: started-then-failed runs**

5. `isPendingCaptureProduct` is `startedAt === null` (`captureProduct.ts:141-142`). After the start's 201,
   `markCaptureStarted` (`GuidedCaptureScreen.tsx:804`) hides the row for good.
6. Server: `AI_PROVIDER_AUTH` maps to `CONFIGURATION`, then `FAIL_ROUND` with a 30-minute pause
   (`run-state.ts:334,386-387`). A first round with no rendered version ends FAILED (`run-store.ts:806-839`). The runner's
   `pauseClaims` also pauses starts, in memory (`photo-model.runner.ts:1322-1331`, `photo-model.pause.ts:15-19`). So a
   start in those 30 minutes answers 503 `PHOTO_MODEL_PAUSED` (`photo-model.service.ts:213-215`), which the phone maps
   to `generic` (the `startFailed` line, `photoModel.api.ts:105-107,287`).
7. The phone never sees `AI_PROVIDER_AUTH`: `vendorReasonOf` turns every `AI_*` code into `SERVICE_UNAVAILABLE`
   (`vendor-projection.ts:84-87`). Retry rules must be written over `VENDOR_RUN_REASONS` (`:44-52`).
8. **A FAILED run can be restarted on the same set.** Failing a round does not touch the set: `liveSetOfProduct` reads
   only `capture_evidence` (`product-photo-set.service.ts:155-162`). The purge deletes only the run's prefix
   (`photo-model.sweep.ts:20-30`). `PREVIOUS_RUN_ENDING` applies only after CANCELLED/EXPIRED (`run-store.ts:1043-1056`).
   The start does count toward the 3-per-product and 10-per-vendor daily cap, failed runs included (`run-store.ts:346-347`).
   `PRODUCT_CAPPED` (spend) refuses.
9. `pendingRowAction` already returns `retry` for an ended run that is ours: it starts again when our set is still live,
   else it re-uploads (`photoModel.api.ts:407-420`). The only thing missing is the row (fact 5).
10. **No existing UI offers the retry on the phone.** `PhotoModelResult` shows the FAILED status and reason lines only.
    Its hand-off button is for READY/WAITING_ANSWER only (`PhotoModelResult.tsx:29-45,58-75`). The web panel does offer
    "start" when `canStart && !inReview` (`PhotoModelRunCard.tsx:153-170`), but the phone cannot reach the panel from a
    FAILED run. The phone therefore needs its own retry.
11. The run view has no set id. Two captures bound to one product both pass `runTime >= since`. The binding does not
    keep the run id either; today "ours" compares the phone's `setUploadedAt` with the server's `createdAt`, whose real
    gap is only the start round trip, so a phone clock slightly ahead of the server hides the run.
12. `markCaptureSetUploaded` keeps an old `startedAt` (`captureProduct.ts:113-120`). A re-upload after a failed run,
    followed by a refused start or an app kill, leaves a binding that is neither pending nor "ours" (the FAILED run
    predates the new upload): no row at all.

Each retry spends one of the product's 3 runs a day (fact 8); a failed round is unbilled (`run-state.ts:348-351`).

## 2. Changes by file (launch scope: Problem 2 only)

| File | Change |
|---|---|
| `captureProduct.ts:140-142` | add `isStartedCaptureProduct(b) = !!b && b.startedAt !== null` |
| `captureProduct.ts:14-44,104-130` | binding gets `runId: string \| null`. `bindingOf` reads it as the string when it is a non-empty string and as **null otherwise (absent, null or malformed), without dropping the binding and without flagging the map corrupt** (`:42` drops a whole binding for any other malformed field; `runId` must not). The new-binding literal (`:107`) and `markCaptureSetUploaded` (`:117`) write `runId: null` explicitly. `markCaptureStarted(owner, id, runId, at?)` writes it. `markCaptureSetUploaded` also resets `startedAt` to null (§4.6) |
| `photoModel.api.ts:394-420` | extract `runIsOurs(binding, run)` and use it in `pendingRowAction`; add `failedRunAction` and `failedReasonAction` (§4.1). `runIsOurs`: when `binding.runId` is set, ours iff `run.id === binding.runId`; otherwise (a binding made before this change, such as the owner's) the time test of today, with a 120 s tolerance on `since` (phone clock vs server `createdAt`). `runId` is optional in the `Pick`, so callers with older shapes still type-check |
| `PhotoModelResult.tsx:18-23` | export `reasonLine` as `photoModelReasonLine` |
| `PhotoModelResult.tsx:47-75` | optional `onRetry`: when `run.status === 'FAILED'` and `onRetry` is set, a secondary `photo-model-retry` button with `guided.retry` |
| `GuidedCaptureScreen.tsx` | §4: state `:447`; new `readFailedRuns` + its effect and a focus effect (all above `if (!enabled) return <Redirect>`, `:514`); poll end `:505-510`; `showRun` `:782-785`; `startModel` `:803-807,816-820`; `uploadReview` `:885`; `continuePending` `:949-970`; new `retryFailed` after `:977`; filter `:1078-1079`; rows `:1128-1139`; result `:1163-1165` |

No i18n, `unreadSentences.ts`, API, package or native change. [B2] adds the hold constant, N1/N2, `useStored`, the
`replaceWarn` union and the `:1106` disable; `replaceWarn` stays boolean now.

## 3. Problem 1: "Bu ürün için kullan" — Deferred (B2)

**Not in the launch scope** (owner, 2026-12-13; `OC-BACKLOG.md` B2). The text below is kept unchanged for that work and
is not implemented now. When it is picked up, the architect's points 1, 4 and 7 of the 2026-12-13 review (not repeated
here) apply to it, and rebind stays with it.

### 3.1 The row

The vendor build shows a stored row (unbound: `!row.binding && !row.entry.productId`) as today: `guided.result.finished`
and "Sil". In addition:

- **A product is chosen and the sentences are released** (`product && STORED_CAPTURE_SENTENCES_RELEASED`): a primary
  button `guided-use-<captureId>`, N1 `storedRow.use`, before "Sil". It is disabled when `busy || pendingBusy ||
  uploading || starting || startingModel || !form`. `!form` means the size fields are partly filled
  (`guidedFormOf` null).
- **No product chosen and released:** one ink-700 line N2 `storedRow.pickFirst` under the text. No button.
- **Not released:** as today (Delete only). The test build is unchanged (it never lists unbound rows, `:1078`).
- **Rebind** (wrong product picked): a row with `!row.entry.productId && binding && binding.setUploadedAt === null &&
  binding.startedAt === null && product && binding.productId !== product.id` shows the pending row's text and "Aç",
  plus N1. Captures shot for a product (native `productId`) are never offered for another product.

### 3.2 `useStored(captureId, replaceAccepted = false)`

1. Return unless `ownerKey`, `product`, `form` and `consent.state === 'granted'`, and unless `!photoBusy()`. Capture
   `chosen = product`. Set `pendingInFlight.current = true` and `setPendingBusy(true)`, then `closePhotoFlow()`.
   Everything below runs inside try/finally, which resets both.
2. Unless `replaceAccepted`: `preflight(chosen.id)`. `stop` → its line; return. `warn` →
   `setReplaceWarn({ kind: 'use', captureId, productId: chosen.id })`; return.
3. `source = productCaptureStillSource()`. Null → `review.prepareFailed` {UNSUPPORTED}. Otherwise `stills =
   await source.list(...)`: a throw → `review.prepareFailed` with its code; **zero stills** →
   `review.prepareFailed {code: 'NO_STILLS'}`. Either way, return. Nothing is bound in this step.
4. Size, same rule as `start` (`:741-744`): `form.declared && sizeChanged(chosen.listed, form.declared)` →
   `saveProductSize`. On failure: `errors.sizeSave`; return. With no declared size, nothing is sent; a later 409
   PRODUCT_SIZE_REQUIRED takes the existing `size` path (`:840-849`).
5. `await setCaptureProduct(ownerKey, captureId, { productId: chosen.id, productName: chosen.name }).catch(() => undefined)`.
   A failed write still opens the grid, as P2 does (`:653`).
6. `if (mounted.current) await openReview(captureId, bound)`, then `void refresh()`. While the grid is open the row is
   hidden (`review.captureId`, `:1079`). After that it is the normal pending row (P2 §2.4).

### 3.3 Replace warning

`replaceWarn` becomes `null | { kind: 'start' } | { kind: 'use'; captureId: string; productId: string }` (`:437`).
- `start` sets `{ kind: 'start' }` (`:739`).
- The card (`:1120-1126`) is unchanged visually. "Devam et" calls `start(true)` for `start`, and for `use` calls
  `useStored(captureId, true)`, but only if `product?.id === productId` and the row still exists. Otherwise it closes the
  card.
- "Vazgeç", `pickProduct` and "Ürünü değiştir" set it to `null`.

### 3.4 Guard and races

| Case | Behaviour |
|---|---|
| Double tap "Bu ürün için kullan" | the `pendingInFlight` ref: the second call returns at step 1 |
| "Çekime başla", a pending row, an upload or a start while `useStored` runs, or the reverse | `photoBusy()` both ways; buttons disabled by `pendingBusy` |
| "Ürünü değiştir" during step 2-5 | button disabled while `pendingBusy \|\| uploading \|\| startingModel` (`:1106`); the flow binds `chosen` anyway |
| "Sil" on the row mid-flow | disabled by `pendingBusy` (`:1135`) |
| Screen unmounted mid-flow | the binding may still be written (the row is pending next time); `openReview` is skipped by `mounted` |
| `refresh` mid-flow | binding written before `openReview`; the row is hidden by `review.captureId` |
| Append cap | unchanged: the grid's 40-still cap (`:931`) and the 12-selected cap (`mergedChoices`) |
| Model in review, gate closed, service down | `preflight` lines (`:719-726`); nothing bound |

## 4. Problem 2: a failed run gets a row and "Tekrar dene"

### 4.1 `failedRunAction(binding, state): 'again' | 'photos' | 'none' | null` (photoModel.api.ts)

The function returns null unless all of these hold: `binding.startedAt !== null`, `state.run?.status === 'FAILED'`,
`run.createdAt` is readable, and `runIsOurs(binding, run)`. CANCELLED and EXPIRED runs are not listed: they mean the
vendor cancelled, the photos were replaced, or the photos expired. When it does not return null, the action comes from
the run's reason (`failedReasonAction(reason)`, also used to decide whether the result section shows the button, §4.4):

| `run.reason` (vendor word) | Action | What "Tekrar dene" does |
|---|---|---|
| `SERVICE_UNAVAILABLE`, `COULD_NOT_RENDER`, `INTERNAL`, `NOT_READY`, `PHOTOS_CHANGED`, null, any other | `again` | `continuePending`: `pendingRowAction` returns `retry`. Our set still live → `startModel` on the same set; else the grid. NOT_READY then gets the server's specific `size` or `slotsMissing` answer through the existing paths |
| `COULD_NOT_BUILD`, `PHOTOS_UNREADABLE` | `photos` | the grid (`openReview`), so other or clearer stills are chosen; "Yükle" (`replace=true`; no live run, so nothing is cancelled) then starts |
| `PRODUCT_LIMIT` | `none` | no button: the reason line says to ask the team |

**Changed by OC-27 (owner, 2026-12-20; `OC-27-upholstered-fidelity-spec.md` §3.1):** `COULD_NOT_BUILD` is now `again`
(same photos, through `pendingRowAction`), because its released sentence no longer blames the photos. Only
`PHOTOS_UNREADABLE` stays `photos`.

### 4.2 Reading the runs (`readFailedRuns`, not inside `refresh`)

`refresh` runs after every storage write, so the run reads are kept out of it (architect, optional point taken):

1. `readFailedRuns(rows)` takes the finished rows (native list) whose binding `isStartedCaptureProduct`. Group them by
   `productId` and keep the binding with the newest `setUploadedAt` (fact 11). Take at most 5 products, newest first.
2. For each product, call `getPhotoModelRun(productId)` in parallel. A read that is not `ok` gives no row (silent: the
   list is never blocked or decided on a failed read).
3. The result **replaces** `failed: Record<captureId, { action: 'again' | 'photos' | 'none'; run }>` (never merged). It is
   applied only when `failedGen.current` is unchanged since the reads began (§4.5).
4. When it runs (only while `consent.state === 'granted'`, the pending row's gate): from one `useFocusEffect` whose callback depends on a key of
   the started bindings (`captureId:productId:setUploadedAt:startedAt:runId`), so it covers mount, every return to the
   screen (from the panel) and any change of a started binding (a start's mark); when the result poll stops on FAILED
   (`:505-510`, `end.kind === 'stopped'`, which today returns early); and after `retryFailed` ends (a bump of a counter in
   the same dependency list), and after every `continuePending` and `uploadReview` (their `failedGen` bump drops reads in
   flight, so they are made again). A capture list with no started binding reads nothing, so existing flows make no extra call.
5. All new hooks sit above `if (!enabled) return <Redirect>` (`GuidedCaptureScreen.tsx:514`), as the rules of hooks need.

### 4.3 The row

`finishedRows` (`:1078-1079`) also lists `row.binding && isStartedCaptureProduct(row.binding) && failed[captureId]`, unless
`captureId === review?.captureId` or `captureId === modelFor?.captureId` (the result section shows that one, §4.4).
**A pending binding wins over a stale failed entry**: the row kind is pending when `isPendingCaptureProduct`, failed only
when the binding is started and `failed[captureId]` exists. Only approved keys are used (§5):

- line 1: `row.binding.productName` (semibold; left out when empty). This is data, not a sentence;
- line 2: `photoModel.run.FAILED` ("Model hazırlanamadı.");
- line 3: `photoModelReasonLine(run)` (`run.reason.*`, or `run.reason.unknown`; none without a reason);
- buttons: unless the action is `none`, `guided-failed-retry-<captureId>` with `guided.retry` ("Tekrar dene"); then "Sil"
  (`removeFinished`; it deletes the phone copy and the binding, never the server set). Both are disabled like the
  pending row's (`:1133-1136`).

**Both builds.** The test build lists bound captures (`:1078`), so a started, bound capture whose run FAILED shows the
failed row there too, exactly as the pending row does. The vendor build is the launch target; the test build (test stack
only) gets the same row for free. Test 17 covers it.

### 4.4 `retryFailed(captureId, run)` and the same-session result

- **Guard change:** `continuePending` takes `(captureId, binding)` instead of a `FinishedRow` (`:949`); its body moves
  into `continueWith(captureId, binding)`, which assumes the guard is held. `continuePending` takes the guard
  (unchanged behaviour) and calls it.
- `retryFailed(captureId, run)`:
  1. (New guard user.) Return unless `ownerKey` and `!photoBusy()`. **Take the guard synchronously** (`pendingInFlight = true`,
     `setPendingBusy(true)`) before any await, so a double tap cannot pass. Bump `failedGen` and drop `failed[captureId]`
     (optimistic).
  2. Read the binding fresh (`getCaptureProduct`): `finished` is refreshed only after `markCaptureStarted` (`:804-807`),
     so the in-memory row may be stale. No binding → stop. `action = failedRunAction(binding, { run }) ?? 'again'`
     (`again` asks the server through `pendingRowAction`, so it is safe whenever the run turns out not to be ours);
     `none` → stop.
  3. `closePhotoFlow()`. `again` → `continueWith(captureId, binding)`. `photos` → `openReview(captureId, binding)`.
  4. `finally`: release the guard and re-read the failed runs (§4.2 step 4). A refused start (PAUSED, day limit) leaves the
     run FAILED, so the row comes back; a started run is live, so it does not.
- `startModel` passes the run id to `markCaptureStarted`: `answer.state.run?.id ?? null` on `started` (`:804`), `live.id`
  on the RUN_EXISTS-ours path (`:817`). That path's "ours" test changes (code review): when the binding has a `runId`,
  the live run is ours only if `live.id === binding.runId` (a retry after a run started on the web must not bind the
  capture to that run); without a `runId`, the old test stays (we started, or the run was made at or after our upload).
- `modelFor` becomes `{ productId, captureId: string | null, poll }` (`:447`). `showRun(productId, captureId, run)`
  (`:782-785`) is called with the capture from `startModel` (`:806,819`), and `continueWith`'s poll path sets it too.
- **Same session** (decision, architect's optional point): `PhotoModelResult` (`:1163-1165`) gets `onRetry` when
  `modelFor.captureId` is set, `modelRun?.status === 'FAILED'` and `failedReasonAction(modelRun.reason) !== 'none'`. It
  calls `retryFailed(modelFor.captureId, modelRun)`, which reads the binding fresh (step 2). The alternative (show the
  failed row also for `modelFor`'s capture and drop `onRetry`) was not taken: the owner asked for the retry in the result
  itself, and it would print "Model hazırlanamadı." and the reason twice (card and row). The fresh read in `retryFailed`
  removes the stale-binding risk the architect raised, so the button needs no async state of its own.

### 4.5 Races and refusals

| Case | Behaviour |
|---|---|
| Old reads land after a retry started a new run | `failedGen` bumped at `retryFailed`, `startModel`, `uploadReview`, `continuePending`; stale results dropped |
| Two reads of one generation answer out of order | a per-call sequence (`failedSeq`): only the latest call's answer is applied |
| Retry tapped twice | the guard is taken synchronously in `retryFailed`; `photoBusy()` (`pendingInFlight` / `startModelInFlight`) |
| Retry within 30 min of a `CONFIGURATION` failure | 503 `PHOTO_MODEL_PAUSED` → `generic` → `startFailed` line with the code; the run is still FAILED, so the row stays |
| 4th run of the day | `errors.dayLimit` (`:831`); row stays |
| Our set expired or was replaced meanwhile | `pendingRowAction` → `upload` → grid (phone copies kept 14 days) |
| A newer run of the product made elsewhere (web panel) | the GET answers the live or newest run. Live → no row. A newer FAILED run: with `runId` set it is matched by id, so it is not ours → **no row**. A binding without `runId` (made before this change) is still decided by the time test, so a FAILED run newer than our upload reads as ours; "Tekrar dene" then asks the server through `pendingRowAction`, whose set check decides start or upload |
| Two captures of one product | only the newest `setUploadedAt` is read (§4.2) |
| A pending binding and a stale failed entry (e.g. right after a `photos` re-upload) | only the pending row (§4.3) |
| PRODUCT_LIMIT | no button; "Sil" only |

### 4.6 A new upload starts the binding over

`markCaptureSetUploaded` sets `setUploadedAt`, `setId` and resets `startedAt` and `runId` to null; `uploadReview` then
calls `refresh()` so the in-memory row is pending in the same session (not a stale failed row). A capture whose
photos were uploaded again (the `photos` path, or `again` when the set was gone) is then an ordinary pending row until
its start's 201. If that start is refused or the app is killed, the row (R15, "Aç") stays, and `pendingRowAction`
answers `start` on the new set. The R15 text says "fotoğraflar yüklenmedi" for a set that was uploaded but not started.
That is P2's existing wording for this state and is not changed here.

## 5. Strings

Problem 2 uses only approved keys, all in the vendor-build list the owner read on 2026-12-13
(`objectCaptureVendorBuild.test.tsx` snapshot): `guided.retry`, `guided.delete`, `pendingRow*`, `pendingOpen`,
`photoModel.run.FAILED`, `photoModel.run.reason.*` (including `.unknown`), `photoModel.startFailed`, `errors.dayLimit`,
`review.prepareFailed`. It adds **no** new sentence: no tr/en change, and the snapshot passes unchanged.

- The owner should still see the composition of the failed row (product name / `run.FAILED` / reason / "Tekrar dene").

**[B2, deferred] New, for owner approval** (vendor build; to be held by `STORED_CAPTURE_SENTENCES_RELEASED = false` until
read). Not added now.

| Key | tr | en |
|---|---|---|
| N1 `objectCapture.storedRow.use` | Bu ürün için kullan | Use for this product |
| N2 `objectCapture.storedRow.pickFirst` | Bu çekimi kullanmak için önce yukarıdan ürünü seç. | To use this capture, choose the product above first. |

- [B2] N2 is optional. Without it, a stored row with no product chosen stays as today.
- [B2] Add `'storedRow'` to `VENDOR_KEY_PREFIXES` (`objectCaptureVendorBuild.test.tsx:362-382`) and update the snapshot in
  the implementing commit.

## 6. Tests

`objectCaptureCaptureProduct.test.ts`: `runId` read back; old entries without it read as null; **a malformed `runId`
(number, empty string, object) reads as null, the binding is kept and nothing is moved to `.corrupt`**; the new-binding
literal and `markCaptureSetUploaded` write `runId: null`; `markCaptureSetUploaded` resets `startedAt`/`runId`.

`objectCapturePhotoModelApi.test.ts`, `describe('pending row (B2)')` (`:338`):

- `pendingRowAction` cases unchanged after the `runIsOurs` extraction.
- `failedRunAction`:
  - FAILED and ours: SERVICE_UNAVAILABLE / INTERNAL / null → `again`; COULD_NOT_BUILD / PHOTOS_UNREADABLE → `photos`;
    PRODUCT_LIMIT → `none`;
  - null for: `startedAt` null, a live run, CANCELLED, EXPIRED, an unreadable `createdAt`, a run older than
    `setUploadedAt`, a run whose id differs from `runId`.

`objectCapturePhotoFlow.test.tsx`: tests 1-8 are **[B2, deferred]** (kept for the numbering the review cites). New
`describe('OC-16b failed runs')`:

1-8. [B2] Unbound row, use, replace card, preflight stop, zero stills, size PATCH, guard, rebind — deferred.
9. Failed row: started binding, GET run FAILED and ours, SERVICE_UNAVAILABLE. Expect the product name, `run.FAILED`,
   the reason and "Tekrar dene". Tap → run and set read → our set → `startPhotoModel`; started → the row goes, and the
   binding's `runId` is the new run's.
10. COULD_NOT_BUILD → "Tekrar dene" opens the grid, with no start. PRODUCT_LIMIT → no retry button.
11. No row for: a FAILED run older than our upload, a live run, a failed read, CANCELLED. Two captures of one product:
    one read, newest only.
12. Same session: poll ends FAILED → `photo-model-retry` → `startPhotoModel`. With PRODUCT_LIMIT, no button.
13. Stale: the retry starts, then an older read (FAILED) resolves → no failed row.
14. Start answered `generic` PHOTO_MODEL_PAUSED → `startFailed` line; after the closing re-read the row is back.
15. §4.6: a `photos` retry uploads (set mark written), then the start is refused. The binding has `startedAt` null and a
    pending row. The next "Aç" starts on the new set.
16. `runIsOurs`: `runId` match/mismatch decides regardless of times. Without `runId`, a run 60 s "older" than
    `setUploadedAt` is ours (tolerance), and one 10 min older is not. (In `objectCapturePhotoModelApi.test.ts`.)
17. The test build: a started, bound capture whose run FAILED shows the failed row.
18. (architect a) RUN_EXISTS for our live run: the binding gets `startedAt` and `runId = live.id`.
19. (architect b) A pending binding and a stale failed entry: only the pending row.
20. (code review) RUN_EXISTS with a started binding whose `runId` differs from the live run: the start-failed line, no
    poll, the binding keeps its `runId`.
21. (code review) Two reads of one generation: the older read answers last (WORKING) → ignored, the failed row stays.

Rewrite `:692` ("a started capture has no row; an unbound pre-P2 capture only Sil") so the started capture's GET returns
a live run (no row). Tests that list no started binding make no extra `getPhotoModelRun` call (§4.2 step 4).

`PhotoModelResult`: `onRetry` renders only for FAILED.

`objectCaptureVendorBuild.test.tsx`: unchanged; its snapshot must pass without `-u` (no new key).

Checks: `pnpm --filter @keyif/mobile typecheck`, jest (the files above plus the whole mobile suite). The mobile package
has no lint script.

## 7. Estimate and device check

- Problem 2 only: code about 150 lines (screen 100, api 30, binding store 10, result 10). Tests about 250 lines.
- JS only: it rides on the current native binary.

**Device check.** The owner's 12-frame capture (set `8ad5cbcf…`) cannot show the failed row: a later run on the same
product reached READY (20:04), and the GET answers that newest run, which is live (READY), so there is no row. Problem 2
therefore rests on the jest tests (§6: 9-19).

A device check on a **different** product needs a run that FAILED there. Per the API code, a first round that ends with
no rendered version ends FAILED (`run-store.ts:806-839`): e.g. a provider configuration error (`AI_*` →
SERVICE_UNAVAILABLE, which also pauses every start for 30 minutes, `run-state.ts:334,386-387`) or a render worker error
(`RENDER_FAILED`, `BLENDER_UNAVAILABLE`, `WORKER_TIMEOUT` → COULD_NOT_RENDER, `vendor-projection.ts:61`). Producing one
means an ops change on the test stack for one run (e.g. the render worker unreachable) **(to verify)**; it needs the
owner's go and is **not done** here. With such a run: open the guided screen, the capture shows product / "Model
hazırlanamadı." / reason / "Tekrar dene"; "Tekrar dene" restarts on the same set (no re-upload) and uses one of today's 3
runs.

[B2, deferred] Choose a product, then tap "Bu ürün için kullan" on the 10-frame stored row. The grid opens, then Yükle,
start and poll.

## 8. Open questions for the owner

None for Problem 2. [B2] questions (N1/N2 wording, old captures under the product-photos consent) were answered on
2026-12-13 and are recorded in `OC-BACKLOG.md` B2.
