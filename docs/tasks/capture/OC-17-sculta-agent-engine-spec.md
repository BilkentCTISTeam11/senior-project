# OC-17: the DETAILED engine, a Sculta-script agent beside the parts list (spec, draft)

Date 2026-12-13. Status: **revision 3.1** (the architect's rev-3 review, APPROVE WITH CHANGES, applied; §17 items 19–30).
Part A1 as built is recorded in §17 "Revision 3.2" (items 31–39, 2026-12-14); where it differs from §3–§5, it is what the code does.
Part A5 (revision rounds) as built, with its review and the owner's decisions of 2026-12-14: §17 items 78–92.
Texture fixes after the first real DETAILED run (colour and lightness guards, swatches checked at `finish`, glossy wood, one coordinate frame, two forma rules): §17 items 93–100.
Revision 3 was written after F0 passed (owner verdict 2026-12-13, `OC-17-F0-results.md`) and the owner's
decisions of the same day. Revision 3 changes are listed in §17; revision 2's (architect review, APPROVE WITH CHANGES
conditional on F0) in §16. §2–§15 are rewritten for revision 3; where a rev-2 item is withdrawn, §17 says so. This spec
changes no code. Revision 3 needs a fresh architect review before implementation starts.

**Revision 2 text** (its §2–§15, which §16 and some rev-3 lines refer to as "rev 2 §n") is at
`git show aa12ec269:docs/tasks/capture/OC-17-sculta-agent-engine-spec.md`. Section numbers inside §16 are rev 2's.

**Line numbers (rev 3).** All code cites hold at HEAD aa12ec269. `git diff --stat ca6ad5eec aa12ec269 -- apps packages infra`
is empty, and mobile cites already use the ca6ad5eec numbers. The rev-2 note below is history.

**Line numbers (rev 2).** API, worker, jobs, web and infra cites are at 7ae61496c and unchanged at the current HEAD ca6ad5eec.
While this revision was written, another agent committed its OC-16b work as ca6ad5eec. That commit touches only mobile
files (`GuidedCaptureScreen.tsx` +194/−…, `photoModel.api.ts`, `captureProduct.ts`, `PhotoModelResult.tsx`, three mobile
tests) plus the OC-16b spec and `OC-BACKLOG.md`.

- Mobile cites marked "HEAD" below are at 7ae61496c.
- At ca6ad5eec, mobile's `startPhotoModel` call is at `GuidedCaptureScreen.tsx:856`, `startPhotoModel` is at
  `photoModel.api.ts:292`, and `newestRenderUrl` is at `:379`.
- (Rev 2) The working tree then held only the untracked OC-16 and OC-17 specs. At aa12ec269 both are committed.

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

**Revision 3 note:** O1–O6 below are the rev-2 restatement. Revision 3 supersedes their launch narrowings: no scope cuts,
so credits (FAST 1, DETAILED 2), the revision box, the mobile engine choice and the photo swatch are in the launch set; the
default engine is DETAILED; F0 passed, so O6's gate is met (§2, §13, §17).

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
  `*_RELEASED = false` constant on web (`apps/web/src/lib/unreadSentences.ts`). Rev 3: the owner approved the 9 DETAILED
  sentences on 2026-12-13, so their constant is `true`, and mobile uses 6 of the same sentences (§9).
- Plan rule 21: no stored JSON holds a `score` key (`run-state.ts` `hasScoreKey`). The agent's difficulty is a closed enum
  named `difficulty`, never a score.
- The vendor projection never names a model, prompt, cost or script (`vendor-projection.ts:7-8`). DETAILED keeps that.
- Paid calls only on the test stack, inside the product cap, and only after the owner says go (§12; the §5.5 measurement
  needs its own go).
- New migrations must sort after `20261212160000` (main's migrations; `OC-15-launch-plan.md` §9).
- **Production enablement of DETAILED requires the sculpt sidecar (§8).** The worker's config refuses the in-worker mode in
  production. The agent's Python runs only inside the same sandbox as forma (rev 3).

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
  - **Rev 3: F0 settled this.** The agent wrote Python, sandboxed, that prints the Forma script, using `min`/`max`, loops
    and branches; or it wrote forma directly. This passed on two unseen products. Python is therefore the build tool's
    first language (§5.3). Neither literal point lists nor comprehensions are required.
- **Axes (checked with an asymmetric 800×300×500 mm box, mark at −Y).**
  - Forma X becomes glTF X (width), Forma Z becomes glTF +Y (height), and Forma −Y becomes glTF +Z (the front).
  - The `front` view looks from −Y, so a part at Forma −Y faces the camera.
  - That matches the legacy convention (front +Z), so the script convention is "front faces −Y". The GLB carries no node
    transforms.

**Added in revision 3 (verified at HEAD aa12ec269; `git diff --stat ca6ad5eec aa12ec269 -- apps packages infra` is empty, so
every rev-2 code cite above still holds):**

- **The AI client cannot run a tool loop today.**
  - Capture user messages take only text and image blocks, and assistant messages only text blocks
    (`ai.client.ts:80-82`). A request has at most 32 messages and 48 blocks per message (`:53,80-83`), at most 20 images and
    at most 2 image breakpoints per request (`:52-54,80-83`). The JSON envelope, with the image data emptied, is capped at
    1 MiB (`:56`, checked at `:300-303`), and the base64 image data at 12 MiB (`ai.types.ts:114`).
  - A response whose `stop_reason` is not `end_turn`, or which has a block other than text or thinking, is booked as
    `invalid_output` (`ai.client.ts:545-546`). A `tool_use` answer therefore fails today.
  - Every capture call first runs a count step (`:480-484`). It reserves a worst case of 80 000 prompt tokens written to
    the cache plus `maxTokens` of output (`MAX_PROMPT_TOKENS`, `:161`; reserve `:344-346`; look-ahead `:423-425`).
  - The system prefix is always cached (`:469`). Effort `high` is allowed only for `capture-build` and `capture-review`
    (`:97-103`).
  - `capture-precheck` runs on `AI_CAPTURE_PRECHECK_MODEL`, default `claude-haiku-5-5` (`env.schema.ts:194`). It needs a
    schema, effort `low` or `medium` (`ai.client.ts:104-110`) and at most 2 048 tokens (`ai.types.ts:21`). It runs on the
    plain `vendor:<id>` lease: only `judge`, `refine` and `build` have scopes (`ai.types.ts:69-75`).
  - `capture-review` runs on the build model (`ai.types.ts:97`), has a cap of 24 000 tokens (`:23`), and is a build feature
    under the `build` scope (`:55,74`).
- **Usable models.**
  - Haiku 5.5 is the only model the existing features may use (`AI_EXISTING_FEATURE_MODELS`, `ai-pricing.ts:38`).
  - Capture settings may name Haiku or Opus.
  - Sonnet is priced (`:29-33`) but listed in `AI_PRICED_NOT_APPROVED` (`:44`), so `assertAiModelPriced` refuses it
    (`:56-58`).
- **Row lease.** The row lease (480 s) is renewed by each of these: `renew` (`run-store.ts:427-428`), `advance` (`:444`),
  `setWork` (`:457`) and `noteCall` (`:485`). `CLEAR_ROUND` resets `round_tasks` and `work` (`:222`).
- **Photos and `sharp`.** The API has `sharp` 0.35.4 (`apps/api/package.json:87`), and the runner already uses it
  (`photo-model.runner.ts:10`, `round-images.ts:10`). Call photos are 1280 or 1024 px (`CALL_PHOTO_EDGES`,
  `image-budget.ts:44`).
- **Renders.** The version's six Blender views are `PHOTO_MODEL_VIEWS` (`packages/jobs/src/photo-model-keys.ts:17`), and
  web has its own copy (`apps/web/src/vendor/photoModel.api.ts:111`). Blender is 5.2.2, sha256 `84098912…a168`
  (`infra/docker/blender.Dockerfile:13-16`).
- **The blender runner** sets itself non-dumpable with `prctl(PR_SET_DUMPABLE, 0)` (`infra/docker/blender-runner.py:183-189`).
- **Mobile** (HEAD) starts with no body (`apps/mobile/src/objectCapture/photoModel.api.ts:292-297`; call at
  `GuidedCaptureScreen.tsx:856`). It polls for at most 15 minutes, then shows the keep-going line (`photoModel.api.ts:302-303`).
- **Corrections** take `{layer, points:[{text, photo?, render?, counts?}], baseVersionId?}` (`correction.ts:81-82,126-156`).
  `queueCorrection` is at `photo-model.service.ts:392-414`.
- **Credits on `origin/main` only** (not merged; `git merge-base --is-ancestor origin/main HEAD` fails):
  - `VendorScanCreditsService.spend(vendorId, {kind, operationKey})` and `refund` (`billing/vendor-scan-credits.service.ts`
    on origin/main, `:163-165,213`);
  - `VENDOR_SCAN_KINDS = ['product_scan','image_to_3d']`, each costing `creditsPerProductScan` = 10, with the kinds held by a
    CHECK (`billing/catalogue.ts:62-74` on origin/main).
  - The P0 merge is 3.5–5 days, with `ai.client.ts` and `env.schema.ts` among its hard conflicts (`OC-15-launch-plan.md:153-166`).
- **Forma 0.4.6, checked on the binary in the session scratchpad:**
  - The usage has `forma render` as its own command and `--critique` (`forma --help`).
  - `forma spec --topic uv` lists `unwrap()`, an LSCM atlas in [0,1]². That has no world scale, so a wood swatch would not
    keep its real size, and rev 3 does not use it.
  - `eval --critique --json` adds `lint.contacts[] {a, b, kind:'Intersecting', min_distance}` and `lint.findings[]
    {code, part, severity}` (run on the sehpa's final script). The observation's `parts` carry no material. The GLB maps
    node → mesh → material.
  - **Union epilogue, tested:** appending `apron = apron_front | add(apron_right) | add(apron_back) | add(apron_left) |
    add(top)` and `del(...)` to the sehpa's final script evaluates `--strict` OK in 42 ms. The result has 3 parts, all
    watertight, and the material `walnut_gloss` stays on the merged node.
  - **Not yet shown:** that this removes the black faces in a render (**to verify** in B1).
- **F0 logs** are only in the session scratchpad (`f0/{sehpa,konsol,koltuk}/run3/log.json`), not in git. The figures are
  per product, Opus high, including the checker's calls:

  | Product | Calls | USD | Longest call | Output tokens, max | Prompt, max | Model time, total |
  |---|---|---|---|---|---|---|
  | Sehpa | 21 | 1.29 | 53 s | 4 932 | 55 k | 364 s |
  | Console | 13 | 0.82 | 73 s | 6 860 | 50 k | 207 s |
  | Armchair (cap hit) | 18 | 1.50 | 112 s | 10 764 | 67 k | 421 s |

  - Images sent: 11 overviews (0.4–1.1 MB in all), 11–22 zooms (1.0–1.9 MB) and 3–12 previews (0.1–1.9 MB). That is
    about 34–48 images and 3–5 MB per run.
  - Final script sizes: 9 KB (sehpa), 15 KB (console) and 38 KB (armchair). The Python sources were 1.3–4.6 KB.

## 2. Decisions (revision 3; supersedes the rev-2 list)

1. **The production loop is the F0 v3 method** (`oc17-f0/f0v3.py`): a tool-use conversation with `zoom`, `build`, `check`
   and `finish`, not "the model returns a script, we run it".
   - Rev 2's §5 (stateless turns, at most 6 turns, the JSON answer) is withdrawn.
2. **The loop runs in the API runner**, one paid call per step, under the existing row lease and the existing ledger. The tools
   run like this:
   - `zoom` runs **in the API** with `sharp`, because the photos are there. The worker still never sees a photo.
   - `build` runs on the worker side as a WAITING_WORKER step: in-worker on the test stack, in the sidecar in production.
   - `check` (the reviewer) runs in the API as its own short conversation, with its own `zoom`.
   - `finish` ends the loop.
3. **Engine is a per-run column, and DETAILED is the default.** A start without an engine gets DETAILED when this vendor may
   start DETAILED now (flag, allow-list, not paused). Otherwise it gets FAST. So the phone, which sends no body, starts
   DETAILED for allow-listed vendors with no mobile change. That is the walking skeleton's path (§13).
4. **The AI client gains a tool-loop method** (`AiClient.converse`, §5.2), for `capture-build` (the agent) and
   `capture-review` (the reviewer). Ledger, ceilings, reserves, leases and pricing are shared with `generate`.
   - Rev 2's "no AI client change at launch" is withdrawn.
5. **Call accounting is a counter, not `round_tasks`.** A DETAILED round counts its started calls in a new column
   `round_calls`. It is incremented in the pre-send UPDATE, bounded by a CHECK and by the tier's cap (§3, §5.4).
   - `round_tasks` stays empty on DETAILED rounds, and its CHECK stays at 10. Rev 2's raise to 12 is withdrawn.
6. **Model and effort follow difficulty, chosen by the system** (§5.5):
   - a Haiku classifier call before the loop sets the tier;
   - the tier sets effort, call cap, check count and budget, on Opus;
   - escalation mid-run is at most one step.
   - Sonnet stays off until it is measured and the owner approves it.
7. **Materials:** colour from `mat()`, clearcoat by roughness (the F0 rule), and **a photo swatch per patterned material with
   seamless tiling and box-projected UVs**, all in the API builder thread (§7).
   - Rev 2's L3 deferral is withdrawn (owner, 2026-12-13).
8. **Version renders: the existing Blender `photo-model-render` job, unchanged. Pending owner confirmation, default
   Blender** (owner 2026-12-13: he liked those renders; Sculta builds the model and the GLB).
   - The owner judged F0 on textured Blender renders (`final_render.py`).
   - The forma flat renders are only the agent's previews.
   - This removes rev 2's `photo-model-sculpt-render` job, the DETAILED view names and the `parseRenders` change.
   - The agent loop itself uses no Blender, so O5 holds for the engine.
9. **Revision on DETAILED is in the launch set.** The vendor sends one short sentence through the existing `/corrections`
   route (layer `PARTS`, one text point). A new round re-opens the agent loop on the base version's source, with a smaller
   tier (§5.6).
   - `/answers` stays refused: DETAILED asks no questions.
   - Photos added to a live DETAILED run stay refused (409): a new set means a new run.
10. **Credits:** a charge per started round through a `PhotoModelCharge` port (§4): FAST 10, DETAILED 20, the first
    revision free and later ones 5, in main's scan-credit unit (owner, rev 3.1).
    - The adapter to `VendorScanCreditsService` lands only after the P0 merge.
    - At launch the admin assigns plans; there are no payments.
11. **Size, questions and flags** stay as in rev 2:
    - the fit to the declared size is checked, `SIZE_MEASURED` has `independent: 'no'`, and the size-tick policy stays
      open (§14);
    - no questions;
    - no vendor-facing FLAG rows.
12. **Sandbox:** forma and the agent's Python run with the same isolation. The worker's local mode is allowed only on the
    test stack, and it **wraps both in `docker run --network none --read-only`** as F0 did. The sidecar is mandatory in
    production (§8).

## 3. Data model (part A1)

Migration `20261214100000_photo_model_engine`. It sorts after 20261212160000, and is renamed if main moves past it.

```sql
ALTER TABLE photo_model_runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'FAST'
  CONSTRAINT photo_model_runs_engine_check CHECK (engine IN ('FAST', 'DETAILED'));
-- DETAILED steps: CLASSIFY (API, Haiku call), AGENT (API, one paid call + inline zooms), AGENT_BUILD (worker),
-- AGENT_CHECK (API, reviewer calls), FINISH (API, materials + checks + version); RENDER and READY are the existing ones.
ALTER TABLE photo_model_runs DROP CONSTRAINT photo_model_runs_step_check, ADD CONSTRAINT photo_model_runs_step_check CHECK (step IN
  ('PREPARE','SCAN_MEASURE','SIZE_QUESTION','DRAFT','REVISE','BUILD','FIX','FRAME','RENDER','READY',
   'CLASSIFY','AGENT','AGENT_BUILD','AGENT_CHECK','FINISH'));
-- re-create photo_model_runs_waiting_worker_check with step IN ('SCAN_MEASURE','RENDER','AGENT_BUILD')
ALTER TABLE photo_model_runs ADD COLUMN round_calls INT NOT NULL DEFAULT 0
  CONSTRAINT photo_model_runs_round_calls_check CHECK (round_calls BETWEEN 0 AND 64 AND (engine = 'DETAILED' OR round_calls = 0));
ALTER TABLE photo_model_versions ADD COLUMN engine TEXT NOT NULL DEFAULT 'FAST'
  CONSTRAINT photo_model_versions_engine_check CHECK (engine IN ('FAST', 'DETAILED')),
  ADD COLUMN script TEXT NULL
  CONSTRAINT photo_model_versions_script_check CHECK ((script IS NULL) = (engine = 'FAST') AND octet_length(script) <= 262144);
-- write-once trigger (migration.sql:316-320): add OR NEW.engine IS DISTINCT FROM OLD.engine OR NEW.script IS DISTINCT FROM OLD.script
```

- **`round_calls`** is reset to 0 in `CLEAR_ROUND` (`run-store.ts:222`) and at every round start.
  - **As built in A1:** the method is `noteAgentCall(run, {cap, roundBudgetMicroUsd, roundStartedAt, caps})`. It checks the
    round budget (`roundSpend`, from the ledger) and then the product cap, and only then counts (§5.4 order). It answers
    `NOTED | ROUND_BUDGET | PRODUCT_CAPPED | REFUSED`. Nothing gives a count back.
  - New store method `noteAgentCall(run, cap)` runs `UPDATE … SET round_calls = round_calls + 1, lease_until = now() +
    interval '480 seconds' WHERE <held> AND engine = 'DETAILED' AND step IN ('CLASSIFY','AGENT','AGENT_CHECK') AND
    round_calls < $cap RETURNING round_calls`.
  - It is written BEFORE the call, like `noteCall` (`:462-490`), so a call that dies with its process still counts.
  - The classifier, the agent's calls and the reviewer's calls all count. A transient retry is a new count.
  - 64 is the hard backstop. The tier cap (24–40, §5.5) is the working bound.
- **`script` raised to 256 KiB.** F0's armchair script was 38 KB, and the build tool admits 256 KiB (§5.3).
  - The agent's Python source is not a column. It is stored as `…/<n>/source.py`, and its key goes in `build_report`.
- No `photo_model_runs_detailed_round_check`: revisions are allowed on DETAILED now (decision 9).
- `run-state.ts`:
  - `PHOTO_MODEL_ENGINES`;
  - the new steps in `PHOTO_MODEL_STEPS` (`:75`);
  - `STEP_NEXT` for DETAILED: `PREPARE→CLASSIFY→AGENT`, `AGENT→AGENT|AGENT_BUILD|AGENT_CHECK|FINISH`,
    `AGENT_BUILD→AGENT`, `AGENT_CHECK→AGENT`, `FINISH→RENDER`;
  - `mayStep` with the engine, refusing cross-engine steps;
  - `waitingStatusOf` and `PHOTO_MODEL_WORKER_STEPS` gain `AGENT_BUILD`.
  - **No new round kind.** DETAILED rounds never call `noteCall`/`mayCall`. The runner's `kindOf` (`photo-model.runner.ts:96`)
    and the `noteCall` SQL CASE (`run-store.ts:487`) are untouched. A guard in `noteCall` refuses a DETAILED row (`engine =
    'FAST'` added to its WHERE), with a unit test.
- `draft` on a DETAILED version is `{engine:'DETAILED', tier, materials:[…], swatches:[…], evidence:[…], merged:[…],
  summary}`, with closed keys and no `score`.
- `build_report` holds the call log (per call: role agent|reviewer|classifier, model, effort, tokens, cache read/write, ms,
  tool names), the builds (per build: exit codes, parts, triangles, size deltas, union result), the escalations and the
  admin notes.
- **Storage keys** (`photo-model-keys.ts` and the API copy `storage-keys.ts`), all under the run prefix so the purge takes
  them. **As built in S0:** these forms have their own validator, `parsePhotoModelAgentKey`. `parsePhotoModelKey` (`:68`)
  keeps exactly its three forms, because the worker's `putPhotoModelObject` (`apps/worker/src/storage.ts:166`) and the API's
  `getPhotoModelObject` (`storage.service.ts:305`) read a `sha256` off every non-build key.
  - `review/photo-model/<runId>/a/<roundId>/t-<seq>-<callId>.json`: the agent's transcript after a paid call (§5.3);
  - `…/a/<roundId>/t-<seq>-r<toolUseId>-<writer>.json`: the transcript after tool results. `<writer>` is a UUID the writing
    claim makes, so two claims after a lease loss never write one object. The review bucket's storage has no conditional
    put, so the nonce and the CAS on `work.seq`/`work.transcriptSha` are what make a seq write-once. The round's opening
    message (seq 0) has no tool use and takes a fixed word in its place (A2 chooses it);
  - `…/a/<roundId>/c<j>-<seq>-…json`: the reviewer's transcript of check j, with the same two suffixes;
  - bounds: seq 0–999, check 1–9, build 1–64, tool-use id `[0-9A-Za-z_]{1,64}`, key length ≤ 256;
  - (rev 3.1) **no zoom or overview objects are stored.** Photo-derived bytes never go to the review prefix, which the worker
    can read.
  - `…/a/<roundId>/b<k>/{source.py|script.forma}`, written by the API;
  - `…/a/<roundId>/b<k>/w<wait>-<try>/{script.forma,out.glb,front.png,left.png,iso.png,report.json}`, written by the worker:
    one directory per wait and try, so a late try 1 cannot overwrite try 2's files, nor build k−1's job build k's. The
    `script.forma` there is the script that was evaluated (for a Python build, the program's output).
  - `report.json` also carries `build`, `wait` and `tries`. `parsePhotoModelSculptReport(value, {build, wait, tries})`
    returns null on any mismatch. The API reads the directory of the wait and try the row answered with, so
    `work.lastBuild` keeps `{build, waitMs, tries}`.
  - **As built in A1:** the store writes `lastBuild` itself, in the UPDATE that starts the wait.
    `waitForWorker(run, 'AGENT_BUILD', seconds, {build, work})` stores `work || {lastBuild: {build, tries: 1, waitMs}}`, where
    `waitMs` is the deadline that same statement writes. `enqueueAgain` moves `lastBuild.tries` and `lastBuild.waitMs` to the
    new wait. The nonce is `waitNonce(waitMs)`; `waitMsOf(wait)` is the inverse. No base-36 text is kept in `work`.
  - `…/<n>/build.glb` (existing), `…/<n>/script.forma` and `…/<n>/source.py`.
  - The renders keep today's `…/<n>/<sha>-<view>.png` with `PHOTO_MODEL_VIEWS`, so `parseRenders` is unchanged.

## 4. API: start, gates, refusals, credits (parts A1, B4)

- **Start body** `StartPhotoModelBody { engine?: 'FAST' | 'DETAILED' }`, strict.
  - **Rev 3.1:** today's `start` takes no body (`photo-model.controller.ts:327-344`), and mobile POSTs none
    (`apps/mobile/src/objectCapture/photoModel.api.ts:292-297`). A1 adds `@Body() body: unknown` and parses `body ?? {}`, so
    a missing body, an empty body and `{}` all mean "no engine".
  - Controller tests for each of the three (supertest with no body and no content-type; `{}`; `{engine:'FAST'}`), plus a
    test that an unknown key gives 400.
  - Missing → DETAILED when `enginesFor(vendor)` holds DETAILED, else FAST (decision 3).
  - An explicit DETAILED that is not allowed → 409 `PHOTO_MODEL_ENGINE_UNAVAILABLE`, or 503 while paused.
  - `promptVersion` is `sc-1` for DETAILED.
  - The wiring is as in rev 2: `photo-model.controller.ts:340` → `photo-model.service.ts:211` → `run-store.ts:334/356`.
- **Gates** (as rev 2):
  - `PHOTO_MODEL_DETAILED_ENABLED` (default false);
  - `PHOTO_MODEL_DETAILED_VENDOR_IDS` (default empty = nobody);
  - the `pauseDetailedStarts` set by a worker `SCULPT_UNAVAILABLE`.
  - The GET adds `engines`, and the run and version views carry `engine`.
- **Refusals on a DETAILED run:**
  - `answerQuestions` → 409 `PHOTO_MODEL_ENGINE_NO_ANSWERS`;
  - `mayAppend` → 409 `PHOTO_MODEL_ENGINE_NO_APPEND`.
  - `queueCorrection` is allowed only as one text point with layer `PARTS` and no photo, render or counts. Anything else →
    400 `CORRECTION_DETAILED_TEXT_ONLY`.
  - The existing caps (`mayStartRound`, runs per product and per day) apply.
  - **Rev 3.1, engine-dependent reserve.** `mayStartRound` holds back `PHOTO_MODEL_ROUND_RESERVE_MICRO_USD` = 0.66 USD under
    the product cap (`run-state.ts:403,438`). For a DETAILED round the reserve is the converse worst call, 0.82 USD
    (§5.2).
- **Credits port (B4).** `PhotoModelCharge { charge(vendorId, operationKey, engine): Promise<'OK'|'EXHAUSTED'>;
  refund(vendorId, operationKey) }` (new, `apps/api/src/photo-model/charge.ts`).
  - The operation key is `pm-<runId>-<roundId>`.
  - It is called in the same transaction that queues the round (`enrol`, `queueRound`).
  - Refund happens when a round ends without a version (FAILED, CANCELLED before READY).
  - **Launch costs (owner, 2026-12-13, rev 3.1):** in main's scan-credit unit, where a product scan costs 10:
    - FAST round 10;
    - DETAILED round 20;
    - the **first revision round of a run free**, later revisions 5 each.
    - `PHOTO_MODEL_CREDIT_COST = { FAST: 10, DETAILED: 20, REVISION: 5, FIRST_REVISION: 0 }`.
    - A revision is any CORRECTION round of a run. That FAST corrections follow the same rule is **to confirm**; the
      proposal is yes, one rule for both engines.
    - A refunded round never counts as the free one.
  - On this branch the adapter is `NoCharge` (always OK, logs the would-be charge). After the P0 merge, `ScanCreditsCharge`
    wraps `VendorScanCreditsService.spend/refund`. That needs new kinds `photo_model_fast` and `photo_model_detailed` in
    main's CHECK-held `VENDOR_SCAN_KINDS`, plus `photo_model_revision`, and a migration on main's table. That is part P0b
    (§13).
  - `EXHAUSTED` → 403 `SCAN_CREDITS_EXHAUSTED`, with main's existing exception and sentence. **To verify** that main
    already has the vendor sentence.

## 5. The agent loop (parts A2, A3)

**5.1 Steps of a DETAILED round** (runner methods; `step()` at `photo-model.runner.ts:398` and `prepare()` at `:417` check
the engine first):

1. **PREPARE** (`prepareAgent`): the live set and slot checks as FIRST (`:434-461`), and the photo plan.
   - Overviews are the call photos at the 1024 px edge (`CALL_PHOTO_EDGES[1]`), which is F0's overview size.
   - `work = {phase:'CLASSIFY', seq:0}`.
2. **CLASSIFY:** one `capture-precheck` call (Haiku) through `generate` (§5.5). It sets `work.tier`. A failure → MODERATE.
3. **AGENT:** load the transcript `t-<seq>.json`, then `noteAgentCall`, then `converse` (`capture-build`).
   - The assistant content is appended **verbatim**, thinking blocks and signatures included, and written as `t-<seq+1>`.
     `work.seq` is set BEFORE any tool runs.
   - Then the `tool_use` blocks run in order:
     - `zoom` runs inline;
     - `build` writes its source and goes to `AGENT_BUILD` (`waitForWorker`, deadline 180 s; job `photo-model-sculpt`);
     - `check` goes to `AGENT_CHECK`;
     - `finish` goes to `FINISH` when the loop checks pass on the last build (§6). Otherwise its tool result lists the
       failures and the loop goes on.
   - Several tool uses in one answer: zooms run first, then at most one of build, check or finish, in that order. Any
     extra one gets the tool result "one build, check or finish per turn".
   - An answer with no tool use gets "Continue with the tools; finish when done." (`f0v3.py:232-233`). Two such answers in
     a row → FINISH with the last passing build.
4. **AGENT_BUILD**, back from the worker: read `report.json` and the 3 previews, and append the tool result (§5.3).
   - That is the report text, the per-axis size deltas against the declared size, the union result and the 3 PNGs.
   - Write `t-<seq+1>`, then AGENT.
5. **AGENT_CHECK:** the reviewer conversation (§5.3) runs to its answer within this claim. Each reviewer call is
   `noteAgentCall` + `converse` (`capture-review`), and its zooms run inline.
   - Its transcript is persisted the same way under `…/a/<roundId>/c<j>-<seq>.json`.
   - The final difference list becomes the `check` tool result. Then AGENT.
6. **FINISH** (builder thread, §7): materials, swatches, clearcoat, the version rows, then `build.glb`, `script.forma`,
   `source.py` and the version.
   - Then the **existing** `photo-model-render` enqueue → RENDER → READY (`renderJob`, `photo-model-jobs.ts:348-470`,
     unchanged).

**Hops and attempts.**

- A claim walks at most `MAX_HOPS` = 10 steps (`photo-model.runner.ts:85,323-328`). Running out today is
  `retryOrFail(run, 'INTERNAL')` (`:329`), a failure. F0's 13–21 calls were mostly zoom-only AGENT→AGENT turns.
- **Rev 3.1: the runner is single-flight.** `runOnce` joins a run in progress (`photo-model.runner.ts:283-288`), and one run
  processes up to `PHOTO_MODEL_ROWS_PER_RUN` = 3 rows **one after another** (`:299-309`, `runner-rules.ts:15`). Rows are
  claimed oldest first (`ORDER BY created_at, id … FOR UPDATE SKIP LOCKED`, `run-store.ts:401-403`). So a long DETAILED
  claim holds up every other run, FAST included.
- **Yield rule (rev 3.1; replaces "after 8 hops").** A DETAILED claim yields after **3 paid calls** (classifier, agent and
  reviewer calls all count) **or 120 s of wall time** in that claim, whichever comes first. Both are checked before the next
  call or zoom.
  - The yield is `release(run, {afterMs: PHOTO_MODEL_TICK_MS, countAttempt: false, code: 'YIELD'})` (15 s, one runner tick;
    A2 review S1, replacing `afterMs: 0`), and the runner never claims a row it gave back in the same run (below).
  - A reviewer conversation in progress also yields between its calls (its state is in `work.check`).
  - So one claim is at most 120 s plus one call (≤ 240 s), and `MAX_HOPS` = 10 is never reached (3 calls plus zooms is
    fewer than 10 hops).
- **Parallel claim slots (rev 3.1, A2).** `run()` processes up to `PHOTO_MODEL_PARALLEL_ROWS` claims concurrently (default
  2, env 1–3) instead of one after another.
  - The claim SQL is already safe for concurrent claimers (`SKIP LOCKED`, `run-store.ts:381-403`).
  - Each claim keeps its own lease, and AI leases are per vendor (`ai.client.ts:328-334`), so two vendors' DETAILED runs
    proceed side by side.
  - With slots = 1, the yield rule alone keeps FAST from starving, but two DETAILED vendors would roughly double each
    other's wall time.
- **Fairness (A2 review S1).** The order is oldest-created first, and a yielded row keeps its `created_at`. Two rules keep
  an older DETAILED row from taking every claim of a run:
  - the yield's release waits one tick (15 s), so a yielded row is not due again at once;
  - one run of the runner can last minutes (3 bounded claims), so that wait alone is not enough: `run()` passes the ids of
    the DETAILED rows it gave back (`delayed`) to `claim(exclude)`, which passes them over
    (`AND id <> ALL($exclude::text[])`; an empty list leaves the statement as it was).
  - So in one run each DETAILED row is claimed at most once, and the next oldest due row (a FAST run, say) gets the next
    claim. With two yielding DETAILED rows ahead of it, a FAST row is the third claim of the first run. A young FAST row
    waits at most about one tick plus one bounded claim per older DETAILED row (3 rows a run).
  - Test: `photo-model.runner.detailed.spec.ts`, "two DETAILED rows that yield and one younger FAST row"; the SQL is in
    the probe (`test/photo-model-agent-sql.probe.ts`).
- AGENT→AGENT is an `advance` to the same step (allowed in `STEP_NEXT`,
  §3). `advance` resets `attempts` to 0 (`run-store.ts:444`), so the claim's `attempts + 1` (`:404`) can never reach
  `PHOTO_MODEL_MAX_ATTEMPTS` = 3 (`run-state.ts:265`; sweep `run-store.ts:801`) during a healthy loop.
- A yield costs 15–30 s (due after one tick, claimed at the next tick after that). At about 20 calls per round that is
  about 7 yields, ≤ 210 s.
- The FAST path keeps `MAX_HOPS` unchanged.

**Wall time.**

- F0 model time was 3.5–7 minutes per product.
- A build adds at most a 15 s tick (`runner-rules.ts:14`) plus the job (python ≤ 20 s, eval ≤ 60 s, 3 previews, typically
  2–5 s). With about 10 builds that is up to about 2.5 minutes.
- Then FINISH plus the Blender render (deadline 1500 s, `packages/jobs/src/photo-model.ts:86`; measured on FAST, **to
  verify** for DETAILED GLBs).
- With the yield waits: about **9–16 minutes** per round for one DETAILED vendor.
  (A2 review S1: a yield now waits one tick before it is due, 15–30 s instead of ≤ 15 s, which adds up to about
  2 minutes at the top of this range.)
- **Two DETAILED vendors at once (rev 3.1 check):**
  - with 2 slots, about the same 9–16 minutes each, plus the AI-ceiling reserves running in parallel;
  - with 1 slot, about 16–28 minutes each.
- Mobile's 15-minute poll (`photoModel.api.ts:302-303`) is therefore **exceeded in the worse cases**. Mobile then shows its
  existing keep-going line and "Yenile"; nothing breaks.
- B3 raises mobile's limit to 30 minutes for a DETAILED run. The skeleton lives with the keep-going line.
- The optional Redis wake-up (rev 2 §8) moves into A2 as a stretch item if the skeleton measures over 12 minutes.

**5.2 `AiClient.converse` (part A1, `ai.client.ts`; new types in `ai.types.ts`)**

- **Request.** `{feature: 'capture-build'|'capture-review', vendorId, operationId, systemPrefix, tools, messages, effort,
  maxTokens, timeoutMs, leaseScope: 'build', signal}`.
  - `tools`: 1–4 entries `{name, description, input_schema}`, names `^[a-z_]{1,32}$`, ≤ 8 KB in all.
  - User blocks: `text`, `image` (`cache?`) and `tool_result {tool_use_id, content: (text|image)[], is_error?}`.
  - Assistant blocks are **opaque provider blocks** (`text`, `thinking`, `redacted_thinking`, `tool_use`). They are passed
    back unchanged and validated only for type and size.
- **Limits** for `converse` only. `generate` keeps every existing limit:
  - ≤ 120 messages;
  - ≤ 64 images;
  - ≤ 3 cache breakpoints: the system (automatic), one fixed image (the last overview) and one moving breakpoint on the
    last block of the newest user message, as F0 did (`f0v3.py:221-228`);
  - JSON envelope ≤ 2 MiB (scripts appear inside `tool_use` inputs);
  - image data ≤ 12 MiB (`AI_CAPTURE_IMAGE_DATA_CHARS`);
  - counted prompt ≤ 100 000 tokens (`CONVERSE_MAX_PROMPT_TOKENS`). The worst-case reserve uses that, so one Opus call
    reserves at most 100 k × 5 + 16 k × 20 = 0.82 USD.
- **Response.**
  - `{content: ProviderBlock[], stopReason, usage, callId, model, durationMs}`.
  - `end_turn` and `tool_use` are success.
  - `max_tokens` → `AI_MAX_TOKENS`, and `refusal` → `AI_REFUSAL`, both booked as today.
  - No JSON parsing in the client.
- The same pre-checks as `generate` (`:272-356`): vendor id shape, build scope, deadline ≤ lease TTL − 5 s, ceilings and
  reserves, `assertAiModelPriced`, and one ledger row per call.
  - **Merge note:** `converse` shares `generate`'s reserve and ledger helpers. Keep it a separate method at the end of the
    class, with helpers extracted rather than edited in place, so the P0 merge's conflict in this file stays in the reserve
    code it already conflicts on.
- **Pruning.** When the count step reports more than 90 k prompt tokens, the runner replaces the images of the oldest
  `tool_result` blocks with the text `[zoom N removed to save space; zoom again if needed]` (or `[preview of build K
  removed]`) until the prompt is under 70 k. It then writes a new transcript seq.
  - That costs one cache rewrite (about 0.35 USD at 70 k).
  - F0 never passed 67 k.
  - Assistant blocks are never edited.

**5.3 Tools** (system prompt `sc-1` = F0 v3's `system_prompt()`, `f0v3.py:156-188`, plus the forma spec text read from
`infra/vendor/forma/spec-0.4.6.txt`; the tool descriptions are F0's, `f0v3.py:136-154`)

- **zoom**`(photo, x0, y0, x1, y1)`, in the API.
  - It crops the **original** photo with `sharp`: the stored set photo at up to 2048 px, as the builder reads it
    (`photo-model.runner.ts:735`), not the 1024 px overview. F0 zoomed full-resolution frames, so zoom detail may be lower
    in production (**to verify** in the skeleton).
  - The scale is F0's: `min(1, 1400/max side) × clamp(700/max side, 1, 3)`.
  - It overlays a 25 px cyan grid and a 100 px yellow grid, aligned to absolute original-pixel multiples, as an SVG
    composite.
  - Output: JPEG q80 plus F0's text line (`f0v3.py:53-55`).
  - It refuses regions under 20 px, and a photo index outside the set.
  - **Rev 3.1:** the crop is **re-made on replay**, not stored. It comes from the same stored set photo (its sha is checked
    against the set), with fixed parameters and `sharp` pinned at 0.35.4 (`apps/api/package.json:87`), so the bytes are
    identical. The transcript keeps only the zoom parameters and the crop's sha, and a sha mismatch is only a cache miss
    (logged). The same rule makes the 1024 px overviews byte-identical for the cached prefix: they are re-encoded at each
    call, with their shas in `work.photoPlan`.
- **build**`(language: 'python'|'forma', code)`.
  - `code` ≤ 64 KiB for Python, and ≤ 256 KiB for forma or for Python's output.
  - The worker runs Python (if any), then `forma eval --scene --strict --critique --no-fs --json --unit mm --out out.glb`,
    then the union epilogue (§6.1), then `forma render --scene --no-fs --view front|left|iso --size 768`.
  - Python failures, forma exit 1 or 3, and timeouts are **tool results with `is_error: true`**, never job failures (as rev 2
    §8).
- **check**(), at most `tier.checks` times (§5.5).
  - The reviewer gets F0's prompt (`f0v3.py:94-100`): the overviews, the last build's 3 previews and its own `zoom`.
  - It may not question the declared overall size, and makes at most 8 calls.
  - The agent's system prompt keeps F0's rule: verify each point by zooming.
- **finish**`(swatches[], evidence[], summary)`.
  - `swatches`: as in F0, `{material, photo, x0..y1, width_mm}`.
  - `evidence`: `[{part, photos:[≥2]}]`.
  - `summary` ≤ 300 characters, admin-only.

**Resume after a lease loss mid-loop.** The row keeps `work = {phase, seq, transcriptSha, roundStartedAt, tier, escalated, builds, lastBuild,
lastPassingBuild, checksUsed, check?: {j, seq}}`. On the next claim:

- the transcript `t-<work.seq>` is read and its sha is checked against `work.transcriptSha`. Transcripts hold images **by
  reference** (`{ref:'photo',i}`, `{ref:'zoom',photo,x0,y0,x1,y1,sha}`, `{ref:'preview',build,view}`), never inline base64. The runner
  resolves them to bytes before each call, so a seq object is tens of kB, not about 5 MB;
- an assistant turn with `tool_use` blocks and no results re-runs them. Zoom re-crops (rev 3.1). A build whose
  `report.json` exists is read, not rebuilt; otherwise it is re-enqueued with a new wait nonce (the rev-2 job-id rule).
- A noted call with no stored answer stays counted in `round_calls` and in the ledger, at its worst case when no usage came
  back (`ai.types.ts:193-196`). The loop re-sends from the last stored transcript. The cache is then probably cold.
- A failure to read the transcript → the round fails `INTERRUPTED` (existing code).
- **Commit (rev 3.1).** Transcript objects are named `t-<seq>-<callId>.json` after a call, or `t-<seq>-r<toolUseId>.json`
  after tool results. The step commits with a compare-and-set:
  `UPDATE photo_model_runs SET work = $new WHERE <held> AND work->>'seq' = $prevSeq AND work->>'transcriptSha' = $prevSha`.
  - A failed CAS means another claim moved on. This one stops without a write.
  - Objects never committed (orphans) are ignored on read and removed with the run prefix by the purge.

**5.4 Budgets, timeouts, failures**

- **Rev 3.1, set re-check.** `setStillHolds` (`photo-model.runner.ts:378`; used before calls at `:1179`) runs before every
  classifier, agent and reviewer call and before every zoom. It covers consent, the live set and the product. When it ends
  the run, nothing more is sent or cropped.

- **Before each call (rev 3.1 order):**
  1. `setStillHolds`;
  2. the round budget: **round spend from the ledger** < the tier budget. The round spend is `SUM(cost)` of `ai_calls` rows
     with `operation_id = 'pm-<runId>'` and `created_at >= work.roundStartedAt` (`schema.prisma:348-363`: `id`,
     `operation_id`, `created_at`). One run has one round at a time, so this is exact, and it includes worst-case bookings
     of calls whose answer was lost. `work.roundStartedAt` is set once at PREPARE.
     **As built in A1:** it is the PREPARE claim's `ClaimedRun.claimedAt`, the database's `now()` of the claim statement
     (cut to the millisecond), so the sum compares the database's clock with itself, never the API's.
  3. the product cap (`productUsage` < cap, the `mayRetryUnderCap` rule, `run-state.ts:450-452`);
  4. only then `noteAgentCall(cap)`.
  - `work.spentMicroUsd` is removed.
  - Both compare **spend so far**, not spend plus a worst case. With a 0.82 USD worst case, SIMPLE would otherwise stop at
    0.38 USD, under the console's 0.82.
  - So a round or a product can end at most one call over its budget (≤ 0.82 USD, typically 0.02–0.12 per F0 call). That
    is rev 2's accepted rule for the product cap (`photo-model.runner.ts:1182-1185`). F0 stopped at 85 % of its cap
    (`f0v3.py:220`).
  - If any of them fails: with a passing build → FINISH; without one → fail `PRODUCT_CAPPED` (product cap) or
    `DRAFT_UNUSABLE`.
- **Timeouts:** 180 s at `medium` and 240 s at `high`. F0's longest call was 112 s; the rule is 1.5× the longest call plus
  margin. Both are under the build lease less 5 s.
- **`maxTokens`:** 12 000 at `medium` and 16 000 at `high`. F0's largest output was 10 764 tokens.
- **Failure rules for agent and reviewer calls** (a new `aiFailureEffect` branch for `engine === 'DETAILED'`; a new
  `AiErrorCode` fails to compile without a row):

  | AI row | DETAILED call |
  |---|---|
  | `AI_MAX_TOKENS` (billed) | not appended; the text "your last answer was cut off; work in smaller steps" is added to the last user message; next call. The second time → FINISH with the last passing build, else `DRAFT_UNUSABLE`. |
  | `AI_INVALID_OUTPUT` (bad block shape) | the same as `AI_MAX_TOKENS` |
  | `AI_REFUSAL`, `AI_INPUT_TOO_LARGE` | FINISH with the last passing build, else fail with the code |
  | `TRANSIENT` | the existing 15-minute retry (`run-state.ts:262`); the cache goes cold (+~0.25 USD). The second → FINISH or fail. |
  | `BUDGET`, `BUSY`, `CONFIGURATION` | as today (wait, 60 s uncounted release, fail) |
  | `AI_REQUEST_INVALID`, `AI_PROVIDER_REQUEST` (A2 review S2) | FINISH with the last passing build, else fail with the code; **no claim pause**. The request is the model's own conversation, so a refusal is this round's, not the deployment's. `AI_PROVIDER_AUTH`, `AI_NOT_CONFIGURED`, `AI_MODEL_UNPRICED` and `AI_SLOT_INVALID` stay configuration faults (fail and pause claims). |

  - A reviewer failure never fails the round. The `check` tool result says "review unavailable; continue", and the check
    still counts.

**5.5 Automatic difficulty: classifier, tiers, escalation (part A3)**

- **Classifier.** One `capture-precheck` call through `generate` (Haiku 5.5, approved; effort `low`; ≤ 2 048 tokens, the feature cap, rev 3.1;
  structured schema).
  - Input: the overviews re-encoded at 768 px (≤ 12 images, under the 20-image limit), the declared W×D×H, category, the
    vendor's materials/colours hints, and whether the product has an earlier FAST version with `BUILDER`/`DETAIL` FAIL
    rows.
  - Output (closed): `{tier: 'SIMPLE'|'MODERATE'|'COMPLEX', features: ('curved_profile'|'scallop_or_carving'|'turned'|
    'upholstery'|'many_parts'|'glass'|'metal_frame'|'tapered_or_flared')[], reason: string ≤ 120}`. There is no `score` key
    (plan rule 21).
  - Code rule on top: `upholstery` or `scallop_or_carving` → at least MODERATE; `upholstery` together with
    `curved_profile` → COMPLEX.
  - Cost: about 11 × 0.6 k image tokens at 1 USD per million, about **0.01 USD**.
  - Lease: the plain `vendor:<id>` lease. A collision with the vendor's own product-capture pre-check gives `AI_BUSY`,
    which is the existing 60 s uncounted release.
- **Tier table** (launch; Opus 5.5 for agent and reviewer; provisional until the measurement below):

  | Tier | Effort | Call cap (agent + reviewer) | Checks | Round budget | `maxTokens` / timeout | F0 reference |
  |---|---|---|---|---|---|---|
  | SIMPLE (box, cabinet, straight parts) | high (medium after measurement (a) passes) | 24 | 1 | 1.20 USD | 12 k / 180 s | console: 13 calls, 0.82 (high) |
  | MODERATE (profiles, turned or tapered parts, scallops) | high | 32 | 2 | 1.80 USD | 16 k / 240 s | sehpa: 21 calls, 1.29 |
  | COMPLEX (upholstery with curves, carving, many curved parts) | high | 40 | 2 | 2.50 USD | 16 k / 240 s | armchair: 18 calls, 1.50 at the cap, unfinished |
  | REVISE (a revision round, any tier) | the base tier's | 16 | 1 | 1.00 USD | the base tier's | — |

  - Env overrides: `PHOTO_MODEL_DETAILED_TIERS` (JSON, validated, each value bounded by the defaults × 1.5).
  - The test stack's `PHOTO_MODEL_PRODUCT_BUDGET_USD` goes from 3 to 6 USD (**owner, 2026-12-13**; env only, equal to the
    default). COMPLEX plus one revision is 3.5 USD.
  - **Cache TTL (rev 3.1, considered):** a 1-hour TTL on the system and overview breakpoints would survive the 15-minute
    transient retry and yields. It is not priced: `AI_PRICES.cacheWrite` is the 5-minute rate (`ai-pricing.ts:6`). Revisit
    after the measurement, with a pricing entry. Launch keeps 5 minutes.
- **Escalation** (at most once per round, recorded in `build_report.escalations`):
  - E1: two build failures in a row (Python error, or forma exit 1 or 3) at SIMPLE → MODERATE's effort (once SIMPLE runs at
    medium), caps and checks.
  - E2: the first check returns 3 or more differences at SIMPLE → MODERATE (adds the second check).
  - E3: spend reaches 75 % of the round budget with no passing build → the next tier's budget and caps (from SIMPLE or
    MODERATE), never above the product cap's headroom. With a passing build, it instead adds the line "budget nearly used:
    finish with your best build now".
  - E4 (not an escalation): 3 calls left → the same "finish now" line. At 0 → FINISH with the last passing build, or
    `DRAFT_UNUSABLE`.
- **Measurement to fill the table (paid; owner go needed; harness, not app code).**
  - Re-run the three F0 products (sehpa, console, armchair) with `f0v3.py` extended by `--effort` and `--model`. Then:
    - (a) Opus `medium` on all three;
    - (b) only with the owner's separate approval, Sonnet 5.5 `high` on all three, as a direct API call from the harness;
      the app cannot call Sonnet (`ai-pricing.ts:44`);
    - (c) the classifier on all three, recording the tier it picks.
  - The owner judges each product's 6 renders against the photos, as in F0, beside the F0 Opus-high result.
  - Estimate:
    - (a) about 0.6–0.7 × the F0 Opus-high spend (3.61 USD) = **2.2–2.6 USD**;
    - (b) half the Opus price per token, but likely more calls = **1.8–2.4 USD**;
    - (c) about 0.03 USD.
  - Cap: **5 USD total, 2 USD per product run**.
  - Result: the table above becomes measured, and a Sonnet tier is proposed only if (b) passes. Moving Sonnet out of
    `AI_PRICED_NOT_APPROVED` is then the owner's call (L2, after launch).

**5.6 Revision rounds (part A5)**

- `queueCorrection` on a DETAILED run (§4) queues origin CORRECTION, layer PARTS, with the one sentence.
- PREPARE → AGENT, with no classifier: the tier is the base version's (`draft.tier`), and the caps are REVISE's.
- The first user message holds:
  - the overviews;
  - the declared size;
  - the base version's `source.py` (or `script.forma`);
  - its 3 forma previews;
  - "The vendor asks: «<sentence>». Change only that, keep everything else, rebuild, check once if useful, finish."
- The sentence is `cleanSentence`'d (`correction.ts:40-44`) and sent inside a delimited data block, as FAST does.
- The version gets `n+1` as today.

**5.6b Stale sculpt jobs (rev 3.1).**

- `waitForWorker` always starts at `worker_tries = 1` (`run-store.ts:526`). The worker's write-back guards match only `step`,
  `worker_tries` and `worker_result_at IS NULL` (`apps/worker/src/photo-model-jobs.ts:55,60,73`; give-back `:92`;
  `expireWorkerDeadline` `run-store.ts:558-561`). So a late result from build k−1 (try 1) would be taken as build k's.
- **Fix:** the sculpt write-back and the sculpt `expireWorkerDeadline` also match the wait:
  `(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = $waitMs`. That is the nonce `waitNonce` already derives from
  (`run-store.ts:225`), so no new column is needed.
- The S0 job payload carries `{wait, waitMs, build}`. The worker writes its outputs under `b<build>/w<wait>-<try>/` (§3), and
  the API reads only the build, wait and try named in `work.lastBuild`; the report names the three once more.
- **Unit test:** start build k's wait, then deliver a write-back carrying build k−1's `waitMs` with try 1 → 0 rows, and no
  `report.json` is read for k.

**5.7 Store and worker plumbing** (restated from rev 2 §5.0 items 6–7 and §8, renamed for `AGENT_BUILD`; parts A1, B1)

- `waitForWorker`'s step type becomes `'SCAN_MEASURE' | 'AGENT_BUILD'` (`run-store.ts:522`), still checked by `mayStep` with
  the engine.
- `enqueueAgain`'s SQL list becomes `step IN ('SCAN_MEASURE','RENDER','AGENT_BUILD')` (`:543`).
- The job id carries the wait nonce: `photoModelJobId` gives `pm-sculpt-<runId>-<wait>-<try>` (`packages/jobs/src/photo-model.ts:69-72`).
  A later build or a re-enqueue is a new job; a doubled enqueue of one try is not.
- `SCULPT_UNAVAILABLE` is added to both worker code lists (`run-state.ts:201`, `packages/jobs/src/photo-model.ts:101`).
- `workerFailureEffect` (`run-state.ts:296-299`) gains an `AGENT_BUILD` branch: `SCULPT_UNAVAILABLE` → `FAIL_ROUND` (or FINISH
  with the last passing build) with `pauseDetailedMs` = 30 minutes. That is `PhotoModelPause.pauseDetailedStarts(ms)`, new,
  next to `pauseStarts` (`photo-model.pause.ts:15`). It pauses DETAILED starts only, never all enrolment.
- `workerDeadlineEffect` (`:309-312`) at `AGENT_BUILD`: re-enqueue once, then the tool result "build timed out" (§8).
- **Worker config** (`apps/worker/src/config.ts`):
  - `SCULPT_MODE` (`off|local|runner`, default `off`; `local` refused with `NODE_ENV=production`);
  - `FORMA_BIN`, `FORMA_SHA256`, and `SCULPT_PYTHON_IMAGE` / `SCULPT_FORMA_IMAGE` (digest-pinned, local only);
  - `SCULPT_SOCKET_PATH` and `SCULPT_RUNNER_TOKEN` (runner only, 32–256 bytes);
  - `PHOTO_MODEL_SCULPT_CONCURRENCY` (1–2) for the sculpt queue's Worker.

## 6. Checks (parts A2, B1)

**6.1 Same-material union (defect 1, worker).** After a strict eval passes:

- build a graph whose nodes are the named parts, and whose edges are the `lint.contacts` with `kind:'Intersecting'` whose two
  parts share one material (material per part read from `out.glb`: node → mesh → primitive material);
- for each connected component of 2 or more parts, append `<keep> = <keep> | add(<p2>) | … ` and `del("<p2>")` …, where
  `<keep>` is the part with the largest volume;
- re-run the strict eval.
- If the union fails strict, keep the un-unioned build and add to the report "parts a, b (material m) overlap; join them with
  add() in your script".
- `report.json.merged = [{keep, members}]`. The finish evidence of a merged part is the union of its members' photos.
- **To verify in B1:** a Blender render of the sehpa script before and after shows the black apron corners gone.

**6.2 Loop checks at finish** (pure, `agent-checks.ts`, run on the build that `finish` names; all must pass, else `finish`
returns the failures):

- strict OK;
- size: each axis within max(10 mm, 2 %) of W×D×H (X width, Y depth, Z height);
- min z within ±1 mm of 0, and the X/Y centre within ±5 mm;
- Σ tris ≤ 50 000 after the union;
- 1–64 parts and ≤ 16 materials;
- `evidence`: each part has ≥ 2 distinct valid photos, and every evidence part exists;
- each swatch material exists, and its region is ≥ 64 px on each side and inside the photo.

**6.3 Version rows**, as rev 2 §6: `SIZE_MEASURED` (OK, `independent:'no'`), `WATERTIGHT`, `TRIANGLE_BUDGET`,
`GLB_VALIDATION`, plus `SIZE_UNCHECKED` NOT_CHECKED if the owner keeps the tick (§14). No FLAG rows. `PART_FLOATS` (a lint
`DISJOINT`/`NEAR_GAP` finding left at finish) is admin-only.

## 7. Materials, swatches and the GLB (part A4, API builder thread)

`photo-model-builder.ts:80-90` gains a task `finish`. Add `@gltf-transform/extensions` 4.5.0 to `apps/api` (MIT, the worker's
version, `apps/worker/package.json:35`).

1. Read the chosen build's `out.glb`, after the union, ≤ 16 MiB.
2. **Clearcoat** by the F0 rule (`final_render.py:19-24`): a material with roughness ≤ 0.12 gets `KHR_materials_clearcoat`
   factor 1, coat roughness 0.03, and base roughness max(r, 0.15).
3. **Swatch (defect 2: no mirror tiling).**
   - Crop the region from the original photo with `sharp`, so photos stay in the API.
   - Flatten the lighting: divide by a Gaussian blur with σ = ¼ of the patch's short side, then rescale to the patch mean.
   - **Make it seamless by offset cross-fade:**
     - the tile is the patch minus a 20 % band;
     - the right band is blended linearly into the left edge, and the bottom band into the top;
     - the tile is then repeated plainly. No mirroring, so no diamond pattern.
   - Resize to ≤ 1024 px and encode JPEG q85, ≤ 4 swatches.
   - **Glare guard:** if more than 8 % of the patch pixels have luminance > 0.92 and saturation < 0.08, skip the swatch and
     keep the `mat()` colour (admin note `SWATCH_GLARE`).
   - **To verify** on the F0 console top, which shows the diamond today.
4. **UVs, box-projected** per triangle by the dominant normal axis, in world millimetres divided by the **tile's** real size
   (`width_mm` × tile px / patch px; the tile is the patch less the cross-fade band), so one repeat of the texture is one
   tile on the product (A4 as built, §17 item 65).
   - Only the primitives of a swatched material get them.
   - The vertices are un-welded where a vertex's triangles pick different axes. That is done with `@gltf-transform/core`
     accessors only; `functions` is not needed.
   - The base colour texture is set on the material, and the material colour factor is set to white.
   - **To verify:** that the worker's `normalizeGlb` (`flatten, dedup, resample, prune`, `apps/worker/src/glb.ts:652-655`, as rev 2 cited) and the
     mobile derivative keep `TEXCOORD_0` and the texture.
5. Write `build.glb` (≤ 6 MiB), `script.forma` and `source.py`, then the version. Then the existing render enqueue.

## 8. Running forma and the agent's Python safely (parts B1, B2)

**Threat.** The worker has the whole `env_file` and network (`docker-compose.prod.yml:240-246`). The agent's Python is
arbitrary model-written code, worse than forma's `--no-fs` language. The input is shaped by vendor photos, so prompt injection
through a photo is possible.

**One interface, two adapters** (`apps/worker/src/photo-model/sculpt.ts`; the types land in S0):

```ts
interface SculptRunner {
  run(job: { kind: 'python'; code: string } | { kind: 'eval'; script: string } | { kind: 'render'; script: string; view: 'front'|'left'|'iso' },
      signal: AbortSignal): Promise<{ exit: number; stdout: Buffer; stderrTail: string; killed: null | 'TIMEOUT' | 'OUTPUT_TOO_LARGE' | 'RLIMIT';
                                      files: { glb?: Buffer; png?: Buffer } }>;
}
```

**Limits, the same in both adapters:**

| Kind | Wall | CPU | Address space | File size | stdout | Other |
|---|---|---|---|---|---|---|
| python | 20 s | 20 s | 512 MiB | 1 MiB | 256 KiB (the script) | `python3 -I -S -B -`, code on stdin, stdlib only |
| eval | 45 s (rev 3.1; inside the 150 s job budget) | 45 s | 1.5 GiB | 64 MiB | 1 MiB (JSON) | `--strict --critique --no-fs --json --unit mm` |
| render | 20 s each (rev 3.1) | 20 s | 1.5 GiB | 16 MiB | 64 KiB | `--no-fs`, 768 px |

- F0 used python 256 MB / 20 s and forma 512 MB / 60 s.
- Every kind gets: a fresh 0700 job directory, `env` only `{PATH, LANG=C.UTF-8}`, all other descriptors closed, its own
  process group (group kill), stdin closed after the input, stderr capped at 64 KiB, and output files lstat'ed as regular
  non-symlink files with magic bytes and size caps.

**`local` adapter (test stack only; `SCULPT_MODE=local`; the worker config refuses it with `NODE_ENV=production`).**

- Both python and forma run inside `docker run --rm --network none --read-only --cap-drop ALL --security-opt
  no-new-privileges --pids-limit 32 --memory <AS> --cpus 1 --ulimit nofile=64 --ulimit core=0 --user 65534 --tmpfs /w:size=96m,mode=1777 …` with digest-pinned images.
  - python: `python:3.12-slim@sha256:<pin>`;
  - forma: `busybox@sha256:<pin>`, with the pinned binary mounted read-only.
- This is the F0 harness's isolation (`f0v3.py:61-62,71-72`), tightened (cap-drop, no-new-privileges, tmpfs).
- No model-written code runs under the worker's own uid.
- **To verify in B1:** that the test-stack worker's user can run docker (the F0 harness could, as the host user).
  Fallback: no local mode, and the sidecar on the test stack too.

**`runner` adapter: the `sculpt` sidecar (production; mandatory).**

- **Image** `infra/docker/sculpt.Dockerfile`: `debian:bookworm-slim@sha256:734a72b3…` (the blender image's base,
  `blender.Dockerfile:11`) plus `python3` (stdlib) plus the vendored forma, sha-checked.
  - Installed at `/opt/forma/forma` (root, 0555), with the GPL `LICENSE` and the source tarball beside it.
  - The runner script is `/opt/keyif/sculpt-runner.py`.
- **Compose `sculpt`:**
  - `user 10003`, `network_mode: none`, `read_only`;
  - `tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev`, `cap_drop: [ALL]`, `no-new-privileges`, `ipc: private`;
  - `pids_limit 64`, `mem_limit 2g`, `memswap_limit 2g`, `cpus 1`;
  - socket volume `sculpt-socket:/run/keyif-sculpt`;
  - no `env_file`, one variable `SCULPT_RUNNER_TOKEN`, and no healthcheck.
- **Runner duties** (from `blender-runner.py`):
  - PID 1, and non-dumpable at start (`prctl(PR_SET_DUMPABLE,0)`, `:183-189`);
  - it reads the token, then deletes it from `os.environ`;
  - it runs each job kind as a **child process** (`Popen(start_new_session=True, close_fds=True, env={…}, cwd=job dir,
    preexec_fn=setrlimit(AS, CPU, FSIZE, NOFILE=32, CORE=0))`). Model-written Python is never `exec`'d in the runner's
    interpreter;
  - wall timeout, then `killpg`;
  - the job directory is emptied after each job, and the runner exits (container restart) if that fails.
- **Why the child cannot escalate:**
  - no network;
  - it cannot read the token: the runner is non-dumpable, so `/proc/1/environ` and `mem` are closed to the uid, and the
    child's env is fresh;
  - it has no descriptor of the runner's socket (`close_fds`);
  - a new socket connection must send the `H` hello token first (the blender protocol), which the child cannot;
  - read-only rootfs, and noexec tmpfs (the interpreter reads the code from stdin);
  - CPU, memory, files and pids are bounded.
- **Protocol:** the blender frames (`blender-runner.py:19-23`).
  - `J` header `{jobId, kind, view?}`, then `S` input (≤ 256 KiB).
  - `R` result header, then `O` frames: stdout, `out.glb` (≤ 16 MiB) or one PNG (≤ 2 MiB).
  - The runner opens `SCULPT_RUNNER_CONNECTIONS` loops: **1 at launch** (rev 3.1), 2 allowed only after a load test.
- **Worker job** `photo-model-sculpt` `{type, runId, roundId, build, language, wait, tries}`, id
  `pm-sculpt-<runId>-<wait>-<try>`, deadline 180 s.
  - **Rev 3.1: one wall budget of 150 s per job**, shared by its steps. Each step gets `min(its own cap, what is left)`:
    python ≤ 20 s, eval ≤ 45 s, union ≤ 30 s, and each preview ≤ 20 s.
  - A preview that does not fit is left out, and the tool result says so.
  - Eval or union running out is the tool result "build took too long; simplify". It is not a job failure.
  - 150 s plus up to 30 s of queue wait fits the 180 s deadline. Worst case before this rule: 20 + 60 + 60 + 3 × 60 = 320 s.
  - It runs on its **own queue** `photo-model-sculpt` with its own Worker and **no `QueueGate`** (rev 2 fix 2; the gate is
    at `photo-model-queue.ts:109,142`).
  - Its steps: read the source → python (if any) → eval → union (§6.1) → 3 renders → write the outputs and `report.json`
    → the write-back. The write-back is guarded like `RECORD_RENDER_RESULT_SQL` (`photo-model-jobs.ts:68-81`) with
    `step = 'AGENT_BUILD'`.
  - Only an unavailable runner or binary is a job failure (`SCULPT_UNAVAILABLE`, which pauses DETAILED starts; rev 2 §5.0
    item 7). `workerDeadlineEffect` at `AGENT_BUILD` re-enqueues once, then gives the tool result "build timed out", not a
    round failure.
- **Boot check:** local hashes `FORMA_BIN` and the pinned image digests. The runner reports the forma sha, the version and
  `python3 --version` in its hello header.
- **Sidecar tests (B2, compose on the test host):**
  - `ip link` shows only `lo`;
  - the environment is empty but the token, and a child cannot read `/proc/1/environ`;
  - a Python `socket.create_connection` fails;
  - `open('/etc/x','w')` fails;
  - a fork bomb stops at the pids limit;
  - `while True: pass` is killed at 20 s with no process left;
  - a 300 KiB print gives `OUTPUT_TOO_LARGE`;
  - a forged connection without the token is dropped.

## 9. UI and strings (parts A6 web, B3 mobile)

**Approved vendor sentences** (owner, 2026-12-13; used exactly; `DETAILED_ENGINE_SENTENCES_RELEASED = true` in
`apps/web/src/lib/unreadSentences.ts`, with the approval date in its comment):

| Key (`vendorPhotoModel.`) | tr | en |
|---|---|---|
| `engine.title` | Model türü | Model type |
| `engine.fast` | Hızlı | Fast |
| `engine.fastHint` | Birkaç dakikada, sade çizgilerle. | Ready in a few minutes, with simple lines. |
| `engine.detailed` | Detaylı | Detailed |
| `engine.detailedHint` | Biraz daha uzun sürer; oyma, kavis ve profilleri de çizer. | Takes a little longer; also draws carvings, curves and profiles. |
| `revise.label` | Neyi değiştirelim? | What should we change? |
| `revise.placeholder` | Örnek: Tabla kenarları daha yuvarlak olmalı. | Example: The top's edges should be rounder. |
| `revise.send` | Düzeltmeyi gönder | Send the change |
| `working.detailed` | Detaylı model hazırlanıyor. Bitince burada görünecek. | The detailed model is being made. It will appear here when ready. |

- **Web (A6):**
  - the engine choice (radio cards, default DETAILED) in `PhotoModelRunCard.tsx:155-171` when both engines are offered;
  - GLB-first for DETAILED (`PhotoModelVersionCard.tsx:324-325`);
  - for DETAILED, the revision box (`revise.*`) replaces `PhotoModelCorrectionForm`. It posts `{layer:'PARTS',
    points:[{text}], baseVersionId}`;
  - answers and add-photos stay hidden;
  - `working.detailed` while a DETAILED run works.
  - The new error codes fall back to the generic line; no new sentence.
- **Mobile (B3), re-planned on top of OC-16b (ca6ad5eec):**
  - engine chips (`engine.*`) on the review step before the upload, shown only when the GET offers both engines;
  - the choice is passed to `startPhotoModel(productId, engine)` (`photoModel.api.ts:292`), which sends `{engine}`;
  - `working.detailed` in `PhotoModelResult.tsx`.
  - The same 9 sentences go into the mobile tr/en locales. Only the 6 that mobile shows are used there.
  - Accept and revision stay in the web panel in the WebView (`PanelWebView.tsx:7`).
  - The owner's phone runs development builds (owner, 2026-12-13; no TestFlight yet).
- **The skeleton needs no client change.** The phone's no-body start becomes DETAILED for an allow-listed vendor (decision
  3).
  - The vendor projection maps every internal step through the exhaustive `STEP: Record<PhotoModelStep, VendorRunStep |
    null>` (`vendor-projection.ts:35-38`). A1 maps the new steps: CLASSIFY → PREPARING; AGENT, AGENT_BUILD and AGENT_CHECK →
    DRAFTING; FINISH → BUILDING. So clients only ever see the existing vendor steps.
  - Mobile reads the run with `record()` and `member(PHOTO_MODEL_STEPS, …)` (`photoModel.api.ts:74,81-83`), so the new
    `engine`/`engines` keys are ignored. Mobile shows the newest version's `front` render, which is the existing Blender view (decision 8). The web panel
  shows the GLB.

## 10. Licence (part B2)

- **Vendor the source** (owner, 2026-12-13). `infra/vendor/forma/` holds:
  - the binary tarball (sha `28716daf…cd4`);
  - the upstream `LICENSE`;
  - the **source tarball of tag v0.4.6**;
  - `spec-0.4.6.txt` (header line naming source and licence);
  - `SOURCE.md` (URLs, tag, every sha, fetch date).
  - The LICENSE and source come from **one network fetch at build-prep time** (owner-approved); their shas are recorded
    then.
- **`THIRD_PARTY_NOTICES.md`**, new section `## Server-side programs (GPL, separate processes)`:
  - use sentence: "Command-line programs run by the worker or a sidecar container as separate processes; never linked into
    our code and never shipped to users' devices or browsers."
  - `**Sculta / forma** (v0.4.6, release tarball sha256 28716daf…cd4): wrong-nebula, GNU General Public License v3.0 or
    later (https://github.com/wrong-nebula/sculta). Unmodified upstream binary pinned by sha256; the binary, its source
    tarball, the licence and the language text spec-0.4.6.txt are kept in infra/vendor/forma/; licence at /opt/forma/LICENSE
    in the image.`
  - `**Blender** (5.2.2, linux-x64 tarball sha256 84098912789dc450e95697c4184fb8a90acbe5111c2ba4aede3fecb57806a168):
    Blender Foundation, GNU General Public License v2.0 or later (https://www.blender.org/about/license/). Unmodified
    upstream build downloaded and checked by sha256 in infra/docker/blender.Dockerfile; runs in its own container.
    Corresponding source: the upstream v5.2.2 tag.` (`blender.Dockerfile:13-16`)
- **AGENTS.md carve-out** (owner approved GPL server-side separate-process use). Draft for directly under `AGENTS.md:122`:

  > - Exception (owner, 2026-12-13): GPL programs may run server-side as separate, unmodified, sha-pinned processes in their
  >   own container or process — never linked, imported or shipped to users' devices or browsers — when recorded in
  >   `THIRD_PARTY_NOTICES.md` with their source kept under `infra/vendor/`. Covered today: Sculta `forma` 0.4.6 (OC-17,
  >   GPL-3.0-or-later) and Blender 5.2.2 (GPL-2.0-or-later, `renoda/blender` images).

  - The text goes in with B2's commit once the owner confirms the wording.
- The Python sandbox images (`python:3.12-slim`, `busybox`) are test-stack tooling only and never shipped. Production's
  sidecar uses Debian's `python3` (PSF licence, separate process). That is recorded in the same notices section.

## 11. Observability

- **Per call**, one log line: run, round, role, seq, tier, model, effort, tokens, cache read/write, ms, tools used,
  `round_calls`, and spend so far. It never holds prompt, answer, code or image data.
- **Per build:** exit codes, ms per kind, parts, triangles, size deltas, union result, killed reason.
- The admin projection shows `build_report` (calls, builds, escalations, notes), the final script, the source and the
  classifier's tier. The vendor projection never does (`vendor-projection.ts:7-8`).
- **Counters:** sculpt jobs by result, p50/p95 ms; rounds by tier and outcome; cost per round by tier (from the ledger,
  operation `pm-<runId>`).
- Build-lease fairness is as rev 2 §11. With 15–40 calls per round, a vendor running two DETAILED products takes turns at
  every call. Watch the `AI_BUSY` count.

## 12. Tests and rollout

**Unit:**

- run-state: steps and `mayStep` per engine; `noteCall` refuses DETAILED; the failure table for DETAILED calls.
- store: `noteAgentCall` bound and reset; the migration CHECKs (64, FAST = 0); `script` 256 KiB; the write-once trigger.
- converse:
  - block validation (tool_result, opaque assistant blocks kept byte-equal);
  - ≤ 3 breakpoints, 64 images, 2 MiB envelope;
  - `tool_use` and `end_turn` success, and `max_tokens`/`refusal` booked;
  - `generate` limits unchanged (the existing snapshot tests pass).
- zoom: crop bounds, grid alignment (a fixture photo with known pixel positions), identical bytes on replay, refusals.
- transcript: write-once seq, sha check, resume cases (tool_use without result, build report present or absent, noted call
  without answer).
- classifier parse and code rules; tier selection; escalation E1–E4 on scripted sequences; budget and product cap stops.
- loop checks (sehpa fixture, the asymmetric fixture: an 800×300×500 box with a mark at −Y, so the size check reads X=width, Y=depth, Z=height, the GLB
  bounds are X ±0.4, Y 0..0.5, Z ±0.15 with the mark at +Z, and the `front` preview shows the mark; failing cases); union grouping on recorded
  lint and GLB.
- finish: clearcoat rule, seamless tile (the left and right edge columns match within tolerance; no mirror symmetry), glare
  guard, box UVs (texel scale = `width_mm`), size ≤ 6 MiB.
- start: default DETAILED for an allowed vendor, FAST otherwise; explicit DETAILED refused when not allowed; unknown key 400.
- refusals: answers and append 409; correction text-only on DETAILED.
- charge port: charge and refund calls and keys; `NoCharge` on this branch.
- the vendored spec text equals the pinned binary's output.

**Worker (B1, B2):** both adapters, per §8's limits and test list; a Python build that prints the sehpa script; union on the
sehpa; a timeout as a tool result; `SCULPT_UNAVAILABLE` on a sha mismatch; a sculpt job running while Blender holds the gate.

**E2E on the test stack** (API 3300, `oc_test_1205`, web 5473):

- **Skeleton (end of A2):**
  - the owner's phone uploads a set;
  - the run is DETAILED by default, goes through CLASSIFY (or a fixed tier before A3), AGENT/AGENT_BUILD/AGENT_CHECK,
    FINISH, RENDER and READY;
  - the phone shows the front render, and the web panel shows the GLB;
  - cost and wall time are recorded.
- **Full (P8):**
  - console, sehpa and armchair-like products;
  - classifier tiers recorded;
  - swatches without diamonds;
  - no black faces;
  - one revision round;
  - accept → ADMIN_REVIEW;
  - FAST still works from phone and web;
  - a lease loss injected mid-loop (kill the API watcher during AGENT) resumes;
  - cost per round is within the tier budget.

**Rollout (test stack):** build jobs/photo-model; apply the migration to `oc_test_1205`; `SCULPT_MODE=local` with pinned
digests; restart the API watcher and the worker; `PHOTO_MODEL_DETAILED_ENABLED=true` with the test vendor;
`PHOTO_MODEL_PRODUCT_BUDGET_USD=6`. Never touch other stacks.

**Live:** only through main and `infra/deploy.sh`. It needs the **P0 merge** (`OC-15-launch-plan.md` §9), the sidecar on live,
a manual backup, and the owner's go.

## 13. Parts, tracks and order (revision 3.1)

The owner said on 2026-12-13 that **order matters, dates do not**. So this section gives a sequence and estimates, with no
weekend assumption and no calendar.

Two implementers work in parallel:

- **Track A:** API (runner, client, revision).
- **Track B:** worker, infra, sandbox, materials, mobile, credits, web.

They share no files after S0, except B4's call sites (below), which merge before A5 starts.

| Part | Track | Content | Files (main ones) | Depends on | Estimate | Reviewers |
|---|---|---|---|---|---|---|
| **S0** | A, first | Shared contracts: the `photo-model-sculpt` job zod type, its payload `{runId, roundId, build, wait, waitMs, tries, language}` and job id; the `SculptRunner` types; the report zod schema; the storage key forms and parser | `packages/jobs/src/photo-model.ts`, `photo-model-keys.ts`, `apps/api/src/photo-model/storage-keys.ts`, `apps/worker/src/photo-model/sculpt-types.ts` | — | 0.25 d | code |
| **B1** | B | **Sandbox part 1, first into security review.** The sculpt queue and Worker (no gate); the job with its 150 s budget; the `local` adapter (docker-wrapped python and forma with the §8 limits); the union epilogue; the report; the nonce-matched write-back and give-back (§5.6b); the boot check; the config refusal in production | `apps/worker/src/photo-model/sculpt*.ts`, `apps/worker/src/main.ts`, `config.ts`, `photo-model-wiring.ts` | S0 | 1.25 d | **security**, code |
| **A1** | A | Migration and run-state (engine, steps, `round_calls`); start body (`body ?? {}`) and default DETAILED; gates; `engines`; projection step map; `noteAgentCall`; engine-dependent reserve; `AiClient.converse` | `prisma/migrations/2026121410…`, `schema.prisma`, `run-state.ts`, `run-store.ts`, `photo-model.service.ts`, `photo-model.controller.ts`, `vendor-projection.ts`, `ai.client.ts`, `ai.types.ts`, `env.schema.ts` | S0 | 1.5 d | code, API, security (client) |
| **A2** | A | Runner tool loop: PREPARE/AGENT/AGENT_BUILD/AGENT_CHECK/FINISH; zoom in the API (re-crop, no storage); transcript with CAS commit and resume; reviewer; `setStillHolds` before each call and zoom; ledger-based round budget; yield rule and parallel slots; loop checks; fixed tier (MODERATE); the API-side sculpt queue producer; FINISH with the forma GLB as is → the existing RENDER | `photo-model.runner.ts` (dispatch, `run()` slots), `photo-model-job.module.ts`, new `agent-loop.ts`, `agent-tools.ts`, `agent-transcript.ts`, `agent-checks.ts`, `agent-prompts.ts`, `photo-model-builder.ts` | A1, B1 | **3–4 d** | code, API |
| **Skeleton E2E** | A + owner | The owner's phone (a development build) on the test stack | — | A2 | 0.25 d | evidence |
| **B2** | B | **Sandbox part 2: the sidecar** (image; compose; runner with child processes and rlimits; 1 connection); sidecar tests; licence vendoring (one fetch); notices; AGENTS.md draft | `infra/docker/sculpt.Dockerfile`, `infra/docker/sculpt-runner.py`, `docker-compose.prod.yml`, `infra/vendor/forma/*`, `THIRD_PARTY_NOTICES.md`, `apps/worker/src/photo-model/sculpt-runner-adapter.ts` | B1 | 2 d | **security**, code |
| **A4** | **B** (moved, rev 3.1) | Clearcoat; swatch with seamless tile; glare guard; box UVs; `@gltf-transform/extensions` in the API | new `apps/api/src/photo-model/agent-finish.ts`, `swatch-tile.ts`, `apps/api/package.json`; the FINISH hook in `photo-model-builder.ts` (one call site, agreed with A2) | A2 | 1 d | code |
| **A3** | A | Classifier, tier table, escalation, budgets per tier | `agent-tier.ts`, `agent-loop.ts`, `env.schema.ts` | A2 | 0.75 d | code, API |
| **B3** | B | Mobile engine chips, `working.detailed`, a 30-minute poll for DETAILED, on top of OC-16b; development build | `apps/mobile/src/objectCapture/{GuidedCaptureScreen.tsx,photoModel.api.ts,PhotoModelResult.tsx}`, mobile locales | A1 merged | 1 d | web (mobile), code |
| **B4** | B | Credits port and `NoCharge` with the owner's costs (10/20, first revision free, later 5); call sites at enrol/queueRound and on refund | `apps/api/src/photo-model/charge.ts`, `photo-model.module.ts`; call sites in `run-store.ts`, `round-store.ts` and the round-end paths | A1 | 0.75 d | API, code |
| **A5** | A | Revision rounds on DETAILED (API and runner) | `photo-model.service.ts`, `agent-loop.ts`, `agent-prompts.ts` | A3, B4 merged | 1 d | API, code |
| **A6** | B | Web: engine choice, GLB-first, revision box, `working.detailed`, the 9 sentences released | `apps/web/src/pages/vendor/photoModel/*`, `apps/web/src/vendor/photoModel.api.ts`, `unreadSentences.ts`, web locales | A1; A5's API contract (§4, fixed now) | 1 d | web, code |
| **P8** | both | Full E2E, results note, test-stack rollout | — | all above | 1 d | evidence |
| **P0** | third agent, or after the tracks | Merge origin/main (OC-15 §9): migrations renamed after 20261212160000; conflicts incl. `ai.client.ts` (reserves vs main's ledger; keep `converse` separate), `env.schema.ts`, worker `main.ts` | the conflict set of `OC-15-launch-plan.md:153-166` | runs when its turn comes; easier after A1 and B1 | **3.5–5 d** | code, API, security |
| **P0b** | after P0 | `ScanCreditsCharge` adapter; kinds `photo_model_fast`/`_detailed`/`_revision` in main's CHECK; migration | `charge.ts`, main's `billing/catalogue.ts`, a migration | P0, B4 | 0.5 d | API |
| **Live** | — | Manual backup, `infra/deploy.sh origin/main`, sidecar on live, owner's check | — | P0, P0b, P8, B2 approved | 1 d | owner |

**Totals:**

- Track A: S0 0.25 + A1 1.5 + A2 3–4 + skeleton 0.25 + A3 0.75 + A5 1 = **6.75–7.75 d**.
- Track B: B1 1.25 + B2 2 + A4 1 + B3 1 + B4 0.75 + A6 1 = **7 d**.
- Joint: P8 1 d. Then P0 3.5–5 d (in parallel if a third agent runs it), P0b 0.5 d, and live 1 d.

**Walking skeleton:** S0 + A1 + A2 (4.75–5.75 d on Track A), with B1 (1.25 d) beside it, plus 0.25 d on the phone. That is
**about 5–6 working days**. It needs no client change, and the phone is a development build.

**Critical path:**

1. S0 → A1 → A2 → skeleton → A3 → A5 → P8, then live.
2. In parallel, B1 → B2 (the sidecar is a production gate). A4, B3, B4 and A6 fit beside A3 and A5.
3. **P0** is the second critical chain for live: it must finish before P0b and live. With a third agent it runs beside the
   tracks; without one it adds 3.5–5 d after P8.

**Merge order:** S0 → B1 → A1 → A2 → (skeleton) → B2 → A4 → A3 → B3 → B4 → A5 → A6 → P8 → P0 → P0b → live. P0 moves
earlier if a third agent runs it, then both tracks rebase on it.

**Can start now** (once the architect accepts rev 3.1):

- S0;
- right after it, A1 and B1 in parallel;
- P0, if a third agent is assigned.

**Cut rule:** none inside the set (owner: "kesmeden ilerle"). If B2 is not security-approved by the time P8 is done,
DETAILED goes live off, and FAST carries live.

## 14. Open decisions for the owner (revision 3.1)

Decided on 2026-12-13 and written in:

- credits FAST 10 / DETAILED 20, first revision free, later 5;
- test-stack budget 6 USD;
- order over dates;
- development builds for the phone;
- Blender renders for the 6 vendor images, **pending owner confirmation, default Blender** (§2.8).

Still open:

1. **Renders:** confirm the default (Blender for the 6 images; Sculta builds the model and the GLB).
2. **Revision pricing on FAST:** does "first free, later 5" apply to FAST corrections too (proposed: yes)?
3. **P0 merge:** a third agent now, or after the tracks (adds 3.5–5 d before live)?
4. **Size tick on DETAILED accept:** keep (proposed) or drop.
5. **Measurement (§5.5):** a paid harness run, ≤ 5 USD; Sonnet high only with a separate yes.
6. **AGENTS.md carve-out wording** (§10).
7. **Docker access** for the test-stack worker (B1's local sandbox).

## 15. Risks (revision 3)

- **Script quality** was proven on two unseen products. The flare and wing curves are still flattened (F0 defect 3). The
  revision box is the vendor's lever.
- **Wall time** of 8–14 minutes is near mobile's 15-minute poll. Mitigation: the Redis wake-up (stretch in A2), and a
  smaller build count by the prompt.
- **Cache cold** on a 15-minute transient retry or after pruning: +0.25–0.35 USD each.
- **The tool loop's client change** collides with the P0 merge in `ai.client.ts`. Keep `converse` separate (§5.2).
- **Sandbox:** model-written Python is new attack surface. Two security reviews (B1, B2), and local mode only on the test
  stack inside docker.
- **Unverified items** (marked in the text): black faces gone after the union, the seamless tile on the console, `TEXCOORD`
  surviving `normalizeGlb`, the Blender render time for DETAILED GLBs, and docker access for the test-stack worker.
- **Schedule (rev 3.1):** no calendar. The tracks run 6.75–7.75 d and 7 d, and P0 (3.5–5 d) gates live.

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

## 17. Revision 3 (2026-12-13, after F0 passed and the owner's decisions)

Inputs:

- F0 passed (owner verdict, `OC-17-F0-results.md`; harness `oc17-f0/f0v3.py`, `final_render.py`, `PASS-RULES.md`);
- the owner's decisions of 2026-12-13 ("kesmeden ilerle");
- the coordinator's two added requirements: an in-app walking skeleton first, and automatic model and effort by difficulty.

Every new claim was checked at aa12ec269. API, worker, jobs and infra are unchanged since ca6ad5eec, so rev-2 cites carry
over.

1. **Loop redesigned to F0 v3** (§2.1–2.2, §5).
   - A tool-use conversation (zoom, build, check, finish) replaces rev 2's stateless ≤ 6-turn JSON loop. Rev 2's §5.0–5.5
     (`turn1…6`, `SCULPT_TIER_LIMITS`, the §5.2 answer, the §5.3 table) are withdrawn.
   - The loop runs in the API runner, one paid call per step, under the row lease.
   - `build` is a WAITING_WORKER step (`AGENT_BUILD`).
   - Zoom runs in the API with `sharp`, so the worker still never sees a photo.
   - The reviewer runs in the API.
2. **AI client** (§1 additions, §5.2).
   - Verified that `generate` cannot carry `tool_use`/`tool_result` and refuses a non-`end_turn` answer
     (`ai.client.ts:80-83,545-546`).
   - Its 32-message, 20-image and 2-breakpoint limits are below F0's runs: about 40 messages and 34–48 images.
   - New `converse` method with its own limits: 120 messages, 64 images, 3 breakpoints with a moving one, a 2 MiB envelope
     and a 100 k prompt. Assistant blocks pass back verbatim, thinking included.
   - Image pruning above 90 k.
3. **Accounting** (§3, §5.4).
   - New `round_calls` counter (CHECK ≤ 64, the tier cap 24–40), noted before each call, counting the classifier, the
     agent and the reviewer.
   - `round_tasks` stays empty on DETAILED and its CHECK stays 10. Rev 2's raise to 12 and the SCULPT round kind are
     dropped, so `kindOf` and the `noteCall` CASE are untouched.
4. **Resume** (§5.3). Write-once transcript objects per seq in storage, keyed from `work.seq` with a sha.
   - Tool replays are idempotent: zoom crops are stored, and build reports are reused.
   - A noted call with no stored answer stays counted.
5. **Caching** (§5.2): system, the last overview and one moving breakpoint, as F0 did.
6. **Per-call limits from F0's measurements** (§5.4).
   - 12 k / 16 k output tokens: F0's maximum was 10 764.
   - 180 s / 240 s timeouts: F0's longest call was 112 s.
7. **Automatic difficulty** (§5.5).
   - A Haiku `capture-precheck` classifier (approved model; its constraints checked: schema, ≤ 2 048 tokens, plain lease).
   - Tier table SIMPLE/MODERATE/COMPLEX/REVISE on Opus, with effort, caps, checks and budgets anchored on F0.
   - Escalation E1–E4.
   - Measurement plan: Opus medium, and Sonnet high only with the owner's yes, on the 3 F0 products, ≤ 5 USD.
   - Sonnet stays in `AI_PRICED_NOT_APPROVED` (`ai-pricing.ts:44`).
8. **Defects carried from F0.**
   - Same-material union epilogue (§6.1), with the epilogue tested on the sehpa script. The black faces' removal is still
     to verify.
   - Seamless offset cross-fade tiling instead of mirror tiling (§7), to verify.
   - Budget per difficulty (§5.5).
9. **Sandbox** (§8).
   - The agent's Python gets the same isolation as forma: in production a child process in the sidecar with rlimits, a
     fresh env, no network, read-only and uid 10003, never run in the runner's interpreter.
   - On the test stack it is docker-wrapped as in F0, tightened.
   - The sidecar test list is extended for Python.
10. **Scope restored** (owner):
    - P6 mobile chips (B3);
    - P7 credits (B4: a port now, the adapter after P0; FAST 1, DETAILED 2);
    - the revision box (A5, A6; via the existing `/corrections`, text only);
    - the photo swatch with box UVs (A4).
    - Rev 2's `photo_model_runs_detailed_round_check` is dropped.
11. **Default engine DETAILED** (§2.3, §4). A missing engine means DETAILED for allowed vendors, so the phone's no-body start
    gives the skeleton with no client change.
12. **Sentences.** The owner's original 9 are used exactly and marked approved (`DETAILED_ENGINE_SENTENCES_RELEASED = true`).
    Rev 2's drop to 6 is reversed, and mobile uses 6 of them.
13. **Licence** (§10).
    - Vendor the source tarball (one fetch at build-prep).
    - Notices entries for forma and for Blender 5.2.2 with its sha (`blender.Dockerfile:13-16`).
    - AGENTS.md carve-out drafted, wording to confirm.
14. **Renders** (§2.8). Proposed: the existing Blender render job for the version's six views. That drops the
    sculpt-render job, the new views and the `parseRenders` change. **The owner must confirm** (§14 item 1).
15. **Plan** (§13).
    - Shared contracts S0 first; then two tracks with disjoint files.
    - The sandbox (B1, then B2) goes first into security review.
    - Walking skeleton on the owner's phone in about 4 days (Fri 18 Dec).
    - The critical path and merge order are stated.
    - The P0 merge is flagged as outside both tracks and blocking live.
16. **Deviations from the F0 harness**, for the architect:
    - `finish` also takes `evidence` (≥ 2 photos per part), checked in code;
    - at most one build, check or finish per turn;
    - the build result adds per-axis size deltas and the union result;
    - zoom uses stored set photos of up to 2048 px;
    - previews are rendered with `forma render`, as F0 did (`f0v3.py:79`);
    - transcripts are persisted per seq;
    - the classifier and tiers are new;
    - the swatch tiling is cross-fade instead of mirror.
17. **Hops and the budget rule** (§5.1, §5.4). Ten hops per claim would fail a loop of 13–21 calls (`photo-model.runner.ts:329`),
    so the DETAILED path yields after 8. Budgets compare spend so far, accepting one call over.
18. **Open decisions** replaced (§14): render path, credit unit, P0 owner, size tick, measurement go, AGENTS wording, test-stack
    env and docker, mobile build path.

### Revision 3.2 (part A1 as built, and its review, 2026-12-14)

What A1 built where the text above was open, or differs from it. Where they differ, this list is what the code does.

31. **`round_tasks`.** Its CHECK stays 10 (item 3). The only new CHECK on the counter is `round_calls` 0–64, and 0 on FAST.
32. **Sonnet (owner, 2026-12-13; supersedes §2.6 "Sonnet stays off" and item 7's last line).** `claude-sonnet-5-5` is
    approved per feature, for `capture-build` and `capture-review` only (`AI_MODEL_APPROVED_FEATURES`), and only
    `converse` asks with the feature.
    - `converse` takes an optional per-call `model` (`AI_CONVERSE_MODELS`: Opus or Sonnet) for the tier table. Without it
      the call runs on `AI_CAPTURE_BUILD_MODEL`.
    - `generate`, every model setting and the existing features are unchanged. A Sonnet model setting still fails closed.
    - `aiCostMicroUsd` prices any priced model, so a Sonnet call always gets its ledger row.
33. **`converse` limits beside §5.2.** Its own `maxTokens` cap is 16 000 (`AI_CONVERSE_LIMITS`), not `AI_TOKEN_CAPS`'
    32 000, so the worst case is the 0.82 USD of §4 (a test ties the two).
    - Cache marks go on user `text`, `image` and `tool_result` blocks (`cache: true`), at most two beside the system's.
    - A stored assistant block that carries `cache_control` is refused, so the breakpoints cannot pass the limit.
    - `cacheTtl: '5m' | '1h'` is in the request shape, but `'1h'` is refused (`AI_REQUEST_INVALID`) until a one-hour
      cache-write rate and its ledger column exist (item 28).
    - The answer's blocks come back as plain JSON values. An unknown block type, a tool that was not offered, or a stop
      reason other than `end_turn`/`tool_use` is `AI_INVALID_OUTPUT`, booked.
34. **Start (§4).** A body that is not `{engine?}` is 400 `PHOTO_MODEL_START_INVALID` (`details.field = engine`).
    - A named DETAILED that is not open is 409 `PHOTO_MODEL_ENGINE_UNAVAILABLE`; while only the pause stands in the way it
      is 503 `PHOTO_MODEL_PAUSED`.
    - **No DETAILED runner yet.** `PHOTO_MODEL_DETAILED_RUNNER_READY` (`runner-rules.ts`) is `false` until A2 flips it.
      While false, `enginesFor` answers `['FAST']` for everybody, whatever the flag and the list say, and the runner's
      `step()` fails a non-FAST run with `ROUND_NOT_SUPPORTED`. A2 replaces that line with its dispatch.
    - The GET's caps for a product without a run use the reserve of `engines[0]`.
35. **Refusals on a DETAILED run (§4), built in A1:** `PHOTO_MODEL_ENGINE_NO_ANSWERS` (409, answers),
    `PHOTO_MODEL_ENGINE_NO_APPEND` (409, both seam calls of the photo-set append), and `CORRECTION_DETAILED_TEXT_ONLY`
    (400: layer PARTS, one point, no photo or render mark, no counts).
    - The DETAILED pause also refuses a round of a DETAILED run (503 `PHOTO_MODEL_PAUSED`). FAST runs are not paused by it.
36. **Worker effects (§5.7).** `workerFailureEffect('AGENT_BUILD', 'SCULPT_UNAVAILABLE')` is `FAIL_ROUND` with
    `pauseDetailedMs` (30 minutes). `workerDeadlineEffect('AGENT_BUILD', 2)` is a new `BUILD_TIMED_OUT`. A2 applies both
    (`PhotoModelPause.pauseDetailedStarts` has no caller yet).
    - `SCULPT_UNAVAILABLE` reads `SERVICE_UNAVAILABLE` to the vendor (an existing reason; no new sentence).
37. **Round give-back.** A later round that fails before any paid call is given back (`rounds_used − 1`). On DETAILED
    "no paid call" also means `round_calls = 0`, because `round_tasks` is always empty there.
38. **Step table.** As §3 lists it. `AGENT_CHECK → FINISH` and `AGENT_BUILD → FINISH` are not steps: a finish decided
    there goes through AGENT. Only a FIRST round may enter CLASSIFY.
39. **Left to A2:** the DETAILED AI-failure table of §5.4, and the sculpt write-back mirror in the API store (B1 owns the
    worker's statements).

### Revision 3.2 (part A2 as built, 2026-12-14)

What A2 built where the text above was open, or differs from it. Where they differ, this list is what the code does.

40. **Files.** The loop is `agent-loop.ts` (class `PhotoModelAgentLoop`, called from the runner's `step()` for a DETAILED
    run; the FAST steps are untouched), with `agent-prompts.ts`, `agent-tools.ts` (zoom, overviews), `agent-transcript.ts`
    and `agent-checks.ts`. `PHOTO_MODEL_DETAILED_RUNNER_READY` is `true`.
41. **Forma reference.** The `forma spec` text is GPL and not in the repository until B2 vendors it. The API reads it from
    `PHOTO_MODEL_FORMA_SPEC_PATH` (an absolute path, read once). Unset, unreadable, under 200 bytes or over 64 KiB: no
    vendor is offered DETAILED, and a DETAILED run found anyway fails `SCULPT_UNAVAILABLE` before any call. A failed read
    is remembered for a minute (`FORMA_SPEC_RETRY_MS`, A2 review N1), because every product view asks; a success is kept.
42. **CLASSIFY** makes no call at A2: it sets the fixed tier `MODERATE` (the feature's model, Opus; effort high; 32 calls;
    2 checks; 1.80 USD; 16 000 tokens; 240 s). The classifier, the other tiers and escalation E1–E3 are A3's (`classify`,
    `AGENT_TIERS`). E4's line ("finish with your best build now") is in: it is added with three calls left.
43. **Transcript.** One JSON object per seq holds the whole conversation with images by reference. Seq 0 takes the word
    `start` (`t-0-rstart-<writer>`); a turn without a tool use takes `continue`, a truncated answer `cutoff`, a pruned
    conversation `prune`. `work.after` names the object the row committed.
    - The compare-and-set (`WorkGuard`) is an optional argument of `saveWork`, `advance` and a build's `waitForWorker`:
      `work.seq` and `work.transcriptSha`, and the reviewer's own two under `work.check`.
    - A turn's tool results are written together when the turn is complete. A turn that builds or checks re-crops its
      zooms when the build or the review is back, so nothing half-done is stored.
    - A transcript that is missing or does not hash to the row's sha fails the round `INTERRUPTED`; a storage fault is
      retried (counted) as `STORAGE_UNAVAILABLE`.
44. **Tools in one answer.** Zooms (at most 12 a turn) and then one of build, check, finish, in that priority; any other
    one is answered "one build, check or finish per turn". A tool input that does not read is an `is_error` answer.
45. **Yield.** After 3 calls sent in the claim (a failed call counts), 120 s, or 8 steps; checked before every call and
    before a turn's tools. `runOnce` stays sequential: **the parallel claim slots of §5.1 are not built** (they change FAST
    scheduling; left for a part of their own). The release waits one tick, and a row given back is not claimed again in
    the same run (§5.1 "Fairness", A2 review S1).
    - A BUSY release (`AI_BUSY`, `AI_RATE_LIMITED`: 60 s, uncounted) keeps the round's `round_calls`, the call that was
      refused included (A2 review S5): nothing gives a count back. With one slot a vendor's own lease is rarely busy, so
      the cost is small; **to revisit with the parallel claim slots**, where two claims of one vendor can collide.
46. **Passing build.** A build is "passing" when its report is `BUILT` and `geometryCheck` holds on its `out.glb`: size,
    floor, centre, triangles, parts, materials. The size is read from the GLB's own POSITION bounds in **metres** (X width,
    Y height, Z depth) against the declared metres, never from the report's millimetres. A model 10, 100 or 1000 times off
    is named as a unit fault. A GLB with a node transform is not measured (forma writes none). A GLB over 6 MiB
    (`PHOTO_MODEL_GLB_MAX_BYTES`, FINISH's `BUILD_TOO_LARGE`) is not a passing build either, and the agent is told so
    (A2 review N3).
    - The declared size is frozen into `work.size` at PREPARE (A2 review S4). Every check and FINISH use it, not the
      product's size at the time: the product form (`PATCH /vendor/products/:id`) does **not** refuse a size edit while a
      run is live, and the agent was told the PREPARE size. A row without `work.size` is not a DETAILED round's state.
    - `finish` runs on the newest `BUILT` build. A forced finish (budget, call cap, `SCULPT_UNAVAILABLE`, a second cut-off
      or transient fault, two answers without a tool) uses the newest passing build, with no evidence and no swatches;
      `build_report.forced` says why. Without a passing build the round fails (`PRODUCT_CAPPED` for the product cap, the
      AI or worker code where there is one, else `DRAFT_UNUSABLE`).
47. **Pruning** uses the previous call's usage (the runner never sees the count step): above 90 k prompt tokens, above 56
    images or above 11 MiB of image data, the oldest tool-result images become a line of text. A conversation that still
    does not fit the client's limits is not sent (the round ends as `AI_INPUT_TOO_LARGE`) rather than refused after the
    call was counted (a refused request now ends the round without a claim pause, A2 review S2).
48. **Version rows** (§6.3): `SIZE_MEASURED` OK (`independent: 'no'`), `SIZE_UNCHECKED` NOT_CHECKED (the size tick stays,
    open decision 4), `WATERTIGHT` OK, `TRIANGLE_BUDGET` OK, `GLB_VALIDATION` NOT_CHECKED. No FLAG or FAIL row.
    `PART_FLOATS` is not written (the findings reach the agent in the build's result only).
49. **FINISH** writes `build.glb` (the forma GLB as is, at most 6 MiB), `<n>/script.forma` (the evaluated script, the union
    applied) and `<n>/source.py` for a Python build, then the version and the existing render job. Clearcoat, swatches and
    UVs are A4's (`finishGlb`); `finish`'s swatches are stored in the draft and not applied.
50. **Later rounds** on a DETAILED run fail `ROUND_NOT_SUPPORTED` at PREPARE until A5.
51. **Store.** `recordSculptResult` mirrors the worker's write-back (round, try and `waitMs`). The new statements were run
    on a throwaway PostgreSQL database with a table of the columns they touch (`test/photo-model-agent-sql.probe.ts`,
    34 checks, `claim(exclude)` included), not on the full schema.
    - The transcript object written after a paid call (the agent's and the reviewer's) is written once more when its
      write fails (`twice`, A2 review S3); the same bytes under the same name.
52. **Left open.** The Redis wake-up; `PHOTO_MODEL_DETAILED_TIERS`; whether a forma GLB passes the render job's normalise and validation
    (the skeleton E2E shows it).
53. **The worker's `TODO(A2)` is closed without a worker change** (A2 review N4). The TODO in `sculpt-job.ts` asked the
    target read to also match `work.lastBuild.build`. It is not needed for correctness:
    - every build gets a new wait, and the worker's target read, upload check, write-back and give-back all match the
      row's round and that wait (`waitMs`), so a late job of build k-1 matches no row once build k is waiting;
    - such a job writes only under its own `b<k-1>/w<wait>-<try>/` directory, and the API reads only the build, wait and
      try the row names (`work.lastBuild`), holding `report.json` to them (`parsePhotoModelSculptReport`).
    - Matching the build in the worker as well would be defence in depth only; the comment is left for B-side cleanup.

### Revision 3.2 (part A3 as built, 2026-12-14)

What A3 built where the text above was open, or differs from it. Where they differ, this list is what the code does. The
owner's tier table of 2026-12-13 (measured on three products) supersedes §5.5's Opus-only table and its E1-E3.

54. **Files.** `agent-tier.ts` holds the tier table, the classifier's prompt, schema and parser, the code rules and the
    escalation rules, all pure; `agent-loop.ts` makes the call (`classify`) and decides escalation in `commitTurn`.
    `AGENT_FIXED_TIER` is gone; `AGENT_TIERS` is re-exported from `agent-loop.ts`.
55. **Tier table (owner, 2026-12-13).** Agent and reviewer run on the tier's model, always named in the `converse` request:

    | Tier | Model, effort | Call cap | Checks | Round budget | `maxTokens` / timeout |
    |---|---|---|---|---|---|
    | SIMPLE (box: cabinet, sideboard) | Sonnet 5.5 high | 24 | 1 | 0.80 USD | 16 k / 240 s |
    | MODERATE (table) | Sonnet 5.5 high | 32 | 2 | 1.20 USD | 16 k / 240 s |
    | COMPLEX (curved, upholstered: armchair) | Opus 5.5 high | 40 | 2 | 3.00 USD | 16 k / 240 s |
    | MODERATE after its escalation | Opus 5.5 high | 44 | 3 | 3.20 USD | 16 k / 240 s |

    - Measured: Sonnet about 0.2 USD a product, Opus high 0.8-1.5 USD (the armchair needed more than 1.4 USD). Budgets
      compare spend so far (§5.4), so a round can end one call over; every budget is under the test stack's 6 USD product
      budget, which stays the binding cap (`noteAgentCall`'s product check).
    - The escalated budget is the round's whole budget (the Sonnet calls before it are in the same ledger sum) and absorbs one
      cold cache write at Opus rates: caches are per model. It has one check more than MODERATE, so a round that escalates
      after its second check still has one.
    - REVISE (A5) is not built here.
    - **Start reserve (A3 review 1).** A DETAILED round starts only while the product's booked spend is at most the cap less
      the largest round budget of the table (`PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD` = 3.20 USD, the escalated
      MODERATE), since the tier is chosen after the start: no round starts that would surely stop at PRODUCT_CAPPED midway.
      At the 6 USD test-stack budget a DETAILED round starts up to 2.80 USD spent (FAST still to 5.34). The 0.82 USD
      `PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD` stays the one-call worst case the client test ties to.
56. **Classifier.** One `capture-precheck` call through `generate`, at CLASSIFY, in the order of every paid call: the yield
    rule, the look-ahead (`captureCeilings('capture-precheck', …, 2048)`), `setStillHolds` (before any photo is read), the
    768 px photos, **the plain vendor lease** (`AiClient.acquireVendorLease`, A3 review 3), `setStillHolds` again inside the
    note, `noteAgentCall` (against
    MODERATE's budget and COMPLEX's cap of 40, since no tier is chosen yet), `paidCalls + 1`, the call.
    - Effort `low`, `maxTokens` 2 048 (the feature's cap), a structured schema, `operationId = pm-<runId>` (so its ledger row
      is in the round's sum and the product's), and **no `leaseScope`**: the plain `vendor:<id>` lease. The deadline is
      `min(60 s, AI_LEASE_TTL_SECONDS - 5 s)` (the host's `aiLeaseTtlSeconds()`; 60 s, not the pre-check's 20 s, for up to
      12 images).
    - Input: the set's photos re-encoded at 768 px (at most 12, spread evenly over the set), the product's name and category
      quoted as data, and the declared W × D × H in mm. The vendor's materials hints and the earlier FAST version's FAIL rows
      (§5.5) are not sent: the owner's brief named photos, name, category and size.
    - Output (closed): `{tier, features[], reason}`; an answer that does not read is `AI_INVALID_OUTPUT`, booked by the client.
      The code rules of §5.5 apply on top.
    - **Model gate:** none changed. The model is `AI_CAPTURE_PRECHECK_MODEL` (Haiku 5.5 by default, approved for the
      existing features and so for `capture-precheck`).
    - **Failures:** a ledger ceiling waits for the budget. A busy lease (the vendor's own pre-check) is found BEFORE the note:
      the 60 s uncounted release with **no call counted**, and the held lease is passed to `generate` (`lease`) and released
      after it. A lease lost during the call, or a rate limit, is the same release, and that call stays counted (A2 item 45).
      An abort while the process stops is a release. Every other error (refusal, invalid
      output, timeout, configuration) and a round or product budget that stops the note mean **MODERATE**: the classifier never
      fails a round, and never retries in the same claim.
    - `work.classification = {by: 'CLASSIFIER'|'DEFAULT', answered, features, code}` (closed values; the model's `reason` is
      never stored or logged), copied into `build_report.classification`. `work.tier` stays the classified name (A5 reads
      `draft.tier`).
    - The classifier is one of the claim's three paid calls for the yield rule (§5.1), so the first claim of a round now
      holds the classifier and two agent calls.
57. **Escalation (owner: only MODERATE, once, to Opus high).** Decided in `commitTurn`, when a turn's results are all in and
    before the E4 line (so the agent is never told to finish and then given a larger cap). Triggers, first match:
    - `REVIEW_DIFFERENCES`: a check whose answer (`{"differences":[…]}`, read leniently) lists 3 or more, or the tier's last
      check that still lists 2 or more (A3 review 2);
    - `BUILD_FAILURES`: the last two builds refused by the script or forma (not `BUILT`, `TIMED_OUT` or `NO_RESULT`);
    - `BUDGET`: round spend from the ledger (`roundSpend`, read only when a rule needs it) at 75 % of the tier's budget, with
      no passing build;
    - `CALLS`: `round_calls` at 75 % of the tier's call cap (24 of 32), with no passing build.
    - `BUILD_FAILURES` and `REVIEW_DIFFERENCES` fire with a passing build too, by intent (the passing build stays the forced
      finish's fallback).
    - **Never after "finish now" (A3 review 4):** once an earlier user message told the agent to finish now (E4's line, or
      the budget line), the round never escalates, so a cap is never raised after the agent was told it is nearly used.
    - `work.escalation = {from, to: 'OPUS_HIGH', trigger, roundCalls}`; `effectiveTier(work)` then returns the escalated row
      for every agent and reviewer call, the look-ahead, the note and E4. `detailedWorkOf` keeps the field and refuses a row
      whose escalation does not read, so it can never fire twice. `build_report.escalations` holds it (`[]` otherwise), and
      one log line names the trigger.
    - **The spec's E1/E2 step from SIMPLE to MODERATE is not built:** both rows are now the same model, and the owner's table
      escalates only MODERATE. SIMPLE and COMPLEX never escalate.
    - **E3 with a passing build** (any tier, no escalation): at 75 % of the budget the agent is told once "Budget nearly used:
      finish with your best build now." (`work.budgetWarned`). E4 is unchanged, on the effective cap.
    - **The tools never change mid-round.** A thinking block's signature covers the tool definitions; a changed `check`
      description would invalidate every earlier block (a 400 in the API's `"error"` mode). So the agent's tools name the
      classified tier's checks for the whole round, and an escalation that adds a check says so in that turn's message
      ("You may now call check up to 3 times in all this round."). The system prompt is unchanged too.
    - **Model switch mid-conversation:** the Sonnet transcript, thinking blocks and signatures included, is sent unchanged to
      Opus. Per the API's preserved-thinking notes (observed 2026-10-14) a model switch does not fail a request, and Opus 5.5
      reads Sonnet 5.5's thinking blocks. **Verified by the orchestrator with a paid call (2026-12-14):** a Sonnet → Opus
      switch mid-conversation with a tool call works. Caches are per model, so the first Opus call writes the cache again.
58. **Recorded, not changed.**
    - Classifier rows are `capture-precheck` ledger rows, so they count toward the vendor's 30-a-day pre-check limit
      (`precheck-store.callsSince` counts every such row with a cost), one per DETAILED round.
    - The reviewer runs on the tier's (effective) model, Sonnet included.
    - `PHOTO_MODEL_DETAILED_TIERS` (env overrides) stays open; the table is code.
    - A3 is the first code to release, yield and wait for budget at step `CLASSIFY`. The real store's `release`,
      `waitForBudget` and `claim` statements name no step, `noteAgentCall` already allows `CLASSIFY`, and the only CHECK on
      `WAITING_BUDGET` is `resume_at` being set: no store change was needed (checked by reading, not on a database).
    - Tests: scripted `generate`/`converse` only (`agent-tier.spec.ts`; `photo-model.runner.detailed.spec.ts`, "part A3").
      The classifier's exact request goes through the real `AiClient.generate` with a mocked SDK
      (`ai.client.capture.spec.ts`, "part A3"): accepted on Haiku with the schema and effort low, under the plain vendor lease,
      and recorded as one `capture-precheck` ledger row under `pm-<runId>`. The loop test shows the request, its note and its
      cost in the round's sum. The A2 tests were moved by one call where the classifier now counts.

### Revision 3.2 (part A4 as built, 2026-12-14)

What A4 built where §7 was open, or differs from it. Where they differ, this list is what the code does.

59. **Files.** `agent-finish.ts` (`finishAgentGlb`: clearcoat, swatches, box UVs, the size cap), `swatch-tile.ts` (crop,
    guards, flattened light, seamless tile, JPEG), `finish-thread.ts` (the thread entry). `photo-model-builder.ts` gains
    `PhotoModelBuilder.finish` and `runAgentFinish` (the check thread's pattern: copies handed over, 30 s, 256 MB heap, ended
    with its answer or on abort; D1, nothing on the event loop). `AgentHost.finishGlb` is wired to `builder.finish`; A2's
    identity `finishGlb` is gone. The test `fakeBuilder` runs the real `finishAgentGlb` in process.
60. **Dependencies.** `@gltf-transform/core` moves from `devDependencies` to `dependencies` of `apps/api` (the API image runs
    `pnpm deploy --prod`, so a devDependency would be missing in production) and `@gltf-transform/extensions` 4.5.0 is added
    (MIT, the worker's version, already in the store). The lockfile's `apps/api` importer is edited by hand to match. Evidence
    so far: `pnpm install --frozen-lockfile --offline` on a copy of the manifests printed "Lockfile is up to date, resolution
    step is skipped" (no outdated-lockfile error) and then stopped at `ERR_PNPM_NO_OFFLINE_META` for an expo package (no
    offline metadata); a full online install was not run. The checkout needs
    `apps/api/node_modules/@gltf-transform/extensions` **before** the code is loaded: an install, or by hand a link to
    `node_modules/.pnpm/@gltf-transform+extensions@4.5.0/node_modules/@gltf-transform/extensions`.
61. **FINISH order.** After the build's files are read: when there are swatches, `setStillHolds`, then the stored set photos
    (`framesOf`, the plan's order, as `zoom` reads them), then `host.finishGlb`, then the existing size check, the second
    `setStillHolds`, the writes and the version. A forced finish has no swatches but still gets clearcoat. A finish that
    fails or times out keeps the build's own GLB (the round still makes its version) with `buildReport.finish.error` set
    (`TIMEOUT`, `MEMORY`, `FAILED`); `ABORTED` (shutdown) ends the step.
62. **Clearcoat** exactly as §7.2 (`CLEARCOAT_*`): roughness ≤ 0.12 → `KHR_materials_clearcoat` factor 1, coat roughness
    0.03, base roughness max(r, 0.15). Not marked required (a viewer without it shows the plain material).
63. **Swatch tile (§7.3).**
    - The crop is the region in original photo pixels, rounded, from the stored photo, scaled (never enlarged) so the tile
      is at most 1024 px; the photo's own colour is kept (the colour factor becomes white, alpha kept), unlike FAST's
      swatch, which recolours to the declared colour.
    - The light: divided by a Gaussian blur of σ = ¼ of the short side, rescaled to the patch mean per channel. Above σ 8 px
      the blur is made on a copy scaled to σ 8 px and scaled back (`lightOf`): a direct σ of 300 px took seconds.
    - **Seamless by offset cross-fade, no mirror**: the tile is the patch less a 20 % band across and then down; its first
      band columns fade linearly from the columns just past the tile's right edge (which follow its last column in the photo)
      into the patch's own, likewise for rows. Everything past the band is the patch itself, so the grain keeps its direction.
      Measured on a slanted synthetic grain (`seamRatio`, step across the seam over the mean neighbour step): plain crop
      above 2.5, the tile 1.00–1.08 raw; after JPEG under half the plain crop's (block edges add to any column step).
    - JPEG q85, `image/jpeg`, sampler REPEAT, LINEAR / LINEAR_MIPMAP_LINEAR. No WebP in the API: the worker's normalise
      (`apps/worker/src/glb.ts`) already re-encodes textures to WebP for the editor.
64. **Guards (owner-approved after the measurement).** A refused swatch keeps the flat colour; the report says why.
    - `SWATCH_COLOUR`: CIEDE2000 with kL = 2 (exposure counts half) between the region's mean (sRGB) and the material's
      `baseColorFactor` (linear, converted to sRGB) above **20** (`SWATCH_MAX_DELTA_E`; **12** and a lightness bound since item 93). A walnut patch lit brighter than
      declared is about 5; a blue sofa against a cream chair about 60.
    - `SWATCH_GLARE`: §7's rule (more than 8 % of the pixels with luminance > 0.92 and saturation < 0.08), **or** the
      reflection rule: more than 8 % of the pixels brighter than the region's median luminance by 0.25 and under half its
      median saturation. The second catches a reflection that is not blown (a window on dark lacquer at luminance about
      0.75), which §7's rule alone misses (fixture in `swatch-tile.spec.ts`).
    - The reflection rule reads a low-pass copy of the region (short side 64 px, blur σ 1.6 there, about 1/40 of the region's
      short side), so a fine light pattern on a dark saturated ground (pinstripes or checks at 8–40 px periods on a 1280 px
      region) is not refused, while a broad reflection is (fixtures in `swatch-tile.spec.ts`).
    - **Finding for the owner:** §7's blown-highlight rule, per pixel, refuses a near-white material whose texture reaches
      white (a cream fabric fixture whose weave peaks clip): such a material keeps its flat colour. Kept as §7 wrote it.
    - **The cream/white boundary:** a uniform material whose pixels have luminance > 0.92 and saturation < 0.08 (white,
      off-white, pale cream when lit to near white) never gets a texture: §7's rule refuses its swatch, and such a material
      keeps its flat colour, which is right for a plain white surface (it has no pattern a texture would add).
    - The reflection rule has a saturation floor: a pixel counts when its saturation is under max(½ × the median,
      `SWATCH_GLARE_SATURATION` 0.08). Without it a neutral material (black or grey lacquer, median saturation ≈ 0) never
      counted a grey reflection band (A4 review 1; black lacquer + grey band refused, a fine grey pinstripe on black not).
    - **Declared colour:** the guard always compares with the material's declared `baseColorFactor`. The agent's prompt
      requires a colour for every material (`mat(..., color=...)`), so a factor left white is the agent's omission, and its
      swatch is held to white like any other declared colour (A4 review 2: no special case).
    - Also recorded: `SWATCH_NO_MATERIAL`, `SWATCH_DUPLICATE` (a second swatch of one material; the first counts),
      `SWATCH_UNREADABLE`, `SWATCH_TOO_LARGE`.
65. **Box UVs (§7.4).** Per triangle, the axis of the largest component of its geometric normal, in world millimetres (the
    node's world matrix; a mesh placed by several nodes takes the first, forma writes one node per mesh): a top or bottom
    takes x across and z down, a front or back x across and −y down, a side z across and −y down. One repeat is the
    **tile's** real size (`width_mm` × tile px / patch px across, the same mm per px down), not `width_mm`. Vertices are split
    by (vertex, axis) only (a welded box: 8 → 24 vertices, not 36); every attribute is copied; indices become 16-bit when
    they fit; the replaced accessors are disposed. Only the swatched material's triangle primitives without morph targets.
66. **Size cap.** Written at 1024 px; over `PHOTO_MODEL_GLB_MAX_BYTES` (6 MiB) again at 512 px; still over, without textures
    (`SWATCH_TOO_LARGE`, clearcoat kept); still over even then, the build's own bytes (`error: GLB_TOO_LARGE`), never a larger
    file that FINISH would refuse as `BUILD_TOO_LARGE` (with the real cap this cannot happen: the build is held to it). The
    textureless pass rewrites the build's own geometry, so with 32-bit indices it can be larger than the textured pass (which
    writes 16-bit ones when they fit). A GLB that needs nothing (no glossy material, no accepted swatch) is returned as the
    build's own bytes. The same input gives the same bytes (FINISH can run again after a lost lease).
67. **Build report.** `buildReport.finish` (closed keys): `clearcoat` (material names), `swatches` (per swatch: material,
    code, `deltaE`, `glare`/`reflection` shares, texture edge, `repeatMm`, texture bytes, primitives given UVs),
    `textureEdge`, `changed`, `error` (a closed code, `AgentFinishError`: `GLB_UNREADABLE`, `GLB_TOO_LARGE`, `TIMEOUT`,
    `MEMORY`, `INPUT`, `FAILED`; never an error's text). `deltaE` and the `glare`/`reflection` shares **are photo-derived
    scalars, kept on purpose**: they explain a refusal to the admin and tune the thresholds; they cannot rebuild any part of
    the photo. No colour or pixel of the photo is stored; the crop is made again from the stored photo whenever it is
    needed, and the texture in `build.glb` is the only photo-derived file.
    - Two materials of one name: the first is the one a swatch names, and the only one `applySwatch` and the clearcoat touch
      (one rule throughout).
68. **Verified downstream (offline).** On a real forma 0.4.6 GLB (`oc17-b2-sculpt:it`, `--network none`; a top
    `mat("walnut_gloss", color=(0.49,0.32,0.2), roughness=0.08)` and a metallic body): forma writes `mat()`'s colour as the
    linear `baseColorFactor` (0.49 → 0.205), the roughness as `roughnessFactor`, the material names as the script's, and
    boxes already split per face (24 vertices, so the split adds none). `finishAgentGlb` with a synthetic walnut swatch:
    `APPLIED` (deltaE 0.21, 1 primitive), clearcoat on `walnut_gloss`. Then the worker's `readGlb → normalizeGlb → writeGlb`
    (the render job's path) and `buildMobileDerivative` (25 000 triangles, 1024 px: the texture becomes WebP, `TEXCOORD_0`
    is kept unquantised, out of [0,1]) both keep the texture, the UVs and the clearcoat. Blender (`renoda/blender`,
    `--network none`) imports the normalised file with Coat Weight 1.0 / Coat Roughness 0.03 / Roughness 0.15 on the glossy
    material, an Image Texture into Base Color and a `UVMap` on the swatched mesh only, and renders it (grain, no diamond,
    no seam lines). Not checked: a real product photo (P8 / the skeleton E2E with the owner).
69. **Tests.** `swatch-tile.spec.ts` (seam metric against a plain crop, no mirror symmetry, the band keeps the patch,
    CIEDE2000 against Sharma's pairs, both guards with fixtures, determinism, repeat scale), `agent-finish.spec.ts`
    (clearcoat present and not required, texture and white factor, UVs on the swatched primitive only, 8 → 24 split, UV span
    = size / repeat, the guards leave the bytes unchanged, the 1024 → 512 → none cap on a 49 928-triangle top, the thread's
    hand-over and timeout with stand-in entries, duplicate material names), and runner cases in
    `photo-model.runner.detailed.spec.ts` ("part A4": a refused swatch, the **APPLIED path** with a real GLB whose version
    `build.glb` carries the JPEG texture, UVs and clearcoat, a failed finish with closed codes).
    - **The real thread entry** is covered by a smoke test that compiles `finish-thread.ts`, `agent-finish.ts` and
      `swatch-tile.ts` with swc to CommonJS (as the API is built) under `node_modules/.cache`, and drives it from a Worker
      through `runAgentFinish`: a broken entry fails the test (checked by breaking the import). The TypeScript entry through
      tsx still fails in this environment, as for every existing thread test (known baseline).

### Revision 3.2 (part B4 as built, 2026-12-14)

What B4 built where §4's credits port was open, or differs from it. Where they differ, this list is what the code does.

70. **Port shape (deviation from §4's `charge(vendorId, operationKey, engine)`).** `apps/api/src/photo-model/charge.ts`:
    `PhotoModelCharge { charge(vendorId, { kind, operationKey, credits }, db): 'OK' | 'EXHAUSTED'; refund(vendorId,
    operationKey, db) }`, token `PHOTO_MODEL_CHARGE`. An engine alone cannot express a revision's price, and both calls must
    run in the caller's transaction (`db`), as main's `spend/refund` take one. The kinds are named as main's
    `VENDOR_SCAN_KINDS` will name them: `photo_model_fast`, `photo_model_detailed`, `photo_model_revision`.
71. **Costs.** `PHOTO_MODEL_CREDIT_COST = { FAST: 10, DETAILED: 20, REVISION: 5, FIRST_REVISION: 0 }`; the pure
    `photoModelRoundCost({ origin, engine, priorRevisions })` returns the kind and credits, or null for a free round (a free
    round is not charged at all, so main never sees a zero-credit spend). One rule for both engines (owner, 2026-12-14:
    closes §4's "to confirm").
    - A revision is a CORRECTION round. It is free while the run has **no READY version with origin CORRECTION**
      (`queueRound` counts them under the run's lock). So a revision that ended without a version (refunded) never used the
      free one, as §4 requires, and no new column is needed.
    - **Decision (B4, to confirm with the owner):** ANSWER and PHOTOS_ADDED rounds (FAST only; a DETAILED run refuses both)
      cost nothing. The model asked the questions, and photos added to the set are not a new model. A side effect is that the
      seam's PHOTOS_ADDED transaction (`photo-set-run.guard.ts`, the caller's transaction that adds the frames) is never
      refused for credits.
72. **Call sites.** The key is `pm-<runId>-<roundId>` (`photoModelChargeKey`, 76 characters, within main's 200).
    - `enrol`: the first round's id is minted before the INSERT. The charge runs **after** a successful INSERT, so a start
      refused as CONFLICT, NO_SET, a cap or NO_PRODUCT is never charged.
    - `queueRound`: the charge runs after every check and before the first write.
    - Runner claims, resumes after a lapsed lease and retries of steps never charge: only queueing does (db-check). A
      deadlock retry of the whole transaction mints a new round id, but the earlier attempt's charge was rolled back with it.
      Idempotency per key is the adapter's contract (main's `spend` answers a repeated key without charging again).
73. **Refusal (§4's "to verify", settled).** Main already has the vendor sentence: `VendorScanCreditsExhaustedException`,
    403 **`VENDOR_SCAN_CREDITS_EXHAUSTED`** (not §4's `SCAN_CREDITS_EXHAUSTED`), "Your scan credits are used up for now.".
    This branch throws a local `PhotoModelCreditsExhaustedException` with the same code and sentence and `details.needed`.
    P0b swaps in main's exception, which adds `balance`. Nothing is charged and nothing is written:
    - a start refused in the route's transaction throws `PhotoModelCreditsExhausted`, which rolls back the inserted run (and
      the run that `enrol` ended as due in that transaction; `start` has already ended it in a statement that committed);
    - from `enrol`'s own transaction the outcome is `CREDITS_EXHAUSTED`;
    - `queueRound` answers `CREDITS_EXHAUSTED` before any write.
74. **Refunds**, in the same transaction as the statement that ends the round, for a round that made no READY version. The
    statements now return the round that was ended:
    - `failRound` and `failInterrupted` (`failRounds`, now `$queryRaw` in a transaction; the refund flag is
      `target.done_version IS NULL`, so a round finished instead is not refunded);
    - the vendor's and the system's cancel (`cancelRuns`: a `prior` CTE locks the rows and keeps the round id before
      `CLEAR_ROUND`);
    - expiry by the purge, by the start's due-run end and by the approve (`endRuns`: `due` also selects `vendor_id`,
      `round_id`).
    - **Decision (B4):** an EXPIRED run is refunded too, not only a FAILED or CANCELLED one, because it also ended without a
      version.
    - An idle run (READY or ACCEPTED: no round) and a run without a vendor give nothing back. A refund of a free round's key
      is the adapter's no-op (main's `refund` of an unknown key changes nothing). A failRound on a lost lease matches no row,
      so it refunds nothing again.
75. **Adapter on this branch.** `NoCharge`, bound in `PhotoModelModule` and exported. It answers OK and logs the would-be
    charge or refund. **Fail closed (B4 review):** `PhotoModelRunStore` requires the port (`@Inject(PHOTO_MODEL_CHARGE)`, no
    `@Optional`, no default), so a module that provides the store without binding the token is a Nest DI error at boot;
    tests pass `new NoCharge()` (or a stand-in) explicitly. `PhotoModelRoundStore` uses `runs.charge`. Whether the end
    statement runs in the caller's transaction is explicit (`db` given or not), not `db === this.prisma`. The unreachable
    "charged but not queued" branch of `queueRound` throws `PhotoModelStoreError('INVARIANT')`, which rolls the charge back.
76. **For P0b.** `ScanCreditsCharge` maps:
    - `charge` to `spend(vendorId, { kind, operationKey }, db)`, catching `VendorScanCreditsExhaustedException` as
      EXHAUSTED. Main's `spend` throws rather than answering, and takes its cost from `VENDOR_SCAN_COSTS[kind]`, so the
      three kinds go into main's catalogue at 10/20/5 and the CHECK by migration.
    - `refund` to `refund(vendorId, operationKey, db)`.
    - Things to settle in P0b:
      - main's `spend` throws 403 `VENDOR_NOT_APPROVED` for a vendor that is not approved;
      - a repeated key that was refunded is a 409 there (cannot happen here: a refunded round's id is never queued again);
      - `spend` takes the vendor row lock (`FOR NO KEY UPDATE`), which here comes after the product lock and the global
        enrol advisory lock (and, in `queueRound`, the run row lock). That lock order must stay the same everywhere.
      - **Batch refunds:** `failInterrupted` and `endDueRuns(50)` refund several vendors in one transaction, in statement
        order. Under main's vendor row lock, two such batches can deadlock, and a refund that throws rolls back the whole
        batch of ends. P0b sorts the batch's refunds by `vendor_id`, or ends the runs one by one, each under
        `retryOnDeadlock`.
      - **Main's spend errors:** map them, not only EXHAUSTED. 403 `VENDOR_NOT_APPROVED` becomes a refusal of the start or
        round with its own code. 409 `SCAN_OPERATION_REFUNDED` and `SCAN_OPERATION_CONFLICT` cannot happen here (a round id
        is never queued twice, one kind per key), so they surface as internal errors, logged.
      - **Lock order, everywhere:** product lock → enrol advisory lock → run row → vendor row (main's `withVendorLock`, taken
        inside `spend`/`refund`). Ending paths take the run rows first, then the vendor row in the refund.
      - **Boot log:** log the bound adapter's name once at start-up (`PhotoModelCharge: ScanCreditsCharge`), so a deploy
        that still runs `NoCharge` is visible.
77. **Tests.**
    - `charge.spec.ts` (20): the costs per engine and revision index, the free first revision, free ANSWER and
      PHOTOS_ADDED, the key, `NoCharge` and its module binding, Nest injecting the bound port (and failing to compile
      without one), the stand-in's contract, the charge after the insert, the
      EXHAUSTED paths, and the refund flags and keys of every end path.
    - `__fixtures__/memory-charge.ts`: a stand-in with main's contract.
    - Controller: 403 `VENDOR_SCAN_CREDITS_EXHAUSTED` for a start, thrown and as an outcome, and for a revision.
    - `stores.spec.ts`: the changed statement shapes.
    - db-check "OC-17 B4" (6) on a disposable database, with a charge table written in the given transaction:
      - a refused start leaves neither a run nor a charge, in both transactions;
      - claims and a resume do not charge;
      - a failed first round is refunded once;
      - a free revision that fails keeps the next one free, a paid revision costs 5, and one refused for credits writes
        nothing;
      - cancel and expiry refund a round in progress and nothing for an idle run;
      - `failInterrupted` and the approve's `endAfterApproval` refund a round in progress (and only once);
      - a FAST ANSWER round is never charged, even with no credits left.
    - Results: the full db-check passed 65 of 65. `tsc` is clean. `vitest src/photo-model src/ai`: 2280 passed and 12
      failed, the same 12 known failures as the baseline.

### Revision 3.2 (part A5 as built, 2026-12-14)

What A5 built where §5.6 was open, or differs from it. Where they differ, this list is what the code does.

78. **Route.** Unchanged from A1: `POST …/corrections` with `{layer: 'PARTS', points: [{text}], baseVersionId?}`. The sentence
    cap is the existing `cleanSentence` 300 characters (`CORRECTION_TEXT_MAX`); no other cap. Marks, counts, other layers
    and two points stay 400 `CORRECTION_DETAILED_TEXT_ONLY`; answers 409 `PHOTO_MODEL_ENGINE_NO_ANSWERS`; photos added 409
    `PHOTO_MODEL_ENGINE_NO_APPEND` (A1 tests kept). The base is the given READY version, or the newest; an older version may be
    named (going back), and the new version's parent is that base.
79. **PREPARE of a revision** (`agent-loop.ts`, `prepareRevision`). Only `CORRECTION` with layer `PARTS` enters; any other
    later round fails `ROUND_NOT_SUPPORTED` before anything is read (the route never queues one). The base (the runner's guard
    reads it and holds it to the set's frames) must be DETAILED with a script, a `draft.tier` and a report, else `INTERNAL`.
    The round must hold exactly the one sentence row, else `INTERNAL`; its author must hold the OBJECT_CAPTURE consent, else
    `CONSENT_WITHDRAWN`. Then PREPARE → AGENT, no classifier. `work.revision = {baseVersionId, baseN, authorId, drift,
    swatches}` (ids and closed shapes; the sentence is only in the transcript).
80. **First message (§5.6).** The overviews as in a first round; the base build's three forma previews (refs to the base
    round's `b<k>/w<wait>-<try>/` files under the same run: the preview ref gained an optional `round`); then three text
    blocks (`revisionOpeningTexts`; a converse text block holds at most 100 000 characters): the size, hint and the base's
    parts with their boxes; the base's program in a block of its own (its `source.py` when the version kept one, else the
    version's forma script; over 64 KiB, the build tool's Python cap, → `BUILD_TOO_LARGE` before any call, since every
    rebuild echoes an edited copy and the counted prompt is at most 100 000 tokens); then the agent's own `draft.summary` of the base
    quoted as data (the only "transcript summary" there is; nothing else of the base round's conversation is carried), the
    base's swatches and evidence to give again, then the sentence in a `<vendor_request>` block escaped with FAST's
    `escapeData`, and the instructions after it: change only that, edit the program, do not re-measure, the request
    outweighs the photos and the reviewer, build, check once if useful, finish with `changed`. Model-written texts in the
    message cannot spell the marker (`vendor_request` becomes `vendor-request`).
81. **Tier and caps (coordinator: keep; owner approved 2026-12-14).** The base's tier (`draft.tier`: its model, effort, `maxTokens`,
    timeout) with §5.5's REVISE row: **16 calls, 1 check, 1.00 USD** (`AGENT_REVISE_CAPS`). Escalation rules are A3's
    (MODERATE only, once): with one check, a check that lists 2 or more differences is the last check's and escalates. The
    escalated revision runs on Opus high with **20 calls, 2 checks, 1.60 USD** (`AGENT_REVISE_ESCALATED_CAPS`, new; owner
    decision pending). A base round that escalated does not start its revision on Opus (the revision starts at `draft.tier`).
    `effectiveTier` returns the REVISE row from the first call, so the tools (finish's `changed`, check's count) are fixed for
    the round.
82. **Start reserve (coordinator: keep; owner approved 2026-12-14).** A DETAILED revision holds back `PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD` = 1.60
    USD (the larger REVISE budget), not the first round's 3.20: at the 6 USD test-stack budget a revision starts up to 4.40
    USD spent. `mayStartRound(…, revision = origin !== 'FIRST')`; the vendor view uses the revision reserve when the product
    has a **live** run (`roundsLeft`, `spendUsedUp`); after an ended run the next round is a start, held to 3.20 USD.
83. **Drift check** (`agent-checks.ts`: `revisionDrift`, `driftFailures`, pure). The baseline is frozen at PREPARE from the
    base's `buildReport.partBoxes` (name, material, box in mm on the script's axes; recorded by every FINISH from A5 on). A part
    differs when any face of its box moved by more than max(2 mm, 1 % of the product's side on that axis), or its material
    changed; parts that appear or disappear are named. Overall size is still `geometryCheck`'s.
    - The bound: at most max(4, ⌈base parts / 2⌉) parts may differ. A build over it is **never a passing build** (so a forced
      finish never falls back to it); its result says so.
    - `finish` of a revision needs `changed` (a required field of the revision's own `finish` tool); every differing part
      must be named there, else finish is refused with the names. FINISH checks both again on the chosen build
      (`DRAFT_UNUSABLE` if not).
    - **Count-only baseline:** a base without `partBoxes` (made before A5: `BASE_UNRECORDED`) compares only the number of
      parts against the bound.
    - **Size edited since the base (A5 review 1, 4):** FINISH records the round's declared size (`buildReport.declaredSize`,
      metres); PREPARE compares it with the product's declared size as a declared size (to 0.1 mm, `sameDeclaredSize`), not
      with the size check's tolerance, so an 8 mm edit on a 500 mm side is found. A base without it falls back to its parts'
      box with the size check's tolerance. On a change the agent is told the old size and the base's boxes are scaled per
      axis by new over old (`scaleParts`: x, y about the centre, z from the floor), so `changed` stays enforced
      (`drift.scaled: true`).
    - Every build's result says what differs ("Against the current model (1 of at most 4 parts differ): …").
84. **Forced finish** (budget, call cap, …) keeps the base's swatches (a refused one keeps the flat colour, as at any
    finish), no evidence, `changed: null`. It never uses the base itself: without a passing build of the round, the round
    fails as before (and B4 refunds it). **Recorded risk:** a forced finish has no `changed` list, so it is held to the bound
    only: up to max(4, ⌈parts / 2⌉) parts may differ without being named (the asked change itself is one of them, so zero
    undeclared drift would refuse nearly every forced revision). `buildReport.revision.drift` lists them, and **A5 review (3)**:
    when a forced finish has more than one differing part, `buildReport.revision.unnamedDrift` is true, read by the version
    statements as one closed value (`unnamed_drift`) and shown to the admin only (`AdminPhotoModelVersionView.unnamedDrift`;
    never in a vendor projection, no check row, no vendor sentence).
85. **Consent.** `note()` asks the sentence author's consent before every paid call of a revision (agent and reviewer);
    withdrawn → `CONSENT_WITHDRAWN`, nothing more is sent. The set and the uploader's consent are `setStillHolds` as before.
86. **FINISH.** Origin, layer and parent come from the round (`recordVersion`, unchanged): origin `CORRECTION`, n+1.
    `buildReport` gains `wait`, `partBoxes` and `declaredSize` (every DETAILED version) and `revision: {baseVersionId, baseN,
    changed, unnamedDrift, drift: {changed, added, removed, differing, limit, countOnly, scaled}}` (null on a first round). No new check row; the draft's
    keys are unchanged (`tier` is the base's).
87. **Credits.** `queueRound` charges a CORRECTION round of a DETAILED run as for FAST: free while the run has no READY
    CORRECTION or ANSWER version (item 91), then 5. A revision refused by the reserve is CAPPED before any charge.
88. **Reviewer and prompt version.**
    - **A5 review (2):** the reviewer never sees the vendor's sentence. In a revision its task ends with one neutral line
      naming the parts the checked build changes against the base on purpose (the drift's names: changed, added, removed),
      and `REVIEW_DIFFERENCES` counts only differences whose `part` is not one of them (`reviewDifferences(answer,
      onPurpose)`, kept in `work.check.onPurpose`), so the asked change alone does not escalate a MODERATE revision to Opus.
      A first round's reviewer text is unchanged.
    - Prompt version: a first round's texts and tools are byte-identical to A4's (a test pins that its tools carry no
      `changed`); the revision texts are new under `sc-1`, so `promptVersion` is not raised.
89. **Files.** `agent-loop.ts`, `agent-prompts.ts` (`revisionOpeningTexts`, `agentTools(checks, revision)`), `agent-checks.ts`,
    `agent-tier.ts`, `agent-transcript.ts`, `run-state.ts`, `photo-model.service.ts` (view only), `photo-model.runner.ts`
    (host: `roundCorrections`, `authorConsentHolds`), `run-store.ts` and `admin-projection.ts` (the admin flag, item 84),
    `charge.ts`, `round-store.ts`, `run-store.ts` (items 91–92). No migration, no worker change; no vendor sentence (A6).
    Nits (A5 review 5): `</program` in the program block is written `<\/program`; the base's evidence is read as `{part,
    photos: int[]}`; the 64-part slice of `partBoxesOf` is commented (a build with more is never passing).
90. **Tests** (scripted `converse`, no paid call, no database): `photo-model.runner.detailed.spec.ts` "part A5" (a whole
    revision from a real first round to version 2 with origin CORRECTION; going back to version 1 for version 3; drift
    refused for an unnamed part and over the bound; `changed` required; the author's consent before every call; escalation
    to the escalated REVISE caps; the REVISE call cap and a forced finish; a pre-A5 base; a size edited since the base; later
    rounds that are not a PARTS sentence), `agent-units.spec.ts` (drift tolerances, bound, closed shapes, tools, the fenced
    sentence), `run-state.spec.ts` and `stores.spec.ts` (the revision reserve; A3's expectation for a later round moved from
    2.80 to 4.40 USD on purpose), `charge.spec.ts` "part A5" (free, then 5, CAPPED before any charge),
    `photo-model.controller.spec.ts` (the view's reserve for a live and an ended run), and `ai.client.converse.spec.ts` "part
    A5" (the revision's first request, with the real revision tools and a 64 KiB program, accepted by the real client
    against a mocked SDK). The marks, counts, answers and append refusals are A1's tests, unchanged and passing. The real
    `versionForRunner` returns `engine`, `script`, `draft`, `build_report` and `round_id` (read, not run on a database).
    A5 review tests: an 8 mm edit on a 500 mm side found and an unnamed part refused against the scaled base; the reviewer's
    on-purpose line (no sentence) and a difference on the changed part not escalating; a forced finish with two unnamed
    parts flagged (`unnamedDrift`) and shown to the admin only (`photo-model-admin.spec.ts`); scaling, declared-size
    comparison and the filtered count (`agent-units.spec.ts`); `</program` escaped.

91. **Owner decision 2026-12-14: ANSWER rounds are charged (supersedes B4 item 71's decision for ANSWER).** A FAST ANSWER
    round is a revision: `photoModelRoundCost` treats ANSWER as CORRECTION, and the two share one counter
    (`queueRound` counts READY versions with `origin IN ('CORRECTION', 'ANSWER')`), so "the first revision free" is the
    first CORRECTION or ANSWER round of a run; later ones cost 5 (`photo_model_revision`). PHOTOS_ADDED stays free, so the
    seam's own transaction is never refused for credits.
92. **Owner decision 2026-12-14: the vendor's cancel refunds only an unstarted round (narrows B4 item 74).**
    `cancelForVendor` refunds the round in progress only while it has started no paid call: `round_tasks` empty (FAST) and
    `round_calls = 0` (DETAILED), read in the cancel's own locked `prior` row. A cancel by the system or an admin
    (`cancelUnscoped`: a replaced set, a withdrawn consent), failures, `failInterrupted`, expiry and the approve's end refund
    as before. Tests: `charge.spec.ts` (costs, the shared counter, an ANSWER charged and refused for credits, the vendor
    cancel's statement and both outcomes) and a new db-check case in `test/photo-model-runs.db-check.ts` (FAST with a task,
    DETAILED with a call: not refunded; a system cancel of a started round: refunded). The full db-check passed 66 of 66 on a
    throwaway database (created, migrated to head, dropped).

### Revision 3.2 (texture fixes after the first real DETAILED run, 2026-12-14)

The first real run on the test stack (run `808bfdf8…`, the coffee table, versions 1 and 2) had three texture faults. The
owner's verdict: the top's size is right; the pedestal must be the light champagne beige of the photos, not dark; the top
must show real wood grain, not a flat colour that reads as bronze. What changed (supersedes item 64 where they differ):

93. **Colour guard tightened, lightness guard added** (`swatch-tile.ts`). Measured with the stored photos and the declared
    `mat()` colours (forma's colour is sRGB; the GLB's factor is its linear form, which the guard converts back, item 68):
    - Wrong swatches: the run's pedestal patch, a dim photo of a light paint, ΔE (CIEDE2000, kL 2) 17.2 in version 1
      (accepted under 20) and 19.7 after the "lighter" revision, L* 32.8 / 40.3 darker; F0's champagne declared colour
      16.0; F0's armchair patch half on the floor 10.9 but L* 30.2 darker; F0's blue sofa for the cream chair 29.8.
    - Good swatches (F0's oak and walnut tops, every run that gave one, and the coffee table's walnut close-up of photo 9
      against the run's darker declared colour): ΔE 2.8–8.9, |ΔL*| 3.7–15.1.
    - `SWATCH_MAX_DELTA_E` is now **12** (between 8.9 and 16.0) and `SWATCH_MAX_DELTA_L` **22** (|L*| apart, either way,
      between 15.1 and 30.2): both must pass. A refusal of either is `SWATCH_COLOUR`; the report adds `deltaL`.
    - Why the lightness bound: an accepted swatch replaces the material's colour (the factor becomes white), so a dim
      photo made the light pedestal dark, and a revision asking for a lighter colour changed nothing visible.
94. **Swatches are checked at the `finish` call, with feedback (OC-18 C9; also re-validates a revision's kept swatches).**
    The base's swatches are handed to a revision's agent "to give again" (item 79), so a kept swatch could hide a colour
    change; and in any round a refused swatch used to keep the flat colour silently at FINISH. Now every `finish` (first
    round and revision, after its other checks pass) runs its swatches through the builder thread's finish on the build's
    own GLB (the result is dropped; `host.finishGlb`, no paid call, nothing on the event loop; measured worst case about
    0.9 s per material with 3 glare-refused 1280 px candidates, inside the thread's 30 s). A material whose candidates are
    all refused is named in the tool result, in words only (`much darker` / `much lighter` / `a different colour` /
    `reflections`; no measured number, because the transcript is stored: OC-18 C9 asked for the values, kept out on
    purpose), with the advice to give another swatch or leave it out. **Each material is refused at most twice in a round**
    (`work.swatchWarned`, one entry per refusal, at most 32), whatever its regions, so a run of bad re-picks cannot eat the
    call cap; after that its swatches go to FINISH, which leaves the flat colour if they fail. FINISH itself always holds the
    swatch to the build's colour, so a forced finish (which keeps the base's swatches) also falls back to the flat colour.
    The revision's opening text says a swatch is the photo's colour and must match a changed colour. **Owner approved
    (OC-18 accepted in full, 2026-12-14).**
    - **Review fixes:** no refusal near the round's end: when the agent was already told to finish (E4 or the budget line),
      when `budgetWarned` is set, or when `callCap − roundCalls ≤ AGENT_FINISH_NOW_CALLS`, the finish is taken as it is and
      FINISH keeps the flat colour for a refused swatch, so the agent's own summary, evidence and swatches are never lost
      to a forced finish. The frame refusal (item 99) has its own key, `frame:<material>`, once per material, and the
      guards of the other materials run in the same answer. The cost bound: at most two guard refusals and one frame
      refusal per material (4 materials), each one agent call; **the round's call cap is the real limit** on what they
      can cost, and the end-of-round rule above keeps them from reaching it.
95. **Glossy wood: candidates and the window search** (`swatchTextureOf`). The run's lacquer swatch (photo 9, x 300–700,
    y 250–650) was refused for "reflection" 0.178; viewed, its left half was the rug and floor beside the table, not a
    window reflection. Now:
    - Up to **3 swatches of one material** are its candidates, in the agent's order (`finish` takes swatches for at most 4
      materials, 3 each: `AGENT_MAX_SWATCH_MATERIALS`, `AGENT_MAX_SWATCH_CANDIDATES`; a fourth is `SWATCH_DUPLICATE`).
      No new field: the draft keeps the list as before, so stored drafts still read.
    - The first candidate whose whole region passes both guards is used. When none does, every candidate the **glare**
      guard refused is searched: windows of 0.75 and 0.5 of each side, every 0.125 of the side, at least 64 photo px a
      side; each is held to both guards on its own (its own median for the reflection rule), and the passing window with
      the fewest glare and reflection pixels is used (ties: the nearest colour, then the larger, then the earlier
      candidate). The ranking prefers a clean window over a larger one on purpose: a smaller clean window gives a
      smaller repeat, a larger one with some reflection would put the reflection into every repeat. A window wholly inside a reflection or the rug fails the lightness bound, so it is never picked for
      being uniform. The window keeps the candidate's mm per pixel. A candidate refused for its **colour** is not searched
      (a wrong patch has no right window), and a reflection across the middle of a region leaves no window (the guard
      stays for genuinely reflective picks).
    - The report per material adds `candidates`, `candidate` (the one used), `window` and `region` (the region used, photo
      pixels: coordinates, not pixels). One report per material; `SWATCH_NO_MATERIAL` and `SWATCH_DUPLICATE` per swatch.
    - The `finish` tool's text now asks for a patch of only that material, with no window or light reflections (a side
      face or the apron of a gloss top often has none), whose colour matches the material, and allows 3 candidates.
      **Prompt version `sc-2`** (`PHOTO_MODEL_PROMPT_VERSION_DETAILED`; a run enrolled with `sc-1` keeps its record).
96. **Checked on the real photos** (a throwaway script on the stored coffee-table photos and F0's originals; no photo in
    the repository): the run's pedestal swatch is now `SWATCH_COLOUR` (versions 1 and 2); the run's lacquer rectangle
    gives a window on the table top (x 500–700, y 450–650, ΔE 7.1, ΔL* 17.6, no reflection pixels), but it is a 200 px
    corner with a 48 mm repeat (the agent's 120 mm width) and shows little grain; the photo-9 close-up
    (x 570–1270, y 620–1320) passes whole (ΔE 6.0, ΔL* 15.1) with visible grain; all of F0's oak and walnut swatches pass
    as before; both of F0's armchair swatches are refused. Real grain on this table therefore depends on the agent picking
    the close-up under `sc-2` (rulers, the new finish text, the feedback): not checked, a full DETAILED run is a paid run,
    the owner's call.
97. **Residual (not fixed):** an accepted swatch still replaces the material's colour, so a small colour change inside the
    bounds (under 22 L* apart) asked by a revision still changes nothing visible unless the agent gives a new swatch.
98. **Tests.** `swatch-tile.spec.ts` (the measured cases as region means against both bounds; a dim patch of the right hue
    refused; the window search on a reflection beside wood, with its mm per pixel; a reflection across the middle still
    refused; candidates in order, an unreadable one skipped, a colour refusal not searched; the least reflective window
    across candidates), `agent-finish.spec.ts` (3 candidates and a duplicate; the coffee table's pedestal kept flat while
    its gloss top takes a window beside a rug), `agent-units.spec.ts` (3 per material, 4 materials), and
    `photo-model.runner.detailed.spec.ts` "texture fixes" (a revision that lightens the walnut: its kept dark swatch is
    named in the tool result without a number, re-picked, version 2 `APPLIED`; sent again unchanged, version 2 keeps the
    flat colour, `SWATCH_COLOUR`), and the A4 runner case now refused twice at the finish call before FINISH. OC-18:
    `agent-units.spec.ts` (the ruled overview's size, a tick's pixel, the same bytes; the classifier's overview unchanged;
    the frame detector on run 808bfdf8's swatch and the factor line; the prompt's frame and forma lines). The controller's
    `sc-1` expectations moved to `sc-2` on purpose. Review tests (`photo-model.runner.detailed.spec.ts`): a refusal four calls
    before the cap, then the next finish taken as it is (summary kept, `forced` null, the flat colour); an `sc-1` run with
    no rulers, `sc-1` texts and no finish-time check beside an `sc-2` one; a swatch read off the overview refused once
    with the factor while the other material's guard answers in the same result. `swatch-tile.spec.ts`: windows inside a
    broad even reflection (no reflection pixels) refused by the colour and lightness guards.

99. **One coordinate frame (OC-18 C1).** The overviews are 1024 px, `zoom` and `finish` take original pixels, and run
    808bfdf8 sent 3 of 7 zooms and both swatches in overview-frame numbers (OC-18 §2.2).
    - The agent's and the reviewer's overviews (`overviewPhoto(..., rulers = true)`; the classifier's are unchanged) are
      the photo drawn at `overviewScale` inside white margins (44 px left, 24 px top, so a 1536 x 2048 photo is 794 x 1024)
      with rulers in **original pixels**: a tick and a label every 200 px and a faint yellow guide line across the photo.
      The digits are drawn as seven-segment lines (no font: the same bytes wherever the API runs; replayable, item 22).
    - The system prompt lists each photo's downscale factor ("1536x2048 (overview x2)") and says every coordinate is in
      original pixels, read from the rulers; the zoom and finish tools and the reviewer's task say the same.
    - **Detector** (`overviewFrameSuspect`): a region lies wholly inside the overview's photo size while the photo is drawn
      at 3/4 or less. A zoom gets its crop plus a line naming the frame, with the region multiplied by the factor; a
      material whose swatch regions all look so is refused at the finish call (one of its two refusals, item 94) with the
      same line. A real region in a photo's top-left corner is possible, so the zoom is never refused and the swatch is
      let through after the refusals. "Misses the product" is not tested: the API has no product mask.
    - Finding: run 808bfdf8's pedestal swatch (photo 10, 300..600 x 300..800) lies on the pedestal in both frames; its
      darkness is the photo's exposure, which the lightness bound (item 93) now catches.
    - **Prompt-version gate (review):** everything of `sc-2` (the system prompt's frame and forma lines, the zoom, finish and
      reviewer texts, the revision line, the rulered overviews, the zoom's frame line and the finish-time swatch check) runs
      only for a run enrolled with `sc-2` (`run.promptVersion`, as `photoFrames()` does for FAST). An `sc-1` run keeps
      `sc-1`'s texts and overviews byte for byte (checked against HEAD 0b0bbb27f's `agent-prompts.ts` by a throwaway
      script: system prompt, both tool sets, reviewer tools and task, revision texts identical); the FINISH guards (items
      93, 95) apply to every run. The overview's photo is resized to raw pixels, so it is JPEG-encoded once.
100. **Two forma rules (OC-18 C6)** in the system prompt's modelling rules: `mat()` is only a pipe stage
    (`top = box(...) | mat("walnut", ...)`), never a line of its own; a cutter passes through the body by at least 1 mm
    on every side, no coplanar faces. Same prompt version `sc-2`.

### Revision 3.1 (architect review of rev 3: APPROVE WITH CHANGES; owner decisions of 2026-12-13)

Each point was checked against the code at aa12ec269 before it was written down.

19. **Runner throughput** (§5.1).
    - The runner is single-flight (`photo-model.runner.ts:283-288`) and processes ≤ 3 rows one after another (`:299-309`),
      oldest first (`run-store.ts:401-403`).
    - The yield is now after 3 paid calls or 120 s per claim, replacing "8 hops".
    - New parallel claim slots, default 2: the claim is already `SKIP LOCKED`.
    - Fairness is stated.
    - The 15-minute mobile poll is re-checked with 2 DETAILED vendors: exceeded in the worse cases, so mobile shows the
      keep-going line. B3 adds a 30-minute limit for DETAILED.
20. **Stale sculpt results** (§5.6b).
    - Verified: `waitForWorker` starts at try 1 (`run-store.ts:526`), and the worker guards ignore the nonce
      (`photo-model-jobs.ts:55,60,73,92`).
    - The sculpt write-back and give-back now also match `worker_deadline_at` against the job's `waitMs`. No new column.
    - `build`, `wait` and `waitMs` are in the S0 payload.
    - A unit test covers a late write from the previous build.
21. **Sculpt job budget** (§8). One 150 s budget per job shared by its steps (eval 45 s, previews 20 s each), inside the
    180 s deadline. The old worst case was 320 s.
22. **Zoom and overviews** (§3, §5.3). Nothing photo-derived is stored in the review prefix. Crops and overviews are re-made
    deterministically on replay (`sharp` pinned at 0.35.4, the same stored photo by sha); shas are kept, and a mismatch is
    only a cache miss.
23. **`setStillHolds`** before every classifier, agent and reviewer call and every zoom (§5.4).
24. **Budget order and source** (§5.4). The budgets are checked before `noteAgentCall`. Round spend comes from `ai_calls`
    (`operation_id = pm-<runId>`, `created_at >= work.roundStartedAt`); `work.spentMicroUsd` is removed.
25. **Transcript commit** (§5.3). Objects are `t-<seq>-<callId>.json` and are committed by CAS on `work.seq` and
    `transcriptSha`; orphans are ignored and purged with the run.
26. **Clearcoat** moves to A4. The skeleton's A2 ships the forma GLB as is and needs only `@gltf-transform/core`
    (`apps/api/package.json:91`).
27. **Start body and queue producer** (§4, §13).
    - `body ?? {}`, with tests for no body, an empty body and `{}`. Mobile's no-body POST is at
      `photoModel.api.ts:292-297`.
    - The API's sculpt queue producer (`photo-model-job.module.ts:27`, `PhotoModelJobQueue`) is assigned to A2.
28. **Recommended items, taken:**
    - sidecar `SCULPT_RUNNER_CONNECTIONS=1` at launch;
    - local `docker run --cpus 1 --ulimit nofile=64 --ulimit core=0`;
    - classifier ≤ 2 048 tokens;
    - byte-identical overviews by deterministic re-encoding (not storage, per item 22);
    - a 1-hour cache TTL considered and deferred, because it is unpriced (`ai-pricing.ts:6`);
    - an engine-dependent `mayStartRound` reserve, 0.82 USD for DETAILED (`run-state.ts:403,438`).
29. **Plan** (§13).
    - A2 is re-estimated at 3–4 d, and A4 moves to Track B.
    - No calendar: the owner said order matters, dates do not.
    - The skeleton is about 5–6 working days.
    - P0 (3.5–5 d), P0b (the credits adapter, 0.5 d) and live (1 d) are listed as parts.
    - S0, then A1 and B1 can start now.
30. **Owner decisions of 2026-12-13, written in:**
    - credits FAST 10 / DETAILED 20, first revision free, later 5 (§4);
    - test-stack product budget 3 → 6 USD (§5.5);
    - order over dates (§13);
    - development builds for the phone (§9);
    - Blender for the 6 vendor images, pending owner confirmation, default Blender (§2.8, §14).

### Revision 3.2 notes (B1 implementation, 2026-12-14)

- §8 union epilogue: when the union cannot start or runs out of time, the valid un-joined build is kept as `BUILT`
  with `union: KEPT_SEPARATE` and the overlap note (code review item 4), instead of `TOO_SLOW`.
- A job picked up with under 6 s left gives its try back (`NO_RESULT`, `PICKED_UP_TOO_LATE`); the API re-enqueues once.
- Step clocks start when the step gets the sandbox (`SculptRunner.run(..., onStart)`); local mode forces concurrency 1.
- Local mode needs `SCULPT_LOCAL_ALLOW=1` and is refused in production regardless; the forma pin is the code constant,
  re-checked inside the container (`sha256sum /forma`) before exec; previews must be 768×768 PNGs; GLBs with any
  external `uri` or more than one buffer are refused; labelled leftover containers are swept at prepare.
- Accepted risk (pending owner confirmation): the test-stack worker has docker access (host-root equivalent). Only the
  owner's allow-listed test vendor may use DETAILED until B2's sidecar meets the security review's eight requirements.

### Revision 3.2 notes (B2 implementation, 2026-12-14)

What B2 built where §8 and §10 were open, or differs from them. Where they differ, this list is what the code does.

- **Channel.** The sidecar listens on `/run/keyif-sculpt/sculpt.sock` in the tmpfs volume `sculpt-socket` (uid 10003, gid
  10001 = the worker's group, 0750); the worker connects. Reasons: the review's "token checked before any input is read"
  holds literally on the side that runs hostile code (the runner reads the `H` frame, at most 256 bytes, compares it in
  constant time and reads nothing else before); only the runner's uid can bind in that directory, and the step uid cannot
  even traverse it (no way to reach, replace or squat the socket); one connection carries one step and the runner accepts
  one connection at a time (the next waits in the backlog), so "1 connection" needs no state; an aborted step is a closed
  connection. Frames: `H` token → `V` `{protocol, forma: {version, sha256}, python}` (the sha as hashed for this
  connection; the worker refuses anything but the pin) → `J` `{kind, wallMs[, view]}` + `S` input (≤ 256 KiB) → `R`
  `{exit, killed, stdout, file, stderrTail}` + `O` stdout + `O` file. The worker types `R` field by field, requires the `O`
  lengths to equal the header, no payload with `killed`, and hands on a file only as a GLB (magic, version, length) or a
  768×768 PNG; any protocol fault is `SCULPT_UNAVAILABLE` (`apps/worker/src/photo-model/sculpt-runner-adapter.ts`).
- **Three uids (deviation from "user 10003", review items 2 and 4).** A non-root container process gets no capability
  (probed: `CapEff 0` with `--user 10003 --cap-add SETUID`), so it cannot start a child under another uid, and
  no-new-privileges rules out a setuid helper. The container therefore starts as `user: '0:0'` with `cap_drop: ALL` plus
  exactly `SETUID`, `SETGID`, `KILL`; before reading its token the runner becomes uid/gid 10003 keeping only those three
  (PR_SET_KEEPCAPS + capset; checked against `/proc/self/status`) and makes itself non-dumpable. Every step and the sweep
  run as uid/gid **10031** with no groups and no capability (they end at execve). 10031 rather than 10004: uids 10003 and
  10004 are already used by other containers on the ai-server, and RLIMIT_NPROC counts per uid host-wide.
- **Writable places.** Only `/work` (tmpfs 256 MiB, uid 10003, gid 10031, 0770, noexec/nosuid/nodev): the step's cwd and
  forma's `--out`. No writable `/tmp`; `ipc: none` (no `/dev/shm`) instead of `ipc: private`.
- **Limits.** As §8's table (a unit test compares the runner's table with `SCULPT_LIMITS`), plus NOFILE 32, CORE 0,
  MEMLOCK 0, MSGQUEUE 0, NPROC 16 (python) / 32 (forma). RLIMIT_CPU is the table's value **+ 5 s** so that a single-threaded
  loop always ends as `TIMEOUT` at the wall (no race between the two clocks); a process burning several cores still meets
  the CPU limit first. `killed` is `RLIMIT` only for SIGKILL (memory cgroup), SIGXCPU and SIGXFSZ; another signal is exit
  `128 + n` (as docker reports it in local mode). Python over its address space raises `MemoryError` and exits 1: a failed
  build, not `RLIMIT` (B1's docker memory cgroup killed it instead).
- **Security review fixes (B2 review, 2026-12-14).** The OOM score (1000) is written in the child before its uid change
  (the child is made dumpable for that moment, as uid 10003, because the inherited non-dumpable flag makes `/proc/self`
  root's); a failed write stops the step from starting (`SCULPT_UNAVAILABLE`), and a step test reads 1000 (the runner 0).
  A step can set its score back to 0, level with the runner, not below. Every input frame (`H`, `J`, `S`) has one total
  deadline (5 s for the hello, 15 s each for the others), not a per-recv timeout.
- **Cleanup before the answer.** After a step: kill(-1) and reap until `/proc` shows only PID 1 (the output is read after
  that), then the sweep (`sculpt-runner.py --sweep`, uid 10031: every entry of `/work`, POSIX queues, System V objects),
  then the runner checks; anything left → exit 70 and Docker restarts the container. The answer is sent only after this, so
  nothing of a step outlives its answer; a cancelled step is cleaned up before the next accept.
- **Allow-list in production.** The provider answers `SCULPT_UNAVAILABLE` for anything but `runner` with
  `NODE_ENV=production`; the compose file sets `SCULPT_MODE: runner` for the worker, and
  `sculpt-compose.test.ts` pins the file (no `docker.sock`, no `SCULPT_MODE: local`, the sidecar's hardening). The adapter is
  the only photo-model file allowed `node:net` (eslint), for the Unix socket only.
- **Deploy prerequisite.** `SCULPT_RUNNER_TOKEN` is required by the prod compose file (like `BLENDER_RUNNER_TOKEN`): it
  must be in `infra/.env.production` before the first deploy of B2 (`docs/ops/deploy-ai-server.md`).
- **Not done (recommended, review item 8):** a seccomp profile tighter than Docker's default (it means carrying a full
  copy of the default profile); userns-remap / rootless Docker on the host is recommended in the deploy doc.
- **Licence (§10).** `infra/vendor/forma/`: the release tarball (1.5 MB), the v0.4.6 source tarball (5.86 MB, commit
  `48d3a987…`; the largest file in the repository, about 7.4 MB together, committed with `-text`), `LICENSE` (from the source
  tarball), `spec-0.4.6.txt` (header line + `forma spec`, checked against the binary at image build) and `SOURCE.md` with
  every sha. If the owner prefers the archives out of git, the alternative is a private bucket object per file, with the
  shas in `SOURCE.md` and the Dockerfile fetching and checking them; the image must still carry the source beside the binary.

**AGENTS.md carve-out (draft, for the owner to confirm; not applied):** directly under the rule "No GPL/AGPL dependencies in
the shipped app" (`AGENTS.md`, "Server and data rules"):

> - Exception (owner, 2026-12-13): GPL programs may run server-side as separate, unmodified, sha-pinned processes in their
>   own container — never linked, imported or shipped to users' devices or browsers — when recorded in
>   `THIRD_PARTY_NOTICES.md` ("Server-side programs") with their corresponding source available: kept under `infra/vendor/`
>   or named by its upstream tag. Covered today: Sculta `forma` 0.4.6 (OC-17 `sculpt` sidecar, GPL-3.0-or-later, source in
>   `infra/vendor/forma/`) and Blender 5.2.2 (`blender` service, GPL-2.0-or-later, upstream tag v5.2.2).
