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
