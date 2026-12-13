# OC-10a — The photo model as a job, and corrections from the vendor

Status: spec rev 2 (2026-11-14), after the architect review of rev 1 (`OC-10a-review-rev1.md`; what it changed is at
the end) and the owner's answers of the same day. Nothing built. First slice of OC-10 (`OC-00-plan.md` §10) with the
part of OC-11 the spike has proven (a poor scan as a measurement, the frame layer). Depends on OC-04, OC-05, OC-08a
(built) and OC-02 (Blender where the worker runs: without it nothing here can render). Part 0 (the measurement) is done
and is in this revision.

## Goal (owner, 2026-11-14)

1. **Wiring.** A product with photos, a stated size and optionally a (possibly poor) scan gets its model without a
   hand-started step by us: prepare photos → scan-measure (if a scan exists) → draft by Claude → build → frame layer
   (thin metal frame) → code checks → renders → a candidate model on the product. Off by default; capture sub-budget;
   a spend cap per product.
2. **Corrections from the vendor.** Look at renders beside the photos, mark a region, write one sentence, optionally
   state a count; one correction round restricted to that layer; the new model beside the old; accept. When a code
   check or Claude's own `uncertain` list does not know, the system asks, with closed questions where possible.

## Rules and owner decisions carried in

- Rule 1: Claude API + worker only. Rule 11: an AI judgement never rejects. Rule 12: vendors see advice and a
  three-step band, never a score. Rule 13: a consent text leaves draft only with the lawyer's written approval.
- Rule 19: no invented detail; every layer has an automatic check independent of the model that built it; a failed
  check goes back or to review, never ships silently.
- Rule 21: the referee's score does not rank or gate versions (chair v7, approved by the owner, scored 72; v5 and v6,
  which he corrected, scored 80). **No same-model review step exists in this slice**; the vendor's acceptance and the
  code checks decide.
- Owner answers (2026-11-14), folded in below:
  1. The vendor starts a run with a "build my model" button once photos and size are in. Nothing starts by itself.
  2. 6 correction rounds and 6 USD per product, over all runs of the product. At the cap the vendor accepts what
     exists or asks the team. The vendor's monthly capture ceiling is raised to fit (number: open question 2).
  3. An admin sees a photo model only after the vendor accepts a version.
  4. A version with an open check failure may be accepted after the vendor confirms "the product is like this"; the
     flag stays visible to the admin.
  5. A framed product without a scan is built, its frame flagged as unmeasured, and a quick scan is suggested.
  6. The consent text gets a line for written corrections (and, from the review, more: see "Consent").

## Part 0: what the spike's calls took (measured, read-only)

From `capture-spike-data/_spike/calls.jsonl` (264 ledger lines, 20.75 USD, Opus 5.5 unless said; `outputTokens`
includes thinking). Successful calls only.

| Task (ledger role) | n | Seconds p50 / max | Output tokens p50 / max | Prompt tokens max | USD p50 / max |
| --- | --- | --- | --- | --- | --- |
| first draft (`blueprint`) | 17 | 27 / 88 | 2 659 / 8 385 | 28 193 | 0.11 / 0.31 |
| review with revision (`review`, not carried over) | 28 | 33 / 118 | 3 330 / 10 836 | 33 729 | 0.09 / 0.24 |
| frame (`frame`) | 5 | 136 / 213 | 12 369 / 19 455 | 43 999 | 0.46 / 0.59 |
| frame fix (`frame-fix`) | 1 | 21 | 2 169 | 42 542 | 0.08 |
| owner's revision (`owner-revise`) | 1 | 242 | 23 249 | 40 422 | 0.66 |
| frame check, owner review (dropped steps) | 1 + 1 | 187, 219 | 16 252, 19 734 | 40 145 | 0.52, 0.59 |

No call was cut off by its token limit. The revise call ended 751 tokens under the client's cap of 24 000. Samples of
the two expensive tasks are thin (5 and 1), so the rule uses the maximum, not a percentile:

- **Deadline = 1.5 × the longest call seen.** Draft, repair, fix: 135 s. Frame and revise: 365 s.
- **Output cap = 1.25 × the most tokens seen, rounded up.** Draft, repair, fix: 12 000. Frame and revise: 32 000, so
  `AI_TOKEN_CAPS['capture-build']` rises from 24 000 to 32 000; one worst case on Opus becomes 1.04 USD (80 000 prompt
  tokens written to cache 0.40 + 32 000 output 0.64; it is 0.88 today, `ai.client.ts:327`).
- **Lease.** The global `AI_LEASE_TTL_SECONDS` (120, every AI lease) is not raised. `AiLeaseService.acquire` takes a
  TTL per scope; the new scope `build` has 400 s (deadline + 35 s). The runner's row lease is 480 s and the runner
  refuses to start when the scope's TTL is under deadline + 5 s (as `capture-judge.runner.ts:63-70`).
- Part 4 re-measures both through the real client with the generalised prompts, and tries effort `medium` for the
  revise task; the numbers above are replaced by what it finds, by the same rule.
- First model, from these numbers: 0.11 to 0.31 without a frame, about 0.7 to 1.0 with one. A correction round:
  0.46 to 0.66. This agrees with the owner's 1 to 2 USD and 0.5 to 1 USD.

## What the code gives us today (verified 2026-11-14, lines as of `c51f747f`)

Spike, run by hand:

- `apps/api/test/live/capture/spike.live.ts`: a vitest file, modes by env (`:132-143`): `build` (`runCell :434`),
  `revise` (`runRevise :872`), `frame` (`runFrame :1013`), `rescore`, `experiment`. Direct SDK calls (`:1180`, 15
  minutes), a file ledger, the worker CLI as a child without the key (`:197`). `best` is the model's own review score
  (`:514`).
- Feedback file: `{"points":[{"tr","en"}]}`, 1 to 12 (`prompts.ts:336`), plus `counts.hubRingBars` (`frame.ts:755,
  763`), the only stated count.
- `frame.ts` is pure, imports only `@keyif/scene-engine/blueprint`, and only the API side calls it: `scanLandmarks
  :191`, `barsToCylinders :398`, `checkConnections :604` (ends within 10 mm of floor, hub, hoop or a bar),
  `replaceFrame :683`, `landmarkMapSvg :707`. Its prompts are written for one chair (`prompts.ts:478-512`); `runFrame`
  throws without a ring (`spike.live.ts:1036`) or a scan (`:1023`), and fails the cell on a loose end (`:1135`).
- `experiment.ts:150, 265`: `DRAFT_FIELD_LAYERS`, `draftDiff`. A draft's `uncertain`: at most 5 free strings
  (`draft.ts:244`).
- `apps/worker/src/photo-model/` is a CLI. `buildPhotoModel` (`build.ts:81`) reads photos (colour samples `:112-124`,
  front photo `:130-143`, swatch tiles `:158-180`, wrapped never mirrored), puts pieces of them **into the GLB**,
  normalises and validates with the worker's `../glb.js`, renders through `runBlenderLocal` (`render.ts:5`).
  `measureScan` (`scan-measure.ts:298`) turns the scan until it is mirror-symmetric with its tallest part at the back
  and slices up to 0.44 m (`:5-7, 322`): a chair's rule.
- Checks that exist: bar ends, `hubRingBars`, builder issues (`build.ts:149-372` in `scene-engine`: `COPLANAR_OVERLAP`,
  `NOT_ON_FLOOR`, `OFF_CENTRE`, `BOUNDS_UNDERFILLED`, `PART_DROPPED`, `PART_CLAMPED`), `validateGlb`, swatch outcomes,
  stated against sampled colour with its spread (`build.ts:26-34`). Not existing: part intersection, support, a
  scan-size verdict, pattern direction or scale, anything for detail.

Product:

- A scan is `Asset3D` with `tier = TIER3_VENDOR_SCAN` (`schema.prisma:1193`); the model is the asset with
  `isCurrent`; size is `Product.width/depth/height` in metres. Upload → `process-asset` → `ADMIN_REVIEW` → approve →
  `setCurrent`. A rejected scan stores **no GLB** (`pipeline.ts:138-152`); only a partial scan keeps a key
  (`:325-331`). Review renders are made only for `TIER3_VENDOR_SCAN` (`pipeline.ts:271`).
- Evidence: a row is due for the sweep when `asset_id IS NULL` and live only when it is not
  (`evidence-sql.ts:10-17`); approval expires by `asset_id` (`capture-evidence.service.ts:232-237`); frames are
  baseline JPEG, at most 1280 px. The consent text in force is titled "Scan photos", covers "photos taken during the
  scan", and says "The photos are used only for this" (checking and repairing a model, advice on the shoot)
  (`packages/legal/documents/object_capture/en/v1.md`).
- Storage: `getReviewObject` takes only `review/scan-repair/…` PNG keys of at most 512 kB (`review-keys.ts:13`,
  `storage.service.ts:19, 198`); the API cannot write to the review bucket; `S3_REVIEW_BUCKET` is optional.
- Blender in production: outputs are a closed list of ten names (`runner-link.ts:36`, `convert.ts:167-168`), every PNG
  must be 256 × 256 (`convert.ts:258`), the runner's limit is 180 s (`:189`), `maxArgs` 8. Valkey keeps nothing over a
  restart (`infra/docker-compose.prod.yml:33`). The API has 1 GB, the worker 4 GB and 2 CPUs (`:138, 213-215`).
- `AiClient`: `capture-build`, `capture-review` have no caller; 20 images, 48 blocks, 12 MiB, 80 000 prompt tokens;
  `timeoutMs` ≤ lease TTL − 5 s (`ai.client.ts:246`); `leaseScope` accepts only `judge` (`:275`);
  `operationUsage(operationId)` sums a ledger operation (`ai-usage.service.ts:59`). Budgets: capture 0, vendor month 5
  (`env.schema.ts:142, 144`).
- Photo slots already exist as one shared list, written for this spec by OC-08c: `CAPTURE_PHOTO_SLOTS` (`FRONT`,
  `DIAGONAL_LEFT`, `DIAGONAL_RIGHT`, `SIDE`, `BACK`, `CLOSEUP`), `CAPTURE_PHOTO_REQUIRED`, `missingPhotoSlots`
  (`packages/scene-schema/src/captureAdvice.ts:124-133`); the pre-check answers one slot per photo
  (`capture-ai/precheck-rules.ts:140-142`). **This spec uses that list and adds nothing to it.**

## Design

### D1. A polled runner in the API drives; the worker measures a scan and renders

`PhotoModelRunner` in `apps/api/src/photo-model/`, built like `CaptureJudgeRunner` (timer, `runOnce` in tests, claim
with `SKIP LOCKED`, lease token, look-ahead). A claim runs on through steps that need no call and no worker.

One round, in this order (code checks before any render, one Blender run per round):

| Step | Where | What |
| --- | --- | --- |
| `PREPARE` | API | read the set, check slots and size, pick the images (D9) |
| `SCAN_MEASURE` | worker | first round only, when the product has a scan (D4) |
| `SIZE_QUESTION` | — | the one place a run waits for the vendor (D4) |
| `DRAFT` or `REVISE` | API, `capture-build` | first round: `blueprintTask`; later rounds: D6 |
| `BUILD` + `CHECK` | API thread, no call | build without render; D5's checks |
| `FIX` | API, `capture-build` | at most one call that is given **all** failing checks, or the build's error; then `BUILD` + `CHECK` once more |
| `FRAME` (+ fix) | API, `capture-build` | only under D4's condition: landmarks, `frameTask`, bars, `checkConnections`, one `frameFixTask` |
| `RENDER` | worker | normalise, `validateGlb`, six views; result written to the version row |
| `READY` | — | the version is shown with its flags and questions |

**Paid calls per round, at most:** first round 5 (draft, one repair when the answer does not parse or build, one
combined fix, frame, frame fix); a `PARTS` or `SURFACE` round 3 (revise, repair, fix); a `FRAME` round 2. A test
counts them at the maximum. Whatever still fails after that is a flag or a question, never another call.

**The build runs in the API, in one `worker_threads` thread** (one build at a time, a time limit of 30 s, a memory
ceiling), not on the event loop and never holding the evidence decode mutex across a build; each photo is decoded once
per build. Reason for the API: the build needs the photo files and the worker must not read evidence (OC-05). What
this guarantees, exactly: the worker never gets a photo file, a photo key or evidence credentials. It **does** get
photo pixels inside the GLB it renders (front photo, swatch tiles); that file is ours and is what gets published.
Alternative B (copy the photos to a prefix the worker reads) is rejected: it gives a process that parses hostile files
the photo files themselves. Part 1b measures build time and peak memory with 12 photos on the server's CPU before
part 7 starts.

**Worker jobs** on the existing queue: `photo-model-scan { runId }` and `photo-model-render { versionId }`. The
payload carries ids only; the worker reads keys and sizes from the row.

- Job ids without a colon: `pm-scan-<runId>-<try>`, `pm-render-<versionId>-<try>`.
- A waiting row has `workerDeadlineAt` and `workerTries`. Deadlines: scan 5 minutes, render 6 minutes (to be replaced
  by 2 × what part 3b measures on the server). After the deadline the runner enqueues once more; after the second
  deadline the run is `FAILED/WORKER_TIMEOUT`. A refused enqueue counts as a try.
- The worker writes once: `UPDATE … WHERE id = $1 AND status = 'RENDERING' AND worker_tries = $2`. A late or doubled
  delivery changes nothing. It writes a result or a failure code: `BLENDER_UNAVAILABLE`, `RENDER_FAILED`, `VALIDATION`,
  `SCAN_UNREADABLE`. `BLENDER_UNAVAILABLE` on a scan job lets the run go on without a measure; on a render it fails
  the run and pauses enrolment for 30 minutes.

### D2. Photos: a product photo set is evidence without a scan

`capture_evidence` gains `purpose` (`SCAN_FRAMES`, `PRODUCT_PHOTOS`) and `slots` (one `CapturePhotoSlot` per frame).

- **Live and due (B1).** `DUE_EVIDENCE` and `LIVE_EVIDENCE` take the purpose: a missing asset makes a row due (and
  not live) only for `SCAN_FRAMES`. Everything else in both fragments is unchanged.
- **Approval.** Approving a `TIER3_PHOTO_MODEL` asset expires the product's live `PRODUCT_PHOTOS` set in the approve
  transaction (found through the version's run). Scan approval is unchanged.
- **One live `PRODUCT_PHOTOS` set per product, append-only while a run uses it.** `POST …/photo-set` creates it (3 to
  12 photos, each with a slot; `missingPhotoSlots` must be empty). `POST …/photo-set/photos` adds frames at the end,
  up to 12; numbers never move. Each version stores the sha256 list of the frames it was built from, and a build
  refuses a set that does not start with that list. Adding photos is a round (`origin: PHOTOS_ADDED`). Replacing the
  set cancels the run; the UI says so first.
- The vendor names the slot; when the pre-check is on, its slot per photo is the proposal the vendor confirms. Listing
  images and the photo set are still uploaded separately: a known departure from rule 15 until OC-08c feeds this.
- Expiry stays 30 days from the first upload (database CHECK); appending does not extend it.
- Web uploads are re-encoded in the browser to baseline JPEG under 2 MB at the stored edge (the decoder takes nothing
  else). Stored edge: 2048 px on the long side (owner's answer to open question 1), at most 2 MB stored per photo (a
  larger result is encoded again at lower quality). Scan frames stay at 1280 px.
- `ProductImage` (public listing images) is never read by this route.

### D3. Consent (B2)

- `OBJECT_CAPTURE` gets a text **version 2** (`tr` and `en`) that names, beside what v1 says: photos uploaded for a
  product without a scan; building the model from them; **pieces of the photos becoming part of the model** (a front
  photo, surface patches), which is published when the model is approved; the vendor's written corrections and
  answers, sent to Claude and kept with the run.
- **Required version per purpose:** `SCAN_FRAMES` 1, `PRODUCT_PHOTOS` 2. The photo-set upload, the build button and
  the runner (at every claim) require a grant of at least the purpose's version; the judge's check is unchanged.
- **Dark in production** until the lawyer releases v2 (rule 13): a draft text is not grantable there, so no product
  photo set, no run. Development and the owner's own data are not affected. The switch (D10) is a second lock, not a
  substitute.
- **Order of release (part 2c; found in the review of part 2a).** `ConsentsService.grant` accepts only the policy's
  latest text and, in production, only a released one. Raising `latest.OBJECT_CAPTURE` to 2 while version 2 is a draft
  therefore stops **every** new `OBJECT_CAPTURE` grant in production, scan frames included, until version 2 is
  released (version 1 can no longer be granted, version 2 not yet). Existing grants keep working. Either raise
  `latest` in the same deploy as the lawyer's release, or accept that gap knowingly. The photo-set routes need both:
  `latest` at 2 or above and the text grantable (`isObjectCapturePurposeReleased`).
- Withdrawal expires the user's sets as today, and cancels the runs that use them (D8 purges their files).
- Readers: a product photo is served only to users of the vendor that owns the product (proxied, D8). An admin sees a
  run's renders, flags and texts, not its photos, in this slice.

### D4. The scan as a measurement, for any product (B6)

- **Which scan:** the product's newest root `TIER3_VENDOR_SCAN` asset, whatever its status.
- **Reaching it:** the worker reads the asset's raw file and converts and normalises it with the pipeline's own code
  (it already parses that file), then measures. `process-asset` is not changed and nothing new is stored. A USDZ needs
  Blender; without it the run goes on unmeasured.
- **Size, yaw-free:** height, and the long and short side of the smallest rectangle around the footprint, against the
  declared height and the sorted declared width and depth. No axis is named, so a quarter turn cannot fake a mismatch.
- **Threshold:** nothing is asked until it is calibrated on the owner's scans (part 6; rule 18). Starting values: a
  ratio beyond 1.35 (the pipeline's own tolerance, `pipeline.ts:319`) asks; between 1.15 and 1.35 is recorded only.
- **The one waiting rule:** a size mismatch holds the run before `DRAFT` (`status: WAITING_VENDOR`), because every
  later call would be wasted on a wrong size. The question offers: the entered size is right (continue), use the
  scan's size, enter a new size. The last two change `Product.width/depth/height` through the product's own update
  (the asset is later checked against the product's size, not the run's), then the run continues. **Nothing else makes
  a run wait** (open question 5 confirms this).
- **Feet and legs:** slices run from the floor to the underside of the lowest part of the draft that is not frame
  (0.44 m when the draft has none). Landmarks are used only when the yaw is trusted: the scan's symmetry share is at
  least a value set in part 3a from the owner's scans. Below it the frame is `FRAME_UNMEASURED`.
- **Frame layer condition:** the draft has frame parts (`frameStyle().material !== null`, bar radius ≤ 15 mm) and a
  trusted measure with at least 3 feet. Ring landmarks only when the draft has rings.
- No scan, or an untrusted one: the frame stays as drafted, flagged `FRAME_UNMEASURED`, and the vendor is told a quick
  scan lets the system measure the legs (owner answer 5).
- A bar with no scan landmark within reach is flagged `FRAME_BAR_FROM_PHOTOS`. Loose ends after the one fix are
  `FRAME_END_LOOSE` with a question each; the run does not fail.
- The frame call gets the photos and the landmark map (drawn in the API, no Blender), not renders. That differs from
  the spike's evidence and is measured in part 4.

### D5. Checks in code, per layer (rule 19)

"Independent" = the check uses evidence other than what the model wrote.

| Layer | Check | Independent | Exists | Code | On failure |
| --- | --- | --- | --- | --- | --- |
| size | scan against declared size | yes (scan) | new | `SIZE_MISMATCH` | the run waits (D4) |
| size | without a scan | **no** | — | `SIZE_UNCHECKED` | flag; the pre-check's photo ratio fills this when OC-08c is on |
| structure | fill, floor, centre, dropped or clamped parts | partly (geometry rules) | yes | builder codes | `FIX` |
| structure | parts passing through each other | partly | new, in `scene-engine` | `PARTS_INTERSECT` | `FIX`, then question |
| structure | every part touches the floor or a part | partly | new | `PART_FLOATS` | `FIX`, then question |
| structure | stated counts against what was built | yes (the vendor) | one key; generalised (D6) | `COUNT_DIFFERS` | `FIX`, then flag |
| frame | every bar end touches something | partly | yes | `FRAME_END_LOOSE` | frame fix, then question |
| frame | bars lie where the scan has legs | yes (scan) | new: bar against landmark chain | `FRAME_BAR_FROM_PHOTOS` | flag |
| frame | bar paths against the photos | **no** | — | `FRAME_UNMEASURED` (no scan) | flag |
| detail | handles, grips, frames, bands | **no** | — | `DETAIL_UNCHECKED` | flag |
| materials | stated colour against the sampled patch | yes (photo) | measured today, verdict new | `COLOUR_DIFFERS` | flag |
| materials | swatch used, too small, on a reflective material | yes | yes | `SWATCH_*` | flag; a close-up is asked for |
| materials | tile keeps the patch's direction and scale | partly (catches our code, not the model's `quarterTurn`) | new | `PATTERN_DIRECTION`, `PATTERN_SCALE` | flag and question |
| correction | fields changed outside the round's layer | yes | yes (`draftDiff`) | `CHANGED_OUTSIDE_LAYER` | `FAIL` to confirm (D6) |
| file | `validateGlb` at the product's size | yes | yes (worker) | validation codes | run `FAILED` |

- Status per check: `PASS`, `FAIL`, `UNCHECKED`. A `FAIL` can be accepted only after the vendor answers its question
  or confirms "the product is like this" (owner answer 4); it travels to the admin.
- An `UNCHECKED` layer is not a silent pass: the compare view opens on that layer first, and accepting requires the
  vendor to tick, per unchecked layer, that they compared it with their photos. That tick is the stated check.
- Band (rule 12), from checks only: **good** (no `FAIL`, no open question), **needs work** (a `FAIL` or an open
  question), **re-shoot** (a required slot missing or a close-up asked for). `UNCHECKED` does not lower the band:
  detail is never checked in this slice, so a band that counted it would always read "needs work" and say nothing.

### D6. A correction

Row `photo_model_corrections` (from the spike's feedback file):

| Field | |
| --- | --- |
| `runId`, `roundId`, `baseVersionId` | points sent together are one round; the base may be any version (that is how a vendor goes back) |
| `text` | one sentence, at most 300 characters after control characters are stripped (at parse, not only in the DTO); sent in a delimited data block; no English line |
| `layer` | chosen by the vendor: `FRAME` (legs, bars), `PARTS` (shape, number, place), `SURFACE` (colour, material, pattern) |
| `photo` | optional `{ index, rect }`, 0..1 on the stored frame |
| `render` | optional `{ versionId, view, rect }` on one of the six views |
| `counts` | optional, closed keys: `LEGS`, `DOORS`, `DRAWERS`, `SHELVES`, `CUSHIONS`, `BARS_AT_MARK` (bars meeting inside the marked region; `hubRingBars` generalised). A key is offered only where code can count it |

- One round = 1 to 5 points of one layer → one version. `POST …/corrections` is 409 unless the run is `READY` or
  `ACCEPTED` and no round is queued.
- `FRAME`: `frameTask` with the points as ground truth; `replaceFrame` guarantees nothing else changes. Where D4's
  condition does not hold it runs as `PARTS`, and the version says the guarantee did not apply.
- `PARTS`, `SURFACE`: the revise task with the points and one composed image per point (photo crop beside render
  crop; made in memory for the call, never stored).
- `CHANGED_OUTSIDE_LAYER` is a `FAIL`: the old-beside-new view lists the fields, and the vendor confirms or goes back.
  Its rate is recorded; the code merge of OC-01c is built only if it fires on real rounds.
- No review call after a round.

### D7. Questions

Row `photo_model_questions`: `runId`, `versionId`, `source` (`CHECK`, `MODEL`), `code`, `params`, `kind` (`COUNT`,
`CHOICE`, `YES_NO`, `TEXT`), `options`, `photoIndex`, `answer`, `status`.

- From checks, closed, texts from one code list in `@keyif/scene-schema` beside the advice codes: `SIZE_MISMATCH`,
  `LEG_COUNT` (scan feet against model legs), `BAR_END` (the floor, another bar, the seat's ring, no such bar),
  `PART_FLOATS`, `PARTS_INTERSECT`, `PATTERN_DIRECTION` (two thumbnails).
- From the model, with the draft itself (no extra call): a `questions` list `{ kind, subject (closed), part, text,
  options }`, asked for in Turkish, each text at most 160 characters, no numbers that read as a rating; the lenient
  parser drops what it does not know; clients treat the text as untrusted. `uncertain` strings without a closed twin
  are shown with a free-text answer. At most 5 open questions per version.
- The answers of one sitting are one round (`origin: ANSWER`). They enter the next task as stated facts; a count
  answer becomes a stated count. When vendor, scan and photos disagree on a count the question is asked again with the
  evidence shown.
- Only `SIZE_MISMATCH` holds a run (D4).

### D8. Storage (B3)

| What | Where | Rule |
| --- | --- | --- |
| photos | evidence bucket, `evidence/<id>/NN.jpg` | as OC-05 |
| a version's unnormalised GLB (the render job's input) | review bucket, `review/photo-model/<runId>/<n>/build.glb` | written by the API |
| normalised GLB | `…/<n>/model-<sha256>.glb`, at most 6 MiB (the asset budget is 5) | written by the worker |
| six renders | `…/<n>/<sha256>-<view>.png`, 768 px, at most 1.5 MB each (size confirmed in part 3b) | written by the worker |
| composed looks, landmark map, downscaled photos | memory only | never stored |
| the accepted model | the product's raw key, as an upload | a copy; the asset no longer depends on the run |

- One key validator for `review/photo-model/…`, shared by API and worker. The API gains `putReviewObject` and a read
  for these keys with its own caps and sha check. Vendor reads are proxied (`private, no-store`), never presigned.
- **Gate:** no enrolment and no claim while the review bucket or evidence storage is unset (as the judge's `gate()`).
- **Purge.** A run's files hold photo pixels, so they follow the set: they are deleted when the set expires or is
  purged (30 days, approval, withdrawal of consent, withdrawal by the vendor), when the run is cancelled, or when the
  product is deleted. Mechanism: `purgeDueAt` on the run, claimed and deleted by prefix like the evidence sweep,
  `purgedAt` set; the run is then `EXPIRED` and keeps its texts and check results without images. Database checks
  cover it. The vendor is shown the date; a version must be accepted before it.

### D9. Images in one call (M9)

One pure function in `image-budget.ts` picks them; the client's limits are 20 images, 48 blocks, 12 MiB.

| Task | Photos | Other images | Most |
| --- | --- | --- | --- |
| draft, repair, fix | up to 12 | — | 12 |
| revise | up to 12 | one sheet of the six renders, one composed image per point (≤ 5) | 18 |
| frame, frame fix | up to 12 | landmark map; side and back photo crops beside the same views' renders when a version exists (≤ 2) | 15 |

Photos come first, in set order, downscaled to 1280 px with identical bytes in every step of a run; the cache flags
sit on the last photo and the last image. Over 12 MiB: `CLOSEUP` photos no point refers to are dropped first, then
all photos go to 1024 px. A test builds the largest revise round. Steps a render apart can miss the five-minute
cache, so part 4's cost is the cost to quote, not the spike's.

### D10. Runs, versions, acceptance (M4, M8)

- `photo_model_runs`: one live run per product (`PENDING`, `RUNNING`, `WAITING_WORKER`, `WAITING_VENDOR`,
  `WAITING_BUDGET`, `READY`, `ACCEPTED` are live; `FAILED`, `CANCELLED`, `EXPIRED` are not). Columns: step, claim
  columns as `capture_judgements`, `workerDeadlineAt`, `workerTries`, `evidenceId`, `scanAssetId`, `scanMeasure`,
  `promptVersion`, `resumeAt`, `purgeDueAt`, `purgedAt`, `failureCode`.
- `photo_model_versions`: `runId`, `n`, `parentVersionId`, `origin` (`FIRST`, `CORRECTION`, `ANSWER`, `PHOTOS_ADDED`),
  `layer`, `draft`, `frame`, `buildReport`, `checks`, `frameShas`, `status`, `assetId` (unique). Written once by the
  API at creation; `glbKey`, `renders`, `validation` and `status` are written once by the worker under the guard of D1.
  No table and no stored answer has a score field; a test walks the stored JSON for a numeric `score` key.
- Versions are ordered by `n`. Nothing is "best".
- **Accept** (owner answer 3): takes the product lock, then creates the asset (tier `TIER3_PHOTO_MODEL`, format `GLB`,
  the normalised GLB copied to the raw key) and enqueues `process-asset`, in the order approve uses
  (`object-promotion.ts:6-10`); a failed enqueue fails the asset as an upload does and the vendor may accept again.
  The pipeline gives validation, mobile and USDZ files and `ADMIN_REVIEW`; it gives **no review renders and no
  judgement** for this tier, so the admin detail reads the version's renders, flags, corrections and answers from the
  run (open question 3: whether the admin also gets an AI note).
- A second accept is refused while an asset of the run is in `ADMIN_REVIEW`. After an admin's rejection the run is
  `READY` again and correctable until its set expires. After approval the set and the run's files are gone (D2, D8); a
  later change needs new photos and a new run.
- The tier value ships with the accept part, not before, with every place it reaches: both web unions
  (`vendor/products.api.ts:185`, `admin/products.api.ts:79`), the tier texts, `api-client` schema, the live-mirror
  input enum (`live-mirror-input.ts:29`), approval (D2).
- `GET …/photo-model` (polled every 2.5 s) returns state, step, band, versions' ids, flags and render refs,
  questions, rounds left, and `resumeAt`; never a draft, a build report, a score or an amount.

### D11. Settings and money (B5)

- `PHOTO_MODEL_ENABLED` (default false; off: nothing is enrolled or claimed, rows wait).
  `PHOTO_MODEL_CATEGORIES` (category ids the button is offered for; empty = none; gate G1, open question 4).
- **Product cap: 6 rounds and 6 USD over all runs of the product, for the product's life** (owner answer 2; an admin
  may reset it). Rounds count corrections, answers and added photos; the first model counts in USD only.
- **Spend is read from the ledger, not from versions:** every call of a run carries `operationId = pm-<runId>`, and
  the product's spend is the sum of `operationUsage` over its runs. Failed, timed-out and aborted calls (booked at
  their worst case, 1.04 USD) are therefore counted. A deploy aborts a call in flight and books it so.
- **How the product cap is applied:** a round starts only while the product's booked spend is at most 5.34 USD (the
  cap minus one measured revise call, 0.66). Inside a round the call count is bounded (D1), and a call that ended in a
  transient fault is sent again only while the booked spend is still under the cap. So a product can end up to one
  round over 6 USD. The true worst case, every call of that round at its token cap: 5.34 + 5 × 1.04 = 10.54 USD for a
  first round (6.00 + 5 × 1.04 = 11.20 when a retry starts just under the cap), 3.12 over for a revise round, 2.08 for a
  frame round; measured rounds cost 0.3 to 1.0. A ledger row of a run without a cost (an answer that was not billed: a rate limit, an auth failure) counts as nothing; the alternative, reserving a worst case per call, would make the last 1.04 USD of 6
  unusable and stop most products one round early. The vendor, capture and app ceilings stay worst-case guarded by
  `AiClient` as today; their last 1.04 USD is unusable by design.
- **Vendor month:** `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` proposed 20 (three products at their cap, or about ten
  typical ones, plus judgements). Open question 2.
- **A ceiling for builds inside the capture budget:** `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD` for `capture-build` and
  `capture-review` together, checked in the runner's look-ahead, so builds cannot starve the judge and the pre-check.
  Proposed for the 200 USD month: capture 200, builds 160.
- Enrolment caps per UTC day: 3 new runs per product, 10 per vendor (the judge's numbers).
- Failure table, as the judge's, with these differences: an answer that does not parse or build gets the one repair
  call instead of failing; a capture or app ceiling puts the run in `WAITING_BUDGET` with `resumeAt`; the vendor sees
  "waiting, continues on <date>" and no amount; the vendor ceiling waits for the next UTC month the same way.

## Parts

| # | Part | Start |
| --- | --- | --- |
| 0 | Measurement from the spike ledger | **done** (above) |
| 1a | Plain moves: `frame.ts` and its spec → `apps/api/src/photo-model/`; prompts; `draftDiff`; token estimate. Spike imports from there; no behaviour change | **can start now** |
| 1b | Package `packages/photo-model` (build without render and validation, own small GLB writer, rectify, swatch, sheet, composing); the worker keeps a wrapper with today's `buildPhotoModel` signature; `worker_threads` runner in the API; time and memory measured | **can start now**, after 1a |
| 2a | Evidence purpose and slots, due/live SQL, approval rule, per-purpose consent version, create and append endpoints, the OC-05 database checks extended | **built** (766b7ad0 and its review fixes; edge 2048) |
| 2b | The four tables and their stores (D6, D7, D10) | needs this revision approved |
| 2c | Consent text v2, `tr` and `en`, as a draft; raising `latest.OBJECT_CAPTURE` (see D3, "Order of release") | needs the owner's wording (question 6) |
| 3a | Worker: a scan measured from the asset's raw file; yaw-free size; slices from the draft; symmetry threshold from the owner's scans | **can start now** |
| 3b | Worker: `render.py` through the production Blender path (new output names, PNG size per job, time limit); measured on the server | **can start now**; the server run needs the owner's SSH pane |
| 3c | The two jobs writing rows: write-once guard, failure codes, deadline and re-enqueue in the runner's store | needs 2b, 3a, 3b |
| 4 | Prompts generalised (frame, revise, questions with the draft) and re-measured on the chair and one more framed product, effort `high` and `medium` | needs 1a; about 3 to 5 USD, the owner's go |
| 5 | `AiClient`: lease TTL per scope and scope `build`, `capture-build` cap 32 000, build ceiling, one `operationId` per run | **can start now** |
| 6 | Checks: size, `PARTS_INTERSECT`, `PART_FLOATS`, `COLOUR_DIFFERS`, bar against landmark, pattern; fixtures; thresholds calibrated | **can start now** for the pure ones; calibration needs 3a |
| 7 | Runner without the frame layer, image picker, storage methods and purge, `GET photo-model`, build button | needs 1b, 2a, 2b, 3c, 5, 6 |
| 8 | Frame layer step | **built** (2026-11-15, not committed; see "Part 8 as specified") |
| 9 | Corrections, answers, added photos, caps | needs 7 |
| 10 | Accept, tier value and every place it reaches, admin detail | needs 7 |
| 11 | Web: photo slots (browser re-encode), build button, progress, waiting states | needs 2a, 7 |
| 12 | Web: compare view, marking, send, questions, unchecked-layer ticks | needs 9 |
| 13 | Web: history, old beside new, accept, cap and expiry texts | needs 9, 10 |
| 14 | Live check on the owner's products with the switch on locally | needs all; about 5 USD |

Stays spike-only: `spike.live.ts`, `rescore.ts`, the rest of `experiment.ts`, the referee tasks, `ownerReviewTask`,
`frameCheckTask`, `pricing.ts`, the file ledger, `prepare.ts`, the CLI's `score`. Stays in the worker:
`scan-measure.ts`, `render.ts`, `render.py`.

### Open points for part 3c (from part 3b and its review)

- **One Blender at a time, and a render may hold it for 480 s.** Every Blender job of the worker waits in one line
  (`convert.ts` `blenderTail`), so a photo-model render in front makes a scan upload's analysis, repair and previews
  wait up to its whole time limit. A scan checkpoint's timeout is created before its job joins that line, so the wait
  counts against it: behind a slow render a scan can time out without Blender ever having started on it. Not
  redesigned in part 3b. Two options for 3c: (a) start a job's timeout when its turn comes, not when it joins the
  line (the wait then has its own, longer bound); (b) give scan analysis priority over renders in the line (a render
  that is already running still finishes first). They can be combined.
- **The render deadline of D1 does not fit the time limit.** D1 gives a render job 6 minutes. The Blender limit of a
  render is 480 s (`PHOTO_MODEL_RENDER.timeoutSeconds`: six views at 768 px and 48 samples took 146 s on two Apple
  M4 Pro threads; the runner's two cores are not faster) and the runner link waits 120 s more before it gives up on
  a runner that does not answer, so one try can take 10 minutes, plus its wait in the line above. Owner decision
  (2026-11-15): 768 px, 48 samples and 480 s stay until the server is measured; D1's deadline is then set to 2 × the
  measured time as D1 says, and must not be below the Blender limit plus the link's margin.
- **Failure codes.** `photoModelRenderFailure(error, signal)` throws the job's own stop on (it is not recorded),
  answers `BLENDER_UNAVAILABLE` for everything that is not the model's fault (Blender off, no runner, a lost
  connection, a binary that cannot be started, the time limit, a full disk) and `RENDER_FAILED` for Blender's own
  verdict. D1 pauses enrolment for 30 minutes on `BLENDER_UNAVAILABLE` of a render: 3c decides whether a time limit
  should pause enrolment or only count as a try towards `WORKER_TIMEOUT`.

### As built in part 3c (2026-11-15)

Code: `packages/jobs/src/photo-model.ts` and `photo-model-keys.ts` (entry `@keyif/jobs/photo-model`),
`apps/worker/src/photo-model-jobs.ts`, `photo-model-wiring.ts`, `storage.ts`, and the queue's dispatch in `main.ts`.

- **Payloads** carry the id and the try: `{ type: 'photo-model-scan', runId, wait, tries }`, `{ type:
  'photo-model-render', versionId, tries }` (strict: any other field is refused). The try is in the payload because the
  write's guard is "this try"; a job that read the try from the row would adopt a later try's number.
- **Job ids and the wait's nonce (review of 3c).** `pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`. A run
  can wait at `SCAN_MEASURE` more than once, each time from try 1, and the queue keeps a finished job's id (an hour
  completed, a day failed), so `pm-scan-<runId>-1` alone would be dropped silently the second time. `wait` is the
  wait's own deadline in milliseconds, in base 36: `waitForWorker` returns it and `enqueueAgain` returns `{ tries, wait
  }`. No column was added and the worker's guard does not read it. A render job needs none: every wait at `RENDER` has
  a version of its own.
- **Writes.** The worker runs the API's own statements (`recordScanResult`, `recordRenderResult`, `workerMayWrite`);
  `photo-model-contract.test.ts` reads `run-store.ts` and fails when they differ. The worker asks `workerMayWrite`
  before each of its seven uploads. It has no delete.
- **Deadlines** (`PHOTO_MODEL_WORKER_DEADLINE_SECONDS`): scan 600 s, render 1500 s (orchestrator's choices 2 and 4
  below). They run from the enqueue, so the wait in the queue counts. The job reads the time left from the row and
  stops itself at the deadline without writing. The purge grace is 30 minutes, above the render deadline plus an
  upload.
- **What is written as a failure, and what is not.** Written: `VALIDATION` (the build is over 32 MiB or not a GLB;
  it parses but cannot be normalised, written, inspected or validated; it fails `validateGlb` at the product's size
  and the asset budget; the product has no size: each with its own issue code in the validation report),
  `RENDER_FAILED` (Blender's verdict, a crash included; a view missing or over 1.5 MiB), `BLENDER_UNAVAILABLE`
  (Blender switched off, at once; no runner, a lost connection or a binary that cannot start, only on the last try:
  choice 1 below), `SCAN_UNREADABLE` (also: no usable scan asset, a raw key that is not a raw upload of the run's
  product, a deleted product, no declared size). **Not written:** Blender's time limit, Blender's plumbing before the
  last try, a build or a scan file that is not there (`NoSuchKey`; the API's or storage's doing, not the model's), the
  row's deadline, the job's own stop, a storage or database fault (a wrong bucket included). So the open point above
  is decided: **a time limit counts as a try and does not pause enrolment.**
- **Giving a try back (review of 3c).** Where the job knows at once that its try brings no result (the time limit,
  plumbing before the last try, a file that is not there), it moves the wait's deadline to now, under the guard of the
  result writes plus "only ever earlier" (`expireWorkerDeadline` in the run store; the worker runs the same statement).
  The runner's next tick then sends the job again, or ends the round as `WORKER_TIMEOUT` (a scan goes on unmeasured),
  instead of the run idling for the rest of its deadline. A thrown fault is not given back: the queue tries the job
  again first, and after that the deadline runs out.
- **Orchestrator's choices (2026-11-15)**, not owner answers; each is one constant or one function.
  1. **A runner that is gone or a lost connection during a render** uses the try up and writes nothing; on the last
     try the job writes `BLENDER_UNAVAILABLE`, so the round fails and enrolment pauses for 30 minutes as D1 says. Only
     "Blender is switched off" is written at once. A deploy that restarts the runner no longer fails the renders in
     flight.
  2. **The render deadline is 1500 s** for the first opening: one try (480 s + 120 s) plus one repair job in front in
     the queue (900 s). The purge grace rose from 20 to 30 minutes to stay above it
     (`PHOTO_MODEL_PURGE_GRACE_SECONDS`). **Before the route opens beyond the owner's vendor, the two jobs get a queue
     and a worker slot of their own** (Blender's line still serialises); the deadline then goes back to one try.
  3. **A scan job whose second deadline passes lets the run go on unmeasured** instead of failing it with
     `WORKER_TIMEOUT` (`workerDeadlineEffect(step, tries)`); the frame is then `FRAME_UNMEASURED` and the size
     `SIZE_UNCHECKED`. This replaces D1's "after the second deadline the run is `FAILED/WORKER_TIMEOUT`" for scans;
     for renders it stands.
  4. **The scan deadline is 600 s** (D1 said five minutes): Blender's 180 s and the link's 120 s for a USDZ or FBX,
     the rest for the queue.
  5. **A rendered version's size ceiling is the asset budget, 5 MiB** (`ASSET_MAX_FILE_BYTES`, what `process-asset`
     applies at accept), not D8's 6 MiB: nothing is rendered that accept would reject. D8's 6 MiB stays as the storage
     cap of the key.
- **A database check of the worker's statements** runs on a disposable database:
  `apps/worker/test/photo-model-jobs.db-check.ts` (`pnpm --filter @keyif/worker test:photo-model-jobs-db:reviewed`).
- **Scan.** On its last try a scan job whose conversion fails for Blender's plumbing writes `BLENDER_UNAVAILABLE`, so
  the run goes on unmeasured instead of failing. Slice heights are read from `work.scanSliceHeights` on the run's row
  when the runner puts a list there; otherwise every 40 mm up to 0.44 m (no draft exists at `SCAN_MEASURE`).
  `scan_measure` is `{ schemaVersion: 1, scanAssetId, sourceFormat, inputSha256, measure }`.
- **One Blender line: option (a), in its small form.** `blenderLineIdle()` (`convert.ts`) resolves when the jobs that
  are in the line now have ended (at most 660 s); the scan checkpoint and the partial-scan check wait for it and start
  their `SCAN_CHECKPOINT_TIMEOUT_MS` afterwards. No priority was added (option b). With `WORKER_CONCURRENCY=1`, as
  deployed, asset jobs and photo-model jobs never overlap, so the line is always free and nothing changes; the wait a
  scan upload has behind a render is then the queue's, which no timeout covers. **Above `WORKER_CONCURRENCY` 1** the
  wait reserves nothing, so a checkpoint can take up to the line wait (660 s) plus its own timeout (480 s), and a job
  that joins the line meanwhile still counts against the checkpoint's clock.
- The worker reads two objects only: the run's scan asset's raw upload (asset bucket) and the version's `build.glb`
  (review bucket). A scan's raw key is read only when it has the shape the upload routes make,
  `products/<the run's product>/raw/<stamp>-<12 hex>.<glb|gltf|obj|fbx|usdz>`; a guarded read is capped while it
  streams and stops with the job.
- The purge's grace cannot be set below a render job's deadline: `claimPurge` refuses it, and a worker test compares
  the two numbers.
- **Deploy order (for part 7).** The worker with these jobs is deployed, together with the Blender runner image,
  **before** the API enqueues the first one. A worker from before part 3c takes a photo-model job for an asset job and
  fails it at once (`AssetTargetError`, in the log as `job failed`, twice, no row written); the run then waits out its
  deadline and ends as `WORKER_TIMEOUT` (a scan goes on unmeasured). That is fast and visible in the worker's log,
  but it spends the vendor's round, so part 7's switch stays off until the worker is out.

### Migrations (listed, not written)

1. (2a) `capture_evidence`: `purpose` (default `SCAN_FRAMES`), `slots`; CHECK that `asset_id` is null only for
   `PRODUCT_PHOTOS`; partial unique index, one live product set per product.
2. (2b) `photo_model_runs`, `photo_model_versions`, `photo_model_corrections`, `photo_model_questions`; partial
   unique: one live run per product, one queued round per run; unique `versions(run_id, n)` and `versions(asset_id)`.
3. (10) `AssetTier` gains `TIER3_PHOTO_MODEL` (an enum value cannot be rolled back by the usual rollback).

## Tests

- Runner: every step with a fake client and fake worker rows; calls per round at the maximum (5, 3, 2); a lost
  lease discards a paid answer; switch, budget and gate make rows wait.
- Worker: a lost render job is enqueued once more, then the run fails; a doubled delivery writes once; Blender off.
- Evidence, on a real database: a null-asset product set is live and not swept; a null-asset scan set is still swept;
  approving a photo-model asset expires the set; a grant of version 1 is refused for `PRODUCT_PHOTOS`; a set that no
  longer starts with a version's sha list refuses the build.
- Money: the product cap across two runs of one product; a timed-out call counts; `WAITING_BUDGET` shows a date and
  no amount; builds stop at their ceiling while a judgement still passes.
- Storage: only valid keys are read or written; purge on expiry, cancel, withdrawal and product deletion leaves no
  object under the run's prefix; the worker's payloads and rows carry no evidence key (stated as that, not as "no
  photo pixels").
- Checks: a fixture and a passing twin per code; the pattern fixture is a tile made in the old mirrored mode beside
  its wrapped twin. Fixtures are copied from the owner's data folder with his consent, named in the part.
- Corrections: a `FRAME` round changes only frame parts; an out-of-layer change is a `FAIL`; 409 while working; the
  largest revise round has at most 20 images.
- Accept: one asset per version; accept racing approve; ends in `ADMIN_REVIEW`, never repaired, never judged.
- Projections: the vendor JSON has no score, cost, draft or build report; unknown codes are left out by clients.

## Out of scope

Automatic sorting of one photo set into listing images and slots (rule 15); the judge choosing between a repaired scan
and a photo model (OC-11); a native compare view in the mobile app; video frames; a second model as checker; the
OC-01c layer merge; a check for the detail layer; auto-publish; mail or push.

## Not verified

- The owner's v5 to v7 runs are not in a results doc; the numbers in part 0 come from the ledger, the referee scores
  from plan rule 21.
- Render time and PNG size at 768 px on the server (part 3b); build time and memory in the API (part 1b).
- The symmetry share that separates a trusted yaw from an untrusted one (part 3a); the size thresholds (part 6).
- Whether effort `medium` holds the revise task's quality (part 4).
- OC-02's state on the live server.
- The retention the provider applies to what is sent (as in OC-08 part 5).

## Open questions for the owner

1. **Photo size kept for this route.** (a) 1280 px, as scans: smallest files, a 3 mm line stays under 2 px in a crop.
   (b) 1600 px: fits 2 MB at good quality, 1.25× sharper crops. (c) 2048 px: sharpest marks and swatches, needs
   moderate JPEG quality to stay under 2 MB and about 30 MB of memory per decode (measured in the review of part 2a;
   the first estimate here was 9 MB). A stored set cannot be enlarged later.
2. **The vendor's monthly ceiling, and the share for builds.** (a) 15 USD per vendor: two products at their cap.
   (b) 20 USD: three at the cap, about ten typical (proposed). (c) 30 USD. With 200 USD a month in total and 160 for
   builds, that is roughly 80 typical products or 26 at their cap, across all vendors.
3. **An AI note for the admin on a photo model** (decision 5 promises one for every model; rule 21 only forbids
   ranking and gating versions). (a) None in this slice: the admin sees renders, flags and the vendor's corrections
   (proposed). (b) One judgement of the accepted version, shown to the admin only, about 0.10 to 0.15 USD each.
   (c) Decide after the first 20 accepted models.
4. **Where the button appears first (gate G1).** (a) Only the owner's own vendor, every category. (b) All vendors,
   named categories (seating with a frame, case goods). (c) All vendors, every object product.
5. **May a size mismatch hold a run?** (a) Yes, before anything is spent, with "the entered size is right, continue"
   (proposed). (b) No: build at the entered size and flag it.
6. **The consent text.** Your answer covered written corrections. The review found that v1 also does not cover photos
   without a scan, building from them, and pieces of photos ending up in the published model. (a) One version 2 of
   `OBJECT_CAPTURE` that says all of it (proposed). (b) A second consent of its own for "model from photos", asked
   only on this route. Either way the route is dark in production until the lawyer releases it.
7. **The product cap's lifetime.** (a) For the product's life, an admin can reset it (proposed). (b) Per calendar
   month. (c) For the product's life, no reset; after it only the team route.

## Review outcome (rev 1 → rev 2)

Every finding was checked against the cited code before it was taken.

| Finding | Outcome |
| --- | --- |
| B1 evidence swept at once, survives approval | accepted (`evidence-sql.ts:10-17` confirmed) → D2 |
| B2 consent text does not cover the use | accepted; one text version 2 and a required version per purpose → D3; the choice of v2 against a second consent is question 6 |
| B3 storage | accepted → D8; the worker boundary is restated as files, keys and credentials |
| B4 waiting forever | accepted → D1 |
| B5.1 cap per run | accepted: per product over all runs (owner) |
| B5.2 spend from the ledger | accepted: one `operationId` per run |
| B5.3 unbounded loop | accepted: 5, 3, 2 calls |
| B5.4 product cap below the vendor ceiling | **changed**: the owner set 6 USD, so the vendor ceiling rises (question 2). The product cap is applied to booked spend at the start of a round, not by reserving a worst case per call: with 6 USD and 1.04 USD per worst case the reserve would end most products a round early. The hard ceilings keep the reserve |
| B5.5 a ceiling for builds, B5.6 a face for waiting | accepted → D11 |
| B6 scan unreachable, chair-only, two waiting rules | accepted. Of the two fixes the raw-file conversion is chosen: `process-asset` stays as it is and nothing new is stored. Size is compared by the footprint's smallest rectangle, not by "sorted extents" of a turned box, which would still depend on the yaw |
| M1 deadline, lease, cap | accepted, with one change: the rule uses the maximum seen × 1.5, not p95 × 1.5, because the two expensive tasks have 5 and 1 samples. The measurement also shows the cap must rise to 32 000 |
| M2 same-model review | accepted: dropped; model questions come with the draft |
| M3 independence | accepted (column, `COLOUR_DIFFERS`, `FRAME_BAR_FROM_PHOTOS`, unchecked flags). **Rejected in one point:** an unchecked layer does not lower the band, because detail has no check in this slice and the band would never read "good"; instead acceptance needs the vendor's tick per unchecked layer |
| M4 tier | accepted; the tier is kept; the AI note for admins is question 3 |
| M5 build in the API | accepted: one thread, own writer, measured |
| M6 Blender path | accepted; close-up renders are left out of this slice (the vendor's marks are crops), so only the six views need new outputs; 768 px until measured |
| M7 append-only set | accepted → D2 |
| M8 life cycle | accepted → D6, D10; changed in one point: after the set expires the run is `EXPIRED`, not read-only, because its files hold photo pixels and must go with the set (B3) |
| M9 20 images | accepted → D9 |
| M10 parts | accepted, further split (2c, 3c, 5) |
| Minor 1 line numbers | corrected |
| Minor 2 `frame.ts` in the API | accepted |
| Minor 3 out-of-layer as a `FAIL` | accepted |
| Minor 4 tests | accepted |
| Minor 5 model text to the vendor | accepted → D7 |
| Minor 6 cache | accepted → D9 |
| Minor 7 web upload | accepted → D2 |
| Minor 8 readers | accepted → D3 |
| Minor 9 rule 15, G1 | accepted: stated departure; `PHOTO_MODEL_CATEGORIES`; question 4 |
| Minor 10, 11 | accepted → D1, D10 |

## Owner answers, second round (2026-11-14)

- **First opening (G1):** the button opens for the owner's own vendor only, every category; widened after 8–10 hard
  products are measured.
- **Photo size kept:** 2048 px.
- **Vendor monthly ceiling:** 20 USD.
- **Consent:** one text, version 2 of `OBJECT_CAPTURE`, covering photos without a scan, building from them, photo
  pieces in the published model and written corrections. Draft by us, wording approved by the owner, released by the
  lawyer; the route stays dark in production until then.
- Still open: an AI note for the admin on a photo model; whether a size mismatch holds a run; the lifetime of the
  product cap.

## Orchestrator's choices for part 2b (2026-11-15)

Decided by the orchestrator while part 2b (the four tables and their stores) was built; not owner answers. Each is one
function or one statement in `apps/api/src/photo-model/` and can be changed without a migration.

1. **A round that fails after a rendered version exists** leaves the run `READY` with the failure's code kept on the
   row; the round stays counted. Only a failed first round makes the run `FAILED`. This replaces "the run is `FAILED`"
   of D1 and D5 for later rounds (`roundFailureTarget`).
2. **The spend threshold for starting a round** is the cap minus 0.66 USD: 5.34 USD at a cap of 6 (D11 said 5.30, which
   was an arithmetic slip; corrected above).
3. **A budget wait.** The vendor's own monthly ceiling waits for the start of the next UTC month. A capture, build or
   app ceiling is looked at again every six hours, as the judge does, so a raised budget is noticed (`budgetWaitOf`).
   The vendor sees the date in both cases, never an amount.
4. **The product cap's lifetime** is the product's life, and an admin can reset it (open question 7, option a;
   `resetProductCaps`: each run records what was forgiven, the ledger is not touched).
5. **A run whose product is gone** is deleted, with its versions, corrections and answers, once the purge has deleted
   its files. A run that still has its product keeps its row and texts after the purge.
6. **A call that ends in a transient fault** (timeout, 5xx, abort) is sent once more, once per task, as the judge does.
   "5, 3, 2 calls per round" therefore counts different tasks; a round can start up to twice that many calls.

## Notes from the database review of part 2b (2026-11-15), for parts 3c, 7, 10 and the deploy

What the review changed is in the code and the migration (edited in place: it was not deployed anywhere). What the later
parts must know:

**Part 3c (worker jobs).**
- The purge is two-phase (review B1). Ending a run (cancel, a failed first round, expiry) sets `finished_at` and stops
  every row write, but deletes nothing. `claimPurge` takes an ended run only once its end is older than the grace
  (`PHOTO_MODEL_PURGE_GRACE_SECONDS`, 20 minutes: Blender's 480 s, the runner link's 120 s, the row lease of 480 s, an
  upload). When part 3c sets the render deadline from the server's measurement, the grace must stay above the Blender
  limit plus the link margin plus an upload; pass the number to `claimPurge`.
- The worker re-reads the row immediately before it uploads (`workerMayWrite`: still WAITING_WORKER, its step, its try,
  no result) and uploads nothing when the answer is no. The grace covers what slips through.
- When the worker's row write returns false (a late or doubled delivery, a run that ended), **the worker deletes
  nothing**. Keys are named by their content, so a redelivery has stored the very objects the first delivery's row
  points at; deleting them would delete the winner's files. Stray objects go with the run's prefix at the purge.

**Part 7 (runner, purge sweep, routes).**
- The sweep is: `endDueRuns`, `claimPurge` (with the grace), delete the prefix, `markPurged`, then
  `deleteRunsOfDeletedProducts` (the texts of a purged run go once its product has been deleted for 30 days).
- The runner calls `renew` immediately before it writes `build.glb` and writes nothing on false.
- Calls: `noteCall(run, kind, task, { retry, caps })` before every call (the bound is the row's); after a failed call,
  `unnoteCall` when `callStartCounts(code)` is false (busy, rate limit, budget, configuration: never billed).
- Vendor routes use the `…ForVendor` methods and pass `vendorId` to `queueRound`, `answerSizeQuestion` and
  `cancelForVendor`. The `…Unscoped` methods are for the seam, the runner and the admin only.
- `enrol` takes the product lock itself, then the enrolment lock. A caller that passes its own transaction may already
  hold the product lock, and must not hold the enrolment lock or a run's row.
- A projection must not offer `glbKey` or render keys of a version whose `filesPurged` is true.
- The runner must not enrol a product's next run while a call of its previous run may still be in flight (wait for
  the call's deadline or its ledger row): a call in flight has no ledger row yet, so the product's spend does not show it.
- **Lock cycle (rare).** Deleting a user updates the runs, versions, corrections and questions that name the user
  (`ON DELETE SET NULL`), and a transaction that holds a run's row and then writes a row naming that user takes a
  key-share lock on the user. The two can deadlock; PostgreSQL ends one of them. Account deletion and the vendor's
  write routes should retry once on a deadlock (SQLSTATE 40P01) rather than answer 500.

**Part 10 (accept, admin).**
- Gate a second accept and a replaced set on `hasAssetInReview`, **never on the run's status `ACCEPTED`**: a correction
  queued after an accept takes the run through PENDING back to READY while the asset is still in review.
- The accept fields of a version are written once per accept (database trigger): to accept a version again after a
  failed or rejected asset, clear `asset_id`, `accepted_at`, `accepted_by_id` and `acceptance` together first.
- **A run whose accepted asset is still in `ADMIN_REVIEW` when the set's 30 days pass loses its renders** (the files
  follow the set; the asset's own copy stays). The admin detail must show that date, and say after it that the renders
  are gone.

**Deploy.**
- Migration `20261213110300_photo_model_runs` adds foreign keys to five existing tables (`products`,
  `vendor_profiles`, `capture_evidence`, `users`, `assets_3d`) and takes a brief SHARE ROW EXCLUSIVE lock on each; writes
  to them wait for that moment (`lock_timeout` 10 s bounds it). Deploy off-peak.
- A ledger row of a `pm-` operation without a cost counts as 0 against the product's cap (orchestrator's decision,
  2026-11-15). The client writes such rows only for answers that are not billed (a rate limit, an auth failure, a 400);
  every call that may have been billed is booked at its worst case and has a cost.

## As built in part 6: the checks in code (2026-11-15)

Code: `packages/photo-model/src/checks/` (exported from `@keyif/photo-model`; no dependency on `apps/*`).
`checkPhotoModelVersion` runs every check on one build output and `assembleCheckTable` makes the table and the band.
Neither is called by a job yet. The geometry checks read `BlueprintBuild.instances` (the primitives as built; the only
change in `scene-engine`). Tiles are read out of the GLB itself.

Levels are `FAIL`, `FLAG`, `OK`, `NOT_CHECKED` (this section's `UNCHECKED`). Band: `RESHOOT` when a row asks for a
photo, else `NEEDS_WORK` when a row is a `FAIL` or opens a question, else `GOOD`. No score enters.

### Checks, rules and numbers

| Code | Rule | Numbers, and where each comes from | Now |
| --- | --- | --- | --- |
| `PARTS_INTERSECT` | Solid against solid: how thick the shared volume is at its thickest. Bar against solid: how deep the bar's surface lies in it. Not a fault: one body (pieces of one part; a panel with the ring it fills), a weld (two bars), a handle and its own front, one end let in with its whole cross-section, a solid wholly inside another that reaches its surface. Kinds: `CROSSES`, `CUTS`, `PIERCES`, `SUNK`, `SWALLOWED` | touching up to 3 mm (the draft reader's `SNAP_MM`); a joint at most 60 mm deep (no measurement: board is 16 to 40 mm, a seat or top up to about 60); a bar is at most 15 mm in radius (D4's frame condition) | `FAIL`, question |
| `PART_FLOATS` | A body is held when touching bodies lead to the floor, else `NO_SUPPORT`. A body with no fixing contact (weld, flat face on flat face, let in) only lies there: it must be balanced (its centre inside the outline of its touching points) or cradled (something near in each of 8 sectors round its centre), else `ONE_SIDED` | touching 5 mm (the builder's `FLOOR_GAP`); cradled within 30 mm (the builder's own test of a cushion on a bowl of cords); balance slack 30 mm (one step of the surface sampling); 8 sectors (the builder's test has 4 quarters) | `FAIL`, question |
| `PATTERN_DIRECTION` | Structure tensor of the tile's four quarters against the patch after slow light is taken out, and the tile's match with its own mirror image. Outcomes `KEPT`, `MIRRORED`, `TURNED`, `INVENTED`, `NO_DIRECTION`, `MIXED`, `FAINT` | 15 degrees; coherence 0.2 (0.4 for `INVENTED`); mirror match 0.9 for the tile with 0.6 at most for the patch. None measured on products: fixtures read 0.02 for noise and above 0.9 for stripes; a mirrored tile reads 1.00 against 0.01 on the owner's linen | `MIRRORED` is `FAIL`; `TURNED` and `INVENTED` are `FLAG`, no question, until calibrated; `MIXED` and `FAINT` are `NOT_CHECKED` |
| `PATTERN_SCALE` | The tile's repeat against the stated width; the pattern's period in metres in the tile against the patch | repeat within 1 % plus 0.6 mm (the report rounds to a millimetre); period within 15 % (no measurement), read only at an autocorrelation of 0.3 and with 6 repeats across the image | `FLAG`, no question, until calibrated |
| `PATTERN_SEAM` (new code) | The hardest step across the tile's two middle lines and its two edges as they meet when it repeats, as a ratio to the steps of the 8 neighbours on each side, in stretches of 16 px; against the hardest such ratio anywhere in the patch | a seam at more than 2 times the patch and at least 3 grey levels. Fixtures and the owner's chair: 0.4 to 1.35 times without a seam, 2.8 to 32 times with one. Not measured on other products | `FAIL`, no question (our own code's fault) |
| `COLOUR_DIFFERS` | CIEDE2000 between the stated colour and the colour sampled at the draft's point (or the mean of the swatch patch when there is no sample: always "unsure") | differs above 10 (rule of thumb, no measurement); a sample with spread above 14 is unsure (the build's `COLOUR_FLAT_PATCH`); glass and reflective presets are not checked | `FLAG`; `FAIL` without a question once calibrated, never for an unsure sample |
| `SIZE_MISMATCH`, `SIZE_UNCHECKED` | The worker's `compareSize` verdict: `MATCH` and `RECORDED` are `OK`, `MISMATCH` is the finding; no scan is `SIZE_UNCHECKED` | 1.15 and 1.35 (D4's starting values) | `FLAG`, no question, until calibrated; `SIZE_UNCHECKED` is `NOT_CHECKED` |
| `FRAME_UNMEASURED` | The draft has a frame and there is no scan, its landmarks may not be used, or it shows fewer than 3 feet (D4) | 3 feet | `NOT_CHECKED` |
| `DETAIL_UNCHECKED` | Always; the row counts handles, framed fronts and recesses | none | `NOT_CHECKED` |
| builder codes | One row per code with its parts | `FAIL`, except `DUPLICATE_PART` and `PHOTO_ON_REFLECTIVE` (`FLAG`: repaired, nothing lost); `SWATCH_ON_REFLECTIVE` is a swatch row only | as stated |
| `FRAME_END_LOOSE` | The API's `checkConnections` ends, given as input | its own 10 mm | `FAIL`, question |
| `SWATCH_*`, file validation, `SLOT_MISSING` | Passed through: `SWATCH_TOO_SMALL` and `SLOT_MISSING` ask for a photo; every validation code is a `FAIL` | none | as stated |

`CHECK_CALIBRATED` in `table.ts` holds which of `SIZE_MISMATCH`, `PARTS_INTERSECT`, `PART_FLOATS`, `COLOUR_DIFFERS`,
`PATTERN_DIRECTION`, `PATTERN_SCALE` may fail a version; a check held back flags what it finds and asks nothing.
`PARTS_INTERSECT` and `PART_FLOATS` are on (owner's decision: their five findings on the 36 stored spike drafts were
all true; a vendor may still accept after confirming "the product is like this"). A hidden solid (`SWALLOWED`) is a
finding.

### For the calibration on real products

- Every number above marked "no measurement" or taken from the builder rather than from products.
- The cushion of the owner's chair touches the cords at its low front edge (1 mm) and stands 8.6 to 18.6 mm off them
  elsewhere (`hoverMm` 14.9 in the `PART_FLOATS` row): the builder lowers it to its first touch and stops. Accepted as
  it is; whether a gap of this size shows on other products decides whether `LYING_REACH` (30 mm) stays.
- The owner's linen has no single direction (coherence 0.15), so only the mirror test holds its tile.
- On the stored drafts: two ladder-shelf drafts (not the owner's) have shelves hung on leaning rails by their front
  corners: `ONE_SIDED`, a true statement of what was drawn.

### The wrapped tile (changed with this part)

`wrapTile` in `swatch.ts` fades one direction after the other. Until 2026-11-15 both fades were one, weighted by the
product of the two: near the tile's edges the half-shifted copy showed whole, with its own seam on the tile's middle
lines. On the rope of the owner's chair that was a step of 61 grey levels where neighbours differ by 3 (6.8 times
the hardest step in the patch); now 5 against 2 (0.75 times). Texture bytes changed, so a model with a wrapped tile is
no longer byte-identical to one built before: the owner's chair v9 was sha256 `ac655805…aeb22f` (289 964 bytes) and
builds as `a27c9e4f…f67d17` (287 364 bytes) now. Geometry, colours and repeats are the same.

### Not built

- `FRAME_BAR_FROM_PHOTOS` (bars against the scan's landmark chains), `COUNT_DIFFERS`, `CHANGED_OUTSIDE_LAYER`: no
  rows; the table has no input for them yet.
- The applied repeat is the build report's, not measured from the GLB's texture coordinates.
- `PARTS_INTERSECT` lives in `photo-model`, not in `scene-engine` as D5's table says.

### Known limits

- A square bar that leans or tapers is measured as the round bar inside it (its corners are not seen).
- The distance to a cone and to an oval slab is a close estimate, exact for a straight bar, a box and a round slab.
- A flat pad on a flat seat counts as fixed (face on face), so it is never weighed.
- A cushion that sinks through cords is reported by `PARTS_INTERSECT`, not by `PART_FLOATS`.
- The mirror test reports a mirrored tile of plain noise too; a patch that is itself symmetric hides one.
- Speed: 127 ms for the largest stored draft (86 primitives); not measured at the 1 200 primitive limit.

## As built in part 7: the runner, the purge, the start and the vendor's read (2026-11-15)

Code: `apps/api/src/photo-model/` (`photo-model.runner.ts`, `photo-model.service.ts`, `photo-model.sweep.ts`,
`photo-model.controller.ts`, `vendor-projection.ts`, `runner-rules.ts`, `photo-model-builder.ts` with `check-thread.ts`,
`photo-set-run.guard.ts`, `photo-model-job.module.ts`), the picker in `image-budget.ts`, three methods in
`storage/storage.service.ts`. `storage-keys.ts` now only hands on `@keyif/jobs/photo-model`. No migration.

- **Steps of the first round**: `PREPARE` → `SCAN_MEASURE` (only with a scan) → `DRAFT` → `BUILD` → `RENDER` → `READY`.
  A claim goes on through the steps that need no worker. The checks run with the build (D1's `BUILD` + `CHECK`), before
  any render; the table is stored with the version. The file validation is the render job's: a version that fails it
  never becomes `READY`, so the vendor's projection shows that row as passed for a rendered version.
- **Every claim** re-reads the product, its vendor (approved, on the list: else the run is held), the live set (not live
  or another set: the run is cancelled and the purge takes its files), the uploader's consent (version 2, not
  withdrawn: else cancelled) and `startsWithFrames` for the round's base and its own version.
- **Calls**: `capture-build`, lease scope `build`, operation `pm-<runId>`, effort `high`, no schema, the limits of
  `call-limits.ts`. `blueprintTask(…, { questions: true })` and `modelQuestionsOf` are part 4's. One repair per round: at
  `DRAFT` when the answer cannot be read as a blueprint, or at `FIX` when it reads but does not build. A repair answer's
  `revised` is kept and nothing else of it.
- **Photos of a call** (D9): chosen once at `PREPARE` (`pickCallImages`), kept on the row, the same in every step:
  1280 px, or 1024 px for all when 12 MiB would be crossed after unreferred close-ups are dropped. A photo is labelled
  with its number in the set, so a draft's photo numbers are the set's; the build reads the stored photos (2048 px).
- **Threads**: the build in `runPhotoModelBuild` (a queue of one), and the checks in a thread of the API's own
  (`check-thread.ts`), 30 s and 256 MB of heap each.
- **Purge sweep**, every 60 s, whatever the switch says: `endDueRuns` → `claimPurge` (default grace, 30 min) → delete the
  prefix → `markPurged` → `deleteRunsOfDeletedProducts`.
- **Routes** (vendor, approved, own OBJECT product, and on `PHOTO_MODEL_VENDOR_IDS`): `GET`, `POST` (start), `POST cancel`
  on `vendor/products/:productId/photo-model`; `GET …/versions/:versionId/renders/:view` and `…/glb` answer the files
  through the API, private and uncached. The projection holds statuses and reasons in the vendor's terms, check rows as
  code, layer, level, two flags and an `action` (review of part 7, below), the band, questions, rounds left and dates.
- **Settings**: `PHOTO_MODEL_VENDOR_IDS` (new; empty = nobody). `PHOTO_MODEL_CATEGORIES` of D11 is not built: the first
  opening is one vendor, every category (owner, second round).

Differences from this spec, each one function or constant:

1. **No `FIX` call for failing checks.** No prompt exists for it; failing checks are flags and questions on the
   version. `FIX` is used only for a draft that does not build.
2. **A size mismatch does not hold a run yet**: `CHECK_CALIBRATED.SIZE_MISMATCH` is false (part 6), so it is a flag.
   The waiting branch is in the runner and takes effect with the calibration; the answer route is part 9's.
3. **A start is refused for 400 s after the product's previous run was cancelled or expired** (409
   `PHOTO_MODEL_PREVIOUS_RUN_ENDING` with `retryAt`): a call in flight has no ledger row yet. The rule cannot tell
   whether a call was in flight, so it also delays a start after a cancel of an idle run.
4. **Check questions are yes/no** ("is the product like this?") for `PARTS_INTERSECT`, `PART_FLOATS` and
   `PATTERN_DIRECTION`, with a count as their only parameter: a part's name is the model's word and is not shown.
5. **A fault of the build thread or of storage** is tried again after a minute, counted; the third claim of the step
   fails the round (`INPUTS_UNREADABLE`, `STORAGE_UNAVAILABLE`).
6. **No photo is added to a set a live run uses**, until part 9 queues the `PHOTOS_ADDED` round (orchestrator's decision,
   2026-11-15): 409 `PHOTO_MODEL_WORKING` while the run works, 409 `PHOTO_SET_IN_USE` while it is idle. To add photos
   the vendor cancels the run or replaces the set.
7. **The pauses** (Blender unavailable: no new runs; provider configuration: no claims either) are per API process.
8. **Build options**: `colour: 'sampled'`, front photo and swatches on (orchestrator's decision, 2026-11-15). What
   `sampled` does, exactly (`buildPhotoModelGlb`): a material whose draft points at a photo gets the colour of that
   patch **only when the patch is flat** (spread at most 14 of 255, `COLOUR_FLAT_PATCH`) and the material is not glass
   or mirror; then the report says `used: 'sampled'`. A patch with more spread (an edge, a highlight, a pattern), a
   glass or mirror material, and a material without a sample point keep the draft's stated colour (`used: 'stated'`).
   The owner's accepted chair was built this way: its report shows `used: 'stated'` where the sample's spread was high.
9. **A vendor that is not approved, or is taken off the list, mid-run** holds its run (looked at again every 15
   minutes, the attempt not counted) until its photo set ends (orchestrator's decision).

What stops a run that keeps failing, exactly (the database check of this part found the first reading wrong):

- `attempts` on the row counts the **claims of one step**; every advance sets it to 0. A claim that begins at `PREPARE`,
  advances to `DRAFT` and is released there after a timeout therefore leaves `attempts` at 0, although the release is
  a counted one (the store's `release` gives nothing back for `countAttempt: true`; it has nothing to add either).
- **A call that keeps timing out (or ends 5xx, or is aborted) is bounded by `round_tasks`, not by `attempts`.** The start
  is written on the row before the call is sent (`noteCall`), a task has two starts at most, and the store refuses a
  third. After the second transient fault of a task `aiFailureEffect` fails the round with the fault's code. The second
  start is also refused when the product's booked spend has reached its cap (`PRODUCT_CAPPED`). So a first round sends
  at most ten calls (D1's five tasks twice), and this part's first round at most four (draft and repair, twice each).
- **A fault without a call** (the build thread, the write of `build.glb`, an unreadable photo) is a counted release: the
  third claim that begins at that step fails the round, and a run released there three times is failed as
  `INTERRUPTED` by the runner's next tick.
- **Waits that are not counted** (a busy lease, a rate limit, a budget, a held vendor, evidence storage switched off)
  can repeat without a bound of their own: nothing is billed, and they end at the latest when the run's photo set
  expires (30 days from its upload), which ends the run.

Call limits since this part (part 4's measurement through the real client, the draft now carrying its questions):
draft, repair and fix 173 s and 14 000 tokens; frame, frame fix and revise 365 s and 32 000 as in part 0. The `build`
lease of 400 s still ends 35 s after the longest deadline, and the row lease of 480 s after that.

`framePresent` of the check table comes from part 4's `frameLayerCondition(draft, null).unmeasured`: the draft has frame
cylinders of a metal, no thicker than 15 mm.

Database checks: `apps/api/test/photo-model-runner.db-check.ts`
(`pnpm --filter @keyif/api test:photo-model-runner-db:reviewed`), on a disposable database as the part 2b check.

### Review of part 7: what changed (2026-11-15)

- **The photo-set routes** (create, append, read) answer 403 `PHOTO_MODEL_NOT_OPEN` for a vendor that is not on
  `PHOTO_MODEL_VENDOR_IDS`, as the photo-model routes do, before the body, the product or a consent is read (M1).
- **Inside a claim, before every paid call's start is noted and before `build.glb` is written**, the runner asks again
  whether the product's live set is still the run's and its uploader still holds the consent; otherwise the run is
  cancelled as at a claim (`SET_REPLACED`, `EVIDENCE_GONE`, `CONSENT_WITHDRAWN`) and nothing more is sent (M2). A
  replaced set is `SET_REPLACED` everywhere (minor 13).
- **The start ends a due run of the product in a statement of its own** (`endDueRunsOfProduct`) before the enrolment
  transaction, so a start refused with `PHOTO_MODEL_PREVIOUS_RUN_ENDING` no longer rolls that end back (minor 1).
- **A paid answer's one write** (the draft with its step, or the unreadable answer kept for the repair) is tried once
  more when the statement itself fails (minor 2).
- **Shutdown**: an abort caused by stopping never fails a round. A task's second start aborted so is given back (the
  next process sends it again, refused at the product's cap); a stop between the note and the send gives the start
  back and sends nothing (minors 3, 4).
- **The gate** also needs the provider's key: without it `AI_NOT_CONFIGURED`, the start answers 503
  `PHOTO_MODEL_UNAVAILABLE` and no run is enrolled (minor 6).
- **Per-account limits** (`ThrottlePerUser`) beside the per-address ones: start and cancel 10 a minute, renders 120,
  model files 30 (minor 7).
- **The size question's params** are flat numbers (`scanLongMm`, `scanShortMm`, `scanHeightMm`, `declaredLongMm`,
  `declaredShortMm`, `declaredHeightMm`), which the vendor's projection keeps (minor 8).
- **`CHECK_ROW_QUESTIONS`** names every check able to ask, with its question code or null (`SIZE_MISMATCH`,
  `FRAME_END_LOOSE`, `PATTERN_SCALE`); a test fails for a check that starts to ask without an entry (minor 9).
- **Each vendor check row carries `action`**: `ANSWER` | `CORRECT` | `RESHOOT` | `TEAM` | `NONE`, from the row alone
  (`vendorCheckAction`); `TEAM` is a FAIL that is our code's (a tile seam, a mirrored tile, a builder issue, the file
  layer), so a FAIL is never a dead end (minor 10). A mirrored tile (a `PATTERN_DIRECTION` FAIL) therefore opens no
  question even once the check is calibrated.
- **The size question's keys are yaw-free** (long and short side of the footprint, not width and depth): the scan's
  comparison does not know which side is the width.
- **Rule 19's rows are added by the runner** (`withCheckRows` on the table `assembleCheckTable` made, from the base
  version's draft read at the claim), not through an input of `@keyif/photo-model`'s table.
- **Ratings** in words, points, placeholders and stars are refused in a model's question (minor 11).
- **An object storage says is missing** answers 404 on a live run, not 503 (minor 12).
- **The repair's first start** is sent only while the product's booked spend is under its cap (as a second start
  already was), so a round's bound is **the cap plus one call** (minor 15).
- **Rule 19, `round-checks.ts`**: a round after the first compares its draft with the draft of the version it started
  from (`draftDiff`) and adds two rows to the version's table: `PARTS_REMOVED` (FAIL with the part ids when a part
  disappeared; a FRAME round's own frame parts excepted) and `CHANGED_OUTSIDE_LAYER` (FAIL with the paths and part ids
  of what changed, or appeared, outside the round's layer). A FIRST round has no base and gets neither row. No route
  queues a later round yet (parts 8 and 9); the runner is wired for it.

Known and left as built:

- **A killed process leaves a call unbooked.** The start is on the row before the send, but the client writes the
  ledger row after the call ends; a process killed in between (OOM, `docker kill`) leaves no `ai_calls` row, so the
  product's and the vendor's spend miss that call. That is the client's design for every feature; a reserve row written
  before the send (and settled after) would close it.
- **The pauses are per process** (`PhotoModelPause` lives in memory): with more than one API process each pauses on its
  own, and a restart clears them.
- **The true worst case of a first round as built**: four starts (draft and repair, two each), each at the draft
  limits of up to 0.68 USD, so 2.72 USD; a product's spend can end at most one call over its cap.

## As built in part 4: prompts for any product, and what the paid calls measured (2026-11-15)

**Prompts** (`apps/api/src/photo-model/prompts.ts`; `SYSTEM` is unchanged byte for byte). The frame task, its fix and
the revise task name no kind of product and no part of one (a spec asserts it on their text). Landmarks are named from
the data in `frame.ts`: a ring by its id in the draft (`<ring>@<deg>`, `<ring>.centre`), the small ring a radial panel
of cords hangs from as `<panel>.hub@<deg>`, a solid part as `<part>.under`, `.under.<corner>`, `.top`, beside the scan's
`F<n>`, `L<n>.<height>`, `S<height>.<n>`, `B<n>`. What a person knows about one product is input: sentences in a fenced
`<corrections>` block and stated counts (`legs`, `ringBars` per ring name, `straightBars`) that code checks after the
build. Every task may carry `questions` beside its answer (`MODEL_QUESTION_SCHEMA`; subjects are stored as
`MODEL_<SUBJECT>`, read by the lenient `modelQuestionsOf`, with `uncertain` as the free-text fallback). The revise task
answers `{plan, revised, questions}`. `frameLayerCondition` is D4's gate; a frame needs no ring, and a bar may end on a
ring's tube, a solid panel that fills a ring, a solid part, another bar or the floor.

**Measured** (Opus 5.5; the frame call sees the photos and the landmark map, as D4 says; no referee call was made,
rule 21). Judged by the code checks and the frame's topology. Spend of this part: 2.690877 USD of the 5 allowed; the
spike's ledger stands at 23.718480 of 30.

| Cell | Effort | USD | Seconds | Output tokens | Checks and topology |
| --- | --- | --- | --- | --- | --- |
| Chair, first draft with questions | high | 0.297 | 115 | 10 820 | 5 closed questions kept; the draft has four legs (the vendor's note) |
| Chair, frame, no corrections | high | 0.590 | 226 | 20 047 | 3 legs (the scan decided), 0 of 6 ends loose, no fix call; front legs kinked and run to the big ring, no side arms, no front rail; 5 questions, on what the owner later corrected |
| same | medium | 0.215 (about 0.40 without the warm cache) | 104 | 8 956 | 3 legs, 0 of 6 loose, no fix call; the same kind of frame, no better and no worse; 3 questions |
| Chair, frame, the owner's eight frame sentences and counts (from v3) | high | 0.534 | 185 | 16 927 | **v9's topology in one round**: the same six bars, 3 legs of 3 stated, 3 bars on the small ring of 3 stated, 0 of 12 loose, every check OK, band GOOD |
| same | medium | 0.287 | 53 | 4 554 | every check OK and every stated count held, but 4 bars: the three low rails that the photos and v9 have are missing (it asked whether there is one) |
| Chair, revise task, the owner's six sentences of v3 (general prompt) | medium | 0.568 | 201 | 18 328 | all six points fixed with the blueprint's own settings (`restsOn`, `hubOpen`, sag); intersections 2 → 0; one FAIL left (`PART_CLAMPED` on the big ring, which the source draft also has) |
| the spike's revise call of v3 (chair-specific prompt, for scale; not the same prompt) | high | 0.663 | 242 | 23 249 | intersections 0, no FAIL |
| Table (`abo-table`), first draft with questions | high | 0.134 | 25 | 2 007 | legs of radius 24→15 mm: the gate skips the frame layer (`BAR_TOO_THICK`), no call |
| Table, frame on the `pilot-1` draft (14 mm legs), `reference.glb` as the scan | high | 0.067 | 14 | 1 149 | four straight legs from the scan's feet to `top.under`, 0 of 4 loose, band GOOD; the legs' taper is lost (a bar has one radius) |

- Effort: `high` stays for the frame. `medium` is half to two thirds of the price and a quarter to half the time, and it holds the
  checks, but with corrections it left out bars that no check counts. The revise task at `medium` was not compared with
  `high` on the same prompt.
- The owner's own files for the frame rounds were gone; the eight sentences were rebuilt from the summary in
  `OC-01-results.md`. They went in as one round; D6 allows five points a round, so the product needs two.
- No product with a thin metal frame other than the chair exists in the data. The table shows that a frame without a
  ring works end to end and that the gate holds; it shows nothing about a noisy phone scan or bent bars.

**Call limits, by part 0's rule** (1.5 × the longest call, 1.25 × the most tokens, rounded up):

| Task | Longest call | Most output tokens | Deadline | Output cap |
| --- | --- | --- | --- | --- |
| draft, repair, fix | 115 s (114 940 ms; was 88 s) | 10 820 (was 8 385) | **173 s** (was 135) | **14 000** (13 525; was 12 000) |
| frame, frame fix, revise | 242 s (the spike's revise); this part's longest frame 226 s (was 213), revise 201 s | 23 249 (the spike's revise); this part's most 20 047 (frame; was 19 455) | 365 s, unchanged | 32 000, unchanged |

Largest prompt of this part: 41 224 tokens (revise); part 0's maximum of 43 999 stands. No call was cut off.

**Decided by the owner with this part:** legs thicker than 15 mm or tapered stay as drafted (the gate is kept); a later
correction round carries every earlier sentence and stated count of the run; model question codes stay
`MODEL_<SUBJECT>`.

**Not built:** D4's `FRAME_BAR_FROM_PHOTOS` flag. **Spike only:** `CAPTURE_SPIKE_REVIEW`, `CAPTURE_SPIKE_QUESTIONS`,
`CAPTURE_SPIKE_FRAME_EVIDENCE`, `CAPTURE_SPIKE_SCAN`; the frame check is off unless asked for.

## As built in part 9: corrections, answers, added photos, caps (2026-11-15)

Code: `apps/api/src/photo-model/` (`photo-model.service.ts`, `photo-model.controller.ts`, `admin-photo-model.controller.ts`,
`photo-model.runner.ts`, `round-input.ts`, `round-images.ts`, `prompts.ts` `roundTask`, `round-checks.ts`,
`vendor-projection.ts`, `photo-set-run.guard.ts`), the seam's `addedById` (`capture-evidence/`). No migration, no new setting.

- **Routes** (vendor, as the part 7 routes, plus the whole start gate, the start pause and the caller's own consent v2):
  `POST …/photo-model/corrections`, `POST …/answers`, `POST …/size-answer`; `POST admin/products/:id/photo-model/reset-caps`
  (catalog admins that may decide on models, audited `photo_model.caps_reset`). `GET` adds `run.rounds`, `limits` and
  `parentVersionId` on versions; the caps are words (`allowance`, `reached`, `whenReached`), never an amount.
- **A round after the first** is `PREPARE → REVISE → BUILD → RENDER`, one paid call (`roundTask`, the revise limits, effort
  high) with the photos (`pickCallImages` with the marked photos kept), the base version's six views on one sheet and one image
  per marked point (photo crop beside render crop, `sharp`, memory only; labelled "Correction <n>"), this round's points,
  and the **lineage**: the sentences, stated counts and answers of the rounds whose versions the base descends from
  (`parentVersionId` walked from the base; going back to an older version leaves the set-aside rounds out). Count answers
  are stated counts (LEG_COUNT as LEGS, a model's COUNT question under its code). Every person's word is escaped (`<`, `>`,
  `&`) inside its fence; a marked count names its point by number.
- **Calls per round**: the tasks `revise`, `repair` (an unreadable answer) and `fix` (a blueprint that did not build once
  the repair is spent), each with the revise task's limits and one retry after a transient fault: **at most 6 paid starts
  per revise round** (3 tasks × 2), bounded further by the product's cap (no repair, fix or retry starts at or over it).
- **Consent of the authors** (review B1): right before every call, and once more immediately before its start is noted,
  the OBJECT_CAPTURE consent of every author whose words would be sent. A withdrawn author's earlier sentences, counts and
  answers are left out; a withdrawn author of the round itself ends the round as `CONSENT_WITHDRAWN` with nothing sent.
- **A round that fails before any paid call was started** is given back (`rounds_used - 1`). A failed round of a run
  whose accepted version's asset is in review or approved goes back to ACCEPTED.
- **Out of layer**: a PARTS round that touches the frame (metal legs and bars, `framePartIds`) is
  `CHANGED_OUTSIDE_LAYER` too; with `PARTS_REMOVED` these are FAIL rows the vendor confirms or corrects. Nothing is reverted.
- **Stated counts** have no counting check in a PARTS or SURFACE round (the frame's is part 8's). The version gets a
  `COUNTS_UNCHECKED` row: NOT_CHECKED, `independent: 'no'`, its own layer `counts` (cast: `CheckLayer` of
  `@keyif/photo-model` does not list it).
- **In review** (review M5): corrections, answers and added photos are 409 `PHOTO_MODEL_IN_REVIEW` while an asset of the
  run waits for an admin (asked again under the run's lock in `queueRound`).
- **Added photos**: an idle run (READY, ACCEPTED) within the caps takes them; the `PHOTOS_ADDED` round is queued in the
  append's last transaction and a refusal rolls the photos back. The append asks the gate and the start pause as the
  round routes do. Its 409 codes: `PHOTO_MODEL_WORKING`, `PHOTO_MODEL_CAP_REACHED`, `PHOTO_MODEL_RUN_ENDING`,
  `PHOTO_MODEL_IN_REVIEW`; 503 `PHOTO_MODEL_UNAVAILABLE`, `PHOTO_MODEL_PAUSED` (`PHOTO_SET_IN_USE` is gone).
- **Vendor text**: control characters become spaces; invisible format characters (`\p{Cf}`) are removed, U+200D kept
  for emoji. A vendor's sentence or text answer is never refused for reading like a rating (owner); the rating filter is for
  the model's text only.

**Before `CHECK_CALIBRATED.SIZE_MISMATCH` is switched on.** Until then `POST …/size-answer` answers 409
`PHOTO_MODEL_NOT_WAITING` for every call. The size change it makes today runs the DTO bounds (0.01 to 20 m) and
`surfaceUpdateData` (`assertKindUnchanged`, the opening spec checked against the new width and height, the param spec).
What the vendor PATCH (`VendorProductsController.update`) runs beside that, and the size answer must run too before the
switch: the ownership check through `TenantService.assertOwned` with its audit of a cross-tenant attempt (the size route
has it through the controller, the service does not repeat it), `assertFamilyMemberNotBundle`, `assertCurtainWritable` and
`assertParamsEnabled` (no-ops for a size-only change today; they must be called, not assumed), `assertSurfaceReady` for an
ACTIVE surface (unreachable: OBJECT products only), the `skuRace` mapping of the update, and the response's
`serialize`. Not run by either and to be decided before the switch: whether the product's current 3D asset (a scan, a
model) is re-checked against the new size.

Differences from the spec, each one function or constant:

1. **FRAME corrections answer 409 `PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE`** and store nothing (a queued round makes the run
   PENDING at once; there is no "stored, not run" state). D6's "runs as PARTS when D4's condition does not hold" is part 8's.
2. **No count check** for LEGS, DOORS, DRAWERS, SHELVES, CUSHIONS in PARTS/SURFACE rounds; every key is accepted
   (owner, decision 3) and the version says it is not checked.
3. **"Every earlier sentence of the run" is the lineage** of the base version (review M2); a failed round's sentences are
   not carried (owner, decision 4: the page offers "send again").
4. `PHOTO_MODEL_PROMPT_VERSION` is `pm-3`.

Database checks: `apps/api/test/photo-model-runner.db-check.ts`, part 9 block, same command as part 7.

## As built in part 10: accept, the tier, the admin's view (2026-11-15)

Code: migration `20261213110400_asset_tier_photo_model` (one enum value; rollback in `prisma/rollbacks/`, refused while an
asset of the tier exists), `assets/asset-intake.ts` (the upload's key scheme, caps, sniffing, version under the product
lock and "failed enqueue fails the asset", now shared by the upload and the accept), `photo-model/accept-rules.ts`,
`photo-model-accept.service.ts`, `photo-model-admin-review.ts`, `admin-projection.ts`, `admin-asset-photo-model.controller.ts`,
the run store's `lockForAccept`, `recordAccept`, `readyAfterRejection`, `photoSetOfAcceptedAsset`, `filesDueAt`.

- **Accept** (`POST vendor/products/:id/photo-model/versions/:versionId/accept`, body `{ confirmations?: { <FAIL code>:
  "PRODUCT_IS_LIKE_THIS" }, comparedLayers?: { <layer>: true } }`): every FAIL code of the version (as the vendor sees the
  rows) answered or confirmed, every unchecked layer ticked, else 409 `PHOTO_MODEL_ACCEPT_INCOMPLETE` with
  `details.unconfirmed` and `details.unticked`. The GLB is read through `getPhotoModelObject`, copied to
  `products/<id>/raw/…`, and in ONE transaction under the product lock the run is re-read `FOR UPDATE`, the asset is
  created (PENDING, `TIER3_PHOTO_MODEL`, GLB), the version's four accept fields are written and the run is ACCEPTED;
  `process-asset` is enqueued after the commit. The `acceptance` JSON: `{ schemaVersion, acceptedById, at, fails: [{ code,
  by: ANSWERED | CONFIRMED, statement?, questionId? }], comparedLayers }`.
- **"In review" includes the asset's way there.** `hasAssetInReview` (and the ACCEPTED rule of `failRounds`) count an
  accepted asset in PENDING, CONVERTING or VALIDATING as well as ADMIN_REVIEW: otherwise a second accept, a cancel or a
  round could slip into the seconds before `process-asset` finishes.
- **Reject** → the run READY (only when no other accepted asset of it is on its way or approved); the version keeps its
  accept fields until it is accepted again (then cleared and rewritten in the accept's transaction). **Approve** → the run
  stays ACCEPTED, the set it was built from (by the run's `evidenceId`) expires in the approve transaction, the next sweep
  ends the run (`EXPIRED`, `EVIDENCE_GONE`) and purges its files after the grace. Rounds and accepts answer
  `PHOTO_MODEL_RUN_ENDING` from the approval on.
- **process-asset**: unchanged code, now commented and tested for the tier: validated at the declared size, no scan
  analysis, no before-previews, no repair child, no partial-scan child; never judged (the judge enrols
  `TIER3_VENDOR_SCAN` only). No repair child of a photo model can exist, so "a repair child carries the tier" holds
  vacuously.
- **Admin**: the asset detail has `photoModel` (null for other assets): the run, the accepted version with its whole
  check table (machine detail included), its flags, the acceptance, every version with its parent, every round and
  question with the vendor's words, the date the run's files go (`filesDeleteAt`, plus the 30-minute grace), and
  `aiNote: { state: NONE, reason: NOT_IN_THIS_SLICE }`. The six renders and the GLB of the accepted version are proxied
  at `admin/assets/:id/photo-model/renders/:view` and `…/glb` for the roles that may decide on models; no audited first
  look (renders hold product pixels, the same content approval publishes). After the purge both answer 404 and the
  detail says the files are gone; the asset's own processed copy stays.

Differences from the spec, each one function or constant:

1. **No AI note for the admin** (open question 3, orchestrator's choice for this slice, option a). Owner decision 5
   promised a note on every model; the admin sees renders, the check table, flags and the vendor's corrections instead,
   and the response says so in `aiNote`.
2. **A yes/no check question answered "no"** ("the product is not like this") does not clear its FAIL for accept: the
   vendor must confirm explicitly, or accept the newer version the answer led to.
3. **TEAM-action FAILs** (a tile seam, a mirrored tile, builder codes) need the same confirmation as any FAIL.
4. **The accept route opens with the read gate** (switch and vendor list), not the start gate: it sends nothing to a
   model and spends nothing. The caller's own consent, the set's uploader's consent and the set being the run's are asked.
5. **An asset the pipeline rejects or fails** leaves the run ACCEPTED (the API is not told); accept is allowed from
   ACCEPTED as from READY whenever nothing of the run is on its way or in review.

Asked for by the correction UI and added after part 10 (same rules):

- `GET vendor/products/:id/photo-set/photos/:index`: one stored photo of the product's LIVE set, private JPEG bytes, to the
  vendor's own users (D3, D8), behind the photo-set read's locks; like that read it asks no consent of the reader.
  `readFrame` now has two callers (the admin's scan-photo proxy and this one).
- Correction refusals of one point carry `details.point` (1-based); every 400 of the photo-model service carries
  `details.field` (the exception filter turns extra keys into `details`, and an explicit `details` used to drop `field`).
- `run.rounds[].answers[].text` (a MODEL question as shown), `run.rounds[].reason` (a FAILED round: its version's code
  when it reached the render, else the run's last failure for the newest round only, else null), `run.inReview`.
- An accept no longer clears the run's last failure code (the newest failed round keeps its reason).

Database checks: `apps/api/test/photo-model-runner.db-check.ts`, part 10 block, same command as part 7 (needs the new
migration).

### Review of part 10: what changed (2026-11-15)

New migration `20261213110500_photo_model_accepts` (one table, backfilled from accepted versions; rollback refuses while a
row still names files to delete). One row per accept = per asset: the intended raw key (written before the copy), this
asset's own acceptance record, the outbox state, `files_deleted_at`. `assets_3d.repair_metadata` was not reused: it cannot
hold a key before the asset exists or one record per asset, and a non-null value shows a `repairReview` block and is read
by the judge. New `PhotoModelAcceptSweep` (60 s, whatever the switch says).

- **M1.** An admin retry of a photo model needs a version that still names it, a live run and set, and nothing else of
  the run on its way or in review, asked under the run's lock (409 `ASSET_NOT_RETRYABLE`); the costs page's `retryable`
  follows the same rule. Approval of a photo model no version names is 409 `PHOTO_MODEL_NOT_LINKED`. Without the set it
  was built from, an approval expires NO product photo set (logged): the old "the product's live set" fallback is gone.
- **M2.** The accept's job has an outbox: ENQUEUE_PENDING in the accept's transaction, ENQUEUED after the enqueue. The
  sweep re-sends a job unconfirmed after 2 minutes (same job id), at most 3 times; after that or after 30 minutes the
  asset is FAILED ("accept the version again") and the vendor may accept again. A refused enqueue at the route still fails
  the asset at once.
- **M3.** Approval needs the built-from set live and both the uploader's and the accepting user's OBJECT_CAPTURE v2 grant,
  read under their consent locks (the lock a withdrawal takes), else 409 `PHOTO_MODEL_CONSENT_GONE`. The sweep REJECTS a
  model in ADMIN_REVIEW whose set ended or whose uploader's or accepter's grant is gone, with the reason
  `… (PHOTO_MODEL_CONSENT_GONE)`, and makes the run READY. This includes the set's 30 days passing while the model waits:
  `filesDeleteAt` is now also the date the model is turned down unless approved. Only ADMIN_REVIEW rows are rejected
  (the worker's write has no status guard); a model still in process-asset is taken at a later pass.
- **M4.** The sweep deletes the raw copy and the processed files (`products/<id>/assets/<asset id>.*`) of a REJECTED asset,
  and of a FAILED one once no version names it or its run is no longer live, 30 minutes after its last change, and the
  asset then names no key or URL. A COPYING row older than 15 minutes is an orphan: its copy is deleted. A VALIDATED model
  and one on its way or in review are never touched. No worker change.
- **M5.** An API built before part 10 cannot read an asset of the new tier (Prisma's enum mapping throws); the deploy doc
  and the rollback give the order.
- **Minors.** (1) every asset keeps its own acceptance (`photo_model_accepts.acceptance`, with `assetId` and
  `replacesAssetId`); the admin block reads it and says `linked`. (2) Derived in the vendor's projection, not stored: an
  idle run whose newest accepted model is REJECTED or FAILED, with nothing in review, reads `READY` with reason
  `MODEL_TURNED_DOWN` or `MODEL_NOT_PROCESSED`. OC-00 rule 23 (a), 2026-11-15: a REJECTED model names its cause, read
  from the asset row by `turnedDownCauseOf` (`turned-down.ts`; no migration): `MODEL_TURNED_DOWN_BY_TEAM` (an admin's
  reject: `reviewed_at` / `reviewed_by_id` set), `MODEL_TURNED_DOWN_CONSENT_GONE` (the accept sweep: no review, reason
  exactly `CONSENT_GONE_REJECTION`), `MODEL_TURNED_DOWN_BY_CHECKS` (the worker's file checks: no review, the worker's
  `issueReason` JSON); `MODEL_TURNED_DOWN` stays for a row none of these wrote. The admin's note and the worker's issues
  are not sent. Rule 23 (b): the admin card shows each check row's code plus the vendor's sentence for it
  (`checkRowSentence`, the vendor page's own function and keys, in the admin's language); the code alone when there is
  none. (3) A run ended after its model's approval has the end code
  `MODEL_APPROVED` (vendor reason `MODEL_APPROVED`); a failed round never takes an end code as its reason. (4) `canCancel`
  is false while in review. (5) A failed delete of a refused accept's copy does not change the answer. (6) The accept's
  transaction is retried once on a deadlock. (7) An accept's queue refusal says "accept again". (8) The shared intake's
  refusal of an empty file is pinned. (9) The caller's and the uploader's grants are read again in the accept's
  transaction under their consent locks. (10) Only a CHECK question clears its FAIL, and a TEXT answer never does.

### Review of 82ad7418: what changed (2026-11-15)

Migration `20261213110500_photo_model_accepts` and its rollback were edited in place (never deployed): a row trigger
`photo_model_accepts_detached`, a comment on the backfill, and one rollback order.

- **Accept rows are claimed before a file is deleted (M-A, M-B, m7).** After a failed accept transaction the row is taken
  (`COPYING` -> `ABANDONED`) before its copy is deleted; a row that already committed (the caller saw an error although the
  commit went through) is never taken and its copy stays, the sweep then sends its job. After a refused enqueue the row is
  `ABANDONED` only when its asset is known `FAILED`; else it stays `ENQUEUE_PENDING` and the sweep re-sends. The orphan
  sweep claims in one statement (`FOR UPDATE SKIP LOCKED`, only rows still `COPYING`), and the file sweep claims its rows
  in the statement that finds them (not offered again for 10 minutes). `abandonStuck` was NOT widened to `ABANDONED` rows:
  an admin retry moves a FAILED asset back to PENDING with a real job while its row stays `ABANDONED`, and the widened
  rule would fail a model the worker is processing.
- **m6.** A product or asset deleted outright: its files wait the 30-minute grace from the delete (the trigger stamps
  `updated_at` when `ON DELETE SET NULL` empties `product_id` or `asset_id`).
- **m8.** The vendor's cancel statement itself refuses a run whose accepted model is on its way, in review or approved;
  the system's cancels (replaced set, withdrawn consent) are unchanged.
- **P2.** The approval ENDS the run in its own transaction (EXPIRED, `MODEL_APPROVED`), with the purge's writes; the purge
  deletes the run's files after the grace as before. As a backstop, a live run whose newest accepted model is VALIDATED
  offers no cancel and no correction. **P1.** `limits.canCorrect` is false while a model is on its way or in review.
- **m1.** The sweep's automatic rejection sets no `reviewed_at`; it writes an audit entry (`actor_id = 'system'`, action
  `asset.reject_auto`, `metadata.reasonCode = PHOTO_MODEL_CONSENT_GONE`) and is not counted among the vendor's rejected
  models. The approve's audit entry carries `photoSetId`, `acceptId`, `runId`, `runEnded`.
- **m2.** A retry of a photo model takes the product lock, the run row and the consent locks of the uploader and the
  accepting user, then reads the facts and both grants again (409 `ASSET_NOT_RETRYABLE`); the costs page's `retryable`
  reads the grants too. **m3.** Approving a photo model without its hooks is refused (503 `PHOTO_MODEL_REVIEW_UNAVAILABLE`).
- **Accept statement (coordinator).** A confirmation may send `PRODUCT_IS_LIKE_THIS` or `ACCEPTED_AS_IS`; the stored
  statement is the server's own: `ACCEPTED_AS_IS` when every FAIL row of the code has the vendor action TEAM, else
  `PRODUCT_IS_LIKE_THIS`. The 409 `PHOTO_MODEL_ACCEPT_INCOMPLETE` adds `details.unconfirmedChecks: [{ code, team }]`; the
  admin block adds `acceptedVersion.acceptedFails: [{ code, by, statement, questionId }]`.

### After f4e04259: two residuals closed (2026-11-15)

Migration `20261213110500_photo_model_accepts` edited in place again (not deployed): columns `enqueue_since` and `job_id`,
CHECK `photo_model_accepts_outbox_check` (an ENQUEUE_PENDING row has both), the backfill fills them.

- **An admin retry is recoverable.** The retry's transaction (after the asset is set PENDING) makes the accept row wait
  again: ENQUEUE_PENDING with the retry's own job id (`asset-<id>-retry-<ms>`), tries at zero, `enqueue_since` now. A
  queued job confirms it; a refused enqueue whose put-back to FAILED succeeds ends the wait (ABANDONED) in the put-back's
  transaction. When the put-back fails as well, the accept sweep re-sends the retry's job (not `asset-<id>`, which the failed
  job may still hold in the queue, so a re-send with it would be dropped) and, after 3 re-sends or 30 minutes from the
  retry, fails the asset with the readable reason. Both bounds now count from `enqueue_since` (the accept or the retry),
  not from the accept's `created_at`. A model the worker has taken is no longer PENDING: the sweep only confirms its row.
- **`canStart`** is "no live run of the product": false while the accepted model is on its way, in review or approved and
  the run is ending (it was `!canCancel`, true in those states). The start itself refuses a second live run under the
  product lock (`enrol`, partial unique index: 409 `PHOTO_MODEL_RUN_EXISTS`).

## Part 8 as specified: the frame layer step (2026-11-15)

Written before the code, from rev 2 (D1, D4–D6, D9, D11), the as-built notes of parts 4, 7 and 9, OC-01's chair (v9) and plan
rules 7–24. Where rev 2 and the code disagree this follows the code; the differences are listed at the end. Code:
`apps/api/src/photo-model/` (`frame-layer.ts` new and pure, `photo-model.runner.ts`, `prompts.ts`, `round-checks.ts`,
`photo-model.service.ts`, `vendor-projection.ts`). No migration, no new setting, no change in `packages/*`.

### Where the step sits

- **First round:** `PREPARE → [SCAN_MEASURE] → DRAFT (→ its repair) → BUILD (→ FIX → BUILD) → FRAME → RENDER → READY`. At BUILD,
  once the draft has built, the runner asks D4's condition (`frameLayerCondition`): the draft has frame cylinders of a metal no
  thicker than 15 mm, and the run's scan measure is usable (`landmarksUsable`) with at least 3 feet. When it holds, BUILD writes
  no file and stores no check: the run goes to FRAME with the draft. FRAME makes the calls, puts the bars in place of the
  drafted frame (`replaceFrame`), builds, checks, writes `build.glb` and the version, and enqueues the render (the state machine's
  `FRAME → RENDER`; it is unchanged). When the condition does not hold, BUILD finishes the version as in part 7.
- **A FRAME correction:** PREPARE decides once, from the base version's draft and the run's scan measure (`scan_measure` stays on
  the row for the run's life): the condition holds → `PREPARE → FRAME → RENDER` (round kind `FRAME`, tasks `frame`, `frameFix`);
  it does not → `PREPARE → REVISE → BUILD → RENDER`, run as a PARTS round (kind `REVISE`), the version's layer still FRAME. After
  PREPARE the kind is read from the step, never decided again.

### Inputs

- **The scan measure:** `scan_measure.measure` as the worker writes it (`ScanMeasure`), read by `scanLandmarks` (feet paired and
  centred, legs traced up the slices). A measure that is not that shape counts as no scan.
- **The draft being framed:** the round's draft (first round) or the base version's draft (FRAME round), as the engine builds it
  (`draftGeometry`: its rings and solid parts become landmarks).
- **Photos:** the round's photo plan (D9). In a first round the plan was chosen for the draft (no other image); at FRAME it is
  asked again with the map's bytes (`pickCallImages`, task `frame`).
- **Other images:** the landmark map (`landmarkMapSvg`, rasterised to PNG in memory, never stored), and in a FRAME round the images
  of the first two marked points (photo crop beside the base's render crop, as part 9 makes them). At most 3 (D9's `frame` row).
- **Text:** a first round's frame task is part 4's `frameTask` byte for byte (what part 4 measured). A FRAME round's
  (`productFrameTask`) carries the person's words fenced and escaped as part 9's round task does: this round's points with their
  marks, the lineage's earlier sentences and answers. The stated LEGS count goes under "counted by the program"; every other key
  (BARS_AT_MARK, DOORS …) on a line that says the program does not count it.
- **Consent:** as part 9 (review B1): every author whose words would be sent, right before the call and again before its start is
  noted; the set's uploader as at every call.

### The paid calls

- `frame` and at most one `frameFix`, through the runner's one `call()`: `capture-build`, lease scope `build`, operation
  `pm-<runId>`, effort `high`, **`FRAME_SCHEMA` as structured output** (as the spike's and part 4's calls), 365 s and 32 000 output
  tokens each (`call-limits.ts`). The fix gets the same evidence, the frame task, the first answer and what the program found:
  ends in the air, counts that differ, bars it could not build, no bar at all.
- Each start is noted on the row before the send; a task starts at most twice (one retry after a transient fault).
- **Money.** First round: frame and frameFix are the round's later tasks, so each first start is sent only while the product's
  booked spend is under its cap (as the repair); a retry likewise. FRAME round: the round starts only under the cap less 0.66 USD
  (`mayStartRound`), `frame` is its first task, `frameFix` and every retry need the spend under the cap. A FRAME correction is one
  of the product's six rounds. Worst case of a FRAME round: 4 starts × 1.04 = 4.16 USD (measured: 0.53 to 0.59 per frame call).
  Part 7's "true worst case of a first round as built, four starts, 2.72 USD" no longer holds: a first round with a frame can
  start eight calls (draft and repair at the draft's limits, frame and frameFix at the frame's, each twice), 4 × 0.68 + 4 × 1.04 =
  6.88 USD; every start after the first is still sent only under the product's cap, so a product still ends at most one call over
  it.

### Checks the version gets (rule 19)

| Code | When | Level |
| --- | --- | --- |
| `FRAME_END_LOOSE` | the bars were built: every end of `checkConnections`; a bar the model wrote that could not be built is listed as an end with a problem (never dropped silently) | FAIL with the ends, else OK |
| `COUNT_DIFFERS` (new row) | a FRAME round with a stated LEGS count: the bars that reach the floor, mirror counted | FAIL when they differ, else OK |
| `COUNTS_UNCHECKED` | every stated count no code counted (all of them when the round ran as PARTS) | NOT_CHECKED |
| `PARTS_REMOVED`, `CHANGED_OUTSIDE_LAYER` | every round after the first. FRAME: only the frame's own parts (what `replaceFrame` removed and what the bars became) may go or change. FRAME run as PARTS: only frame parts (`framePartIds` of either draft) may change. PARTS_REMOVED also fails when the new frame has fewer bar pieces than the base version's frame record (OC-01: medium effort dropped three rails and every check passed) | FAIL when found |
| `FRAME_UNMEASURED` | the draft has a frame: OK only when the bars were built from the scan's landmarks; NOT_CHECKED otherwise, with the reason (`NO_SCAN`, `LANDMARKS_BLOCKED`, `FEW_FEET`, or the frame layer's own: `CALL_FAILED`, `ANSWER_UNUSABLE`, `NO_BARS`, `DID_NOT_BUILD`, `INPUT_TOO_LARGE`, `PRODUCT_CAPPED`) and `ranAs: PARTS` for a FRAME correction run as PARTS | as said |

A later round (PARTS, SURFACE, answers, added photos) that leaves a measured frame exactly as it was (its frame parts equal, value
for value, to the base's) keeps the base's frame record, its ends checked again against the new draft's parts (a PARTS round may
have moved what the bars end on), so FRAME_UNMEASURED stays OK and LEGS is counted; a round that changes the frame does not keep
it. The record (`photo_model_versions.frame`, never sent to a vendor) holds the bars and joints, what they replaced and became,
the ends, the legs, the bars per ring, the pieces, the polylines as built, and `fixed`; or `{ applied: false, why, ranAs? }`.

Part 7 passed `framePresent` and the scan to the table, which said `MEASURED` (OK) whenever the scan was usable, although no frame
layer ran. That row is now made true by the runner (owner answer 5: a thin frame without a usable scan is built, flagged, and a
quick scan is suggested; the vendor's page reads FRAME_UNMEASURED NOT_CHECKED for that). A frame answer's questions are the
version's model questions (a FRAME round drops the base's own, which were asked already).

### When a FRAME correction runs, and when it runs as PARTS

The route takes every FRAME correction (the 409 `PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE` is gone). PREPARE runs it as FRAME when D4's
condition holds on the base draft and the run's scan; otherwise as PARTS (no frame of thin metal bars, bars over 15 mm, no scan,
landmarks blocked, fewer than 3 feet). Owner, part 4: thick or tapered legs keep the gate, so they always run as PARTS.

### Failure and retry

- **First round: the frame layer never fails a buildable first model.** An unusable answer, a refusal, a truncation, an input too
  large, a second transient fault, the product's cap reached before the frame call, or an answer without one buildable bar: the
  drafted frame stays and FRAME_UNMEASURED says why. A frame fix that fails keeps the first frame answer, its loose ends a FAIL. A
  framed draft that does not build: the drafted one is built instead (`DID_NOT_BUILD`). Configuration faults fail and pause as
  everywhere.
- **FRAME round:** a frame call that fails fails the round (the run READY again, the round counted; given back when no start was
  noted, part 9's rule). A frame fix that fails keeps the first answer. A framed draft that does not build fails the round as
  `DRAFT_UNUSABLE`.
- **Paid answers are kept on the row** (`work.frame`: the first answer awaiting its fix, the final answer, or why none applies)
  before anything else can fail; a later claim builds from it without paying again.
- Busy, rate limits, budgets, a stop: as every call (the start given back where nothing was billed; WAITING_BUDGET with a date).

### What the vendor sees

The step FRAME reads as `DRAFTING`. `limits.layers` is `['PARTS', 'SURFACE', 'FRAME']`. A FRAME version has `layer: 'FRAME'`; its
check rows are the codes above (code, layer, level, the two flags, `action`); COUNT_DIFFERS FAIL is `CORRECT`; a
FRAME_END_LOOSE FAIL is `CORRECT` (no BAR_END question in this part). A FRAME version whose FRAME_UNMEASURED row is NOT_CHECKED
ran as PARTS or could not measure: the frame guarantee did not apply. No score, no amount, no bar name.

### Differences from rev 2 (each one function or constant)

1. D1 puts the checks before FRAME; they run once, on the framed build. BUILD before FRAME only proves the drafted frame builds
   (the fallback).
2. D4's slices "to the underside of the lowest part that is not frame": the scan is measured before any draft exists, so its
   slices are the worker's default (every 40 mm up to 0.44 m); `work.scanSliceHeights` is not set.
3. `FRAME_BAR_FROM_PHOTOS` (bar against landmark chain) is still not built.
4. FRAME_END_LOOSE opens no BAR_END question (`CHECK_ROW_QUESTIONS` stays null): its action is CORRECT, a FRAME correction.
5. `COUNT_DIFFERS` is a FAIL, not D5's "flag": a count the vendor stated and the model does not have needs their word.
6. D9's frame images "side and back crops beside the same views' renders" are the marked points' own images (at most two).
7. D6's "the version says the guarantee did not apply" is the FRAME_UNMEASURED row (NOT_CHECKED, `ranAs: PARTS`), no new field.
8. BARS_AT_MARK is not counted by code: a mark is a rectangle on an image and is never mapped to millimetres.
9. D1's "a FRAME round 2 calls" counts tasks; with one retry each a FRAME round can start 4.
10. A first round's frame layer failing keeps the drafted frame (rev 2: the round would fail).
11. `PHOTO_MODEL_PROMPT_VERSION` is `pm-4` (the product frame task).

### Owner questions (the first option is what is built)

1. **A loose bar end:** (a) no question; the row asks for a FRAME correction; (b) a BAR_END choice per end (floor, another bar,
   a part, no such bar), answered as an ANSWER round, which runs the revise task (no landmarks).
2. **A stated leg count that the frame does not have:** (a) FAIL, the vendor confirms or corrects; (b) a FLAG, accept without it.
3. **A FRAME correction on a product whose model has no frame of thin bars:** (a) taken and run as PARTS, the version says so;
   (b) refused with a 409 that says "use PARTS".
4. **The first model's frame layer failing:** (a) the drafted frame stays, flagged; (b) the first round fails.
5. **Scan slices from the draft (D4):** (a) the default slices until part 14 shows whether legs are missed; (b) a second scan job
   after DRAFT with the draft's heights (one more worker wait, about a minute).
6. **Why the frame is unmeasured, on the vendor's page.** FRAME_UNMEASURED NOT_CHECKED now also means: the frame call failed or
   its answer was unusable, the framed model did not build, the cap was reached, or a FRAME correction ran as PARTS (the legs too
   thick, for instance, with a good scan). The vendor's row carries no detail, so "a quick scan lets the system measure the legs"
   (owner answer 5) would be wrong advice in those cases. (a) A closed reason on that one vendor row (`NO_SCAN`, `SCAN_UNUSABLE`,
   `FRAME_LAYER_FAILED`, `RAN_AS_PARTS`), a shape change the web follows (recommended; not built); (b) one sentence for every
   case that does not suggest a scan.

### Tests, and what only part 14 can show

Unit specs with the stand-in client (no call leaves the process): `frame-layer.spec.ts` (the pure functions on part 4's table
and its scan, `__fixtures__/frame-fixtures.ts`) and `photo-model.runner.frame.spec.ts` (both round kinds through the runner: the
call's limits, schema and images, the fix, every fallback, the kept answer, the rows). Database checks (run by the owner on a
disposable database): the part 8 blocks of `test/photo-model-runner.db-check.ts` (the real check thread on a framed build, a
FRAME round end to end, a FRAME round run as PARTS, a refused frame call) and `test/photo-model-runs.db-check.ts` (BUILD → FRAME,
PREPARE → FRAME only for FRAME, the frame record and its score-key refusal).

Not verified until a paid run (part 14): whether `FRAME_SCHEMA` as a structured output goes through the product client as it did
through the spike's SDK call (a refused schema is AI_REQUEST_INVALID, a configuration fault that pauses claims for 30 minutes);
the frame call's time and tokens with the product's photo plan and map (part 4 measured 185 to 226 s, 17 000 to 20 000 tokens on
the chair; the limits are 365 s and 32 000); the map's text rendered by the server's librsvg (fonts); a vendor's FRAME correction
written in Turkish through `productFrameTask` (part 4 measured the owner's eight sentences through `frameTask`); and whether the
default slices find the legs of a product other than the chair and the table.

### Review of part 8 (5881eec8): what changed (2026-11-15)

- **M1.** A FRAME correction run as PARTS (no `replaceFrame` ran) passes the frame's part ids as `frameParts`: they may change
  inside the layer, but one the revise answer left out is a PARTS_REMOVED FAIL. Only a frame the bars replaced exempts its old
  parts (`replacedParts`).
- **M2.** (a) Fewer bars reach the floor than the scan has feet: the frame is sent back once with that line; after it,
  COUNT_DIFFERS FAILs (an entry `source: 'SCAN'`) and FRAME_UNMEASURED is NOT_CHECKED (`FEET_UNMATCHED`): such a frame is never
  "measured". COUNT_DIFFERS is now on every version whose bars were built (OK when nothing differs). (b) The frame replaced was a
  drafted one (a first round, or a FRAME round on a base whose frame layer did not apply): fewer straight pieces than it had is a
  PARTS_REMOVED FLAG (`frameBars.drafted`; a FIRST version gets the row only for that), the vendor's action CORRECT. A measured
  base is held as before (FAIL).
- **Minor 1.** A kept paid answer starts the step's claims again (`saveWork(…, { freshAttempts })`). A first round on its last
  claim of FRAME builds the drafted frame (`RETRIES_USED`); a map that cannot be drawn is `MAP_FAILED`, not a failed round.
- **Minor 2.** Right after a frame call its answer is on the row (`work.frame.stage = 'ANSWERED'`); the next claim assembles it
  without a call. The assembly never throws (`assembleFrameSafely`: an answer it cannot assemble is read as one with no bar).
- **Minor 3.** A first round's frame calls never wait for a budget: the drafted frame ships flagged (`BUDGET`). A FRAME round
  waits as every round does.
- **Minor 4.** A first round's frame request refused for configuration (AI_REQUEST_INVALID, a key, a price) keeps the 30-minute
  claims pause and the paid draft (`CALL_FAILED`).
- **Minor 5.** `frameAnswerOf` takes at most 64 bars, 16 bends a bar, 200 characters a point; a bar over them is refused
  (`TOO_LARGE`) and reaches FRAME_END_LOOSE. The point pattern is matched on the trimmed text without adjacent `\s*` or a lazy
  part (linear), and a point over 200 characters is refused before it.
- **Minor 6.** `noteCall` checks the round kind against the row in SQL (FIRST round: FIRST; a FRAME correction at FRAME: FRAME;
  every other round: REVISE).
- **Minor 7.** A first (or later) round with a thin frame and no usable scan records why (`NO_SCAN`, `LANDMARKS_BLOCKED`,
  `FEW_FEET`) in the version's frame record and on FRAME_UNMEASURED, not `NOT_RUN`.
- **Minor 8.** A refused bar is stored by its id and a closed code (`JOINT_NAME`, `POINT_UNRESOLVED`, `BAR_CYCLE`, `BAR_ID`,
  `SAME_POINT`, `TOO_LARGE`); the model's point text stays in the fix call. (The FRAME_END_LOOSE detail of `@keyif/photo-model`
  never carried the problem text: bar, end, gap and a kind only.)
- **For the vendor's page** (closed values, nothing numeric): a FRAME_UNMEASURED NOT_CHECKED row carries `reason`
  (`NO_SCAN`, `SCAN_UNUSABLE`, `NOT_THIN_FRAME`, `FRAME_LAYER_FAILED`, `BUDGET`, `PRODUCT_LIMIT`, `FEET_UNMATCHED`,
  `NOT_MEASURED`); a COUNT_DIFFERS or PARTS_REMOVED row that is FAIL or FLAG carries `sources` (`STATED`, `SCAN`; `PARTS`,
  `FRAME_BARS`, `FRAME_BARS_DRAFTED`); a version of layer FRAME carries `ranAs` (`FRAME` | `PARTS`). PARTS_REMOVED as a FLAG has
  the action CORRECT.
- **Second review (be9043ba).**
  - *Major 1.* The scan's feet are matched by place, not by number (`unmatchedFeet`): a foot is matched when a floor stretch of
    a bar (each mirror side on its own) passes within 60 mm of it seen from above, or a solid part on the floor (a castor
    housing, a glide, a plinth) covers it within 60 mm. 60 mm is the scan's own placement tolerance (`scanLandmarks` pairs mirror
    feet and follows a leg from slice to slice within 60 mm). A U bar on two feet, a sled runner over two feet, a castor frame
    and a foot split into two clusters are matched. Only an unmatched foot is sent back to the frame fix, by its name. An
    unmatched foot is a COUNT_DIFFERS **FLAG** (entry `source: 'SCAN'`, `built` = feet matched, `missed` = their names), not a
    FAIL: scans carry clutter, and a FLAG can be wrong without blocking a correct product; FRAME_UNMEASURED stays NOT_CHECKED
    (`FEET_UNMATCHED`) with it, so the vendor compares the frame with the photos. A stated LEGS count is held to the floor
    contacts (each floor stretch of a bar copy: a U bar stands on two, a sled runner on one) and stays a FAIL when different.
    For the vendor's action on the FLAG the projection must list COUNT_DIFFERS among its correctable flags (not this part's file).
  - *Minor 2.* On the step's last claim what is paid is used: FINAL and ANSWERED are built, an ATTEMPT is kept without its fix;
    RETRIES_USED only when the row holds no paid answer. FINAL and NONE saves start the step's claims afresh (once).
  - *Minor 3.* A fault caught by the claim loop is counted against the run as it is then (its step, its claims after a kept
    answer), not as it was claimed.
  - *Minor 4.* Bars past the 64 are one refused entry with their number; what the fix is told and what a version keeps of
    problems, refused bars and notes is at most 40 each.
  - *Minor 5.* The drafted frame's pieces are counted as the blueprint builds them (mirrors expanded, a part written twice
    built once, metal boxes of role leg or frame included); the new frame's the same way.
  - *Minor 6.* A bar's parts are named as the blueprint names ids (lower case, `[a-z0-9_-]`, cut to 41 so `_bend16` fits 48);
    two bars that are one id there are refused (`BAR_ID`); points still name bars as the model wrote them.
  - *Minor 7.* A paid answer replayed by a later claim is held to the counts of authors whose consent holds then.
  - *Minor 11.* A first round's frame call whose budget read keeps failing counts the claims; on the third the drafted frame
    ships (`RETRIES_USED`, about 30 minutes at the 15-minute hold).
- **From the database check (2026-11-15).** Both values the vendor reads rested on the check table having a FRAME_UNMEASURED
  row (the check thread always writes one; the db check's stand-in builder does not). Now `ranAs` is read from the frame record
  (`frame ->> 'ranAs'`, the one closed value of the record a projection reads, `frameRanAs` on the version row), and the frame
  layer adds its FRAME_UNMEASURED NOT_CHECKED row when the table has none. The memory store's version rows now carry the layer
  and `frameRanAs` the real store writes.

### Four open items closed (2026-11-15)

- **The admin's closed values.** `adminChecksOf` copies `reason` and `sources` from the vendor's reading of the same row
  (`vendorChecksOf`, so `vendorFrameReasonOf` and `vendorCheckSourcesOf`), on exactly the rows where the vendor's row has
  them (`sources: []` included); the raw `detail` stays beside them. Every admin version of layer FRAME, of any status,
  carries `ranAs` (`versionRanAsOf`), the accepted version too. One implementation: a client can drop its own copy.
- **Own-property lookups.** The closed tables of `vendor-projection.ts` (`REASON`, `FRAME_REASON`, `TURNED_DOWN`, and
  `CHECK_ROW_QUESTIONS` in `vendorCheckAction`) are read through `ownEntryOf` (`Object.hasOwn`): a stored `toString`,
  `constructor` or `__proto__` reads `NOT_MEASURED`, `INTERNAL`, `MODEL_TURNED_DOWN`, and a FAIL row with `question: true`
  whose code is `toString` is CORRECT, no longer ANSWER. `STATUS` and `STEP` are keyed by the database's enums and stay as they are.
  Outside the projections, `checkQuestions` of `runner-rules.ts` reads `CHECK_ROW_QUESTIONS` the same plain way; its codes
  are the check thread's own, not stored words (left as it is).
- **A round's `ranAs`.** `VendorRoundView` (and so the admin's rounds) carries `ranAs` on a round of layer FRAME: `FRAME` or
  `PARTS` from the version the round wrote (the READY one, else a FAILED one: a round that failed at its render), `null`
  when no version of the round is stored. Not stored for a round that failed before its render: the decision lived in the
  run's `work.frameSkip` and the round kind (step FRAME or REVISE), and `CLEAR_ROUND` sets `work = NULL` when the round
  ends. Keeping it would need a column (on `photo_model_corrections` or the run), so a migration; none was made.
- **The photo-model queue.** `PHOTO_MODEL_QUEUE = 'photo-model'` in `@keyif/jobs/photo-model` (not the root entry). The
  API's `PhotoModelJobQueue` produces to it; the job ids are unchanged. The worker consumes it with
  `PHOTO_MODEL_WORKER_CONCURRENCY` (default 1, at most 2) and keeps the photo-model branch of the asset queue to drain jobs
  left there. Blender stays one run at a time (`blenderTail`, the runner link); `QueueGate` (worker,
  `photo-model-queue.ts`) starts a photo-model job only while no asset job is in flight (cap `REPAIR_TASK_TIMEOUT_MS`), and
  an asset job waits for the photo-model job in flight only (cap 660 s) before its own clocks start. The deadlines stay
  1500 s (render) and 600 s (scan). Deploy order and rollback: `docs/ops/deploy-ai-server.md`, "The photo-model queue".

## As built: plan rule 32(f), the scan is not the photo route's measurement (2026-11-16)

Owner, OC-00 rules 32(f) and 33: object capture and the photo/video route are separate workflows; a scan is never the photo
model's measurement. This replaces D4 ("the scan as a measurement"), the `SIZE_MISMATCH` row of D5 and D7, the scan rows of
D5's frame layer and the `SCAN_MEASURE` step of D1. **The declared size is the run's only measurement.** No migration.

- **Start:** `PhotoModelService.start` no longer looks up the product's scan; every run is enrolled with `scanAssetId: null`.
- **Runner:** PREPARE goes to DRAFT (never to `SCAN_MEASURE`, no `photo-model-scan` job is sent). The run's `scan_measure` is
  never read: the checks get `scan: null` (the size row is always `SIZE_UNCHECKED`, NOT_CHECKED; `SIZE_MISMATCH` and the size
  question are never made), and `frameConditionOf` is asked with `null`. A run stored at `SCAN_MEASURE` goes on to DRAFT
  whatever the worker wrote (no re-enqueue, no size question); a late scan result is refused by the job's own guard.
- **Frame layer (part 8) is unreachable:** it needs a scan's landmarks, so a thin frame stays as drafted from the photos
  (`FRAME_UNMEASURED` NOT_CHECKED, stored reason `NO_SCAN`) and every FRAME correction runs as PARTS restricted to the frame's
  parts (`ranAs: PARTS`). `frame-layer.ts`, `frame.ts`, the FRAME step and the frame prompts are left as they were, pending
  the owner's choice: rebuild the frame layer from the photos (a new prompt and a paid measurement) or remove it. A later
  round no longer inherits a base's measured frame (`inheritedFrameRecord` is not called): a version built now never carries
  the scan's feet or a LEGS count from them; the base keeps its own stored record.
- **Prompts:** no prompt text changed; `PHOTO_MODEL_PROMPT_VERSION` stays `pm-4`.
- **Legacy, kept readable:** the step values `SCAN_MEASURE` and `SIZE_QUESTION`, the columns `scan_asset_id` and `scan_measure`,
  the database CHECKs, the state machine's transitions (so the stores and their database checks are unchanged), the worker's
  `photo-model-scan` job and `@keyif/jobs` payload (a job already queued still parses), the size-answer route (it answers 409
  `PHOTO_MODEL_NOT_WAITING`, as before), `USE_SCAN` in the stored options, and the vendor texts that describe what a version
  made before the rule really did (`COUNT_DIFFERS` with source `SCAN`, `FEET_UNMATCHED`, the `PARTS_REMOVED` FLAG, the size
  question). New runs never reach them.
- **Vendor and admin projections:** the step `MEASURING` is gone (a legacy step reads `PREPARING`); the frame reasons
  `NO_SCAN` and `SCAN_UNUSABLE` are gone: the stored `NO_SCAN`, `LANDMARKS_BLOCKED`, `FEW_FEET` read `NOT_MEASURED` (API, admin
  web copy). OpenAPI and `@keyif/api-client` regenerated.
- **Web texts:** removed `run.step.MEASURING`, `reason.FRAME_UNMEASURED.NO_SCAN` and `.SCAN_UNUSABLE` (both advised scanning),
  `round.countCheckedIfMeasured` (LEGS now reads "Not checked automatically."); `round.layer.FRAME.hint` keeps only its first,
  already read sentence. `version.checks.NOT_CHECKED.SIZE_UNCHECKED` is rewritten (it said there was no usable scan) and held
  back under rule 29 (`PHOTO_ROUTE_SIZE_SENTENCE_RELEASED = false` in `apps/web/src/lib/unreadSentences.ts`): until the owner
  reads it the size row shows no sentence, and the size layer is still named among the layers to compare with the photos.
- **Tests:** `photo-model.runner.frame.spec.ts` now asserts that a run holding a usable scan measure makes no frame call and
  that FRAME corrections run as PARTS; the runner tests of the frame call itself went with the path (history: 5881eec8 and its
  reviews). **Stale and not changed** (database checks, run by the owner on a disposable database, not run here): in
  `apps/api/test/photo-model-runner.db-check.ts` the part 7 case "with a scan: the newest root scan is the run's …" and the part
  8 block "the frame layer on real rows" (`measured()` expects the runner to wait at `SCAN_MEASURE`) still expect the old
  behaviour and will fail until rewritten as in the unit spec. `photo-model-runs.db-check.ts` and the worker's db check drive
  the stores directly and stay valid.

## Part 8b — frame layer against the photos (2026-11-16, plan rule 35)

Owner, OC-00 rule 35: the frame layer (part 8: legs, sleds, U bars, thin metal frames) is rebuilt so that it checks itself
against the product photos (front, diagonals, side), fitted to the stated size; a new prompt and a paid trial of 2 to 3 USD
are approved. Rules carried in: 19 (every bar traces to the photos; a failed check never ships silently), 21 (no score gates
anything), 32(f) (no scan, ever). Written before the code. Everything below sits behind one flag and changes nothing while
it is off.

### Flag

`PHOTO_MODEL_FRAME_FROM_PHOTOS` (API env, boolean, default `false`; `config.photoModel.frameFromPhotos`). Not in
`.env.example` here (another agent owns it); the line to add there is
`PHOTO_MODEL_FRAME_FROM_PHOTOS=false`. Off: exactly the behaviour of 19b79990 (no frame call; a thin frame stays as drafted,
`NO_SCAN`; every FRAME correction runs as PARTS; prompt version `pm-4`). On: a run is enrolled with prompt version **`pm-5`**
(since the first paid trial **`pm-6`**, see the last section)
(`photoModelPromptVersion(flag)`; the draft, repair and revise texts are unchanged byte for byte, only the frame task and its
schema are new), and the frame step below runs, FRAME corrections running as FRAME again, only for a run whose recorded
version is `pm-5` while the flag is on: a run started before stays as it was, and turning the flag off stops the layer at
once (the kill switch). Two new vendor sentences are held back until the owner reads them
(`PHOTO_FRAME_SENTENCES_RELEASED`, rule 29): the LEGS note of a FRAME correction and the PARTS_REMOVED FLAG of a frame
measured from the photos (the part 8 one says "built from the scan"). Release them before the flag goes on.

### When the step runs

D4's condition becomes `photoFrameCondition(draft, views)`: the draft has frame cylinders of a metal no thicker than 15 mm
(`frameLayerCondition`'s `NO_FRAME` and `BAR_TOO_THICK` stand), and the set has at least two photos in the frame views
`FRONT`, `DIAGONAL_LEFT`, `DIAGONAL_RIGHT`, `SIDE` (the required slots guarantee three; fewer gives `ONE_VIEW`). The places it
is asked are part 8's: BUILD of a first round (→ FRAME), PREPARE of a FRAME correction (→ FRAME, else → REVISE as PARTS
with the reason), and the version's own record. `BACK` and `CLOSEUP` photos travel in the call as evidence but are never
fitted (a close-up shows no known part of the box; the back is left out until a trial shows it helps).

### What the model is asked (closed schema `PHOTO_FRAME_SCHEMA`, structured output)

The task (`photoFrameTask`) gives the product facts, the declared box, the frame-view photos by number and slot, the
model's solid parts and rings that a bar may end on (their names from `draftGeometry`), the current frame (reference only),
and, in a FRAME round, the corrections, earlier sentences, answers and counts exactly as part 8 (fenced, escaped; LEGS is
counted by the program). It answers:

- `topology`: the frame in its own words first (how many pieces reach the floor, each bar end to end).
- `views[]`, one per frame-view photo it read: `photo` (the set's number), `side` (`NONE` for a front photo; for a
  diagonal or side photo, which side of the product it shows besides or instead of the front: `LEFT` or `RIGHT`, the
  box's left being x = 0), and `outline` `{left, top, right, bottom}`: the rectangle the whole product fills in that photo.
- `bars[]`: `id`, `mirror` (`none` | `x`), `radius` (mm or null), `straight`, `bends[]` (curve radius per inner point,
  null for the usual 40 mm), `fromMeets` / `toMeets` (what each end touches: `floor`, `part <name>`, `ring <name>`,
  `bar <id>`, or `""` when the photos do not show), `traces[]` and `why`. A trace is `{photo, points[]}`: the bar's
  corners in order, from its `from` end through each bend to its `to` end, as `{x, y}` or `null` where that corner is
  hidden in that photo; every trace of a bar has the same number of points.
- `questions`, `uncertain` as part 8.

Image coordinates are integers from 0 to 1000 across the photo's width (x, from its left edge) and height (y, from its top
edge), whatever its pixel size; the program converts them with the stored photo's aspect (the sent photo is the stored one
scaled, aspect kept). The schema uses only the keywords `FRAME_SCHEMA` already sends (no `minimum`/`maximum`: a refused
schema pauses claims); ranges are checked in code.

### How code fits the bars to the stated size (`frame-photos.ts`, pure)

**Superseded for steps 1 to 4 by "Part 8b — the camera fit after the first paid trial (pm-6)" below** (pinhole cameras from
the box's corners); steps 5 and 6 stand. Kept as written for the pm-5 record.

Coordinates are part 8's: mm, x from the left face, y from the floor, z from the back face; C is the box centre.

1. **A camera per photo, orthographic (weak perspective).** Yaw θ about the vertical (θ > 0 towards the right face),
   pitch φ (camera above, looking down), scale s (image units per mm, one image unit = the photo's height / 1000), offset
   t. Right vector r = (cos θ, 0, −sin θ); up vector u = (−sin θ sin φ, cos φ, −cos θ sin φ). A point P lands at
   X = s·r·(P − C) + tₓ, Y = −s·u·(P − C) + t_y. No roll.
2. **FRONT and SIDE from their outline.** θ = 0 (FRONT), −90° or +90° (SIDE, by `side`). Their horizontal extent is
   exactly W (front) or D (side) for any product that touches its box's faces (the blueprint rule), so s = outline width /
   W (or D). The pitch solves H cos φ + D′ sin φ = outline height / s (D′ the box's depth along the view), φ in 0..45°;
   the offset is the outline's centre.
3. **A diagonal from the bars, else from its outline.** When at least three bar corners seen in the diagonal are also
   triangulated from the FRONT and SIDE cameras, its X equation is linear in (s cos θ, −s sin θ, tₓ) and its Y equation in
   (s cos φ, s sin φ, t_y) given θ: two small least-squares fits, no assumption about the silhouette. Otherwise: θ from
   the outline's aspect, (W|cos θ| + D|sin θ|) / (H cos φ + (W|sin θ| + D|cos θ|) sin φ) = w / h, |θ| in 15..75° (the
   root nearest 45°: a square footprint cannot tell 30° from 60°), φ the mean of the FRONT and SIDE pitches, s from the
   width, t the centre. The sign of θ is the photo's `side`.
4. **Triangulation.** Each corner seen in two or more fitted photos is the least-squares point of their linear equations
   (two per photo); its residual in each photo, divided by that photo's s, is the reprojection error in mm.
5. **Snapping, only to what the answer names.** An end whose `fromMeets`/`toMeets` names the floor, a solid part, a ring
   or another bar is moved onto it when it lies within the tolerance (the floor: y = 0; a part: the nearest point of its
   box, the bar's centre one radius off it so that its surface touches; a ring: the nearest point of its centre line; a
   bar: the nearest point of that bar's fitted corners, on either side of a mirrored bar, a bar's own twin included). Further away
   it stays where the photos put it, and the connection check reports it. Nothing else is moved, mirrored or added.
6. **Into part 8's language.** The fitted corners become named points (`pt<bar>_<k>`) and each bar a `FrameBar` between
   them; `barsToCylinders`, `replaceFrame`, `checkConnections`, the floor contacts, the pieces and the record are part 8's,
   unchanged. Re-assembly from the stored answer is deterministic (a later claim builds without paying again).

Assumptions, stated plainly: the camera is level enough to have no roll; perspective is ignored, so at phone distance a
point nearer the camera reads tens of mm off (this is what the tolerance absorbs, not proof of the model); FRONT and SIDE
take the outline's width as the box's, true for products that touch their box's faces; the diagonal's outline fallback
also takes the silhouette as the box's projection, wrong for round footprints (the reprojection check then catches it);
FRONT with SIDE alone is redundant only in height (y): the contradiction check has full force only where a diagonal saw the
bar too; and a diagonal fitted from the bars uses the same corners it then checks (three unknowns per axis), so with four
corners or fewer its own check has almost no redundancy left. The tolerance is `max(30 mm, 3 % of the box's longest side)` (1800 mm table: 54 mm; 500 mm stool: 30 mm), a first
value to be calibrated on the trial, like the other uncalibrated numbers of D5.

### Checks (rule 19)

| Check | Where | Outcome |
| --- | --- | --- |
| Every bar traces to at least two frame-view photos (each corner seen in two fitted photos) | assembly | the bar is refused `ONE_VIEW`; after the fix, any `ONE_VIEW` bar keeps the drafted frame (below) |
| Reprojection error ≤ tolerance in every photo of every corner | assembly | the bar is refused `VIEWS_DISAGREE` (the photos contradict each other) |
| Every fitted corner inside the box, or within the tolerance of it (then pulled in, noted) | assembly | the bar is refused `OUTSIDE_BOX` |
| A trace that is not readable (unknown or non-frame photo, points of different counts, coordinates out of 0..1000) | assembly | refused `TRACE_INVALID` |
| Count against the stated LEGS (floor contacts) | `withFrameRows` | `COUNT_DIFFERS` FAIL as part 8 (source `STATED`; no `SCAN` entry ever) |
| Every end joined (`checkConnections`, 10 mm) | check thread | `FRAME_END_LOOSE` FAIL as part 8; a refused bar is an end with its code |
| No bar through a part | assembly (told to the fix) and the check thread | `PARTS_INTERSECT` (CUTS / PIERCES / SUNK, calibrated) on the built model, as for every part |

`FRAME_UNMEASURED` is **OK** only when the bars were fitted from the photos with nothing refused; with a refused bar it is
NOT_CHECKED (`frameLayer: 'BARS_REFUSED'`); when the drafted frame stays it is NOT_CHECKED with the reason. The vendor reads
the existing closed reasons only: `ONE_VIEW` → `FRAME_LAYER_FAILED`, `BARS_REFUSED` → `NOT_MEASURED` (no new reason, no
API shape change; the two held-back sentences of "Flag" are the only new vendor text). When the drafted frame stays for
`ONE_VIEW` in a first round, the frame answer's questions are asked on that version (the task tells the model to keep a
bar it saw once and ask about it). The record (`photo_model_versions.frame`) carries `source: 'PHOTOS'`, each photo's fit (slot, side, θ, φ,
s, how it was fitted) and each bar's photos and largest error; `feet` 0 and no scan fields.

Any refused bar, loose end, count that differs or bar through a part sends the first answer back once (`frameFix`, the same
evidence, the answer and the program's lines, including each disagreeing bar's error per photo).

### Fallbacks

- **First round:** fewer than two frame-view photos in the call, or a final answer with a `ONE_VIEW` bar or no usable view:
  the drafted frame stays, `FRAME_UNMEASURED` NOT_CHECKED `ONE_VIEW`. Call failed, refused, unusable, the cap, a budget, a map
  of no use (there is no map now), retries used, a framed draft that does not build: part 8's fallbacks and reasons, unchanged.
- **FRAME round:** the same cases fail the round as part 8 does (`DRAFT_UNUSABLE` for an answer that cannot give a frame,
  the call's own code for a failed call; given back when nothing was started).
- A later round that keeps a photo-fitted frame exactly as it was inherits its record (`inheritedFrameRecord`, ends checked
  again); a scan-measured record is never inherited (rule 32(f)).

### Cost per round (Opus 5.5, `AI_PRICES`: 4 / 20 / 5 / 0.20 USD per M input / output / cache write / cache read)

The call carries the system prompt (about 8 000 tokens), the set's photos at 1280 px (about 1 650 tokens each, 4 to 6
photos), the task (2 000 to 4 000) and, in a FRAME round, at most two marked-point images: 16 000 to 22 000 tokens. A first
round's frame call follows its draft call, so system and photos are a cache read (0.2 USD/M); otherwise a cache write
(about 0.10 USD). Output: part 4 measured 17 000 to 20 000 tokens at effort high for the landmark answer; a traced answer
is of the same order (more numbers, no landmark names), 0.34 to 0.40 USD. **Estimate: 0.40 to 0.60 USD a frame call, 0.80
to 1.20 USD a round with its fix**; worst case per call as part 8 (80 000 × 5 + 32 000 × 20 = 1.04 USD), per FRAME round
4 starts = 4.16 USD, under the product's cap. The 2–3 USD trial is two to three rounds.

### Not verified until the trial

Whether `PHOTO_FRAME_SCHEMA` goes through the product client as a structured output (the trial script calls the SDK
directly, as the judge's instrument does); how close the model's image coordinates are (the tolerance); the call's time
and tokens; whether three views fit a cantilever sled.

### As built (2026-11-16)

Code: `apps/api/src/photo-model/frame-photos.ts` (new, pure), `prompts.ts` (`PHOTO_FRAME_SCHEMA`, `photoFrameTask`,
`photoFrameFixTask`), `frame.ts` (four refused codes), `frame-layer.ts` (`ONE_VIEW`, the PHOTOS record in `withFrameRows`),
`photo-model.runner.ts` (the flag at PREPARE, BUILD, FRAME and the version's record), `runner-rules.ts`
(`photoModelPromptVersion`), `photo-model.service.ts`, `env.schema.ts`, `app-config.service.ts`, `vendor-projection.ts`
and its web mirror (`photoModelAdmin.ts`). Tests: `frame-photos.spec.ts` (hand-computed observations: a good two-view
answer, one view, contradictory views, a count that differs), `photo-model.runner.frame.spec.ts` (flag on and off), the
part 8 block of `test/photo-model-runner.db-check.ts` re-enabled for the photo source (flag on; one flag-off case kept).
Trial: `apps/api/test/live/photo-frame.live.ts`.

### Part 8b — first paid trial (2026-11-16, owner-approved 2 to 3 USD)

Case: the owner's Corta chair (real shop photos from `capture-spike-data/owner-corta-sandalye/prepared`: 00 FRONT,
04 DIAGONAL_LEFT, 01 SIDE, 02 BACK, 08 CLOSEUP; 820 x 700 x 800 mm, 4 legs; draft from `_spike/corta-frame-6`).
Spent 1.449 USD of the approval.

| run | effort | calls | stop | output (thinking) | usd | result |
| --- | --- | --- | --- | --- | --- | --- |
| frame-1 | high | frame | `max_tokens` | 32 000 (32 000) | 0.779 | no answer: the whole budget went to thinking, `NO_BARS` |
| frame-2-medium | medium | frame + frameFix | `end_turn` | 11 390 (9 911) + 13 814 (12 201) | 0.670 | all four bars refused `VIEWS_DISAGREE` (36 to 140 mm) |

Fitted cameras: FRONT pitch 36.6 degrees, SIDE 0, DIAGONAL_LEFT yaw -75 pitch 18.3: the shop photos are taken by hand
from above and close, so the level orthographic camera per photo does not hold and the corners do not meet. The checks
did what rule 19 asks (nothing was invented; the drafted frame stands), but the layer is not useful on real photos yet.

Findings: (1) at effort high the 32 000-token limit is used up by thinking: the product runner's frame-from-photos call
must not run at high effort with that limit (medium finished in 129 s and 157 s); (2) the camera fit needs pitch and
perspective (or the camera angle asked from the model per photo) before another paid trial. Flag stays off. The trial
script now takes `PHOTO_FRAME_EFFORT` (default high; medium since pm-6, below).

### Part 8b — the camera fit after the first paid trial (pm-6, 2026-11-16)

Both findings of the trial are acted on; nothing here was paid for (offline fit of the stored answers, synthetic tests).

**Effort.** The runner's frame calls (`frame`, `frameFix`) go at `PHOTO_FRAME_EFFORT = 'medium'` (a constant next to the
frame call in `photo-model.runner.ts`, passed as the call's `effort`); every other task stays at high. The trial script defaults to medium
too, and the effort is now part of a stored answer's input hash (an answer of another effort is never reused).

**What the model is asked (prompt version `pm-6`).** `PHOTO_FRAME_SCHEMA`'s `views[]` gains a required `corners` list:
the measured box's corners as the photo shows them, each `{name, x, y}` with the name one of `leftBackFloor`,
`rightBackFloor`, `leftFrontFloor`, `rightFrontFloor`, `leftBackTop`, `rightBackTop`, `leftFrontTop`, `rightFrontTop` (left
x = 0 as one faces the front, back z = 0, floor y = 0) and x, y 0..1000 as the traces; a corner outside the photo is left out,
one the product hides or one in the air beside it is placed where it would appear. A list, not an object of nullable points:
structured outputs allow at most 16 union-typed (`anyOf`) parameters in a request's schemas and each costs compilation
("Schema is too complex for compilation" is a 400, which in the product pauses claims); the pm-6 schema keeps pm-5's 4
unions. The parser takes the first of each name and drops unknown names and points beyond −500..1500.
The task tells the model the photos are hand-held, from above and close, and to place the floor corners first. The fix task
restates the 0..1000 convention, never pixels (the trial's `frameFix` answer was written in pixels: y up to 1155), and says an
unfitted photo usually has a misnamed corner. The draft, repair and revise texts are unchanged. A run enrolled with `pm-5`
makes no further frame call (the runner's gate is the current version, so it acts as with the flag off); a `pm-5` answer
already stored (`work.frame`, the trial's files) still assembles, its cameras from the outline (below).

**The camera: pinhole, one per photo, from the box alone.** Yaw θ (θ > 0 towards the right face), pitch φ (looking down),
roll ρ, the camera's centre (mm) and its focal length F in image units (the photo's height = 1; principal point at the
photo's centre). Right r = (cos θ, 0, −sin θ), up u = (−sin θ sin φ, cos φ, −cos θ sin φ), forward
f = (−sin θ cos φ, −sin φ, −cos θ cos φ), r and u turned by ρ; P lands at X = aspect/2 + F·r·d / f·d, Y = 1/2 − F·u·d / f·d
with d = P − centre.

- *Lens.* A 35 mm-equivalent focal length is defined on the 43.27 mm diagonal: F = f_mm · √(aspect² + 1) / 43.27. A phone's
  main camera, 26 mm, is 79.5° across the diagonal and 67.3° across the long edge of a 4:3 photo (69° across the
  diagonal would be a 31.5 mm lens, inside the search below), F = 0.75 of the long edge on a 3:4 portrait (960 px on 1280). With six corners
  or more the lens is searched over 22, 24, 26, 28, 30, 33, 36, 40 mm (40 covers a 69° diagonal, 31.5 mm, and crops); with
  four or five it is fixed at 26 mm. Near-ties go to 26 mm (score × (1 + 0.05 |ln(f/26)|)).
- *Fit.* Levenberg–Marquardt on the corners' reprojection over yaw, pitch, roll and the centre, from a fixed grid of starts
  (yaw by slot: FRONT 0, ±25; a diagonal 45, 25, 65 on its slot's side; SIDE ±90, ±65; pitch 5, 25, 45°); deterministic,
  no random sampling. Four corners at least, else the outline fallback.
- *A photo is not fitted* (it goes to `unfit` with its reason in the fix's lines) when its corners miss one camera by more than
  `photoCornerRmsMaxMm` = 2 × the tolerance on average (mm at each corner's depth; uncalibrated), or the camera is not its
  slot's (FRONT |θ| ≤ 40°, a diagonal 10..80° on its slot's side, SIDE 50..130° either way), or pitch is outside −20..75° or
  roll over 25°. The answer's `side` is no longer used for a corner-fitted camera: the corners' names fix the side, and a
  `side` that contradicts the fitted yaw is told to the fix as a line.
- *Outline fallback (a pm-5 answer, or fewer than four corners).* The outline is taken as the box's projection (the extent of
  its eight projected corners), lens 26 mm, roll 0. FRONT and SIDE take their yaw from slot and side, so the four sides fix
  pitch and position; a diagonal's yaw is free with a light pull to ±45° (four numbers cannot fix five). An outline missing the
  box's projection by more than 20/1000 on average leaves the photo unfitted. Weak by construction: a round or open product's
  silhouette is not its box's. The diagonal is no longer fitted from the bars FRONT and SIDE place (that fit used the corners
  it then checked); `fit` is `CORNERS` or `OUTLINE`.

**Triangulation.** Each corner seen in two or more fitted photos: the point nearest their rays (least squares on
Σ(I − ddᵀ)(P − O) = 0), refined on the reprojection error at the point's depth; a photo's error in mm is its image distance ×
depth / F. Rays within 2° of each other (photos from one direction) do not fix a point: `ONE_VIEW` with that reason. A point
behind a camera where the others put it is `VIEWS_DISAGREE`. The checks, codes and tolerance (`max(30 mm, 3 %)`) are
unchanged: `ONE_VIEW`, `VIEWS_DISAGREE`, `OUTSIDE_BOX`, `TRACE_INVALID` (a point outside 0..1000 now says "not in pixels"),
the count, the ends. The record's `photos.cameras[]` now holds slot, side, yaw, pitch, roll, `focalMm`, `distanceMm` (from the
box's centre), `cornerRmsMm` and `fit`.

**Offline re-fit of the trial's stored answers** (the dry run, `PHOTO_FRAME_DRY=1`, prints it; nothing is written):

| answer | cameras | bars |
| --- | --- | --- |
| `frame-2-medium/answer-frame.json` (pm-5: outlines only) | FRONT not fitted (its outline misses the box's projection by 43/1000: the chair's tilted hoop is not its box, and the photo is not straight on); DIAGONAL_LEFT yaw −71°, pitch 0°; SIDE yaw +90°, pitch 14° | all four `ONE_VIEW` (each corner in one fitted photo). Diagnostic with every outline camera taken: all `VIEWS_DISAGREE` at 53 to 95 mm (back_spine_leg 64, front_leg 53, side_leg 59, low_rail 95; tolerance 30), against 36 to 140 mm with the orthographic cameras |
| `frame-2-medium/answer-fix.json` (pm-5, written in pixels) | FRONT and DIAGONAL not fitted (outline bottoms 1155 and 1088, out of range) | all three `TRACE_INVALID` (points up to y 1148) |

So the outline-only route stays unusable on these photos (the diagonal's 0° pitch is plainly wrong: the photo looks down at
about 35°); only a pm-6 answer with box corners can test the pinhole fit on real photos, which is the next paid trial.

**Synthetic tests** (`frame-photos.spec.ts`, observations from an independent look-at projection rounded to whole numbers;
`frame-fixtures.ts` now builds the table's traces and corners the same way):

- Table, three photos at 2.7 to 3.0 m, pitch 23 to 28°, one with a 28.6 mm lens and 2° roll: yaw, pitch within 1.5°, roll
  within 1°, lens 28 or 30 mm, legs within 6 mm, largest error under 10 mm (tolerance 54); a pm-5 form of it (no corners)
  still assembles from FRONT and SIDE outlines within 30 mm.
- Chair box 820 × 700 × 800, 3:4 portrait photos at 1.4 to 1.8 m, pitch 23 to 38°, lenses 23.4 / 28.6 / 26 mm, roll up to 3°:
  angles within 0.1°, a bent leg and a rail within 1 mm (largest error 1.4 mm; tolerance 30). At 1 m: within 12 mm. With every
  box corner off by up to 12/1000 (by eye): angles within 2.5°, bar corners within 11 mm on each axis, largest error 8.7 mm.
- Refused as before: a front photo filed as SIDE is not fitted (its corners put it at 1°) and a bar seen there and in one
  other photo is `ONE_VIEW`; a trace filed under the wrong photo, or a trace of another bar, is `VIEWS_DISAGREE`; corners named
  left for right make the photo unfit (127 mm RMS), never a quiet camera on the wrong side; a side photo whose `side` is
  named wrong (as the trial's fix did) keeps its corner-fitted camera and the contradiction is told to the fix.

Not verified until the next paid trial: how well the model places the virtual box corners on real photos (the synthetic
±12/1000 is a guess), and whether medium effort keeps the answer within 32 000 tokens with the corners added (about 8 × 3
more numbers a photo). A new `PHOTO_FRAME_RUN` name is needed (the prompt version and effort are in the input hash).

### Part 8b — second paid trial, pm-6 (2026-11-16)

| run | effort | calls | stop | output (thinking) | usd | result |
| --- | --- | --- | --- | --- | --- | --- |
| frame-3-pm6 | medium | frame + frameFix | `end_turn`, `max_tokens` | 15 082 (13 095) + 32 000 (32 000) | 1.115 | no camera fitted: every bar `ONE_VIEW` |

The model's box corners did not fit one camera on any photo (118, 86 and 103 mm off on average; limit 60 mm). The
Corta chair is an oval hoop on legs: its bounding box has no visible corners, so the model guesses eight imaginary
points and the pinhole fit has nothing real to hold on to. The frame fix call at medium again used all 32 000 tokens.
Total spent on 8b trials: 2.564 USD of the 3 USD approval; trials stopped. Conclusion: box corners are the wrong
correspondences for round or open products; a next design would use points that exist in the photos (each leg's floor
contact, the hoop's lowest and highest points, joints) and the fix call needs a smaller task or a higher limit. The flag
stays off; FRAME corrections of runs at pm-6 without the flag run as PARTS, as today.

### Part 8b — landmarks (pm-7, 2026-11-16, plan rule 36)

Owner, OC-00 rule 36: redesign the fit on points that are really visible in the photos; a new paid trial of 2 to 3 USD is
approved for it. Nothing here was paid for (synthetic tests, the free dry run). The flag stays off until a trial applies a
frame that passes the checks. Steps 5 and 6 of "How code fits the bars" (snapping, part 8's language) and the checks table
stand; steps 1 to 4 are replaced for a pm-7 answer by what follows. Code: `frame-landmarks.ts` (new, pure: the solve),
`frame-camera.ts` (the camera, least squares and triangulation, moved unchanged out of `frame-photos.ts` so both fits share
them), `frame-photos.ts` (the answer, the dispatch, the bars, `mergePhotoFrameFix`), `prompts.ts`, `runner-rules.ts`
(`pm-7`), `photo-model.runner.ts` (the fix merged), `test/live/photo-frame.live.ts`.

**What the model is asked (`PHOTO_FRAME_SCHEMA`, pm-7).** No box corners, outline or side. `points[]`: the frame's points,
each named once: `name`, `kind` (`FOOT` where a piece stands on the floor, `JOINT` where bars meet or a bar meets a part or
ring, `POINT` another fixed, sharp point: a bar's free end, a part's corner, a hoop's top or front *in the middle*, on the
mirror plane), `twin` (its mirror twin about x = W/2, its own name on the plane, `""` for none), `touches[]` (the box faces
it lies on because it is the product's outermost there: `top`, `left`, `right`, `front`, `back`), `leftRight` /
`frontBack` (rough place, used only to start the solve) and `what`. `views[]`: `{photo, marks[{point, x, y}]}`, every point
the photo shows clearly, 0..1000 as before. `bars[]` gain `from` / `to`: the point each end is at (or `""`); traces are as
pm-6 (from end, bends, to end), at least two photos a bar. The task forbids imagined points and a curve's outermost point as
one photo shows it (it moves with the camera). Unions: 4, as pm-6 (the limit is 16): lists of named items and enums only.

**The solve (a small bundle adjustment, `solveLandmarkFrame`).** Unknowns: per photo yaw, pitch, roll, position and ln(f/26
mm); per point its free coordinates. Fixed by parametrisation: a FOOT has y = 0; `top` y = H, `left` x = 0, `right` x = W,
`back` z = 0, `front` z = D; its own twin x = W/2 (contradictions, e.g. a foot at the top, refuse the point
`TRACE_INVALID`). Residuals: each mark's image error in mm at its depth, under a Cauchy loss of scale 2 × tolerance (a mark
under a wrong name pulls the cameras far less, so the check blames the point, not a photo); twins as mirror images (weight
1, mm); the lens pulled to 26 mm (0.1 m per unit of ln f, a penalty outside 18..60 mm). The marks must fix the frame's size
(a point at the top, or points on two opposite faces), its place across (twins, a point on the mirror plane or a side face),
its depth (a point on the front or back face) and its turn (twins, or two points on side faces); anything left free and
nothing is solved, the fix told what to mark (rule 19: a frame centred by a guess would read as measured). Start: each photo's camera resected (slot grid of yaw and pitch starts, 26 mm) on the points of known height
(feet, top) at their rough places, then every point triangulated from those cameras; the solve runs from that start and
from the rough places, the cheaper wins. Deterministic; about 15 ms for the chair.

**Checks and limits (all uncalibrated, first values).** A photo needs four marks of points that another fitted photo marks
too, at least one foot and one point off the floor (`LANDMARK_MARKS_MIN`); a point needs two fitted photos (`ONE_VIEW`).
This is looser than "three feet and one point off the floor a photo" on purpose: the photos are solved together, so a
joint placed by the other photos holds a camera as well as a foot does (the chair's side photo shows two or three feet).
Observations minus unknowns at least 2 a photo (`LANDMARK_REDUNDANCY_PER_PHOTO`; the chair has 14, the table more), else
nothing is solved. Then, one at a time and solving again after each: a camera outside its slot (FRONT |yaw| ≤ 40°, ...,
pitch −20..75°, roll ≤ 25°) leaves its photo unfit; a photo whose marks miss its camera by more than the tolerance RMS
(`landmarkPhotoRmsMaxMm`), also without its worst mark, leaves the photo unfit; a point more than the tolerance from its
mark in any photo is refused `VIEWS_DISAGREE`. A point placed more than the tolerance outside the box is `OUTSIDE_BOX`. Twins
that end more than the tolerance from mirror images, and named feet that differ from the stated legs, are told to the fix.
Per photo the record keeps its RMS (`cornerRmsMm`, `fit: 'LANDMARKS'`), and `photos.landmarks[]` (each point, its photos,
place, largest error, refusal), `redundancy` and `anchors`.

**The bars.** An end at a point is that point's solved place (a foot exactly on the floor); its traced end must lie within the
tolerance of the point in every fitted photo, else `VIEWS_DISAGREE`; an end at a refused point carries that point's code.
Bends, and ends at no point, are triangulated from the solved cameras as before: the cameras are never fitted to the bars they
check (rule 19), and every bar must be traced in two fitted photos (`ONE_VIEW`).

**The frame fix: a smaller task, the same limit.** The fix answers with what it changes only: points given again replace the
point and all its marks, other marks replace or add by (photo, point), bars replace by id in place or are added, a non-empty
topology or question list replaces, `uncertain` is joined (`mergePhotoFrameFix`; a whole answer merges to itself). The runner
builds and keeps the merged answer (FINAL), so a later claim rebuilds it without merging again. Chosen over a higher limit:
the pm-6 fix spent its 32 000 tokens rewriting the whole frame; a patch of a few bars and marks is a short answer, and the
task now names exactly what to correct. Raising the fix to 64 000 tokens would add 0.64 USD to its worst case (from 0.81 to
1.45 USD in the dry run's terms) with no sign it would end. Effort stays medium, the limit 32 000.

**Prompt versions.** `pm-7` while the flag is on; a run enrolled with `pm-5` or `pm-6` makes no more frame calls (the gate is
the current version; tested). A stored pm-5 or pm-6 answer still assembles through its own fit (outline, box corners); a
pm-5/pm-6 fix read in the dry run is merged over its first answer, as the runner would.

**Offline numbers** (`frame-landmarks.spec.ts`; the round open chair of `landmark-fixtures.ts`: an oval hoop 820 mm across
tilted back 50°, its top in the middle at (410, 800, 0), four legs, a rail a side; 3:4 portrait photos FRONT, DIAGONAL_LEFT,
SIDE pitched 23 to 38°, lenses 23.4 / 28.6 / 26 mm, roll up to 3°; 8 or 9 marks a photo, each point in two or three photos;
errors a fixed pattern up to the stated size on every mark and trace; tolerance 30 mm):

| distance | marks off by | photos refused | camera angles | points (largest) | bars (largest miss) | largest error |
| --- | --- | --- | --- | --- | --- | --- |
| 1.0 / 1.6 / 2.0 m | 0 | none | ≤ 0.6° | ≤ 4 mm | ≤ 4 mm | 3.2 mm |
| 1.0 m | 12/1000 | none | ≤ 2.3° | 22 mm | 22 mm | 18 mm |
| 1.6 m | 12/1000 | none | ≤ 2.3° | 28 mm | 21 mm | 28 mm |
| 2.0 m | 10/1000 | none | ≤ 1.7° | 28 mm | 22 mm | 30 mm |
| 2.0 m | 12/1000 | two points `VIEWS_DISAGREE` (31+ mm), then too few marks: nothing solved | — | — | — | — |

**Not met: 2 m with 12/1000.** A mark off by 12/1000 at 2 m is about 32 mm on the product, more than the 30 mm tolerance, so
the solve refuses rather than places; no limit was widened for it. Measured once with the tolerance at 40 mm (not kept): every
point placed, bars within 27 mm of the drawing, one joint that no bar uses 34 mm off, largest error 36 mm. So the 30 mm
tolerance is tighter than marks by eye allow at 2 m; whether the limits follow the marking precision at depth is the owner's
decision after the trial. Also tested: feet far from their rough places (found within 5 mm); a 40 mm zoomed photo
among 26 mm ones (bars within 12 mm; the lens itself is not recovered, the distance makes up for it); the table from its
feet, leg tops and top corners (built, four floor contacts, nothing sent back; through the runner too); front feet named left
for right in one photo (refused, no bar off the drawing); one name on two points (that point `VIEWS_DISAGREE` by hundreds of mm,
its bar too, the rest solved: without the robust loss the same case turned the front camera over and refused the wrong photo); a photo with three marks (unfit, its bar `ONE_VIEW`); no size anchor (nothing solved, told); a mark
outside 0..1000 (`TRACE_INVALID`, "not in pixels"); a trace end far from its point (`VIEWS_DISAGREE`); nothing on the front
or back face (nothing solved, told; the assembly keeps the drafted frame `ONE_VIEW`); marks without points (told). **A hoop's top marked
as the highest point each photo shows** (a silhouette point) is about 110 mm along the hoop in the diagonal photo: refused,
and with it the only point at the top, so nothing is solved. The task asks for the top in the middle; whether the model
marks it there is what the trial shows.

**The stored pm-6 answer** (`frame-3-pm6/answer-frame.json`) cannot be re-fitted this way: it names no points and has no
marks, only box corners; the closest real points in it, its bars' floor ends, are 2, 1 and 2 per photo (photos 0, 1, 2), of
mirrored bars whose twins were never traced, under the four marks a photo needs. The dry run re-fits it with its own pm-6 fit
(no camera, as in the trial).

**Dry run** (`PHOTO_FRAME_DRY=1`, the Corta case, prompt pm-7, effort medium, 32 000 tokens): task 9 489 characters, fix
about 23 300 (with a 12 000-character first answer); reserve 0.782 USD for the frame call, 0.805 USD for the fix, 1.587 USD a
round at worst. Expected: 0.40 to 0.60 USD a call as before (a pm-7 answer is of the size of a pm-6 one: about ten points
marked in three photos instead of eight corners in each).

**Not verified until the paid trial:** whether the model names real points and marks them within about 12/1000 on hand-held
shop photos, whether it marks a hoop's top in the middle (not its silhouette) and its feet as touching the faces they do,
whether the fix answers with a patch within 32 000 tokens at medium, and the limits above. `test/photo-model-runner.db-check.ts`
expects `pm-7` now (not run here: it needs the database).

### Part 8b — the pm-7 paid trial and pm-8 (2026-11-16)

Trial `frame-4-pm7` (the coordinator's run, 0.609 USD, both calls `end_turn` at medium; the fix answered with 7 216 output
tokens, so the patch form ended well within its limit): no camera solved. Offline re-fit at the 30 mm tolerance (nothing widened):

- The frame answer's marks on the 960 × 1280 portrait photos reach y = 1150 (photo 0) and 1080 (photo 1): y was written in
  the width's units. Three points (`foot_fl`, `foot_fr`, `knee_fr`) are refused `TRACE_INVALID`, no photo keeps a foot, nothing
  is solved. Read per axis (y × 0.75, a dry-run diagnostic): photo 1 solves to a camera outside its slot (−16° round, pitch 62°,
  roll −41°) and is dropped; photos 0 and 2 then share too few points (16 numbers for 19 unknowns): nothing solved.
- The fix answer (per axis already) merged over the first: its marks are used (the merge did replace them: the fix gave every
  point again, so each point's marks were the fix's only; the trial printed the first answer's outcome because the script keeps
  the first assembly when the fix is not buildable). Photo 1 again solves outside its slot (−149°, pitch 81°, roll 98°): its
  marks name right-side points (`hip_br`) in the left diagonal; photos 0 and 2 alone have 28 numbers for 27 unknowns: nothing
  solved. No camera, point or bar error exists to report.
- Found and fixed: the turn about the vertical counted two points on the mirror plane (a hoop's top and front in the middle)
  as fixing nothing; they fix it (the fix answer's "nothing fixes the turn" line).

**pm-8** (the task text changes, so the version moves; a run enrolled with `pm-7` makes no more frame calls): the task lists
each frame-view photo with its size in pixels as sent and the rule per axis with a worked example ("960 × 1280 pixels
(portrait, taller than wide): x = 1000 × pixels from the left / 960, y = 1000 × pixels from the top / 1280; a point 640 pixels
down is y = 500"); the schema's coordinate text says each axis is measured on its own side. A photo whose marks pass 1000 on its
longer side within that side's ratio is told so plainly ("photo 0's marks reach y = 1150: y runs from 0 to 1000 over the photo's
height, not in the units of its width"). The fix: a photo listed in its `views` replaces all that photo's marks (a photo in the
wrong units is rewritten whole); a point listed again still replaces all its marks. Tests: the task's per-photo units, a
portrait chair answer with every y in the width's units (told, no bar off the drawing; read per axis it solves), the merge.
