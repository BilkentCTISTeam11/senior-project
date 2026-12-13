# OC-08 — Capture AI in the API: pre-check, judge, re-shoot advice

Status: spec rev 2 (2026-11-14), after the architect review of rev 1 (what it changed is at the end). Depends on
OC-04 (AiClient capture features), OC-05 (evidence), OC-07 (repair children), all built. The user interface is OC-09
and OC-06; the photo route's build job is OC-10.

## Goal

Owner decision 5 and rules 7 to 10 (`OC-00-plan.md` §2): every vendor model still goes to an admin, but with an AI
score, a short note and before/after images, and the vendor gets a specific instruction when a re-shoot would help.
Before a shoot, one or two photos tell the vendor which route fits the product and what to prepare. Claude is called
only from the API: the worker parses hostile files and never gets the key.

## What the code gives us today (verified 2026-11-14)

- The API only adds jobs to BullMQ and consumes none; it never hears a worker job finish. The worker writes
  `assets_3d` with `pg`; clients poll. The API's own background work is three in-process timers with database claims
  (`CaptureEvidenceSweep` is the template: off under `NODE_ENV=test`, tests call `runOnce`, `FOR UPDATE SKIP LOCKED`).
  Production Valkey has no persistence, which is why scan repair already needs a database reconciliation sweep.
- `AiClient.generate`: `capture-precheck` (Haiku, 2048 output tokens, schema required, effort low), `capture-judge`
  (Opus, 6000, schema required, effort low or medium). A call needs a UUID v7 `vendorId`, no `userId`, `timeoutMs` of
  at most the lease TTL minus 5 s (115 s by default), an `operationId` matching `^[a-zA-Z0-9_-]{1,128}$`, at most 20
  images, 48 blocks, 2 cached images, 12 MiB of base64 and 80 000 prompt tokens. Capture is off while either capture
  ceiling is 0. Without a lease passed in, the client takes `vendor:<id>`; a second call for that vendor gets
  `AI_BUSY`. A timeout, a 5xx or a broken stream is booked at its worst case. Nothing calls these features yet.
- The provider's structured output takes closed objects only; `minimum`, `maximum` and `maxItems` are stripped, so
  ranges hold only at parse.
- There is nowhere to keep an AI result: `ai_calls` is a cost ledger, assets have no score or note.
- Evidence: `forAsset` and `readFrames` return a scan's live frames (1 to 12 JPEG, at most 1280 px, each with its
  byte size and sha256). A set dies on approval of the root or a child, a newer upload for the asset, withdrawal by
  the vendor, withdrawal of consent, product deletion and after 30 days. Evidence arrives after the model upload and
  may arrive after the worker has finished.
- Renders: a before manifest (six views, 256 px PNG) exists only for a scan root that passed validation, with Blender
  on and `S3_REVIEW_BUCKET` set; a repair child has before and after. A root rejected by validation has none (also
  when a repaired child was made from it), and `S3_REVIEW_BUCKET` is in neither the env schema nor the ops docs. The
  API can presign review objects but not read them; `repairReviewMetadata` binds each key to its asset, phase, view
  and sha.
- A vendor learns of a rejection by polling `rejectionReason`: the worker's `{"issues":[{code,params}],"text"}`,
  localised through `assetIssues.<CODE>` (unknown codes print the generic "failed validation" sentence), or an
  admin's free text. No mail or push for assets. There is no shared list of codes, and four codes the worker emits
  have no translation.
- Consent: M9's grant checks the latest version, the text's sha256, refuses draft texts in production, locks, and
  writes a `consent_evidence` row; it is customer-only and behind the `ROOM_DETECTOR` flag. The evidence upload
  writes an `OBJECT_CAPTURE` row from a bare version number and bypasses all of that. Every text in
  `packages/legal` is a draft without an effective date, so nothing is grantable in production today. No endpoint
  serves legal texts and neither client depends on `@keyif/legal`.

## Until the consent text is approved, this is dark in production

No vendor can grant `OBJECT_CAPTURE` in production before a non-draft text with an effective date is in the deployed
image. Until then there is no evidence, no judgement and no pre-check there. Development and the owner's own data
are not affected.

## Parts

### 1. The judge

**No queue.** A `CaptureJudgeRunner` in the API, built like `CaptureEvidenceSweep`: a timer (15 s) that enrols and
claims rows of `capture_judgements`. No producer in the worker, nothing lost when Valkey restarts, no consumer
started in a hundred e2e suites; tests call `runOnce`.

**Table `capture_judgements`:** `id`, `assetId`, `rootAssetId`, `evidenceId`, `trigger` (`AUTO`, `ADMIN`),
`requestedById`, `status` (`PENDING`, `DONE`, `SKIPPED`, `FAILED`), `skipReason` (`ASSET_DECIDED`, `NOT_REVIEWABLE`,
`EVIDENCE_GONE`, `SUPERSEDED`), `failureCode`, `promptVersion`, `inputsHash`, `operationId`, `attempts`,
`nextAttemptAt`, `leaseUntil`, `leaseToken`, `score`, `layout`, `detail`, `materials`, `flaws`, `advice`, `noteTr`,
`model`, `aiCallId`, `createdAt`, `finishedAt`. Indexes: one `PENDING` row per asset (partial unique); one `AUTO` row
per (asset, evidence set, prompt version). Deleted with the asset. It holds no personal data (below).

**Enrolment** (insert `PENDING`, conflict ignored) of an asset that is in `ADMIN_REVIEW`, a vendor scan, of a live
product of an approved vendor, with a live evidence set at the required consent version and a valid render manifest,
whose lineage has settled, without an `AUTO` row for this evidence set and prompt version, and under the day's caps:
10 judgements per vendor and 3 per product per UTC day (the rest wait), 3 admin re-judges per asset. Budget and the
`CAPTURE_JUDGE_ENABLED` switch are not skips: while either says no, nothing is enrolled or claimed and `PENDING` rows
wait. A worker-rejected scan has no renders and gets no judgement in v1.

**One judgement per lineage.** A root with no child, or whose child failed, is judged alone. A repair child in
`ADMIN_REVIEW` with an after manifest is judged in one call that sees before and after and answers for both; the
root's row becomes `SKIPPED/SUPERSEDED`. Two separate calls would cost twice and their difference would be noise (the
spike's referee varied by 18 points on alike models). A lineage can still be billed twice in two ways, a documented
trade-off: a root whose child is still processing after the 20-minute wait is judged alone and the child is judged
again when it reaches review, and a child enrolled while its root's row is under a live lease does not supersede that
row, so the root's call finishes and the child is judged as well.

**Claim and run** (as built in 08b-1 and its review fixes):

1. Claim one row with `SKIP LOCKED`: set the lease (300 s) and token and `attempts + 1` before anything is spent. The
   claim also returns whether the 20-minute child wait is over, computed in SQL.
2. Re-check the asset: approved or rejected by an admin gives `SKIPPED/ASSET_DECIDED`; what cannot come back (rejected
   by the worker, wrong tier, not an object product, no valid manifest, no review bucket) gives
   `SKIPPED/NOT_REVIEWABLE`; what can (vendor not approved, product deleted, asset back in processing) is held: released
   for 6 h with the attempt given back. Evidence expired or its consent too old gives `SKIPPED/EVIDENCE_GONE` (which
   also ends a hold, since the set expires within 30 days). A root whose child is still processing is released without
   counting the attempt and tried again in 2 minutes, for at most 20.
3. Look ahead at the budgets: `AiClient.captureCeilings` says which of the app, capture and vendor ceilings one
   worst-case call would cross (the client's own arithmetic, nothing reserved, nothing sent). The vendor ceiling alone
   defers the row to the next UTC month with the attempt given back and no pause, and leaves that vendor out of
   enrolment until then; the capture or app ceiling pauses the runner (below).
4. Read the renders: `StorageService.getReviewObject`, which takes only a key that passed the validation
   `repairReviewMetadata` uses (one function for both), with a timeout over the body, a size cap of 512 kB, the
   manifest's sha256 checked and the PNG header's size read without decoding.
5. Pick the images (a pure function): a root gets all its frames (at most 12) and 6 renders; a child gets 8 frames
   evenly spaced by index and 6 before plus 6 after; frames are dropped evenly until the frames total at most 8 MB and
   the whole message's image data fits in 12 MiB of base64 beside the renders actually read. One label per image: at
   most 20 images. No cache flag.
6. Read the frames last (`readFrames`, whose own live check of the set is then the last thing before the call).
7. `inputsHash` = prompt and schema version, model id, evidence id and the chosen frames' sha256 in order, the
   renders' sha256 in view order, declared size, name, category id. Writing it renews the lease to 300 s and requires
   the lease to be live; otherwise the row is dropped without a call.
8. Call `capture-judge`: effort medium, `timeoutMs = min(100 s, TTL − 5 s)` (the runner refuses to start when that is
   under 60 s), `operationId = judge-<judgementId>`, lease subject `vendor:<id>:judge` (accepted for this feature
   only) so that a vendor's pre-check and a judge never answer each other with `AI_BUSY`; the vendor ceiling and the
   in-process reserve stay per vendor.
9. Store with `WHERE id AND lease_token AND status = 'PENDING'`; a lost lease discards the result (the ledger keeps
   the spend). A lapsed lease with two attempts becomes `FAILED/INTERRUPTED`. If storing a paid answer fails, the row
   becomes `FAILED/STORE_FAILED` rather than returning to the queue.

**Failures:**

| Outcome | Action |
| --- | --- |
| `AI_BUDGET_EXCEEDED` (capture or app ceiling) | stays `PENDING`, next attempt in 6 h, the runner pauses 10 min |
| vendor ceiling (look-ahead, or the client refusing) | next UTC month, attempt given back, no pause, vendor left out of enrolment |
| `AI_BUSY`, `AI_RATE_LIMITED` | delayed, the attempt is not counted |
| timeout, 5xx, broken stream, abort | one more attempt after 15 min, then `FAILED`; a streak of such failures across rows pauses the runner 15 min, doubling on each further streak up to 6 h, reset only by a successful call; the row whose failure starts a pause gets its attempt back |
| refusal, truncation, invalid output | `FAILED`, no retry |
| auth, unpriced model, invalid request, 400 | `FAILED` and a 30 min pause: it is configuration |
| shutdown | stop claiming, abort the call through its signal so the ledger row is written |

So a row is billed at most twice by its own attempts; during a long outage the row that probes the provider after
each pause may be billed once more per pause (at most about four a day at the 6 h cap). A 3-hour outage over 20
waiting rows makes 5 calls and fails none (before the review fix: 24 calls, 12 rows failed for good).

**Enrolment order:** candidates are read by asset id (UUID v7, so creation order) with a cursor kept across ticks, and
the daily caps are applied in the query, so a capped vendor or a scan that a later check rejects never blocks others.

**The answer** is a closed shape, all enums: `score`, `layout`, `detail`, `materials` (integers); `flaws`, each
`{ code, view, severity }` with `code` one of `HOLE`, `MELTED_SURFACE`, `LEFTOVER_PIECE`, `SURROUNDINGS_FUSED`,
`BLURRY_TEXTURE`, `BAKED_HIGHLIGHT`, `BAKED_SHADOW`, `COLOUR_CAST`, `DARK_SIDE`, `MISSING_PART`, `WRONG_PROPORTION`,
`OPEN_BACK_VISIBLE`; `advice`, each `{ code, part }` with `code` one of `RESHOOT_MORE_LIGHT`, `RESHOOT_SOFTER_LIGHT`,
`RESHOOT_SIDE_PASS`, `RESHOOT_SLOWER`, `RESHOOT_CLEAR_SURROUNDINGS`, `REMOVE_ITEMS_ON_PRODUCT`, `ADD_CLOSEUP`,
`USE_PHOTO_ROUTE` and `part` one of a fixed list (`HANDLE`, `LEG`, `EDGE`, `SURFACE`, `BACK`, `TOP`, `FRONT`) or
null; `noteTr`. The parser is lenient because a strict one costs money: it clamps scores, cuts `noteTr` at 400
characters and drops unknown or repeated codes. Code builds the stored `{code, params}`. `CHECK_SIZE` comes from the
existing size comparison in code, not from the model.

The codes live in one `as const` list in a package that API, web and mobile import, with tests that the answer
schema's enums equal the list and that every code has `tr` and `en` under `captureAdvice.` in both clients. A client
that meets a code it does not know leaves it out (a new `captureAdviceText`; the existing reason text would print
"failed validation", the wrong sentence for advice).

**Exposure (API only here):** one mapper with two projections. Vendor: `aiReview` is null when no judgement is
expected, `{ status: 'PENDING' }` as soon as one is (so clients keep polling past `ADMIN_REVIEW`), and from the
newest `DONE` row `{ status, advice }`; nothing once the asset is approved. Admin: also scores, flaws, `noteTr`,
skip and failure reasons, "waiting: budget". A test asserts the vendor JSON has no score, flaw or note. The admin
list reads judgements in one query per page. `POST admin/assets/:id/judge` enrols an `ADMIN` row (audit row). The
costs endpoint gains the month's capture spend per feature, and the system status a count of rows pending for more
than 10 minutes.

**Built in 08b-2 (2026-11-14), API side:**

- The lists are in `@keyif/scene-schema` (`captureAdvice.ts`), the one package the API, web and mobile already import:
  flaw codes, the judge's advice codes, `CHECK_SIZE` as the one code only code may give, parts, views, severities and
  the three bands. The API's `codes.ts` re-exports them; a test asserts the answer schema holds no computed code.
- The same file gives the clients `captureAdviceText(entry, translate)` (unknown code or missing sentence: the entry is
  left out), `captureAdviceListOf`, `captureReviewBandOf`, and `missingCaptureAdviceKeys(has)` for each client's locale
  test. Keys: `captureAdvice.<CODE>`, `captureAdvice.part.<PART>`, `captureAdvice.band.<BAND>`. The translations and
  the two locale tests are the clients' (OC-06c-4, OC-09).
- The band: `CAPTURE_JUDGE_BAND_LIMITS=reshootBelow,goodFrom` (empty by default). While empty the vendor's `aiReview`
  is `{ status, advice }` as before; once set, a `DONE` review also carries `band` (`RESHOOT`, `NEEDS_WORK`, `GOOD`),
  and the admin's `result.band` shows what the vendor sees. A band decides nothing.
- `CHECK_SIZE` is not added to a judgement: a scan in review has already passed the worker's scale check. It is
  emitted by the pre-check's size comparison (08c).

### 2. Pre-check (inline, before the shoot)

`POST vendor/products/:productId/capture-precheck`: multipart, 1 or 2 photos decoded by the evidence frame code
(`processFrame`, which needs no storage; the interceptor becomes a small factory with `maxFiles` and
`requireEvidenceStorage`), approved vendor, object product, the calling user's current `OBJECT_CAPTURE` consent
required. 10 a minute per user through the throttle guard; 30 a day per vendor counted from the ledger's
`capture-precheck` rows (the in-memory throttle has one window per route and forgets on deploy). The controller uses
`AiErrorFilter` (it is per controller, not global). The acquire of the vendor lease is retried for a few seconds
before 429. The photos are held in memory for the call and not stored.

The answer (Haiku, effort low, timeout 20 s, closed shape): `route` (`SCAN`, `PHOTO`, `EITHER`), `complexity`
(`SIMPLE`, `MEDIUM`, `COMPLEX`), `reflective` (`NONE`, `PARTS`, `MAIN_SURFACE`), `frontal` (is the first photo a
straight view of the front face) with the front face's width-to-height ratio, and `advice` codes: `USE_PHOTO_ROUTE`,
`REMOVE_ITEMS_ON_PRODUCT`, `MORE_LIGHT`, `LEFT_SIDE_DARK`, `RIGHT_SIDE_DARK`, `AGAINST_WALL_USE_FIXED_MODE`,
`CLEAR_SURROUNDINGS`, `PHOTO_NOT_FRONTAL`.

**Size check, in code.** The first owner product was declared 2064 x 2160 mm while every photo shows it 1.2 times as
wide as high, and neither the builder nor the reviewer said so. The model only reads the ratio; code compares it on a
log scale with both width over height and depth over height (vendors swap them): beyond 20 % is `MISMATCH` with
advice `CHECK_SIZE`, between 12 and 20 % is `UNKNOWN`, a photo that is not frontal is `UNKNOWN` with
`PHOTO_NOT_FRONTAL` (off axis the depth leaks into the apparent width). The thresholds are calibrated on products of
known size in the live check; if reading a number proves too noisy the model gives four corner points instead and the
ratio is computed.

Stored in `capture_prechecks` per product (`productId`, `vendorId`, the answer including the ratio and the frontal
flag, `aiCallId`, `createdAt`); the size verdict is derived when read, so a corrected size does not keep a stale
mismatch. `complexity` is what a build job may use to give simple products to a cheaper model (owner request,
2026-11-13); that routing is measured in the spike first and built in OC-10.

A pre-check never blocks a shoot: on any error the client shows "the check is not available now".

**Built in 08c (2026-11-14), API side, behind `CAPTURE_PRECHECK_ENABLED=false`:**

- Routes: `POST vendor/products/:productId/capture-precheck` (multipart: `photos` 1 or 2, optional `source` =
  `PHOTOS` or `SCAN_FRAMES` for the first frames of a running scan, rule 17) and `GET` on the same path (the newest
  stored answer, no model call). Table `capture_prechecks` (migration `20261213110100_capture_prechecks`, rollback in
  `prisma/rollbacks/`).
- The model states what it sees: `route`, `complexity`, `reflective`, `blockers` (`THIN_PARTS`, `SEE_THROUGH`,
  `MIRROR`, `CHROME`, `HIGH_GLOSS`), `frontal`, `frontRatio`, `conditions` (the six condition codes) and one photo
  slot per photo. Code derives the rest at read: the route proposal, `scanWarning`, the size verdict and the advice
  (`USE_PHOTO_ROUTE`, `CHECK_SIZE`, `PHOTO_NOT_FRONTAL` are in no enum of the model's answer).
- **The model is not given the declared size** (prompt `precheck-v2`, after the review of 08c): the ratio exists to
  check that size, and knowing it could only pull the ratio toward it. Only the photos are sent. This replaces "the
  pre-check sends one or two photos and the size" in part 5.
- **The size is compared only on a reading:** the first photo is frontal, is sorted as `FRONT`, and has a ratio.
  Otherwise the verdict is `UNKNOWN` and, for the vendor's own photos, the advice says why (`PHOTO_NOT_FRONTAL`).
- **A blocker is a warning** (owner, 2026-11-14): any blocker, or a main surface that reflects, makes the proposal
  `PHOTO` and sets `scanWarning: true`. The client keeps the scan button behind a "scan anyway" confirm. No route of
  the API reads a pre-check to refuse a scan.
- Photo views use OC-10a's slot names (`FRONT`, `DIAGONAL_LEFT`, `DIAGONAL_RIGHT`, `SIDE`, `BACK`, `CLOSEUP`) from one
  list in `@keyif/scene-schema`. `photos.missingFromThese` names the required groups (front, one diagonal, side) that
  the one or two photos of this check do not show; what a whole photo set lacks is OC-10a's answer.
- The vendor's answer holds codes and booleans only: no ratio, model, cost or prompt version. `complexity` and
  `reflective` are stored for OC-10 and not sent.
- **Limits.** 10 a minute per signed-in user (`@ThrottlePerUser`) and 10 a minute per address. 30 a day per vendor,
  counted from the vendor's `capture-precheck` ledger rows of the UTC day that carry a cost (billed, or booked at the
  worst case after a timeout or a broken stream). Known limits of that count: it is read before the call and reserves
  nothing, so requests of one vendor that run at the same moment can pass 30 by one or two; and a call that fails in
  the token-count step writes no ledger row, so it is not counted. The vendor's monthly ceiling bounds the spend in
  both cases. The 429 carries `Retry-After` to the next UTC day and a sentence that names no day.
- A client that closes the connection aborts the model call (the client books it).
- Other differences from the text above: the advice codes `MORE_LIGHT` ... `CLEAR_SURROUNDINGS` are the model's
  "conditions" and the three others are code's; the interceptor factory is `framesInterceptor`.

### 3. Leave check (with OC-06c)

After a shoot and before the vendor walks away, the selected frames are checked for missing sides and blur by
`capture-precheck` and answered with the pre-check's advice codes plus the judge's `RESHOOT_SIDE_PASS` and
`ADD_CLOSEUP` (with its part): a close-up request is what the leave check is for, and OC-06c keeps two frame slots
for it. Specified with OC-06c, when frames exist. The same frames-only call may later give advice for scans the worker
rejected, which have no renders to judge.

### 3a. 08d as specified (2026-11-15)

This replaces the paragraph above where they differ. Built API side first; the phone's side since 2026-11-15 (OC-06c-3). Dark by default. Revised the same day after
an independent review (findings M1, M2, m3 to m9; see "Review of 08d" at the end of this part).

**The leave check stays off until the consent text that covers it is released** (owner question 5, decided by OC-00
rule 25 (a)). The v2 draft's "Advice for the shoot" bullet was amended to cover it (up to 12 of the kept scan photos,
right after a scan). The code now enforces both halves: the gate is shut while the version-2 text cannot be granted
(in production: until the lawyer releases it), and only an uploader at version 2 or later gets a check ("Consent"
below).

**Which frames.** The phone does not send the frames again. It asks after the evidence upload answered 201 (OC-06c-3),
so the server already holds them: decoded by `processFrame`, EXIF dropped, at most 1280 px, each with its sha256, under
the uploader's consent version. The check reads the asset's newest live set (`CaptureEvidenceService.forAsset`, then
`readFrames` for the chosen frames only, under the vendor's lease; see "The call" for what stays unchecked after it). That gives three things: no second upload of 5
to 24 MB, the model sees exactly the frames the judge will see, and a close-up re-send (the whole set again, which
replaces the earlier set) is checked by asking again.

**Route.** `POST vendor/products/:productId/capture-leave-check`, JSON body `{ "assetId": "<uuid>" }`, 200 with the
answer. The shape matches the evidence upload (`vendor/products/:productId/capture-evidence` with `assetId` in the
body), so the phone already holds both ids in its receipt. There is no `GET`, since nothing is stored.

**Guards, in this order (everything that costs nothing comes first):**

1. `VENDOR_USER`, `@VendorScoped({ access: 'approved' })`, as for the evidence upload and the pre-check.
2. The gate, checked (in an interceptor) before the body is validated and before any database read. The check is on only while `CAPTURE_LEAVE_CHECK_ENABLED` is true, both
   capture ceilings are above 0, evidence storage is configured, the call deadline is at least 10 s, and some
   `OBJECT_CAPTURE` text of a version from 2 to `latest` can be granted here in some locale (`CONSENT_TEXT_UNRELEASED`
   otherwise). Otherwise it answers 503
   `CAPTURE_LEAVE_CHECK_UNAVAILABLE`.
3. The product: owned (through `TenantService.assertOwned`), not deleted, an object product (a `SURFACE` gets 400
   `SURFACE_SPEC_INVALID`, as the pre-check gives it).
4. The asset: one of this product's assets, a vendor scan (`TIER3_VENDOR_SCAN`) and a root (not a repair child).
   Otherwise 404 `NOT_FOUND`.
5. The caller's current `OBJECT_CAPTURE` consent for scan frames (`assertObjectCaptureConsent(userId, 'SCAN_FRAMES')`):
   400 `OBJECT_CAPTURE_CONSENT_REQUIRED` or `OUTDATED`. Then 400 `OBJECT_CAPTURE_CONSENT_OUTDATED` unless one of the
   caller's active rows matches a text that covers the leave check and can be granted now: version (2 to `latest`),
   locale and sha256 all equal (OC-00 rule 25 (a); "Consent" below).
6. The set: the asset's newest live set, with purpose `SCAN_FRAMES`, a consent version at or above the policy's current
   required version (the judge's rule, `judgeEvidence`), and all of its frames recorded. Otherwise 409
   `LEAVE_CHECK_NO_FRAMES`.
7. The set was uploaded by the caller. Otherwise 403 `LEAVE_CHECK_NOT_UPLOADER`. The consent that covers sending these
   photos is the uploader's; a teammate's own consent does not cover someone else's frames.
   Then the frame plan, from the recorded sizes (no frame read yet). No frame fits: 409 `LEAVE_CHECK_NO_FRAMES`.
7a. The vendor's lease, `vendor:<vendorId>`, taken by the service itself (`AiLeaseService.acquire`). It is the same
   lease the client would take, and it is passed to `generate`. While another capture call of the vendor holds it, the
   service tries 4 times, 1 s apart, then answers 429 `AI_BUSY`. Everything below runs under this lease. Every wait
   therefore happens before any frame is read, and two overlapping requests of one vendor count one after the other
   (review M1, m3).
8. Two caps, both counted from the ledger with no table, under the lease:
   - 3 billed leave checks per asset, from `capture-precheck` rows whose `operationId` starts with `leave-<assetId>-`
     and carry a cost, created in the last 30 days. Nothing older can concern a live set, and the bound keeps the
     prefix match on the vendor's recent rows (review m9). Over it: 429 `CAPTURE_LEAVE_CHECK_ASSET_LIMIT`, no
     `Retry-After`. Three is the first check plus one after each of the two close-up slots.
   - A daily cap per vendor that it **shares with the pre-check**: 30 billed `capture-precheck` rows of the vendor in
     the UTC day, whichever of the two wrote them (`CapturePrecheckStore.callsSince`, unchanged). Over it: 429
     `CAPTURE_LEAVE_CHECK_DAILY_LIMIT`, with `Retry-After` to the next UTC day. Sharing is the cautious choice: it does
     not change 08c, and the two together cannot pass 30 calls a day. The cost is that a vendor who shoots a lot can use
     up the day's pre-checks with leave checks (owner question 3).
9. Throttle: 5 a minute per signed-in user (`@ThrottlePerUser`) and 5 a minute per address. The pre-check's
   `CapturePrecheckDto`-style body validation (`whitelist`, `forbidNonWhitelisted`) applies, so `assetId` must be a
   UUID.

The counts are read under the vendor's lease. A call of that vendor that was still running when the request arrived
has therefore written its ledger row before the counts are read: the client writes the row before it gives the lease
back. One limit remains: a call that fails in the token-count step writes no row, so it is not counted. The vendor's
monthly ceiling bounds the spend either way. The pre-check reads its own count before it takes the lease, so a
pre-check that overlaps can still pass the shared daily cap by one; that is 08c's known limit, unchanged.

**The call.**

- Feature `capture-precheck`: model `AI_CAPTURE_PRECHECK_MODEL` (Haiku 5.5 by default), effort `low`, `maxTokens` 2048
  (`AI_TOKEN_CAPS`). It uses the same capture and vendor ceilings and the plain `vendor:<id>` lease as the pre-check
  (taken by the service and passed in, 7a), and adds no spend line, feature or ceiling. The admin's per-feature costs therefore show pre-checks and leave checks
  together under `capture-precheck`; `operationId` tells them apart (`precheck-…` and `leave-…`).
- `operationId = leave-<assetId>-<uuid>` (79 characters, within the client's pattern).
- `timeoutMs = min(30 s, lease TTL − 5 s)`, and the gate is off when that is under 10 s. The 30 s is not measured: a
  call with 12 images has not been run.
- The order under the lease: the counts, then `readFrames(setId, plan)`, then `generate` at once. There is no retry
  after the read: an `AI_BUSY` from the client (the lease was lost) or any other error is passed on.
  - `readFrames` checks that the set is live after it read the frames. That is the last check this service makes.
  - What remains unchecked is inside `generate`: the lease renewal, the budget reads, the token count (which already
    sends the frames to the provider) and the stream. A withdrawal or an expiry that commits in that window, about the
    length of one call, is not seen. Before the review, the busy retries could add up to 3 more tries with 1 s pauses
    after the read; those are gone (M1).
- A client that closes the connection aborts the call, and the client books it. The signal is also checked before the
  lease is taken, after the counts and after the read.
- Images: the plan is made from the set's recorded frame sizes before anything is read. It takes the set's frames in
  index order, at most 12. When their total is above 8 MB, or their base64 is above 12 MiB, frames are dropped evenly
  until it fits (the judge's `pickJudgeImages` for a root with no renders). Only the planned frames are read
  (`readFrames` with `only`).
  - A short read is 503 `EVIDENCE_STORAGE_UNAVAILABLE`, never a silent drop (m7).
  - So is a storage failure. `readFrames` now maps it as `readFrame` does: 503, or 404 when the set died meanwhile,
    and the leave check gives 409 for that.
  - So is a frame whose hash does not match. It is logged by the error's name only (m4).
- There is one label per frame ("Frame i of n:"), then the task. That makes at most 25 blocks and 12 images, inside the
  client's 48 and 20. There is no cache flag.
- Nothing else is sent: no product name, category, declared size or capture mode. The frames are data. Text in them is
  never an instruction, and people and premises are not described, as in the pre-check's prompt.

**What the model states (prompt `leave-v2`, closed schema `leave-schema-v2`).** As in 08c, the model only says what it
sees, and code decides what the vendor is told.

- `productSeen` (boolean): one product is the subject of most frames.
- `sidesMissing`: those of `FRONT`, `BACK`, `LEFT`, `RIGHT` (relative to the product's own front) that no frame shows.
- `blur`: `NONE`, `SOME` or `MOST` (most frames too blurred to read surfaces).
- `closeups`: at most 2 parts that the product visibly has but that no frame shows sharply or near enough to read
  their material, pattern or shape. Only from `HANDLE`, `LEG`, `EDGE` and `SURFACE`, the four parts the prompt
  defines (m6). `BACK`, `TOP` and `FRONT` are sides, which a missing-side pass covers.
- `conditions`: from `MORE_LIGHT`, `CLEAR_SURROUNDINGS` and `REMOVE_ITEMS_ON_PRODUCT` only, named only when they hold
  across most frames.
- `placement` (m5, replaces the boolean `againstWall`, which turned "unsure" into "not against a wall"):
  `FREE_STANDING`, `AGAINST_WALL`, `IN_CORNER_LEFT`, `IN_CORNER_RIGHT` (a wall behind and one on that side, as seen
  from the front), `BUILT_IN` (only the front can be reached), or `UNSURE`.

The parser is lenient (`leaveCheckAnswerOf`). It never throws. It returns null (invalid output, booked, 502) only when
the answer is not an object or `productSeen` is not a boolean. Unknown or repeated values are dropped. When unclear,
it chooses the value that claims less: `blur` becomes `NONE`, `placement` becomes `UNSURE`, and closeups are cut to 2.

**What code derives (`leaveCheckAdvice`, pure).** When `productSeen` is false the advice is empty and `readable` is
false; the phone shows nothing. Otherwise the advice comes in this order, each
code once:

1. `RESHOOT_SIDE_PASS` when a side the vendor can reach is missing. Which sides can be reached depends on
   `placement`:

   | `placement` | Sides that count |
   | --- | --- |
   | `FREE_STANDING` | all four |
   | `AGAINST_WALL`, `UNSURE` | `FRONT`, `LEFT`, `RIGHT` |
   | `IN_CORNER_LEFT` | `FRONT`, `RIGHT` |
   | `IN_CORNER_RIGHT` | `FRONT`, `LEFT` |
   | `BUILT_IN` | `FRONT` |

   `BACK` counts only for `FREE_STANDING`. The part is `FRONT` or `BACK` when that is the only side missing, and none
   otherwise (the parts list has no `LEFT` or `RIGHT`).
2. `SHOOT_BLURRED` when `blur` is `MOST`. `SOME` gives nothing, since the phone already picks the sharpest frame of
   each run.
3. The conditions, in the order of the list above.
4. `TAKE_CLOSEUP` with its part, once per part, at most 2 (the two reserved slots `10.jpg` and `11.jpg`).

**Response (200).** It holds codes and numbers of frames only, never a model, a cost or a prompt version:

```json
{ "evidenceId": "<uuid>", "checkedAt": "<ISO time>", "frames": 10, "readable": true,
  "advice": [{ "code": "RESHOOT_SIDE_PASS", "params": { "part": "BACK" } }, { "code": "TAKE_CLOSEUP", "params": { "part": "HANDLE" } }] }
```

`frames` is the number of frames the model was sent. `evidenceId` is the set that was checked: after a close-up
re-send the phone can tell that the answer is about the new set.

**The open point of OC-06c-3, resolved.** The leave check may ask for a close-up, but **not with `ADD_CLOSEUP`**.
Its approved sentence ("One part came out blurred; when you shoot again, move closer to that part and stay on it
longer") is untrue here: there is no model yet, the part may simply never have been near the camera, and the request
means "take it now, into a reserved slot", not "shoot again". By rule 22, a sentence used where it says something
else needs the owner's reading. The same test gives the following:

| Code | Its approved sentence, read for a leave check | Used |
| --- | --- | --- |
| `RESHOOT_SIDE_PASS` | "A side of the product came out incomplete; shoot again going further around it." True of a shoot that missed a side. | yes |
| `RESHOOT_SLOWER` | "The model came out blurred; …". Untrue: no model has been seen. | no, `SHOOT_BLURRED` instead |
| `ADD_CLOSEUP` | "One part came out blurred; when you shoot again …". Untrue (above). | no, `TAKE_CLOSEUP` instead |
| `MORE_LIGHT`, `CLEAR_SURROUNDINGS`, `REMOVE_ITEMS_ON_PRODUCT` | Say "in the image" or say what to do. True of frames. | yes |
| `LEFT_SIDE_DARK`, `RIGHT_SIDE_DARK` | "In the image the left side …". Across frames shot from all round, "left in the image" means nothing. | no |
| `AGAINST_WALL_USE_FIXED_MODE` | Advice before a shoot. | no (the model's `placement` only stops a wrong "go round the back") |

**Two codes of its own, read and approved (OC-00 rule 25 (b), 2026-11-15).** `SHOOT_BLURRED` and `TAKE_CLOSEUP` (the
latter with a part) are in `@keyif/scene-schema` as `CAPTURE_LEAVE_CHECK_ADVICE_CODES`, part of `CAPTURE_ADVICE_CODES`,
with the owner's sentences in `captureAdviceTexts.{tr,en}.json` and in `OC-09-advice-texts.md` (the package test pins
both languages and that file). The API's former "unread" list (`LEAVE_CHECK_UNREAD_CODES`) is gone, and the route's
OpenAPI enum is `CAPTURE_ADVICE_CODES`. The judge's lists, and so `JUDGE_SCHEMA_VERSION` and `JUDGE_PROMPT_VERSION`,
are unchanged, and so is the leave check's own schema (`leave-schema-v2`): the model never names these codes.

| Code | tr | en |
| --- | --- | --- |
| `SHOOT_BLURRED` | Bu çekimin fotoğraflarının çoğu bulanık; telefonu daha yavaş hareket ettirerek yeniden çekin. | Most photos of this shoot are blurred; shoot again moving the phone more slowly. |
| `TAKE_CLOSEUP` | Bu bölüm çekimin fotoğraflarında seçilemiyor; yakından bir fotoğrafını çekin. | This part cannot be made out in the photos of the shoot; take a photo of it from close up. |

`readable: true` with an empty advice list shows nothing on the phone. There is no "checked, nothing to add" sentence,
and none is written.

**What is stored and logged.** No table and no row other than the client's ledger row in `ai_calls` (operationId,
model, tokens, cost, outcome). The answer, the advice and the frames are not stored, cached or logged. The service
logs only the `operationId` and an error name when something fails. The frames stay where the evidence upload put
them, under that set's own 30-day and approval rules.

**Errors.** 400 `OBJECT_CAPTURE_CONSENT_REQUIRED`/`OUTDATED`, `SURFACE_SPEC_INVALID`, validation; 403
`LEAVE_CHECK_NOT_UPLOADER`; 404 `NOT_FOUND`; 409 `LEAVE_CHECK_NO_FRAMES`; 429 `CAPTURE_LEAVE_CHECK_ASSET_LIMIT`,
`CAPTURE_LEAVE_CHECK_DAILY_LIMIT` (with `Retry-After`), `AI_BUSY`, `AI_RATE_LIMITED`, or the per-minute throttle; 502
`AI_OUTPUT_FAILED`; 503 `CAPTURE_LEAVE_CHECK_UNAVAILABLE`, `AI_BUDGET_EXCEEDED`, `AI_UNAVAILABLE`,
`EVIDENCE_STORAGE_UNAVAILABLE`; 504 `AI_TIMEOUT`. On any of them, and on a timeout or a network error, the phone shows
nothing and goes on (OC-06c-3). A leave check never blocks, fails or changes a scan, and no other route reads it.

**Consent (OC-00 rule 25 (a)).** The leave check runs only for an uploader whose OBJECT_CAPTURE consent is at
`LEAVE_CHECK_CONSENT_VERSION` = 2 or later (`leave-check-rules.ts`): version 2 is the amended text whose "Advice for the
shoot" bullet covers the leave check. The evidence upload itself still needs only `required.OBJECT_CAPTURE` = 1. The
service first runs the evidence service's check for scan frames (400 `OBJECT_CAPTURE_CONSENT_REQUIRED` / `OUTDATED`),
before the set is looked up, the lease is taken or a frame is read. It then checks **which text** was granted (second
review, 2026-11-15):

- **The grantable texts** (`leaveCheckGrantableTexts`): every `(version, locale, sha256)` with a version from 2 to the
  policy's `latest`, for which `isTextGrantable` holds. That means the text exists in `packages/legal` and, in
  production, is not a draft and its effective date has passed.
- **The caller's rows** (`LeaveCheckStore.objectCaptureConsents`): active OBJECT_CAPTURE rows that name a text.
- **The rule** (`leaveCheckConsentCovers`): at least one row's version, locale and sha256 must all equal one grantable
  text. Otherwise the answer is 400 `OBJECT_CAPTURE_CONSENT_OUTDATED`, with details `requiredVersion: 2` and
  `latestVersion`. The phone shows nothing; the user can grant the current text again.

Two cases this closes, which a version-only check let through:

- **A draft grant after the release.** A server run with `NODE_ENV` other than `production` lets users grant the
  version-2 draft. When the lawyer releases version 2 (its TODO lines filled), its sha changes while its version stays
  2. A row of the draft sha is then consent to a wording the user never saw, and it no longer counts.
- **A grant in a locale whose text is not grantable here,** for example an English draft while only the Turkish text is
  released. It does not count, even though the gate is open for the other locale.

**The gate is not tied to version 2 exactly.** It is open when any version from 2 to `latest` is grantable. If version
2 is superseded by version 3 before it is ever released, a released version 3 opens the route, and only version-3
grants count.

**Why the route stays unusable in production as shipped.** Two independent reasons:

1. The gate has a state of its own, `CONSENT_TEXT_UNRELEASED`: the route answers 503 `CAPTURE_LEAVE_CHECK_UNAVAILABLE`
   (before the body is read) unless some text above is grantable. Today both version-2 texts in
   `packages/legal/index.json` are drafts without an effective date, so in production the gate is shut whatever rows
   the database holds. A test runs the gate against the shipped `legalConsentTexts`, with production on and the
   default policy.
2. In production no row can match a grantable text before its release. The only writer of OBJECT_CAPTURE rows is
   `ConsentsService.grant`, which accepts only the policy's `latest` text and, in production, only a released one. A
   row written earlier (a draft, or on a non-production server) carries another sha, or a locale that is not
   grantable, and is refused by the match above.

When the lawyer releases version 2 (draft flag off, effective date set), the gate opens by itself. Only users who have
granted that released wording get a check; everyone else gets 400 OUTDATED.

**Setting.** `CAPTURE_LEAVE_CHECK_ENABLED`, default false. It also needs both capture ceilings above 0, the evidence
storage and the released version-2 text (above). No other setting and no migration.

**Tests (stand-in model, no database, no paid call):**

- The schema is closed, its enums are the lists, and no code the model may name is a derived code.
- The parser covers each repair, and null for a non-object or a missing `productSeen`.
- Each advice rule:
  - each `placement` and the sides it leaves;
  - a single missing side gets its part;
  - `SOME` blur gives nothing;
  - closeups are only the four parts, capped at 2 and not repeated;
  - an unreadable answer gives no advice.
- The gate in each of its states, and the timeout.
- The frame plan for a set over 8 MB, and that only the planned frames are read.
- The service order: lease, counts, read, call, release. Also:
  - no read and no call on any refusal (no read on the 403 path either);
  - consent is checked for the caller with `SCAN_FRAMES`, and a caller below version 2 gets 400 OUTDATED with no
    lease, read or call; the gate is `CONSENT_TEXT_UNRELEASED` for a draft in production, a missing text or a
    `latest` below 2;
  - the text match: a row with the draft's sha after release, a row whose sha belongs to the other locale, and a row
    in a locale whose text is not grantable are all OUTDATED; with v3 released and v2 never released, the gate is on,
    a v3 grant goes on and a v2 grant is OUTDATED; with the shipped legal texts in production, the route is
    unavailable;
  - no frame to send gives 409;
  - a storage failure, a hash mismatch or a short read gives 503;
  - a set that expires while the check waits for the lease leads to no call;
  - an overlapping request of the same asset is refused by the re-count under the lease;
  - no retry after the read;
  - abort before the lease and after the read;
  - the `operationId` shape, that nothing is written beyond the ledger, and a log line without the answer.
- `readFrames` in the evidence service: 503 without the storage error, 404 when the set died meanwhile, and `only`.
- The route: ownership, a surface, the gate before the body, UUID validation, the per-user throttle, and that the
  response has no model or cost.

**Cost of one real check (estimate, unmeasured).** 12 frames at about 1 280 x 960 come to about 1 600 image tokens
each (resized by the provider), about 19 000 to 20 000 for the frames, plus about 1 000 of prompt. At Haiku 5.5's
1 USD/M input and 5 USD/M output that is about 0.02 USD for the input and well under 0.01 USD for a short answer:
**about 0.02 to 0.03 USD a check**, and about 0.031 USD booked at worst after a timeout (2 048 output tokens). The
caps bound one vendor at 30 checks of either kind a day (under 1 USD), and the vendor's monthly ceiling (20 USD) bounds
the month.

**Owner questions (recommended option first).** Decided on 2026-11-15 (OC-00 rule 25): 1 (a), the two sentences read
and approved and in the shared list; 4 (b), no "nothing to add" sentence, the phone shows nothing for an empty list;
5 (a), the bullet amended, the check off until the amended text is released and only for consent at version 2 or
later. 2 and 3 stand as built (the approved `RESHOOT_SIDE_PASS`; the shared daily cap).

1. *Close-up and blur sentences.* (a) Read the two proposed sentences above and approve or change them; then they move
   into the shared list and the phone shows them. (b) Reuse `ADD_CLOSEUP` and `RESHOOT_SLOWER` with their current
   sentences (they speak of a model that has not been made). (c) The leave check asks for no close-up and reports no
   blur; it answers only missing sides and the three conditions.
2. *`RESHOOT_SIDE_PASS` in a leave check.* (a) Keep its approved sentence, which is true of a shoot that missed a side.
   (b) A separate leave-check sentence to read.
3. *The daily cap.* (a) Shared with the pre-check: 30 of both together a vendor a day (as built). (b) Separate: each
   counts its own `operationId` prefix, up to 30 + 30 a day, which changes 08c's count.
4. *The phone's "nothing to add" sentence* (client copy). It is needed before the phone shows a leave check: (a)
   written with OC-06c-3's copy and given to the owner with it, (b) no sentence, the phone shows nothing when the advice
   is empty.
5. *The consent text and the leave check* (review M2). The `OBJECT_CAPTURE` v2 draft's "Advice for the shoot" bullet
   says that before or right after the shoot "one or two photos may be sent to Claude ... These photos are not kept".
   The leave check sends up to 12 frames that the evidence upload keeps (under their own 30-day and approval rules), so
   the bullet does not cover it. Options:
   - (a) Amend that bullet in the v2 draft before the lawyer releases it, so that it names the kept reference photos
     of a scan being sent once more for the after-shoot check. Keep `CAPTURE_LEAVE_CHECK_ENABLED` false until the
     amended text is released. Per rules 13 and 22, the owner reads the new wording and the lawyer releases it.
   - (b) Leave the text as it is and change the leave check to fit it: at most 2 of the frames. That weakens the
     missing-side check, which needs frames from all round, and the frames would still be kept ones.
   - (c) Drop the leave check until a later text version.

**Review of 08d (2026-11-15).** An independent review of the first build found the following, all taken in:

- M1: frames could be sent after a withdrawal. The busy retries ran after the read; the lease is now taken first.
- M2: the consent text does not cover the leave check (owner question 5; the §4 line is corrected).
- m3: overlapping requests could pass both caps. They are now counted under the lease.
- m4: a storage error from `readFrames` was a raw 500 with the error logged.
- m5: the boolean `againstWall` turned "unsure" into "not against a wall".
- m6: close-up parts the prompt does not define were allowed.
- m7: every frame was read before planning, and a short read was dropped silently.
- m8: tests were missing.
- m9: the per-asset count was an unbounded prefix match.

The judge reads frames through the same wrapped `readFrames`, and its handling is kept as it was (orchestrator's
decision, 2026-11-15): a storage failure while storage is switched on counts the attempt and ends as
`INPUTS_UNREADABLE` after its tries, so a frame object that is gone for good never retries without end. Only an
evidence store that is switched off releases the row without counting. A hash mismatch is counted as before.

### 4. Consent (built first, shared with OC-06)

One write path, M9's:

1. `packages/legal`: type `OBJECT_CAPTURE`, `documents/object_capture/tr/v1.md` (and `en`, or English grants fail)
   with the content the owner agreed, regenerated index.
2. `consent.ts`: the type in `ConsentKey` and both policy records; the two `OBJECT_CAPTURE_CONSENT_*` constants go.
   `GET /users/me` keeps the sibling `objectCaptureConsent`, read from the policy; `consentRequirements` is unchanged.
   It gains `enabled` (false while evidence storage is off) and `grantable` (false while a grant of the latest text
   would be refused, e.g. a draft text in production), so clients hide the consent step instead of failing (OC-06e).
3. `ConsentsService.grant` accepts the type without the `ROOM_DETECTOR` gate and without a prerequisite; `withdraw`
   for it runs the locked withdrawal and expires the user's evidence sets in the same transaction (and never purges
   objects); `CaptureEvidenceService.withdrawConsent` becomes "expire the sets of a user".
4. Routes under their own prefix, `vendor/consents/object-capture` (a path under `users/me/consents` is caught by the
   customer-only `:type` route): grant behind the approved-vendor guard, withdraw for the role alone, so a suspended
   vendor can still withdraw.
5. The evidence upload no longer writes a consent row: it requires a current one, always enforced, and copies its
   version to the set. The judge sends a set only when its version reaches the required one.
6. A way for clients to get the text and its hash (decided with OC-06: an endpoint that serves the current text, or
   the package in the client).

No schema migration. No client calls the evidence route yet, so nothing breaks. Rows written by the old upload path
(a version, no `text_sha256`) never count as a grant: the upload's check and the grant's "already granted" lookup
both require the hash. The sets uploaded under such rows are still live, so the release that ships 08a runs, in one
transaction after a backup (production should have none: evidence writes never opened there):

```sql
UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
 WHERE purged_at IS NULL AND expires_at > now()
   AND uploaded_by_id IN (SELECT user_id FROM user_consents
                           WHERE type = 'OBJECT_CAPTURE' AND withdrawn_at IS NULL AND text_sha256 IS NULL);
UPDATE user_consents SET withdrawn_at = now()
 WHERE type = 'OBJECT_CAPTURE' AND withdrawn_at IS NULL AND text_sha256 IS NULL;
```

**Built 2026-11-14:** items 1 to 4 and 5 for the upload (it requires a current grant and records its version); the
judge's half of item 5 (send a set only when its version reaches the required one) is part of 08b-1. `enabled` and
`grantable` (the latter also false for anyone the grant route would refuse: not a member of an approved vendor). The
texts are drafts with two marked lines: the provider's retention, processing country and transfer basis (owner and
lawyer), and the place in the app where the consent is withdrawn, which must exist before release (OC-06b). They cover
the pre-check's photos too (one or two, sent, not kept). **They do not cover the leave check** (corrected after the
08d review, M2): it sends up to 12 frames that the evidence upload keeps, while the v2 draft's "Advice for the shoot"
bullet spoke of "one or two photos" that "are not kept". See §3a, owner question 5: decided by OC-00 rule 25 (a), the
bullet is amended in the draft, and the leave check stays off (gate `CONSENT_TEXT_UNRELEASED`) until that text is
released, then runs only for consent at version 2 or later. A test refuses any released text that still contains a
TODO. Item 6 (how a client gets the text) is decided in OC-06b: the client reads `@keyif/legal`.

**Which grant counts, at every use (OC-08d consent review, 2026-11-15).** Every OBJECT_CAPTURE use goes through one check,
`CaptureEvidenceService.objectCaptureConsentVersion`:

- **Callers:** the scan upload (unlocked and locked), the pre-check, the leave check, photo sets (create, append, locked),
  photo-model starts and rounds, the uploader re-check of photo-model runs, accepts (unlocked and locked) and admin
  approval.
- **The rule:** a row counts only when its version, locale and sha256 all equal a text that can be granted here now.
  That is a version from the purpose's own (scan frames 1, product photos 2) up to `latest`, existing in
  `packages/legal`, and in production released. The shared functions are `grantableConsentTexts` and
  `consentRowsMatching` in `users/consent.ts`; the leave check uses the same ones from version 2.
- **The answer:** a row of another wording, or of a locale whose text is not grantable, is 400
  `OBJECT_CAPTURE_CONSENT_OUTDATED`.
- **The judge** no longer relies on the version recorded on the set alone. Before anything is spent it re-reads the
  uploader's matching grant, as the photo-model runner does for its authors; without one the row is
  `SKIPPED/EVIDENCE_GONE` and never judged.
- **One released locale opens a purpose's route** (`isObjectCapturePurposeReleased`). Only grants in a released locale
  count.

In operation: after the lawyer releases a text whose wording differs from the draft, grants made to the draft on any
non-production database stop counting, and the person is asked to grant again. Sets kept under them are no longer
judged or built from. On production there are none, because production never grants a draft (`docs/ops/deploy-ai-server.md`,
photo-model step 3).

Known limit: account-level suspension refuses every route, withdrawal included; today it applies to end users only
(admin users controller), so vendor users are not affected. If vendor users can ever be suspended, withdrawal must
stay reachable.

### 5. What is sent to the provider

The judge sends the chosen evidence frames, the renders, the product's name and category (vendor-written, in a
delimited data block capped in length) and its declared size. The pre-check sends one or two photos and the size.
The prompts forbid describing people or premises, so `noteTr` and the stored answers hold no personal data. The
provider's retention is stated here from its terms at the time of 08a and mirrored in the consent text; it is not
verified in this revision.

## Settings

`CAPTURE_JUDGE_ENABLED`, `CAPTURE_PRECHECK_ENABLED` and (08d) `CAPTURE_LEAVE_CHECK_ENABLED` (default false), the budgets and models of OC-04, and
`S3_REVIEW_BUCKET` documented and provisioned for the API and the worker (an owner action: without it no scan has
renders and nothing is judged). Prompts and schema carry a version constant.

## Increments

1. **08b-0, the instrument** (first, about 1 to 2 USD from the spike allowance, no table and no consent needed, the
   owner's own data): prompt, closed schema, lenient parser, the image budget as a pure function, and a live script
   over stored scans with locally rendered views at 256 and 512 px, three calls each. It prints the scores, flaws,
   advice, `noteTr`, tokens and cost. This is what the owner can look at, and it settles the render size and the
   6000-token cap. It uses a mid-quality scan and a repaired pair, not only the extremes; the mirrored wardrobe is
   not a case (production rejects it before any judgement).
2. **08a consent**, in parallel.
3. **08b-1:** table, runner, review-object read, admin projection, re-judge, costs.
4. **08b-2:** vendor projection and the shared code list, with OC-09 and OC-06, after the owner's two answers.
5. **08c pre-check**, then **08d leave check**.

## Not here

Any UI; auto-approval; the photo route's build job; mail or push.

## Owner decisions (2026-11-14, after the results of 08b-0 in `OC-08-results.md`)

1. A low judgement never rejects. The asset stays in `ADMIN_REVIEW`, an admin decides, and the vendor sees the advice
   at once. Automatic rejection is looked at again after about 50 judged scans have been compared with admin
   decisions.
2. The vendor sees the advice and a three-step band derived in code (good, needs work, re-shoot), never the number.
   The band's limits are set from the first real scans; until then the vendor sees the advice only.
3. The `OBJECT_CAPTURE` consent text: the owner approves its wording; it leaves draft only with the lawyer's written
   approval, like every text in `packages/legal`.

Also from the results: the judged views are rendered at 512 px in production (08b-1).

## Architect review of rev 1 (2026-11-14)

Six blockers: both job ids were invalid for the code that would take them (BullMQ refuses a colon, `operationId` has
a pattern); the queue (now a polled claim, for the reasons above); retries that billed up to three worst cases per
scan; `SKIPPED` as a terminal state that left scans unjudged when evidence arrived late, the month turned or the
switch was flipped; 24 images against a limit of 20; and two consent write paths. Majors: lease collisions between
judge and pre-check; renders that do not exist for rejected roots and without a review bucket; an unchecked read of
review objects; root and child judged apart; an unmeasured instrument put at the end of the largest increment; no
daily bound; an answer shape the provider cannot express; the privacy statement OC-05 asked for; unknown codes on
clients; the pre-check's interceptor, throttle and ratio rule; a vendor projection that would have leaked scores.
All are taken into this revision. Its answers: polled claim; judge on what exists and measure 256 against 512 px in
the instrument step, not by changing the pipeline.

## Owner answers (2026-11-14)

- **Band:** `CAPTURE_JUDGE_BAND_LIMITS` stays empty until about 50 real scans have been judged and compared with admin
  decisions; until then vendors see advice only.
- **Pre-check and a scan blocker (08c):** a warning that proposes the photo route; the scan button stays and asks for a
  "scan anyway" confirm. It never disables scanning.
- The shared code list stays in `@keyif/scene-schema`; leave-check answers (08d) are not stored beyond the ledger row.
  (Orchestrator's choice, not asked: both are the simpler option and reversible.)
