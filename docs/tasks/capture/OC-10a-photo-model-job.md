# OC-10a — The photo model as a job, and corrections from the vendor

Status: spec rev 1 (2026-11-14), not reviewed by an architect yet, nothing built. First slice of OC-10 (`OC-00-plan.md`
§10) with the part of OC-11 the spike has proven (a poor scan as a measurement, the frame layer). Depends on OC-04
(built), OC-05 (built), OC-08a consent (built), OC-02 (Blender where the worker runs; without it nothing here can
render). The spike it productises: `OC-01-results.md`, `OC-01c-layered-build.md`, commits `f3067f73` to `06ad6302`.

## Goal (owner, 2026-11-14)

1. **Wiring.** A product with photos, a stated size and optionally a (possibly poor) scan gets its model without a
   hand-started step: prepare photos → scan-measure (if a scan exists) → draft by Claude → build → frame layer (thin
   metal frame) → code checks → renders → a candidate model on the product. Off by default; capture sub-budget; a spend
   cap per product. Measured in the spike: about 1 to 2 USD for a first model, 0.5 to 1 USD per correction round.
2. **Corrections from the vendor.** What the owner did by hand becomes a feature: look at renders beside the photos,
   mark a region, write one sentence, optionally state a count; one correction round restricted to that layer; the new
   model beside the old; accept. When a code check or Claude's own `uncertain` list does not know, the system asks,
   with closed questions where possible.

## Rules carried in

- Rule 1: Claude API + worker only, no generative image-to-3D service.
- Rule 11: an AI judgement never rejects. Rule 12: vendors see advice and a three-step band, never a score.
- Rule 19: no invented detail; every layer has an automatic check that is independent of the model that built it; a
  failed check goes back or to review, never ships silently.
- Vendor photos are consented evidence: `OBJECT_CAPTURE` through the M9 grant only (`OC-08-capture-ai.md` part 4).
- **Finding of 2026-11-14 (recorded here, in no other doc yet): the referee disagreed with the owner.** On the string
  chair the owner-approved v7 scored 72 while the owner-rejected v5 and v6 scored 80 (same-model referee). With
  `OC-01-results.md` ("The referee scores do not show the gain a person sees"; the range of one call is up to 7 points,
  `OC-08-results.md`), the decision is: **no referee or self-review score gates, ranks or picks a version.** Code
  checks and the vendor's acceptance do. The numbers behind this finding are from the owner's session, not from a file
  in the repo (see "Not verified").

## What the code gives us today (verified 2026-11-14)

Spike, run by hand:

- `apps/api/test/live/capture/spike.live.ts` is a vitest file with five modes chosen by env (`:132-143`): `build`
  (`runCell :434`: blueprint, build, review rounds, referee), `revise` (`runRevise :872`: owner points → revised draft →
  one review), `frame` (`runFrame :1013`), `rescore`, `experiment`. It calls the Anthropic SDK directly (`:1180`,
  timeout 15 min, no retries), keeps its own ledger file, and spawns the worker CLI as a child without the key
  (`worker() :197`).
- `runCell` picks its `best` round by the model's own review score (`:514`) and stops on that score (`:507-508`).
- Feedback file: `{"points":[{"tr","en"}]}`, 1 to 12 points (`prompts.ts:336`), plus `counts.hubRingBars`
  (`frame.ts:674-690`: `statedCountsOf`, `countProblems`). That is the only stated count that exists.
- `frame.ts` is pure and imports only `@keyif/scene-engine/blueprint` (`:10`): `scanLandmarks :191`, `hoopLandmarks
  :141`, `hubLandmarks :129`, `resolvePoint :270`, `barsToCylinders :366`, `checkConnections :526` (every bar end must
  touch floor, hub, hoop or a bar within 10 mm), `replaceFrame :605` (only frame parts change), `landmarkMapSvg :629`.
  It is unit-tested from `apps/api/src/ai/capture-spike-frame.spec.ts`, which imports from `test/live`.
- The frame prompts are written for one product: "this chair", hoop, hub, cords (`prompts.ts:477-493, 504, 508`);
  `runFrame` throws when the draft has no ring (`spike.live.ts:1036`) or the product has no scan (`:1023`).
- Layer facts: `experiment.ts:150` `DRAFT_FIELD_LAYERS` and `:265` `draftDiff` name every draft field's layer
  (structure, detail, materials). The layer merge of OC-01c §C was not built.
- A draft carries `uncertain`: at most 5 free strings, described to the model as "A short question to the vendor"
  (`packages/scene-engine/src/blueprint/draft.ts:244`, `contracts.ts:45, 359`). `FRAME_SCHEMA` has its own `uncertain`
  (`prompts.ts:436`).
- Worker side, `apps/worker/src/photo-model/` (CLI only, "never imported by the worker", `cli.ts:1-2`):
  `buildPhotoModel` (`build.ts:81`) reads the photos (colour samples, front photo, swatch tiles, wrapped never
  mirrored `:170-174`), normalises and validates with the worker's `../glb.js` (`:185-192`), and renders through
  `renderViewsAndCloseups` (`render.ts:34`), which uses `runBlenderLocal` (a local binary only, `render.ts:5`), not the
  production `blenderWorkspace` (`convert.ts:208`, whose outputs are a fixed whitelist). `measureScan`
  (`scan-measure.ts:298`) takes triangles and the declared size. `looks.ts` composes photo crop beside render close-up;
  looks are hand-written `looks.json` per product (`looks.ts:33-45`).
- Code checks that exist: bar ends (`checkConnections`), `hubRingBars`, builder issues `COPLANAR_OVERLAP`,
  `NOT_ON_FLOOR`, `OFF_CENTRE`, `BOUNDS_UNDERFILLED`, `PART_DROPPED`, `PART_CLAMPED`
  (`packages/scene-engine/src/blueprint/build.ts:149-372`), the worker's `validateGlb`, swatch outcomes
  (`build.ts:44`). **Not existing:** a general part-intersection check, a support check ("the cushion floats" was fixed
  by `restsOn`, commit `5cafebb6`, not by a check), a scan-size verdict, a texture direction or scale check.

Product:

- There is no scan model: a scan is `Asset3D` with `tier = TIER3_VENDOR_SCAN` (`schema.prisma:1193`, tiers `:1167`,
  statuses `:1182`). A product's model is the asset with `isCurrent`. Size is `Product.width/depth/height` in metres
  (`:812-817`).
- Upload → `process-asset` job → worker → `ADMIN_REVIEW` → admin approve → `setCurrent`
  (`vendor-assets.controller.ts:146, 305`; `pipeline.ts:89`; `admin-assets.controller.ts:136`;
  `object-promotion.ts:17`). Repair children and the judge are both gated on `TIER3_VENDOR_SCAN`
  (`pipeline.ts:271, 331`; `judge-store.ts:137`).
- Jobs: one queue `asset-pipeline`, union `AssetJob` (`packages/jobs/src/index.ts:6, 49`). The API never hears a job
  finish; the worker writes rows with `pg` (`apps/worker/src/db.ts`). The worker has no AI key and no evidence bucket.
- Evidence: `capture_evidence` rows need a root scan asset; 1 to 12 JPEG at most 1280 px (`evidence-frames.ts:122-131`);
  `forAsset`, `readFrames` (`capture-evidence.service.ts:279, 290`). A set without a scan was left to OC-10
  (`OC-05-capture-evidence.md` "Out of scope"). No endpoint returns a frame.
- `AiClient`: features `capture-build` and `capture-review` exist and have no caller; 24 000 output tokens each
  (`ai.types.ts:19-20`), effort up to `high`, schema optional (`ai.client.ts:96-101`), 20 images, 48 blocks, 12 MiB,
  80 000 prompt tokens, `timeoutMs` at most the lease TTL minus 5 s (`:246`; TTL default 120 s, max 900,
  `env.schema.ts:144`), lease subject `vendor:<id>` unless `leaseScope: 'judge'` (`:275`). Budgets:
  `AI_CAPTURE_MONTHLY_BUDGET_USD` default 0, `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` default 5 (`env.schema.ts:141,
  143`). The spike used a 15-minute timeout and 32 000 tokens for the review after a revision (`spike.live.ts:157`).
- Runner template: `CaptureJudgeRunner` (`capture-judge.runner.ts:44`): timer, `runOnce` in tests, claim with
  `SKIP LOCKED`, lease token, look-ahead `captureCeilings`, failure table.
- Web: `VendorModelPage` ("3D model lifecycle", `router.tsx:308`), hooks in `vendor/products.api.ts:337-360` (own
  `api` client, polling 2.5 s). No web code reads `aiReview` or evidence. Mobile: `ScanScreen.tsx:34` takes `productId`;
  no photo capture exists (OC-06 is a spec).

## Design

### D1. A polled runner in the API drives; the worker only measures a scan and renders

`PhotoModelRunner` in a new `apps/api/src/photo-model/`, built like `CaptureJudgeRunner`. It owns the state of a run in
the database and does one step per claim. Reason: Claude is called only from the API, the API hears no job finish, and
Valkey has no persistence (`OC-08-capture-ai.md` "No queue").

| Step | Where | What |
| --- | --- | --- |
| `PREPARE` | API | read the photo set (`readFrames`), check views and size, downscale copies for the calls |
| `SCAN_MEASURE` | worker job | only when the product has a scan with a stored GLB: `measureScan` → `scanMeasure` JSON on the run |
| `DRAFT` | API, `capture-build` | `blueprintTask`; the scan's size and feet are given as facts when measured |
| `BUILD` | API, no call | `buildPhotoModel` without render and validation; one `repairTask` call when it does not build |
| `RENDER` | worker job | normalise, `validateGlb`, six views and close-ups in Blender, manifest written to the version row |
| `FRAME` | API, `capture-build` | only under D4's condition: landmarks, `frameTask`, `barsToCylinders`, `checkConnections`, one `frameFixTask`; then `BUILD` and `RENDER` again |
| `CHECK` | API, no call | D5's checks on the built version; a failure with a fix task goes back once, otherwise becomes a question or a flag |
| `REVIEW` | API, `capture-review` | one review with the renders; a revision is built once more and checked. Its score is not stored for anyone to rank by |
| `READY` | — | the version is shown to the vendor, with its flags and questions |

Two new job types on the existing queue: `photo-model-scan { runId, assetId, glbObjectKey, declared }` and
`photo-model-render { runId, versionId, glbKey, declared, closeups }`. The worker writes its result to the run or
version row with a status the runner polls, as it does for assets. A step that waits for the worker holds no lease.

**Where the build runs: in the API (option A, recommended).** `buildPhotoModel` needs the photos (colour samples,
front photo, swatches). The worker must not read evidence (OC-05: it parses hostile files). So the build's pure part
moves into a package the API imports, and the worker gets only what a render needs: our own GLB.

| | A: build in the API | B: copy photos to a worker-readable prefix per run |
| --- | --- | --- |
| Gives up | API CPU for sharp and gltf-transform (build measured in tens of ms plus texture work; serialised through the existing decode mutex); one package move | the OC-05 boundary: a worker that parses vendor files can read vendor photos |
| Keeps | worker never sees photos or the key | the spike's CLI shape, less moving |

The photo crop beside render ("look") is then also composed in the API, from the render read through
`getReviewObject`.

### D2. Photos: a product photo set is evidence without a scan

`capture_evidence` gains `purpose` (`SCAN_FRAMES`, `PRODUCT_PHOTOS`); `assetId` may be null only for
`PRODUCT_PHOTOS`; one live `PRODUCT_PHOTOS` set per product. Same consent check, bucket, sweep and `readFrames`.
Reason: one write path and one retention rule for consented photos, as OC-08a did for consent. A second table would
copy the purge, lease and consent code.

- Upload: `POST vendor/products/:productId/photo-set` (multipart, 3 to 12 photos, each with a slot: `FRONT`,
  `DIAGONAL_LEFT`, `DIAGONAL_RIGHT`, `SIDE`, `BACK`, `CLOSEUP`). `FRONT`, one diagonal and `SIDE` are required. The
  vendor names the slot; automatic sorting (rule 15) waits for the pre-check (OC-08c, not built).
- The set dies as today, and additionally lives until the run's asset is approved or the run is abandoned (30 days).
- Stored edge: see open question 3 (1280 px today; a crop of a 3 mm line needs more, `OC-01c` "Evidence").
- Listing images (`ProductImage`, public) are never read by this route: they are not consented evidence.

### D3. Runs, versions, and when a model becomes an asset

- `photo_model_runs`: one live run per product. `status`: `PENDING`, `RUNNING`, `WAITING_WORKER`, `READY`,
  `ACCEPTED`, `FAILED`, `CANCELLED`; `step`; claim columns as `capture_judgements` (`attempts`, `nextAttemptAt`,
  `leaseUntil`, `leaseToken`); `evidenceId`, `scanAssetId`, `scanMeasure`, `declared` (the size the run was started
  with), `promptVersion`, `roundsUsed`, `failureCode`.
- `photo_model_versions`: `runId`, `n`, `parentVersionId`, `origin` (`FIRST`, `AUTO_FIX`, `CORRECTION`, `ANSWER`),
  `layer`, `draft` (JSON), `frame` (the bars answer), `buildReport`, `checks` (`[{ code, layer, status: PASS | FAIL |
  REVIEW, params }]`), `changedOutsideLayer` (field list from `draftDiff`), `glbKey` (private), `renders` (manifest:
  key, sha256, view), `status`, `aiCallIds`, `assetId` (set on acceptance). A version is immutable.
- **Versions are ordered by time. Nothing is "best".** The spike's `best` by review score (`spike.live.ts:514`) is not
  carried over.
- **A version becomes an `Asset3D` only when the vendor accepts it.** Then: a row with a new tier
  `TIER3_PHOTO_MODEL`, source format `GLB`, the version's GLB as its raw file, and an ordinary `process-asset` job.
  That gives validation, review renders, mobile and USDZ files and `ADMIN_REVIEW` (owner decision 5) from the existing
  pipeline; the tier keeps repair and the judge off it. Reason for waiting: an admin should see one model per product,
  not seven; and "the vendor's acceptance" is the gate the owner named. Until then the product's model page shows the
  version as "draft from your photos". (Open question 1: should an unaccepted first model also reach an admin?)
- Run spend = the `ai_calls` rows of the run's `aiCallIds`, plus the look-ahead worst case of the next call.

### D4. The frame layer runs only where it has evidence

Condition, in code: the draft has frame parts (`frameStyle().material !== null`, role `leg` or `frame` in a metal) with
a bar radius of at most 15 mm, **and** a scan measure with at least 3 feet exists. Then the spike's flow runs: landmarks
from the scan's feet and slices, plus ring landmarks when the draft has rings; bars; `checkConnections`; one fix.

- Without a scan the frame stays as the draft wrote it and gets the check flag `FRAME_UNMEASURED` (`REVIEW`), and the
  vendor is told that a phone scan, however poor, lets the system measure the legs (rule 18).
- Still-dangling ends after one fix do **not** fail the run (the spike fails the cell, `spike.live.ts:1134`): the
  version is kept with `FRAME_END_LOOSE` (`FAIL`) and one question per loose end (D7).
- The prompts must be generalised before this is a product: no "this chair", hoop and hub only when the draft has them
  (`prompts.ts:477-512`). That rewrite changes what was measured; it is re-measured on the chair and one other framed
  product from the owner's shots before the switch is turned on (part 4).

### D5. Checks in code, per layer (rule 19)

| Layer | Check | Exists | Code | On failure |
| --- | --- | --- | --- | --- |
| size | scan size against declared size, per axis, beyond 10 % | new (pure, on `ScanMeasure`) | `SIZE_MISMATCH` | question before `DRAFT` spends anything |
| structure | fill, floor, centre, dropped or clamped parts | yes (builder issues) | builder codes | `repairTask` once, then flag |
| structure | parts passing through each other | **new** in `scene-engine` (volume overlap of parts that are not joined; today only `COPLANAR_OVERLAP`) | `PARTS_INTERSECT` | back once, then question |
| structure | every part touches the floor or another part | **new** (the bar-end check generalised to boxes, panels, cushions) | `PART_FLOATS` | back once, then question |
| frame | every bar end touches something | yes (`checkConnections`) | `FRAME_END_LOOSE` | `frameFixTask` once, then question |
| all | stated counts against what was built | yes for one key; generalised (D6) | `COUNT_DIFFERS` | back once, then flag |
| materials | swatch used, too small, on a reflective material | yes (`build.ts` swatches) | `SWATCH_*` | flag, and a close-up is asked for |
| materials | tile keeps the patch's direction and scale | **new**: dominant direction of the patch against the tile; repeat width against the stated width | `PATTERN_DIRECTION`, `PATTERN_SCALE` | flag and question; never an automatic change |
| file | `validateGlb` at the declared size | yes (worker) | validation codes | run `FAILED`, nothing shown as a model |
| correction | fields changed outside the correction's layer | yes (`draftDiff`) | `CHANGED_OUTSIDE_LAYER` | shown on the version (D6) |

A version with a `FAIL` cannot be accepted until the vendor has answered its question or confirmed "the product really
is like this"; the flag then travels to the admin with the asset. The Claude review in `REVIEW` is not a check in this
sense: it is the same model.

Vendor band (rule 12), from checks only: **good** (no `FAIL`, no `REVIEW`), **needs work** (flags or open questions),
**re-shoot** (a required view missing or a `needs` close-up asked for). No number is exposed; a test asserts the vendor
JSON has no score.

### D6. A correction

Row `photo_model_corrections` (starting point: the spike's feedback file):

| Field | |
| --- | --- |
| `runId`, `baseVersionId`, `roundId` | points sent together form one round |
| `text` | one sentence, at most 300 characters, in the vendor's language; sent in a delimited data block. The spike's English line (`OwnerPoint.en`) was written by hand and is dropped; the task says the text may be Turkish |
| `layer` | chosen by the vendor from three chips: `FRAME` (legs, bars), `PARTS` (shape, number, place), `SURFACE` (colour, material, pattern) |
| `photo` | optional `{ index, rect: { left, top, right, bottom } }`, 0..1 on the stored photo (the look format, `looks.ts:40`) |
| `render` | optional `{ versionId, view, rect }` on one of the six views |
| `counts` | optional, closed keys: `LEGS`, `DOORS`, `DRAWERS`, `SHELVES`, `CUSHIONS`, `BARS_AT_MARK` (the generalisation of `hubRingBars`: bars that meet inside the marked region). A key is offered only where code can count it in the built model |
| `status`, `resultVersionId` | `QUEUED`, `APPLIED`, `FAILED` |

One round = 1 to 5 points of one layer → one new version:

- `FRAME`: `frameTask` with the points as ground truth (`ownerFrameText`, `prompts.ts:499`), bars replaced by
  `replaceFrame`, so nothing else can change. Where D4's condition does not hold, it falls to `PARTS`.
- `PARTS`, `SURFACE`: `ownerReviseTask` (`prompts.ts:358`, generalised like the frame prompts) with the points and,
  per point, one composed image: the marked photo crop beside the marked render crop.
- Restriction to the layer: `draftDiff` lists every changed field; fields outside the layer are **shown**
  (`CHANGED_OUTSIDE_LAYER`), not reverted. Reason: the experiment's detail-only step kept to its layer in both drafts
  (`OC-01-results.md` step B) and a code merge is the unbuilt half of OC-01c; it is built only if this flag shows up
  on real corrections.
- Then `BUILD`, `RENDER`, `CHECK`. No `REVIEW` call after a correction unless a check fails (the spike's
  `ownerReviewTask` round is dropped: it cost a call and its verdict is the same model's).
- Caps: `PHOTO_MODEL_MAX_ROUNDS` per run (default 6; the owner needed six rounds to reach v7) and
  `PHOTO_MODEL_PRODUCT_BUDGET_USD` (default 6). At a cap the vendor keeps what exists, may accept it, and is offered the
  team route (the existing model request, `Vendor3dSupportPage`). See open question 2.

### D7. Questions

Row `photo_model_questions`: `runId`, `versionId`, `source` (`CHECK`, `MODEL`), `code`, `params`, `kind` (`COUNT`,
`CHOICE`, `YES_NO`, `TEXT`), `options`, `photoIndex`, `answer`, `status` (`OPEN`, `ANSWERED`, `DISMISSED`).

- From checks, always closed, text from a code list shared by API and clients (as OC-08's advice codes):
  `SIZE_MISMATCH` (choice: the entered size, the scan's size, a new value), `LEG_COUNT` (number; asked when the scan's
  feet and the model's legs differ), `BAR_END` (choice: the floor, another bar, the seat's ring, there is no such bar;
  with the loose end drawn on the render), `PART_FLOATS` (yes/no: does it rest on the named part), `PARTS_INTERSECT`
  (yes/no), `PATTERN_DIRECTION` (choice of two thumbnails).
- From the model: the task asks for a `questions` list beside the draft, each `{ kind, subject (closed list), part,
  text, options }`; the lenient parser drops what it does not know. `uncertain` strings without a closed twin are
  shown as they are with a free-text answer. At most 5 open questions per version.
- Answers of one sitting form one round (`origin: ANSWER`, counts against the caps). They enter the next task as
  stated facts, and a count answer becomes a stated count that `CHECK` enforces. When vendor, scan and photos disagree
  on a count, the question is asked again with the evidence shown rather than one side winning silently.
- A run never waits on an answer: the version is usable with its flags.

### D8. API and vendor UI

API (all under the approved-vendor guard, object products only, current `OBJECT_CAPTURE` grant required):
`POST …/photo-set`; `GET …/photo-model` (run, versions with checks, band, questions, corrections, spend state as
"rounds left"; no score, no cost); `POST …/photo-model/corrections` (a round); `POST …/photo-model/answers`;
`POST …/photo-model/versions/:id/accept`; `POST …/photo-model/cancel`; proxied reads for the vendor's own photos, the
renders and a version's GLB (`private, no-store`; no presigned links). Admin: the run's history on the asset detail.

**Start:** uploading a complete photo set enrols the run (no separate start step); "rebuild" enrols a new one.

Web, a section of the model page (`/vendor/products/:id/model`), also what the mobile app shows in its web view:

1. Photo slots with what is missing, then progress by step while the run works (poll 2.5 s, as assets).
2. Compare view: per view, the vendor's photo beside the render of the same side; a rectangle can be drawn on either;
   one sentence, a layer chip, an optional count; several points, then "send". The 3D preview of the version beside it.
3. Questions, above the compare view when open.
4. History: versions in order with their flags; any two side by side (old beside new by default after a round).
5. Accept → the lifecycle the page already shows (`lifecycleOf`).

### D9. Settings and money

`PHOTO_MODEL_ENABLED` (default false; the runner neither enrols nor claims while off, rows wait),
`PHOTO_MODEL_PRODUCT_BUDGET_USD`, `PHOTO_MODEL_MAX_ROUNDS`. The existing capture ceilings apply through `AiClient`;
the failure table of the judge is reused (budget: wait and pause; vendor ceiling: next month; transient: one retry;
refusal or invalid: `FAILED`, no retry). A lease scope `build` so that a run and a pre-check of the same vendor do not
answer each other with `AI_BUSY`. Call time and tokens: see part 0.

## Parts (each a day or less)

| # | Part | Paid |
| --- | --- | --- |
| 0 | Measure from the spike's ledger (`calls.jsonl`, it has `ms` and tokens per call): duration and output tokens of blueprint, owner-revise, frame, frame-check calls. Settles `AI_LEASE_TTL_SECONDS` or a per-feature deadline, and whether 24 000 tokens hold. Reads files only | no |
| 1 | Move pure code (list below); the spike imports from the new places; all existing tests pass unchanged | no |
| 2 | Migrations and stores: `capture_evidence.purpose`, the four tables, tier value; photo-set upload endpoint | no |
| 3 | Worker jobs `photo-model-scan` and `photo-model-render`: `render.py` through the production Blender path (new whitelisted outputs), review-key rule for `review/photo-model/…`, results written to rows | no |
| 4 | Generalised prompts (frame, revise, questions) with a version constant; re-measured on the chair and one more framed product through the spike harness | about 3 to 5 USD |
| 5 | Runner, steps `PREPARE` to `READY` without the frame layer; failure table; budget look-ahead; `GET photo-model` | no (fake client) |
| 6 | Frame layer step and its condition (D4) | no |
| 7 | New checks: size against scan, `PARTS_INTERSECT`, `PART_FLOATS`, pattern direction and scale; each with fixtures from the stored spike drafts (the floating cushion, the X tile, the v5 frame) | no |
| 8 | Corrections and answers: tables' API, round building, counts, `CHANGED_OUTSIDE_LAYER`, caps | no |
| 9 | Accept → asset → `process-asset`; admin detail shows history and flags | no |
| 10 | Web: photo slots, progress, proxied reads | no |
| 11 | Web: compare view, marking, send, questions | no |
| 12 | Web: history, old beside new, accept; code list texts `tr` and `en` | no |
| 13 | Live check on the owner's products with the switch on locally: first model and two correction rounds each | about 5 USD |

### What moves out of `test/live`, and what stays

| From | To | |
| --- | --- | --- |
| `apps/api/test/live/capture/frame.ts` (all) | `packages/scene-engine/src/blueprint/frame.ts` | pure; its spec moves with it |
| `prompts.ts`: `SYSTEM`, `blueprintTask`, `reviewTask`, `repairTask`, `ownerReviseTask`, frame tasks and schemas, `ProductFacts`, `reviewOf`, `frameAnswerOf` | `apps/api/src/photo-model/prompts.ts` | generalised in part 4 |
| `experiment.ts`: `DRAFT_FIELD_LAYERS`, `fieldLayer`, `draftDiff`, `armDraftOf` | `apps/api/src/photo-model/draft-diff.ts` | |
| `spend.ts`: `estimateImageTokens`, `estimatePromptTokens` | `apps/api/src/photo-model/image-budget.ts` | to fit 80 000 tokens, 20 images |
| `apps/worker/src/photo-model/`: `build.ts` (without render and validation), `glb.ts`, `rectify.ts`, `swatch.ts`, `sheet.ts`, `closeups.ts`, the composing half of `looks.ts` | new `packages/photo-model` (node: sharp, gltf-transform) | imported by API and worker |
| `scan-measure.ts`, `render.ts`, `render.py` | stay in the worker, called by the two jobs | `render.ts` moves off `runBlenderLocal` |
| stays spike-only | `spike.live.ts`, `rescore.ts`, the rest of `experiment.ts`, referee tasks and schemas, `ownerReviewTask`, `pricing.ts`, the file ledger, `prepare.ts` (HEIC, video frames), `cli.ts` `score` | the harness stays the instrument for part 4 |

### Migrations (listed, not written)

1. `capture_evidence`: `purpose` enum column (default `SCAN_FRAMES`), `asset_id` null allowed only for
   `PRODUCT_PHOTOS` (CHECK), partial unique index: one live `PRODUCT_PHOTOS` set per product; `slots` JSON.
2. `AssetTier`: add `TIER3_PHOTO_MODEL`.
3. `photo_model_runs` (partial unique: one live run per product), `photo_model_versions` (unique `runId, n`),
   `photo_model_corrections`, `photo_model_questions`; all deleted with the product; no personal data except the
   correction text and free answers (vendor-written, capped, deleted with the run).

## Tests

- Runner: each step with a fake client and fake worker results; a lost lease discards a paid answer; budget and switch
  make rows wait, not skip; a run is billed at most twice per step by its own retries.
- Never a score: the vendor projection has no score or cost; no code path orders versions by anything but `n`.
- Checks: fixtures built from stored drafts for every code in D5, each with a passing twin.
- Corrections: a `FRAME` round changes only frame parts (property test over `replaceFrame`); a `SURFACE` round that
  changes a structure field is flagged; counts enforced; caps refuse the next round and keep the versions.
- Consent and evidence: no grant → no upload and no run; withdrawal expires the set and cancels the run; the worker
  job payloads contain no photo key.
- Accept: creates one asset, idempotent, ends in `ADMIN_REVIEW`, never repaired, never judged.
- Web: marking returns 0..1 rectangles on the stored image whatever the zoom; unknown codes are left out.

## Out of scope

Automatic photo sorting and the route pre-check (OC-08c, rule 15, 17); native compare view in the mobile app; the
judge choosing between a repaired scan and a photo model (the rest of OC-11, and against today's finding until
measured); video frames in the browser; a second model as checker; the OC-01c layer merge; auto-publish; mail or push.

## Not verified

- The v7/v5/v6 referee numbers and the 1 to 2 USD and 0.5 to 1 USD costs: taken from the owner's brief; the runs'
  files are in the owner's data folder, outside the repo, and `OC-01-results.md` does not contain them yet.
- Duration of single spike calls (part 0); whether one `capture-build` call at effort high fits 115 s.
- Whether a scan the worker rejected still has a GLB to measure (`pipeline.ts:140-180` suggests not for conversion
  failures; a USDZ would need Blender first).
- Whether the six render views are orthographic enough to map a rectangle on a render back to model millimetres
  (`render.py:99-107` has both kinds); D6 only crops, so nothing depends on it yet.
- API CPU cost of the build with textures (measured only as the CLI's `ms.build` on a Mac).
- `AiUsageService.operationUsage` as a per-run sum; D3 assumes summing by call id instead.
- Whether `validateGlb` can move or must stay in the worker (D1 keeps it in the render job).
- OC-02's state on the live server: without Blender there, this route cannot run there.
- The web type `AssetTier` already differs from the server's (`products.api.ts:185`); a new tier touches it.

## Open questions for the owner

1. **When does an admin see a photo model?** Proposed: only after the vendor accepts a version. Alternative: the
   first model goes to `ADMIN_REVIEW` at once and each accepted correction replaces it.
2. **Caps.** Proposed 6 rounds and 6 USD per product. The vendor's monthly capture ceiling is 5 USD today, which one
   product with corrections can use up; and 200 USD a month is then roughly 40 to 60 products. Which numbers, and
   what does the vendor see at the cap (proposed: accept what exists, or ask the team)?
3. **Photo size kept for this route.** 1280 px (today) or 2048 px for product photo sets, so that crops of marked
   regions and swatches are sharp? It is the same private bucket and retention, with larger files.
4. **Start.** Proposed: uploading a complete photo set starts the run (1 to 2 USD) without a confirmation. Or a
   "build my model" button?
5. **Accepting with an open check failure.** Proposed: allowed after the vendor confirms "the product is like this",
   and the admin sees the flag. Or blocked until fixed?
6. **Vendor-written text to the provider.** Correction sentences and free answers are sent to Claude and stored with
   the run. Does the `OBJECT_CAPTURE` text (still a draft) need a line for this before the lawyer sees it?
7. **Without a scan, a thin frame is unmeasured.** Proposed: build it, flag it, and suggest a quick scan. Or require
   a scan for framed products?

## Owner answers (2026-11-14)

1. **Start:** a "build my model" button, pressed by the vendor once photos and size are in; no automatic start.
2. **Caps:** 6 correction rounds and 6 USD per product; at the cap the vendor accepts what exists or asks the team. The
   vendor's monthly capture ceiling is raised to fit this.
3. **Admin sees a photo model** only after the vendor accepts a version.
4. **Accepting with an open check failure** is allowed after the vendor confirms "the product is like this"; the flag
   stays visible to the admin.
5. **Thin frame without a scan:** build it, flag the frame as unmeasured, suggest a quick scan.
6. **Consent text:** a line saying that written corrections are processed too is added to the draft `OBJECT_CAPTURE`
   text (the owner approves the wording, the lawyer releases it; rule 13).
7. Still open: the photo size kept for this route (1280 or 2048 px).
