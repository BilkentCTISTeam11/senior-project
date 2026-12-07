# OC-14 spike: detecting a product turn without a tap (test 6 and test 7)

Date 2026-12-07. Status: offline feasibility spike. No app code was changed, there were no paid calls, and nothing is
committed. The code is in `~/work/oc14-turn-spike/scripts/` on ai-server (numpy + scipy, single thread). The outputs are
in `~/work/oc14-turn-spike/out/`: `eval_all.json`, `sweep.txt` and the contact sheets `t6_*.jpg`, `t7_all.jpg`.
Source of the question: `OC-14-flow-modes-spec.md` §10 (owner answers e and f).

## Question

Can the phone tell, from its own recording and without a tap, that the product was turned, by how much, and so which
side each still shows? The recording gives ARKit pose, LiDAR depth and confidence, and the phone mask, at 2 Hz.
Everything must be causal: a decision at frame k uses only frames up to k.

## 1. Ground truth (independent of registration)

- **Per frame**, the true side is `az_true = az_lock + psi`.
  - `az_lock` is the camera azimuth about the segment's lock-box centre, from the ARKit pose. It uses the native
    convention, `atan2(dx, dz) - lockYaw`, which was checked against the recorder's `signals.pose.azimuth` to within 1°.
  - `psi` is a product yaw that is constant within each epoch. Epochs were cut by eye from recorder contact sheets.
- **Test 6.** Turn 1 is frames 77–88: the owner walks up, turns the chair and walks back. Turn 2 is frames 228–239.
  Frames 184–191 are an approach with no turn. The top views (270–319) are camera moves.
- **Test 7.** The owner says the chair was never turned (`psi = 0`). The segment offsets come from the stills.
- **Which side.** Left or right was fixed by eye. Frames 89–227 show the chair's front pointing image-right, which is
  azimuth −90. Segments 1 and 2 of test 6 show it pointing image-left, which is +90. Frames 240–266 show the back.
  - The AI's left/right labels are not used: they contradict the pose at test 6 stills 1–3 and test 7 stills 4 and 5.
    Test 7 still 6 agrees.
  - The AI's front/back labels agree with the pose, but the only evidence is test 6 stills 0 and 4. Test 7's labels
    there are the phone's, because its recognise call was refused.
- **Angle sizes.** The magnitudes come from the WP0 still azimuths (−85°, −175°, +97°), and so do test 7's segment
  offsets. That is the same method family as candidate (b), so the angle errors below are relative to it. The sides do
  not depend on it.
- **Frame classes.**
  - "side": 248 frames in test 6, 247 in test 7.
  - "top/close": radius < 0.5 m or elevation > 50°; 46 frames.
  - "transition": 16 frames.
  - "pre-pick": before the product is picked.
- **Not evaluable.** Test 7 stills 2 and 3 have no recorder frames. Still 5's frame has no mask.

## 2. Detectors (D is new)

| | test 6 seg 0 side frames: right / **wrong** / unresolved | test 6 turns (2) | test 7 side frames (static) | test 7 false turns | per-still sides |
|---|---|---|---|---|---|
| (a) native live yaw | 106 / **124** / 0 | 2 jumps, plus **8 false jumps** | seg 0 174/**3**/0; appends 0/**70**/0 | **5** | t6: 1,2,3,7,8 wrong; t7: 1 (`back`), 4, 6 wrong |
| (b) my gated variant: per-frame 12-seed registration, overlap score, stationary gate | 64 / **166** / 0 | turn 1 missed: the gate rejected the right yaws at frames 86–89, then the 0° alias entered the model. Turn 2's amount matched (−97°) but from the aliased base | 177/0/0; appends 55/**2**/13 | 0 | t6: 1–4, 7, 8 wrong |
| (b′) server pass A (WP0 `XA`, ungated, Open3D, tie toward the previous yaw); segment 0 only | **230 / 0 / 0** (median err 0.9°, max 13.5°) | both, at once | seg 0 177/0/0 (max err 21.7°) | 0 | — |
| (c) mask IoU at a revisited pose | trigger only | fires in both turn windows | — | **74** false triggers in t6 and **47** in t7 (static IoU down to 0.16) | — |
| **D**: free-space trigger, then settle, then 12-seed registration | **199 / 0 / 31** (retroactive 230/0/0) | **2/2**: Δ −89 (err 4°), latency 0.5 s; Δ −96 (err 6°), resolved 24 s later | seg 0 177/0/0; appends 41/0/29 (retroactive 70/0/0) | **0** | all evaluable stills right, or unresolved at shot |

How D works:

1. **The trigger is (d), a free-space test.** The product model, accumulated in the product frame and mapped into the
   world with the current yaw, is projected into the current depth image.
   - A model point counts as "seen through" when the observed depth lies more than 5 cm behind it **and** the phone mask
     does not cover that pixel.
   - The mask gate is essential, because LiDAR misses the thin backrest seen edge-on. Without the gate, 145 frames are
     unresolved and turn 1 is found at frame 185.
   - Walking produces little see-through on a static product; turning produces a lot.
   - The approach with no turn (frames 184–191) did not trigger.
   - Measured share of model points seen through:
     - static side frames: at most 0.21 (test 7) and 0.07 (test 6);
     - top frames: at most 0.20;
     - turns: 0.34–0.57.
   - Trigger rule: above 0.25 on 2 consecutive frames.
2. **Settle.** The detector waits for 3 consecutive frames that are mutually consistent.
3. **Amount, which is (b) on the trigger.**
   - Search: 4-DoF trimmed ICP from 12 yaw seeds against the model.
   - Score: overlap minus the see-through share of the model at that hypothesis.
   - Accept when see-through ≤ 0.15 and the score beats the best rival at least 30° away by 0.10. Otherwise the epoch is
     **unresolved**.
   - An unresolved epoch is retried every 4 consistent frames and labelled retroactively once resolved; the product was
     verified static in between.
   - Turn 2 (back side, little overlap) became resolvable only after the top views.
4. **Append segments** (a new ARKit world) go through the same relocalisation.
   - Test 7: resolved.
   - Test 6: the right side was never seen in segment 0, so segments 1 and 2 stay unresolved. That is correct, not wrong.

**Robustness** (22 runs: the frozen set, 2 more subsampling seeds and 19 one-at-a-time variants):
- 20 runs give 0 confident-wrong frames and 0 false turns.
- The exceptions are `conf_min=2` and `acc_viol=0.25`: each gives 1 false turn on test 7, and `conf_min=2` also gives 1–2
  wrong frames.
- The trigger sits at the noise edge.
  - Seeds 1 and 2 (which change only the model subsample) and `tau=0.03` each fired one trigger on the static test 7.
  - These settled at about 0° (no false turn), but left 4–9 frames unresolved even retroactively.
- Whether a frame stays unresolved, and the latency of turn 2, also vary with the parameters.

**About (b′).**
- Pass A did as well as D on segment 0 and with less delay. It is the same family as (b), so the family is not ruled out,
  only my gated variant of it.
- Caveats:
  - its isolation uses medians over the whole recording (not causal);
  - it has no 'unresolved' state, so it is always confident;
  - the WP0 run took 784 s for 310 frames (isolation, ICP and pose graph). Pass A alone is several Open3D ICP runs per
    frame.
- A merged design is the next step: D's free-space score as the confidence and rival test inside pass-A-style tracking.

## 3. Phone feasibility

The CPU times are measured on a Ryzen 7800X3D, numpy, one core, pinned.

- **Per frame:**
  - about 4k masked points;
  - 3×3 minimum filter on the 256×192 depth;
  - projection of at most 4k model points.
- **Cost per frame:** median **16–23 ms** for D.
  - A registration (12 seeds × ≤20 ICP iterations, 1.5k → 6k points, plus scoring over 3 frames) costs **0.3–0.4 s**.
    It runs only at triggers, segment starts and the retries.
  - For comparison, (b) costs about **250 ms on every frame**.
- **Memory:** a 1 cm voxel model of about 12–30k voxels (≤ 1 MB), plus 3 buffered depth frames.
- **Estimate for A17/A18 (not measured):** single-core performance is about the same as this CPU, so expect about 20 ms
  per frame and ≤ 0.5 s per registration on a background queue at 2 Hz.
- **Where it runs:** all of it in Swift (Accelerate or a voxel-hash nearest-neighbour search like today's turn grid). No
  Metal is needed. JS receives only `psi` or unresolved, plus an epoch id.

## 4. Inferring behaviour (owner answer f)

- **Walked or turned** needs no classifier. ARKit gives the walk (`az_lock`) and D gives the turn (`psi`), and they add.
  Walking and turning at the same time is handled.
- **Fixed or turnable** is learned from behaviour.
  - No trigger means the product is treated as fixed, and the guidance stays with walking.
  - The first resolved turn marks it turnable, and the guidance may then prefer turn wording.
  - The product's size could set the first wording (a sofa or a wardrobe → walk).
- **When the detector is unsure.**
  - The still is stamped `turnUnresolved` with its epoch id, and there is no prompt.
  - If the phone resolves the epoch later, it relabels the stills.
  - Otherwise the server resolves it (`fuseUnresolvedFrames`).
  - The AI's front/back (≥ 0.8) may settle 180° only.

## 5. Limits and the recordings needed

- Only 2 recordings: 2 real turns and 1 chair per test. All thresholds are in-sample.
- The margin between a static frame (0.21) and the trigger (0.25) is thin.
- D's free-space test relies on the phone mask, which is unstable: IoU 0.16 at the same pose. A mask that over-covers
  hides see-through, so a turn could be missed (the confident-wrong direction). A recording is needed in which the mask
  bleeds onto the surroundings.
- Owner recordings needed, each 2–3 minutes:
  1. hand turns of 30–45°, 90° and 180° with the camera standing, at least 3 per product;
  2. a turn made while stepping in a narrow space;
  3. a slow 360° walk plus top views of a static product, in clutter (drift check);
  4. a product pushed without turning, and a product touched without turning;
  5. a near-symmetric product (square stool or table, box cabinet) and a thin/black/glossy one;
  6. a product under 40 cm;
  7. a resume that shows a seen side, and one that shows an unseen side.

## Recommendation

**Go to build D native behind a flag. Its thresholds need more data (§5) before the app trusts it.**
- On both recordings D made 0 confident-wrong labels and found 2/2 turns, with 0 false turns while walking or standing.
- The native tracker's yaw should not be used as evidence. My gated per-frame registration failed. Server-style pass A
  matched D, so it is worth merging with D's free-space confidence.
- The mask-IoU trigger should be dropped.

## Oracle v2 (2026-12-07, after the architect review of the native port)

Code: `common2.py`, `d2.py`, `evaluate2.py`, `sweep2.py` and `vectors.py`, committed in `spikes/oc14-turn/` on
`spike/oc-14-wp0` at 66f94a25c. Outputs: `out/eval_v2.json` and `out/sweep_v2.txt`.

### Fixes

- **B4, deterministic.**
  - No random numbers anywhere.
  - Subsampling is a stride over row-major pixel order, or over voxel keys sorted by x, y, z.
  - Two runs give identical logs.
  - `vectors.json` holds rng-free vectors for `consistency`, `icp_yaw`, `stride`, `mask_on_depth` and `rot_xz`, and
    `vectors.py check` passes.
  - The first ICP vector, sampled on a regular grid, converged to an aliasing minimum (29.5° instead of 25°). The vector
    now uses golden-ratio samples.
- **B5, one extraction path: `common2.extract`.**
  - Points: confidence ≥ 1, inside the lock-box cylinder.
  - Mask: the raw 512² labels; depth pixel (u, v) takes the label at row ⌊(v+0.5)·512/h⌋, column ⌊(u+0.5)·512/w⌋.
  - The gate and the 3×3 near-depth filter are written down in the module header.
- **B1, provisional stamp.**
  - A still is stamped from the last frame at or before its time.
  - The stamp is confirmed only after n_trigger clean frames of the same group that come after the still.
  - If the group changes first, the still stays unresolved.
  - Every recorder frame was scored as a still, transitions included.
- **B2, no stability while blind.**
  - With no clean checked frame for 1 s, the detector moves to CHANGED and opens a new group.
  - When it re-acquires, it first tests the held pose. If every settled frame is clean against it, it rejoins the old
    group with no registration.
- **B3, later sessions start unresolved.** Group ids continue from the previous maximum.
- **S6, bounded buffers.** Orphan frames keep 500 centred points each, at most 12 frames, with retries backing off at
  ×2.
- **S9, small models.** An empty or tiny model makes the registration return unresolved.

### Results (frozen parameters)

Frames are counted as right / wrong / unresolved; "later" means after a group resolved afterwards.

| | test 6 | test 7 |
|---|---|---|
| side frames, segment 0 | 199/0/31 (later 230/0/0) | 171/0/6 (later 172/0/5) |
| side frames, appended sessions | 0/0/18 | 28/0/42 (later 55/0/15) |
| transition frames confirmed | 6 of 24: the pre-touch frame 228 and the placed frames 87–88, 237–239; none mid-turn | — |
| turns | −88° (error 3°), caught by the blind rule at the turn's end frame; −97° (error 7°), 38 s late (v1: 24 s) | none |
| false turns, triggers, blind gaps | 0, 1, 3 | 0, 0, 3 |
| real stills | 0–3 right; 4 (back) unresolved at the shot and right once resolved; appended stills 7 and 8 unresolved | 0, 1, 4, 6 right |
| confirmation delay | median 1.0 s | median 1.0 s |
| CPU (ms) | median 26, p95 41, max 221 | median 18, p95 29, max 228 |

**Margin.** The largest static see-through share is 0.217 (test 6) and 0.195 (test 7), against a trigger at 0.25. The
only score-based trigger is 0.338. The margin has not moved since v1.

**Memory.** The Python accounting peaks at 4.8 MB, with float64 depth. A native version is estimated at about 3 MB:
- the model, about 37k voxels at 32 B, about 1.2 MB, with no cap yet (a cap should be added);
- orphans, at most 72 kB of points plus their voxels;
- 3 buffered depth and gate frames, 0.74 MB.

### Robustness (22 runs: frozen, stride phases 1 and 2, 19 variants; plus rejoin off)

- **Wrong labels:** 0 wrong frames and 0 wrong stills in every run.
- **False turns:** 1, only with `CONF_MIN=2` (test 7).
- **Stride phase:** changes only the delay of turn 2 (36–41 s).
- **Failure modes:**
  - `settle=5` never re-acquires after turn 1, so frames stay unresolved: safe but useless.
  - Without the mask gate, every appended frame of test 7 is unresolved and the static share reaches 0.40.
- **Risk:** with `v_hi=0.35`, frames 229–232 are confirmed with the side from before the turn. By eye the chair is
  probably already being handled at 231–232. That is the confident-wrong direction, so the trigger must not be loosened
  without the new recordings.

## Oracle v3 (2026-12-07, after the architect review of spec rev 3)

The code is `spikes/oc14-turn/d2.py` at 153b27983; the sweep is in `sweep_v3.txt`. The scripts run from
`~/work/oc14-turn-spike/scripts` so that `../out` resolves.

**Changes:**
- **X1, the rival test on rejoin.** A rejoin must win the same rival test as a registration: the best hypothesis within
  30° of the held yaw beats the best one more than 30° away by `margin`. Refused rejoins are logged as `rejoin_refused`.
- **No rejoin into an unresolved group.** Its orphan model claims no yaw, so a turn hidden for more than 1 s could merge
  two orientations into one group.
- **X3 variant.** `session_keep_model=0` drops the model at a new session. The default, 1, keeps it as v2 did.
- **S5, the parity export.** Per frame the log records `bad` and `n_checked`. `settled` events carry every hypothesis.

**Checks:**
- With `rejoin_rival=0 rejoin_unresolved=1`, v3 reproduces v2 exactly: 230/0/0 late labels and 6 transitions confirmed
  on test 6, the same as before.
- Two runs give the same log digest, and `vectors.py check vectors.json` passes.

**Results, frozen:**

| | test 6 | test 7 |
|---|---|---|
| side frames, segment 0 | 199/0/31 (later 199/0/31) | 171/0/6 (later 172/0/5) |
| appended sessions, model kept | 0/0/18 | 28/0/42 (later 55/0/15) |
| appended sessions, model reset | 0/0/18 | 0/0/70; stills 4 and 6 unresolved |
| turns | −88° (error 3°); −97° (error 7°), 35.6 s late | none |
| transitions confirmed | 3 of 24 | — |
| wrong frames, wrong stills, false turns | 0, 0, 0 | 0, 0, 0 |

**What v3 costs.**
- Refusing the rejoin into an unresolved group (test 6, frame 308) leaves 31 frames and still 4 (back) unresolved; v2
  labelled them right.
- The rival test changes nothing on these two recordings.

**Sweep.** 23 runs: 0 wrong frames and 0 wrong stills in every run. `CONF_MIN=2`, which gave v2's only false turn, now
gives none.

## Oracle v4 (2026-12-07, after the architect review of spec rev 4)

The code is `spikes/oc14-turn/` at 287bc9fd7. The outputs are `sweep_v4.txt`, `synth_v4.txt`, and `eval_v4.json` in
`~/work/oc14-turn-spike/out/`.

**Changes:**
- **B1, the lock-anchored cache.** `cache3.py` takes each segment's lock from the first `confirmed` box. The old cache
  took the first box of any source, which before the lock is the live depth box. `OC14_CACHE=v2` reproduces v2 and v3.
- **B2.** `common2.manifest_pose` gives the manifest stamp of (a, t). The `manifest_pose` vector has a residual of
  4e-16.
- **B3, input gaps.**
  - An input gap over `blind_s` in the same segment opens a group before the frame is processed.
  - `stamp()` refuses a frame older than `still_match` (0.6 s).
  - Dropping test 7's n 109–114 now fires the gap, and the group rejoins only after the rival test.
- **`blind_s` 0.75 s** (1.5 cadences). Any value from 0.52 to 1.03 s gives identical logs. At 1.0 s, a phone at exactly
  0.5 s would never fire.
- **The strict clean rule (`clean_lo`).** A frame stands for the pose only if `vio < v_lo`. On a synthetic 1°-per-frame
  turn, v3's rule reported the old pose up to 31° off. v4's rule keeps it within 20°, with 0 wrong.
- **The late seed.** If the first locked frame has no points, the first frame with points seeds the model, within
  `seed_window` (0.75 s). Before, the whole session stayed unresolved.
- **Retries** log a `retry` event with every hypothesis.
- **`synth.py`:** ray-cast fixtures for a near-symmetric table and an asymmetric chair. The cases are a 180° turn hidden
  by a gap, a 180° turn hidden by frames with no mask, a 90° turn in view, a 1°-per-frame 90° turn, and an unseeded first
  frame. Every case has 0 wrong frames and 0 wrong stills.

**Results, frozen:**
- test 6 is 168/0/31 from the lock;
- test 7 is 88/0/7 from the lock, with appended frames 19/0/51 (45/0/25 with late labels);
- turns: 2.8° and 7.8° error;
- 0 false turns;
- 27 sweep runs, all with 0 wrong.

**Held out, test 8.** D's psi against the offline prep's per-frame yaw:
- 162 frames;
- median 1.5°, p95 15.2°;
- 2 frames over 30°, where the offline yaw itself jumps by 30–50° between neighbours.

## Oracle v5 (2026-12-07, after the architect review of spec rev 5)

The code is `spikes/oc14-turn/` at b029983d3. The outputs are `sweep_v5.txt`, `synth_v5.txt`, and `eval_v5.json` in
`~/work/oc14-turn-spike/out/`.

**Changes:**
- **Blind before the frame (B1).** STABLE and UNRESOLVED open a blind group before a frame can refresh `last_ok`. Before
  this, one unchecked or bad frame mid-turn, followed by a clean one, hid a 180° turn of the near-symmetric table: 14
  wrong stills. Now there are 0.
- **The caps are oracle parameters (B2).** `model_voxel_max` is 100k and `orphan_voxel_max` 40k. The peaks are test 8
  63.1k/29.5k, test 6 40.7k/14.7k and test 7 33.2k/15.8k, so no cap is hit.
- **New fixtures.** `fast180_mid`, `fast180_mid_nomask`, `fast180_mid_missing` and `fast180_instant`.

**Results:**
- test 6: 168/0/31; turns 2.8° and 6.9° (found 19.6 s late, against 35.6 s); 0 triggers, 6 blind events;
- test 7: unchanged;
- sweep: 27 runs, 0 wrong;
- synth: 0 wrong, except `fast180_instant` on the table;
- test 8: 172 frames, median 1.5° and p95 15.8° against the offline yaw.

**The named limit.** A near-symmetric product turned 180° between two consecutive frames gives 16 wrong frames and
14 wrong stills. Its depth after the turn equals its depth before, so no free-space test can see the turn. The
asymmetric chair is found.

## Oracle v6 (2026-12-07, after the architect review of spec rev 6; the owner chose option A)

The code is `spikes/oc14-turn/` at 2e4f108cf. The outputs are `sweep_v6.txt`, `synth_v6.txt` and `eval_v6.json`.

**Changes:**
- **`ok_strict`.** Only a clean frame (`vio < v_lo`) refreshes `last_ok`, in STABLE and in UNRESOLVED. In v5, one
  mid-turn frame near a symmetric pose (10°, 170° or 175°) of the near-symmetric table kept the old pose: 14 wrong
  stills. Now there are 0.
- **The gap in CHANGED.** An input gap restarts the settle buffer.
- **New fixtures:** `fast180_at10/20/160/170/175` and `fast180_mid2`.
- **`compare_test8.py`:** the held-out comparison as a script.

**Results:**
- test 6 is unchanged;
- test 7: seg0 51/0/44 (82/0/13 with late labels), appended 3/0/67;
- synth: 26 cases with 0 wrong, apart from `fast180_instant` on the table, the named limit;
- sweep: 27 runs, 0 wrong;
- test 8: 147 frames compared, median 1.4°, p95 14.2°.

**Cost.** Test 7's immediate coverage drops from 88 to 51 side frames. The owner accepted this on 2026-12-07.
