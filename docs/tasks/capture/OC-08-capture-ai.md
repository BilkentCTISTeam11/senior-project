# OC-08 — Capture AI in the API: pre-check, judge, re-shoot advice

Status: spec rev 1 (2026-11-13), architect review pending. Depends on OC-04 (AiClient capture features), OC-05
(evidence), OC-07 (repair children), all built. The user interface is OC-09; the photo route's build job is OC-10.

## Goal

Owner decision 5 and rules 7 to 10 (`OC-00-plan.md` §2): every vendor model still goes to an admin, but with an AI
score, a short note and before/after images, and the vendor gets a specific instruction when a re-shoot would help.
Before a shoot, one or two photos tell the vendor which route fits the product and what to prepare. Claude is called
only from the API: the worker parses hostile files and never gets the key.

## What the code gives us today (verified 2026-11-13)

- The API only adds jobs to BullMQ and consumes none; it never hears a worker job finish. The worker writes
  `assets_3d` with `pg`; clients poll `GET vendor/products/:productId/assets/:assetId`.
- `AiClient.generate` has the features `capture-precheck` (Haiku, 2048 output tokens, schema required), `capture-build`
  and `capture-review` (Opus, 24 000), `capture-judge` (Opus, 6000, schema required, effort low or medium). A call needs
  a UUID v7 `vendorId`, no `userId`, a `timeoutMs` under the lease (default 120 s), at most 20 images. Capture is off
  while `AI_CAPTURE_MONTHLY_BUDGET_USD` is 0 (`AI_BUDGET_EXCEEDED` before anything is sent). Nothing calls these yet.
- There is nowhere to keep an AI result: `ai_calls` is a cost ledger, assets have no score or note.
- `CaptureEvidenceService.forAsset` and `readFrames` return a scan's live frames (1 to 12 JPEG, at most 1280 px), also
  after `ADMIN_REVIEW` or `REJECTED`, until the root or a child is approved.
- Repair before/after renders (six views, 256 px PNG) are in the review bucket; the API can only presign them.
- A vendor learns of a rejection by polling: `rejectionReason` is either the worker's
  `{"issues":[{code,params}],"text"}` (localised on web and mobile through `assetIssues.<CODE>`) or an admin's free
  text. There is no mail or push for assets.
- Existing AI features run inline in a request and map `AiError` codes to HTTP in `ai/ai-http.ts`.

## Parts

### 1. Judgements (new table, new queue, the API's first consumer)

**Table `capture_judgements`:** `id`, `assetId` (the judged asset: a root scan or a repair child), `rootAssetId`,
`kind` (`SCAN`, `REPAIR`, later `PHOTO_MODEL`), `status` (`PENDING`, `DONE`, `SKIPPED`, `FAILED`), `skipReason`
(`DISABLED`, `BUDGET`, `NO_EVIDENCE`, `NO_RENDERS`, `EVIDENCE_GONE`), `inputsHash`, `score`, `layout`, `detail`,
`materials` (0 to 100, the sub-scores of the spike's referee), `flaws` and `advice` (JSON arrays of `{code, params}`),
`routeAdvice` (`SCAN_OK`, `PHOTO_ROUTE`), `noteTr` (admin-facing, at most 400 characters), `model`, `aiCallId`,
`attempts`, `createdAt`, `finishedAt`. Unique on (`assetId`, `inputsHash`). Deleted with the asset.

**Queue `capture-ai`** in `packages/jobs`, job `{ type: 'judge', assetId }` with job id `judge:<assetId>`, three
attempts with exponential backoff. Producers: the worker, when a scan or a repair child reaches `ADMIN_REVIEW` or a
root is rejected with a repaired child made (the places are `pipeline.ts` L149 to L159 and L465), and the API for an
admin's "judge again". Consumer: `CaptureAiProcessor` in `apps/api` (concurrency 1). The API becomes a queue consumer
for the first time; it runs in the one API container, the work is I/O only (object reads and one model call).

**A judge job:**

1. Loads the asset and its root; stops with `SKIPPED/DISABLED` when `CAPTURE_JUDGE_ENABLED` is false or the capture
   budget is 0, without a row for products of non-capture uploads (a vendor's own FBX or GLB is not judged in v1).
2. Reads the root's live evidence frames (`NO_EVIDENCE` when there is no set, `EVIDENCE_GONE` when it expired between
   the list and the read) and the renders of the asset from the review bucket (`NO_RENDERS` when the manifest is
   absent). New `StorageService.getReviewObject(key)`: a read by exact key from the manifest, size-capped.
3. Calls `capture-judge` with the frames (cached block), the renders (for a repair child: before and after) and the
   product's name, category and declared size. Effort medium, timeout 100 s, `operationId`
   `judge:<assetId>:<inputsHash>`, lease `vendor:<id>` taken by the processor and passed in.
4. Stores the answer. `AI_BUDGET_EXCEEDED` gives `SKIPPED/BUDGET` (no retry); `AI_BUSY`, a timeout and a 5xx are
   retried by the queue; a refusal or an unusable answer gives `FAILED` after the attempts.

The asset's status is not changed by a judgement (owner decision 5: an admin approves; see the open question).

**The answer** (structured output): `score`, `layout`, `detail`, `materials`; `flaws`, each `{ code, view, severity }`
with `code` one of `HOLE`, `MELTED_SURFACE`, `LEFTOVER_PIECE`, `SURROUNDINGS_FUSED`, `BLURRY_TEXTURE`,
`BAKED_HIGHLIGHT`, `BAKED_SHADOW`, `COLOUR_CAST`, `DARK_SIDE`, `MISSING_PART`, `WRONG_PROPORTION`, `OPEN_BACK_VISIBLE`;
`advice`, each one of `RESHOOT_MORE_LIGHT`, `RESHOOT_SOFTER_LIGHT`, `RESHOOT_SIDE_PASS`, `RESHOOT_SLOWER`,
`RESHOOT_CLEAR_SURROUNDINGS`, `REMOVE_ITEMS_ON_PRODUCT`, `ADD_CLOSEUP` (with `params.part`), `USE_PHOTO_ROUTE`,
`CHECK_SIZE`; `routeAdvice`; `noteTr`. Codes, not sentences, go to the vendor: web and mobile already localise
`{code, params}`; the keys are added under `captureAdvice.<CODE>` in OC-09 and OC-06. Only `noteTr` is free text and
only admins see it.

**Exposure (API only here):** the vendor and admin asset responses gain `aiReview`: for the vendor `{ status, advice,
routeAdvice }`; for admins also the scores, flaws, `noteTr` and `skipReason`. `POST admin/assets/:id/judge` enqueues
again (audit row). The admin costs endpoint gains the month's capture spend per feature.

### 2. Pre-check (inline, before the shoot)

`POST vendor/products/:productId/capture-precheck`: multipart, 1 or 2 photos under the evidence frame rules (baseline
JPEG, 2 MB, decoded and resized to 1280 px in the API as evidence frames are; reuse the interceptor with a limit of 2),
approved vendor, object product, 10 a minute and 30 a day per user. The photos are held in memory for the call and
not stored. It needs the vendor's current `OBJECT_CAPTURE` consent (part 4): the photos go to the AI provider.

The answer of `capture-precheck` (Haiku, effort low, timeout 20 s): `route` (`SCAN`, `PHOTO`, `EITHER`), `complexity`
(`SIMPLE`, `MEDIUM`, `COMPLEX`: how many distinct parts and details the product has), `reflective` (`NONE`, `PARTS`,
`MAIN_SURFACE`), `sizeCheck` (`OK`, `MISMATCH`, `UNKNOWN`, with the width-to-height ratio it reads from a frontal
photo), and `advice` codes: `USE_PHOTO_ROUTE`, `REMOVE_ITEMS_ON_PRODUCT`, `MORE_LIGHT`, `LEFT_SIDE_DARK`,
`RIGHT_SIDE_DARK`, `AGAINST_WALL_USE_FIXED_MODE`, `CLEAR_SURROUNDINGS`, `CHECK_SIZE`, `PHOTO_NOT_FRONTAL`.

`sizeCheck` exists because of the first owner product: the declared 2064 x 2160 mm did not fit a wardrobe that is 1.2
times as wide as high in every photo, and neither the builder nor the reviewer said so. Code compares the ratio the
model reads with the declared one and sets `MISMATCH` beyond 15 %; the model only reads the ratio.

Stored: table `capture_prechecks` (`productId`, `vendorId`, the answer, `aiCallId`, `createdAt`), the latest row per
product is what later steps read. `complexity` is what a build job may use to pick a cheaper model for simple
products (owner request, 2026-11-13); the routing itself is measured in the spike first and built in OC-10.

Errors follow `ai/ai-http.ts` (budget 503, busy 429); the client shows "the check is not available now" and lets the
vendor go on: a pre-check never blocks a shoot.

### 3. Leave check (after OC-06 sends frames)

After a shoot and before the vendor walks away: the selected frames are checked for missing sides and blur by
`capture-precheck` and answered with the same advice codes (`RESHOOT_SIDE_PASS`, `ADD_CLOSEUP`). It is the evidence
upload followed by one cheap call, and it is specified in detail with OC-06c, when frames exist.

### 4. Consent (shared with OC-06, built first)

`OBJECT_CAPTURE` joins the legal-text mechanism that M9 brought (`packages/legal`, versioned text with a sha256): a
document `object_capture/{tr,en}/v1.md` (the wording the owner agreed in content: photos are kept privately for up to
30 days, used to check and repair the model, sent to an AI service for that, deleted on approval, withdrawable), the
type in `ConsentKey` and `CONSENT_POLICY`, a grant route and a withdraw route a vendor user may call (today's
`ConsentsController` is customer-only), and `withdrawConsent` wired to the withdraw route. The evidence upload keeps
accepting a version number and additionally a `textSha256`; the pre-check requires an active row. Without consent a
vendor can still scan and upload a model: nothing is sent to the AI and no judgement is made (`NO_EVIDENCE`).

## Settings

`CAPTURE_JUDGE_ENABLED` (default false), `CAPTURE_PRECHECK_ENABLED` (default false); the budgets and models of OC-04.
The judge's and the pre-check's prompts live in `apps/api/src/capture-ai/prompts.ts` with a version constant that is
part of `inputsHash`.

## Increments

1. **08a consent** (with OC-06b): legal text, policy, vendor grant and withdraw routes, tests.
2. **08b judge:** table, queue, processor, review-object read, prompt and schema, worker enqueue, `aiReview` in the
   responses, admin re-judge, unit tests with a fake AiClient, an e2e with the queue, and a live check on stored
   spike data (the mirrored wardrobe's unusable scan must come out low with `USE_PHOTO_ROUTE`; a clean synthetic
   reconstruction must come out high), a few cents.
3. **08c pre-check:** endpoint, table, prompt, tests, a live check on the owner's products including the size
   mismatch.
4. **08d leave check** with OC-06c.

## Not here

- Any UI (OC-09 for web, OC-06 for mobile).
- Auto-approval, and the photo route's build job (OC-10).
- Mail or push notifications: vendors poll, as today.

## Open questions

1. **For the owner:** when a judgement is low, should the asset stay in `ADMIN_REVIEW` with advice shown to the vendor
   at once (proposed: the admin still decides, the vendor does not wait for the admin to learn what to redo), or be
   rejected automatically below a threshold (faster, but an AI rejection without a person)?
2. **For the owner:** does the vendor see the number, or only the advice (proposed: only the advice; the number is for
   admins)?
3. **For the review:** a BullMQ consumer in the API against a polled claim on `capture_judgements` (the evidence sweep
   already polls). The queue gives retries and an immediate signal from the worker; the poll needs no producer in the
   worker and survives a lost job. Which fits the one-container deployment better?
4. **For the review:** 256 px renders are small for a judge. Render 512 px for judged assets (Blender time per scan),
   or judge on what exists and measure first?
