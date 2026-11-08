# LV-0 results

## LV-0a — M8-02 probe run unchanged (owner, 2026-11-08)

Setup:
- Device and build: iPhone 17 Pro, P3 Debug build on `feature/p3-0-home-model` (4452b2ea), relayed by the RoomPlan
  window.
- Room: the owner scanned the **living room**, not the kitchen. The living room holds the 30 cm raised kitchen floor
  and the 20 cm ceiling step; the kitchen alone has no level change.
- Order: same start point and path, four scans back to back with no cooldown, in the order Off, Default, Custom,
  Custom + rerun.
- Owner's notes:
  - no errors in any scan;
  - RoomPlan guidance and preview worked in all four;
  - Custom and Custom + rerun felt slightly slower, with slight warmth that the owner attributes to the consecutive
    scans.
- Raw files stay in the owner's `~/Downloads` (not copied into the repo). Analysis script:
  `/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/e5f4af8b-8616-4a75-b6d1-ec3779b4c03a/scratchpad/lv0a_sum.py`.

| | Off | Default (1) | Custom (2) | Custom + rerun (3) |
|---|---|---|---|---|
| Duration (s) | 130 | 199 | 254 | 234 |
| RoomPlan walls / floor corners | 16 / 9 | 14 / 8 | 17 / 10 | 17 / 12 |
| Config at 0 s | — | not yet available | not yet available | not yet available |
| Config at ~5 s: frameSemantics / sceneReconstruction / planeDetection | — | 24 / 24 / 0 | 24 / 24 / 0 | 24 / 24 / 0 |
| Video | — | 1920×1440 @ 60 | same | same |
| Sampled frames with `sceneDepth` / `smoothedSceneDepth` | — | 343/344, 343/344 | 254/254, 254/254 | 234/234, 234/234 |
| Tracking `normal` | — | 342/344 | 253/254 | 233/234 |
| Tap rate (thermal) | — | 2 Hz for 146 s, then 1 Hz (fair) for 54 s | 1 Hz (fair) for the whole scan | 1 Hz (fair) for the whole scan |
| `maxFrameGapMs` p50 / p95 / max | — | 517 / 1000 / 1501 | 1000 / 1017 / 1034 | 1000 / 1000 / 1034 |
| Max tap processing (ms) | — | 12.2 | 14.6 | 13.6 |
| `rerun.status` | — | 0 | 0 | **2 (skipped)** |
| Wall drift, median / max centroid (cm) | — | 4.6 / 89.6 | 34.5 / 151.2 | 8.6 / 92.2 |
| Wall fit RMS (cm), yaw (°) | — | 38.8, −0.17 | 77.8, 2.49 | 45.2, −0.86 |
| Low `stairs` boxes (raised floor) | none | 0.29 m and 0.35 m high | 0.36 m | none |
| Tall `stairs` box (staircase) | 1.53 m | 1.57 m | 1.53 m | 1.50 m |
| `processingSucceeded`, `deviceTooHot` | — | true, false | true, false | true, false |

### Findings

1. **RoomPlan's own session already delivers LiDAR depth.**
   - `frameSemantics = 24` is `.sceneDepth` (8) plus `.smoothedSceneDepth` (16), per the public
     `ARFrame.SemanticOptions` raw values. Depth was present in ≥ 99.7 % of sampled frames in the default setup, with
     no configuration change.
   - Gate F channel **B** is therefore met on presence. Usefulness (does the 30 cm step show up in back-projected
     depth?) is measured in LV-0b.
2. **`sceneReconstruction = 24` is not a public value.** The public options are `.mesh` = 1 and
   `.meshWithClassification` = 3. *Inference:* RoomPlan uses private reconstruction bits. Whether `ARMeshAnchor`s
   appear in `frame.anchors` is still unknown (channel A); LV-0b measures it. Setup 4 must **add** mesh options to
   the existing value rather than replace it, so RoomPlan's own bits survive.
3. **The rerun never ran.** Setup 3 reports `rerun.status = 2`: `session.configuration` was nil at `didStart`. The
   configuration only became readable after about 5 s, as the `available: false` rows at 0 s show. So setup 3 behaved
   like setup 2. LV-0b re-runs (setup 4) must wait until the configuration is readable.
4. **Thermal and frame gaps.**
   - All three probe scans reached `fair`. Setups 2 and 3 were `fair` from the start because the scans were back to
     back, so the tap ran at 1 Hz and their gaps simply reflect that rate.
   - No stalls beyond the sampling period, no `serious`, no RoomPlan error.
   - Performance comparisons between setups are **not valid** in this run. The LV-0b protocol requires a cooldown
     and a nominal thermal state at start.
5. **Wall drift is inconclusive.**
   - The custom session's median drift (34.5 cm) is much worse than default (4.6 cm) and rerun (8.6 cm).
   - The scans differ in wall count (14/17/17) and thermal state, and RMS is inflated by unmatched or re-split walls.
   - It is one sample per setup, so it is a watch item, not a conclusion. The P3 home flow also injects its own
     session, so this is worth checking again in LV-0b's repeated runs.
6. **The raised floor is not reliable through RoomPlan boxes.**
   - The 30 cm platform appears as low `stairs` boxes in 2 of 4 scans (0.29, 0.35 and 0.36 m high, tape 0.30 m),
     and not at all in the other two.
   - RoomPlan gives no ceiling surface. The 20 cm ceiling step is absent from all four outputs.
   - This confirms the need for the measured channel.

### Decision input for LV-0b

- **Channel B is available.** LV-0b adds a depth-usefulness measurement: an up/down height histogram from
  back-projected high-confidence depth, numbers only, with its per-frame cost.
- **Channel A is still to be measured.** The live anchor count and the final mesh snapshot stay in LV-0b.
- **Setup 4** waits for the configuration and inserts mesh options rather than replacing the value.
- **Setup 5 (post-scan pass, channel C)** is deferred to an LV-0c that is built only if both A and B fail usefulness.

## LV-0b

Pending implementation and an owner run (`LV-0b-feasibility-probe.md` rev 3).
