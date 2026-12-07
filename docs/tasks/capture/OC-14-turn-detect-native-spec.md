# OC-14 turn detection on the phone: detector D in Swift (spec, draft)

Date 2026-12-07. Status: draft for the architect review.

Sources:
- `OC-14-turn-detect-spike.md` (84ff703a3). Its scripts are `spikes/oc14-turn/` on branch `spike/oc-14-wp0`
  (9fc01f350; the worktree is `/home/ulas/work/object-capture-oc14`). Its outputs are in `~/work/oc14-turn-spike/out/`.
- `OC-14-flow-modes-spec.md` §10–§11. The owner rules out taps: the app infers turns and fixed vs turnable. The approved
  question is a last resort only.
- The flow fix b6a9b73e8: `frontSource`, `priorBox` and the relocalisation gate.

Code lines are cited at 88ae148fc (the tree is clean). This detector becomes **Part 1's detector** in the flow-modes
spec.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Every claim needs evidence. Talk to the owner in Turkish.
- **Rule 19 / 40b:** a side counts only when the phone knows it. An unknown side is stamped unresolved and resolved on
  the server, or filled.
- **Rule 22:** no new or changed vendor wording in this change (§9).
- **No paid calls.** The recordings are the owner's own; they are read by path and never committed.

## 1. What D is (the spike's frozen detector)

A product model, held in the product frame, is checked against every depth frame. A turn is a sustained "see-through" of
the model, and its amount comes from a multi-hypothesis registration that may answer "unresolved".

- **States per ARKit segment:**
  - `STABLE` (the yaw `psi` is known);
  - `CHANGED` (a trigger, or a new segment, collecting settled frames);
  - `UNRESOLVED` (registration not decisive; it keeps collecting into an orphan model and retries).
- **Trigger.**
  - The model points (product frame → world with the current yaw and shift) are projected into the depth frame.
  - A point is *seen through* when the 3×3-minimum observed depth lies more than `tau` behind it **and** the dilated
    phone mask does not cover the pixel.
  - The see-through share is above `vHigh` on `nTrigger` consecutive frames, with at least `nCheck` points checked.
- **Settle:** `settle` consecutive frames whose points agree with each other (see-through < `vLow` against their own
  temporary model).
- **Register:**
  - 4-DoF trimmed point-to-point ICP (yaw about the vertical, floor shift) from `seeds` yaw seeds, `icpIters`
    iterations, pairs within `icpDmax`.
  - Score = overlap (share within `ovDist`) minus the see-through share of the model at that hypothesis, over the settled
    frames.
  - Accept when the best's see-through ≤ `accViol` and it beats the best rival at least 30° away by `margin`.
  - Otherwise the epoch is unresolved, and it is retried every `retryEvery` consistent frames.
- **Retroactive:** a group resolved late gives its `psi` to every frame and still of that group. The product was
  verified static in between, because there was no trigger.
- **Model update:** only a `STABLE` frame with see-through < `vLow` adds its masked points.
- **The tracker yaw is never used.** Spike result: the native live yaw was wrong on 124 of 230 test 6 frames, with 8
  false jumps; test 7 still 1 was stamped 59.7°.

## 2. Constants (`ProductCaptureTurnDetectLimits`, the spike's `P0`, `detect.py:13–15`)

`tau` 0.05 m · `confMin` 1 · `nCheck` 300 · `vHigh` 0.25 · `vLow` 0.10 · `nTrigger` 2 · `settle` 3 · `seeds` 12 ·
`icpIters` 20 · `icpDmax` 0.05 m · `srcMax` 1500 · `modelMax` 6000 · `checkMax` 4000 · `ovDist` 0.02 m · `accViol` 0.15 ·
`margin` 0.10 · `rivalSeparation` 30° · `retryEvery` 4 · `minPoints` 300 · `maskDilate` 2 px (depth grid) · `voxel`
0.01 m · model points: voxels seen in ≥ 2 frames (≥ 1 until the model has 3 frames) · near-depth window 3×3.

**Margin warning.** These values are tuned on 2 recordings (in-sample).
- The static see-through reached 0.21 on test 7, against the trigger at 0.25.
- `confMin` 2 and `accViol` 0.25 each gave a false turn.
- Subsample seeds 1 and 2 and `tau` 0.03 fired a trigger on the static test 7 (no false turn, but 4–9 frames
  unresolved).

Every constant stays a named assumption (D6) until the device recordings of §8 re-tune them. The flag stays off until
then.

## 3. Native integration (Swift)

- **New file** `ProductCaptureTurnDetect.swift`:
  - a pure `struct ProductCaptureTurnDetector` (the state machine, model and registration);
  - the voxel model;
  - the free-space test;
  - the yaw ICP. It reuses `productCaptureTurnRotate` (`ProductCaptureTurn.swift`) for the yaw sense; the spike's
    `rot_xz` is the same rotation.
  - No camera and no UI, so it can run on the host.
- **Queue.**
  - It gets its own serial `detectQueue`. Frames are fed in order through a bounded FIFO of 4.
  - On overflow the oldest frame is dropped, the consecutive counters are reset, and a `turnDetectDrop` event is
    recorded.
  - A 0.3–0.4 s registration therefore never blocks `visionQueue`.
- **Per-frame input** (`ProductCaptureTurnDetectFrame`), built in `startVision`'s Vision block
  (`ProductDepthCapture.swift:1741`, where the instance and its points exist, lines 1776–1785) and only with the box
  locked:
  - depth and confidence (`RoomDepthMap`, 256×192, copied);
  - the instance mask resampled to the depth grid (from `instances.labels`/`label`, as `productCaptureMask`);
  - the masked world points (`productCaptureInstancePoints`, line 1784);
  - the depth intrinsics and transform;
  - the frame time;
  - the segment;
  - the lock box: centre, floorY, size and yaw, from `referenceBox` as used by `turnInput` (lines 1278–1281).
  - Cadence: Vision's `visionInterval` 0.5 s (`ProductDepthCapture.swift:60`), which is 2 Hz, as recorded.
- **Output** goes back on the main queue in `visionFinished` (`ProductDepthCapture.swift:1848`) as `detectState`:
  `{ state: stable|changed|unresolved, psi (deg), shift [x, z], group, frameT }`. Then:
  - signals get `productTurn` next to today's `turn` (line 1691): `{ psi, state, group }`. JS reads it in `parseSignals`
    (`guidance.ts:361` area).
  - `usedBox` (line 1273) turns the reference box by D's `psi` instead of `turn.yaw`.
  - `turn.apply(turned)` and the `turnAlignment` record (lines 1854–1855) run only with the flag off. With the flag on,
    the tracker is not fed at all (`input.turn` nil, line 1752). Its CPU goes to D.
  - Events: `turnDetect` (trigger, settled with ok/a/ov/viol/rival, resolved_late, segment start), `turnDetectDrop`, and
    the per-frame see-through share (throttled to 1 Hz) into `record(...)` and the diagnostics file.
- **Stills.**
  - `ProductCaptureStill.write` (`ProductDepthCapture.swift:325–365`) stamps from D, not from `tracker.still`
    (line 346) and `productCaptureTurnRecord` (line 356):
    - with D `stable` for a frame no older than 0.6 s and no trigger since: `productYaw` = the yaw relative to the
      epoch's reference still (the tracker's contract, so the epoch's first still stamps 0);
    - otherwise `turnUnresolved: true`, with `turnEpoch` as today (`turnEpochs.stamp`, line 1156).
  - The sign: the spike's `psi = −productYaw` (`detect.py` `run_NAT`). It is unit-tested against
    `productCaptureTurnRotate` and the server's fusion fixture.
  - D's `group` is kept in the draft frame as `turnGroup` and stripped from the manifest, as the walk keys are
    (`ProductDepthCaptureStore.swift:372`). So there is no schema change.
- **Retroactive relabel.**
  - A new native `setFrameTurn(index, productYaw | unresolved)`, beside `setFrameLabel` (`ProductDepthCapture.swift:972`),
    rewrites the draft frames of a group when it resolves late, then calls `persistDraft`.
  - A `turnRelabel` event `{ group, psi, stills: [index] }` goes to JS.
  - There is no rewrite after the manifest is written: those stills stay unresolved for the server.
- **Segments and resume.**
  - A new segment starts in `CHANGED` (the spike's `segment` source) and registers against the kept model.
  - The model is held in product coordinates in memory, and per session only. A resumed capture starts a new model
    from its first settled frames, anchored by the lock.
  - With b6a9b73e8's `frontSource: "prior"` the lock front is the capture's front, so D's `psi` on a resume is in the
    capture's frame. With `viewer`, D's first registration against an empty model cannot resolve, so the resumed
    session's stills are unresolved until it does.
  - Persisting the model in the draft is out of scope (§10).
- **The server is unchanged.**
  - The manifest keeps `captureMode: "both"`, so `mayBeUnresolved` → `fuseUnresolvedFrames`
    (`packages/photo-model/src/fit/skeleton.ts:488`) remains the fallback for unresolved stills.
  - `realTurn` (`skeleton.ts:332`) sees D's yaws (constant within a group, different across a turn) and fuses a real
    turn.
  - Verify with a synthetic manifest test (vitest, `packages/photo-model`) that a turn stamped this way fuses within
    the existing tolerance.

## 4. JS (Part 2 of the flow-modes spec)

- `parseSignals` reads `productTurn`, and `stillBox`/`liveAzimuthKnown` (`guidedController.ts:976`, `1029`) pose a
  still against the lock turned by D's `psi` when `state` is `stable`. When it is not, the azimuth is unknown, so the
  still counts for top and bottom only, and the AI's `front`/`back` may label it (Fix A: never left/right).
- `walkLike` (line 837) and the `liveTurn` path (line 833) stop using the tracker yaw.
- On `turnRelabel`, the named stills are re-posed with the group's `psi`, and `writeLabel` (line 996) runs. Earlier
  epochs' rules (`earlierEpoch`, the resume `keepLabels` at line 953) are unchanged.
- The vendor is never interrupted for an unresolved state (§10 of the flow-modes spec). The approved question
  ("Ürünün yönü değişti. Ürünün önü ne tarafa bakıyor?") is a later, separate decision. This build does not show it.
- **Fixed vs turnable**, inferred:
  - No trigger in the capture means no turn has been seen: guidance stays as today's `both` line.
  - The first resolved turn marks the product turnable, recorded as `turnable: true` in the recorder and the draft.
  - The guidance may then prefer turn wording, but this build keeps today's lines (rule 22; §11 of the flow-modes spec
    keeps tap-free asks for a later reading).
  - A side never reached is dropped by the two-miss rule and filled (rule 40b).
- `moved` (azimuth around the lock, flow-modes §3.1) stays for the guidance and the diagnostics. It is not turn
  evidence.

## 5. Flag and rollout

- **The flag.** A start option `turnDetect: true`, sent only when `EXPO_PUBLIC_PRODUCT_TURN_DETECT=1` and the test stack
  is on (the pattern of `diagnosticsOption`/`recordOption`, `guidedCapture.ts:143–147`). The default is off.
- **Flag off:** today's tracker, under flow-modes Part 1's rule (no prior → no applied turn; a stood still for a
  different side → unresolved).
- **Flag on:** D is the only turn evidence. The recorder start event carries `turnDetect: true`. The diagnostics carry
  per-frame milliseconds, registration milliseconds, the FIFO depth and drops, and the thermal state.
- **Turning it on** is the owner's decision, after the §8 recordings have been replayed offline (§6) with 0
  confident-wrong stills and 0 false turns.

## 6. Tests

- **Python oracle (Linux, kept):**
  - `spikes/oc14-turn/detect.py` `run_D` with `P0`, on branch `spike/oc-14-wp0`.
  - It exports **shared vectors** as small JSON: per frame, the see-through share, the state and `psi`; per
    registration, the best and rival hypotheses.
  - Synthetic vectors (a rendered box-and-legs product: static walk, a 90° turn, a 180° turn of a near-symmetric box) are
    committed under `apps/mobile/modules/capabilities/tests/fixtures/turn-detect/`, below 1 MB.
  - Vectors from the owner's recordings stay in `~/work/` and are never committed.
- **Swift host tests (Mac)**, `run-host-tests.sh productcapture`, a new `ProductCaptureTurnDetectTests.swift`:
  - the free-space test, the mask gate, the voxel model and `icpYaw` against the synthetic vectors (yaw within 1°);
  - the state machine on the synthetic sequences: no trigger on the static walk; 90° resolved; the symmetric 180° stays
    unresolved, never wrong;
  - the stamp rule: stable → `productYaw` relative to the epoch's reference, otherwise unresolved;
  - `setFrameTurn` round trip in the draft;
  - `turnGroup` stripped from the manifest.
- **Recorded replay (Mac, by path, not committed)**, like `productreplay` (`KEYIF_PRODUCT_REPLAY`):
  - `KEYIF_TURN_DETECT_REPLAY=<recording folder>` feeds the recorder frames (depth, conf, mask, transform, signals box)
    to the Swift detector and compares with the oracle's vectors.
  - Pass: the same trigger frames, `psi` within 2°, the same unresolved frames.
  - Test 6 must find both turns, with errors under 10°. Test 7 must have 0 false turns.
  - Size: the raw recordings are 176 MB (test 6) and 152 MB (test 7), and the spike's caches are 15 MB and 13.5 MB
    (`out/test*.npz`). A trimmed fixture of the 4 key windows (about 100 frames) is about 10 MB. All of these are too big
    for git, so they stay by path.
- **jest (Linux):**
  - `productTurn` parsing;
  - stills posed by `psi`;
  - `turnRelabel` re-poses and relabels;
  - the flag off leaves today's behaviour;
  - the controller replay (`objectCaptureRecordingRun`) on test 6/7 with a recorded or oracle-made `productTurn`
    stream.

## 7. Performance budget (measured on the device)

- **Spike:**
  - 16–23 ms per frame median on one Ryzen core;
  - 0.3–0.4 s per registration;
  - model ≤ 1 MB (12–30k voxels).
- **Budget on the phone:**
  - per frame: p95 ≤ 40 ms;
  - registration: p95 ≤ 0.8 s;
  - D's memory ≤ 4 MB;
  - no change in ARKit frame delivery (the recorder's `droppedFrames` and the signal interval);
  - FIFO drops ≤ 1 %.
- **Measured** from the diagnostics on the owner's §8 recordings (p50/p95 per capture). A budget miss blocks turning
  the flag on.
- **Accelerate** for the projection and the minimum filter. A grid-hash nearest neighbour, as the turn grid does. No
  Metal.

## 8. Device recordings the owner makes (from the spike §5; flag on, recorder on, 2–3 min each)

1. Hand turns of 30–45°, 90° and 180° with the camera standing, at least 3 per product.
2. A turn made while stepping, in a narrow space.
3. A slow 360° walk plus top views of a static product, in clutter (a drift check).
4. A product pushed without turning, and one touched without turning.
5. A near-symmetric product (square stool or table, box cabinet).
6. A thin, black or glossy product, including a case where the mask bleeds onto the surroundings (missed-turn risk).
7. A product under 40 cm.
8. A resume that shows a seen side, and one that shows an unseen side.

## 9. Wording

None. With the flag on, the vendor sees today's lines. The approved §9 asks of the flow-modes spec keep their tap tail,
and a tap-free version needs the owner's reading (flow-modes §11).

## 10. Out of scope

- Persisting the model across sessions or in the draft.
- Rewriting stills after the manifest.
- The server's own resolution beyond `fuseUnresolvedFrames`.
- Merging D with server pass A (spike §2, the next step).
- The question as a last resort.
- AI front/back settling a 180° tie.
- Upload (WP6).

## 11. Open questions for the owner

a. May the eight §8 recordings be made on his own products, with the recorder on (they stay on ai-server, never
   committed)?
b. The flag stays off until those replay clean. Is a test build with the flag on, for these recordings only, acceptable?
c. When D marks a product turnable, should the guidance later switch to tap-free turn asks? That is a wording change
   (the tail "sonra 'Yönü değiştirdim'e dokun" dropped), so it needs his reading.
