# AI-31 rule candidates from the 2026-11-24 rating round

Source: the rating page (https://claude.ai/artifact/RXMbR8ds5VUTShYnYS1NfZ, db collection `ratings`).
Bench runs: `ai31-shadow4` / `ai31-active4` (commit a3d3f606, `AI_SEATING_GROUPS=true`).

Who rated:
- The owner rated s31-1..7 on the page.
- A Sonnet session, on the owner's instruction, rated the other 13 scenes as an interior designer (written to the store in one batch). The owner reviewed them and accepted them as input.

## Totals

| Rating | Scenes |
|---|---|
| direct-use (14) | s31-1, s31-2, s31-4, s31-5, s31-6, s31-7, h31-1, h31-5, a-narrow, b-owner, a-capture-1..4 |
| small-fix (5) | s31-3, h31-2, h31-3, a-capture-8, b-partly-furnished |
| unusable (1) | h31-4 |

The two scenes the new rules changed most were both rated direct-use:
- s31-5: the TV moved off the window because of glare.
- a-narrow: the glare-driven layout.

## Defect outside the rules (priority)

**P1. Open-plan rooms with both a dining group and a seating group (h31-4, was unusable). IMPLEMENTED (T7, owner option a, inside AI-31).**
- What the record showed before:
  - The seating plan fell back with `MIXED_GROUPS`, so today's solver placed everything.
  - It moved the TV to the north-west corner at (0.21, 0.70), facing east.
  - The sofa ended up at the south end at (1.5, 6.53), about 6 m away, viewing the screen at about 77°.
  - The input was coherent: the TV at the south end faced the sofa.
- This was not caused by an AI-31 rule. It was the AI-29 gap ("the dining generator falls back with MIXED_GROUPS when sofas are also requested").
- Fix: (a), the keep-input gate per group, plus committing the best candidate of a group whose input does not qualify (`mixedGroupsGate`, see T7 in `AI-31-design-rules-spec.md`). Two supporting changes were needed: a seat 0.25-0.30 m from the coffee table is now a soft cost (`seatTableTight`) for an existing layout instead of making it unscorable (the h31-4 input has 0.289 m), and the seating plan ignores `NEEDS_SECOND_ZONE` in a mixed room.
- Result on h31-4: shadow keeps the seating and dining input (TV at the south end facing the sofa). Active keeps the dining input and commits the seating group as a glare move (TV on the east wall, facing the sofa, under 3.5 m). No other bench scene changed. Rating of the new layout: to be re-rated by the owner.
- (b), generating the two zones in sequence, was not needed.

## New rule candidates

Each candidate is listed with its existing coverage in the inventory (`AI-31-rule-inventory.md`).

| # | Candidate | Evidence | Existing coverage | Proposed form |
|---|---|---|---|---|
| C1 | The coffee table belongs between the main seat and the focal (TV). It must not drift toward another group's zone. | s31-3 (owner): "sehpa televizyon ve masa arasına gelebilir, orada mantıksız durmuş" ("the coffee table could go between the TV and the table; it looks illogical there") | Coffee gap 0.35-0.50 m is measured. Coffee table position on the seat-focal axis: none. | `seating.coffeeOnAxis`: lateral offset of the coffee table from the seat-TV axis, plus overlap with a foreign zone (`zones.ts`) as a cost. |
| C2 | The rug carries the front legs of every seat in the group. | a-capture-1..4 and b-owner: the rug leaves the west sofa 0.6 m outside. a-capture-8: armchairs half on the rug. | `rugRule` (AI-29): size and placement. Per-seat coverage: partial. | `seating.rugCoversSeats`: share of each seat's front edge on the rug. Also closes the open `rugRule` gate-signal gap. |
| C3 | A floor lamp serves a reading seat, within about 0.6 m of an armchair. | b-partly-furnished: lamp 2.5 m from the armchair. | Lighting rules: MISSING in the inventory. | `lighting.readingLamp`: distance from a floor lamp to the nearest armchair/sofa end. |
| C4 | A dining table does not touch a wall, especially an inner corner. A circulation lane is needed on the free sides. | h31-2: table edge at 0 cm from the L corner, chairs 16 cm from the wall. | Pullout (dining) is DONE for chair sides. Table end to wall: partial. | Extend the dining clearance: at least 0.6 m between a table end and the wall, unless the table is deliberately set against the wall (bench or small table). |
| C5 | All seats in a group face the focal within 30°. | a-capture-8: north armchair at about 60°. | `seating.focalAngle` (AI-28 measurement, cohesion best seat). Per-seat cost: partial. | Penalise the worst seat, not only the best one. |
| C6 | With glare left over after every TV wall was tried, the explanation recommends a blind or curtain. | h31-3 (54 %, no other wall), a-narrow (20 %), a-capture-8 (20 %). | `tv.screenGlare` explain text names the share only. | Explain text: when glare >= 0.2 and no move happened, add the advice "pencereye stor/perde" ("a blind or curtain on the window"). Text only, no cost. |

## Not rule changes (accepted as is)

- **a-narrow.** The TV-sofa distance of 1.4 m is short. In a 2.8 m wide room it is accepted.
- **h31-5.** Coffee-table gaps of 35 cm are within the 0.35-0.50 m band.
- **h31-3.** Keeping the input means 54 % glare remains. The reviewer agrees that no other wall can take the TV (door on the west wall, window on the east). C6 covers the user-facing part.

## Suggested order

1. P1: decide and implement. It is the only unusable result.
2. C1 and C2: seating composition. The owner's own reason supports C1, and four scenes support C2.
3. C6: text only, cheap.
4. C4 and C5.
5. C3: needs lighting categories in the solver.

## Round 2 (2026-11-25, after C1-C6)

Owner question on h31-2: should the table stand by the window rather than near the kitchen? Both are sound designs (daylight and view against a short serving route), so this is a preference, not a rule violation.

| # | Candidate | Evidence | Proposed form |
|---|---|---|---|
| C7 | A dining table near a window gets daylight. | h31-2: the input had the table by the west window; the generator moves it toward the kitchen (servingPath, owner D1) and the free-floor centre (`centring`). | `dining.daylight`: small cost for the distance from the table to the nearest window. Probe 2026-11-25 (real scorer, 5 cm grid): no valid layout with the table against the window (x <= 1.3: pull-out blocked by the south wall at z 4.8 or walkway < 0.6 m). Window-latitude layouts are valid only with the table end 0.55-1.2 m from the window wall, at +0.6 to +4.8 points; the cheapest, (2.0, 2.85) at +0.62, is the flush-end layout the owner rated worse. A daylight term would therefore bring back a rejected or a cramped layout in h31-2. Parked until a scene with a roomy window spot supports it. |
| C8 | When two good layouts differ in kind (for example "by the window" against "near the kitchen") and score close, show both to the user instead of picking one. | Owner on h31-2: "kararsız kalıyorum" ("I can't decide"). An interior designer would ask how the household lives. | Assistant/UI work: the proposal card offers two named alternatives. Needs a check of what `DesignCards` / `ApplyFooter` support today. Not a scene-engine rule. |
| C9 | `tv.screenGlare` judges every seat of the group, not only the main seat. | a-capture-8 (C5 round): the TV faces the east window and an armchair with its back to the window may see glare, but the rule passes. | Extend the glare measure to every seat facing the screen (worst seat or weighted sum). |

Probe side finding (to check): with `dining.tableClearance` active, some poses that `evaluateDiningLayout` scores valid are never emitted by `diningArchetypesWithReasons` (h31-2: (2.0, 2.85) and (2.0, 2.25), both present when only `servingPath` is on). Possibly a pool or dedupe quirk.
