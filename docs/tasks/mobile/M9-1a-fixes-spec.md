# M9-1a fixes — parts A (suggestion logic) and B (review UX)

Status: draft for architect review, 2026-11-07. The owner approved fixes 1–9 after run (a)
(`M9-1a-verification.md` §4a). This spec covers fixes 1, 2, 3, 4, 6 and 8 plus the offline-save message.
Fix 5 (training data) goes to the retrain. Fix 7 (post-processing time) is part D, fix 9 (curtain layers) part C;
both are separate.

Evidence: raw scan 1794066803505-… (living room + kitchen, 240.9 s), the owner's findings and the video ground truth in
the verification doc. Baseline: 32 suggestions reached review, at least 18 of them wrong; 40/40 marks (limit hit); 15
marks were mirrors (1 real).

## A. Suggestion logic (native `RoomDetectorMath.swift` / `RoomDetector.swift` / `RoomCaptureHost.swift`, JS `detectorClasses.ts` / `markDefaults.ts`)

### A1. Glass is not a mirror (fix 1)
- New reason `opening`, checked after `surface` and before the duplicate pass. A **wall** cluster of a glass-prone class
  is rejected when its fused position projects inside a live RoomPlan window, door or opening on the same wall. The
  opening rectangle is expanded by 10 cm on each side. Glass-prone classes: `mirror`, `painting_frame`,
  `air_conditioner`, `chandelier`. Chandelier is included because the balcony transom reflects the dining chandelier.
- The class list is data: a new `glassProne: true` flag per class in `detectorClassesJSON`, so it can be tuned without
  native changes.
- Live openings: `RoomCaptureHost` already freezes the live room for `liveWalls`. Add `liveOpenings` the same way, from
  `CapturedRoom.windows/doors/openings`: centre, yaw, width, height and the parent wall id when RoomPlan gives one; else
  the nearest wall within 0.3 m. Read only: RoomDocument openings and their ids are not touched (roomplan was told).
- No live openings (RoomPlan found none): the rule is skipped and the reason never fires.

### A2. Per-key budget (fix 2)
- The global limit stays at 40, but a single capture key may take at most `maxMarks` slots (default 6).
  `lighting.spotlight` gets 20: the living room has 13 spots plus about 6 in the kitchen.
- A cluster that would exceed its key's cap gets reason `keyLimit`. It takes no global slot, so later keys still fit.
- Per-class `maxMarks` comes from `detectorClassesJSON`; native clamps it to [1, 40].

### A3. Cross-class duplicates (fix 4)
- Today a lower-scoring eligible cluster on the same surface within the cluster radius of a kept one becomes
  `duplicate`, whatever its class. That merged the water dispenser (0.74) into a false freezer.
- New rule: the cross-class duplicate pass applies only when both keys are in the same taxonomy family
  (`detectorKeyFamily`), or when the two clusters' median boxes overlap with IoU ≥ 0.5 in the surface plane (wall:
  local x/y; floor and ceiling: x/z).
- The kept one is the cluster with the higher `maxScore × min(n, 10)`, not `maxScore` alone. The visiting order changes
  accordingly; ties keep input order.

### A4. More classes suggestable (fix 3)
Map these classes, now null, to existing registry keys, each with its own threshold:

| cls | key | threshold | maxMarks |
|---|---|---|---|
| `sink` | `kitchen.sink` | 0.8 | 2 |
| `cushion` | `textiles.cushion` | 0.8 | 8 |
| `small_appliance` | `appliances.small` (already mapped) | 0.75 | 8 |
| `trash_can` | none in the registry; stays null | — | — |
| `decoration` | stays null (no key; candidate for the M9-1a+ "Bu ne?" prompt) | — | — |

- `small_appliance` had 15 raw detections but no cluster. The implementer must find out why (placement score,
  surface, or anchors) and report it. The fix must not lower the 0.5 placement score globally.
- Cushions sit on sofas: check `textiles.cushion` allowed anchors. If SURFACE is not reachable from the detector's
  surface hit (floor/wall/ceiling only), keep cushion null and report it rather than force a FLOOR anchor.

### A5. Per-class sizes (fix 8)
- Replace the generic fallback in `markSize` / `detectedMarkSize` with per-key defaults and ranges for every suggestable
  key: `{ default: [w, d, h], min: [w, h], max: [w, h] }`. The measured sides are clamped to the key's range, not to
  ×0.5–×2 of the default. Proposed values, in metres:

| key | default w × d × h | measured range (w, h) |
|---|---|---|
| decor.plant | 0.5 × 0.5 × 1.0 | w 0.15–1.5, h 0.2–2.8 |
| decor.mirror | 0.6 × 0.03 × 0.9 | w 0.2–3.0, h 0.2–2.5 |
| decor.wall_art | 0.6 × 0.03 × 0.5 | w 0.1–3.0, h 0.1–2.0 |
| appliances.range_hood | 0.6 × 0.45 × 0.6 | w 0.4–1.5, h 0.1–1.2 |
| textiles.curtain | 1.4 × 0.15 × 2.4 | w 0.4–4.0, h 0.4–3.2 |
| climate.air_conditioner | 0.9 × 0.25 × 0.3 | w 0.5–1.4, h 0.2–0.5 |
| climate.radiator | 1.0 × 0.1 × 0.6 | w 0.3–2.5, h 0.2–1.0 |
| lighting.chandelier | 0.6 × 0.6 × 0.6 | w 0.25–1.5, h 0.2–1.5 |
| kitchen.sink | 0.8 × 0.5 × 0.2 | w 0.35–1.5 |
| textiles.cushion | 0.45 × 0.15 × 0.45 | w 0.25–0.8, h 0.25–0.8 |
| appliances.small | 0.25 × 0.25 × 0.3 | w 0.1–0.6, h 0.1–0.6 |

  Unlisted keys keep today's behaviour, so the change is bounded. Heights are still capped by the ceiling.
- **Merge touching boxes of the same key on one wall.** After fusing, two wall clusters with the same key on the same
  live wall merge into one mark when their local rectangles overlap or the gap between them is ≤ 10 cm. The merged
  rectangle is their union, its score the max and its n the sum. Case: the 220 cm mirror came out as 3 boxes. Merged
  marks are capped by the key's range above.
- Curtains: the measured width is today often the gathered panel. With the 0.4 m minimum, narrow side panels survive.
  Layer and rod work is part C.

### A6. Debug output
`placementDebug` / clusters gain the new reasons (`opening`, `keyLimit`) and, for merged marks, `mergedFrom: n`. The raw
scan stays numbers only (CON-12 wording unchanged; the test-phase carve-out does not apply to M9-1a).

## B. Review screen (`capture-review.tsx`, `ObjectCorrections.tsx`, suggestion list)

### B1. Tap a suggestion → highlight its box (fix 6)
- Tapping a row in "Önerilen eşyalar" selects that suggestion. The review plan (`FloorPlanCanvas`) draws its footprint
  with the selection style (4 px copper) and scrolls or pans the plan so it is visible. A second tap, or another row,
  moves the selection.
- Wall items have a thin footprint. Draw the selected wall item as a short thick segment on its wall line, so it can be
  seen in plan.
- The row shows the size (`w × h` in cm) and the surface (yer / duvar / tavan), so the owner can judge it without the
  editor.
- Accessibility: the row is a toggle (`accessibilityState.selected`). Selection is announced ("{{item}} planda
  gösteriliyor"). Ekle / Kaldır keep working while a row is selected.
- `capture-review` currently disables Save while an object is selected (`selectedObject !== null`). A selected
  suggestion must not block Save.

### B2. Offline save message
- `POST /rooms/capture` failing on a network error (no response) shows "İnternet bağlantısı yok. Tarama telefonda
  duruyor; bağlanınca tekrar kaydet." in place of the generic error. The review state is kept (it is already kept today;
  verify). Other errors keep today's message.

## Tests
- Swift unit tests (`RoomDetectorTests.swift`):
  - A1: inside/outside an expanded opening, no openings, wrong wall;
  - A2: the per-key cap does not consume global slots;
  - A3: same family vs different family, IoU path, `score×n` order;
  - A5: merging adjacent and gapped boxes, union and caps.
- Jest:
  - `detectorClassesJSON` carries `glassProne` and `maxMarks`;
  - the `detectedMarkSize` ranges for each listed key;
  - the B1 selection and highlight, Save enabled while selected;
  - B2 offline message.
- Replay check: write a small script that runs the A-rules over the clusters in raw scan 1794066803505-…. The raw scan has
  clusters but not the live openings, so A1 is checked on the phone. Report the before/after count per key.

## Out of scope
New registry keys (pipes, sockets, trash can), curtain layers (C), post-processing profiling (D), the retrain, catalogue
match (M9-1b).

## Phone check after implementation
Re-scan the same living room and kitchen, flag on, ANE. Targets, against the ground truth in the verification doc:
- mirrors ≤ 2;
- no AC or mirror inside the balcony door;
- the water dispenser suggested;
- the 220 cm mirror as one box;
- the plant ≥ 1.8 m;
- the hood ≥ 50 cm wide;
- false suggestions halved (≤ 9).
