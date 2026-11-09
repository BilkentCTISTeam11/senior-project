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

## LV-0b — feasibility probe (owner, 2026-11-09/10)

Setup:
- iPhone 17 Pro, P3 Debug build of 2026-11-08 22:19 (contains 9839fbc1), P3 Metro 8083. Other windows froze
  `apps/mobile/src` saves and dist rebuilds during the run. The phone briefly fell back to M9's Metro (8085) after
  round 1 scan 3. The probe card was present for every scan, so all files are LV-0b data.
- Living room, same start point and path. Order 1, 2, 4, 3 per round. Single-room capture, detector off.
- Each scan started at thermal `nominal` (checked in every file).
- **Deviation:** 2 rounds (8 scans), not 3. The owner stopped after round 2 because the channel decision could not
  change. Gate F is evaluated on 2 runs per setup.
- Tape: raised floor **30 cm**, ceiling step **11 cm** (owner re-measured 2026-11-09; earlier "20 cm" was wrong).
- Raw files stay in the owner's `~/Downloads` (`1794255507876-…` to `1794259761462-…`). Analysis script:
  `scratchpad/lv0b_sum.py` (session scratchpad).
- Depth step and ceiling: heaviest 2 cm bin in each band, as differences:
  - step = platform (15–45 cm) − floor (±10 cm);
  - ceiling = main (−10…+2 cm) − lower (−25…−10 cm).

| Round | Setup | Duration (s) | Thermal `fair` at (s) | Depth step (cm) | Depth ceiling step (cm) | Mesh step (cm) | Wall drift median (cm) | Processed walls | Gap p95 (ms) | RoomPlan low `stairs` box (m) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 default | 154 | — | 28 | 14 | — | 4.9 | 18 | 517 | none |
| 1 | 2 custom | 152 | — | 30 | 10 | — | 5.8 | 17 | 517 | 0.28 |
| 1 | 4 custom + mesh | 209 | 93 | 30 | 10 | 30 | 17.6 | 29 | 1017 | 0.32 |
| 1 | 3 custom + rerun | 188 | — | 30 | 12 | — | 51.6 | 20 | 517 | 0.34, 0.19 |
| 2 | 1 default | 167 | 123 | 30 | 12 | — | 42.1 | 20 | 1017 | none |
| 2 | 2 custom | 175 | — | 30 | 12 | — | 28.1 | 16 | 517 | 0.26 |
| 2 | 4 custom + mesh | 194 | 143 | 30 | 10 | 30 | 7.1 | 14 | 1000 | 0.37, 0.29 |
| 2 | 3 custom + rerun | 185 | 99 | 28 | 10 | — | 33.4 | 15 | 1017 | 0.23 |

Gap p95 ≈ 1000 ms only means the tap dropped to 1 Hz at `fair` (thermal policy). There were no stalls beyond the
sampling period, and there were no RoomPlan errors, `deviceTooHot` flags or crashes.

Other measurements:
- **Depth cost:**
  - `depth.copyMs` p95 ≤ 0.13 ms;
  - `depth.processMs` p95 2.5–2.9 ms, max 9.6 ms;
  - `skippedFormat` 0;
  - 270–360 frames and 116–178 k high-confidence points per scan.
- **Mesh in setup 1/2/3:** none (0 live anchors, no snapshot). Channel A is absent.
- **Mesh in setup 4:**
  - the re-run happened at 1 s;
  - `sceneReconstruction` went from 24 to 27 (union kept RoomPlan's bits);
  - 59–61 anchors, 0.74–0.80 M faces, 14.5–15.6 MB;
  - copy 5–6 ms, process 0.66–0.71 s (off main);
  - footprint delta ≤ +9 MB;
  - classification present.
- **Plane anchors:** 0 in every setup.

### Gate F

- **A (mesh in RoomPlan's own session): fails.** No anchors.
- **A' (mesh after re-run): measures correctly, but its cost is too high.**
  - The step reads 30 cm in both runs.
  - It is the only setup that reached `fair` in **both** runs (93 s, 143 s). The default reached `fair` once, in
    round 2, late in a long session.
  - It is not needed, because B works.
- **B (RoomPlan's sceneDepth, no configuration change): passes on 2 runs per setup.**
  - The floor step reads 28–30 cm in all 8 scans (tape 30, ±3 cm).
  - The copy and process times are far under the limits (3 / 20 ms).
  - No thermal effect is attributable to it.
  - The ceiling step reads 10–14 cm in all 8 scans (tape 11), within ±3 cm.
- **Decision: channel B.** LV-1 samples RoomPlan's own `sceneDepth` through `RoomFrameTap`. It never re-runs or
  changes RoomPlan's configuration. LV-0c (post-scan pass) is not needed.

### Wall drift (for the RoomPlan window)

- Default 4.9 / 42.1 cm. Injected sessions 5.8 / 28.1 / 51.6 / 33.4 / 17.6 / 7.1 cm.
- The drift is **not caused by session injection**. The metric swings widely from scan to scan (processed walls
  14–29, RoomPlan re-splits walls) and cannot separate setups.
- LV-0a's 34.5 cm (custom) is within this spread.

### Other observations

- RoomPlan's own low `stairs` box for the platform is unreliable: in 6 of 8 scans it is 0.23–0.37 m high, plus a
  spurious 0.01–0.19 m box. This confirms LV-0a.
- The owner's home ceiling has a **sloped** transition. That is new milestone LV-5e. Down-facing depth bins show it
  as a spread, not a single bin. LV-1 must check slope evidence from the normal and height spread.
