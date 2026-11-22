# LV-6p input: the owner's stair, scans and tape (from kot-plan, 2026-11-17)

Source: the kot-plan window's LV-1 calibration session (2026-11-16); analysis and per-scan outputs stay with kot-plan
(`docs/tasks/mobile/LV-1-calibration.md` on `feature/lv-next`). Raw scans are the owner's files on his Mac (personal exception:
read in place, never copied into a repo); no per-cell data here.

## Stair (floor 1 -> 2, U with winders, 15 risers confirmed by the owner)
- Tape (owner: "ölçümlerde biraz hata olabilir"): first riser 15.5 cm, floor -> 2nd tread top ~33 cm, tread 5 top -> tread 6 top 20.0 cm.
  Width 112.5 cm; at tread 6 114-136, at tread 4 114.5-140 (winder zone); winder 4: 10 cm at the left end, 45 cm at the right.
  Nosing 1 cm deep. Round column, diameter 68. Hall 364 long; wall to column 114; stair entrance opening 100 wide; wall to first tread 165.
- Earlier tape (P3-1): floor-to-floor 305.5, risers "19.5-22": **in doubt** (conflicts with the scans and with 15.5 + 18 at the bottom).
- Scans merged (S1 foot, S3/S5 walk-up): 15 risers, floor-to-floor **278.5 cm**; first riser 15.5 (matches tape), interior risers
  18.5-19.3 (sigma 0.24 per scan). Treads seen from the foot vs from above differ by 0.1-0.4 cm.
- Not a general vertical scale error: salon ceilings and the 30 cm floor step agree with tape within ~2 cm; RoomPlan wall heights vs depth
  ceilings agree within 2-4 % in every room.
- RoomPlan stairs objects: one box from the foot (S1); three boxes (lower flight, turn, upper) in walk-up scans. Box height / treads is
  not decisive for the riser.
- **Trust:** tread spacings (all scans) and S1 positions (registration rms 1.7 cm). **Do not trust** tread positions from walk-up scans:
  RoomPlan's processed room moves 1.1-1.2 m vertically and up to 13 degrees when the scanner climbs. LV-6p must register a stair from a foot
  scan, or use walk-up observations in the live frame only.

## Consequences for LV-6p (stair from scan)
1. Input frame: the foot scan's processed frame for positions; walk-up scans contribute spacing (rise/going statistics) only.
2. Merge RoomPlan's split stair boxes (lower/turn/upper) into one stair by the U-turn geometry before fitting.
3. Riser model: a distinct first riser plus a constant interior riser; floor-to-floor from the scan, not from the old 305.5 tape.
4. Winders: going varies 10 -> 45 cm across a winder; the existing winder model must take the inner/outer going from the turn box.
5. Open: the owner re-tapes floor-to-floor once (sum of risers 1-15) before the constants are fixed.
