# OC-14 turn detection on the phone: detector D in Swift (spec, draft)

Date 2026-12-07. Status: draft, revision 4. Revisions so far:
- revision 2 followed the architect review of 620b54f22 (5 blockers, 10 should-fix);
- revision 3 (776fdb0c3) was **not approved**: 4 blockers, recorded in `OC-14-turn-detect-native-review-rev3.md`;
- revision 4 makes the oracle code normative and answers that review.

Sources:
- `OC-14-turn-detect-spike.md`, sections "Oracle v2" and "Oracle v3".
- The oracle scripts in `spikes/oc14-turn/` on `spike/oc-14-wp0`, worktree `/home/ulas/work/object-capture-oc14`:
  - v3 at 153b27983: `d2.py`, `common2.py`, `evaluate2.py`, `sweep2.py`, `vectors.py`, `vectors.json`,
    `sweep_v3.txt`;
  - v2 at 66f94a25c.

  Outputs are in `~/work/oc14-turn-spike/out/` (`eval_v3.json`, `eval_v3_reset.json`).
- `OC-14-flow-modes-spec.md` §10–§13. The owner wants no taps; the approved question is a last resort only.
- Flow fix b6a9b73e8 (`frontSource`, `priorBox`, the relocalisation gate), host-tested at de6df4829.
- Template optional 36a4242f5: a capture with no template.

Code lines are cited at `1bfcb76ec`. Detector D is the turn detector of the flow-modes spec's Part 1.

**The oracle is normative.** `d2.py` `run()` and `stamp()` at 153b27983 define D. This spec restates them (§1, §3) and
lists every place where Swift deviates (§1.9). Wherever the prose and the code disagree, the code wins and the prose is
a bug to fix.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Every claim needs evidence. Talk to the owner in Turkish.
- **Rule 19 / 40b:** a side counts only when the phone knows it. Otherwise it is unresolved, then resolved on the server
  or filled.
- **Rule 22:** no new or changed vendor wording (§9).
- **No paid calls.** The recordings are the owner's own, read by path and never committed.

## 1. Detector D (`d2.run`, oracle v3)

D runs once per Vision pass after the box is locked. Frames before the lock are skipped (`d2.py:76`).

**1.1 States** (per capture, not per segment):
- `STABLE`: yaw `a` and shift `t` known;
- `CHANGED`: moving, or just re-acquired; collecting `settle` consistent frames;
- `UNRESOLVED`: registration not decisive; collecting an orphan model and retrying.

**1.2 The first session.** At the capture's first frame D starts `STABLE`:
- `a = −lockYaw` and `t = 0`;
- group 0, with psi 0;
- the frame's points seed the model when it has at least `minPoints`.

**1.3 A checked frame.** A frame with at least `minPoints` points, checked against the model's points:
- the model points are `pts(2)`, falling back to `pts(1)` when `pts(2)` has fewer than `minModel`;
- they are strided to `checkMax`;
- the frame is checked when `nCheck` or more of them land in its view.

`vio` is the see-through share among the checked points. If the model has fewer than `minModel` points, D opens a new
group with the reason `empty_model`.

**1.4 STABLE** (`d2.py:84–103`).
- **Counting.** `vio > vHigh` adds 1 to `bad`. `vio < vLow` resets `bad`. A value in between leaves it as it is.
- **Trigger.** `bad ≥ nTrigger` opens a new group with the reason `trigger`.
- **Otherwise:**
  - if `bad == 0`, `lastOk` becomes the frame time;
  - if `vio < vLow`, the frame's points are added to the model;
  - the frame is **clean** when `bad == 0 && vio ≤ vHigh`.
- **Blind rule.** If `frameT − lastOk > blindMax`, D opens a new group with the reason `blind`. Frames that are not
  checked (too few points, no mask, no target) count only through this rule.

**1.5 UNRESOLVED** (`d2.py:104–129`). D checks the frame against the orphan model `pts(1)`.
- **Bad frame** (`vio > vHigh`): adds 1 to `bad`. At `nTrigger` D opens a new group with the reason `trigger`.
- **Any other checked frame:**
  - `bad` becomes 0, `lastOk` becomes the frame time, and the frame is clean;
  - if `vio < vLow`, the frame joins the orphan model and the orphan frames (500 centred points each, the last 12
    kept).
- **Retry.** When the orphan count reaches `nextRetry`:
  - D registers the last `settle` orphan frames against the model `pts(2)`;
  - `nextRetry` becomes `min(2·nextRetry, orphanN + 32)`; it starts at `orphanN + 4`;
  - on success, D is `STABLE` with the group's psi, and the orphan frames join the model.
- The blind rule applies as in STABLE.

**1.6 CHANGED** (`d2.py:130–167`). The settle buffer collects consistent frames:
- **Adding a frame.** A frame with at least `minPoints` points is appended when the voxel model of the buffer, checked
  against it, gives at least `nCheck` points and `vio < vLow`. Otherwise the buffer restarts with this frame alone.
- **Too few points.** A frame with fewer points empties the buffer.
- **Rejoin**, when the buffer holds `settle` frames and the group was left from STABLE in the same session:
  - D tests the held pose. Every buffered frame must be checked and have `vio < vLow` against the model at the held
    `(a, t)`;
  - and the held pose must win the rival test (§1.7): the best hypothesis within 30° of the held yaw beats the best one
    more than 30° away by `margin`.
  - If both hold, the old group continues with no registration.
  - A group left from UNRESOLVED is never rejoined. Its orphan model claims no yaw to test rivals against.
- **Otherwise, registration** (§1.7).
  - **On success:** D is STABLE, the group's psi is `wrap(lockYaw + a)`, and the buffer joins the model.
  - **On failure:** D is UNRESOLVED; the orphan model is the buffer, and `nextRetry` is `orphanN + 4`.
  - Either way, the buffer's frames take this group and are clean.

**1.7 Registration** (`d2.register`).
- **Unresolved.** Fewer than `minModel` model points, or fewer than 50 source points, means unresolved.
- **Search.** The source (strided to `srcMax`) and the destination (strided to `modelMax`) go through `seeds` yaw seeds
  at `k·360/seeds`, each with a 4-DoF trimmed ICP (`icpIters`, `icpDmax`).
- **Score.** Overlap within `ovDist`, minus the see-through share over the buffered frames.
- **Order.** Hypotheses are sorted by (−score, seed). The rival is the first one more than `rivalSeparation` (30°) from
  the best.
- **Accept** when `viol ≤ accViol` and (there is no rival, or the best beats it by `margin`).

**1.8 Later sessions (X3).** A new ARKit segment after the first opens a new group with the reason `session`:
- it starts CHANGED, with no held pose and no previous psi;
- group ids continue past the highest one so far (in the app: past the draft's highest `turnGroup`, as
  `productCaptureNextTurnEpoch` does for epochs, `ProductCaptureTurn.swift:603–609`).

**The model across sessions.** Swift keeps D's model **in memory** across the sessions of one capture while the app
process lives. That is the oracle default, `session_keep_model=1`: test 7's appended frames are 28/0/42.
- If the process was restarted (draft resumed from disk), the model is gone, and D starts with an empty model. That is
  `session_keep_model=0`: every appended frame is unresolved (test 6 0/0/18, test 7 0/0/70), and test 7's stills 4 and
  6 become unresolved.
- The model is never written to disk (§10).

**1.9 Swift deviations from the oracle.** These are the only allowed ones:
- **Queue.** A 4-frame FIFO. A dropped frame is a gap for the blind rule (§4).
- **`modelVoxelMax` 60k.** At the cap, new voxels are not added and existing ones still count. The recordings peak at
  39.6k (test 6) and 33.4k (test 7), so parity is unaffected. A host test covers the cap.
- **Orphan voxels.** The orphan voxel model is capped at 20k voxels, the same rule. The oracle has no cap; the
  recordings stay below it.
- **The clearTurn restart state (X4).** See §4 "Reset". The oracle has no such path.
- **Geometry.** Double throughout. Nearest neighbour is exact, with ties broken by the lower point index.

**1.10 Determinism.**
- Frame points are strided in row-major pixel order.
- Models iterate voxels sorted by key (x, y, z); `stride(n, phase)` is as in `common2.stride`.
- There are no random numbers.

**1.11 Points and mask (B5): one path for live and replay** (`common2.extract`).
- **Points:** depth within 0.2–4 m and confidence ≥ `confMin` (1), inside the phone mask. They are clipped to the lock
  box's cylinder:
  - horizontal radius below half the footprint diagonal + 0.2 m;
  - height from floor + 0.02 m to top + 0.15 m.
- This is not `productCaptureInstancePoints`/`productCapturePoints`, which keep confidence ≥ 2
  (`ProductCaptureMath.swift:15, 378`) and do no clip.
- **Mask:** the raw 512² labels. Depth pixel (u, v) takes row ⌊(v+0.5)·512/h⌋ and column ⌊(u+0.5)·512/w⌋. The gate
  and the 3×3 near-depth filter are as in the `common2` header.

**1.12 The frozen anchor.** For each segment, the anchor is the lock box at D's segment start. Parity holds because the
recordings have one lock box per segment. The reviewer checked this on test 6 and test 7.

## 2. Constants (`ProductCaptureTurnDetectLimits` = `d2.P2` at 153b27983)

`tau` 0.05 m · `confMin` 1 · `nCheck` 300 · `vHigh` 0.25 · `vLow` 0.10 · `nTrigger` 2 · `settle` 3 · `seeds` 12 ·
`icpIters` 20 · `icpDmax` 0.05 m · `srcMax` 1500 · `modelMax` 6000 · `checkMax` 4000 · `ovDist` 0.02 m · `accViol` 0.15 ·
`margin` 0.10 · `rivalSeparation` 30° · `minPoints` 300 · `minModel` 50 · `blindMax` 1.0 s · `orphanPoints` 500 ·
`orphanFrames` 12 · `retryFirst` 4 · `retryMax` 32 · `rejoin` on · `rejoinRival` on · `rejoinUnresolved` off ·
`maskDilate` 2 · `voxel` 0.01 m · `modelVoxelMax` 60k · `orphanVoxelMax` 20k.

There is no `stillMatch`. The oracle has none, so it is dropped.

**Results and margin** (oracle v3, `sweep_v3.txt`; frames counted right/wrong/unresolved):
- **test 6:**
  - side frames 199/0/31, and the same after late labels;
  - turns −88° (error 3°) and −97° (error 7°), the second 35.6 s late;
  - 0 false turns;
  - transitions confirmed: 3 of 24.
- **test 7:**
  - side frames 171/0/6;
  - appended 28/0/42, which late labels raise to 55/0/15;
  - 0 false turns.
- **What v3 costs against v2.** No rejoin into an unresolved group drops test 6's late labels from 230/0/0 to 199/0/31,
  and still 4 (back) stays unresolved. The rival test on rejoin changes nothing on these recordings. This is the
  intended direction: unresolved, not wrong.
- **Sweep.** 23 runs (frozen, 2 stride phases, 19 variants, rejoin off): **0 wrong frames and 0 wrong stills in every
  run.**
  - `confMin` 2 no longer gives a false turn.
  - `settle` 5 never re-acquires: safe but useless.
  - Without the mask gate, test 7's appended frames are all unresolved.
- **Margins.** The largest static see-through share is 0.217 (test 6) and 0.195 (test 7), against the 0.25 trigger.
  - `vHigh` 0.35 confirms test 6's frames 229–232 with the side from before the turn, which is the confident-wrong
    direction. The trigger is not loosened before the §8 recordings.
- **Determinism.** Two runs give the same log digest, and `vectors.py check` passes.

All values are D6 assumptions, tuned in-sample on 2 recordings, until the §8 recordings have been replayed. The flag
stays off until then.

## 3. Stamps: productYaw, productShift, turnPivot, unresolved

- **The anchor (S2).** For each segment, D's anchor is the lock box at D's segment start: centre, floorY, yaw and size.
  It is frozen. A later re-lock (`lockIfConfirmed`, `ProductDepthCapture.swift:1300–1311`) does not move it; it resets D
  through `clearTurn` (§4).
- **What is stamped (S3).** With D's `(a, t)` about the anchor centre:
  - `productYaw = −psi` (radians), where `psi = wrap(lockYaw + a)`. This is absolute in the anchor frame, not relative
    to the first still. The server composes the frames relative to each other (`fusion.ts:784–789`).
  - `productShift = t` [x, z];
  - `turnPivot` = the anchor centre [x, z]. The clip also uses it (`fusion.ts:746–750`).
  - `turnEpoch` stays the native epoch (`turnEpochs.stamp`, line 1163).
- **The sign and shift** are unit-tested against `productCaptureTurnRotate` and by a vitest in `packages/photo-model`:
  - a synthetic two-epoch manifest stamped this way fuses within tolerance;
  - a second case with a shift.
- **A still's stamp (B1): `d2.stamp`, transcribed.** It is evaluated on D's per-frame log. Each frame carries `t`,
  `mode`, `group`, `clean` and `psi`. `psi` is set only on a STABLE frame that is clean.
  1. Take the last D frame with `t ≤ stillT`. If there is none, or it is not clean, or it has no group, the still is
     **unresolved**.
  2. Its group `g` and its `psi` (possibly none) are the provisional stamp.
  3. Walk the following frames in order:
     - a frame of another group (group ≥ 0) makes the still **unresolved**;
     - a CHANGED frame makes the still **unresolved**;
     - a clean frame of group `g` adds 1 to the run; any other frame resets the run to 0.
  4. When the run reaches `nTrigger`, the still is **confirmed** with group `g`:
     - with a `psi` from step 2, the still is stamped with it;
     - without one (group `g` was UNRESOLVED), the still takes `psiGroup[g]` if group `g` resolves later (the **late
       label**). Only that group's resolution can label it, never another group's.
  5. Never confirmed means unresolved, with no late label.
- **When it is decided (S3).** The provisional step waits for D's first output with `frameT > stillT`. That way the
  frame at or before the still is known even if it was still in flight at `stillArrived`.
- **No retro label for the pre-trigger frame.** The spike's `psi_retro` (`detect.py:137`) gave it the old yaw. The
  oracle has no such step, and neither does Swift.
- **Manifest (S7).**
  - `turnGroup`, `provisional` and `turnable` are draft-only. Their own strip removes them in the manifest writer for
    every mode, not only `productCaptureWalkFrame` (`ProductDepthCaptureStore.swift:395–399`).
  - A still that is unresolved, or still unconfirmed when the manifest is written, is written with
    `turnUnresolved: true` and **no** `productYaw`/`productShift`/`turnPivot`. Otherwise `capture.ts:246` rejects the
    frame.
  - Per mode with the flag on:
    - `both` and `turn` write D's stamps;
    - `walk` keeps today's behaviour: D does not run, and all turn fields are stripped. The server needs `both` for
      `mayBeUnresolved` (`skeleton.ts:488`).
  - **No lock, no D.** Stills before the lock, and every still of a capture that never locks, keep today's stamps
    (tracker epoch only) and get no `turnUnresolved`. Otherwise `skeleton.ts:488` would route them to
    `fuseUnresolvedFrames`. A no-template capture (36a4242f5) still locks through `sizeConfirmed`
    (`ProductDepthCapture.swift:1300–1311`), so D runs once the size is confirmed.

## 4. Native wiring (Part 2)

- **Pure core (Part 1).** `ProductCaptureTurnDetect.swift` holds `ProductCaptureTurnDetector` (the state machine, model,
  extractor, free-space test and yaw ICP, with no camera or UI), plus `ProductCaptureTurnDetectFrame`.
  - It is added to `run-host-tests.sh` under `productcapture` and `productreplay`, and to an `-O` cost test like
    `productcaptureopt` (S10).
- **Queue (S10).**
  - A serial `detectQueue` at `.utility` QoS, like `visionQueue` (`ProductDepthCapture.swift:489`).
  - A FIFO of 4 frames. On overflow the oldest frame is dropped, which counts as a gap (§1), and `turnDetectDrop` is
    recorded.
- **Input (S2).** Every Vision pass after the lock gives D one frame, built in `startVision`'s Vision block
  (`ProductDepthCapture.swift:1748`). That includes the passes that return no target or label 0 (lines 1771–1780).
  - Such a pass gives an **unchecked** frame with no mask. This is the oracle's `has_mask == false` path: it feeds the
    blind rule, breaks confirmation runs and empties the settle buffer.
  - The instance mask is built for D even when the recorder is off. Today it is built only when `record != nil`
    (line 1782).
  - Before the frame is queued, the mask is sampled onto the depth grid (the §1.11 rule), about 49 KB instead of 262 KB.
  - A frame carries:
    - copies of depth and confidence;
    - the depth-grid mask;
    - the depth intrinsics and transform;
    - `frameT`, the segment and `turnGeneration`;
    - the anchor.
  - **Cadence.** The frame counts (`nTrigger`, `settle`, confirmation) were tuned at the recordings' cadence: Vision
    every 0.5 s (`visionInterval`, line 60), a median dt of 0.517 s. The cadence is pinned at 0.5 s with the flag on,
    and measured on the iPhone 12 Pro (§7).
- **Output (S1).** It has its own main-queue hop, `detectFinished(output, frameT, generation)`, which drops an output
  whose generation is stale (as `visionFinished`, line 1855, does). Then it:
  - puts `productTurn {state, psi, group, frameT}` into the signals next to `turn` (line 1698);
  - turns `usedBox` (line 1279) by D's yaw and shift when it reports a yaw;
  - advances the stamp state of pending stills (§3);
  - records `turnDetect` events, with the per-frame fields of §6: trigger, settled (with its hypotheses),
    resolved_late, rejoined, rejoin_refused, segment start and blind gap.
- **Reset (S1, X4).** `clearTurn` (`ProductDepthCapture.swift:1292–1299`) also resets D. This happens on a new tap,
  "Doğru", "Yeniden ölç", a re-lock, a mode change or a retry. After it, D's restart state is:
  - **STABLE at `a = −lockYaw`**, only if D is still in group 0 with psi 0 and has never been UNRESOLVED or CHANGED. In
    that case nothing has turned yet, so the new lock's front is the product's front.
  - **Otherwise CHANGED,** with a new group and no held pose:
    - the model is kept if the ARKit world is unchanged (same segment);
    - the model is dropped if the world changed.

    A re-lock can keep the prior's front (`ProductDepthCapture.swift:1300–1311`), so restarting STABLE after a
    resolved turn would credit the wrong sides.
  - Pending provisional stills become **unresolved**.
  - A host test covers both branches.
- **The tracker with the flag on.** It gets no input (`input.turn` nil, line 1759; the still's `tracker.still`, line
  346, is skipped). `turn.apply` and `turnAlignment` (lines 1861–1862) do not run.
- **Stills in flight (S4).**
  - At `stillArrived` (line 1148), the still's time is noted. Its stamp is decided by §3 (S3).
  - The record joins `frames` only in `stillWritten` (lines 1184, 1212–1213). Any confirmation, unresolution or late
    label that arrived in between is applied on that append.
  - `setFrameTurn(index, …)` (new, beside `setFrameLabel`, line 972) rewrites a stored draft frame and calls
    `persistDraft`. It sends `turnRelabel {group, psi | unresolved, stills}` to JS.
  - Nothing is rewritten after the manifest.
- **Server.** No code change. The vitest of §3 is added.

## 5. JS (Part 3)

- **Poses (S5).** A still is posed from **its own stamp**, returned in the still's completion: `productYaw`,
  `productShift`, `turnUnresolved`, `group`. The latest `productTurn` signal is not used for it.
  - `stillBox`/`liveAzimuthKnown` (`guidedController.ts:987, 1040`) use D's state for the live pose.
  - Without a yaw, the azimuth is unknown: the still counts for top and bottom only, and the AI may label front/back
    (never left/right).
- **Late relabels (S5).** `turnRelabel` re-poses and relabels the named stills (`writeLabel`, line 1007), then calls
  `countShots`. A request dropped (P1.4) on a still that a relabel now credits is taken back: `setDropped` is resent
  without it.
- **No interruption.** The question is not shown. Guidance keeps today's lines.
- **Fixed vs turnable.** No trigger means no turn seen. The first resolved turn records `turnable: true`, in the recorder and the
  draft only, never in the manifest (§3). The wording does not change (§9).
- **The flag (S8).** The start option `turnDetect: true` is sent only with `EXPO_PUBLIC_PRODUCT_TURN_DETECT=1` and the
  test stack. When off, the key is **absent**, not false (the pattern of `diagnosticsOption`/`recordOption`,
  `guidedCapture.ts:145–155`).
- **Flag off is today's behaviour at HEAD:** the tracker, plus b6a9b73e8's walk-mode rules. Flow-modes Part 1 is not at
  HEAD; it is spec only. A jest test asserts strict snapshot equality of the controller's outputs, flag off versus HEAD,
  on the existing replay fixtures.

## 6. Tests

- **Oracle v3 (Linux).** Deterministic, with one extractor and mask path. Its per-frame log and events are the parity
  reference:
  - **per frame** (`d2.run` log): `t`, `mode`, `group`, `checked`, `n_checked`, `viol`, `bad`, `clean`, `psi`;
  - **per registration:** the `settled` events carry every hypothesis (`a`, `score`, `viol`, `seed`), and the
    `rejoined` and `rejoin_refused` events say why;
  - **unit vectors:** `vectors.json` holds RNG-free vectors for `consistency`, `icp_yaw`, `stride`, `mask_on_depth` and
    `rot_xz`.

  Part 1 adds a `dump` mode that writes the log of a synthetic fixture and of each recording as JSON.
- **Committed fixtures** (synthetic only, under 1 MB):
  - a box-and-legs product walked statically, then turned 90°;
  - a near-symmetric box turned 180° in view;
  - **the same box turned 180° while hidden for more than 1 s (X1).** It must end unresolved, never rejoined;
  - a `clearTurn` in group 0, and one after a resolved turn (X4).
- **Parity (B4, S5).**
  - Swift and the oracle run in lockstep, frame by frame, comparing `checked`, `bad`, `mode`, `group`, `clean` and
    `psi`.
  - At the first frame where a deciding value lies within 0.02 of its threshold and the two disagree, lockstep stops
    and the frame is listed.
  - The rest of that recording is judged on outcomes only:
    - 0 confidently wrong stills or frames;
    - the turns found, with yaws within 1°;
    - the unresolved counts within ±5 % of the oracle's.
  - Before that point, any disagreement fails.
- **Swift host tests (Mac):**
  - the extractor's clip and confidence;
  - the hysteresis;
  - the blind gap → `CHANGED`;
  - a later session → `CHANGED`, with the group past the draft's highest, and the model kept or lost (§1.8);
  - each `stamp` branch of §3: no frame, a frame that is not clean, another group, CHANGED, a broken run, confirmed,
    the late label, never confirmed;
  - the rejoin: refused by the rival test, refused for an unresolved group, and accepted;
  - the `modelVoxelMax` and `orphanVoxelMax` caps;
  - the stamps (yaw, shift, pivot);
  - `setFrameTurn` and its strip;
  - the stale generation dropped;
  - `clearTurn` restarts STABLE only in an untouched group 0; otherwise CHANGED, and pending stills become unresolved.
- **Recorded replay (Mac, by path)**, `KEYIF_TURN_DETECT_REPLAY=<folder>` through `productreplay`:
  - test 6: both turns, with the oracle v3 errors of 3° and 7° reproduced within 1°;
  - test 7: no false turn;
  - no confidently wrong still, mid-turn stills included.
  - Fixtures: raw 176/152 MB, caches 15/13.5 MB, about 10 MB trimmed. All stay by path.
- **jest:** `productTurn` parsing; a still posed from its own stamp; `turnRelabel` with `setDropped` reconciled; flag off
  equals HEAD.

## 7. Performance (S6, S10)

- **Oracle v3 timing,** on one Ryzen core: per frame, median 26/18 ms, p95 41/29 ms and max 222/246 ms (test 6/test 7).
  A registration takes 0.3–0.4 s.
- **Memory (S6), worst case at the caps,** with Float32 depth:

  | Item | Size |
  | --- | --- |
  | FIFO: 4 × (depth 196 KB + confidence 49 KB + depth-grid mask 49 KB) | 1.18 MB |
  | Model at `modelVoxelMax`: 60k × 32 B | 1.92 MB |
  | Settle buffer: 3 × (near depth 196 KB + gate 49 KB) | 0.74 MB |
  | Orphans: 20k voxels × 32 B + 12 × 500 points × 24 B | 0.78 MB |
  | **Total** | **≈ 4.6 MB** |

  - The budget is **≤ 6 MB**.
  - The recordings peak lower: the model reaches 39.6k and 33.4k voxels, about 3 MB native. The oracle's 4.9 MB counts
    float64.
- **Budget:** per frame p95 ≤ 40 ms; registration p95 ≤ 0.8 s; FIFO drops ≤ 1 %; no change in ARKit frame delivery (the
  recorder's `droppedFrames`, the signal interval) or in the Vision pass time.
- **Measured** on an iPhone 12 Pro, the oldest LiDAR iPhone available (owner, 2026-12-07), and on his current iPhone 17 Pro. The diagnostics give
  per-frame and registration times, the queue depth, `ProcessInfo.thermalState`, and the Vision time with D on vs off.
  The `-O` host cost test sets a regression bound.

## 8. Device recordings and acceptance

The owner makes these with the flag on and the recorder on, 2–3 min each:

1. Hand turns of 30–45°, 90° and 180° with the camera standing, at least 3 per product.
2. A turn made while stepping, in a narrow space.
3. A slow 360° walk plus top views, static, in clutter.
4. A product pushed without turning, and one touched without turning.
5. A near-symmetric product.
6. A thin, black or glossy product, including a case where the mask bleeds.
7. A product under 40 cm.
8. A resume that shows a seen side, and one that shows an unseen side.

**Acceptance, per category:**
- 0 confidently wrong stills, mid-turn included;
- 0 false turns;
- the unresolved rate reported.

Categories 5–7 are expected to be unresolved, and must never be wrong. Turning the flag on is the owner's decision after
that.

## 9. Wording

None. The vendor sees today's lines. Tap-free turn asks are a later reading (flow-modes §11).

## 10. Parts

1. **The pure core:**
   - `ProductCaptureTurnDetector`: the state machine of §1, the extractor and the registration;
   - the stamp state machine of §3 (`ProductCaptureTurnStamp`);
   - the oracle `dump`, the fixtures, the host tests and the recorded replay with lockstep parity.

   No app wiring. **Accepted when** parity holds and there are 0 confidently wrong stills or frames on the fixtures and
   on test 6 and test 7.
2. **Native wiring behind the flag** (§4), and the server vitest.

   **Accepted when:**
   - with the flag absent, the native output (the manifest through `productreplay`, and the signals) is
     byte-identical to HEAD;
   - with the flag on, the replay gives Part 1's results;
   - the device timing and memory of §7 are measured on the iPhone 12 Pro.
3. **JS** (§5). **Accepted when** the controller's outputs with the flag off are equal to HEAD, and the jest tests of
   §6 pass.

Each part is reviewed on its own.

**Out of scope:**
- writing the model to disk (in memory across sessions only, §1.8);
- rewriting after the manifest;
- the question as a last resort;
- AI front/back settling a 180° tie;
- merging D with server pass A;
- upload (WP6).

## 11. Open questions for the owner

a. Make the eight §8 recordings on his own products (kept on ai-server, never committed)?
b. A test build with the flag on, only for those recordings?
c. Which is the oldest LiDAR iPhone available for the performance check? **Answered 2026-12-07: an iPhone 12 Pro.**
d. Later: tap-free turn asks for a product D marks turnable (a wording change for his reading).
e. **Timing.** Earlier decisions say "only flow bugs before Gate A" and put flow-modes Parts 1–3 after Gate A. Detector D
   is flow-modes Part 1. May Part 1 (the pure core, with no app wiring) be coded before Gate A, or does it wait?
   **Answered 2026-12-07: once the review approves, Part 1 is coded before Gate A.** Parts 2 and 3 are not covered by
   this answer.
f. **v3's trade.** v3 never rejoins an unresolved group. That leaves test 6's still 4 (back) and 31 frames unresolved,
   which v2 labelled right. A turn hidden for more than 1 s can no longer merge two orientations. The safe side is
   chosen, per rule 19; this is for his information.
