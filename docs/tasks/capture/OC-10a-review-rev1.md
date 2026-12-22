# OC-10a — Architect review of spec rev 1

Reviewed 2026-11-14: `OC-10a-photo-model-job.md` (rev 1, commit `21134141`) against the code it cites and against
`OC-00-plan.md` §2 (rules 11 to 21), `OC-08-capture-ai.md`, `OC-05-capture-evidence.md`, `OC-04-ai-client-capture.md`.
Read-only: no code, spec, database or paid call was touched. Nothing was run; every statement below is from reading
files at the cited lines.

**Verdict: approve with changes (a rev 2 is needed before parts 2b, 3 and 5 to 13).** The architecture is right: a
polled runner in the API, the worker only measuring and rendering, versions ordered by time, no score anywhere, the
vendor's acceptance as the gate. Most of the "What the code gives us today" section is correct. Six points would
break as written (evidence that is swept at once, a consent text that does not cover this use, storage that does not
exist, a run that can hang forever, caps that can be reset, and a scan measure that the main case cannot get).

**Safe to start now:** part 0, part 1a (the plain moves), and the worker-only groundwork of part 3 (below, "Parts
that can start"). Not part 2 as written.

---

## Blockers

### B1. A photo set without a scan is deleted by the next sweep and is never readable (D2, migration 1)

- Spec: "`assetId` may be null only for `PRODUCT_PHOTOS` … Same consent check, bucket, sweep and `readFrames`."
- Code: `apps/api/src/capture-evidence/evidence-sql.ts:10-12` — a row is **due** when `e.asset_id IS NULL`;
  `:15-17` — a row is **live** only when `e.asset_id IS NOT NULL`. `readFrames` goes through `liveSet`
  (`capture-evidence.service.ts:290, 309`). The sweep runs at start and every 15 minutes (`OC-05` "As built").
- Effect: a `PRODUCT_PHOTOS` row is unreadable from its first second and its objects are deleted within 15 minutes.
- Also: approval expires evidence by `asset_id = root` only (`capture-evidence.service.ts:234-239`, called from
  `admin-assets.controller.ts` approve). A photo-model asset has no row under its id, so the photo set would
  **survive approval**, against owner decision 3 and the consent text ("when the product's model is approved … deleted
  within a day").
- Fix: (a) both SQL fragments take the purpose: `asset_id IS NULL` is due only for `SCAN_FRAMES`; (b) approval of a
  `TIER3_PHOTO_MODEL` asset expires the product's live `PRODUCT_PHOTOS` set in the approve transaction (via the
  version's `evidenceId`); (c) the 15 `:reviewed` database checks of OC-05 gain: a null-asset product set is live and
  not swept; a null-asset scan set is still swept; approval of a photo-model asset expires the set. Put (a) to (c) in
  part 2a's scope and tests.

### B2. The consent text in force does not cover this use (rules, D2, D8, open question 6)

- Spec: "Vendor photos are consented evidence: `OBJECT_CAPTURE` through the M9 grant only"; the only consent
  question raised is the vendor's written sentences (Q6).
- Text: `packages/legal/documents/object_capture/en/v1.md` is titled "Scan photos", speaks of "photos taken during
  the scan", gives the purpose as "to check the product's 3D model against the photos and to repair errors in the
  model, and to advise you on the shoot. **The photos are used only for this.**"
- Not covered: photos uploaded without a scan (also from the web); building the model from them; **pieces of the
  photos becoming part of the model** (the rectified front photo, 1024 px, and swatch tiles are embedded in the GLB,
  `apps/worker/src/photo-model/build.ts:130-143, 158-180`), which is stored where the worker reads it and is published
  when the asset is approved; the vendor's sentences and answers.
- Fix: a new text version (or a second consent type) that names these; the upload and the runner require **that**
  version for `PRODUCT_PHOTOS` (a required version per purpose, as the judge already checks the set's version,
  OC-08 part 4 item 5). Rule 13 applies: draft until the lawyer approves, so the route stays dark in production until
  then. Add this to the owner questions; it replaces Q6 as the wider question. It does not block building, it does
  change part 2a's consent check.

### B3. Where a version's GLB and renders live is not designed, and what exists cannot carry them (D1, D3, D8, part 3)

- Spec: `glbKey (private)`, renders "read through `getReviewObject`", "review-key rule for `review/photo-model/…`",
  proxied reads of renders and GLB.
- Code: `StorageService.getReviewObject` (`storage.service.ts:198-240`) accepts only keys of `review-keys.ts`
  (`review/scan-repair/…`), at most 512 kB (`:19`), PNG only (`REVIEW_OBJECT_NOT_PNG`), sha256 in the key. A GLB with a
  1024 px texture does not fit any of that. The API has **no write** to the review bucket (`put` at `:123` is the
  public bucket). The worker's raw and model keys are in the public bucket (`OC-05` verified code, row 5).
  `S3_REVIEW_BUCKET` is optional and read from `process.env` (`apps/worker/src/storage.ts:34`); without it nothing here
  can run and the spec has no gate for that.
- Boundary: "worker never sees photos" (D1 table) is not true as stated. The worker never sees the photo **files or
  keys**; it does receive photo pixels inside the GLB it renders. That is acceptable (it is our own file, and it is
  what gets published), but the spec and the test ("the worker job payloads contain no photo key") must say what is
  really guaranteed.
- Retention hole: unaccepted versions' GLBs and renders hold photo pixels and no rule deletes them. Tables are
  "deleted with the product"; no object is. The 30-day promise of OC-05 would be broken by derived files.
- Fix: one section "Storage": version GLB and renders under `review/photo-model/<runId>/<n>/…` in the review bucket;
  API methods `putReviewObject` and a GLB-capable read with its own size cap; the key validator extended and shared
  by API and worker; the runner refuses to enrol when the review bucket is unset (as the judge's gate does); render
  size and PNG byte cap stated (see M6); a purge of a run's objects when the run is cancelled, abandoned, its set
  expires, consent is withdrawn or the product is deleted, by the same claim-and-delete pattern as the evidence
  sweep, with a database check. Composed "looks" are call inputs held in memory and never stored: say so.

### B4. A run that waits for the worker can wait forever (D1, D9, Tests)

- Spec: "A step that waits for the worker holds no lease"; statuses include `WAITING_WORKER`; no deadline, no
  re-enqueue. The spec itself cites that Valkey has no persistence (D1 reason; `infra/docker-compose.prod.yml:33`
  `--save '' --appendonly no`).
- Code: scan repair needs a database reconciliation sweep for exactly this (`OC-08` "What the code gives us today");
  a failed enqueue is handled for assets by failing the row (`vendor-assets.controller.ts:305-316`). Blender is `off`
  by default (`apps/worker/src/config.ts:32`); the live state is in "Not verified".
- Missing paths: job lost on a Valkey restart; enqueue refused; worker down; Blender off or the runner unreachable
  (`BlenderInfrastructureError`); render timeout; duplicate delivery after a stall (the worker must write once, with
  `WHERE status = 'RENDERING'`).
- Fix: `WAITING_WORKER` carries `workerDeadlineAt` and an enqueue count; the runner re-enqueues once after the
  deadline, then `FAILED/WORKER_TIMEOUT`; the worker reads the key from the row, not from the payload, and writes a
  failure code (`BLENDER_UNAVAILABLE`, `RENDER_FAILED`, `VALIDATION`); job ids without a colon
  (`pm-render-<versionId>-<try>`; BullMQ refuses a colon, OC-08 rev 1 blocker 1). Tests for each path.

### B5. The money rules can be reset, exceeded or starve the judge (D3, D6, D9, open question 2)

1. **The cap is per run, the name says per product.** "Run spend = the `ai_calls` rows of the run's `aiCallIds`"
   and `roundsUsed` is on the run; "rebuild enrols a new one" and every upload of a set enrols a run (D8). A vendor
   resets both caps by uploading again. Fix: the product cap sums all runs of the product (per UTC month or for the
   product's life, the owner chooses), and enrolment has day caps like the judge's (10 per vendor, 3 per product,
   `OC-08` "Enrolment").
2. **Spend counted from version rows misses what failed.** A timeout, a broken stream or a lost lease is booked at
   its worst case (`ai.client.ts:431-446`; 0.88 USD for `capture-build` on Opus, `:327`) and produces no version, so
   no `aiCallId` is stored anywhere. Fix: one `operationId` per run (`pm-<runId>`; pattern
   `^[a-zA-Z0-9_-]{1,128}$`, `ai.client.ts:89`) and `AiUsageService.operationUsage` (`ai-usage.service.ts:59`, indexed
   by `operationId`). This also settles the last "Not verified" item on spend.
3. **The automatic loop is not bounded as written.** D1 and D5 give "once" per source: `repairTask` once,
   `frameFixTask` once, `PARTS_INTERSECT` back once, `PART_FLOATS` back once, `COUNT_DIFFERS` back once, a `REVIEW`
   revision once, and each is followed by `BUILD`, `RENDER`, `CHECK`, which can fail on another code. A first model can
   reach eight or more calls; the measured "1 to 2 USD" had none of the new check loops. Fix: per round, at most one
   draft call, one repair for a draft that does not build, one combined fix call that receives **all** failing checks
   together, and (when D4 holds) one frame call and one frame fix. State the maximum number of calls per round and
   test it.
4. **Defaults contradict each other.** Product cap 6 USD against a vendor month of 5 USD
   (`env.schema.ts:144`), and the look-ahead needs 0.88 USD of headroom for every call, so about 4.1 USD is usable.
   The spec notes this only as a question. Fix: default the product cap below the vendor ceiling, and say in the
   spec that the last ~0.9 USD of every ceiling is unusable by design.
5. **One sub-budget for judge, pre-check and builds.** A build costs 10 times a judgement; at the capture ceiling
   the judge pauses (`OC-08` failure table). Fix: a ceiling of its own for `capture-build` and `capture-review` inside
   the capture budget (or a reserve kept for the judge), checked in the runner's look-ahead.
6. **A run that waits for budget has no face.** "budget: wait and pause" can mean until next month; the vendor sees
   progress by step for weeks. Fix: a vendor-visible state "waiting, continues on <date>" (no amount), and a test.

### B6. The scan measure is not available for the case rule 18 is about, and it is written for a chair (D1, D4, D5)

- Availability. `photo-model-scan { … glbObjectKey … }` needs a stored GLB. A scan the worker rejects stores none
  (`apps/worker/src/pipeline.ts:140-152`); only the partial-scan path keeps a key (`:325-331` and its comment). A
  phone scan is a USDZ and "too poor to keep" usually means rejected. The spec lists this under "Not verified"; it is
  verified now, and it removes D4 and the size check from most real cases. Fix: the job takes `assetId`, reads the
  raw file and converts it with the pipeline's own code (the worker already parses that file), or `process-asset`
  keeps the normalised GLB key (no URL) of a rejected vendor scan. Also say which scan is used when a product has
  several (newest root, any status).
- Generality. `measureScan` turns the scan "until it is mirror-symmetric with its tallest part at the back (a seat's
  back is its highest edge)" and slices up to 0.44 m (`scan-measure.ts:5-7, 322`). For a table or a shelf the yaw can
  be a quarter turn off; then width and depth swap and the proposed per-axis `SIZE_MISMATCH` at 10 % fires on a
  correct size. The pipeline's own tolerance is 1.35 (`pipeline.ts:319`) and the pre-check's is 12 to 20 %
  (`OC-08` part 2). Fix: compare sorted footprint extents and height (yaw-free), calibrate the threshold on the
  owner's scans in part 7 before it may ask anything (rule 18: "measured on real products before it is trusted"),
  and state D4's frame landmarks as valid only where the yaw is confirmed (symmetry share above a stated value, else
  `FRAME_UNMEASURED`).
- Contradiction: D5 says a size mismatch is asked "before `DRAFT` spends anything"; D7 says "A run never waits on an
  answer". Choose one. Recommended: the run waits only for this one question (it is the cheapest point to stop, and
  a wrong size makes every later call waste), with a "continue anyway" choice. Also say what the answer changes:
  "the scan's size" or "a new value" must update `Product.width/depth/height`, or the accepted model is rejected by
  `process-asset` for `SCALE_MISMATCH` against the product's size (`vendor-assets.controller.ts:186-193` sends the
  product's size, not the run's `declared`).

---

## Major

### M1. Call deadline, lease and output cap against what was measured (D9, part 0, "Not verified")

- Code: a capture call must set `timeoutMs <= AI_LEASE_TTL_SECONDS × 1000 − 5 s` (`ai.client.ts:246`); the TTL is
  one global setting, 120 by default, 900 at most (`env.schema.ts:145`), and it is the TTL of **every** AI lease
  (`ai-lease.service.ts:68-69`), the customer's proposal lease included. The spike ran with 15 minutes and no limit
  (`spike.live.ts:1180`) and asked 32 000 tokens for a review with a revision (`:157`) against the client's 24 000
  (`ai.types.ts:19-20`). Measured waits: 46 to 138 s per product for the first blueprint (`OC-01-results.md:73`).
  Truncation and invalid output are `FAILED`, no retry; a timeout is billed 0.88 USD and retried once.
- Fix: part 0 stays first and becomes a **gate for part 5** with a stated rule (deadline = p95 × 1.5; token cap =
  max seen × 1.25). Do not raise the global TTL: give `AiLeaseService.acquire` a TTL per scope and let the `build`
  scope carry its own (the scope itself is a change to `ai.client.ts:275`, which today accepts only `judge`). The
  runner's row lease must exceed the call deadline plus the storage time (the judge uses 300 s for a 100 s call) and
  the runner must refuse to start when it does not, as the judge does (`capture-judge.runner.ts:63-70`). A plain-JSON
  draft that does not parse is far likelier than a closed-schema judgement: keep the spike's repair call for it
  instead of `FAILED, no retry`. A deploy aborts a call in flight and books it at its worst case: say so.

### M2. The `REVIEW` step lets the same model pick the version, and was measured to change nothing (D1, rule 21)

- Spec: "one review with the renders; a revision is built once more and checked"; the revision becomes the newest
  version, which is what the vendor is shown. That is a self-review deciding which model is put forward, the thing
  the spec's own finding forbids ("no referee or self-review score gates, ranks or picks a version"), and the spike's
  guard against a worse revision was the score (`spike.live.ts:507-508`), which is rightly gone.
- Evidence: `OC-01-results.md` experiment B: "Looking closely did not change the review … It wrote no revision", at
  0.21 USD a call. D6 already drops the review after a correction for this reason.
- Fix: no `REVIEW` call in the first slice. If the owner wants it, its output is a list of `MODEL` questions and
  notes on the version, never a new version; or the revision is shown beside the first as a sibling the vendor
  chooses. Saves about 0.2 USD and one render per product.

### M3. Rule 19: several layers have no check independent of the model, and the table does not say so (D5)

Rule 19 names four checks "against the photos". What D5 really has:

| Layer | Rule 19 asks | D5 has | Gap |
| --- | --- | --- | --- |
| frame | "frame paths against the frame views" | ends touch something; landmarks from the scan | a bar that touches but runs where no photo shows one passes. The prompt itself says level rails "must come from the photos" (`prompts.ts:492`). The owner found v5 and v6 wrong by eye, after the connection check existed (commits `ab9c328c`, `06ad6302`) |
| detail | a check per layer | nothing | handles, grips, frames, bands are unchecked |
| materials: colour | traced to a photo | nothing | the build already measures stated against sampled colour and its spread (`build.ts:26-34, 112-124`): a `COLOUR_DIFFERS` check is nearly free |
| materials: pattern | direction and scale against the patch | tile against patch | catches our own code (the mirrored tile), not the direction on the part (`quarterTurn` is the model's choice) |
| size | against the scan | only with a scan | without one nothing checks the size; the photo-ratio check is OC-08c, not built, and the first owner product was declared wrong (`OC-08` part 2) |

Fix: add a column "independent of the model: yes / partly / no" to D5. Where it is "no", the version carries a
`REVIEW` flag that names the layer (as `FRAME_UNMEASURED` does) and the compare view opens on that layer first; the
vendor's acceptance is then the stated check, not a silent pass. Add `COLOUR_DIFFERS`. Bars with no scan landmark
within reach get `FRAME_BAR_FROM_PHOTOS`. State that the band cannot be "good" while a layer is unchecked, or
accept that and say why.

### M4. The new tier does not give what D3 says, and touches more than the spec lists (D3, part 9)

- "That gives validation, review renders, mobile and USDZ files": review renders are made only in `scanCheckpoint`,
  which returns at once unless `tier === 'TIER3_VENDOR_SCAN'` (`pipeline.ts:271`; `renderManifest` at `:246-258`). A
  photo-model asset reaches `ADMIN_REVIEW` with **no renders**. The admin needs the version's own renders (and the
  flags) from the run; part 9 must read them, with the storage of B3.
- "never judged" means the admin gets no AI score or note for these models. That departs from owner decision 5
  ("every model … with an AI score, a short note and before/after images"). Rule 21 covers ranking and gating
  versions, not what the admin is shown. Put it to the owner (new question).
- Other places a fourth tier reaches: `apps/web/src/vendor/products.api.ts:185` and `admin/products.api.ts:79`
  (closed unions), `admin.models.tier.<TIER>` texts (`AdminModelDetailPage.tsx:120`, `AdminModelsPage.tsx:71`),
  `packages/api-client/src/schema.d.ts:5314`, the live-mirror input schema
  (`apps/worker/src/catalog-import/live-mirror-input.ts:29`, a closed zod enum), the evidence upload's asset check
  (`capture-evidence.service.ts:349`, correct as it is), approval (B1). Adding an enum value cannot be rolled back
  by the usual reviewed rollback. Fix: list these in part 9, and move the enum migration from part 2 to part 9 so
  that it ships only when something uses it. Option to weigh in rev 2: keep the tier and add
  `Asset3D.origin`; the gates stay as they are, but two readers would need a second condition. The new tier is the
  simpler of the two and is fine once the list above is in the spec.

### M5. Building in the API: acceptable, with conditions the spec does not state (D1)

Option A is the right choice (B does give the worker the photo files; and the worker gets the pixels in the GLB
either way). What it gives up is understated:

- `rectifyQuad` is a JavaScript loop over 1024 × 1024 × 3 samples on the event loop (`rectify.ts:89-109`);
  `swatch.ts:65-99` has four more loops; `sampleColour` decodes the whole photo to raw once **per material**
  (`rectify.ts:120-121`). At 2048 px (open question 3) a raw photo is about 9 MB each time.
- The API is one container with 1 GB (`infra/docker-compose.prod.yml:138`) that serves every request; the judge can
  hold 20 images at the same time.
- "serialised through the existing decode mutex": that mutex makes an evidence upload wait at most 10 s, then
  `EVIDENCE_BUSY` (`OC-05` security review). A build that holds it for seconds turns uploads and pre-checks into 503.
- `@gltf-transform/core` is a **dev** dependency of the API (`apps/api/package.json:86`); `photo-model/glb.ts:7`
  takes `writeGlb` from the worker's `glb.ts`, which loads all extensions, `functions` and `meshoptimizer`
  (`apps/worker/src/glb.ts:5-9`). The package needs its own small writer, and the API image a production dependency.
- Fix: the build runs in one `worker_threads` worker inside the API (one build at a time, a memory ceiling, a
  time limit), not on the event loop; each photo is decoded once per build and reused; the mutex is taken per
  decode, never across a build; part 1b measures build time and peak memory with 12 photos at the chosen edge on the
  server's CPU, and that number goes into the spec. Keep `validateGlb` and normalising in the render job as D1 says.

### M6. Part 3 underestimates the production Blender path

- `RUNNER_OUTPUTS` is a closed list without `front_left.png`, `front_right.png`, `top_front.png`, `back_left.png`
  or any close-up (`blender-runner/runner-link.ts:36`), enforced on both sides (`:211` and `blender-runner.py`);
  `ALLOWED_OUTPUTS` likewise (`convert.ts:167-168`). The runner is a separately built image.
- `validateBlenderOutput` requires every PNG to be exactly 256 × 256 (`convert.ts:255-259`); the spike renders 640 px
  and close-ups of free height (`closeups.ts:20`).
- The runner's time limit is fixed at 180 s (`convert.ts:189`); the spike allowed 900 s (`render.ts:48`) and measured
  15 s on a Mac for six views (`OC-01-results.md:76`), with up to eight close-ups on top, on a worker limited to two
  CPUs (`docker-compose.prod.yml:213-215`). `maxArgs` is 8 and the render uses 7.
- Fix: split part 3 (below); state the render size, sample count and PNG cap; measure the render on the server
  before the deadline of B4 is chosen.

### M7. Asking for a close-up has no path, and photo numbers in drafts are positional (D2, D5, D8)

- "One live `PRODUCT_PHOTOS` set per product", "uploading a complete photo set enrols the run", band "re-shoot (… a
  close-up asked for)". To add one close-up the vendor must upload a whole new set, which expires the old one
  (as today, `capture-evidence.service.ts:204`) and starts a new run: versions, corrections and 1 to 2 USD are lost.
  Rule 10 makes close-up requests a normal step.
- Drafts point at photos by index (`material.sample.photo`, `swatch.photo`, `frontPhoto.photo`, `build.ts:114, 133,
  166`; the correction's `photo.index`). A set in another order silently builds textures from the wrong photo.
- Fix: a set is append-only for a run (`POST …/photo-set/photos` adds frames at the end, up to 12; existing numbers
  never move); each version stores the frame count and sha256 list it was built from and the build refuses a set
  that does not start with that list; adding a photo creates a round (`origin: PHOTOS_ADDED`) that counts against
  the caps. Replacing the set cancels the run, and the UI says so before the upload.

### M8. Run and correction life cycle gaps (D3, D6, D8)

- After `ACCEPTED`: an admin rejects the asset. Can the vendor correct from that version, or must a new run be
  paid for? Is `ACCEPTED` live for the "one live run" index? May a second version be accepted while the first is in
  `ADMIN_REVIEW`? Fix: `ACCEPTED` stays correctable; a second accept is refused while an asset of this run is in
  review, or supersedes it explicitly; write the rule.
- Corrections posted while the run is working, two rounds at once, a base version that is not the newest: undefined.
  Fix: one queued round per run; `POST …/corrections` is 409 unless the run is `READY` or `ACCEPTED`; a base version
  may be any version (that is how a vendor goes back), and the new version's `parentVersionId` records it.
- Accept: must take the product lock then the asset lock in the order approve uses
  (`object-promotion.ts:6-10`, `vendor-assets.controller.ts:318-324`), with a unique `versions.assetId`. Say what
  happens when the enqueue fails after the row is committed (today: asset `FAILED`, `:309-314`).
- "A version is immutable" while the worker writes renders, validation and status onto it. Fix: name the write-once
  fields and guard them in SQL.
- The set expires 30 days after upload (database CHECK, migration `20261113120000_capture_evidence` line 32). A run
  cannot build after that. Fix: the run becomes read-only (accept still works, corrections do not) and the vendor
  is told the date.

### M9. More than 20 images in one call (D6)

- A `PARTS` or `SURFACE` round: up to 12 photos, 6 renders and one composed image for each of up to 5 points = 23.
  The client refuses above 20 images and 48 blocks (`ai.client.ts:78-86`). The frame call adds a landmark map and
  looks. This was blocker 5 of OC-08 rev 1 in another form.
- Fix: one pure function that picks the images for each task (what is dropped first, in which order, the edge they
  are downscaled to, which two carry the cache flag), with a table of its limits in the spec and a test at the
  maximum (12 photos, 5 points). `image-budget.ts` is the place; today the spec names only the token estimate.

### M10. Parts: three are too big, two are in the wrong order

- Part 1 is two things. **1a**: plain moves (`frame.ts` and its spec, prompts, `draftDiff`, the token estimate).
  **1b**: a new workspace package with `build.ts` cut away from `../glb.js`, `render.ts` and `prepare.ts`
  (`build.ts:15-21`, `looks.ts:16-18` read the file system through `readPrepared`), its own GLB writer, both Docker
  images and the spike's stale-build check (`spike.live.ts:150`). "All existing tests pass unchanged" holds only if
  the worker keeps a wrapper with today's `buildPhotoModel` signature; say that.
- Part 2 is three things. **2a**: evidence purpose, the SQL of B1, the consent version of B2, the upload endpoint,
  database checks. **2b**: the four tables, after rev 2 settles M7 and M8 and the owner answers question 1. The tier
  value goes to part 9 (M4).
- Part 3 is two things. **3a**: the scan job (with B6's raw-file path). **3b**: the render job (M6).
- Order inside a round: `CHECK` on the build is code and free; run it **before** `RENDER`, so that a version that
  will be sent back never costs a Blender run. Render only what the next step needs (the frame call needs looks; a
  final candidate needs the six views).
- Part 7 (checks) should come before part 5 turns anything on for a real product, and part 0 gates part 5 (M1).

---

## Minor

1. **Stale line numbers** (the facts are right). `frame.ts`: `barsToCylinders` is `:398` (spec `:366`),
   `checkConnections` `:604` (`:526`), `replaceFrame` `:683` (`:605`), `landmarkMapSvg` `:707` (`:629`),
   `statedCountsOf`/`countProblems` `:755-763` (`:674-690`). `env.schema.ts`: the capture budgets are `:142` and `:144`,
   the TTL `:145`. All other cited lines were checked and hold (spike modes `:132-143`, `:434`, `:872`, `:1013`,
   `:514`, `:1023`, `:1036`, `:1134`, `:1180`; `prompts.ts:336, 358, 477-512`; `experiment.ts:150, 265`;
   `draft.ts:244`; `contracts.ts:45, 359`; `ai.types.ts:19-20`; `ai.client.ts:96-101, 246, 275`; `pipeline.ts:89, 271,
   331`; `judge-store.ts:137`; `convert.ts:208`; `scan-measure.ts:298`; `schema.prisma:1167, 1182, 1193`).
2. **`frame.ts` does not belong in `scene-engine`.** Only the API calls it (the `FRAME` step and frame corrections),
   it is still written around one chair's hoop and hub, and `scene-engine` ships to the browser and the phone. Move
   it to `apps/api/src/photo-model/frame.ts` (its spec already lives in `apps/api/src`); promote it later if a client
   needs it.
3. **`CHANGED_OUTSIDE_LAYER` is only "shown"**, while the goal says "one correction round restricted to that layer"
   and the evidence is two drafts. Make it a `FAIL` that the vendor must confirm in the old-beside-new view before
   accepting, and record how often it fires (the trigger the spec names for building the merge). A `FRAME` round that
   "falls to `PARTS`" loses the `replaceFrame` guarantee: say so on the version.
4. **Tests that would not catch the stated risk.**
   - "no code path orders versions by anything but `n`" cannot be tested. Replace with: the review answer's schema
     and the tables have no score field, and a test that the stored JSON of every step has no numeric `score` key.
   - The pattern fixture must be a tile made with the old mirrored mode (the real fault, `build.ts:171-173`), failing,
     beside the wrapped twin, passing.
   - "payloads contain no photo key" proves nothing about pixels (B3).
   - Missing: product cap across two runs; calls per round at the maximum; a lost render job; a null-asset set
     against the sweep on a real database; a set of consent version 1 refused for `PRODUCT_PHOTOS`; approval expiring
     the set; 20-image limit at the maximum round; the worker's write-once guard; accept racing approve.
   - The fixtures come from the owner's data folder outside the repo; say which files are copied in and that a photo
     patch of the owner's product is committed with his consent.
5. **Model-written text reaches the vendor** (`uncertain`, `questions.text`, D7). Ask for Turkish, cap the length,
   forbid numbers that read as a rating, and treat it as untrusted text in the client. The vendor's sentence goes the
   other way in a delimited block: also strip control characters and cap at parse, not only in the DTO.
6. **Cost carried over from the spike assumes cache hits** ("a cached read of the photos is 0.004 USD, the first
   write 0.11", `OC-01c-layered-build.md:156`). Steps separated by a render and a 15 s tick can miss the five-minute
   cache. Put the photos first with the two cache flags, keep the downscaled bytes identical between steps, and
   re-state the per-product cost from part 4's runs through the real client.
7. **Web upload.** The evidence decoder takes baseline JPEG only, 2 MB, 25 megapixels (`OC-05` security review;
   `evidence-frames.ts:115-131`). Phone originals are HEIC or larger. Part 10 must re-encode in the browser; a 2048 px
   edge (question 3) stays under 2 MB only at moderate quality.
8. **Who may read the proxied photos.** Any user of the vendor, or only the uploader whose consent covers the set?
   Does the admin's "run history" show photos or only renders and flags? State both; OC-05 left it to OC-09.
9. **Rule 15 and gate G1.** The vendor uploads listing images and the photo set separately and names the slots
   (a stated wait for OC-08c: fine, but say it is a known departure from "nothing is shot twice"). G1 left open
   "which categories the photo route opens for" (`OC-01-results.md:134-137`); the spec opens it for every object
   product. Add a category allow-list setting or put it to the owner.
10. **Runner pace.** One step per claim on a 15 s tick adds minutes to a run of eight steps. Let a claim continue
    through steps that need no call and no worker.
11. **`GET …/photo-model` every 2.5 s** must not carry drafts or build reports; define the projection and its test
    beside the "no score, no cost" test.

---

## The seven owner questions: what each one really blocks

| # | Question | Blocks | Does not block |
| --- | --- | --- | --- |
| 1 | When an admin sees a photo model | part 9; the shape of `versions.assetId` and the run's end states in part 2b | 0, 1, 2a, 3 to 8 |
| 2 | Caps and what the vendor sees at the cap | turning the switch on (part 13); the cap text in parts 8 and 12. The contradiction 6 > 5 is a spec fix, not an owner answer | everything else (they are settings) |
| 3 | 1280 or 2048 px | nothing structural; it is one constant in 2a, but it must be answered before real sets are stored (a stored set cannot be enlarged) and before part 7's pattern check is calibrated | 0, 1, 3 |
| 4 | Start on upload or on a button | part 5's enrolment rule and part 10 | 0 to 4 |
| 5 | Accepting with an open failure | part 9's accept rule, part 12 | 0 to 8 |
| 6 | Vendor's text to the provider | part 8 going live; it is part of the wider consent text of B2, which blocks the switch in production | building anything |
| 7 | Framed product without a scan | part 6 (the else branch of D4), a text in part 10 | 0 to 5 |

Questions the spec should add: the consent text for building from photos and publishing textures made from them
(B2); no AI score or note for the admin on photo models (M4); which categories the route opens for (minor 9);
whether a size mismatch may hold a run (B6); a product cap per month or per product life (B5.1).

## Parts that can start

| Part | Now? | Condition |
| --- | --- | --- |
| 0 | **yes** | reads the spike ledger only; its result gates part 5 |
| 1a (plain moves: frame, prompts, draft diff, token estimate) | **yes** | `frame.ts` to `apps/api/src/photo-model/` (minor 2); spike and specs import from the new places; no behaviour change |
| 1b (package `photo-model`) | **yes**, after 1a | worker keeps a wrapper with today's signature; own GLB writer; measure time and memory (M5) |
| 2a (evidence purpose and upload) | **after a spec fix**, no owner answer needed | B1 and B2's per-purpose consent version written into the spec; default edge 1280 until question 3 |
| 2b (four tables) | no | rev 2 (M7, M8, B3, B4 columns) and question 1 |
| tier enum | no | moves to part 9 |
| 3 groundwork: `render.py` through the production Blender path (outputs, PNG size, timeout), measured on the server; `measureScan` reachable from a raw scan | **yes** | worker-only, no table needed; B6's raw-file decision and M6's numbers go back into the spec |
| 3 jobs that write rows | no | needs 2b |

So parts 1 to 3 cannot all start as written: 1 can, 2 and 3 only in the halves above. No owner answer is needed for
any of the work marked "yes".
