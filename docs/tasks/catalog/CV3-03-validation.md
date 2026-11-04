# CV3-03 validation — iPhone checks

## 03c, round 1 (2026-11-03, Low Power, 15 % battery)
Owner, iPhone Safari, perf design `01a18dcb-0356-7303-9ee3-e5ab2e32d730` (six runs), local stack 3400/5473.
- Run modules fade with the right wall: correct. But they popped out instead of following the wall transition.
- Fast pinch zoom in Low Power dropped to 13–14 fps.
- Corners, top alignment of wall units, lock: correct.
Fixed in e9af29d1 (opaque-compiled programs ignored opacity; locked-module pointerdown + hover streaming during pinch).

## 03c, round 2 (2026-11-03, e9af29d1, Wi-Fi 192.168.1.107, battery 77 %)
| Check | Result |
|---|---|
| Modules fade smoothly, in sync with the wall | pass |
| Low Power, fast pinch over modules | pass — no stutter seen; one dip to 16 fps under deliberate stress |
| Tap on locked module (one notice), no notice during pinch/orbit | pass, behaviour accepted |
| Normal mode | pass — screenshot 60 fps, p50 58.2, p10 56.8, 181 draws, 3182 tris; single dips to 48 and 44 under heavy play |

Screenshot: `evidence/cv3-03c-iphone-normal.png`.

Owner findings (open):
1. A module kept a yellow outline (warning highlight) while other items were selected; it cleared later by itself.
   The banner shows the engine's English text "There is a gap at this kitchen corner." — the new run issue codes
   have no Turkish strings.
2. The camera orbit "keeps changing" during use; Reset + zoom out restores it.

## 03c, round 2 stress (owner, same session)
Deliberate worst-case play: normal mode down to p50 ≈ 48, p10 34.8; Low Power p10 13.2. Gate (p10 ≥ 25 Low Power)
not met under stress; typical use passes. Investigating the worst-case path.

## 03d (2026-11-04, 1f2b40a2, hotspot 172.20.10.8)
Perf design now has a 1.6 m partition with two base and two wall units on its kitchen-side face (8 runs, 30 items).
| Check | Result |
|---|---|
| Partition wall units top-aligned with the room-wall units | pass |
| Partition runs stay opaque (interior walls never fade) | pass; owner asked whether interior walls should fade — see note |
| Lock on tap, one Turkish notice, no height handle | pass |
| Smooth fade of room-wall runs (re-check) | pass |
| General look | pass |

Note: interior walls never fading is existing editor behaviour (RoomShell). In the P3 home model
(renoda-roomplan P3-0-home-model.md) walls between rooms are each room's own perimeter wall, so they fade like
today's room walls and their runs fade with them. "Interior wall" stays a partition inside one room; P3-4 decides
whether such a partition makes a separate room. No change needed now.

CV3-03 closed on the owner's phone test.
