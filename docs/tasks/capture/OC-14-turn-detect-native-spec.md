# OC-14 turn detection on the phone: detector D in Swift (spec, draft)

Date 2026-12-07. Status: **parked until after Gate A** (owner, 2026-12-07). Draft, revision 7, not approved; no Swift
is written.

**Why parked.** The rev-7 review (`OC-14-turn-detect-native-review-rev7.md`) showed that a depth-only D sees only
turns that change the depth. The confident-wrong cases are therefore wider than the named limit in §2:
- a round table turned 90° in view: 20 wrong stills; turned slowly: 74;
- a near-symmetric table turned 180° between two frames: 14 wrong stills;
- a weakly asymmetric product turned very slowly: a few wrong stills.

An ablation (freezing the model at the start of the turn) did not help the round+block case: 1 wrong still became 20.
The slow-turn misses come from dilution, not from the model absorbing the moved part, so they belong to the limit.

Closing the limit needs a cue other than depth (image texture or colour), which is new design work. One of the 8 Gate A
products is round. Until D returns, Gate A captures use today's flow, with the "Ürünü çevireceğim" / "Çevirdim" taps.

**Picking this up again:**
- Oracle v6.1 (b439a586b) drops the late seed (rev-7 B2).
- Rev 7's should-fixes are still open: the reset contract, the dump format, cost at the cap and stale cites.
- The next review question should be closed: is there a wrong stamp where D had evidence (a frame that is not clean,
  unchecked or missing) and ignored it?

Draft revision 7. Revisions so far:
- revision 2 followed the architect review of 620b54f22;
- revision 3 (776fdb0c3): not approved, 4 blockers (`OC-14-turn-detect-native-review-rev3.md`);
- revision 4 (c3cd91526): not approved, 3 blockers (`OC-14-turn-detect-native-review-rev4.md`);
- revision 5 (7068a2434): not approved for Part 1, 2 blockers (`OC-14-turn-detect-native-review-rev5.md`);
- revision 6 (7e9db8e81): not approved for Part 1, 1 blocker (`OC-14-turn-detect-native-review-rev6.md`). The
  owner chose option A, the strict `lastOk`;
- revision 7 follows oracle v6 (2e4f108cf) and answers that review.

**Approval scope.** This revision asks for approval of **Part 1 only**: §1–§3, §6, the Part 1 rows of §7, and §10.1.
§4 (native wiring, Part 2) and §5 (JS, Part 3) are **not yet approved**. They are kept for context and are reviewed
again before Part 2. The owner's go (§11e) covers Part 1 only.

Sources:
- `OC-14-turn-detect-spike.md`, sections "Oracle v2" to "Oracle v6".
- The oracle in `spikes/oc14-turn/` on `spike/oc-14-wp0` (worktree `/home/ulas/work/object-capture-oc14`). v6 is at
  2e4f108cf (v5 at b029983d3, v4 at 287bc9fd7):
  - `cache3.py`, `common.Rec`, `common2.py`, `d2.py`;
  - `evaluate2.py`, `sweep2.py`, `synth.py`, `compare_test8.py`;
  - `vectors.py`, `vectors.json`;
  - `sweep_v6.txt`, `synth_v6.txt`.

  Earlier versions: v3 at 153b27983, v2 at 66f94a25c. Outputs are in `~/work/oc14-turn-spike/out/`.
- `OC-14-flow-modes-spec.md` §10–§13, flow fix b6a9b73e8 (host-tested at de6df4829), template optional 36a4242f5.

Code lines are cited at `1bfcb76ec`. Detector D is the turn detector of the flow-modes spec's Part 1.

**The oracle is normative.** At 2e4f108cf, these define D:
- its input: `cache3.py`, read by `common.Rec`;
- its extraction: `common2.py`;
- its logic: `d2.run` and `d2.stamp`, with the `d2.P2` defaults.

This spec restates them (§1, §3) and lists every place where Swift deviates (§1.9). Wherever the prose and the code
disagree, the code wins and the prose is a bug to fix.

## 0. Rules that apply

- **Workflow** (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy. Every claim needs evidence. Talk to the owner in Turkish.
- **Rule 19 / 40b:** a side counts only when the phone knows it. Otherwise it is unresolved, then resolved on the server
  or filled.
- **Rule 22:** no new or changed vendor wording (§9).
- **No paid calls.** The recordings are the owner's own, read by path and never committed.

## 1. Detector D (`d2.run`, oracle v6)

D runs once per Vision pass after the box is locked.

**The lock (B1).** The lock is the first box whose `source` is `confirmed`: `lockIfConfirmed` with `sizeConfirmed`,
`ProductDepthCapture.swift:1300–1311`.
- `cache3.py` anchors each segment on that box. Frames before it are skipped.
- The earlier `cache.py` took the first box of any source, which before the lock is the live depth box.
- Appended sessions start with a `confirmed` (prior) box, so every segment of test 6, test 7 and test 8 has a lock.

**1.1 States** (per capture, not per segment):
- `STABLE`: yaw `a` and shift `t` known;
- `CHANGED`: moving, or just re-acquired; collecting `settle` consistent frames;
- `UNRESOLVED`: registration not decisive; collecting an orphan model and retrying.

**1.2 Per frame, in this order** (`d2.py:77–99`):
1. **Input gap (B3).** If the previous input of the same segment is more than `blindMax` earlier, and D is STABLE or
   UNRESOLVED, D opens a new group with the reason `gap`. This happens before the frame is processed. A dropped or
   stalled frame is therefore never covered by the next clean frame.
2. **A new segment.**
   - The capture's first one starts STABLE at `a = −lockYaw`, `t = 0`, group 0 with psi 0. The frame seeds the model if
     it has at least `minPoints` points. `firstT` is its time.
   - A later one opens a group with the reason `session` (§1.8).
3. **Late seed.** In group 0, with an empty model, the first frame with at least `minPoints` points seeds the model.
   This holds only while `frameT − firstT ≤ seedWindow`, so the product cannot have turned unseen in between.
   - Until then the group waits.
   - After `seedWindow` (= `blindMax`), the blind check (step 4) fires first, before `empty_model` can. The group goes
     CHANGED with an empty model, can never register, and the capture stays unresolved. This is safe but useless. A
     host test covers it.
   - Note: the first frame is added twice, once by the seed and once by the STABLE step when `vio < vLow`. Its voxels
     therefore already count in `pts(2)`. Swift does the same.
4. **Blind before the frame (rev-5 B1).** In STABLE or UNRESOLVED, if `frameT − lastOk > blindMax`, D opens a group
   with the reason `blind` (`pre: true`) **before** this frame can refresh `lastOk` (`d2.py:101–104`).
   - Without this step, a single unchecked or bad frame in the middle of a turn, followed by a clean one, kept the old
     pose. On the near-symmetric table turned 180° that gave 14 wrong stills; v5 gives 0.
   - The check after the state step stays as well.
5. The state step: §1.4, §1.5 or §1.6.

A frame that opens a group falls through into the CHANGED step in the same call. It becomes the first buffer frame if
it has enough points (`d2.py:150` is an `if`, not an `elif`).

**1.3 A checked frame.** A frame with at least `minPoints` points, checked against the model's points:
- the model points are `pts(2)`, falling back to `pts(1)` when `pts(2)` has fewer than `minModel`;
- they are strided to `checkMax`;
- the frame is checked when `nCheck` or more of them are **valid**, that is, they project into the frame onto a pixel
  with a finite near depth (`common2.consistency`).

`vio` is the see-through share among the checked points.

**1.4 STABLE** (`d2.py:100–121`).
- **Counting.** `vio > vHigh` adds 1 to `bad`. `vio < vLow` resets `bad`. A value in between leaves it as it is.
- **Trigger.** `bad ≥ nTrigger` opens a new group with the reason `trigger`.
- **Otherwise:**
  - **only a clean frame refreshes `lastOk`** (`bad == 0 && vio < vLow`, `ok_strict`, owner's option A). A frame
    between `vLow` and `vHigh` neither triggers nor refreshes, so a run of such frames ends in a blind group. Under v5
    one mid-turn frame near a symmetric pose kept the old pose: 14 wrong stills on the near-symmetric table, now 0;
  - if `vio < vLow`, the frame's points are added to the model;
  - the frame is **clean** only when `bad == 0 && vio < vLow`. This is the strict rule (`clean_lo`, new in v4): a frame
    stands for the pose only when it agrees with the model. Under v3's `vio ≤ vHigh`, a slow turn (1° per frame)
    reported the old pose up to 31° off (§2).
- **Blind rule.** It is checked before the frame (§1.2.4) and again after it: if `frameT − lastOk > blindMax`, D opens
  a new group with the reason `blind`. Frames that are not checked (too few points, no mask, no target) count only
  through these checks and through the input gap.

**1.5 UNRESOLVED** (`d2.py:122–149`). D checks the frame against the orphan model `pts(1)`.
- **Bad frame** (`vio > vHigh`): adds 1 to `bad`. At `nTrigger` D opens a new group with the reason `trigger`.
- **Any other checked frame:**
  - `bad` becomes 0;
  - the frame is clean, and refreshes `lastOk`, only if `vio < vLow` (`ok_strict`);
  - if `vio < vLow`, the frame joins the orphan voxel model (world frame) and the orphan frames (500 centred points
    each, the last 12 kept).
- **Retry.** When the orphan count reaches `nextRetry`:
  - D registers the last `settle` orphan frames against the model `pts(2)`;
  - `nextRetry` becomes `min(2·nextRetry, orphanN + 32)`; it starts at `orphanN + 4`;
  - every retry logs a `retry` event with all its hypotheses;
  - on success, D is STABLE with the group's psi (`resolved_late`). Only the strided copies of the orphan frames (at
    most 12 × 500 points) join the model.
- The blind rule and the input gap apply as in STABLE.

**1.6 CHANGED** (`d2.py:150–211`). The settle buffer collects consistent frames:
- **An input gap** (§1.2.1 applies only in STABLE and UNRESOLVED) restarts a non-empty buffer (`buffer_gap`,
  `d2.py:158–161`). A buffer therefore never spans a hidden interval.
- **Adding a frame.** Each buffer frame keeps a stride of 500 points (`srcMax / settle`).
  - A frame with at least `minPoints` points is appended when the voxel model of the buffer's strides, checked
    against it, gives at least `nCheck` points and `vio < vLow`.
  - Otherwise the buffer restarts with this frame alone.
- **Too few points.** A frame with fewer points empties the buffer.
- **Rejoin**, when the buffer holds `settle` frames and the group was left from STABLE in the same session:
  - D tests the held pose. Every buffered frame must be checked and have `vio < vLow` against the model at the held
    `(a, t)`. The model here is `pts(2)` with no `pts(1)` fallback, and it needs at least `minModel` points;
  - and the held pose must win the rival test (§1.7): the best hypothesis within 30° of the held yaw beats the best
    one more than 30° away by `margin`.
  - If both hold, the old group continues with no registration. Nothing is added to the model.
  - **Swift:** the rival test's hypotheses are kept, and reused by the registration that follows a refused rejoin. The
    oracle computes them twice, with the same inputs, so the result is the same.
  - A group left from UNRESOLVED is never rejoined, because its orphan model claims no yaw to test rivals against.
- **Otherwise, registration** (§1.7).
  - **On success:** D is STABLE, the group's psi is `wrap(lockYaw + a)`, and the buffer frames (full points) join the
    model.
  - **On failure:** D is UNRESOLVED; the orphan model is the buffer, and `nextRetry` is `orphanN + 4`.
  - Either way, the buffer's frames take this group and are clean after the fact (§3, late label).

**1.7 Registration** (`d2.register`).
- **Unresolved.** Fewer than `minModel` model points, or fewer than 50 source points, means unresolved.
- **Search.** The source (strided to `srcMax`) and the destination (strided to `modelMax`) go through `seeds` yaw
  seeds.
  - Seed `k` starts at `a0 = k·360/seeds` and `t0 = median_xz(dst) − rot_xz(median_xz(src), a0)`.
  - Each runs a 4-DoF trimmed ICP (`icpIters`, `icpDmax`).
- **Score.** Overlap within `ovDist` (a strict `<`), minus `viol`. `viol` is pooled over the buffered frames as
  Σthrough / Σ(supported + through), against the model strided to `checkMax` (not against `dst`). ICP pairs use
  `icpDmax` as a strict `<`.
- **Order.** Hypotheses are sorted by (−score, seed). The rival is the first one more than `rivalSeparation` (30°) from
  the best.
- **Accept** when `viol ≤ accViol` and (there is no rival, or the best beats it by `margin`).

**1.8 Later sessions (X3).** A new ARKit segment after the first opens a new group with the reason `session`:
- it starts CHANGED, with no held pose and no previous psi;
- group ids continue past the highest one so far (in the app: past the draft's highest `turnGroup`, as
  `productCaptureNextTurnEpoch` does for epochs, `ProductCaptureTurn.swift:604–610`).

**The model across sessions.** Swift keeps D's model **in memory** across the sessions of one capture while the app
process lives (oracle `session_keep_model=1`). With it, test 7's appended frames are 19/0/51.
- If the process was restarted (draft resumed from disk), the model is gone and D starts empty
  (`session_keep_model=0`).
- Either way, test 6's appended frames are 0/0/18.
- The model is never written to disk.

**1.9 Swift deviations from the oracle.** These are the only allowed ones:
- **Queue.** A 4-frame FIFO. A dropped frame is an input gap (§1.2.1).
- (The caps are no longer a deviation. They are oracle parameters, `model_voxel_max` 100k and `orphan_voxel_max`
  40k, and `common2.VoxModel(cap)` implements them. At the cap a new voxel is not added, new keys within one add are
  taken in sorted key order, and existing voxels keep accumulating. The peaks are test 6 40.7k/14.7k, test 7
  33.2k/15.8k and test 8 63.1k/29.5k (model/orphan), so no recording hits a cap.)
- **The clearTurn restart state (X4).** See §4 "Reset"; the oracle has no such path.
- **Frames without depth.** `cache3.py` skips frames that have no depth, which makes an input gap. Swift feeds them to D
  as unchecked frames.
  - In STABLE and UNRESOLVED, both paths open a blind group at the next frame, as `gap` or as `blind`.
  - In CHANGED, both paths restart the buffer: the gap rule in one, "too few points" in the other.

  The logs therefore differ only in the event kind. In parity, the event kind is not compared at such a frame.
- **Nearest neighbour.** It is exact, through a kd-tree or a uniform grid; brute force misses §7's budget. Ties
  (equal distances, plausible on box-like products) are not specified by `cKDTree`, so the oracle's dump records the
  chosen neighbour indices per ICP iteration. Parity treats a different tie choice that leads to the same decisions as
  agreement.
- **Geometry and voxels.** Geometry, and every comparison of near depth, is in Double. Depth may be stored as Float32,
  which converts exactly.
  - The ICP seed medians follow `np.median`: the mean of the two middle values for an even count.
  - The voxel store is flat (§7).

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

**1.12a Reset (X4), part of the pure core.** `reset(sameWorld: Bool)` is a core call, tested in Part 1. Part 2 calls it
from `clearTurn`.
- **STABLE at `a = −lockYaw`** only if D is still in group 0 with psi 0, and has never been UNRESOLVED or CHANGED.
- **Otherwise CHANGED,** with a new group and no held pose. The model is kept if `sameWorld`, and dropped otherwise.
- **Pending stamps** (§3) become unresolved.

The oracle has no such path, so this is covered by host tests only.

**1.12 One anchor per segment.** Within a segment, the model, `a` and psi share one anchor: the lock box at D's segment
start. A re-lock **within the segment** does not move the anchor; it goes through `clearTurn` (§4, X4). If a re-lock
changes the anchor inside the segment, the model is dropped. Otherwise psi would be off by the difference of the two box
yaws, which is a wrong side if the box yaw flips.

Across segments (§1.8), each segment has its own anchor and the model is kept. A later segment starts CHANGED and
reaches a pose only by registration against the model, so its psi is measured, not carried over.

## 2. Constants (`ProductCaptureTurnDetectLimits` = `d2.P2` at 2e4f108cf)

`tau` 0.05 m · `confMin` 1 · `nCheck` 300 · `vHigh` 0.25 · `vLow` 0.10 · `nTrigger` 2 · `settle` 3 · `seeds` 12 ·
`icpIters` 20 · `icpDmax` 0.05 m · `srcMax` 1500 · `modelMax` 6000 · `checkMax` 4000 · `ovDist` 0.02 m · `accViol` 0.15 ·
`margin` 0.10 · `rivalSeparation` 30° · `minPoints` 300 · `minModel` 50 · **`blindMax` 0.75 s** · `seedWindow` 0.75 s ·
**`stillMatch` 0.6 s** · `orphanPoints` 500 · `orphanFrames` 12 · `retryFirst` 4 · `retryMax` 32 · `rejoin` on ·
`rejoinRival` on · `rejoinUnresolved` off · **`cleanStrict` on** · `inputGap` on · **`blindPre` on** · **`okStrict` on** ·
`maskDilate` 2 ·
`voxel` 0.01 m · **`modelVoxelMax` 100k** · **`orphanVoxelMax` 40k** · cadence 0.5 s (§4).

**`blindMax` is 1.5 cadences.**
- At 1.0 s, the recordings' two-frame gaps (1.03 s at a 0.517 s cadence) fired with a 3 % margin. A phone at exactly
  0.5 s would never fire, since 1.0 > 1.0 is false.
- Any value between 0.52 s and 1.03 s gives identical logs on the recordings. The sweep shows this for 0.9; 0.75 is the
  frozen value.
- With 1.1 s or more, the blind events vanish and test 7's static see-through rises to 0.259, which is above the 0.25
  trigger.

**Results** (oracle v6, `eval_v6.json`, `sweep_v6.txt`, `synth_v6.txt`, `compare_test8.py`; frames counted
right/wrong/unresolved, "later" = with late labels):
- **test 6:**
  - side frames 168/0/31;
  - turns −88° (error 2.8°, at once) and −97° (error 6.9°, 19.6 s late);
  - 0 false turns, 6 blind events;
  - top frames 31/0/15.
- **test 7:**
  - side frames 51/0/44 (later 82/0/13);
  - appended 3/0/67 (later 34/0/36);
  - 0 false turns, 9 blind events;
  - stills 1 and 4 are now unresolved, and still 0 stays right.
- **What v6 costs (the owner's option A, 2026-12-07).** Test 7's immediate coverage drops from 88 to 51 side frames,
  and its appended frames from 19 to 3. Test 6 is unchanged. The owner accepted fewer known frames, and possibly more
  re-asked sides, for one confident-wrong path fewer.
- **Coverage is fragile, but safety is not.** With stride phase 2, test 7 seg0 is 89/0/6 instead of 51/0/44. With
  `blindMax` 1.1 s it is 88/0/7. Coverage depends on small details; wrongness does not.
- **Registration margins.** The accepted registrations keep `viol` ≤ 0.086 against an `accViol` of 0.15, and a score
  margin of at least 0.24 against a `margin` of 0.10.
- **Sweep.** 27 runs: frozen, 2 stride phases, 22 one-at-a-time variants and rejoin off. **0 wrong frames, 0 wrong
  stills and 0 false turns in every run.**
- **Synthetic fixtures** (`synth.py`, 26 cases). The products are a near-symmetric table, where 180° differs only by a
  small drawer, and an asymmetric chair. "Wrong" means more than 30° from the true turn.

  | Case | Table | Chair |
  | --- | --- | --- |
  | 180° hidden by a 2.1 s input gap | 0 wrong | 0 wrong |
  | 180° hidden by 2.1 s with no mask | 0 wrong | 0 wrong |
  | 90° in view | 0 wrong (±90° alias refused) | 0 wrong, found (0.6°) |
  | 90° at 1° per frame | 0 wrong | 0 wrong |
  | first locked frame with no mask | — | seeded late, 0 wrong |
  | 180° with one mid frame at 90° (seen, no mask, missing) | 0 wrong | 0 wrong |
  | 180° with one mid frame at 10°, 20°, 160°, 170° or 175° | 0 wrong (v5: 14 wrong stills at 10/170/175) | 0 wrong |
  | 180° with two mid frames at 10° and 170° | 0 wrong (v5: 14) | 0 wrong |
  | **180° between two consecutive frames (`fast180_instant`)** | **16 wrong frames, 14 wrong stills** | 0 wrong |

- **The named limit (rule 19; told to the owner on 2026-12-07).**
  - **The case.** A product whose visible geometry is (near-)symmetric under the turn: 180° for a rectangle, 90° for a
    square. It is turned onto that symmetry **completely between two consecutive Vision frames**, about 0.5 s, so no
    frame sees it mid-turn.
  - **Why it cannot be seen.** Its depth after the turn equals its depth before. `vio` stays 0, and any free-space
    detector stamps the old sides. The result is wrong, not unresolved.
  - **Not affected.** An asymmetric product is found. With v6, any frame mid-turn that is not clean, or any missing or
    maskless frame, ends the old pose.
  - **Remaining checks.** The AI's front/back label and the server's fusion.
- **Held out, test 8** (the chrome chair; never used for tuning). `compare_test8.py` compares D's psi with the offline
  WP0 prep's per-frame yaw:
  - psi is known on 150 of 387 frames after the lock;
  - 147 frames compared, median 1.4°, p95 14.2°;
  - 2 frames over 30° (n 273 and n 319). At both, the offline yaw itself jumps by 30–50° between neighbouring frames.
  - The peaks are 56.9k model voxels and 29.5k orphan voxels.
- **Margins.** The largest static see-through share is 0.079 (test 6) and 0.142 (test 7), against the 0.25 trigger.
- **Determinism.** Two runs give the same log digest, and `vectors.py check` passes.

All values are D6 assumptions, tuned in-sample on 2 recordings, until the §8 recordings have been replayed. The flag
stays off until then.

## 3. Stamps: productYaw, productShift, turnPivot, unresolved

- **The anchor.** For each segment, D's anchor is the lock box at D's segment start: centre `c`, floorY, yaw and size.
  It is frozen. A later re-lock (`lockIfConfirmed`, `ProductDepthCapture.swift:1300–1311`) does not move it; it goes
  through `clearTurn` (§4, §1.12).
- **What is stamped (B2).** D maps a world point X into the product frame as `q = rot_xz(X − c, a) + t`, with `a` in
  degrees, `t = (t_x, t_z)` in metres and `rot_xz` as in `common2`. The lock pose is `a0 = −lockYaw`, `t0 = 0`.

  The manifest maps a point p of the reference still to `R_y(productYaw)·(p − c) + c + productShift`
  (`packages/photo-model/src/fit/capture.ts:85–96`, `fusion.ts:784–789`). `R_y` is right-handed about +y, which is
  `rot_xz` in degrees. Solving one against the other (`common2.manifest_pose`):
  - `productYaw = −radians(psi)`, where `psi = wrap(lockYaw + a)` in degrees;
  - `productShift = −rot_xz((t_x, 0, t_z), −a)[x, z]`, in metres. It is **not** `t`: with a 0.13 m shift and a −75°
    turn, `t` itself is off by 0.15 m;
  - `turnPivot` = `c` [x, z]. The clip (`fusion.ts:746–750`) and `framePosesOf` (`skeleton.ts:415–418`) use it;
  - `turnEpoch` stays the native epoch (`turnEpochs.stamp`, line 1163).

  The vector `vectors.json` `manifest_pose` maps the lock-pose points through these stamps onto the turned points, with
  a residual of 4e-16. It uses `rot_xz` for `R_y`, so it checks the algebra, not the convention.

  The convention is checked against the server's own code. The reviewer derived it by hand against `fusion.ts:214–241`
  (`applyPose`/`poseAbout`, the same as `rot_xz`) and `phoneOf` (`fusion.ts:784–789`). Part 2's vitest feeds such stamps
  to the real fusion. Swift tests the same vector.
- **A change in meaning.** `capture.ts:85` documents `productYaw` as "relative to the first still of its epoch". D's
  values are absolute in the anchor frame instead. The server composes frames relative to each other per
  segment:epoch (`fusion.ts:706–712, 784–789`), and `realTurn` uses differences, so absolute values compose. The
  comment in `capture.ts` is updated in Part 2, with no schema change. Note that `skeleton.ts:418` reads a missing
  `productYaw` as 0, and D makes unresolved stills more common.
- **A still's stamp (B1, B3): `d2.stamp`, transcribed.** It is evaluated on D's per-frame log. Each frame carries `t`,
  `mode`, `group`, `clean` and `psi`.
  - `psi` is set on a frame that is STABLE and clean at the end of its own step (`d2.py:211`). This includes the frame
    that **closes** a successful settle, a rejoin or a late resolve: it becomes STABLE in its own step and gets the new
    psi.
  - The other buffer frames get their `group` and `clean` after the fact, at the settle or rejoin that closes their
    buffer, and no `psi`. Their logged `mode` stays CHANGED. In step 3, a still that sits on an earlier buffer frame
    therefore meets a later CHANGED frame and becomes unresolved. Only a still on the last buffer frame before the
    closing frame can be confirmed and late-labelled.

  The steps:
  1. Take the last D frame `j` with `t_j ≤ stillT + 1e-9`. The still is **unresolved** if there is none, if
     `stillT − t_j > stillMatch + 1e-9` (0.6 s; the frame is too old to stand for the still), if `j` is not clean, or if `j`
     has no group.
  2. Its group `g` and its `psi` (possibly none) are the provisional stamp.
  3. Walk the following frames in order:
     - a frame of another group (group ≥ 0) makes the still **unresolved**;
     - a CHANGED frame makes the still **unresolved**;
     - a clean frame of group `g` adds 1 to the run; any other frame resets the run to 0.
  4. When the run reaches `nTrigger`, the still is **confirmed** with group `g`:
     - with a `psi` from step 2, the still is stamped with it;
     - without one, it takes `psiGroup[g]` once group `g` has a psi (the **late label**). This covers two cases: group
       `g` was UNRESOLVED and resolves later, or frame `j` was a buffer frame of a group that settled. Only group `g`'s
       psi can label it.
  5. Never confirmed means unresolved, with no late label.
- **When it is decided.** The stamp machine reads a frame's `group` and `clean` only once they are final, that is,
  when the frame is no longer in an open settle buffer. Step 1 waits for D's first output with `frameT > stillT`, so
  that the frame at or before the still is known even if it was in flight at `stillArrived`.
- **No retro label for the pre-trigger frame.** The spike's `psi_retro` (`detect.py:137`) gave it the old yaw. The
  oracle has no such step, and neither does Swift.
- **Mid-turn truth (for §8).** The ground truth labels a frame inside a turn's start–end window as either its side
  before the turn or its side after it. A stamp counts as **right** if it names either side, and **wrong** otherwise.
  The frozen run confirms 3 of test 6's 24 transition frames: 1 as before and 2 as after.
- **Manifest.** The writer follows today's contract (`ProductCaptureTurnRecord`, `ProductCaptureTurn.swift:548–566`):
  - `turnGroup`, `provisional` and `turnable` are draft-only. Their own strip removes them in the manifest writer for
    every mode, not only `productCaptureWalkFrame` (`ProductDepthCaptureStore.swift:395–399`).
  - **Unresolved or unconfirmed stills.** A still that is unresolved, or still unconfirmed when the manifest is
    written, gets `turnUnresolved: true`, keeps `turnEpoch` and `turnPivot`, and has **no** `productYaw` or
    `productShift`.
    - `capture.ts:246` rejects `turnUnresolved` only together with `productYaw`.
    - Keeping `turnPivot` keeps the clip centre (`fusion.ts:748`, `skeleton.ts:415`).
  - **Stills before the lock** keep today's stamp. With the turn tracked (`turn`/`both`), that is `turnUnresolved: true`
    with no pivot (`ProductDepthCapture.swift:1161–1163`: "with the turn tracked every still is stamped, also one the
    tracker cannot run on (no lock yet): it is unresolved").
  - Per mode with the flag on:
    - `both` and `turn` write D's stamps;
    - `walk` keeps today's behaviour: D does not run, and all turn fields are stripped. The server needs `both` for
      `mayBeUnresolved` (`skeleton.ts:488`).
  - A no-template capture (36a4242f5) still locks through `sizeConfirmed` (`ProductDepthCapture.swift:1300–1311`), so
    D runs once the size is confirmed.

## 4. Native wiring (Part 2) — not yet approved; reviewed again before Part 2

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
- **Reset (S1, X4).** `clearTurn` (`ProductDepthCapture.swift:1291–1297`) also resets D. This happens on a new tap,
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

## 5. JS (Part 3) — not yet approved; reviewed again before Part 3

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

- **Oracle v6 (Linux).** Deterministic, with one extractor and mask path. Its per-frame log and events are the parity
  reference:
  - **per frame** (`d2.run` log): `t`, `mode`, `group`, `checked`, `n_checked`, `viol`, `bad`, `clean`, `psi`;
  - **per registration:** the `settled` and `retry` events carry every hypothesis (`a`, `score`, `viol`, `seed`), and
    the `rejoined`, `rejoin_refused`, `seeded_late`, `buffer_gap` and `blind` (with `input_gap` or `pre`) events say
    why;
  - **unit vectors:** `vectors.json` holds RNG-free vectors for `consistency`, `icp_yaw`, `stride`, `mask_on_depth` and
    `rot_xz`, and `manifest_pose` (§3).

  Part 1 adds a `dump` mode. For each recording and each synthetic case it writes:
  - the input frames;
  - the per-frame log;
  - the events;
  - the ICP neighbour indices;
  - **the stamps:** `d2.stamp` for every recorder frame and every real still, as psi (or none), group and confirm time.
- **Synthetic fixtures** (`synth.py`; ray-cast, no random numbers). Their frames reach Swift through the oracle's dump.
  These are the §2 cases, each for the table and the chair:
  - a 180° turn hidden by an input gap;
  - a 180° turn hidden by frames with no mask;
  - a 90° turn in view;
  - a 90° turn at 1° per frame;
  - an unseeded first frame;
  - a 180° turn with one frame mid-turn: at 90° (seen, with no mask, or missing) or near a symmetric pose (10°, 20°,
    160°, 170°, 175°); two mid frames (10° and 170°);
  - the instant 180° of the named limit.

  **Acceptance:** 0 frames or stills more than 30° from the true turn in every case except `fast180_instant` on the
  table. That case is the named limit (§2): it must reproduce the oracle's log, and it is listed, not passed. Swift reads
  the oracle's dumped frames and does not ray-cast. Three Swift-only host cases cover `reset(sameWorld:)` (§1.12a): in
  an untouched group 0, after a resolved turn, and with `sameWorld` false.
- **Parity (B4, S5).** Swift and the oracle run in lockstep, frame by frame.
  - **Compared exactly:** `checked`, `bad`, `mode`, `group`, `clean`, and each still's stamp outcome (stamped,
    unresolved, or late-labelled, with its group).
  - **Compared within a tolerance:**
    - `n_checked` within max(±0.5 %, ±3);
    - `viol` within 2e-3;
    - `psi`, frame and stamp, within 0.1°;
    - confirm times within 1 ms.

    A different floating-point summation order or a different `inv(T)` can flip a single point at a pixel edge or at
    `tau`. That moves `viol` by about 2.5e-4, which these tolerances absorb.
  - **The input.** Both read the same frames: the oracle's dump (§10.1) of each recording and each synthetic case. Swift
    does not ray-cast its own synthetic frames.
  - **Near-threshold stop.** A disagreement is "near-threshold" when, at that frame, a deciding value of either side
    lies within its tolerance of its threshold:

    | Deciding value | Tolerance |
    | --- | --- |
    | `vio` against `vHigh` / `vLow`; `viol` against `accViol` | 0.02 |
    | score gap against `margin` | 0.02 |
    | `n_checked` against `nCheck`; points against `minPoints`; model points against `minModel`; source points against 50; ICP pairs against 20 | 2 % of the threshold |
    | yaw separation against `rivalSeparation` | 0.5° |
    | time differences against `blindMax`, `stillMatch`, `seedWindow` | 1 ms |

    At the first near-threshold disagreement, lockstep stops and the frame is listed. Any other disagreement fails.
  - **After a stop,** the rest of the recording is judged on outcomes:
    - **test 6 and test 7** (with truth): 0 confidently wrong stills or frames; the turns found, with yaws within 1°;
      the unresolved counts within max(±5 %, ±3) of the oracle's;
    - **test 8** (no truth): `compare_test8.py`'s comparison with Swift's psi in place of the oracle's. The median must
      be within 1° of the oracle's 1.4°, and there must be no frame over 30° beyond the oracle's n 273 and n 319.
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
  - `reset(sameWorld:)`: STABLE only in an untouched group 0; otherwise CHANGED, with the model kept or dropped by
    `sameWorld`, and pending stamps unresolved;
  - the unseeded group 0 past `seedWindow` (§1.2.3) stays unresolved;
  - an input gap restarts the settle buffer.

  `setFrameTurn`, its strip and the stale generation belong to Part 2.
- **Recorded replay (Mac, by path)**, `KEYIF_TURN_DETECT_REPLAY=<folder>` through `productreplay`:
  - test 6: both turns, with the oracle v6 errors of 2.8° and 6.9° reproduced within 1°;
  - test 7: no false turn;
  - test 8 (held out): the same psi as the oracle in lockstep;
  - no confidently wrong still, mid-turn stills included.
  - Fixtures: raw 176/152 MB, caches 15/13.5 MB, about 10 MB trimmed. All stay by path.
- **jest:** `productTurn` parsing; a still posed from its own stamp; `turnRelabel` with `setDropped` reconciled; flag off
  equals HEAD.

## 7. Performance (S6, S10)

- **Oracle v6 timing, Python, one Ryzen core:**
  - per frame: median 29/15 ms, p95 60/221 ms and max 250/256 ms on test 6/test 7. The p95 includes the registration
    frames, which v6 makes more frequent on test 7;
  - on test 8, p95 211 ms, because registrations are frequent there;
  - a registration takes 0.3–0.4 s, about 360k kd-tree queries.

  At the 0.5 s cadence a registration fits inside the FIFO's 2 s of slack. A rejoin reuses the rival test's
  hypotheses (§1.6), so it costs one registration, not two.
- **Memory, worst case at the caps.** The voxel store is flat: per voxel, a key of 3 × Int32, a sum of 3 × Double and
  two Int32 counts, 44 B packed. With an open-addressing index at a 0.67 load, that is about 66 B per voxel.

  | Item | Size |
  | --- | --- |
  | FIFO: 4 × (depth 196 KB + confidence 49 KB + depth-grid mask 49 KB) | 1.18 MB |
  | Model at `modelVoxelMax`: 100k × 66 B | 6.60 MB |
  | Model `pts(1)` and `pts(2)` caches: 2 × 100k × 24 B | 4.80 MB |
  | Settle buffer: 3 × (near depth 196 KB + gate 49 KB), plus the buffer frames' full points (a settle adds them to the model or the orphan). Worst case 3 × 49,152 points × 24 B | 4.28 MB |
  | Orphan voxels: 40k × 66 B, plus 12 × 500 points × 24 B | 2.78 MB |
  | Orphan near depth and gate for the retry: 3 × 245 KB | 0.74 MB |
  | Current frame's working set: up to 49,152 points × 24 B, near depth, gate, the check arrays and a kd-tree over at most 6,000 model points | ≈ 1.5 MB |
  | **Total** | **≈ 21.9 MB** |

  - The budget is **≤ 24 MB**, about 0.4 % of the iPhone 12 Pro's 6 GB.
  - The recordings peak at 63.1k model voxels (test 8). A large product (§8 category 10) may reach the cap.
- **Device budget** (iPhone 12 Pro and iPhone 17 Pro, measured in Part 2):
  - per frame without a registration: p95 ≤ 40 ms;
  - registration: p95 ≤ 0.8 s;
  - FIFO drops ≤ 1 %;
  - no change in ARKit frame delivery (the recorder's `droppedFrames`, the signal interval) or in the Vision pass time.

  `.utility` QoS may run on the A14's efficiency cores, which are about 3× slower than a Mac performance core. The
  diagnostics give per-frame and registration times, the queue depth, `ProcessInfo.thermalState`, and the Vision time
  with D on and off.
- **Host cost test (Part 1).** It is its own bound, not the device budget. It runs on the Mac with `-O`, over the test 6
  and test 8 dumps with all frames. Test 6 has about 10 registrations; test 8 has many. The bounds:
  - per frame without a registration: p95 ≤ 12 ms;
  - registration: p95 ≤ 0.25 s.

  This leaves a factor of 3 for the A14's efficiency cores. Failing it blocks Part 1.

## 8. Device recordings and acceptance

The owner makes these with the flag on and the recorder on, 2–3 min each:

1. Hand turns of 30–45°, 90° and 180° with the camera standing, at least 3 per product.
2. A turn made while stepping, in a narrow space.
3. A slow 360° walk plus top views, static, in clutter.
4. A product pushed without turning, and one touched without turning.
5. A near-symmetric product, turned in view and turned while hidden. The fast 180° turn between two frames is the named
   limit (§2): it is recorded and reported, and expected to be wrong.
6. A thin, black or glossy product, including a case where the mask bleeds.
7. A product under 40 cm.
8. A resume that shows a seen side, and one that shows an unseen side.
9. A slow turn (about 10° in 5 s or slower) while the camera stands.
10. A large product (a sofa or a wardrobe) walked all round, to reach `modelVoxelMax`.

**Acceptance, per category:**
- 0 confidently wrong stills, mid-turn included (mid-turn truth as in §3);
- 0 false turns;
- the unresolved rate reported.

Categories 5–7 are expected to be unresolved and must never be wrong, apart from category 5's named-limit case, which is
reported. Turning the flag on is the owner's decision after
that.

## 9. Wording

None. The vendor sees today's lines. Tap-free turn asks are a later reading (flow-modes §11).

## 10. Parts

1. **The pure core:**
   - `ProductCaptureTurnDetector`: the state machine of §1, the extractor and the registration;
   - the stamp state machine of §3 (`ProductCaptureTurnStamp`);
   - the oracle `dump`, the fixtures, the host tests and the recorded replay with lockstep parity.

   No app wiring. **Accepted when:**
   - lockstep parity (§6) holds on test 6, test 7 and test 8;
   - there are 0 confidently wrong stills or frames on the synthetic fixtures (except the named limit,
     `fast180_instant` on the table, which is listed) and on test 6 and test 7;
   - `manifest_pose` matches its vector;
   - the host cost test of §7 passes.

   The **oracle dump** (`d2.py dump`, added in Part 1) writes each recording's and each synthetic case's input frames
   and the per-frame log as files that Swift reads.
2. **Native wiring behind the flag** (§4), and the server vitest. The vitest must also show that the server ignores
   `productYaw` for `turnUnresolved` stills. `skeleton.ts:418` reads a missing `productYaw` as azimuth 0, and with D
   unresolved stills become common, so this would otherwise be a confident-wrong path on the server.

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
   **Superseded 2026-12-07, after the rev-7 review: D is parked until after Gate A.**
g. **What the vendor sees after an app restart.** Every later still is then unresolved, because the model is only in
   memory. This is needed before Part 3, not Part 1.
f. **v3's trade.** v3 never rejoins an unresolved group. That leaves test 6's still 4 (back) and 31 frames unresolved,
   which v2 labelled right. A turn hidden for more than 1 s can no longer merge two orientations. The safe side is
   chosen, per rule 19; this is for his information.
