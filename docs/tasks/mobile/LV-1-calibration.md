# LV-1 — calibration run results (2026-11-16)

Owner's scans on the iPhone 17 Pro, demo Debug build (demo/all5 @ db3eaa6d), probe "Kot ızgarası (adım 2)", detector
off. Raw files stay in the owner's Downloads; nothing of them is in the repo (numbers only). Offline tool:
`apps/mobile/scripts/lv1/replay.py` with the LV-2a extractor (spec LV-2 §13–14). Gates: LV-1 spec §7.

## Scans

| # | Case | Duration | Result in one line |
|---|---|---|---|
| L1 | Salon (raised kitchen side 30 cm, tray ceiling) | 287 s | step 29.1–29.5 cm; registration needed the consensus gate |
| L2 | Salon again | 267 s | step 30.0–30.9 cm; same matcher error, consensus gate passes |
| L5 | Teen bedroom (flat floor, bed, desk) | 43 s | no floor region offered; bed/desk 70–76 cm kept out |
| S1 | Stair hall from the foot | ~60 s | 7 treads, interior riser 19.0 cm (σ 0.24) |
| S3 | Stair walk-up (filmed like S5) | — | 10 treads, riser ≈ 18.6 cm; RoomPlan room shifted ~1.1 m vertically |
| S5 | Stair walk-up, upper landing in view | — | interior riser 18.85 cm (σ 0.24); room shifted ~1.2 m, 13° |
L3, L4, L6, L7, S2, S4, S6, S7 were not taken (owner: salon 2 scans instead of 3; minimum set).

## Gates

| Gate | L1 | L2 | L5 | Stair |
|---|---|---|---|---|
| G-R registration | fails as specified (matcher aliasing); passes the consensus gate: 5 walls, 86 % of points, median 0.9 cm | fails as specified; consensus: 6 walls, 83 %, median 0.6 cm | passes (3 walls, median 0.7 cm) | S1 passes (rms 1.7 cm); S3/S5 fail (walk-up shifts the processed room) |
| G-N base noise (≤ 10 mm) | 8 mm | 8 mm | 8 mm | tread cells 2–5 mm |
| G-S step height (30 ± 3 cm) | 29.1–29.5 | 30.0–30.9 | — | — |
| G-S edge ends (± 10 cm) | not judged: needs the matcher fix and the owner's tape of the step line | same | — | — |
| G-F false step | — | — | passes | — |
| G-C cost | no thermal escalation reported (thermal 0–1), no interruption | same | same | same |
| G-V floor coverage (≥ 80 %) | 69 % (fails) | 63 % (fails) | 87 % | — |

## Findings

1. **On-device wall matcher aliasing** (cause of G-R): a wall's matched cluster can be a parallel wall 1.3–1.5 m away
   or a cabinet face 31 cm in front. Offline work-around: consensus gate (LV-2 §14). Fix in Swift: LV-1d (in work);
   needs a new Debug build and 1–2 verification scans.
2. **Step**: the 30 cm step is found in both salon scans within ±1 cm; region area 13.8 vs 10.3 m² (coverage);
   main edge 2.7–3.0 m long. Edge angle comparison between scans needs the matcher fix (frames differ).
3. **Ceiling**: levels 267–269 / 258–259 / 237–238 cm, repeatable within 2 cm: main ceiling over the salon, the tray
   ledge (thin perimeter strip in the salon; larger at the kitchen end), the entrance bulkhead (small area). The sloped
   edge is not separated yet (slope cells present: 1,799 in L1, 2,814 in L2).
4. **Stair**: treads are resolved cleanly (7 from the foot, 10 walking up) but the interior riser reads 18.6–19.0 cm
   in all three scans against a 20.4 cm mean from the tape (15 risers, 305.5 cm): −7 to −9 %. Under investigation
   (general vertical scale vs stair-specific); owner asked for one riser and the salon ceiling height by tape.
5. **Walk-up scans**: a single-room scan that climbs a floor shifts RoomPlan's processed room by ~1.1–1.2 m and up
   to 13° against the live frame; tread spacings stay readable, tread positions do not.
6. **RoomPlan classification is unstable**: a built-in wardrobe reported as a 3.01 m door and as storage at the same
   place (L5); two openings merged into one 2.73 m door (L2). See CAP-door-or-cabinet.md and the ClickUp task.

## Open

Owner tape: step line ends, salon ceiling in the middle, frame ledge / slope / drop, one stair riser. Matcher fix
build + verification scans. Then LV-2b/2c (on device) and LV-3 (review screen).

## Owner tape, 2026-11-16 evening (his note: "ölçümlerde biraz hata olabilir"; carpet on the floor)

| Measure | Tape | Scan | Difference |
|---|---|---|---|
| Salon, lower side, floor to main ceiling | 274–275 (tape may have leaned) | 272–273 (ceiling 267–269 above the processed floor + base offset 3.5–5) | ≈ −2 cm |
| Salon, raised side, floor to main ceiling | 243 | ≈ 243 (272.5 − 29.5 step) | ≈ 0 |
| Salon, raised side, floor to the underside of the frame | 231 | ≈ 232 (262.5 − 30) | ≈ +1 |
| Frame drop | 12–13 | 10 | −2 to −3 |
| Room length, TV-unit wall to the big mirror | 273 + 289 = 562 | processed wall w0 568 | +6 |
| Stair: first riser | 15.5 | 15.4 | −0.1 |
| Stair: floor to 2nd tread | ≈ 33 (15.5 + 18) | 34.2 | +1.2 |
| Stair: one riser ("tam 20 cm", which one not stated) | 20.0 | interior 18.2–19.3 | −0.7 to −1.8 |
| Stair width | 112.5 | RoomPlan boxes 105–110 | −2.5 to −7.5 |

Reading: no general vertical scale error (ceilings and the 30 cm step agree within ~2 cm). The earlier stair tape
(15 risers totalling 305.5 cm, each 19.5–22) conflicts with tonight's first two risers (15.5, 18): the scan's
floor-to-floor rise of 278.5 cm is the better-supported figure until the stair is re-taped; a residual of about 1 cm
per riser is possible on single risers. Frame: drop 12–13 cm (tape) vs 10 cm (scan); slope run and flat ledge width
are still to be taped. Preset defaults in LV-8d (drop 20 cm) are to be replaced by these values.

## Owner tape, second batch (2026-11-16 night)

- Salon ceiling frame: drop 13 (his "kenar ve köşelerdeki basamak"); flat ledge ("sahanlık gibi düz alan") 64 wide.
  The horizontal run of the sloped part is still to be confirmed (his "13" may be the drop again).
- Entrance lowered section: 215 from the floor to its underside; 20 below the frame's underside; depth 26.5; width 88.5
  (area 0.23 m²). Scan: a 0.26 m² patch at 237–238 above the processed floor — the area matches; the height matches
  only if the tape was taken on the raised side (215 + 30 = 245 vs ≈ 241 from the base): to confirm.
- Stair: 5th → 6th tread top 20 (scan 19.0); nosing / tread board 1 deep, 3 long; width at tread 6 114–136, at
  tread 4 114.5–140 (narrowest to widest: winder zone); winder 4: 10 at the left end, 45 at the right end; column
  round, diameter 68; "100 cm stair opening from the 1st tread" (meaning to be confirmed).

## Owner tape, third batch (2026-11-16 night) — corrections

- Salon ceiling frame: sloped part 13 horizontal, 10–12 vertical (drop); flat ledge 64. Scan drop 10: agrees.
- Salon floor step line: runs from the console to the stair's right inner wall (length to be taped; scan main edge
  2.69–2.95 m).
- Entrance: a wall hanging from the ceiling; its lower edge 215 above the floor; floor to ceiling there 245–246; hang
  26.5 deep (thickness), 88.5 wide. The scan's 0.26 m² patch at ≈ 241 above the base is the entrance CEILING (−4 to
  −5 cm), not the hanging wall's lower edge; whether the grid holds a down-facing patch near 215 is to be checked.
- Stair hall: 364 long; 114 from a wall to the start of the column. Stair entrance opening 100 wide; wall to the
  first tread 165.
- Salon floor step edge, console to the stair's inner wall: 405. Scan: main edge 2.69 m (L1, plus a 1.1 m piece at a
  different angle, observed 0.31) and 2.95 m (L2). The scan finds 66–73 % of the edge as one line; the rest is either
  unobserved (furniture, coverage 63–69 %) or bends. Whether the real edge is straight is to be confirmed.
