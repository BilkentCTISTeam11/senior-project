# M9-1a fixes — parts A (suggestion logic) and B (review UX)

Status: rev 2, 2026-11-07, after the architect review. The owner approved fixes 1–9 after run (a)
(`M9-1a-verification.md` §4a). This spec covers fixes 1, 2, 4, 6 and 8 plus the offline-save message.
- Fix 3 (more classes) is cut down: see A4.
- Fix 5 (training data) goes to the retrain.
- Fix 7 (post-processing time) is part D and fix 9 (curtain layers) part C. Both are separate.

Evidence: raw scan 1794066803505-… (living room + kitchen, 240.9 s); the owner's findings and the video ground truth in
the verification doc. Baseline: 32 suggestions at review, at least 18 of them wrong; 40/40 marks (limit hit); 15 mirror
marks (1 real).

Paths are under `apps/mobile/`; RDM = `modules/capabilities/ios/RoomDetectorMath.swift`.

## A. Suggestion logic

### A0. Contract (JS → native)
- `detectorClassesJSON` (`src/capture/detectorClasses.ts`) gains per-class `glassProne?: boolean` and a top-level map
  of per-key caps.
- The payload stays an array for backward compatibility. The key caps travel in a new native option `detectorKeyLimits`
  (JSON `{ [captureKey]: number }`), alongside the existing `detectorClasses`.
- `RoomDetectorClass` gains `var glassProne: Bool? = nil`. Decode the new fields leniently: a wrong type means
  "absent". It must never make `detectorClassesFromJSON` return nil, which would switch the detector off.
- The key-limit map is parsed separately. Each value is clamped to [1, 40]; NaN, missing or wrong-typed values mean
  "default 6".
- Jest asserts that the classes JSON stays well under 64 KB, at about 12 KB today.
- The raw-scan `settings` gains `keyLimits` (the effective map) and `glassProneClasses`. Numbers and strings only.

### A1. Glass is not a mirror (fix 1)
- **Data path.**
  - `RoomCaptureHost` builds `liveOpenings: [RoomOpeningSnapshot]` next to `liveWalls`, in both freeze paths
    (`RoomCaptureHost.swift` ~412 and ~419). Source: `CapturedRoom.windows`, `.doors` and `.openings`.
  - Each entry holds the centre, yaw, width, height and `parentIdentifier` when present.
  - Thread it through `RoomDetector.snapshot(…)` and `detectorMarkReasons(…, liveOpenings: [RoomOpeningSnapshot] = [])`.
    The default keeps existing tests compiling.
  - Read only: RoomDocument openings and their ids are untouched.
- **Rule** inside the resolved-surface branch of `detectorMarkReasons`, after `detectorSurfaceHit` resolves the live
  wall and before the duplicate test:
  - Scope: a wall cluster whose class has `glassProne`.
  - Openings on that wall: those whose `parentIdentifier` equals the wall id, or, without a parent, whose centre lies
    ≤ 0.3 m from the wall plane with a facing that matches modulo π.
  - Project each opening into wall-local coordinates with the same basis as `detectorSurfaceHit`:
    x = dot(p − c, (n.z, 0, −n.x)), y = p.y − c.y.
  - If the cluster's local point lies inside an opening rectangle expanded by 0.10 m, the reason is `opening`.
  - An `opening` cluster never enters `kept`, so it cannot suppress a real neighbour.
- `glassProne: true` for `mirror`, `painting_frame`, `air_conditioner` and `chandelier`. Chandelier is included because
  the transom reflects the dining chandelier.
- Live RoomPlan sometimes misses or shifts openings; with no opening the rule simply does not fire. Debug stats gain
  `liveOpenings` (count) and `openingRejected` (count), so a run that missed the door can be explained.

### A2. Per-key cap (fix 2)
- The global limit stays 40. Each capture key takes at most its cap: default 6, `lighting.spotlight` 20. Several
  classes share a key (`spotlight` and `surface_spotlight` → `lighting.spotlight`), so the cap is per key, not per class.
- Order inside the resolved branch: `opening` → duplicate test → **key cap** → global slot.
  - A cluster over its key's cap gets `keyLimit`. It enters `kept`, as `limit` does today, so a nearby lower cluster
    of another class is still treated as its duplicate.
  - It takes no global slot.
- Manual marks hold global slots first (unchanged) but do **not** count towards key caps.
- Global `limit` has priority over `keyLimit` when both apply, so today's `limit` semantics hold.

### A3. Cross-class duplicates (fix 4)
- One ranking function `detectorRank(cluster) = maxScore × min(n, 10)`; ties keep input order. Use it in
  `detectorMarkReasons` and in `RoomDetector.snapshot` (which today sorts by `maxScore` separately), so the row order and
  the mark order match.
- A cross-class duplicate needs the existing same-surface radius **and** one of:
  - (a) the same taxonomy family (`detectorKeyFamily`);
  - (b) for wall clusters only, the wall-local boxes (position ± size/2) overlap with IoU ≥ 0.5.
  - Floor and ceiling clusters use (a) only: their size is an image box, not a plan footprint.
- Known effects:
  - The water dispenser (`utilities`) vs freezer (`appliances`) are no longer merged.
  - `decor` covers mirror, wall art, plant and room divider, so these still merge with each other.
  - The ceiling-lamp vs chandelier test (RoomDetectorTests.swift ~152) stays a duplicate (same `lighting` family);
    re-check it.

### A4. More classes (fix 3) — cut down
The registry gives `appliances.small`, `kitchen.sink` and `textiles.cushion` only the SURFACE anchor. The detector only
reaches FLOOR, WALL and CEILING (`placementAllows`, SurfacePlacement.swift ~52), so no cluster is ever made. That is why
`small_appliance` had 15 raw detections and no cluster.
- **Decision: no change in this part.** Sink, cushion, small appliances and decoration move to the M9-1a+ "Bu ne?" /
  SURFACE-placement track: a counter- or seat-height heuristic on a floor or furniture hit, which needs its own design.
- Note: `decor.plant` works today only through its FLOOR anchor.
- `water_dispenser` is mapped already. A3 lets it through.

### A5. Per-key sizes and wall merge (fix 8)
**Sizes** (JS only: `src/capture/markDefaults.ts`, used by `normalizeCapture`; no native change).
- Each listed key gets its own default and per-side min/max for the measured sides, applied through the existing
  `fit()` (floor 0.05 m). Heights stay capped by the ceiling.
- Unlisted keys and `FLAT_DETECTED_KEYS` (rug, ceiling, spotlight, track) keep today's behaviour.
- Values in metres:

| key | default w × d × h | measured range |
|---|---|---|
| decor.plant | 0.5 × 0.5 × 1.0 | w 0.15–1.5, h 0.2–2.8 |
| decor.mirror (WALL) | 0.6 × 0.03 × 0.9 | w 0.2–3.0, h 0.2–2.5 |
| decor.mirror (FLOOR) | 0.6 × 0.05 × 1.6 | w 0.3–1.0, h 0.5–2.2 |
| decor.wall_art | 0.6 × 0.03 × 0.5 | w 0.1–3.0, h 0.1–2.0 |
| appliances.range_hood | 0.6 × 0.45 × 0.6 | w 0.4–1.5, h 0.1–1.2 |
| textiles.curtain | 1.4 × 0.15 × 2.4 | w 0.4–4.0, h 1.0–3.2 |
| climate.air_conditioner (WALL) | 0.9 × 0.25 × 0.3 | w 0.5–1.4, h 0.2–0.5 |
| climate.air_conditioner (FLOOR) | 0.5 × 0.4 × 1.7 | w 0.3–0.8, h 0.5–1.8 |
| climate.radiator | 1.0 × 0.1 × 0.6 | w 0.3–2.5, h 0.2–1.0 |
| lighting.chandelier | 0.6 × 0.6 × 0.6 | w 0.25–1.5, h 0.2–1.5 |

**Wall merge** (native, in `detectorMarkReasons`, before the global slot is taken):
- Only for wall clusters of box-like keys: mirror, wall_art, curtain, radiator, range_hood. Lamps and spots are never
  merged.
- Candidates are clusters of the same key on the same **resolved** live wall (`hit.surfaceId`). Their local rectangles
  overlap, or the gap is ≤ 0.10 m.
- Eligible clusters merge. A fragment that failed only `observations` or `score` joins when the merged n ≥ 3 and the
  merged maxScore ≥ the class threshold. A fragment that failed for any other reason does not join.
- The merged mark is the union rectangle: its position is the rectangle centre on the wall and its size the union size.
  Its n is the sum, its maxScore the max, and its view the n-weighted mean. These are carried by override fields on
  `DetectorCluster` (`merged: Bool`, `mergedFrom: Int`, overridden `position`, `size` and `view`), used by
  `detectorRoomMark` and `eligible`. Absorbed clusters get reason `merged`.
- A merged mark takes one global slot and one key-cap slot.
- Accepted risk: two real mirrors hung ≤ 10 cm apart become one box; the user can split them in the editor later.

### A6. Debug output
New reasons: `opening`, `keyLimit`, `merged`. Merged clusters carry `mergedFrom`. Stats gain `liveOpenings` and
`openingRejected`. Every value stays a finite number or a short string; the whitelist in RDM ~371 already passes these.
Numbers only (CON-12; the test-phase carve-out does not apply to M9-1a).

## B. Review screen (`src/app/rooms/capture-review.tsx`, `src/capture/ObjectCorrections.tsx`)

### B1. Tap a suggestion → highlight its box (fix 6)
- New state `focusedSuggestion`, keyed by the row's `objectKey` (indices shift on add or remove). It is separate from
  `selectedObject`, which opens `ObjectEditor` and blocks Save.
- `highlightObjectId = focusedSuggestion ?? selectedObject`. `selectObject` clears `focusedSuggestion`; adding or
  removing the focused row clears it. Save is **not** disabled by a focused suggestion.
- Tapping a row toggles focus. The row is a toggle (`accessibilityState.selected`), and focus is announced
  ("{{item}} planda gösteriliyor").
  - Ekle / Kaldır keep working.
  - The existing focus-move logic in `act()` stays separate.
- `FloorPlanCanvas` already draws the 4 px copper selection. New: a selected **wall** item is drawn as a 6 px segment on
  its wall line, its own width long, because its footprint is too thin to see.
- If the plan is above the fold, scroll it into view when a row is focused.
- The row already shows the size. Add the surface label (yer / duvar / tavan) in TR and EN.

### B2. Offline save message
- The save call (`capture-review.tsx` ~226) has `.catch(() => toast.show(t('common.error')))`. When the error is a
  network failure (the fetch threw, so there is no HTTP response), show a new string instead: TR "İnternet bağlantısı
  yok. Tarama telefonda duruyor; bağlanınca tekrar kaydet." and EN equivalent.
- HTTP errors keep today's message. Verify the review state survives (test).

## C. After the 2026-11-08 re-scan (rev 3 — owner: "sıradaki işlere devam edelim")

Evidence: `M9-1a-verification.md` §4b (owner's editor review of raw scan `1794122979885-…`). Each item is checked with
the replay harness on both raw scans (11-07 and 11-08) before any phone run.

### C1. Per-key caps and two disabled classes (JS only)
- `DETECTOR_KEY_LIMITS`: `decor.plant` 16 (16 real plants; 6 more were lost to the default cap 6), `textiles.curtain` 10.
- `freezer` and `ceiling_fan` map to `null` in `DETECTOR_CLASSES` (no suggestion; raw rows still recorded). Both were
  false in every case of both scans (kitchen cabinet → freezer; troffers / door chandelier → ceiling fan). Their entries
  in `DETECTOR_KEY_LIMITS` and `DETECTOR_THRESHOLDS` go. A `null` class is never fused into a mark cluster, so it no
  longer absorbs a water dispenser as a cross-class duplicate. Re-enable after the etiketleme retrain.
- The global mark limit stays 40.

### C2. Eligible members set the merge extent (Swift, `detectorMergeWallBoxes`) — as implemented after review
The 220 × 120 cm mirror merged to 2.93 × 2.19 m: weak fragments (n 1–2, below the mirror threshold) chained the union
outwards; the eligible members alone span 1.23 m. A relative growth cap was rejected in review (two equal halves are
already ~2.1×). Rule: when a connected component has eligible ("whole") members, a weak fragment joins only if its rect
lies inside the wholes' union ± the 0.10 m gap; connectivity is then rebuilt without the dropped fragments, so two wholes
joined only through one stay apart. A component of weak fragments only keeps the old rule (per-key union cap).
Raw-scan rows of a merged cluster now carry `lead` (its own n, size, position; fit-applied) so a replay can rebuild the
merge — the 11-08 scan cannot verify C2 because the lead row already held the merged size.

### C3. Reflections (Swift, `detectorMarkPlan`) — as implemented after review
`decor.mirror` clusters are visited first (rank order within each group). A `decor.wall_art` wall cluster whose
wall-local centre lies inside the box (merged box included) of a mirror that took a slot, on the same live wall, is
`reflection`: checked after `opening`, before `duplicate`, never kept, takes no slot. Other keys (radiator, AC, TV) are
not affected. Side effect: a mirror now wins a cross-class duplicate against a higher-ranked non-mirror box.
Stat `reflectionRejected`. The global mark limit is `detectorMarkLimit = 60` (was 40) in the plan, the host's
`prefix` and the settings log; the API object cap (150) drops detected objects first.

### C4. Detected floor/ceiling marks far outside the room (JS, `normalizeCapture`)
`clampPoint` pulls any point outside the floor polygon onto the boundary. A chandelier detected ~2 m beyond the
entrance door was pulled to the door wall (owner: "kapı önünde 2 avize"). For `origin: 'detected'` FLOOR and CEILING
marks only: if the point is more than 0.5 m outside the polygon, drop it (counted in `DETECTED_DROPPED`); within 0.5 m
the clamp stays. Manual marks and WALL marks are unchanged.

### C tests
- JS: caps and null mappings; normalizer drops a detected ceiling mark 0.6 m outside, keeps one 0.4 m outside
  (clamped) and keeps a manual one 2 m outside (clamped).
- Swift: merge refused when a side would exceed 1.5 × the largest member; mirror-inside reflection; a wall art next to
  (not inside) a mirror stays; the reflection does not apply across walls.
- Replay both scans: no wall art inside a kept mirror; plants ≥ 10; no global `limit` rejections at 60.
- Replay result 2026-11-08: plants 6 → 11, curtains 6 → 10, wall art 6 → 3 (1 reflection), freezer/fan 0, limit 0;
  mirrors stay 3 (one is wall art on the console — training).

### C out of scope (later)
Wall-item shifts from missing interior walls (re-test after main's RoomPlan merge), floor-item drift (plants), rugs,
cushions, spotlight recall, TV upper module (training), RoomPlan cabinets and stairs.

## Tests
**Swift** (`modules/capabilities/tests/RoomDetectorTests.swift`):
- A1:
  - inside and outside the expanded rectangle;
  - an opening on a different wall at the same world point;
  - no openings;
  - non-finite or zero-size opening dims, which must be ignored;
  - an `opening` cluster not suppressing its neighbour.
- A2:
  - the key cap does not consume global slots;
  - a manual mark of the same key does not count;
  - 40 manual marks, then `limit` over `keyLimit`;
  - two classes sharing one key.
- A3:
  - same and different family;
  - the wall IoU path;
  - floor clusters ignoring IoU;
  - the `detectorRank` order and its tie stability;
  - the existing lamp/chandelier test re-checked.
- A5 merge:
  - three boxes into one;
  - a gap of exactly 0.10 m;
  - different first-observation ids resolving to the same live wall;
  - fragment rescue rules;
  - the merged mark through `detectorRoomMark`.
- Backward compatibility:
  - old classes JSON without the new fields gives today's reasons;
  - a wrong-typed `glassProne` or key limit does not disable the detector.

**Jest:**
- `detectorClassesJSON` fields and byte size;
- `detectedMarkSize` ranges per listed key, both anchors where listed;
- B1: Save enabled while a suggestion is focused; focus survives removing another row; focus cleared on removing the
  focused row;
- B2: network error message vs HTTP error message.

**Replay** (scratch script, not shipped): apply A2, A3 (wall IoU and family) and the A5 merge to the clusters in raw scan
1794066803505-… and print before/after counts per key. The raw scan has no live openings, so A1 is checked on the phone.

## Out of scope
- SURFACE-anchored detection (sink, cushion, small appliances, decoration), the "Bu ne?" prompt;
- new registry keys (pipes, sockets, trash can);
- curtain layers (C);
- post-processing profiling (D);
- the retrain;
- the catalogue match (M9-1b).

## Phone check after implementation
Re-scan the same living room and kitchen, flag on, ANE. Targets, against the ground truth in the verification doc:
- mirrors ≤ 2;
- no AC or mirror inside the balcony door (if `liveOpenings` > 0);
- the water dispenser suggested;
- the 220 cm mirror as one box;
- the plant box ≥ 1.8 m tall;
- the hood ≥ 50 cm wide;
- curtains ≥ 1 m tall;
- false suggestions ≤ 9.
