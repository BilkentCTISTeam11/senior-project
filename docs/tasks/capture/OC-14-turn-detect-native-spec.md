# OC-14 turn detection on the phone: detector D in Swift (spec, draft)

Date 2026-12-07. Status: draft, revision 3. Revision 2 followed the architect review of 620b54f22 (5 blockers, 10
should-fix). Revision 3 fills in the oracle v2 numbers and aligns the stamps with oracle v2.

Sources:
- `OC-14-turn-detect-spike.md` (84ff703a3), with its scripts in `spikes/oc14-turn/` on `spike/oc-14-wp0` (9fc01f350;
  worktree `/home/ulas/work/object-capture-oc14`) and its outputs in `~/work/oc14-turn-spike/out/`.
- `OC-14-flow-modes-spec.md` §10–§11. The owner wants no taps; the approved question is a last resort only.
- Flow fix b6a9b73e8: `frontSource`, `priorBox` and the relocalisation gate.

Code lines are cited at 76f41ecd8. Detector D is the turn detector of the flow-modes spec's Part 1.

The reference oracle is **oracle v2** (`OC-14-turn-detect-spike.md` "Oracle v2"; scripts in `spikes/oc14-turn/` at
66f94a25c, `vectors.json` included). It has:
- deterministic subsampling;
- one point and mask path;
- provisional stamps;
- the blind-frame rule;
- resume → unresolved.

The numbers below are its frozen-parameter results.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Every claim needs evidence. Talk to the owner in Turkish.
- **Rule 19 / 40b:** a side counts only when the phone knows it. Otherwise it is unresolved, then resolved on the server
  or filled.
- **Rule 22:** no new or changed vendor wording (§9).
- **No paid calls.** The recordings are the owner's own, read by path and never committed.

## 1. Detector D, as oracle v2 defines it

- **States per ARKit segment:**
  - `STABLE`: yaw `a` and shift `t` known;
  - `CHANGED`: a trigger or a new segment, collecting settled frames;
  - `UNRESOLVED`: registration not decisive; collecting an orphan model and retrying.
- **A checked frame** has at least `minPoints` masked points and at least `nCheck` model points checked.
- **Trigger, as hysteresis** (the spike's `bad`, `detect.py:88–89`):
  - A checked frame with see-through above `vHigh` adds 1 to `bad`.
  - Only a frame below `vLow` resets `bad` to 0. A frame between the two leaves it as it is.
  - `bad ≥ nTrigger` fires the trigger.
  - In `UNRESOLVED`, any frame that does not violate resets `bad` (`detect.py:100–102`). That asymmetry is kept.
- **See-through.** A model point is seen through when the 3×3-minimum observed depth lies more than `tau` behind it, and
  the dilated phone mask does not cover that pixel.
- **Settle:** `settle` consecutive frames that agree with each other.
- **Register:**
  - The target is the model's points seen in at least 2 frames (`pts(2)`, as in the spike).
  - An empty target means unresolved.
  - Search: `seeds` yaw seeds, 4-DoF trimmed ICP (`icpIters`, `icpDmax`).
  - Score: overlap within `ovDist`, minus the see-through share over the settled frames.
  - Accept when see-through ≤ `accViol` and (there is no rival at least 30° away, or the best beats it by `margin`). A
    missing rival accepts, as in the spike.
  - The `UNRESOLVED` retry runs every `retryEvery` orphan frames, on the last `settle` orphans.
- **Yaw only when known (B1, B2).**
  - D reports a yaw only in `STABLE` with `bad == 0` (`detect.py:134`).
  - It also needs a clean checked frame no older than `blindMax`, 1.0 s (oracle v2).
  - A gap longer than `blindMax` (blind frames, FIFO drops, an interruption) forces `CHANGED`. A blind frame never
    counts as `STABLE` (it is the spike's l. 78 path).
  - **Rejoin.** On re-acquiring after a blind gap, D first tests the held pose `(a, t)`. If every settled frame is clean
    against it, D rejoins the old group with no registration. Otherwise it registers as after a trigger. This is oracle
    v2's rule, and it is what caught test 6's first turn at its end frame.
- **Resume (B3).**
  - Only the capture's first session may start `STABLE` at `a = −lockYaw` with an empty model (`detect.py:74–75`).
  - Every later session (resume, append, retry) starts `UNRESOLVED` and resolves only by registration against a model
    built in that session. The model is not persisted (§10).
  - Group ids start past the draft's highest `turnGroup`, as `productCaptureNextTurnEpoch` does for epochs
    (`ProductCaptureTurn.swift:603–609`).
- **Determinism (B4).**
  - Subsampling is a fixed stride over points sorted by voxel key, with no RNG.
  - Voxel iteration order is sorted by key, both in Python and in Swift (never dictionary order).
- **Points and mask (B5): one path for live and replay.**
  - Points: depth within 0.2–4 m, confidence ≥ `confMin` (1), inside the phone mask, and clipped to the lock box's
    cylinder: horizontal radius < half the box's footprint diagonal + 0.2 m, height from floor + 0.02 m to top + 0.15 m.
  - This is **not** `productCaptureInstancePoints`/`productCapturePoints`, which keep confidence ≥ 2
    (`ProductCaptureMath.swift:15, 378`) and do no clip. D gets its own extractor, shared with the replay.
  - Mask: the instance mask is rendered at 512 px, as `productCaptureMask` writes it for the recorder (`recordedMask`,
    `ProductDepthCapture.swift:1776`), then sampled at depth-pixel centres. The replay reads the recorded 512 px mask
    with the same sampling.

## 2. Constants (`ProductCaptureTurnDetectLimits`; spike `P0`, `detect.py:13–15`)

`tau` 0.05 m · `confMin` 1 · `nCheck` 300 · `vHigh` 0.25 · `vLow` 0.10 · `nTrigger` 2 · `settle` 3 · `seeds` 12 ·
`icpIters` 20 · `icpDmax` 0.05 m · `srcMax` 1500 · `modelMax` 6000 · `checkMax` 4000 · `ovDist` 0.02 m · `accViol` 0.15 ·
`margin` 0.10 · `rivalSeparation` 30° · `retryEvery` 4 · `minPoints` 300 · `maskDilate` 2 · `voxel` 0.01 m ·
`blindMax` 1.0 s · `orphanMax` 12 frames of 500 centred points, retries backing off ×2 · `modelVoxelMax` 60k ·
`stillMatch` 0.6 s.

**Margin warning.** These values are tuned in-sample on 2 recordings (oracle v2, frozen parameters).
- The largest static see-through share is 0.217 (test 6) and 0.195 (test 7), against the 0.25 trigger.
- Across 22 robustness runs (stride phases and 19 variants) there were 0 wrong frames and 0 wrong stills.
- Only `confMin` 2 gave a false turn (test 7).
- `vHigh` 0.35 confirms frames 229–232 of test 6 with the side from before the turn. That is the confident-wrong
  direction, so the trigger is not loosened before the §8 recordings.
- `settle` 5 never re-acquires after turn 1. That is safe but useless.

All values are D6 assumptions until the §8 recordings have been replayed. The flag stays off until then.

## 3. Stamps: productYaw, productShift, turnPivot, unresolved

- **The anchor (S2).** For each segment, D's anchor is the lock box at D's segment start: centre, floorY, yaw and size.
  It is frozen. A later re-lock (`lockIfConfirmed`, `ProductDepthCapture.swift:1292–1300`) does not move it; it resets D
  through `clearTurn` (§4).
- **What is stamped (S3).** With D's `(a, t)` about the anchor centre:
  - `productYaw = −psi` (radians), where `psi = wrap(lockYaw + a)`. This is absolute in the anchor frame, not relative
    to the first still. The server composes the frames relative to each other (`fusion.ts:784–789`).
  - `productShift = t` [x, z];
  - `turnPivot` = the anchor centre [x, z]. The clip also uses it (`fusion.ts:746–750`).
  - `turnEpoch` stays the native epoch (`turnEpochs.stamp`, line 1156).
- **The sign and shift** are unit-tested against `productCaptureTurnRotate` and by a vitest in `packages/photo-model`:
  - a synthetic two-epoch manifest stamped this way fuses within tolerance;
  - a second case with a shift.
- **Provisional stamps (B1).**
  - A still gets a **provisional** stamp from the last D frame at or before its time, within `stillMatch`, only if
    that frame reports a yaw. A later frame is never used, as in oracle v2.
  - It is **confirmed** once `nTrigger` clean D frames (checked, below `vLow`) with `frameT` later than the still's time
    have arrived and no trigger fired.
  - If a trigger fires or the group changes first, the still may be mid-turn or pre-trigger. It becomes
    `turnUnresolved: true`, via `setFrameTurn`, and is not moved into the new group. This is oracle v2's rule.
    In test 6 it kept every mid-turn frame unresolved. The server resolves such a still, or it is filled.
  - Without a provisional stamp, the still is `turnUnresolved: true` with its group.
  - The spike's `psi_retro` (`detect.py:137`) gave the pre-trigger bad frame the old epoch's yaw. Oracle v2 removes
    this, and so does the Swift detector.
- **Manifest strip (S7).**
  - `turnGroup` and the provisional flag are draft-only. They are stripped in the manifest writer for every mode, by
    their own strip, not only `productCaptureWalkFrame` (`ProductDepthCaptureStore.swift:368–373`).
  - Per mode with the flag on:
    - `both` and `turn` write D's stamps;
    - `walk` keeps today's behaviour: D does not run and all turn fields are stripped. The server needs `both` for
      `mayBeUnresolved` (`skeleton.ts:488`).
  - A provisional stamp still unconfirmed when the manifest is written is written as `turnUnresolved`.

## 4. Native wiring (Part 2)

- **Pure core (Part 1).** `ProductCaptureTurnDetect.swift` holds `ProductCaptureTurnDetector` (the state machine, model,
  extractor, free-space test and yaw ICP, with no camera or UI), plus `ProductCaptureTurnDetectFrame`.
  - It is added to `run-host-tests.sh` under `productcapture` and `productreplay`, and to an `-O` cost test like
    `productcaptureopt` (S10).
- **Queue (S10).**
  - A serial `detectQueue` at `.utility` QoS, like `visionQueue` (`ProductDepthCapture.swift:489`).
  - A FIFO of 4 frames. On overflow the oldest frame is dropped, which counts as a gap (§1), and `turnDetectDrop` is
    recorded.
- **Input.** Built in `startVision`'s Vision block (`ProductDepthCapture.swift:1741`, instance at line 1776) once the box
  is locked. It carries:
  - copies of depth and confidence;
  - the 512 px mask;
  - the depth intrinsics and transform;
  - `frameT`, the segment and `turnGeneration`;
  - the anchor.
- **Output (S1).** Its own main-queue hop: `detectFinished(output, frameT, generation)`. It drops an output whose
  generation is stale (as `visionFinished`, line 1848, does). Then it:
  - puts `productTurn {state, psi, group, frameT}` into the signals next to `turn` (line 1691);
  - turns `usedBox` (line 1273) by D's yaw and shift when it reports a yaw;
  - confirms or moves provisional stills (§3);
  - records `turnDetect` events: trigger, settled (ok, a, ov, viol, rival), resolved_late, segment start, blind gap.
- **Reset (S1).** `clearTurn` (`ProductDepthCapture.swift:1284–1289`) also resets D: a new tap, "Doğru", "Yeniden ölç", a
  re-lock, a mode change, a retry. A new anchor and a new group follow.
- **The tracker with the flag on.** It gets no input (`input.turn` nil, line 1752; the still's `tracker.still`, line
  346, is skipped). `turn.apply` and `turnAlignment` (lines 1854–1855) do not run.
- **Stills in flight (S4).**
  - At `stillArrived` (line 1141), the still's time, group and provisional stamp are noted.
  - The record joins `frames` only in `stillWritten` (lines 1177, 1205–1206). Any resolution or move that arrived in
    between is applied on that append.
  - `setFrameTurn(index, …)` (new, beside `setFrameLabel`, line 972) rewrites a stored draft frame and calls
    `persistDraft`. It sends `turnRelabel {group, psi | unresolved, stills}` to JS.
  - Nothing is rewritten after the manifest.
- **Server.** No code change. The vitest of §3 is added.

## 5. JS (Part 3)

- **Poses (S5).** A still is posed from **its own stamp**, returned in the still's completion: `productYaw`,
  `productShift`, `turnUnresolved`, `group`. The latest `productTurn` signal is not used for it.
  - `stillBox`/`liveAzimuthKnown` (`guidedController.ts:976, 1029`) use D's state for the live pose.
  - Without a yaw, the azimuth is unknown: the still counts for top and bottom only, and the AI may label front/back
    (never left/right).
- **Late relabels (S5).** `turnRelabel` re-poses and relabels the named stills (`writeLabel`, line 996), then calls
  `countShots`. A request dropped (P1.4) on a still that a relabel now credits is taken back: `setDropped` is resent
  without it.
- **No interruption.** The question is not shown. Guidance keeps today's lines.
- **Fixed vs turnable.** No trigger means no turn seen. The first resolved turn records `turnable: true` (recorder and
  draft). The wording does not change (§9).
- **The flag (S8).** The start option `turnDetect: true` is sent only with `EXPO_PUBLIC_PRODUCT_TURN_DETECT=1` and the
  test stack. When off, the key is **absent**, not false (the pattern of `diagnosticsOption`/`recordOption`,
  `guidedCapture.ts:143–153`).
- **Flag off is today's behaviour at HEAD:** the tracker, plus b6a9b73e8's walk-mode rules. Flow-modes Part 1 is not at
  HEAD; it is spec only. A jest test asserts strict snapshot equality of the controller's outputs, flag off versus HEAD,
  on the existing replay fixtures.

## 6. Tests

- **Oracle v2 (Linux):** deterministic, with one extractor and mask path. It exports **shared vectors** (JSON):
  - per frame: points checked, see-through share, `bad`, state, yaw;
  - per registration: the hypotheses;
  - RNG-free unit vectors for `consistency` and `icp_yaw` on synthetic clouds.
- **Committed fixtures** (synthetic only, under 1 MB): a box-and-legs product walked statically, turned 90°, and a
  near-symmetric box turned 180°.
- **Parity (B4).** Swift and Python decisions (trigger, settle, accept, state) are compared only where the deciding value
  lies at least 0.02 from its threshold. Closer frames are listed, not failed. Yaws agree within 1°.
- **Swift host tests (Mac):**
  - the extractor's clip and confidence;
  - the hysteresis;
  - the blind gap → `CHANGED`;
  - resume → `UNRESOLVED`, with the group past the draft's highest;
  - provisional → confirmed, or unresolved when the group changes first;
  - the stamps (yaw, shift, pivot);
  - `setFrameTurn` and its strip;
  - the stale generation dropped;
  - `clearTurn` resets D.
- **Recorded replay (Mac, by path)**, `KEYIF_TURN_DETECT_REPLAY=<folder>` through `productreplay`:
  - test 6: both turns, with the oracle v2 errors of 3° and 7° reproduced within 1°;
  - test 7: no false turn;
  - no confidently wrong still, mid-turn stills included.
  - Fixtures: raw 176/152 MB, caches 15/13.5 MB, about 10 MB trimmed. All stay by path.
- **jest:** `productTurn` parsing; a still posed from its own stamp; `turnRelabel` with `setDropped` reconciled; flag off
  equals HEAD.

## 7. Performance (S6, S10)

- **Spike:** 16–23 ms per frame and 0.3–0.4 s per registration, on one Ryzen core.
- **Memory (S6).** Orphan buffers are bounded: at most `orphanMax`, 12 frames of 500 points (the last `settle` are used
  for each retry), not the whole history. The spike's unbounded `buf_o` is about 300 KB per frame, about 14 MB for a 24 s turn.
  - The model is capped at 60k voxels.
  - D's total budget is ≤ 4 MB.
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

1. Oracle v2, the pure `ProductCaptureTurnDetector`, and the host and replay tests.
2. Native wiring behind the flag, and the server vitest.
3. JS.

Each part is reviewed on its own.

**Out of scope:**
- persisting the model across sessions;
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
