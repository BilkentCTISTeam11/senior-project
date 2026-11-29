# RS-05 — Room-scan: SF3D local preview and the fal billing fallback (PR-4)

GitHub issue #189 (founder decisions 2026-11-23). ClickUp: z8tj1j2x6y. Base: `feature/roomscan-dedupe` (PR-3 #190, on #188 and #187, all drafts).
Branch `feature/roomscan-sf3d`. Benchmark: Company OS `docs/ROOMSCAN_BENCH.md` (SF3D arm); GPU sharing: Company OS `docs/LOCAL_GPU.md`.

**Production behaviour does not change.** Nothing in `main` runs the room session yet (RS-04 "Wiring"). The new GPU service is **staging only**: a
separate compose project on the staging network. No production compose file, image or env var changes.

## What it adds

| Where | What |
|---|---|
| `apps/gpu-sf3d/` (new, Python) | Stable Fast 3D service: `POST /v1/sf3d` (crop + mask + ARKit pose → levelled geometry-only GLB, surface samples, dimensions), `GET /health`. Dockerfile, `compose.staging.yml`, `NOTICE`, stdlib unit tests |
| `apps/worker/src/roomscan/sf3d-client.ts` | The worker's HTTP client for it (`ROOMSCAN_SF3D_URL`/`_KEY`/`_TIMEOUT_MS`) |
| `preview.ts` | The SF3D adapter now places with the **measured** turn + BOX (the bench's 3.7 cm path), keeps the GLB and `bakeYaw`, and skips the pitch step when the service already levelled the mesh |
| `fal-errors.ts` | fal failure classes (payment / quota / access), the worker-wide `FalBillingBreaker`, the alert event |
| `room-session.ts` | Background SF3D previews; the billing fallback (SF3D, then hull/box); a per-room latch: no paid call after a billing failure |
| `room-config.ts`, `room-metrics.ts` | New switches; per-room SF3D count, fallback counts and reasons, fal billing counters |

## Decisions

### 1. SF3D service (`apps/gpu-sf3d`)
- **Same integration as the bench** (`harness/sf3d_arm.py`, image `roomscan-bench:0.3`), so its numbers carry over:
  - input: the best GEN crop, cut to the mask's rectangle + 3 %, with the mask as alpha, then `resize_foreground(0.85)` and SF3D's default camera;
  - output: the mesh straight from the triplane (no texture bake: **geometry only**), SF3D's own glTF export rotation, then the gravity correction.
  - Model `stabilityai/stable-fast-3d` at revision `f0c9a8ff…`, code `Stability-AI/stable-fast-3d@ff21fc49`, and the Python versions of the bench image (`pip freeze` of `roomscan-bench:0.3`).
  - SF3D's constructor also loads two sub-models by name: `facebook/dinov2-large` (Apache-2.0) and the open_clip weights `laion/CLIP-ViT-B-32-laion2B-s34B-b79K` (MIT). `fetch_weights` caches them too, and fails if their `main` is no longer the commit the bench ran.
  - The build imports SF3D and its compiled extensions, so a broken dependency fails the build instead of the first job.
- **Gravity correction, one owner.** The service undoes the phone's pitch (ARKit `cameraToWorld`): a rotation by −pitch about the export frame's −X.
  - This was checked against the bench's own corrected samples on **all 40 bench objects**: max difference 1.5e-8 (`tests/fixtures/gravity-parity.json` holds 3 of them).
  - The answer says `levelled: true`, and the worker adapter then skips its own `undoCameraPitch`. A client that answers raw samples still gets the correction in the worker. A TS test shows a levelled answer is not corrected twice.
- **Never evicts anything.**
  - A job starts only when `SF3D_NEED_MB` (6656, the bench's 6.3 GB peak) + `SF3D_RESERVE_MB` (1536, room for one Blender Cycles job) are free.
  - Otherwise it waits up to `SF3D_MAX_WAIT_S` (20 s), then answers 503 `insufficient_vram`.
  - It does **not** use the GPU-lease broker prototype, because that broker stops Ollama when VRAM is short.
  - A CUDA out-of-memory during a job (VRAM taken meanwhile) frees our memory and answers 503 `gpu_busy`.
  - One job at a time; at most `SF3D_MAX_PENDING` (8) waiting, more are refused at once.
- **The cold load and the image check come before the VRAM gate.**
  - The first job loads the model on the CPU (~77 s in the bench), and a bad image gets a 422; neither touches the GPU.
  - Free VRAM is therefore measured right before the model moves to the GPU.
  - A failed load answers 503 `model_unavailable` and is not retried for 5 minutes.
  - Known cost: the CUDA context, a few hundred MB, stays allocated while the process runs.
- **The model is not resident on the GPU.** It loads once into CPU RAM, moves to the GPU for a job, and moves back after `SF3D_IDLE_UNLOAD_S` (30 s) without a job. Ollama therefore gets its memory back between rooms.
- **Weights and tokens are never in the image.**
  - The one-shot `fetch-weights` service (compose profile `fetch`) reads `HF_TOKEN` from the environment and downloads the pinned revision into the mounted cache.
  - The running service reads the cache **read-only** with `HF_HUB_OFFLINE=1`, and has no token.
  - `SF3D_SERVICE_KEY` (≥ 24 characters) is required on every request (`Authorization: Key …`, constant-time compare).
- **Hardening**: read-only root, `cap_drop: ALL`, `no-new-privileges`, tmpfs `/tmp`, uid 10003, no published port. Errors never echo inputs or traces.
- **Mask required**: SF3D's own background removal would need another model download (rembg/u2net). The worker sends the SAM 2.1 mask it already has. An object without a mask keeps the box (`NO_MASK`).

### 2. Background previews (`ROOMSCAN_SF3D_PREVIEW=1`, default **off**)
- `start()` still shows the box at once. Then, **in the background**, on demand only, one object at a time in id order, untouched objects get the SF3D mesh.
- A result is written only if the object is still the **same** untouched box preview after the await. An edit, a split or a detach in the meantime wins. This is the same rule as PR-3's stale-preview fix, and it is tested.
- A busy GPU or missing weights **end the pass**: the rest keep the box. There is no retry loop; the next room session tries again. `stopBackground()` ends it when the room closes.
- `ROOMSCAN_PREVIEW=sf3d` (PR-3) stays as it was: SF3D synchronously in `start()`, which is useful for tests and offline runs. The product path is box first, then the background upgrade.
- SAM 3D stays the quality path: an edit or place still generates as in PR-3.

### 3. Fallback when fal fails for payment/quota (`ROOMSCAN_SF3D_FALLBACK=billing`; default `off` until the founder turns RS-05 on)

**What fal documents** (checked 2026-11-23):
- The [FAQ](https://fal.ai/docs/documentation/model-apis/faq.md) says an account whose balance drops below the lock threshold is **locked** and "API requests will be rejected". It gives **no status code**.
- The [error reference](https://fal.ai/docs/documentation/model-apis/errors.md) documents request-level `{detail, error_type}` and model-level `{detail:[{loc,msg,type}]}` bodies. It lists 400/422/499/5xx only.
- The [JS SDK](https://github.com/fal-ai/fal-js/blob/main/libs/client/src/response.ts) throws `ApiError {status, body}` and retries 429/502/503/504 itself (`retry.ts`).
- The lock as clients actually see it is **HTTP 403** with `detail` "User is locked. Reason: Exhausted balance. …". This is from **third-party code** (e.g. GitHub `smontlouis/bible-strong` `apps/world/scripts/benchmark-sam3.mjs`), not from fal's docs.
- 402 is not documented by fal.

**Classes** (`classifyFalFailure`):
- `FAL_PAYMENT`: 402; 403 or 429 whose text says balance/locked/credits/top up/billing.
- `FAL_QUOTA`: 402/403/429 whose text says quota/spend/usage limit.
- `FAL_AUTH`: 401, any other 403.
- A plain 429 is a rate limit, **not** billing.

Because fal's shapes are partly undocumented, the billing side is deliberately broad: a 401/402/403 never succeeds on retry, whatever its text.

**No paid call is retried after a billing failure.**
- **Room latch.** The session's generator wrapper stops all further paid calls in that room. The PR-2 chain's best-of-4 would otherwise try the next view: with depth that is up to 4 calls per object.
- **Worker latch.** The shared `FalBillingBreaker` stops paid calls in the whole worker for `ROOMSCAN_FAL_BREAKER_COOLDOWN_S` (1800 s). After that it lets exactly **one** probe through: a success reopens it, another failure closes it again.
  - Only the probe's own result moves it. An inconclusive probe (5xx, network) starts a new cooldown, so a flaky fal never turns into a stream of probes. A call that started before a trip cannot close the breaker. A hung probe expires after one cooldown.
- So a locked account costs at most one call per room and one per cooldown.
- The latch needs one thing from the future fal generator: it must throw an error with a numeric `status` (`FalCallError`, or the SDK's `ApiError`). A wrapper that returns null on HTTP errors would silently disable it; the wiring PR must test this.
- **Alert**: one `roomscan.fal_billing_alert` event per room latch (`{reason, breakerTrips}`), through the injected `onEvent` log sink.

**Fallback order, per object of the cluster** (members too, each in its own box):
1. SF3D. It must pass the same QA as a SAM 3D model.
   - A background mesh already shown is reused, and a background job still running for the object is shared: never a second GPU job.
   - A busy GPU or a missing model stops SF3D for the rest of the cluster.
2. Else the chain's own fallback: the representative's hull when the chain produced one, otherwise the box.

The reason is recorded on the object (`fallbackReason`, or the box `reason`) and counted. Reasons are a fixed enum; fal's text never reaches a log, a metric or a room.

**Other switch values and limits:**
- `any` also sends other generator failures (5xx, empty, QA) to SF3D. An object without a GEN view keeps PR-3's box: SF3D needs one too.
- Under the legacy rollback the latch still works and the billing reason is recorded on every object of the cluster (members included), but SF3D is never used.
- `off` is PR-3 behaviour: hull/box, with the billing reason still recorded and the latch still on.
- SF3D results are **never** approved into the cross-user cache (`approve()` refuses `source: 'sf3d'`).

### 4. Metrics (PR-1 observation style: counts only, no ids)
`roomMetricsEvent` gains:
- `outcomes.sf3d`;
- `sf3d { models, background, skipped { busy, unavailable, failed } }`: `models` is the **per-room SF3D count** (objects showing an SF3D model now);
- `fallbacks { objects, toSf3d, toHull, toBox, reasons { FAL_PAYMENT, FAL_QUOTA, FAL_AUTH, GENERATOR_FAILED, QA_REJECTED } }`;
- `fal { failedCalls, blockedCalls, billingReason }`.

The PR-3 invariant (`baselineCalls` = the four exclusive buckets) still holds and is asserted in every new test.

## Flags (defaults first)

| Flag | Where | Default | Meaning |
|---|---|---|---|
| `ROOMSCAN_SF3D_PREVIEW` | worker | `0` | `1` = background SF3D previews for untouched objects (on demand only). The founder enables it after the staging tests. |
| `ROOMSCAN_SF3D_FALLBACK` | worker | `off` | `billing` / `any` / `off`, see §3 |
| `ROOMSCAN_FAL_BREAKER_COOLDOWN_S` | worker | `1800` | Worker-wide pause of paid calls after a billing failure (60–86400) |
| `ROOMSCAN_SF3D_URL` | worker | unset | `http://gpu-sf3d:8000` on staging. Unset means no client, so the box everywhere. |
| `ROOMSCAN_SF3D_KEY` | worker | — | Required with the URL; same value as the service's `SF3D_SERVICE_KEY` |
| `ROOMSCAN_SF3D_TIMEOUT_MS` | worker | `120000` | The first job after a restart loads the model (77 s in the bench) |
| `SF3D_SERVICE_KEY` | service | — | Required, ≥ 24 characters |
| `SF3D_NEED_MB` / `SF3D_RESERVE_MB` | service | `6656` / `1536` | A job starts only with their sum free |
| `SF3D_MAX_WAIT_S` | service | `20` | Wait for free VRAM, then 503 |
| `SF3D_MAX_PENDING` | service | `8` | Queue bound |
| `SF3D_IDLE_UNLOAD_S` | service | `30` | Back to CPU RAM after this idle time (`0` = after every job) |
| `HF_TOKEN` | fetch-weights only | — | Founder's token for the gated weights; never in the image or the running service |
| PR-3 `ROOMSCAN_PREVIEW=box\|sf3d` | worker | `box` | Unchanged; `sf3d` = synchronous SF3D at start |

## Rollback
- **Everything**: `ROOMSCAN_GEN_ALIGN=legacy`. This is PR-2's rollback, and it also forces `sf3dPreview=false`, `sf3dFallback=off`. It is parsed first.
- **Previews only**: `ROOMSCAN_SF3D_PREVIEW=0` (the default).
- **Fallback only**: `ROOMSCAN_SF3D_FALLBACK=off`. The billing latch stays: it only prevents paid calls.
- **Service**: unset `ROOMSCAN_SF3D_URL`, or run `docker compose -p renoda-staging-sf3d -f apps/gpu-sf3d/compose.staging.yml down`. Every object then keeps the box.

## Licence (Stability AI Community License, `apps/gpu-sf3d/NOTICE`)
- Commercial use is free under USD 1M annual revenue **with registration** at stability.ai/community-license. The founder is registering. The HF gate for the server's token is open (checked read-only 2026-11-23: HTTP 200 on the model file); the Stability registration itself cannot be checked from here.
- Before production, the licence requires:
  - the licence copy and the NOTICE text with any distribution;
  - **"Powered by Stability AI"** shown on a related website, UI or documentation page. This is a **production precondition**, not done here.
- Outputs must not be used to train other foundation models.
- `THIRD_PARTY_NOTICES.md` records the staging service.

## Staging check (ai-server, 2026-11-23)
See the PR description for the live numbers: build, health, VRAM gate, one bench object compared with the bench's own SF3D output.

## Known limits (review, accepted)
- A split or a detach re-previews the objects it moves with the box. Their background SF3D mesh is not recomputed until the next session.
- The worker-wide breaker is worker-wide only if the wiring passes one shared `FalBillingBreaker`. Without it, each session has its own, and `ROOMSCAN_FAL_BREAKER_COOLDOWN_S` applies only to that default.
- A queued job still runs after its client has timed out. The queue is bounded at 8, and the client never retries.

## Wiring (follow-up, not in this PR)
- The worker job that runs `RoomGenSession` needs four things:
  - `deps.preview = sf3dLocalPreview(httpSf3dClient({...sf3dServiceConfig(env), loadCrop}), { hullCells })`, where `loadCrop` reads the GEN crop from the private bucket;
  - one shared `FalBillingBreaker` per process;
  - `onEvent` → the worker logger;
  - a fal generator that throws `FalCallError(status, body)` (or the SDK's `ApiError`) **with SDK retries off for 401/402/403**.
- The M9 Python tool's `fal.py` already raises `FalHttpError(status, …)`. Its port must apply the same classes and latch.
- Store `sf3d.glb` (levelled, export frame) like a generated model, with `bakeYaw` and `fit: BOX`, under a room asset key. Purge it with the room (`generated-models-purge.ts`).
- Production would need its own GPU decision (LOCAL_GPU §7) and the attribution above.

## Tests (CI-safe: no model download, no GPU, no network, no FAL_KEY)
- **`apps/gpu-sf3d/tests/test_service.py`** (stdlib, run by `gpu-sf3d-python.test.ts`):
  - gravity parity with the bench;
  - config and key;
  - request validation;
  - mask crop;
  - GLB validity;
  - the VRAM gate waits bounded and evicts nothing;
  - the queue bound;
  - HTTP: auth, success, `insufficient_vram`, OOM → `gpu_busy`, internal errors leak nothing, a full queue is busy at once;
  - no token or weights in the Dockerfile; no port and a read-only cache in the compose file.
- **`fal-errors.test.ts`**: the classes on the documented and observed shapes; the breaker's cooldown and single probe.
- **`sf3d-client.test.ts`**:
  - the request body and key;
  - decoding;
  - 503/401/500/malformed/no mask → the box, with exactly one request;
  - gravity parity and "not corrected twice".
- **`room-session-sf3d.test.ts`**:
  - a balance failure costs one call per room, with and without depth, and gives one alert and SF3D for all 5 objects;
  - without the service: box + reason;
  - the room latch survives the worker cooldown;
  - the shared breaker: zero calls, then one probe;
  - 5xx and plain 429 are not billing; `any` sends them to SF3D;
  - no cache approval of SF3D;
  - legacy;
  - background: box → mesh, an edit wins, busy ends the pass, flag/eager/legacy off, the fallback reuses the background mesh, stop.
- PR-3's config test is updated for the new fields.
