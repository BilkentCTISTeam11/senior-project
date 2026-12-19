# OC-13 spike: shape from fused depth on the test-6 recording (2026-12-05)

Owner goal (2026-12-05):
- The phone directs the vendor's shoot with several techniques: walking around, turning the product, shooting only a
  part, and filling unseen parts sensibly.
- The server builds an accurate 3D model with an LLM API, Blender headless and its GPU.

Owner approved this offline spike, the venv outside the repo, and keeping the recording on the server.

No paid calls. No app or repo code changed. The data is read by path from ai-server
`~/work/capture-spike-data/test6/`; spike code and outputs are in `~/work/oc-spike/` (not in the repo).

## Question

Can the phone's own recording give the chair's shape and size, without the phone's turn tracker, while the chair was
turned during the capture?

The recording is the P2.5 recorder: 354 frames at 2 Hz over about 3.5 min. Each frame has 256 × 192 LiDAR depth and
confidence, a 512 × 512 product mask, a 512 × 384 JPEG and the ARKit pose.

Pass criterion, set before the run: each axis within 2 cm of the tape (50 W × 60 D × 101 H cm), or the miss explained.

## Method (`~/work/oc-spike/scripts/`)

Libraries: Python 3.12 venv with open3d 0.20 (MIT), numpy, scipy, opencv-python-headless (Apache-2.0) and trimesh
(MIT). All dependency licences are permissive; there is no GPL or AGPL.

1. **Isolating the product in each frame.**
   - Back-project depth at confidence ≥ 1 into ARKit world.
   - Keep points above the floor + 1.5 cm, inside the frame's live box grown by 12 cm.
   - Keep the DBSCAN clusters (3.5 cm) that contain mask seeds.
   - Finding: the phone's mask misses most of the legs (in the back view, all of them). Mask-only points lose the
     footprint, which is a likely cause of the phone's short width and depth. Growing from the seeds through 3D
     contiguity brings the legs back.
2. **Object-centric tracking without the phone's turn tracker.**
   - Each frame is registered to a growing model with a pose limited to yaw plus a floor shift: ICP point-to-plane,
     with yaw candidates up to ±90° and 180°.
   - It found the owner's turns: 0° → −86° at 41 s, → about 175° at 115 s, and 158° in the re-shoot. Separately, the
     phone had `captureMode: both` and no turn events.
3. **Pass 2.**
   - Keep the voxels that at least 8 frames support (this removes a mis-registered "ghost" backrest).
   - Re-register every frame to that clean model and vote again (at least 6 frames).
   - 268 of 310 frames were used; the median share of points within 1 cm is 0.99.
4. **Mesh and render.**
   - Poisson mesh (depth 9), about 64k triangles.
   - Blender 5.2.2 headless renders from 4 sides (`out/render_*.png`).

## Results (corrected, 2026-12-05: one measuring rule for every axis)

The first version of this section took depth from the trimmed cloud and height from the untrimmed one, and called both
a pass. That mixed two rules, and the trim was picked after seeing the numbers. Corrected:

| | W | D | H (cm) |
|---|---|---|---|
| Tape | 50 | 60 | 101 |
| Phone "Doğru" (`declared`) | 46.9 | 51.2 | 101 |
| Server template fit (t6 replay) | 53.5 | 32.0 | 120.8 (no match) |
| Spike, all pass-2 frames, 0.5–99.5 % per axis | 46.2 | 59.4 | 99.7 |
| Spike, all pass-2 frames, untrimmed | 59.5 | 68.7 | 102.0 |
| Leaving out the ~180° group (38 frames), trimmed | 44.1 | 55.5 | 99.3 |
| Leaving out the ~180° group, untrimmed | 49.0 | 62.3 | 101.0 |
| Leaving out the −90° group (162 frames), trimmed | 47.6 | 62.7 | 99.8 |

(The leave-one-out rows are from a second run; see "not deterministic".)

**The pass criterion (±2 cm on every axis under one rule) is NOT met.**
- Trimmed: W −3.8, D −0.6, H −1.3 cm.
- Untrimmed: W +9.5, D +8.7, H +1.0 cm.
- The result moves by about 4 cm with the rule and with which frames are kept. The ~180° (back) group inflates the
  untrimmed footprint, so its registration is the weakest.
- By height band (first run, trimmed), width is 46.9 / 46.0 / 47.3 cm for legs, seat and back. Where the 50 cm tape
  width was taken is still to be asked.

**Not deterministic.**
- Two runs of the same script gave different pass-2 untrimmed footprints: 53.9 × 64.8 and 57.1 × 67.2.
- The re-shoot frames were registered at 158° in the first run and −97° in the second.
- The ICP candidate order and the model growth need to be made deterministic and robust.

**Independent check of the tracking (second run).** At each of the 9 stills the camera's azimuth in the tracked chair
frame was compared with the AI's face label (front from the seat and backrest centroids):

| Still | Azimuth | AI label |
|---|---|---|
| 0 | −0.6° | front |
| 1, 2, 3 | +87.5°, +87.3°, +89.9° | right |
| 4 | −128.5° | back |
| 5, 6 | elevation 57.5°, 74.6° | top |
| 7, 8 | +96.5°, +98.1° | right |

All 9 agree. The turns are recovered as far as this check goes, in that run.

**The mesh** is a recognisable chair: four legs, seat, curved and leaning back with its top lip. It is lumpy, and parts
of one leg are thin or missing. Its bounding box (68.9 cm on one axis) is a Poisson surface, not a measurement. There is
no texture.

**Other notes**
- Everything ran on the CPU; no GPU was used yet.
- Isolation still depends on the phone's live box and mask. Only the phone's turn tracker was dropped.
- "The mask misses the legs" was seen in the two frames checked by overlay, not counted over all frames.

## What this shows

- A recognisable shape, and size within about 4 cm, can come from fused depth on the server with the product tracked
  object-centrically. The turns were recovered offline without the phone's tracker (checked against the AI labels).
  Within ±2 cm needs deterministic, more robust registration, and an agreed measuring rule and tape points.
- The recorder data (2 Hz, low resolution) is enough for size and coarse shape.
- Textured detail needs the high-resolution stills projected onto the mesh, plus finer geometry for thin parts.
  Candidates: higher-rate depth, photometric refinement on the GPU, or LLM-directed part fitting in Blender.

## Next steps (owner decisions first: rules 19/32f, frames to the server for vendors, GPU use, acceptance, LLM cost)

1. **Ask the owner where the 50 cm width was measured.** Re-measure the spike against that point.
2. **Texture.** Project the stills and recorder JPEGs with their poses onto the mesh, bake in Blender, export GLB.
3. **A real capture flow.**
   - Explicit mode choice.
   - The recorder's dense depth and poses uploaded (test stack).
   - Server-side object tracking and fusion as above.
   - The LLM reads coverage from the fused model and asks for missing sides, the underside and material close-ups.
4. **The LLM over the mesh.** Name parts, propose symmetric completion of unseen regions (labelled as filled), and
   judge renders against photos (the OC-11 layer).

## Owner answers and decisions (2026-12-05, after the spike)

**Tape points.**
- Width at the seat (the widest point): 50 cm.
- Depth from the rearmost point of the backrest to the front tip of the seat: 60 cm.
- Against the spike (trimmed, first run's height bands):
  - seat-band width 46.0 cm, so **−4.0 cm, a real miss**;
  - overall depth 59.4 cm, so −0.6 cm, which passes.
- Likely cause (inference): the chair's left side was never shot square on. The camera azimuths at the stills were
  front, right ×5, back-left oblique (−128°) and top, so the left seat edge was seen only at a grazing angle.

**Overfitting** (the owner asked). The spike's thresholds were tuned on this one chair:
- the box margin and the DBSCAN eps;
- the support counts;
- the trim.

From the next spike on, the parameters are frozen before a capture is processed. Every new product is measured with the
same rule, without retuning. A change of method is re-run on all earlier captures, and their table is kept.

**Acceptance.** The owner's bar: the work counts as good once the captured models come out as the owner wants. The
team still records each product's tape-versus-model size error and a visual judgement, so the trend across products is
visible.

**AI cost.** There is no per-product ceiling. The AI picks the model and effort by the product's difficulty: easy
product, lighter model or effort; hard product, stronger.
- Open point put to the owner: keep a technical runaway fuse (a monthly or per-run stop against a looping job). The
  code today has hard ceilings: `AI_*_BUDGET_USD`, the OC-12 ledger (12 USD), and pricing only for the priced models.

**Vendor frames on the server.** The owner's position: the vendor's consent gives the right to keep the frames on the
server.
- Not yet reconciled with `OC-12-clo-opinion.md` §4. Storage for vendors ("Onaya gönder") is NO-GO there until a
  lawyer-released v3 text and privacy notice, a tested full purge, backup and log rules, the storage provider's standard
  contract, and a route to publication without consent. Sending vendor captures to Claude is NO-GO until the Anthropic
  standard contract is notified and v3 is in place.
- The owner's own and team captures are unaffected.
- To be confirmed with the lawyer or CLO before any real vendor's frames are kept.

**Rules 19 and 32f** were explained to the owner; no decision yet.

## Spike v2 (2026-12-05, after rule 40): stable tracking, pose graph, first textured GLB

Code: `~/work/oc-spike/scripts/track3.py` (frozen `PARAMS` at the top), `texture.py` and `render_glb.py`. CPU only;
no paid calls.

**Changes from v1**
- Pass A tracking.
  - Single-threaded.
  - Near-ties between yaw candidates (within 0.05 fit) go to the yaw closest to the previous pose. This was the
    source of the run-to-run flips in symmetric views.
- Pass B: a 3-DoF pose graph (yaw plus floor shift).
  - Edges: consecutive frames plus loop closures (every 6th frame, overlap ≥ 0.35).
  - Robust least squares (soft-L1).
  - An edge is accepted only within 15° and 10 cm of the pass-A estimate.
  - Shift bounded to ±0.6 m.
  - The first unguarded run diverged (one depth axis came out at 238 m) because a few wild ICP edges went unchecked.
    The gate fixes it.
- One measuring rule.
  - Width is across the chair's front axis (front taken from the seat and backrest centroids), depth along it, and
    height from the floor.
  - Each uses 0.5–99.5 % of the points.

**Results.** Tape: 50 × 60 × 101 cm.

| Run | W | D | H (cm) | Notes |
|---|---|---|---|---|
| v2b (gated graph, before the tie rule) | 47.4 | 58.3 | 100.0 | |
| v2c (same code, second run) | 48.3 | 59.2 | 100.0 | not repeatable |
| **v3a (tie rule)** | **47.36** | **58.28** | **100.00** | |
| **v3b (same code, second run)** | **47.36** | **58.33** | **100.02** | repeatable to 0.05 cm |

- v3 errors: W −2.6, D −1.7, H −1.0 cm.
- **The ±2 cm criterion is met on depth and height, and missed on width by 0.6 cm.**
- In v3, 11 of 306 frames still land more than 5° apart between runs (frames 161, 177–179, 237, 271–272, 328–331, at
  the turns and the re-shoot). The measurement does not move.
- The likely cause of the width miss is still that the left side was never shot square on.

**Texture (`texture.py`)**
- Poisson mesh decimated to 150k triangles.
- Colour per vertex is the score-weighted mean of its 3 best visible views:
  - the 9 stills at 12 MP (weight 4) and every 3rd recorder frame (weight 1);
  - visibility by ray casting;
  - score = |cos| × resolution / distance;
  - stills restricted to the dilated product mask.
- 55.6 % of vertices are coloured from a view. The rest are filled from the nearest coloured vertex (rule 40 b).
- Colours are written linear (glTF COLOR_0) and the winding is fixed. Output: GLB with vertex colours, 2.8 MB.
- The projection was checked by overlaying the fused points on stills 0–4; they fit the chair.
- Rendered in Blender 5.2.2 headless (`out/v3a/lit_*.png`): a beige chair that clearly resembles the product, lumpy,
  with broken thin legs and a few floating bits. There is no UV texture yet: per-vertex colour at about 1 cm limits
  detail.

**Next technical steps**
1. Finer geometry for thin parts: the stills' high-resolution depth from multi-view stereo or photometric refinement
   on the GPU, or LLM-directed part fitting in Blender (legs as fitted cylinders).
2. A UV atlas and a texture baked from the 12 MP stills (Blender headless).
3. Process the next products with these frozen parameters and keep one table of results.

### v2 follow-up checks (2026-12-05; these correct the wording above)

**Repeatability.** Five more runs of the same code (spike repo `~/work/oc-spike`, local git `17eef67`; `f777bec` only
adds the filled flag and an `OC_MARGIN` override):
- width 47.34–47.48 cm, depth 58.31–58.38 cm, height 100.00–100.01 cm;
- with v3a/v3b that is 7 runs: median 47.4 × 58.3 × 100.0, range ≤ 0.15 cm.

So the measurement repeats. The poses are not bit-identical:
- Open3D still runs about 2.2 cores per process despite `OMP_NUM_THREADS` / `OPENBLAS_NUM_THREADS=1`, so it keeps
  threads of its own;
- 11 of 306 frames differ by more than 5° between runs.

v2c's 48.3 cm came from the earlier code without the tie rule. v2b, from the same earlier code, had already given 47.4,
so the tie rule's effect is not shown separately.

**Sensitivity to the product gate (blocks "frozen").** A single diagnostic run with the box margin at 25 cm instead of
12 gave **53.7 × 63.3 × 100.1** cm (W +3.7, D +3.3).
- The phone's live box is shallow (median depth 35.6 cm against the chair's 60), so the gate decides how much of the
  edge is kept.
- The width miss therefore cannot be pinned on the unshot left side; the gate is an equally good explanation.
- The isolation must stop depending on the phone's box margin before the parameters can be called frozen.

**In-sample.** All test-6 numbers are in-sample: the method was changed several times on this chair after seeing
results.

**Not yet general.** The code cannot run unchanged on other products:
- `isolate.py` cuts at 1.25 m height and 0.6 m radius;
- `MARGIN`, the DBSCAN eps and the confidence floor sit outside `PARAMS`;
- the front rule needs a backrest;
- the paths point at test 6.

**Texture.** 44 % of vertices take a neighbour's colour although 111 views were used. That is unexplained low
visibility from the ray-cast and score gates, not unshot regions, so it is not the rule-40-b "filled" label yet.
`filled.npy` now saves the per-vertex flag.

**GPU.** Not used yet.

**For the owner's eye.** `~/work/oc-spike/out/v3a/chair_vertexcolour.glb`, `out/v3a/lit_grid.png` and
`out/v3a/compare_front.png`. The last puts the front still next to the render. Colour and overall form match. The
glossy leather comes out speckled and rough, and the turned legs come out blobby.

## Part-based rebuild (owner approved 2026-12-05): cloud for sizes, AI for shapes, Blender for the model

Scripts: `~/work/oc-spike/scripts/fit_parts.py`, `ai_parts.py` and `build_chair.py` (spike git `77a41a2`).

**1. Measure from the cloud** (v3a fused cloud, no AI):
- seat top 48 cm;
- backrest top 100.5 cm, leaning about 11° back, front face fitted as a line;
- four legs found by quadrant, with foot positions and coarse radius profiles.

**2. One Opus 5.5 call.**
- Input: the owner's 9 stills, each cropped to its product mask box + 10 % and turned upright (no people), plus the
  cloud measurements as text.
- Output, a structured part description:
  - trapezoid seat with rounded edges;
  - a thin painted seat rail;
  - a flaring, plan-bowed (5 cm), 11°-leaning backrest with a rolled top lip and rear piping;
  - turned baluster front legs (a 13-point profile);
  - square, tapered rear legs splayed back 12°;
  - two materials: pearl faux leather and champagne metallic paint;
  - a fill list: underside dust cover, left side mirrored, hidden rear rail.
- Opus 5.5 does not accept a forced `tool_choice`; `auto` was used.
- Spend: 14 773 input and about 2 900 output tokens, **0.1178 USD**, written to the OC-12 ledger as `OC13-parts`
  (reserve 0.1791, then settle).

**3. Blender build.**
- Sizes and positions from the cloud (with the AI's flare ratio scaled to the cloud's top width); shapes and profiles
  from the AI.
- The leather colour was sampled from the stills (#877661, inside the eroded mask, 35–75 % lightness) instead of the
  AI's hex (#C9AE8F).
- Unseen parts are tagged `filled_unseen` in the GLB extras.
- Output: `out/parts/chair_parts.glb`, 293 KB as embedded glTF.

**Result.**
- Bounding box 49.4 × 61.0 × 100.9 cm against the tape's 50 × 60 × 101 (−0.6 / +1.0 / −0.1).
- This is a bounding box of a model built from the cloud's measurements and the AI's proportions. It is in-sample and
  not an independent measurement.
- Visually much closer to the photo than the raw scan: clean surfaces, turned front legs, a light frame and a flaring
  back.
- Gaps:
  - leather sheen is weak;
  - the top lip reads as a separate band;
  - the back flares less than in the photo;
  - the rear piping was dropped (first try misplaced);
  - no AI judge or revise round has run yet.
- Published for the owner on the private artifact page (version 2).
