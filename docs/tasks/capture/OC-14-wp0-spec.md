# OC-14 WP0 — The deciding experiment: spec (draft)

2026-12-06 · Status: **draft, owner answers recorded (§9), architect review applied (rev 1)**. Nothing in this spec has been run,
and no paid call has been made.

Source: `OC-14-agent-build-brief.md` (479ad8697), WP0. The brief is a direction document. This spec is the contract
for WP0 only.

**In short.**

- **What runs.** A Claude Code CLI agent writes Blender code for each product, inside a Docker container on
  `ai-server`.
- **Isolation.** The container has no network. Its only way out is a host proxy that holds the key and cuts a run at
  10 USD.
- **Inputs.** They are read-only inside the container: full-resolution stills, masks, cameras and the fused cloud.
- **Tools.** There are three: `render_compare`, `measure` and `validate`.
- **Output.** `raw.glb` is rebuilt from `build.py` in a fresh container.
- **Order.** Step 0 makes no paid call. Then one pilot on test7. Then the other 19 runs, on test6 and the 8 new
  captures. The judge runs 3 × 20 times.
- **Gate A.** One page, one sample per product (§9.13; it was two). The owner says go or no-go.
- **Settled with the owner.** A 209 USD cap, the server's own key, Opus at a fixed effort and stage gates recorded
  only (§9).
- **Before the 8 captures.** The flow-bug fix, with its own spec (§9.11).

## 0. Rules that apply to this work

The owner said on 2026-12-06 that `AGENTS.md` is the catalog-v2 agreement and that only these parts of it apply here:

- **Workflow.** Verify, spec, architect review, implement, review, checks, local commit.
- **Evidence.** Every result is reported with evidence. No push, PR or deploy.
- **Communication.** Turkish and short.
- **Server and data.** No sudo. The encrypted container stays locked. Nothing touches the live service. `~/renoda-veri`
  is never read.

The Mac paths, the ClickUp list, the tmux panes and the port and DB assignments in `AGENTS.md` do not apply. The
working folder is this repo on `ai-server`. The capture rules are those of `OC-00-plan.md`. These apply in particular:

- **19** No invented detail.
- **21** The referee's score does not rank or gate versions.
- **32** and **40a** Rule 32b no longer binds this workflow.
- **40b** Unshot regions are filled and recorded.
- **40c** Parameters are frozen before a capture is processed.
- **40d** No per-product ceiling, and a 10 USD runaway fuse.
- **40e** and the CLO opinion: no real vendor data.

From the brief, these are out of scope: no push, PR or deploy; no new paid service or model family without the owner;
no real vendor data.

## 1. Goal and gate

Find out whether a modelling agent can produce models the owner calls clearly better than the earlier routes. The
agent writes Blender code, renders it and compares the renders with the product photos. It runs headless, with no human
input, under frozen tools and a frozen prompt.

**Gate A** is the owner's go or no-go after looking at every model. No app code (WP1 to WP7) is written before it.

## 2. Where WP0 code lives

WP0 is spike code and not app code.

- **Location.** It lives on a new local branch `spike/oc-14-wp0` from `feature/object-capture`, under `spikes/oc14/`.
  Nothing under `apps/` or `packages/` changes.
- **Large outputs.** These stay outside git under `~/work/oc14-wp0/`: runs, renders, transcripts, `.blend` and GLB
  files.
- **Reuse.** The following come from `origin/spike/oc-13`, copied with their commit id written in the file header:
  - camera and silhouette preparation: `scripts/gpu/prep.py` and `scripts/gpu/sam_masks.py`
  - measurement: `scripts/pipeline.py` and `scripts/fit_parts.py`
  - their imports: `scripts/common.py` and `scripts/texture_lib.py`

  The turntable is a new script (§6), because `scripts/render_glb.py` does not fit.
- **Blender.** Blender 5.2.2 (`~/araclar/blender-5.2.2-linux-x64/blender`) runs only repo and spike code on the host,
  and inside the container image. The Python venvs under `~/work/oc-spike/` are reused for prep.

## 3. Products and inputs (verified 2026-12-06)

The brief's set has ten products: the two captured chairs, one chrome or glass piece, one large fixed piece, one soft
piece, one round piece and four the owner picks. **Every product has a full phone capture bundle** (owner, §9.1):
12 MP stills, depth, confidence, poses and recorder frames, plus a tape measurement of width, depth and height
(rule 40c).

| Product | Stills | Recording | Size (m) | Role on the Gate A page |
| --- | --- | --- | --- | --- |
| test6 chair | 9 × 4032×3024 | 1 724 files | tape 0.50 × 0.60 × 1.01 | **in-sample**: the OC-13 spike was tuned on it |
| test7 store chair | 7 × 4032×3024 | 1 441 files | tape 0.50 × 0.60 × 0.90 (owner, 2026-12-07, corrected the same day from 0.40 × 0.50; the earlier estimate was 0.49–0.50 × 0.58–0.60 × 0.88–0.92) | **in-sample**, pilot product |
| 8 new owner captures | to come | to come | tape at capture | **held-out**: the set that decides |

Rules for the inputs:

- **Photo-only products are not used.** The photo-only folders on disk are not part of the set:
  - `owner-corta-sandalye` and `owner-gardirop-aynali`: photos plus old Object Capture scans
  - the six `abo-*` products: 2 photos each, CC BY 4.0
  - `lizbon-gardirop-katalog`: a manufacturer's catalogue images, excluded in any case
- **Never in a workspace:**
  - old Object Capture scans and videos
  - ABO `reference.glb` files
  - any earlier spike output: meshes, 2DGS, TSDF and parts builds

  Earlier spike outputs appear only on the Gate A page, as comparisons (§6).

## 4. Toolkit v0 and agent instructions

Toolkit v0 has three tools, as the brief says. Each prints short JSON and writes its images into the workspace. No
tool names a product category.

- **`render_compare <view>`** renders the current `build.py` output through that still's camera. It returns:
  - the still and the render side by side
  - an overlay
  - the silhouette IoU against the SAM mask
  - a difference mask

  It targets a few seconds a view: 512 px, EEVEE on the GPU or Workbench (§5.5). A still without a tracked pose uses
  the face label's nominal direction, and its IoU is marked advisory.
- **`measure <query>`** reads the prepared fused cloud (§5.1) and the declared size. It gives:
  - extents in a height band
  - cluster centres
  - plane and axis fits
- **`validate`** has two kinds of check:
  - **The same checks as `validateGlb`** (`apps/worker/src/glb.ts:680`): no geometry; triangles, file size and texture
    edge over `DEFAULT_ASSET_BUDGET` (50 000, 5 MiB, 2048); and the 35 % `SCALE_MISMATCH`.
  - **New checks with no counterpart in the app:**
    - bounds against the declared size, as numbers
    - floor contact
    - that UVs are present
    - that material names are `<preset>_<n>` with `MATERIAL_PRESETS`

  The runner also runs the real `validateGlb` on the final `raw.glb` for the Gate A page.

The instructions file, `spikes/oc14/agent-instructions.md`, is written from the brief's five stages. Toolkit v0 has no
`closeup` and no swatch tool, so two stages are adapted:

- **Stage 3, detail.** It is checked by cropping the full-resolution stills, which the agent may do with code in the
  workspace, beside `render_compare`.
- **Stage 4, materials.** It uses a preset and a colour per part. There are no photo swatches in WP0.

Stage gates are recorded per stage by the runner from the tool results, not enforced: their thresholds come from this
experiment.

**Freeze.** The following are committed before the pilot run:

- the toolkit
- the prep step and its parameters
- the instructions file
- the model id and effort
- the CLI version and flags
- the container image digest
- the proxy and the limits
- the judge script, its prompt hash and its image set: each still beside the render through the same camera, plus
  the 8-view turntable, within the judge's limit of 20 images

Each run writes their commit id and hashes into `run.json`.

## 5. How one run works

1. **Prep, outside the container.** The prep is repo and spike code, never model-written. It runs with the frozen
   parameters and its outputs are hashed:
   - `pipeline.py` with one frozen parameter set for the fused cloud
   - `prep.py` for the cameras in the object frame
   - `sam_masks.py` for the masks

   **This is not proven yet.** OC-13 needed per-capture flags for test7: `--open`, `--hullunion`, `--ymax` and
   `--allcomp`, and `merge_thin.py`. The box margin also moved W/D by about 3.5 cm. Step 0 must show that one
   parameter set, with no per-capture flags, runs on both test6 and test7.

   If prep fails on a held-out product, the run goes ahead with the declared box and nominal directions. Its IoU is
   then advisory and the run is marked "prep failed" on the Gate A page. Prep is never re-tuned for that product
   (rule 40c).

   The copied spike code takes its data paths as arguments. Today `prep.py` reads `OC_DATA` and `sam_masks.py`
   hard-codes `oc-spike-ext`. The copy also includes `common.py` and `texture_lib.py`, which those scripts import.
2. **Mounts.** These are the only mounts:
   - `/in`: stills, masks, cameras, the cloud and the declared size. **Read-only.**
   - `/tools`: the toolkit and the instructions. **Read-only.**
   - `/work`: the run's fresh workspace. Writable.
   - `/run/oc14-proxy`: the directory holding the proxy's unix socket.
   - `HOME` and `CLAUDE_CONFIG_DIR`: tmpfs.

   `/in` and `/tools` are hashed before and after the run, and a change voids the run.
3. **Container.** Docker on this host is rootful (`/var/run/docker.sock`, and the user is in the `docker` group), so
   one wrong `-v` would give root on the host. The `docker run` argument list is therefore built once, in reviewed
   runner code, with:
   - the fixed mount list above, never `docker.sock`
   - `--network none`, `--read-only` and `--cap-drop ALL`
   - `--security-opt no-new-privileges`
   - `--pids-limit`, `--memory` and `--cpus`
   - a non-root `--user`
   - the NVIDIA device only

   The rest of the host stays out of reach:
   - the home directory, `.env`, `~/.config/renoda` and `~/renoda-veri`
   - the host ports open on 0.0.0.0: 22, 3300, 5473 and 9000
   - the tailnet
4. **The only way out.** The proxy runs on the host and listens only on the unix socket. Inside the container, a small
   forwarder maps `127.0.0.1:<port>` to that socket, and `ANTHROPIC_BASE_URL` points at it.
   - **Keys.** The proxy adds the real key. The container holds only a dummy key value.
   - **Endpoints.** It allows `POST /v1/messages`, and `/v1/messages/count_tokens` only if step 0 shows the CLI calls it.
   - **Models.** It allows the models step 0 shows the CLI uses, and only from those `isAiModelUsable` accepts
     (`claude-opus-5-5`, `claude-haiku-5-5`).
   - **Refused requests.** It refuses server tools (web search, web fetch, code execution) and 1-hour cache writes. It
     also refuses any response whose usage fields it does not recognise.
   - **Caching check.** Step 0 checks whether CLI 2.1.332 sends 1-hour cache writes by default. If it does, either a
     verified switch to 5-minute caching is used, or the owner approves a 1-hour price. The repo has no 1-hour rate.
5. **GPU.** The NVIDIA runtime and the CDI file are installed, but no container has used them yet. Step 0 tests
   EEVEE through EGL with `NVIDIA_DRIVER_CAPABILITIES=graphics,compute,utility`. If that fails, the fallback is Cycles
   on CUDA at low samples.
6. **Agent.** The agent is the Claude Code CLI 2.1.332 (`claude -p`) inside the container. Its flags:
   - `--output-format stream-json`, with stdout read by the runner. This is the transcript.
   - `--no-session-persistence`, and `--setting-sources` set to none.
   - `--allowedTools`: Read, Write and Edit in `/work`, and Bash for the toolkit, Blender and Python.
   - `--max-turns`, which exists but is hidden from `--help` and must be checked in step 0.
   - `--max-budget-usd 10`, a second layer behind the proxy.

   Further settings:
   - **Environment.** Auto memory is off, and nonessential traffic and telemetry are off. The variable names are
     checked against 2.1.332 in step 0.
   - **Records.** Step 0 records every request the CLI makes through the proxy.
   - **Unverified.** The brief's Agent SDK option names and the hosting page are not verified. WP0 uses the CLI.
7. **Export and rebuild check, in a second fresh container.** The export uses the same container limits, with no
   proxy socket and a read-only copy of the workspace:
   - a repo wrapper runs `build.py` in an empty scene
   - it exports `raw.glb` with modifiers applied

   A model that does not rebuild fails. The same export is done a second time in another fresh container, and both
   triangle counts must match. The host Blender never runs `build.py` and never opens an agent's `.blend` file.
8. **Records.** Each run keeps:
   - the transcript from stdout
   - the proxy's request and spend log
   - `build.py`, `plan.json` and `report.json`
   - tool results and renders
   - turns, wall time, tokens and USD

   Every failure is written down, and none is discarded.

**The alternative shape was considered and not chosen.** In it, the agent loop runs on the host and only tool execution
happens in the container. On this host the CLI would then run as a `docker`-group user, so any built-in tool left on
(Bash, Read, Write) gives the model root on the host and access to `.env`. It would also need a custom tool server that
returns images.

## 6. Judge and Gate A deliverable

The app's judge does not run outside the app stack.

- **What it needs.** `capture-judge.runner.ts` needs the database rows, the evidence set and the six axis renders of
  `judge-images.ts`.
- **The WP0 judge.** It is a spike script that calls the same prompt and schema (`judge-prompt.ts`, `judge-schema.ts`:
  layout, detail and materials) with the same image limits.
- **Separation.** It is a separate call from the builder and runs three times per model. The median and the range are
  stored.
- **How the score is labelled.** The prompt is written for scans: it advises the photo route and speaks of scan faults.
  Its scores are therefore labelled **not comparable with OC-08**.
- **Use of the score.** Under rule 21 the score neither ranks nor gates.

The Gate A page has one block per product:

- **Both samples side by side**, never the better one alone.
- The stills beside renders through the same cameras.
- An 8-view turntable from a new render script that frames by the model's bounds. `render_glb.py` cannot do this: it
  renders 4 views in vertex colours, aimed at 0.5 m from 2.4 m.
- The model's size against the tape.
- The parts tagged `filled_unseen`.
- The real `validateGlb` result.
- The judge's median and range.
- Turns, time and spend.
- For the two chairs, the earlier routes' outputs beside the new ones. These are the OC-13 parts build and the GPU
  model, and the chairs are marked in-sample.

## 7. Order, spend and stops

| Step | What | Max spend |
| --- | --- | --- |
| 0 | Prep, toolkit v0 with tests, the runner, the container, the proxy and the forwarder, all reviewed. A dry run with a hand-written `build.py` on test7. Record the CLI's requests against a proxy that answers with a fixed stub, so that no paid call is made. Then freeze. | 0 |
| 1 | **Pilot**: test7, one sample, with the frozen limits. Report turns, time, spend and the compare render time to the owner. | 10 USD |
| 2 | test6 and the 8 new captures, 2 samples each, and test7's second sample: 19 runs. Then the judge: 3 × 20 calls. | the total cap (§9.2, open) |
| 3 | The Gate A page, then the owner's go or no-go. | 0 |

- **Re-freezing.** Any change after the pilot means a new freeze and a new pilot. The pilot counts as one of the 20
  only if nothing changed. Budget for 21 or more runs.
- **Limits per run.** These are fixed at the freeze and are not tuned per product. The turn and time figures are a
  proposal with no measured basis:
  - at most 200 turns
  - at most 120 minutes of wall time, so 20 runs can take up to 40 hours of host time one after another
  - at most 10 USD
  - one run at a time
- **The fuse.** Before forwarding a request, the proxy reserves its worst case:
  - all input priced at the 5-minute cache-write rate (5 USD/M), the highest input rate in `ai-pricing.ts`
  - `max_tokens` priced at the output rate

  If the spend so far plus that reservation would pass 10 USD, the proxy refuses the request and the run stops.
  Because of that, a run stops somewhat below 10 USD. After the response the proxy settles the real cost from the usage
  fields. The real cost can pass the reservation only by the error of the input estimate (characters ÷ 3, plus 1 600
  tokens per image, rounded up), and the proxy logs that error for every request.
- **The key.** The proxy reads it from the repo's `.env` (`ANTHROPIC_API_KEY`) at start-up, on the host only, or from a
  WP0 key if the owner provides one.
- **Ledger.** Every reservation and actual spend is written to `oc12-experiments-out/ledger-oc14-wp0.json`.
  - Before any builder run, the judge's share (about 9 USD) is reserved.
  - Re-runs after an infrastructure failure count against the total cap.
  - The runner refuses to start a run that the remaining cap cannot cover at 10 USD.
- **Model.** Opus 5.5 at the CLI's default effort, the same for every product (see §10.10).
- **Estimate.** Not measured; the pilot replaces it. Roughly 2–5 USD a run, which is 40–100 USD for 20 runs, plus
  6–9 USD for the judge.
- **Backstop, for the owner to decide.** A separate API key for WP0, with a spend limit set in the Anthropic console.

## 8. Checks for WP0 itself

- **Toolkit tests** on a hand-made scene:
  - the IoU of a known silhouette
  - extents against known numbers
  - `validate` failing a 60 000-triangle mesh, a 4096 px texture and a non-preset material name
- **Container test.** Run inside the container, it shows that:
  - the internet is unreachable
  - the host ports 22, 3300, 5473 and 9000, the Docker bridge gateway and the tailnet address are unreachable
  - `~`, `.env`, `~/.config/renoda` and `~/renoda-veri` are absent
  - `/in` and `/tools` refuse writes
  - no real key value is in the environment or the filesystem
- **Proxy tests.** The proxy refuses:
  - other endpoints and other models
  - server tools and 1-hour cache writes
  - a request whose reservation passes the stop
  - a response with an unknown usage field
- **Rebuild check.** The two exports of each run match, as in §5.7.
- **Review.** A code reviewer and a security reviewer look at the runner, the container arguments, the proxy and the
  forwarder before the pilot.

## 9. Owner answers (2026-12-06)

1. **The four products: new captures.** The owner will capture the missing products with the phone, so every product
   in the set gets a full capture bundle, and each new capture also gets a tape measurement. The photo-only folders
   of §3 are not used. Until the captures exist, WP0 runs only step 0 and the pilot on test7 (§7). The owner names the
   products when they are shot.
2. **The 10 USD fuse is per run.** The proxy cuts every run at 10 USD (rule 40d). **Still open:** the total cap for
   WP0. The worst case is 20 × 10 + about 9 for the judge, which comes to 209 USD. Until the owner names a cap, nothing
   beyond the pilot runs. Also open: whether WP0 gets a separate API key with a console spend limit (§7).
3. **The machine is `ai-server`, with model-written code in a container**, as in §5.2–§5.4.
4. **§6 exception: yes.** WP0 is approved as an experiment exception to OC-00 §6. The rule change is written in WP1
   with the owner's sign-off.

### Owner answers, second round (2026-12-06)

5. **Total cap.** The owner accepts the worst case of 209 USD (20 × 10 USD plus about 9 USD for the judge) as the WP0
   cap. The runner enforces 209 USD. Infrastructure re-runs and the judge reserve count against it.
6. **No separate key.** The keys already on the server are used, and the proxy reads `ANTHROPIC_API_KEY` from `.env`.
7. **Opus at one fixed effort is approved** for WP0 (§10.10).
8. **Recorded but unenforced stage gates are approved** for WP0 (§10.9).
9. **The prep-failure rule is approved** (§5.1): the run goes on with the declared box and nominal directions, it is
   marked "prep failed", and prep is never re-tuned per product.
10. **The 8 new captures, final list (owner, 2026-12-06, third round):**
    - a leather chair with legs
    - a sofa
    - a glossy brown coffee table that reflects light
    - a **mirrored** fixed wardrobe, which covers both the large fixed slot and the mirror slot
    - a matte brown armchair
    - an L-shaped sofa
    - a round product
    - a chrome product

    The rug and the painting leave WP0. They join the regression set in WP2, once the toolkit has photo textures,
    because vendors may add such products.
11. **How the captures are made.** The owner shoots them with the app's guided flow, as a vendor would, once the
    phone side is ready. **Ready means the flow bugs are fixed** (owner, 2026-12-06): the "one more left side" loop and the
    left/right mix-up of test 7 (`OC-13-gpu-image-model.md`, test 7). This is the only app code before Gate A, and it
    gets its own spec and review. The bundle is copied from the phone by hand, as for test6 and test7. Upload to the
    server stays in WP6, after Gate A.

12. **The GPU in the sandbox is accepted** (owner, 2026-12-07, after the security review). CDI injects more than the
    device: driver libraries, `/run/nvidia-persistenced/socket` and the video group. The container runs as a uid
    distinct from the host user.

13. **One run per product** (owner, 2026-12-07, after test8). The 8 new captures get one sample each, not two:
    - the owner preferred s1 on test6, test7 and test8, and judged s2 worse;
    - picking between samples would need a person or a rule, and the judge cannot be that rule (rule 21).

    **What this changes:**
    - §6 and §7: the Gate A page shows one sample per product;
    - step 2 becomes the 8 new captures × 1 run, plus the judge at 3 calls per run;
    - the existing s2 runs of test6, test7 and test8 stay recorded as the run-to-run spread finding.

    Spend: about 1.3–2.6 USD per run plus about 0.25 USD for its judge, so roughly 12–23 USD for the 8.

## 10. Brief against the live code and the rules (reported, not changed)

1. **`scripts/render_glb.py`** exists only on `spike/oc-13`, but the toolkit table does not say so.
2. **Rule 21** says the score does not rank versions. The brief's quality section says the score "orders versions".
   OC-08's results said "ordering"; rule 21 came after.
3. **Rule 40a** already lifts rule 32b for this workflow, and rule 39a for its own route. The brief lists 32b as still
   to change, so only §6 is really open.
4. **Rule 40b** allows filling with "the category's usual shape". The brief allows only symmetry or the matching part.
5. **The existing judge** does not show a photo beside a render through the same camera. It sends evidence frames and
   six axis renders. The brief's description is a target, not today's code.
6. **Rule 34** keeps frames downscaled to 12 until the consent text changes. The brief's "photos stay full size"
   touches the consent for vendor captures (WP6). It does not affect owner captures in WP0.
7. **Everything else matched:**
   - the paths, `DEFAULT_ASSET_BUDGET` (50 000, 5 MiB, 2048)
   - the worker `ASSET_*` and `MOBILE_*` defaults (25 000, 1024)
   - the 35 % `SCALE_MISMATCH`, `PHOTO_MODEL_QUEUE`, `MATERIAL_PRESETS`, `MATERIAL_LOOKS`
   - `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD`
   - 141 s for six 768 px, 48-sample views at two threads
   - the runner sentence
   - the blender service's limits (`network_mode: none`, `read_only`, `cap_drop: ALL`, uid 10002)
   - the test-stack switches refused in production
   - the capture submission storing only the manifest, depth and confidence
8. **The brief's stages 3 and 4** use `closeup` and a swatch tool, which toolkit v0 does not have. They are adapted in
   §4.
9. **Rule 19** asks for an automatic check on every layer. WP0 records the stage gates but does not enforce them,
   because the thresholds come from this experiment. No WP0 output ships.
10. **Rule 40d** says the AI picks the model and the effort by difficulty. WP0 fixes Opus 5.5 at one effort so that the
    products are comparable.
11. **The capture judge's prompt** is written for scans (`judge-prompt.ts`). The WP0 scores are not comparable with
    OC-08.
