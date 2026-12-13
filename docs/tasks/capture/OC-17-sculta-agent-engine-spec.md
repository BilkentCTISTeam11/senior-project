# OC-17: the DETAILED engine, a Sculta-script agent beside the parts list (spec, draft)

Date 2026-12-13. Status: **revision 2**, after the independent architect review of 2026-12-13 (APPROVE WITH CHANGES,
conditional on F0). The changes are listed in §16. This spec changes no code.

**Line numbers.** API, worker, jobs, web and infra cites are at 7ae61496c and unchanged at the current HEAD ca6ad5eec.
While this revision was written, another agent committed its OC-16b work as ca6ad5eec. That commit touches only mobile
files (`GuidedCaptureScreen.tsx` +194/−…, `photoModel.api.ts`, `captureProduct.ts`, `PhotoModelResult.tsx`, three mobile
tests) plus the OC-16b spec and `OC-BACKLOG.md`.

- Mobile cites marked "HEAD" below are at 7ae61496c.
- At ca6ad5eec, mobile's `startPhotoModel` call is at `GuidedCaptureScreen.tsx:856`, `startPhotoModel` is at
  `photoModel.api.ts:292`, and `newestRenderUrl` is at `:379`.
- The working tree now holds only the untracked OC-16 and OC-17 specs.

Anything marked **(to verify)** has not been read or run yet.

Drafted by a planning sub-agent from the owner's decisions of 2026-12-13; orchestrated and recorded by Claude.

**Source.** The first real test of the photo model (run `db2d24fd…`, DB `oc_test_1205`, evidence
`a7cf8d83-4d7e-4cd6-9c62-18fac4120b64`, 11 photos, see `OC-16-profiled-edges-spec.md:6-15`) went wrong in two ways:

- it flattened the coffee table's scalloped apron, because the parts vocabulary cannot express it;
- it asked three size questions.

A spike that evening had Claude write a Sculta script instead. It reproduced the table (scallops, flare, pedestal) at exact
size, watertight, in 55 ms. Wood and gloss were then added as a photo swatch plus `KHR_materials_clearcoat`. The spike files
are in the session scratchpad:

- `sculta-work/gen.py` and `sehpa.forma`;
- `combo/combo.py` (texturing in Blender, spike only);
- the binary `sculta-dl/x/forma` and the release tarball `sculta-dl/forma.tgz`.

**Owner decisions (2026-12-13), restated as requirements.**

- **O1. Simple vendor flow.** The vendor shoots, taps "create 3D model", and the job runs in the background. The model
  appears in the app, and the vendor accepts it. The DETAILED engine asks no questions: uncertain things get sensible
  defaults.
  - **Launch narrowing (rev 2).** There is no charge against credits: an allow-list limits use instead (§4).
  - There is no one-line revision either: the vendor accepts, or cancels and starts again (§13). Both come after launch.
- **O2. Two engines, the vendor picks per run.** FAST is today's parts list (OC-10a, OC-16 keep improving it). DETAILED is
  the new Sculta agent. Both move forward.
- **O3. Model and effort follow difficulty.** Opus at high effort is not mandatory. A per-product budget exists
  (`PHOTO_MODEL_PRODUCT_BUDGET_USD=3` on the test stack). At launch the admin assigns plans. No payment or credit work is
  in this spec's launch set.
- **O4. Sculta (GPL-3.0-or-later) is approved as a separate server-side program only.** It is never shipped or linked.
  - Pin v0.4.6 by sha256, keep our own copy, and record the licence.
  - Fallback if the project dies: Blender (images `renoda/blender` exist). Mentioned only.
- **O5. No Blender in the new engine.** The agent checks the shape with Sculta's own preview renders. The vendor looks at
  the GLB in the app's viewer.
- **O6. Launch is 25 Dec.** §13 gives the launch set. DETAILED ships only if F0 passes by 15 Dec (16 Dec at the latest).

## 0. Rules that apply

- Workflow (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review (code, API, web, security), checks,
  local commit. No push, PR or deploy without the owner. Everything runs on the test stack first.
- Rule 22 / rule 29: no new vendor sentence is shown before the owner has read it. New sentences sit behind a new
  `*_RELEASED = false` constant on web (`apps/web/src/lib/unreadSentences.ts`). The launch set has no mobile sentence
  (§9).
- Plan rule 21: no stored JSON holds a `score` key (`run-state.ts` `hasScoreKey`). The agent's difficulty is a closed enum
  named `difficulty`, never a score.
- The vendor projection never names a model, prompt, cost or script (`vendor-projection.ts:7-8`). DETAILED keeps that.
- Paid calls only on the test stack, inside the product cap, and only after the owner says go (F0 and §12).
- New migrations must sort after `20261212160000` (main's migrations; `OC-15-launch-plan.md` §9).
- **Production enablement of DETAILED requires the sculpt sidecar (§8).** The worker's config refuses the in-worker mode in
  production.

## 1. Facts this spec builds on (verified)

**Run and steps**

- `PhotoModelRun` (`schema.prisma:3202-3283`) has no engine column.
  - `promptVersion` is per run (`:3218`).
  - `roundTasks` is the list of started calls (`:3244`).
  - `work` is the round's private state (`:3246`).
  - `PhotoModelVersion` starts at `:3287`; its `draft` is at `:3300`.
  - There is **no round-number column**. The round is identified by `round_id`; `rounds_used` counts rounds per run
    (`migration.sql:42,48`).
- Status, step, round and task limits are raw-SQL CHECKs in `20261115120000_photo_model_runs/migration.sql`:
  - step list (`:65`);
  - WAITING_WORKER only at `SCAN_MEASURE`/`RENDER` (`:72-74`);
  - the round's layer is set exactly for CORRECTION (`:84-90`);
  - `round_tasks` holds **at most 10** entries (`:92-93`);
  - `worker_failure_code` must match `^[A-Z][A-Z0-9_]{1,63}$`, with no list (`:100-103`).
- Versions:
  - `draft` and `build_report` must be JSON objects; `checks` must be an array (`:143-147`).
  - `renders` holds exactly 6 entries (`:158-159`).
  - `glb_key` must match `…/<n>/model-<sha>.glb` (`:156-157`).
  - Everything but the result and accept fields is write-once (trigger, `:314-346`).
- The state machine is in `run-state.ts`:
  - `STEP_NEXT` (`:91-105`);
  - `mayStep` (`:121-129`);
  - `waitingStatusOf` (`:134-138`);
  - `PHOTO_MODEL_WORKER_STEPS` (`:141`).
- Round kinds:
  - `PhotoModelRoundKind = 'FIRST' | 'FRAME' | 'REVISE'` (`:163`). `roundKindOf` (`:165-168`) has no engine.
  - The runner has its own `kindOf` (`photo-model.runner.ts:96`).
  - `noteCall`'s SQL derives the kind again, with a `CASE` over `round_origin`/`round_layer`/`step` that can only yield
    FIRST/FRAME/REVISE (`run-store.ts:475-490`). **A new kind is refused by that SQL** whatever the CHECK allows.
- Tasks and starts:
  - `PHOTO_MODEL_ROUND_TASKS` (`:174-178`): each task once, plus one retry after a transient fault (`mayCall`, `:192-196`;
    `PHOTO_MODEL_TASK_MAX_STARTS = 2`, `:181`).
  - `PHOTO_MODEL_ROUND_MAX_STARTS = FIRST.length × 2 = 10` (`:183`).
  - `noteCall` allows `round_tasks` up to `tasks.length × 2` (`run-store.ts:488`). So a kind with 6 tasks could reach 12,
    and the 10-entry CHECK would throw at the 11th start.
- Worker codes and effects:
  - `PHOTO_MODEL_WORKER_FAILURE_CODES` (`run-state.ts:201`) is mirrored in `packages/jobs/src/photo-model.ts:101`.
  - `workerFailureEffect` (`:296-299`): SCAN_MEASURE goes on unmeasured. Every other step fails the round.
  - `workerDeadlineEffect` (`:309-312`): re-enqueue once, then WORKER_TIMEOUT (scan: go on unmeasured).
- AI failure effects:
  - `PHOTO_MODEL_AI_FAILURES` (`:321-340`) and `aiFailureEffect` (`:367-388`).
  - `AI_MAX_TOKENS` is `FAIL`, which fails the round (`:332,384-385`).
  - `AI_INVALID_OUTPUT` is `UNUSABLE`. It gives a draft task the repair, fails a repair, and gives any other task
    `KEEP_PREVIOUS` (`:381-383`).
  - A `TRANSIENT` fault is retried after `PHOTO_MODEL_TRANSIENT_RETRY_MS` = **15 minutes** (`:262,377-379`).
- The store's worker waits are FAST-only today:
  - `waitForWorker(run, step: 'SCAN_MEASURE', …)` takes only that step (`run-store.ts:522`).
  - `enqueueAgain` hard-codes `step IN ('SCAN_MEASURE','RENDER')` (`:543`).
  - Job ids carry the wait's nonce (`waitNonce`, the deadline in base 36). For example, `photoModelJobId` gives
    `pm-scan-<runId>-<wait>-<try>` (`packages/jobs/src/photo-model.ts:69-72`).
- The runner (`photo-model.runner.ts`) lives in the **API**:
  - a 15 s tick (`runner-rules.ts:14`) claims up to 3 rows (`:15`);
  - the row lease is 480 s (`run-store.ts:19`);
  - a claim walks at most 10 steps (`MAX_HOPS`, `:85`).
  - A WAITING_WORKER row becomes claimable as soon as the worker writes `worker_result_at`, or its deadline passes
    (`run-store.ts:397-399`). It is picked up on the next tick, so it waits at most about 15 s.
  - `step()` (`:398-412`) dispatches on the step only.
  - `prepare()` (`:417-433`) sends every round after the first to `prepareRevise` or `prepareFrame`.
- Paid calls: `call()` (`photo-model.runner.ts:1120-1222`) runs D11's order:
  1. `mayCall`;
  2. `captureCeilings` look-ahead with `photoModelCallLimits(kind, task).maxTokens` (`:1136-1141`);
  3. `setStillHolds`;
  4. `mayRetryUnderCap` for a non-first task (`:1185`);
  5. `noteCall`;
  6. `ai.generate` (`:1200-1219`).
  - `ai.generate` gets feature `capture-build`, lease scope `build`, `operationId` `pm-<runId>`, the **hard-coded
    `systemPrefix: SYSTEM`** (`:1206`), and effort `options.effort ?? 'high'`.
  - Photos go first, each `Photo <i>` with a cache flag on the last one (`:1158-1164`).
  - Then `otherImages`, with the **second cache flag always on the last of them** (`:1165-1172`).
- Call limits:
  - `photoModelCallLimits(kind: 'FIRST'|'FRAME'|'REVISE', task)` (`call-limits.ts:47-50`).
  - `PhotoModelTask` is `keyof PHOTO_MODEL_CALL_LIMITS` (`:39`). A new task needs an entry there.
  - The measured limits: SHORT is 14 000 tokens / 173 s, LONG is 32 000 / 365 s (`:24-25`).
  - The LONG timing came from a measured 23 249-token answer in 242 s.

**AI client and prices**

- `AiRequest` has **no model field** (`ai.types.ts:127-170`). The model comes from `modelForFeature` (`:106-108`).
  `capture-build` runs on `AI_CAPTURE_BUILD_MODEL`, default `claude-opus-5-5` (`env.schema.ts:196`).
- Images may appear only in user messages, with at most two cache breakpoints. Only an image block can carry `cache`
  (`ai.types.ts:118-123`).
  - The system prefix is always cached (`ai.client.ts:469`).
  - The cache is `ephemeral`, which lasts **about 5 minutes** (`ai.client.capture.spec.ts:140`).
- The effort enum allows `high` only for the build features (`ai.client.ts:97-102`).
- The build lease is per vendor (`vendor:<id>:build`, `ai.client.ts:329-334`). A second call of the same vendor while one is
  in flight gets `AI_BUSY`. The runner then releases the row for 60 s, uncounted (`run-state.ts:261,375-376`).
- Prices (`ai-pricing.ts:14-36`), USD per million tokens:

  | Model | Input | Output |
  |---|---|---|
  | Haiku 5.5 | 1 | 5 |
  | Sonnet 5.5 | 2 | 10 |
  | Opus 5.5 | 4 | 20 |

  - **Sonnet is in `AI_PRICED_NOT_APPROVED`** (`:44`), so any call on it fails with `AI_MODEL_UNPRICED` (`:55-58`) until
    the owner approves it.
  - An unpriced capture model setting is only logged at start (`env.schema.ts:417-419`).
- `ai_calls` has no CHECK on `feature` (`20261107150000_ai_module_accounting/migration.sql:21-33`). A new capture feature
  needs no migration.
- Product caps:
  - `mayStartRound` holds back one revise call (0.66 USD) under the product cap (`run-state.ts:403,437-441`).
  - `mayRetryUnderCap` (`:450-452`) applies to retries.
  - One worst-case call is 1.04 USD (`:405`).

**Start, gates and UI**

- `POST /vendor/products/:id/photo-model` takes **no body** (`photo-model.controller.ts:327-344`; `start` at `:340`).
  - The web client sends `{}` (`apps/web/src/vendor/photoModel.api.ts:601-604`).
  - Mobile sends nothing (`apps/mobile/src/objectCapture/photoModel.api.ts:291-297`). It starts automatically right after
    the photo-set upload (`GuidedCaptureScreen.tsx:910-913` at 7ae61496c, `:856` at ca6ad5eec).
- Gates:
  - `PHOTO_MODEL_ENABLED` (`env.schema.ts:270`) and `PHOTO_MODEL_VENDOR_IDS` (`:276`), enforced in `assertOpen`
    (`photo-model.service.ts:172-179`);
  - the whole gate (`runner-rules.ts:73-88`).
  - The UI learns about the gates only from the GET's 403/503 (`photoModel.api.ts:541-544` web, `:101-103` mobile).
- Rounds after the first come from three places:
  - `queueCorrection` (`photo-model.service.ts:392-414`);
  - `answerQuestions` (`:419`);
  - the PHOTOS_ADDED round that `mayAppend`/`onAppended` queue when photos are added to a set a live run uses
    (`photo-set-run.guard.ts:30-37,94-106`).
- What a vendor sees for a version:
  - **Web** shows both the six renders (`PhotoModelVersionCard.tsx:135-200`) and a three.js GLB viewer, `ModelCanvas`
    (`:204-257`). The GLB is fetched only after a click (`:214`).
  - `ModelCanvas` lights with `<Stage environment="city">` (`components/catalog/ModelCanvas.tsx:56`), so clearcoat
    reflects an environment.
  - Accept needs `glbApiPath` and at least one render (`PhotoModelWorkbench.tsx:80-81`).
  - **Mobile** shows only the newest version's `front` render (`PhotoModelResult.tsx:52-75`, `newestRenderUrl`
    `photoModel.api.ts:379-385`, HEAD).
  - On mobile, accept and correct happen in the web panel inside a WebView (`PanelWebView.tsx:7`, hand-off
    `GuidedCaptureScreen.tsx:1163-1165` at HEAD). The mobile app has no native GLB viewer for versions.
- The render route checks the view against `PHOTO_MODEL_VIEWS` (`photo-model.controller.ts:426,449`). The web file regex
  allows any `[a-z_]+` view (`photoModel.api.ts:324`).
- Accept rules:
  - The requirements come from the version's check rows only. FAIL codes must be confirmed, and NOT_CHECKED layers ticked
    (`accept-rules.ts:129-139`).
  - The accept service never reads `draft`.
  - Today every version carries `SIZE_UNCHECKED`, so every accept needs a tick (`OC-15-p2…spec.md` §1).
- Vendor sentences for check rows: `checkRowSentence` (`apps/web/src/pages/vendor/photoModel/photoModelText.ts:80-84`)
  returns null for OK rows only. **Every FLAG/FAIL/NOT_CHECKED row needs a vendor sentence** under
  `version.checks.<level>.<code>`.

**Worker, files and limits**

- The worker runs from the API image: `node:22-bookworm-slim`, user 10001 (`infra/docker/api.Dockerfile:1,6,40-55`).
  - The prod worker service gets the **whole `env_file`** (`docker-compose.prod.yml:240`) and has network. Only the
    private-bucket variables are blanked (`:243-246`).
  - It has no `read_only`, `cap_drop`, `mem_limit` or `network_mode` (`:238-264`).
  - A child process under the same uid could read `/proc/<worker>/environ`.
  - The `blender` service is the hardening model (`:266-309`):
    - `network_mode: none`, `read_only`, tmpfs, `cap_drop: ALL`, `no-new-privileges`, `pids_limit`/`mem_limit`;
    - a separate uid (10002);
    - no `env_file`, and exactly one variable (`BLENDER_RUNNER_TOKEN`).
  - The blender runner is PID 1. It connects to the worker's Unix socket and speaks the H/J/S/I/R/O frame protocol
    (`infra/docker/blender-runner.py:1-35`).
  - That runner does a **process-group kill** (`:125-139`) and is non-dumpable. It sets **no rlimit** (no `resource`
    call in the file).
  - The only sha-pinned download is in `blender.Dockerfile:15-23`.
- Subprocesses in the worker are spawned with `execFile`, `timeout` and `maxBuffer` (`apps/worker/src/blender/runner.ts:60-114`):
  - a private `mkdtemp` directory, an environment whitelist, and lstat plus magic-byte output checks;
  - no process-group kill and no rlimit in TypeScript.
- **The worker never sees photos.** The textured `build.glb` is made in the API's builder thread
  (`photo-model-builder.ts:80-90`, `photo-model.runner.ts:824`), and the worker's private-bucket env is blanked.
- Worker queues (`apps/worker/src/main.ts:96-107`, `photo-model-queue.ts`):
  - The photo-model queue's Worker has concurrency `PHOTO_MODEL_WORKER_CONCURRENCY`, default 1, max 2
    (`config.ts:71`).
  - **Every job on that queue runs inside `gate.photoModel`** (`photo-model-queue.ts:109,142`). That gate waits for asset
    jobs, and the jobs share the process's one Blender line.
  - A sculpt job there would wait behind Blender renders and repair jobs.
- `@gltf-transform` 4.5.0:
  - The worker has core, extensions and functions (`apps/worker/package.json:34-36`). It writes WebP for the mobile
    derivative (`apps/worker/src/glb.ts:148-155`).
  - The API has **core only** (`apps/api/package.json:91`).
  - `KHR_materials_clearcoat` is on the allow-list (`apps/worker/src/catalog/glb-budget.ts:12`). Nothing writes it yet.
- Limits:
  - `BLUEPRINT_LIMITS.triangles` 50 000 (`packages/scene-engine/src/blueprint/contracts.ts:39`);
  - `ASSET_MAX_TRIANGLES` 50 000 and `ASSET_MAX_FILE_BYTES` 5 MiB (`apps/worker/src/config.ts:22-26`);
  - photo-model GLB 6 MiB, render 1.5 MiB, build 32 MiB (`packages/jobs/src/photo-model-keys.ts:25-31`).
  - The repo has no watertight check anywhere.
- Job model:
  - queue `photo-model`, jobs `photo-model-scan` and `photo-model-render` as a zod discriminated union
    (`packages/jobs/src/photo-model.ts:35-54`);
  - deadlines 600 s and 1500 s (`:86`);
  - the render job is `renderJob` (`apps/worker/src/photo-model-jobs.ts:348-470`): normalise, validate, Blender, then
    store the GLB and 6 PNGs and write the result once.
- Credits exist only on `origin/main` and are **not merged** into this branch (`OC-15-launch-plan.md:172-180`). The launch
  set does not use them.
- Licence records:
  - `THIRD_PARTY_NOTICES.md` uses a heading, a use sentence, then `**Name** (version): author, licence (URL). How it is
    shipped.` There is no GPL entry yet; Blender is not listed either.
  - `AGENTS.md:122` says "No GPL/AGPL dependencies in the shipped app."
- Test stack, checked read-only on 2026-12-13 with `ss -ltnp` and `/proc/<pid>/cmdline`:
  - API on 3300: pid 546542, `node --enable-source-maps …/apps/api/dist/main`, under `nest start --watch`
    (pid 546274, cwd `apps/api`). That is built code, rebuilt by the watcher.
  - Worker: `tsx watch src/main.ts` (pid 546346, cwd `apps/worker`).
  - Web on 5473.
  - Both are host processes in this worktree (also `OC-16-profiled-edges-spec.md:384-395`). The `node /app/*/dist/main.js`
    processes are other stacks' containers: never touch them.
- **Photo sets on the test stack.** Only the coffee table (evidence `a7cf8d83…`) has a real in-app photo set (architect
  review finding; **to verify read-only at F0 prep**, since `psql` is not on this host). F0 needs two more products (§12).

**Sculta `forma` 0.4.6 (run here in `docker --network none --user 10001 busybox`)**

- Usage: `forma eval [--scene] [--out F] [--render PNG] [--view quad|front|back|right|left|top|iso] [--size 512]
  [--strict] [--no-fs] [--json] [file|-]`. Exit codes: 0 ok, 1 script or I/O error, 2 bad usage, 3 strict manifold check
  failed (`forma --help`).
- `--json` prints one observation:
  - `ok`, `elapsed_ms`;
  - per part: `tris`, `watertight`, `non_manifold_edges`, `boundary_edges`, `components`, `volume`, `bbox_min/max`,
    `size`;
  - `warnings` and a `text` summary (`WT=ok NM=0 …`).
  - On failure it prints `{"ok":false,"error":"line 7: invariant violation … extend cutter/overlap by +1.000 or nudge
    seam slightly"}`. That is a usable repair hint.
- `--no-fs` blocks script file access (`load("/etc/passwd")` → "filesystem import disabled in sandboxed mode", exit 1).
  CLI `--out`/`--render` still write.
- The spike script (`sehpa.forma`) evaluates in 55 ms: 3 parts, 1 806 triangles, all `WT=ok NM=0`.
  - glTF material names (`walnut_gloss`, `champagne`) and node names (`top`, `column`, `foot`) survive in the GLB.
  - No UVs are exported (attributes are only `POSITION` and `NORMAL`).
  - The renders are flat-coloured studio views of the `mat()` colours (the `quad.png` spike).
- `forma spec` is 1 536 bytes. The five `--topic` texts total about 2.9 KB. The whole language fits in the system prompt.
- **The release tarball holds only the binary.** `tar tzvf forma.tgz` lists one entry, `forma` (3 162 984 bytes, built
  2026-12-07). It has **no LICENSE and no source**.
  - The upstream README says the whole project is `GPL-3.0-or-later`, with no separate licence for the docs. So the
    `forma spec` and `--topic` texts are GPL-3.0-or-later too.
- **What the spike did NOT prove.** `sehpa.forma` was generated by a Python helper (`gen.py`) that used `min`, `**` and
  branches.
  - Forma-Pipe has `def`, list comprehensions and `sin/cos/abs/sqrt`. It has **no `min`/`max`, no conditional expression,
    no `**`, and no list concatenation** (each was tried; each is a parse or "unknown function" error).
  - Without list `+`, a comprehension cannot append the closing points that turn an arch curve into a closed profile.
    Four quick tries that used the curve alone produced pinched polygons and failed the strict check. That says nothing
    against comprehensions as such.
  - **The proven path is a literal closed point list**, which `sehpa.forma` uses and which passes. The prompt prescribes
    it (§5.1).
  - Whether the model writes such a list well, from photos, without a helper, and **on products it was not tuned on**, is
    **unproven**. **F0 is a paid feasibility test of exactly this (§12), and it gates everything.**
- **Axes (checked with an asymmetric 800×300×500 mm box, mark at −Y).**
  - Forma X becomes glTF X (width), Forma Z becomes glTF +Y (height), and Forma −Y becomes glTF +Z (the front).
  - The `front` view looks from −Y, so a part at Forma −Y faces the camera.
  - That matches the legacy convention (front +Z), so the script convention is "front faces −Y". The GLB carries no node
    transforms.

## 2. Decisions

1. **Where the loop runs.** Paid calls stay in the **API runner**: the ledger, leases, ceilings, `setStillHolds`,
   `noteCall` and the photos are all there. `forma` runs on the worker side: in a sidecar in production, or in-worker on
   the test stack (§8).
   - Each turn goes: API step `SCULPT` (one call) → worker job `photo-model-sculpt` on its own queue (run the script, about
     1 s) → API.
   - This is the existing WAITING_WORKER pattern (`run-store.ts:397-399`).
   - Wall time per turn is the call (30–365 s) plus at most a 15 s tick plus the job. At most 6 turns, so about 4–20
     minutes per round. That suits a background job.
   - `forma` never runs in the API process or container, because it executes model-written input.
2. **Stateless turns.** Each call carries:
   - the photos (the cached prefix, the same bytes each turn);
   - the system prompt (cached);
   - the product facts;
   - the **previous script**, its JSON observation and its one quad preview.

   Nothing accumulates. The request stays bounded, and `work` holds only the last script and observation.
3. **Engine is a per-run column.** It is fixed at start and never changes inside a run. Old rows are `FAST`.
4. **At launch, no AI client change.** DETAILED calls use the existing feature `capture-build`: its model setting (Opus),
   the `build` lease, the build ceiling, and its 32 000-token cap.
   - Tiering at launch is **effort and output cap only**. `call()` already takes the effort (`photo-model.runner.ts:1208`).
   - The changes to `call()` itself are in §5.0.
   - A per-tier model (a closed `modelTier` on `AiRequest`) is part L2, after a measurement and the owner's approval
     (§5.4).
5. **Texturing happens in the API**, in the builder thread, with `@gltf-transform`. At launch that is **colour and
   clearcoat only**: no photo swatch, no UVs (§7). The worker only runs scripts, renders and validates. It never sees a
   photo.
6. **Renders for DETAILED come from `forma`.** There are six views (`front`, `right`, `back`, `left`, `top`, `iso`),
   flat-coloured from the `mat()` colours.
   - The six-entry CHECK still holds.
   - `front` keeps the mobile result working unchanged.
   - The vendor judges the model in the GLB viewer (O5). Web opens the viewer by default for DETAILED (§9).
7. **Size: the loop fits the declared size; it does not verify it.** The final script's bounding box is checked against
   the declared size inside the loop, and a version is written only when it fits (§6).
   - That check is circular: the model was given the same numbers. It proves the model obeys the declared size, not that
     the declared size is right.
   - So the version's `SIZE_MEASURED` row is `independent: 'no'`.
   - Whether accept still needs the size tick is an **owner policy choice** (§14 decision 4). Proposed: keep FAST's
     `SIZE_UNCHECKED` row and tick.
8. **No revision on DETAILED at launch.** These are refused in the API, fail-closed, not only hidden in the UI:
   - `/corrections` and `/answers` on a DETAILED run;
   - photos added to the set of a live DETAILED run.

   A database CHECK backs this up (§3). The runner also refuses a non-FIRST DETAILED round at PREPARE. The vendor accepts,
   or cancels and starts again (FAST or DETAILED, within the caps). Revision text is post-launch work (R1, §13).
9. **One colour source.** The script's `mat()` sets colour, roughness and metallic, for both the renders and the GLB. The
   JSON material plan adds only the clearcoat, so the renders and the GLB cannot disagree on colour.
10. **No questions.** DETAILED writes no `photo_model_questions` rows. If the agent cannot settle a doubt, it picks the
    sensible default and lists the choice in `assumptions`. Those are stored and shown to the admin, never to the vendor at
    launch.
11. **No vendor-facing FLAG at launch.** Every DETAILED check is either loop-must-pass (a version is written only when it
    holds), or admin-only in `build_report`. So a READY DETAILED version carries only OK rows and, if the owner keeps it
    (decision 7), FAST's existing `SIZE_UNCHECKED` NOT_CHECKED row. That row behaves exactly as on FAST today: it adds a
    tick, does not change `band` (`vendorBand`, `packages/photo-model/src/checks/table.ts:302-306`), and its rewritten
    sentence stays behind `PHOTO_ROUTE_SIZE_SENTENCE_RELEASED = false` (`apps/web/src/lib/unreadSentences.ts:29`). No new
    check sentence is needed.

## 3. Data model (P1)

Migration `20261214100000_photo_model_engine` (after 20261212160000; it must be renamed again if main moves past it):

```sql
ALTER TABLE photo_model_runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'FAST'
  CONSTRAINT photo_model_runs_engine_check CHECK (engine IN ('FAST', 'DETAILED'));
-- steps: add SCULPT (API, a paid call), SCULPT_RUN (worker), FINISH (API, texturing + checks + version)
ALTER TABLE photo_model_runs DROP CONSTRAINT photo_model_runs_step_check, ADD CONSTRAINT photo_model_runs_step_check CHECK (step IN
  ('PREPARE','SCAN_MEASURE','SIZE_QUESTION','DRAFT','REVISE','BUILD','FIX','FRAME','RENDER','READY','SCULPT','SCULPT_RUN','FINISH'));
-- WAITING_WORKER also at SCULPT_RUN: re-create photo_model_runs_waiting_worker_check with
--   step IN ('SCAN_MEASURE','RENDER','SCULPT_RUN')
-- Fix 1 (rev 2): a SCULPT round has 6 tasks, each started at most twice, so up to 12 entries.
ALTER TABLE photo_model_runs DROP CONSTRAINT photo_model_runs_round_tasks_check, ADD CONSTRAINT photo_model_runs_round_tasks_check CHECK (
  CASE WHEN jsonb_typeof(round_tasks) <> 'array' THEN false ELSE jsonb_array_length(round_tasks) <= 12 END);
-- Launch backstop for decision 8: a DETAILED run holds only FIRST rounds. Dropped by the revision part (R1).
ALTER TABLE photo_model_runs ADD CONSTRAINT photo_model_runs_detailed_round_check CHECK (
  engine = 'FAST' OR round_origin IS NULL OR round_origin = 'FIRST');
ALTER TABLE photo_model_versions ADD COLUMN engine TEXT NOT NULL DEFAULT 'FAST'
  CONSTRAINT photo_model_versions_engine_check CHECK (engine IN ('FAST', 'DETAILED')),
  ADD COLUMN script TEXT NULL
  CONSTRAINT photo_model_versions_script_check CHECK ((script IS NULL) = (engine = 'FAST') AND octet_length(script) <= 65536);
-- write-once trigger: CREATE OR REPLACE the function adding  OR NEW.engine IS DISTINCT FROM OLD.engine
--   OR NEW.script IS DISTINCT FROM OLD.script  to the first IF (migration.sql:316-320)
```

- **Fix 1, the choice.** We raise the CHECK to 12 rather than add a separate total-starts guard in `mayCall`/`noteCall`.
  - The store already bounds each kind at `tasks.length × 2`, so the CHECK is the matching backstop.
  - `PHOTO_MODEL_ROUND_MAX_STARTS` becomes the max over kinds (12).
  - A unit test reads the migration's number and compares it with the constant.
  - Cost is bounded by the round budget (§5.5), not by the entry count.
- `schema.prisma`:
  - `engine String @default("FAST")` on `PhotoModelRun`, beside `promptVersion` (`:3218`).
  - On `PhotoModelVersion`: `engine` and `script String?`, beside `draft` (`:3300`).
- `run-state.ts`:
  - `PHOTO_MODEL_ENGINES = ['FAST','DETAILED']`;
  - add the steps to `PHOTO_MODEL_STEPS` (`:75`);
  - `STEP_NEXT` (`:91-105`) for the DETAILED path: `PREPARE→SCULPT`, `SCULPT→SCULPT_RUN`, `SCULPT_RUN→SCULPT|FINISH`,
    `FINISH→RENDER`;
  - `mayStep` (`:121`) gains the engine. It refuses the DETAILED steps on a FAST run and the FAST steps on a DETAILED run;
  - `waitingStatusOf` (`:134`) and `PHOTO_MODEL_WORKER_STEPS` (`:141`) gain `SCULPT_RUN`.
- Round kind and tasks:
  - `PhotoModelRoundKind` gains `'SCULPT'`, with tasks `['turn1',…,'turn6']` in `PHOTO_MODEL_ROUND_TASKS` (`:174`).
  - **Three places derive the kind, and all three gain the engine:**
    - `roundKindOf(round, frameConditionHolds, engine)` (`:165`): `engine === 'DETAILED'` gives `SCULPT`;
    - the runner's `kindOf` (`photo-model.runner.ts:96`);
    - the `CASE` in `noteCall`'s SQL (`run-store.ts:487`): `CASE WHEN engine = 'DETAILED' THEN 'SCULPT' WHEN …`.
  - A unit test runs one table of (engine, origin, layer, step) rows through `roundKindOf` and `kindOf` and checks the
    same answer. The store test checks the SQL case on the same rows.
- **The draft column on a DETAILED version** holds the agent's material plan and evidence:
  - `{engine:'DETAILED', materials:[…], evidence:[…], assumptions:[…], difficulty}`;
  - all keys are closed and validated, with no `score`.
  - `build_report` holds the turn log (per turn: model, effort, tier, tokens, exit code, part count, triangles, size
    delta, the first 300 characters of any error) and the admin-only notes (§6). `frame` is null.
- **The script is the editable source.** It is stored on the version (`script`), and written once like the draft. The
  admin projection may show it. The vendor projection never does.
- Old rows parse unchanged: `engine` defaults to `FAST`, `script` is null, and no FAST path reads the new columns.
- **Storage keys** (`packages/jobs/src/photo-model-keys.ts`, and the API copy `storage-keys.ts`). There is no round-number
  column, so turn files are keyed by the row's **`round_id`** (a UUID, present while the round runs). Everything stays under
  the run prefix, so the purge takes it:
  - `review/photo-model/<runId>/t/<roundId>/<turn>/script.forma`, written by the API;
  - `…/t/<roundId>/<turn>/out.glb`, `…/preview.png` (quad, 1024 px) and `…/observation.json`, written by the worker;
  - the final version's `…/<n>/build.glb` as today, plus `…/<n>/script.forma`. The API writes both at FINISH, and the
    DETAILED render job reads the script;
  - renders `…/<n>/<sha>-<view>.png` with the DETAILED view names.
  - `parsePhotoModelKey` (`:68`) gains the `t/` and `script.forma` forms.
  - `parseRenders` (`:91`) takes the engine and checks against `PHOTO_MODEL_VIEWS` or the new
    `PHOTO_MODEL_DETAILED_VIEWS`. `photo-model.controller.ts:449` accepts either list for a version of that engine.
- **Storage methods**, each one checking its key with `parsePhotoModelKey` against the run, round and turn (or n):
  - API `StorageService` gains `putPhotoModelTurnScript`,
    `getPhotoModelTurnOutput(runId, roundId, turn, 'glb'|'png'|'json')` and `putPhotoModelScript` (beside
    `putPhotoModelBuild`, `photo-model.runner.ts:824`).
  - Worker deps (`apps/worker/src/photo-model-wiring.ts:19-23`, today `getBuild` and `putObject`) gain `getTurnScript`
    and `getVersionScript`. Outputs go through the existing `putObject`, with key checks.
  - The worker still reads no photo.

## 4. API: start, gates, refusals (P1)

- **Start body.** New DTO `StartPhotoModelBody { engine?: 'FAST' | 'DETAILED' }`, strict (unknown keys give 400
  `VALIDATION_FAILED`).
  - It goes on `start()` (`photo-model.controller.ts:340`), then `PhotoModelService.start` (`photo-model.service.ts:211`),
    then `runs.enrol` (`run-store.ts:334`). The INSERT at `:356` gets `engine`.
  - The default when the field is missing is `FAST`, so today's web `{}` and mobile no-body keep working.
  - `promptVersion` is `sc-1` for DETAILED.
- **Gates**, all env, checked by `assertOpen('start')` for a DETAILED start, in this order after the existing ones:
  - `PHOTO_MODEL_DETAILED_ENABLED` (bool, default false) → 409 `PHOTO_MODEL_ENGINE_UNAVAILABLE`.
  - `PHOTO_MODEL_DETAILED_VENDOR_IDS` (UUID list, **default empty, which means nobody**) → 409
    `PHOTO_MODEL_ENGINE_UNAVAILABLE`. This allow-list replaces credits at launch. The admin adds a vendor by env.
  - No separate DETAILED pause flag. The worker answers a sculpt job with `SCULPT_UNAVAILABLE` when its boot check failed
    (§8).
    - The runner then sets a new `PhotoModelPause.pauseDetailedStarts(ms)` (`photo-model.pause.ts`, next to `pauseStarts`,
      `:15`).
    - While it is paused, a DETAILED start gives 503 `PHOTO_MODEL_ENGINE_UNAVAILABLE`, and the GET leaves `DETAILED` out
      of `engines`. FAST starts are not paused.
- **The GET adds `engines: ('FAST'|'DETAILED')[]`** to `VendorPhotoModelView` (`vendor-projection.ts:354-362`): the engines
  this vendor may start now. `VendorRunView` and `VendorVersionView` get `engine`. That is a closed enum, not a model name.
- **Refusals on a DETAILED run** (decision 8). All are checked before anything is queued:
  - `queueCorrection` (`photo-model.service.ts:392`) → 409 `PHOTO_MODEL_ENGINE_NO_REVISION`;
  - `answerQuestions` (`:419`) → the same 409;
  - `mayAppend` (`photo-set-run.guard.ts:30-37`) on a set whose live run is DETAILED → the same 409, so the photos are not
    added.
  - The web hides the controls, so a vendor reaches these only through an old client or mobile's append on a product that
    has a web-started DETAILED run. The client's generic error line covers that; no new sentence.
  - The CHECK in §3 is the backstop.
- **Cancel and start again.** The existing cancel (`photo-model.service.ts:284`) then start works for either engine. The
  product caps count both (**to verify** in P1 that `start` after `cancel` is allowed within the caps).

## 5. The agent loop (P3)

**5.0 Changes to `call()` and the round plumbing (fix 5)**

`call()` cannot serve DETAILED unchanged. P3 makes these changes, each with a unit test:

1. **System prompt.** `call()` gains `options.systemPrefix?: string`. It defaults to `SYSTEM`; DETAILED passes
   `SCULPT_SYSTEM`. The hard-coded `systemPrefix: SYSTEM` (`photo-model.runner.ts:1206`) reads the option.
2. **Limits.**
   - `call-limits.ts` gains the tasks `turn1`…`turn6` in `PHOTO_MODEL_CALL_LIMITS`, so they belong to `PhotoModelTask`.
   - It gains `SCULPT_TIER_LIMITS = { LITE: {16 000, 240 s}, STANDARD: {24 000, 300 s}, HARD: {32 000, 365 s} }`.
   - `photoModelCallLimits(kind, task, tier?)` accepts `kind: 'SCULPT'` and returns the tier's limits.
   - `call()` takes `options.tier`, so the `captureCeilings` look-ahead (`:1136-1141`) and `maxTokens` use the same
     number.
3. **Cache flags.** Each `OtherImage` gets `cache?: boolean`. Today's default stays "the last one is cached". The sculpt
   preview passes `cache: false`.
   - So a sculpt call has exactly one image breakpoint: the last photo. The system prefix is cached by the client anyway.
   - The preview changes every turn and is never cached.
4. **First task.** `firstTaskOf('SCULPT')` is `turn1`. So the in-call `mayRetryUnderCap` check (`:1185`) applies to turns
   2–6, which is the product-cap stop rule.
5. **Dispatch.**
   - `step()` (`:398`) gains `SCULPT`, `SCULPT_RUN` and `FINISH`. A FAST step on a DETAILED run fails
     `ROUND_NOT_SUPPORTED`, and the reverse too.
   - `prepare()` (`:417`) checks the engine **first**, before the `origin !== 'FIRST'` branch (`:422-433`). A DETAILED run
     goes to `prepareSculpt`, so it never reaches `prepareRevise`/`prepareFrame`.
   - A DETAILED round that is not FIRST fails `ROUND_NOT_SUPPORTED` there (defence behind §4 and the CHECK).
   - `ClaimedRun` gains `engine` (the claim's SELECT, `run-store.ts:176`).
6. **Store waits (fix 3).**
   - `waitForWorker`'s step type becomes `'SCAN_MEASURE' | 'SCULPT_RUN'` (`run-store.ts:522`). It still checks
     `mayStep`, now with the engine.
   - `enqueueAgain`'s SQL list becomes `step IN ('SCAN_MEASURE','RENDER','SCULPT_RUN')` (`:543`).
   - The sculpt job id is `pm-sculpt-<runId>-<wait>-<try>` from `photoModelJobId`, with `wait` (the nonce) in the payload,
     like the scan job. So a later turn's wait, or a re-enqueue, is a new job, and a doubled enqueue of one try is not.
7. **Failure codes (fix 3).**
   - `SCULPT_UNAVAILABLE` is added to both worker lists: `run-state.ts:201` and `packages/jobs/src/photo-model.ts:101`.
     Nothing else is added: a forma timeout, an output over its cap or an rlimit kill is not a job failure (§8).
   - `workerFailureEffect` (`:296-299`) gains a `SCULPT_RUN` branch. `SCULPT_UNAVAILABLE` gives
     `FAIL_ROUND` with a new `pauseDetailedMs` (30 minutes): the DETAILED starts are paused, never all enrolment. Any other
     code fails the round as today.
   - `workerDeadlineEffect` (`:309-312`) at `SCULPT_RUN` re-enqueues once, then fails `WORKER_TIMEOUT`.
   - In both cases, a round that already has a `best` turn goes to `FINISH` with it instead of failing.
   - **The DETAILED render** (`RENDER` on a DETAILED version) follows the same rules on its own job:
     - the deadline's re-enqueue (`enqueueAgain`, then the enqueue) sends `photo-model-sculpt-render` to the sculpt queue,
       with its 300 s deadline, never `photo-model-render`;
     - `SCULPT_UNAVAILABLE` from that job fails the round and pauses DETAILED starts, like `BLENDER_UNAVAILABLE` today;
     - the RENDER branch of `workerFailureEffect` reads the run's engine for this.
8. **Finishing with `best` (`keep`).** Every sculpt call after turn 1 passes `keep: true` to `call()`. Otherwise `call()`
   ends the round itself:
   - on `PRODUCT_CAPPED` (`:1185`, and `noteCall`'s capped answer);
   - in `afterFailedCall` (`:1229`) on a refusal, a truncation or a second transient fault.

   With `keep`, these come back as `failed`, and the sculpt step applies §5.3: FINISH with `best`, or the next turn, or the
   round's failure. Turn 1 passes `keep: false`, since there is no `best` yet.

**Steps of a DETAILED round** (new runner methods):

1. **PREPARE** (`prepareSculpt`, reusing the FIRST checks at `:434-461`):
   - photo plan as today (`pickCallImages`, `CALL_PHOTO_EDGES`);
   - the slot check and the size check;
   - then `SCULPT`, with `work = {photoPlan, turn: 0, best: null, last: null, tier, spentMicroUsd: 0}`.
2. **SCULPT**: one paid call `turn<k+1>` through `call()`, with the tier's effort and limits.
   - The answer is parsed strictly (§5.2).
   - An unreadable answer or a sculpt-specific AI failure becomes a failed-turn observation, by the table in §5.3.
   - The script is written to `t/<roundId>/<turn>/script.forma`, and `work.last` is set.
   - `waitForWorker(run, 'SCULPT_RUN', 120)` follows, then `photo-model-sculpt` is enqueued on the sculpt queue.
3. **SCULPT_RUN** (back from the worker): read `observation.json` and the preview, then run the **loop checks** (§6) on
   the observation.
   - Passing checks with `done:true` in the answer → `FINISH`.
   - Passing checks with `done:false` → keep it as `best`, then `SCULPT` while turns and budget remain, else `FINISH` with
     `best`.
   - Failing checks → `SCULPT` while turns and budget remain.
   - Otherwise `FINISH` with `best`, or fail `DRAFT_UNUSABLE` when there is no `best`.
4. **FINISH** (builder thread, §7):
   - set colour and clearcoat on `best`'s GLB;
   - write the checks, `build.glb`, `script.forma` and the version (`engine`, `script`, draft = the material plan);
   - then enqueue `photo-model-sculpt-render` on the sculpt queue → `RENDER`.

**5.1 Prompt** (`apps/api/src/photo-model/sculpt-prompts.ts`, new; version `sc-1`)

- **System** (cached):
  - the role (a furniture modeller writing one Forma-Pipe script for a room planner);
  - the full `forma spec` text plus the five topics. These are read from the vendored data file
    `infra/vendor/forma/spec-0.4.6.txt` (GPL-3.0-or-later, §10), not pasted into TypeScript. A unit test compares it with
    the pinned binary's output.
  - the conventions:
    - `units("mm")`; Z up; the product's front faces −Y; the footprint is centred on X/Y; the lowest point at z=0;
    - every part named, and one `mat()` per real material;
    - `--scene` exports all parts.
  - the language limits found in §1: no `min`/`max`, no conditional, no `**`, no list `+`.
    - Write shaped edges as **literal closed point lists** (the curve plus its closing points).
    - Use at most about 48 points per curve; the stated cap keeps the answer inside the token limits (§5.4).
    - Overlap cutters by ≥ 1 mm, and never leave a cut face coplanar.
  - **one worked example: a hand-written fourth object**, a small bench with a quarter-round seat edge (literal closed
    point list) and four legs.
    - It is **none of the F0 products** and not the coffee table. No scallop, pedestal or lathe profile is shown.
    - `sehpa.forma` stays a unit-test fixture only and never enters the prompt.
  - colour, roughness and metallic only in `mat()` (decision 9);
  - the triangle budget (≤ 40 000, leaving room under 50 000);
  - the rules:
    - "model only what is visible in at least two photos; list for each part the photos that show it";
    - "when unsure, choose the common construction and record it in `assumptions`";
    - "never ask the vendor".
  - the answer schema (§5.2).
- **User**, in this order:
  - photos `Photo <i>`, with the cache flag on the last;
  - the product facts:
    - name and category;
    - the declared size W×D×H in mm (`product.width/depth/height`);
    - the vendor's `materials` and `colours` lists as hints (`schema.prisma:842-843`);
  - from turn 2:
    - `Previous script:` plus the text;
    - `Result:` plus the observation reduced to a fixed shape: per part `tris, WT, NM, B, size, bbox`; the totals; the size
      delta per axis against the declared size; `error`; `warnings` cut to 600 characters;
    - the quad preview PNG, never cached (§5.0 item 3);
  - the task line: "write the whole script again; set done when the result matches the photos".

**5.2 Answer** (plain JSON, read like the build answers; no structured output, because scripts can be long):

```json
{ "script": "units(\"mm\")\n…", "done": false, "difficulty": "SIMPLE|MEDIUM|COMPLEX",
  "materials": [{ "name": "walnut_gloss", "clearcoat": { "factor": 1, "roughness": 0.05 } | null }],
  "evidence": [{ "part": "top", "photos": [0, 4, 9] }], "assumptions": ["back panel assumed plain (not visible)"] }
```

- `script` ≤ 64 KiB.
- `materials[].name` must match a `mat()` name in the script, ≤ 16 materials (`BLUEPRINT_LIMITS.materials`). There is no
  `swatch` key at launch; it comes back with L3.
- Photo indices must be photos of the set.
- `assumptions` ≤ 5 × 160 characters, control-stripped with `cleanSentence` (`correction.ts:40`).

**5.3 Turns, stop rule and failures**

- At most **6 turns** per round (`PHOTO_MODEL_SCULPT_MAX_TURNS`, env, 1–6).
- The loop stops:
  - at the first passing turn that says `done`;
  - when turns run out, at the last passing turn (`best`);
  - when the round budget (§5.5) or `mayRetryUnderCap` (the product cap) fails: with `best` → FINISH, without →
    `PRODUCT_CAPPED`;
  - when a turn's script is byte-identical to the previous one (no progress), the same way.
- **Failure table for sculpt turns (fix 4).** `aiFailureEffect` (`run-state.ts:367`) gains a `kind === 'SCULPT'` branch,
  `PHOTO_MODEL_SCULPT_AI_EFFECTS`, checked first. A new `AiErrorCode` fails to compile until it has a row there too.

  | AI row | Today (FAST) | SCULPT turn |
  |---|---|---|
  | `UNUSABLE` (`AI_INVALID_OUTPUT`), or our parser refuses the answer | repair / `KEEP_PREVIOUS` | new effect `NEXT_TURN`, observation `{ok:false, error:'ANSWER_UNREADABLE'}`. The next turn is the repair; there is no repair task. |
  | `FAIL` for `AI_MAX_TOKENS` (billed) | fail round | `NEXT_TURN`, observation `{ok:false, error:'ANSWER_TRUNCATED'}`, tier raised one step (up to HARD), and the line "your last answer was cut off; use fewer points per curve". A second truncation at HARD → FINISH with `best`, else `DRAFT_UNUSABLE`. |
  | `FAIL` for `AI_REFUSAL` or `AI_INPUT_TOO_LARGE` | fail round | FINISH with `best` if any, else fail the round with the code |
  | `TRANSIENT` | retry once after 15 min | the same; a second fault → FINISH with `best`, else fail the round |
  | `BUDGET`, `BUSY`, `CONFIGURATION` | as today | as today |

  - `NEXT_TURN` uses the next task (`turn<k+1>`), so it counts against the 6 turns.
  - When no turn is left, it ends like the last row of the stop rule.

**5.4 Model and effort by difficulty**

| Signal | When | Use |
|---|---|---|
| Category, slot count, `materials` count | before turn 1 | starting tier |
| Previous FAST version of the product with `BUILDER`/`DETAIL` FAIL rows | before turn 1 | raise the tier |
| `difficulty` in the answer, part count, script length, triangles | after turn 1 | tier for turns 2+ |
| Strict failures in a row (exit 3), or a truncated answer | after each turn | raise the tier once |

- **Launch:** the tiers map to effort and output cap on the one build model (Opus, `capture-build`):
  - `LITE` = `medium`, 16 000 max tokens, 240 s;
  - `STANDARD` = `high`, 24 000, 300 s;
  - `HARD` = `high`, 32 000 (the feature cap), 365 s (LONG's measured timing).
- **Sizing (fix 4).** Literal point lists are long. Each turn's output is:
  - the script: a point is about 10 tokens, so a 48-point curve is about 0.5 k and a product with 6–10 curves is
    5–8 k tokens;
  - plus about 10 % for the JSON string escaping;
  - plus thinking at `high` (8–15 k).

  So STANDARD gets 24 k and HARD gets the 32 k cap. All three timeouts stay inside the 400 s `build` lease less 5 s.
- Only Opus is usable for now. Sonnet is priced but not approved (`ai-pricing.ts:44`). Haiku has never been measured
  writing CSG.
- **L2 (after launch):** a model per tier.
  - `AiRequest.modelTier?` is allowed only for `capture-build` calls of a DETAILED run.
  - `modelForFeature` (`ai.types.ts:106`) reads `AI_CAPTURE_SCULPT_MODEL_LITE|STANDARD|HARD`, default Opus.
  - `assertAiModelPriced` (`ai.client.ts:318-319`) keeps an unapproved model failing closed.
  - Sonnet needs the owner to remove it from `AI_PRICED_NOT_APPROVED`.

**5.5 Limits and cost caps**

- The tier limits are provisional until F0 re-measures them by `call-limits.ts`'s own rule (1.5× the longest call, 1.25×
  the most tokens).
- **Cost estimate (fix 7: the image tokens; fix 4: the cache).** Assumptions: Opus at 4 / 20 USD per million tokens,
  cache write 1.25×, cache read 0.1×. 11 photos at 1568 px are about **27 k image tokens** (about 2.4–2.5 k each). With the
  system prompt, the cached prefix is about 33 k tokens.
  - **Turn 1:** about 0.17 USD cache write plus about 0.24 USD output (12 k tokens incl. thinking), so about **0.40 USD**.
  - **Later turns:**
    - cache read about 0.01 USD;
    - uncached input about 0.05 USD (script 8 k, observation, preview about 1.4 k);
    - output 0.24–0.64 USD;
    - so about **0.30 USD** at STANDARD and up to **0.70 USD** at HARD.
  - **Rounds:** a pass in 3 turns is about 1.0 USD. A 6-turn worst round at STANDARD is about 1.9 USD.
  - **Cold cache.** The 5-minute ephemeral cache survives a turn only if the next call starts within 5 minutes. Then the
    next call reads the photos instead of writing them again, and the read refreshes the cache.
    - A turn is the call plus at most a 15 s tick plus about 1 s of job. A 300–365 s call (STANDARD/HARD) lets it expire.
    - The 15-minute transient retry, a budget wait, or a 60 s busy wait behind a long call do too.
    - Each cold turn pays the write again (+0.17 USD).
- **Caps.**
  - New env `PHOTO_MODEL_DETAILED_ROUND_BUDGET_USD` (default 2) stops the loop early when the round's booked spend would
    pass it.
  - The round's spend is `work.spentMicroUsd`, summed from each `AiResult` and from the worst-case booking of a failed
    billed call. That needs no ledger time filter.
  - The product cap is unchanged (3 USD on test, 6 by default).
- **Reserve and worst call.**
  - `mayStartRound`'s reserve (0.66 USD) is below one HARD turn's worst case (32 k × 20 = 0.64 plus about 0.23 USD write,
    so about 0.87 USD). That is still under `PHOTO_MODEL_CALL_WORST_MICRO_USD` (1.04).
  - So a product can end at most one call over its cap. That is today's accepted rule (`photo-model.runner.ts:1182-1185`).

## 6. Checks (P3 loop checks, P4 version rows)

The loop checks are pure, in `sculpt-checks.ts`, and run on the observation:

| Check | Rule | On fail |
|---|---|---|
| Ran | `ok:true`, exit 0 | feed `error` back |
| Watertight | every part `watertight`, `non_manifold_edges=0`, `boundary_edges=0` (strict already enforces this; checked again) | feed back |
| Size | scene bbox (union of parts) vs declared W×D×H (X=width, Y=depth, Z=height), each axis within max(10 mm, 2 %) | feed back the deltas |
| On floor, centred | min z within ±1 mm of 0; X/Y centre within ±5 mm | feed back |
| Triangles | Σ `tris` ≤ 50 000 (`BLUEPRINT_LIMITS.triangles`) | feed back |
| Parts | 1–64 named parts; no part thinner than 1 mm on an axis; no part with `components` > 8 | feed back |
| Evidence | every part in `evidence` with ≥ 2 distinct valid photo indices; every evidence part exists | feed back ("model only what two photos show") |
| Materials | every `mat()` name has a `materials` entry, and the reverse | feed back |

- **All of these are must-pass** (decision 11). A version is written only when every one held on the chosen turn.
- **"Visible in two photos" can only be partly checked.** Code checks that the agent claimed two photos for every part and
  that the indices exist. Whether the photos really show the part is the agent's self-check, plus the vendor's look.
- **Floating parts.** `forma lint --report-disjoint --json` lists DISJOINT pairs **(to verify the JSON shape)**. A part
  disjoint from all the others (floor contact aside) is fed back once.
  - If it remains, the turn still passes. It is recorded **admin-only** in `build_report.notes` as `PART_FLOATS`, never as
    a check row.

Version rows (`CheckRow`, `packages/photo-model/src/checks/table.ts:104`). The new codes `SIZE_MEASURED` and `WATERTIGHT`
are added to `CheckCode` (`:84-104`). All the rows are OK:

- `SIZE_MEASURED`: layer `size`, OK, **`independent: 'no'`**, `detail: {declared, model}` in mm. It records the fit to the
  declared size; it is not an independent measurement (decision 7).
- `WATERTIGHT`: layer `structure`, OK.
- `TRIANGLE_BUDGET`: OK (a version is never written otherwise).
- `GLB_VALIDATION`, from the render job as today.
- **Size tick, the owner's policy choice (§14 decision 4).**
  - **Proposed:** also write FAST's existing `SIZE_UNCHECKED` NOT_CHECKED row. Accept then needs the same size tick as
    FAST, with today's sentence and UI.
  - **Alternative:** drop it. Accept is then one tap with an empty body, and nothing ever confirms the declared size.

There is no `EVIDENCE_TWO_PHOTOS` row and no FLAG row of any kind. A READY DETAILED version never carries a FAIL row, so
`band` is `GOOD`.

**How failures show.** A round with no passing turn fails with `DRAFT_UNUSABLE` (existing code and vendor sentence).
`PRODUCT_CAPPED`, `INTERRUPTED`, `WORKER_TIMEOUT` and the AI codes are existing codes too. The vendor sees the failed line
and "start again" (OC-16b's retry). The one new code is `SCULPT_UNAVAILABLE`. It maps to the existing "temporarily
unavailable" sentence, so no new sentence is needed (**to verify** the mapping in `photoModelText.ts` in P5).

## 7. Materials and the GLB (P4: colour and clearcoat only)

In the API builder thread (`photo-model-builder.ts:80-90` gets a second task `finish`):

1. Read `best`'s `out.glb` from storage (≤ 16 MiB). Open it with `@gltf-transform/core`, and add
   `@gltf-transform/extensions` 4.5.0 to `apps/api` (MIT, the worker's version). `functions` is not needed without UVs.
2. For each material entry, find the glTF material by name. Colour, roughness and metallic stay as `mat()` wrote them
   (decision 9).
3. With `clearcoat`, add `KHRMaterialsClearcoat`, with the factor and roughness clamped to [0,1].
4. **No swatch and no UVs at launch.**
   - The swatch, the box-projected UVs and the glare guard are part L3 (after launch, with OC-16 P2).
   - Without a swatch, OC-16 P2's glare question does not arise at launch.
5. Write `build.glb`, capped at 6 MiB (`PHOTO_MODEL_GLB_MAX_BYTES`). With no textures it is far below.
   - Traced: the worker's IO registers `ALL_EXTENSIONS` (`apps/worker/src/glb.ts:6,43`), so clearcoat is read and written
     back.
   - `normalizeGlb` runs `flatten, dedup, resample, prune` (`:652-655`). `dedup` may merge identical materials, which is
     harmless.
   - The asset pipeline after accept refuses no extension. The only extension allow-list is the catalogue's
     (`catalog/glb-budget.ts:4-19,57-62`), and it lists clearcoat (`:12`).
6. P4 tests:
   - round-trip a clearcoat GLB through `normalizeGlb` and the mobile derivative;
   - render the final `build.glb` once (optional review item). This is a dev-only test with the existing Blender render
     path, skipped when Blender is absent. It catches material, axis or clearcoat problems that the flat forma renders
     hide. It is not in the product path (O5).

## 8. Running `forma` safely (P2): sidecar in production, in-worker on the test stack

**The problem.**

- The worker has the full `env_file` (DB URL, S3 keys, tokens; `docker-compose.prod.yml:240`) and network.
- A `forma` child under the worker's uid could read `/proc/<worker>/environ`, whatever `--no-fs` blocks inside the
  language.
- Rlimits alone do not fix that. Revision 1 also claimed that `blender-runner.py` sets rlimits; it does not (§1).

**Decision (architect review, rev 2):**

- **Test stack:** an in-worker subprocess (`SCULPT_MODE=local`). The test stack runs only our own test vendor's photos and
  test keys.
- **Production:** only the `sculpt` sidecar (`SCULPT_MODE=runner`). It is a **launch gate**, in the launch set (+1 day,
  P2).
- **Hard guard:** the worker's zod config (`config.ts` superRefine) **refuses to boot** with `SCULPT_MODE=local` when
  `NODE_ENV=production`. `SCULPT_MODE` defaults to `off`, so production stays untouched until the sidecar is set up.

**One interface, two adapters** (`apps/worker/src/photo-model/sculpt.ts`, new):

```ts
interface SculptRunner {
  run(job: { mode: 'eval' | 'render'; script: string; view: 'quad' | DetailedView; size: number }, signal: AbortSignal):
    Promise<{ exit: number; stdout: string; stderrTail: string; killed: null | 'TIMEOUT' | 'OUTPUT_TOO_LARGE' | 'RLIMIT';
              files: { glb?: Buffer; png?: Buffer } }>;
}
```

- **`local` adapter** (test stack only). It uses `spawn`, not `execFile`, because we need the process group:
  - The command is `spawn('prlimit', ['--as=1610612736', '--cpu=20', '--fsize=67108864', '--nofile=64', '--core=0', '--',
    FORMA_BIN, 'eval', '--scene', '--strict', '--no-fs', '--json', '--out', 'out.glb', '--render', 'preview.png', '--view',
    'quad', '--size', '1024', '-'])`.
  - `cwd` is a fresh `mkdtemp` under `WORKER_TMP_DIR` (mode 0700), and `env` is only `{ PATH: '/usr/bin:/bin' }`.
  - `detached: true`, so it gets its own process group. stdin is the script, then closed.
  - `prlimit` is from util-linux (**to verify `which prlimit` on the test host**; fallback `sh -c 'ulimit -v …; exec …'`).
  - Optional on the test stack: `FORMA_BIN` may point at a wrapper that runs the pinned binary in
    `docker run --rm --network none --user 10001 --read-only`, as the spike did. That closes the environ path on the test
    stack too.
- **`runner` adapter: the sidecar** (production). It follows the `blender` service (`docker-compose.prod.yml:266-309`).
  - **Image.** `infra/docker/sculpt.Dockerfile`: `debian:bookworm-slim` plus `python3` (standard library only). It copies
    the vendored tarball, checks the sha256 and installs `/opt/forma/forma` (root, 0555).
    - The GPL `LICENSE` and the source tarball go beside it (§10).
    - The runner script is `/opt/keyif/sculpt-runner.py`.
  - **Compose service `sculpt`:**
    - `user: '10003:10003'`, `network_mode: none`, `read_only: true`;
    - `tmpfs: /tmp:size=256m,mode=1777,noexec,nosuid,nodev`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
      `ipc: private`;
    - `pids_limit: 64`, `mem_limit: 2g`, `memswap_limit: 2g`, `cpus: 1`;
    - volume `sculpt-socket:/run/keyif-sculpt`;
    - no `env_file`, and no healthcheck (the blender rule: never `docker exec` into it).
  - **Its one variable is `SCULPT_RUNNER_TOKEN`**, the socket secret, as the blender service has `BLENDER_RUNNER_TOKEN`.
    That is how "no env" is read. `forma` never sees the token: its environment is built from scratch, and the runner is
    non-dumpable.
  - **Protocol:** the blender runner's frames (`blender-runner.py:19-23`), unchanged in shape:
    - the worker listens on `SCULPT_SOCKET_PATH=/run/keyif-sculpt/sculpt.sock`, and the runner connects;
    - `H` hello (the token), first on every connection;
    - worker → runner: `J` header (JSON ≤ 4 kB: `{jobId, mode, view, size, timeoutSeconds: 20}`) and `S` script
      (≤ 64 KiB). There is no `I` frame;
    - runner → worker: `R` result header (`{exit, elapsedMs, killed, stdoutBytes, stderrTail, outputs: [sizes]}`), then
      `O` frames: stdout (≤ 1 MiB, the JSON observation), `out.glb` (≤ 16 MiB) and `preview.png` (≤ 2 MiB), or one
      `<view>.png` for a render.
  - **Runner duties**, a trimmed copy of `blender-runner.py`:
    - a fresh job directory in `/tmp`, and `Popen(start_new_session=True, close_fds=True, env={'PATH': …})`;
    - `resource.setrlimit` in `preexec_fn` (AS 1.5 GiB, CPU 20 s, FSIZE 64 MiB, NOFILE 64, CORE 0). This is new code;
      the blender runner has none;
    - a 20 s wall timeout, then a group kill;
    - lstat'ed regular-file outputs only, and the job directory emptied after each job;
    - exit (and a container restart) if anything cannot be removed.
  - **Concurrency.** The runner serves one job per connection. It opens `SCULPT_RUNNER_CONNECTIONS` (default 1, max 2)
    independent connection loops. A turn takes about 1 s and a render about 6 × 1 s, so one runner serves many runs.
- **Both adapters:**
  - stdout is capped at 1 MiB and stderr at 64 KiB;
  - outputs are checked by lstat as regular non-symlink files, with magic bytes (`glTF`, PNG) and size caps (the
    `runner.ts:40-55,100-102` checks);
  - the observation is parsed with zod (closed shape; unknown fields dropped).
- **A forma problem is a turn result, not a job failure (fix 3).** Exit 1 or 3, the 20 s timeout, the output cap and an
  rlimit kill all write an observation and complete the job normally:
  - `{ok:false, error}` for exit 1 or 3;
  - `{ok:false, error:'TIMEOUT'|'OUTPUT_TOO_LARGE'|'KILLED'}` for the rest.

  The runner feeds these back as a failed turn. Only an unavailable runner or binary is a job failure
  (`SCULPT_UNAVAILABLE`).

**Binary and boot check.**

- `infra/vendor/forma/` holds:
  - `forma-0.4.6-linux-x86_64-musl.tar.gz` (1.5 MB, sha `28716daf…cd4`);
  - the upstream `LICENSE` (GPL-3.0 text);
  - the source tarball of tag v0.4.6;
  - `spec-0.4.6.txt`;
  - a `SOURCE.md` with the release URL, the tag, all the shas (the binary's is `forma` inside the tarball), and how the
    files were fetched.
  - The LICENSE and source shas are **to verify**, and they need one network fetch at vendoring time, with the owner's go.
- Worker config:
  - `SCULPT_MODE` (`off|local|runner`, default `off`);
  - `FORMA_BIN` (local only, default `/opt/forma/forma`);
  - `FORMA_SHA256`;
  - `SCULPT_SOCKET_PATH` and `SCULPT_RUNNER_TOKEN` (runner only, 32–256 bytes, as `BLENDER_RUNNER_TOKEN`);
  - `PHOTO_MODEL_SCULPT_CONCURRENCY` (default 1, max 2), tied to the sculpt queue's Worker (below).
- **Local mode** hashes `FORMA_BIN` at start, then expects `forma version` to say `0.4.6`. **Runner mode** gets the sha and
  version in the runner's hello header.
- On a mismatch, an absent runner or `off`, every sculpt job fails with `SCULPT_UNAVAILABLE`. That pauses DETAILED starts
  in the API (§4).

**Jobs and queue (fix 2).**

- New queue `PHOTO_MODEL_SCULPT_QUEUE = 'photo-model-sculpt'` (`packages/jobs/src/photo-model.ts`).
  - It has its **own BullMQ Worker** in `apps/worker/src/main.ts`, with concurrency `PHOTO_MODEL_SCULPT_CONCURRENCY`.
  - It has **no `QueueGate`**: sculpt jobs never wait for asset jobs or Blender renders.
  - Revision 1 cited `photo-model-queue.ts:2-10` as the gate. The gate is applied at `:109` and `:142`, and the existing
    concurrency is `config.ts:71`.
- Jobs on it, a zod union beside the existing one:
  - `photo-model-sculpt` `{type, runId, roundId, turn, wait, tries}`, with id `pm-sculpt-<runId>-<wait>-<try>` and
    deadline `sculpt: 120`;
  - `photo-model-sculpt-render` `{type, versionId, tries}`, with id `pm-srender-<versionId>-<try>` and deadline
    `sculptRender: 300`. This is the **DETAILED render**:
    - normalise, validate and store the GLB as `renderJob` does (`photo-model-jobs.ts:348-470`);
    - then, instead of Blender (`:429`), six `forma eval --scene --no-fs --render <v>.png --view <v> --size 768` runs on
      the version's `script.forma`;
    - the same result write as the render job.
  - The existing `photo-model-render` stays Blender-only, on its gated queue.
- The sculpt write-back SQL is like `RECORD_RENDER_RESULT_SQL` (`photo-model-jobs.ts:68-81`):
  - it is guarded by `step = 'SCULPT_RUN'`, `round_id = $roundId`, `worker_tries` and `worker_result_at IS NULL`;
  - it sets only `worker_result_at` and `worker_failure_code`. The observation and preview go to storage first.
- **Optional (not in the launch set): a worker notify.** After the write-back, the worker publishes a Redis wake-up that
  makes the API runner tick at once. That saves up to 15 s per turn, about 90 s per round.

## 9. UI and strings (P5 web only)

**Web** (`apps/web/src/pages/vendor/photoModel/`):

- `PhotoModelRunCard.tsx:155-171`: when `state.engines` holds both engines, show a two-option choice above "Modelimi
  oluştur" (radio cards, default from §14 decision 2). With one engine, no choice is shown. `useStartPhotoModel`
  (`photoModel.api.ts:601-604`) sends `{engine}`.
- `PhotoModelVersionCard.tsx:324-325`: for `engine === 'DETAILED'`, open `Preview` (the GLB viewer) by default and put the
  renders below it.
- `PhotoModelWorkbench.tsx:178-205`: for DETAILED, hide `PhotoModelCorrectionForm`, `PhotoModelAnswers` and the add-photos
  control. Accept stays, and so does cancel.
- Accept is unchanged (`PhotoModelAccept.tsx`). With the size tick kept (decision 4), it is FAST's accept.
- Types: `engine` on run and version, and `engines` on state (`photoModel.api.ts:173-191,213-236,313-322`). The parser
  accepts the DETAILED view names.

**Mobile: no change at launch (P6 cut).**

- The phone keeps auto-starting FAST after upload. Its result (one `front` render) works for DETAILED versions unchanged.
- The web panel inside the WebView shows the choice and the viewer.
- A DETAILED run is started from the web panel: on desktop, or on the phone's WebView after cancelling the auto-started
  FAST run.
- P6 (engine chips before upload, binding stores the engine) is after launch. It touches the same files OC-16b just changed
  (`GuidedCaptureScreen.tsx`, `photoModel.api.ts`, `captureProduct.ts`, committed as ca6ad5eec), so it must be re-planned
  on top of that commit.

**New vendor sentences** (web only, behind `DETAILED_ENGINE_SENTENCES_RELEASED = false`; the old UI stays when false and
no choice is shown, so FAST only):

| Key | tr | en |
|---|---|---|
| `engine.title` | Model türü | Model type |
| `engine.fast` | Hızlı | Fast |
| `engine.fastHint` | Birkaç dakikada, sade çizgilerle. | Ready in a few minutes, with simple lines. |
| `engine.detailed` | Detaylı | Detailed |
| `engine.detailedHint` | Biraz daha uzun sürer; oyma, kavis ve profilleri de çizer. | Takes a little longer; also draws carvings, curves and profiles. |
| `working.detailed` | Detaylı model hazırlanıyor. Bitince burada görünecek. | The detailed model is being made. It will appear here when ready. |

- The namespace is `vendorPhotoModel` (`apps/web/src/i18n/locales/tr.json:8579`, `en.json:8586`).
- No sentence names a model, Sculta, or a cost.
- The revision sentences of revision 1 (`revise.label`, `revise.placeholder`, `revise.send`) are dropped with the revision
  box (R1).

## 10. Licence (P2)

- **Source: vendor it (recommended; owner decides, §14 decision 6).**
  - GPL-3.0 §6 obliges us to give the corresponding source only if we convey the binary. Server-side use does not convey
    it.
  - Still, a copy of the source tarball beside the binary in `infra/vendor/forma/` costs little. It also covers us if an
    image is ever handed to someone else, and if upstream disappears.
  - The alternative is a `SOURCE.md` pointer to the upstream tag only.
- **The spec text** (`forma spec` plus the five topics) is GPL-3.0-or-later. The upstream README gives no separate docs
  licence. So:
  - it is stored only as `infra/vendor/forma/spec-0.4.6.txt`, beside the LICENSE, with a header line naming the source
    and licence;
  - the API reads it as a data file at build or start time, and it is never pasted into a `.ts` file;
  - it is listed in `THIRD_PARTY_NOTICES.md`;
  - it is sent to the model provider as prompt text. That is use, not distribution to users.
  - The alternative, if the owner prefers no GPL text in the repo, is a short language summary in our own words. It costs
    about 0.5 day and risks the model missing a rule.
- **The tarball has no LICENSE** (§1). The GPL-3.0 text and the source come from the upstream tag, fetched once (to
  verify the shas).
- `THIRD_PARTY_NOTICES.md`, new section `## Server-side programs (GPL, separate processes)`, with two entries **in this
  part** (P2):
  - The use sentence: "Command-line programs run by the worker or a sidecar container as separate processes; never linked
    into our code and never shipped to users' devices or browsers."
  - `**Sculta / forma** (v0.4.6, release tarball sha256 28716daf…cd4): wrong-nebula, GNU General Public License v3.0 or
    later (https://github.com/wrong-nebula/sculta). Unmodified upstream binary pinned by sha256; our copy, the source
    tarball, the licence and the language text spec-0.4.6.txt are in infra/vendor/forma/; licence at /opt/forma/LICENSE
    in the image.`
  - `**Blender** (<version from blender.Dockerfile>): Blender Foundation, GNU General Public License v2.0 or later
    (https://www.blender.org/about/license/). Unmodified upstream build, downloaded and checked by sha256 in
    infra/docker/blender.Dockerfile; runs in its own container. Corresponding source: the upstream release tag.` The exact
    version and URL are copied from `blender.Dockerfile` in P2 (**to verify**).
- **AGENTS.md carve-out.** This needs the owner's go, because AGENTS.md is the working agreement. Exact draft text, to go
  directly under `AGENTS.md:122`:

  > - Exception (owner, 2026-12-13): GPL programs may run server-side as separate, unmodified, sha-pinned processes in
  >   their own container or process — never linked, imported or shipped to users' devices or browsers — when recorded in
  >   `THIRD_PARTY_NOTICES.md` with their source kept under `infra/vendor/`. Covered today: Sculta `forma` 0.4.6 (OC-17,
  >   GPL-3.0-or-later) and Blender (GPL-2.0-or-later, `renoda/blender` images).

- Fallback if upstream dies: Blender in the existing `renoda/blender` images. Mentioned only.

## 11. Observability

- Per turn, one log line: run, round, turn, tier, model, effort, exit code, ms, part count, triangles, size delta, loop
  check result, whether the cache was read. There is no script, prompt or answer text in it. The ledger already holds tokens and
  cost per call (`ai_calls`, one operation per run).
- `build_report.turns[]` and `build_report.notes[]` are on the version (§3). The admin projection (`admin-projection.ts`)
  shows the turns, the notes and the script (admin only).
- Worker counters: sculpt jobs ok, failed, timed out and over cap, and p50/p95 ms.
- Start warnings (`photoModelStartWarnings`, `runner-rules.ts:92`): DETAILED enabled with an unapproved tier model, or the
  worker not ready.
- **Build-lease fairness (optional note).** The `build` lease is one per vendor (`ai.client.ts:329-334`).
  - A vendor running DETAILED on two products takes turns with itself. Each loser waits 60 s, uncounted.
  - There is no queue order, so one product can be passed over several times, and a long wait lets its cache go cold.
  - This is acceptable for allow-listed launch vendors. Watch the per-turn `AI_BUSY` count, and revisit with credits.

## 12. Tests and rollout

**F0, before any build work (paid, test stack, owner go needed, cap 6 USD, go/no-go 15 Dec).**

A throwaway script (not in the repo runtime) does the following:

- it sends each product's photos plus the §5.1 prompt to Opus (high) through the real `AiClient`, on the test stack's
  ledger;
- it asks for the §5.2 answer and parses it with a draft of the §5.2 parser, so parse failures count;
- it runs the script with the pinned `forma` in the docker sandbox;
- it loops up to 6 turns by hand with the §5.1 feedback.

- **Products: three, at least two unseen by the prompt.**
  1. **A box or cabinet** (doors, plinth or handles), unseen.
  2. **A curved or turned piece** (a turned-leg stool, a round side table or a vase-like lamp base), unseen.
  3. The **coffee table** (evidence `a7cf8d83…`), as the one product the spike already saw.
  - The prompt's worked example is the bench of §5.1, not any of the three. No coffee-table approach is copied.
- **Photo sets.** Only the coffee table exists on the test stack today. So the **owner shoots two more products** (one box
  or cabinet, one curved or turned piece) in the app, as a normal photo set on the test stack.
  - Alternative: the owner allowed read-only use of labelled frames under `~/renoda-veri` for product models on
    2026-12-13. A set built from those frames is an option if he prefers. This spec has not read them.
- **Pass rules, declared before the run.** A product passes when all five hold:
  1. the script parses (answer and forma both);
  2. a `--strict` run passes within **4 turns**;
  3. the bbox is within the §6 size tolerance;
  4. **the owner judges the quad preview against the photos**: the defining feature is present (the cabinet's doors and
     plinth, the turned profile, the table's scallops), and no part is invented;
  5. the cost of the passing round is **≤ 1.5 USD**.
- **Go (proposed threshold, owner confirms, §14 decision 1).** At least 2 of the 3 products pass, including at least one
  of the unseen ones.
  - Otherwise, or if F0 slips past **16 Dec**, DETAILED does not ship for 25 Dec. FAST plus OC-16 carry the launch.
- **Recorded per product:** the turns to pass, the size deltas, the tokens and cost per turn, the cache reads, whether
  literal point lists or comprehensions were used, and the owner's verdict.
- One run at `medium` effort goes on the product that passed cheapest, if the cap allows.
- Results go to `docs/tasks/capture/OC-17-part0-results.md`. The measured tokens and times replace the §5.4 numbers.

**Unit tests:**

- run-state:
  - the new steps and tables, and `mayStep` per engine;
  - SCULPT tasks, `PHOTO_MODEL_ROUND_MAX_STARTS` = 12 against the migration's CHECK number;
  - the kind-agreement table (`roundKindOf`, `kindOf`, the SQL case);
  - `PHOTO_MODEL_SCULPT_AI_EFFECTS` row by row, with `workerFailureEffect` and `workerDeadlineEffect` at `SCULPT_RUN`.
- `call()`:
  - the `systemPrefix` option;
  - the SCULPT limits used by both the look-ahead and the request;
  - a preview image sent with no cache flag, and one image breakpoint in total.
- the answer parser: closed keys, no `score`, no `swatch`, name matching, size limits;
- the loop checks on recorded observations, both pass and fail.
  - The fixtures are `sehpa.forma` and its observation, copied into `apps/api/src/photo-model/__fixtures__/sculpt/`.
  - Plus failing ones: non-manifold, oversize, missing evidence.
- an **asymmetric fixture**: an 800×300×500 box with a mark at −Y.
  - The size check reads X=width, Y=depth and Z=height.
  - The GLB accessor bounds are X ±0.4, Y 0..0.5, Z ±0.15, with the mark at +Z.
  - The `front` render shows the mark.
  - This catches axis swaps that the square table hides.
- finish: material by name, clearcoat written, size ≤ 6 MiB;
- start DTO: default FAST, DETAILED gated by both env lists (empty list = nobody), unknown key 400;
- refusals: correction, answers and append on a DETAILED run give 409 `PHOTO_MODEL_ENGINE_NO_REVISION`;
- the projection's `engines` and `engine`;
- the vendored spec text equals the pinned binary's output.

**Worker tests:**

- both adapters, gated on `FORMA_BIN` or a running sidecar;
- `sehpa.forma` runs ok, 3 parts, WT;
- a `load()` script gives `ok:false`;
- an endless script (`[box(1,1,1) for i in range(100000000)]`) is killed at 20 s, with no process left (`pgrep`). It
  completes the job with `{ok:false,error:'TIMEOUT'}`, not a job failure;
- an output-cap case, the same way;
- the DETAILED render job writes 6 views;
- a sha mismatch, or no runner, gives `SCULPT_UNAVAILABLE`;
- config refuses `SCULPT_MODE=local` with `NODE_ENV=production`;
- a sculpt job runs while a Blender render holds the gate (separate queue).

**Migration test:**

- old rows read as FAST;
- the CHECKs hold: 12 tasks are allowed and 13 are refused, and a non-FIRST round on a DETAILED run is refused;
- the write-once trigger refuses an update of `script`.

**Sidecar test** (P2, compose on the test host, no production): the container has no network (`ip link` shows only `lo`)
and an empty environment except the token. `forma` cannot read `/proc/1/environ`.

**E2E on the test stack** (API 3300, `oc_test_1205`, the F0 products, a fresh product copy so db2d stays evidence):

1. Start DETAILED from the web. The run reaches READY.
2. The version has 6 renders, a GLB with clearcoat, and the size within tolerance. Accept passes, with the size tick if
   decision 4 keeps it.
3. A correction POST on the DETAILED run gives 409, and the web shows no revision box.
4. Accept goes to ADMIN_REVIEW.
5. A FAST start on the same build still works, from the web and from the phone.
6. Cost per round is recorded.

**Rollout (test stack only):**

1. `pnpm --filter @keyif/jobs build`, then `@keyif/photo-model build`.
2. Apply the migration to `oc_test_1205`.
3. Put the pinned binary on the host at a fixed path. Set `SCULPT_MODE=local`, `FORMA_BIN` and `FORMA_SHA256` in the
   test-stack env.
4. Restart the API watcher and the worker (`OC-16-profiled-edges-spec.md` §8).
5. Set `PHOTO_MODEL_DETAILED_ENABLED=true` with the test vendor's id in `PHOTO_MODEL_DETAILED_VENDOR_IDS`.
6. Never touch other stacks, ports or databases on this machine.

Live goes through main and `infra/deploy.sh`, with the sculpt sidecar and the owner's go.

## 13. Parts and estimates (launch set per the architect review)

| Part | Content | Estimate | Launch |
|---|---|---|---|
| F0 | Paid feasibility run on 3 products (§12), results note. Owner shoots 2 products first. | 1 day (+ owner shooting) | **gate, go/no-go 15 Dec** |
| P1 | Migration (engine, steps, 12-task CHECK, DETAILED-round backstop), run-state tables and kinds, start DTO + gates + `engines`, refusals, keys/`parseRenders` per engine, unit tests | 1.5 days | **yes** |
| P2 | Vendored binary + source + licence, `SculptRunner` with local adapter, **sidecar** (image, compose, runner, protocol), sculpt queue and Worker, sculpt + sculpt-render jobs, boot checks, licence entries (forma + Blender), worker and sidecar tests | 3 days | **yes** |
| P3 | `call()` changes (§5.0), store waits and codes, effort tiers, sculpt prompt + parser, SCULPT/SCULPT_RUN steps, loop checks, sculpt failure table, stop rule, round budget, unit tests | 3 days | **yes** |
| P4 | FINISH step: colour + clearcoat in the builder thread, version rows (no swatch, no UVs) | 0.75 day | **yes** |
| P5 | Web: engine choice, GLB-first for DETAILED, revision controls hidden, 6 strings behind the flag | 0.75 day | **yes** |
| P8 | E2E on the test stack, results, rollout | 1 day | **yes** |
| P6 | Mobile engine chips before upload (re-planned on top of OC-16b, ca6ad5eec) | 1 day | no (after launch) |
| P7 | Credits per engine (after the P0 merge) | 1 day | no (after launch) |
| R1 | Revision text on DETAILED (one sentence → new round from the base script), its 3 sentences | 1.5 days | no |
| L2 | Model per tier (`modelTier` in AiClient, Sonnet/Haiku `LITE`) after measurement + approval | 1 day | no |
| L3 | Photo swatch + UVs + glare guard on clearcoat (with OC-16 P2) | 1 day | no |

**Total and calendar.**

- The launch set is about **11 working days** of implementation (F0 1, P1 1.5, P2 3, P3 3, P4 0.75, P5 0.75, P8 1).
- Today is Sunday 13 Dec. F0 decides on 15 Dec, and build work starts on **16 Dec**. That leaves 9 calendar days to 24 Dec,
  including the weekend of 19–20 Dec. The plan below assumes that weekend is worked; without it there are 7 working days.
- **With one implementer it does not fit.** About 10 days of build work against 9 calendar days, before any live deploy.
- **With two implementers in parallel it fits, tightly:**
  - P1 runs 16–17 Dec;
  - then P2 (3 days) runs beside P3 (3 days) to 20 Dec, with P5 beside them;
  - P4 on 21 Dec, P8 on 22 Dec;
  - 23–24 Dec are for the live backup, the deploy and the owner's check.
  - Any slip in P2's sidecar moves DETAILED off the launch: production cannot enable it without the sidecar.
- Each part is reviewed and committed on its own.

**Cut rule.** If F0 fails, or slips past 16 Dec, DETAILED does not ship. FAST plus OC-16 carry 25 Dec, and the parts above
wait for after launch. There is no further cut inside the launch set: each part left is needed for a safe, working
DETAILED run.

## 14. Open decisions for the owner

1. **F0 go:** a paid run of at most 6 USD on the test stack, and **shooting two products** (a box or cabinet, and a curved
   or turned piece). Alternative: a set from the labelled `~/renoda-veri` frames. Also confirm the proposed go threshold:
   2 of 3 products pass, at least one of them unseen.
2. **Default engine** when both are offered: DETAILED (the quality the owner asked for) or FAST (cheaper, faster).
   Proposed: DETAILED.
3. **"Appears in the app"**: DETAILED is web-panel-only at launch. The phone auto-starts FAST, shows one render, and hands
   off to the web panel in a WebView, where the GLB viewer and the engine choice live. Is that enough for 25 Dec?
4. **Size tick on DETAILED accept** (policy): keep FAST's `SIZE_UNCHECKED` tick (proposed, honest: the size fit is
   circular), or drop it (one-tap accept, the declared size never confirmed).
5. **The 6 new web sentences** in §9 (tr + en).
6. **Licence:**
   - vendor the forma source tarball beside the binary (proposed), or a pointer only;
   - keep the GPL spec text as a vendored data file (proposed), or write our own summary (+0.5 day);
   - one network fetch for the LICENSE and source at vendoring time.
7. **AGENTS.md carve-out**: the exact text in §10.
8. **Implementation capacity**: two implementers in parallel from 16 Dec, otherwise DETAILED does not fit 25 Dec (§13).
9. **Sonnet** for the `LITE` tier: after launch, once measured (L2).

## 15. Risks

- **Script quality on unseen products** is unproven (§1). F0 decides. If F0 fails, DETAILED does not launch (§13).
- Literal point lists cost output tokens. The per-curve cap in the prompt and the truncation row of §5.3 bound that, but
  they may cost detail on very ornate pieces.
- Strict booleans fail on fine cuts. The repair hint helps, but it can burn turns. The 6-turn cap and the round budget
  bound the cost.
- Long turns (≥ 300 s) and retries let the 5-minute cache go cold, which adds about 0.17 USD per cold turn (§5.5).
- Flat-colour renders can look plainer than the GLB. The vendor is pointed at the viewer first.
- The loop adds up to about 15 s per turn waiting for a tick. The optional worker notify (§8) removes that.
- An upstream bug in forma (crash or hang) is contained by the timeout, the group kill and the rlimits, and in production
  by the sidecar. The binary is pinned, so an upstream change never arrives silently.
- The sidecar is new production infrastructure on a short calendar. If it is not ready and reviewed by about 21 Dec,
  DETAILED stays test-stack-only for 25 Dec.

## 16. Revision 2 (architect review 2026-12-13)

The review's verdict was APPROVE WITH CHANGES, conditional on F0. Each point was checked against the code before it was
written down.

1. **`round_tasks` bound.** Confirmed: the CHECK is 10 (`migration.sql:92-93`), and `noteCall` allows `tasks × 2`, which
   is 12 for SCULPT.
   - Chosen fix: raise the CHECK to 12 in the P1 migration, and test it against `PHOTO_MODEL_ROUND_MAX_STARTS` (§3).
   - Also found: `noteCall`'s SQL `CASE` can only yield FIRST/FRAME/REVISE, and so can the runner's `kindOf` (`:96`). Both
     gain the engine, with an agreement test (§3, §5.0).
2. **Queue.** Confirmed: every photo-model job runs inside `gate.photoModel` (`photo-model-queue.ts:109,142`), with
   concurrency default 1, max 2 (`config.ts:71`).
   - Sculpt and DETAILED render jobs get their own queue `photo-model-sculpt` and Worker, with no gate.
   - `PHOTO_MODEL_SCULPT_CONCURRENCY` is tied to that Worker.
   - The wrong `:2-10` cite is corrected (§8).
3. **Store and state.** Specified in §5.0 items 6–7 and §8:
   - `waitForWorker` takes `SCULPT_RUN`, and `enqueueAgain`'s list gains it.
   - The job id carries the wait nonce (`pm-sculpt-<runId>-<wait>-<try>`).
   - `SCULPT_UNAVAILABLE` is in both code lists, and `workerFailureEffect`/`workerDeadlineEffect` have `SCULPT_RUN`
     branches.
   - Keys use `round_id`; there is no round-number column.
   - A forma timeout, an output over its cap or an rlimit kill is a failed-turn observation, not a job failure.
     `SCULPT_OUTPUT_TOO_LARGE` is dropped.
   - The DETAILED render's re-enqueue goes to the sculpt queue, and its `SCULPT_UNAVAILABLE` pauses DETAILED starts
     (§5.0 item 7).
4. **Failures vs the stop rule.** `AI_MAX_TOKENS` and `AI_INVALID_OUTPUT` no longer end a sculpt round. The new SCULPT rows
   are in §5.3.
   - The max tokens are re-sized for literal point lists: 16 k / 24 k / 32 k, with a per-curve cap in the prompt.
   - The cold cache after the 15-minute retry and after long turns is in the cost estimate (§5.5).
5. **`call()`.** Specified in §5.0 items 1–5:
   - a `systemPrefix` option;
   - SCULPT limits per tier, both in `PhotoModelTask` and in the look-ahead;
   - a cache opt-out per other image, so the preview is not cached;
   - `firstTaskOf('SCULPT')`;
   - the engine checked first in `prepare()`, before `prepareRevise` (`:422-433`);
   - `roundKindOf` with the engine;
   - `keep: true` on sculpt calls after turn 1, so a capped, refused, truncated or twice-transient call can finish with
     `best` instead of failing the round (§5.0 item 8).
6. **Sandbox.** Confirmed: the worker gets the full `env_file` (`docker-compose.prod.yml:240`) and has network. The false
   claim that `blender-runner.py` sets rlimits is removed: it does a group kill only.
   - Decision: an in-worker subprocess on the test stack only. The sidecar is a production launch gate, in P2 (+1 day).
   - Its interface, image, compose settings and protocol are in §8.
   - The config refuses local mode in production.
   - "No env" means one socket token, as the blender service has.
7. **F0.** Redesigned (§12):
   - 3 products, 2 of them unseen (a box or cabinet, and a curved or turned piece). The prompt example is a fourth object
     (a bench), never the coffee table.
   - Five pre-declared pass rules, a 6 USD cap, go/no-go 15 Dec, and cut-off 16 Dec.
   - The image tokens are corrected to about 27 k.
   - Only the coffee-table set exists on the test stack, so the owner shoots two products. The `~/renoda-veri` frames
     are an option, unread.
8. **Size and flags.**
   - `SIZE_MEASURED` is marked `independent: 'no'`. Dropping the size tick is an owner policy choice; keeping it is
     proposed.
   - `EVIDENCE_TWO_PHOTOS` is loop-must-pass only, with no row. `PART_FLOATS` is admin-only.
   - So there is no vendor-facing FLAG at launch, and no new check sentence (§6, decision 11).
9. **Licence.**
   - The tarball holds only the binary (checked), so the LICENSE and source come from the upstream tag. Vendoring the
     source is recommended.
   - The spec text is GPL and stored as a vendored data file.
   - A Blender GPL entry is added to `THIRD_PARTY_NOTICES.md` in P2.
   - The AGENTS.md carve-out text is drafted for the owner's go (§10).
10. **Stale facts.**
    - The review's premise changed during this revision: the OC-16b WIP was committed as ca6ad5eec (mobile files only).
      The header and §9 say so, and note its overlap with P6. P6 is cut, partly for that reason.
    - The schema cites are corrected (`:3218`, `:3300`).
    - Mobile cites are marked 7ae61496c vs ca6ad5eec. The API, worker and jobs cites are unchanged by that commit.

**Launch set.**

- F0 (extended, by 15 Dec), P1, P2 with the sidecar (L1 moved in), P3 with fixes 1–5, P4 colour and clearcoat only, P5
  engine choice and GLB-first only, and P8. About 11 days in all (§13).
- No credits: the allow-list `PHOTO_MODEL_DETAILED_VENDOR_IDS` limits use.
- P6, P7, R1 (revision) and L3 (swatch) come after launch.
- The sentences go from 9 to 6, web only.

**Optional items included:** build-lease fairness (§11), one Blender render of the final GLB in the P4 tests (§7), and a
worker notify (§8, not in the launch set).
