# LV-5c and LV-5e — validation record

## LV-5c — diagonal ceiling step (manual)

### Automated (2026-11-10 audit, HEAD db37bec8 plus the LV-5e-m1b working tree)

| Check | Result |
|---|---|
| scene-schema tests | 189 passed |
| scene-engine tests | 1291 passed |
| API unit tests | 693 passed |
| web tests | 1394 passed, 1 skipped |
| mobile tests | 125 suites passed |
| typecheck: schema, engine, API, api-client, web, mobile | clean |
| API e2e on `keyif_roomplan_e2e` (rooms, hanging-walls, capture, rooms-opening-kind, surface-support, captured-retype) | 85 passed |
| eslint on the 41 LV-touched files | clean (one unused variable fixed in the m1b working tree) |

### Manual (owner, 2026-11-10)

- The owner read Bölüm 2 of the test page and said that drawing a diagonal step by picking two ends on the plan
  works ("o da yapılıyordu"), and treated Bölüm 2 as passed.
- The steps K1–K6 were **not** reported one by one. They are not recorded as individually passed.
- The owner's home is not an LV-5c case: its lowered ceiling meets the main ceiling along an inclined face. The tape
  acceptance case therefore belongs to LV-5e (below). LV-5c has no tape case.

### Found by the 2026-11-10 audit

- The stale-client guard (`keepStoredCeilingSteps`) compared the bounding rectangle within 1 mm, but the web editor
  sends rectangles rounded to centimetres. A stale tab would lose the step in a room whose sides are not whole
  centimetres. Fixed together with the LV-5e guards (see `LV-5e-sloped-ceiling-transition.md` §4, rev 3).
- `CornerDistanceField` in the step picker flips the reference corner once the typed distance passes half the wall,
  and the text jumps to the complement. Cosmetic; to fix with LV-5e-m2.

## LV-5e — sloped ceiling transition

Not validated yet. The web editor part (m2) is not built, so nothing can be drawn by hand.

Needed from the owner for the acceptance case (spec §7):
- which room;
- the two wall points where the slope starts at the ceiling (cm from a named corner);
- the lower side;
- the horizontal run of the slope (cm on the floor below it);
- the drop to the lowest point (cm);
- whether a flat part follows the slope (chamfer) or not (fully sloped).

Known from LV-0b: in the owner's living room the lowered ceiling is 11 cm below the main ceiling (tape), read as
10–14 cm from depth.

Acceptance: the drawn ceiling matches the tape within 1 cm at the line, the kink and the low side; 3D shows one
inclined face.

## Tape values for the owner's salon (relayed by the M9 window, 2026-11-10)

Source file, outside the repo: `/Users/ulasctmac/m9-match-data/truth/yesiltepe-tape-2026-11-10.md`.

- Floor step 30 cm. Ceiling 2.75 m on the salon side, 2.47 m on the kitchen side. Balcony-door wall to kitchen-window
  wall 9.80 m. The scans saved a room length of 9.841 m and a ceiling height of 2.64 m.
- Platform edge positions were not given.

**Open conflict on the ceiling step, to settle with the owner before any acceptance:**
- this file says 20 cm;
- the owner told the LV window 11 cm on 2026-11-09 ("pardon 11 cmmiş"), after first saying 15–20;
- the two ceiling heights give 2.75 − (0.30 + 2.47) = −0.02 m if each was measured from its own floor, that is a
  nearly level ceiling, or 0.28 m if both were measured from the salon floor;
- LV-0b depth read 10–14 cm between the two down-facing levels in all 8 scans.

**Settled by the owner, 2026-11-10:** the ceiling step measured at the step is **10–12 cm**. This agrees with the
11 cm of 2026-11-09 and with the 10–14 cm depth reading. The 20 cm in the relayed file is wrong.

**Owner, 2026-11-10, ceiling heights:** 2.47 m was measured in the kitchen (from the raised kitchen floor) and
2.75 m in the salon (from the salon floor). In absolute terms the kitchen ceiling is at 0.30 + 2.47 = 2.77 m and the
salon ceiling at 2.75 m, so the two sides are level within 2 cm. The 10–12 cm ceiling step is therefore a local
lowered part, not a difference between the two sides; where it runs is not recorded yet.

**Owner, 2026-11-10, floor step line (landmarks, no cm yet):** the step runs behind the TV unit and behind the sofa,
from the wall with the mirror to the wall with the air conditioner. It starts in line with the wall of the upward
staircase on the sofa side.

**Owner, 2026-11-10, ceiling step:** it runs along the walls and wraps the corners and edges of the room. That is
a tray ceiling: the existing whole-room ceiling frame (`ceilingFrame`, "Tavan çerçevesi"), 10–12 cm drop, with the
sloped transition of LV-5e (the owner said on 2026-11-10 that the lowered part meets the ceiling at an incline). It
is not a diagonal step line. The LV-5e acceptance case is therefore **frame + "Eğimli" (or "Tamamen eğimli")**.

Still open: the two ends of the floor step in cm from a named corner; the frame's border width and the horizontal
run of its incline.
