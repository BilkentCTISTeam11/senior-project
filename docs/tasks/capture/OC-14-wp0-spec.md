# OC-14 WP0 — The deciding experiment: spec (draft)

2026-12-06 · Status: **draft, waiting for the owner's answers (§9)**. The architect review runs after the answers,
because they change the design. Nothing in this spec has been run, and no paid call has been made.

Source: `OC-14-agent-build-brief.md` (479ad8697), WP0. The brief is a direction document. This spec is the contract
for WP0 only.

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
  - views: `scripts/render_glb.py`
- **Blender.** Blender 5.2.2 at `~/araclar/blender-5.2.2-linux-x64/blender`. The Python venvs under `~/work/oc-spike/`
  are reused.

## 3. Products and inputs (verified 2026-12-06)

The brief's set has ten products:

- the two captured chairs
- one chrome or glass piece
- one large fixed piece
- one soft piece
- one round piece
- four products the owner picks

Only the two chairs have a full capture bundle. These are the candidates on disk:

| Candidate | Stills | Depth, poses, masks | Declared size (m) | Possible slot | Note |
| --- | --- | --- | --- | --- | --- |
| test6 chair | 9 × 4032×3024 | yes (1 724 recording files) | tape 0.50 × 0.60 × 1.01 | chair 1 | owner capture |
| test7 store chair | 7 × 4032×3024 | yes (1 441 recording files) | estimate 0.49–0.50 × 0.58–0.60 × 0.88–0.92 | chair 2 | owner capture, size is an estimate |
| owner-corta-sandalye | 9 × 1200×1600 | no; old Object Capture scan only | 0.82 × 0.70 × 0.80 | round? (oval hoop) | black steel, not chrome |
| owner-gardirop-aynali | 8 × 1536×2048 | no; Object Capture video and frames | 2.064 × 0.574 × 2.16 | large fixed, and mirror | 4 bronze mirror doors |
| abo-sofa | 2 | no | 1.879 × 0.921 × 0.77 | soft | ABO, CC BY 4.0 |
| abo-table, -bed, -bookshelf, -nightstand, -wardrobe | 2 each | no | from `spec.json` | owner's pick | ABO, CC BY 4.0 |
| lizbon-gardirop-katalog | 3 | no | 2.064 × 0.574 × 2.16 | — | **excluded unless the owner clears it**: a manufacturer's catalogue images |

What this means for the experiment:

- **Without a capture bundle**, `measure` has only the declared box, and `render_compare` works with nominal directions.
  Its IoU is advisory (brief, toolkit requirement 3). Those products test the agent with weaker inputs and are reported
  apart from the chairs.
- **Old scans are not given to the agent.** The Object Capture scans and videos (rule 40a dropped that route) stay
  out of the workspace.
- **Never in a workspace:** an ABO `reference.glb` (the answer key) and any earlier spike output (meshes, 2DGS, parts
  builds). `reference.glb` may be used only after a run, for a size comparison in the report.

## 4. Toolkit v0 and agent instructions

Toolkit v0 has three tools, as the brief says. Each prints short JSON and writes its images into the workspace. No tool
names a product category.

- **`render_compare <view>`** renders the current `build.py` output through the photo's camera. Where there is no pose,
  it uses the face label's nominal direction. It returns:
  - the photo and the render side by side
  - an overlay
  - the silhouette IoU against the SAM mask, or no IoU when there is no mask
  - a difference mask

  It targets a few seconds a view: 512 px, low samples, EEVEE or Workbench. The render time is measured in the pilot.
- **`measure <query>`** reads extents in a height band, cluster centres, and plane and axis fits. It reads the fused
  cloud for test6 and test7 and only the declared box otherwise.
- **`validate`** checks:
  - the budget: at most 50 000 triangles, 2048 px textures and 5 MiB, the values of `DEFAULT_ASSET_BUDGET`
  - bounds against the declared size
  - floor contact
  - that UVs are present
  - that material names are `<preset>_<n>` with `MATERIAL_PRESETS`

  It runs on the exported GLB. It reimplements those checks in Python with the same constants and cites
  `apps/worker/src/glb.ts`. The worker code is not imported.

The other parts of the agent's setup:

- **Instructions.** The five stages and the stage rules are written from the brief's "Instructions for the modelling
  agent", as `spikes/oc14/agent-instructions.md`.
- **No gate thresholds.** The brief says they come from this experiment's data. The agent reports the numbers, and the
  stage gates are checked by the runner and recorded. They are not enforced in WP0.
- **Frozen inputs.** Before run 1, the toolkit, the instructions file, the model id and the agent options are
  committed. Each run writes their commit id and hashes into its `run.json`. A change after run 1 re-runs the whole set
  (rule 40c).

## 5. How one run works

1. **Workspace.** A fresh `~/work/oc14-wp0/runs/<product>/<sample>/` gets the stills at full size, masks and cameras
   (chairs only), the declared size, the toolkit and the instructions file. Nothing else goes in.
2. **Agent.** The agent runs headless with no human input.
   - **Harness.** The harness is the Claude Code CLI 2.1.332 (`claude -p`), which is installed here, or the Agent SDK.
     Each option named in the brief (`settingSources: []`, a per-run `CLAUDE_CONFIG_DIR`,
     `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `cwd`) is checked against the installed version before use. The hosting
     page the brief links is **not verified** yet.
   - **Session isolation.** The session uses no user or project settings, has auto memory off and has no session
     persistence. The allowed tools are file read and write in the workspace and running the toolkit and Blender.
   - **Limits.** A `maxTurns`, a wall-clock deadline and a spend stop apply (§7).
3. **Isolation of model-written code.** The WP3 sandbox does not exist yet, and this machine holds `.env` (the API
   key), `~/.config/renoda/*.env` and data that must not be read. So:
   - **Container.** Model-written code and the agent run in a container:
     - Docker 29.10.1 is usable here without sudo.
     - `bwrap` is the fallback.
     - Only the workspace is mounted, and it is the only writable path.
     - The home directory, `.env` and `~/renoda-veri` are not mounted.
   - **Hardening.** The container runs non-root with no capabilities, under CPU and memory caps.
   - **Network.** Its only route out is the Anthropic API, through a small metering proxy on the host. The proxy holds
     the key, so the container never has it.
   - **The GPU.** The GPU may be passed in for rendering.

   If the owner does not accept this on `ai-server`, §9 question 3 decides.
4. **Export.** A runner wrapper, outside the agent, runs `build.py` in an empty scene and exports `raw.glb` with
   modifiers applied. A model that does not rebuild counts as a failed run.
5. **Records.** Each run keeps:
   - the transcript
   - `build.py`, `plan.json` and `report.json`
   - the tool results and renders
   - turns, wall time, tokens and USD

   Every failure is written down. None is discarded.

## 6. Judge and Gate A deliverable

The judge in the app does not run outside the app stack.

- **What it needs.** `capture-judge.runner.ts` needs the database rows, the evidence set and the six fixed axis renders
  from `judge-images.ts`. It does **not** show a photo beside a render through the same camera, as the brief's quality
  section describes.
- **The WP0 judge.** It uses the same judge prompt and schema (`judge-prompt.ts`, `judge-schema.ts`: layout, detail
  and materials), with the same image limits. It is called from a spike script like
  `capture-spike-data/_judge/_scripts`.
- **Separation.** It is a separate call from the builder and runs three times per model. The median and the range are
  stored.
- **Use of the score.** Under rule 21 the score neither ranks nor gates. It is shown beside each model.

The Gate A deliverable is one page with a block for each product:

- the photos beside renders through the same cameras
- an eight-view turntable
- the model's size against the declared size, and the tape where known
- the parts tagged `filled_unseen`
- the judge's median and range
- turns, time and spend
- the `validate` result

## 7. Order, spend and stops

| Step | What | Max spend |
| --- | --- | --- |
| 0 | Build toolkit v0, the runner, the container and the proxy, with no paid call. Dry-run the toolkit on test7 with a hand-written `build.py`. | 0 |
| 1 | **Pilot**: one run on test7, one sample. Measure turns, time, spend and the compare render time. Report to the owner. | the per-run stop (§9 Q2) |
| 2 | Freeze. The remaining 19 runs (10 products × 2 samples), then the judge (3 × 20 calls). | the total cap (§9 Q2) |
| 3 | Gate A page, then the owner's go or no-go. | 0 |

The model and the costs:

- **Model.** The model is Opus 5.5 (`claude-opus-5-5`), the only priced and usable capture model in `ai-pricing.ts`.
  Sonnet 5.5 is marked "not approved", and any other model needs the owner.
- **Ledger.** Every reservation and actual spend goes into `oc12-experiments-out/ledger-oc14-wp0.json`, in the same form
  as the OC-13 spike ledger.
- **Estimate.** Not measured; the pilot replaces it. At the OC-04 rates (4/20 USD per M, 0.20 cache read), a 40-turn
  session with renders costs roughly 2–5 USD. Twenty runs come to roughly 40–100 USD. The judge adds about 0.10–0.15 USD
  a call (OC-08), so 60 calls cost about 6–9 USD.
- **Hard stops.** The proxy cuts a run at the per-run stop. The runner refuses to start a run that the remaining total
  cap cannot cover at the per-run stop.

## 8. Checks for WP0 itself

- **Toolkit tests.** Each tool has a test on a hand-made cube scene:
  - the IoU of a known silhouette
  - the extents against known numbers
  - `validate` failing a 60 000-triangle mesh, a 4096 px texture and a non-preset material name
- **Container test.** A test inside the container shows that:
  - the internet is not reachable apart from the proxy
  - `~`, `.env`, `~/renoda-veri`, Postgres and MinIO are not reachable
  - no `ANTHROPIC_API_KEY` is in the environment
- **Reproducibility.** Each run's `build.py` re-exports the same `raw.glb` triangle count in the wrapper.
- **Review.** The code reviewer and the security reviewer look at the runner, the container and the proxy before the
  pilot.

## 9. Questions for the owner (blocking)

1. **The four products.** Which four products complete the set of ten? The chrome or glass, large fixed, soft and round
   slots also have no phone capture; the candidates are in §3. Are new captures expected, given the decision of
   2026-12-06 to get one product good first, or is the set run with photos only for those slots?
2. **The 10 USD fuse.** Is it per run or per month?
   - Per month allows about 2–4 runs this month, not WP0's 20 runs.
   - Per run gives a worst case of 20 × 10 = 200 USD, plus about 9 USD for the judge.

   The pilot measures the real figure first. Which per-run stop and which WP0 total cap do you approve?
3. **The machine.** It is `ai-server` (RTX 4070 Ti 12 GB, 16 cores, 29 GB RAM, GPU idle at the time of the check), with
   model-written code in a Docker container (§5.3). Or is it another machine? This is a privacy decision, because the
   key and data that must not be read are on this disk.
4. **WP0 before WP1.** Do you confirm WP0 as an experiment exception to §6 ("Claude produces no geometry"), before
   WP1 writes down the rule change?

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
