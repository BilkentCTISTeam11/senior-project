# Handoff: interior-architect rules for the AI room designer

Interior Architect agent → AI window, 2026-11-04. keyif-ai read at `248ba431` (unchanged); paths relative to it.
Source: `renoda-roomplan/docs/agents/interior-architect.md`.

## 1. Summary and constraints

Owner-approved (2026-11-04): a condensed Interior Architect in the Haiku designer. Under "Haiku decides, code executes" most rules become
**solver** numbers and score keys; only a short **prompt section** reaches Haiku. It also feeds AI-20 step 2 but does not wait for it.

Constraints:
- **No budget means ideal; price is never a criterion.** With a budget, choose the same way; the downgrade runs only when the total is
  over the budget (AI-14 D1 and the 2026-11-02 update).
- **One curtain per window** (AI-14 D3; `apps/api/src/ai/propose/slots.ts:261`).
- **North = top of the plan** (AI-14 D2; `stages/relations.ts:258`).
- **A TV under a window is accepted**, but the curtain strip wins (AI-19).
- **Schema limits** (`apps/api/src/ai/provider-schema.ts:16-17`): ≤16 unions, ≤10 optional properties, no oneOf/min/max/maxItems.
  `RelationA5` (`stages/relations.ts:19-30`) already has exactly **10 optional properties**, so **no new relation fields are possible**.
  Rules below are code or prompt wording only.

## 2. Gap analysis

**Already enforced (keep):**
- **Door swing is hard.** `scene-engine/src/validation.ts:634` (BLOCK), plus the solver `unsafeCodes` in `layout/solve.ts:83-91`.
- **0.60 m door-front strip.** `validation.ts:648`; the solver treats it as unsafe.
- **0.60 m walkway** from the entrance to every opening. `validation.ts:207,775`, `walkway.ts:193`; hard in the solver.
- **0.80 m comfort walkway, soft only.** `layout/useZones.ts:28-31` (`hard: false`).
- **Use zones are soft (`intrusion`).** `layout/kinds.ts:131-148`: bed sides 0.6 m and foot 0.5 m, wardrobe 0.7, desk 0.8, sofa 0.45,
  dining table 0.6 all round.
- **Coffee table edge gap 0.45 m** (band 0.3–0.6). `layout/effective.ts:101`, `layout/cohesion.ts:16-17`.
- **Seat to TV.** Edge gap 1.5–3.5 m, angle ≤ 30°, mutual facing. `effective.ts:121,128`, `layout/livingPair.ts:149-152`.
- **Bed head to a wall; nightstands at the head; rug under the group.** `cohesion.ts:18-26`.
- **Nothing tall within 0.40 m of a window span.** Soft `windowFront` key, ranked high: `layout/scoring.ts:209,286`.
- **Curtain must be on its window.** `CURTAIN_NOT_ON_WINDOW`, hard: `validation.ts:550`.
- **Density cap 0.65 leads to an honest `ROOM_FULL`.** `apps/api/src/ai/propose/density.ts:19-20`.

**Missing:** dining clearance 0.75–0.90 m (IA-10), hinged wardrobe (IA-11), desk back to door (IA-12), kitchen triangle and hob
(IA-13/14), appliance and kitchen-run zones (IA-15/16), wet-area clearances (IA-17/18), splash zone (IA-19), radiator (IA-20),
TV distance by screen size (IA-08), bed placement and foot (IA-05/06).

## 3. Rule pack

### 3a. Solver-checkable rules

UZ = a `USE_ZONE_SLUGS` entry (scored as `intrusion`). Pair = a new footprint predicate on `polygonDistance`/`footprintOf`/`angleError`/
`reachesWindow`. Hard = a code in `unsafeCodes`. New soft keys sit between `hard` and `residual`.

| id | Rule | Threshold | Sev. | Check |
|---|---|---|---|---|
| IA-01 | Main walkway, entrance to each opening | ≥ 0.80 m (0.90 preferred), floor 0.60 | soft → hard* | `COMFORT_OPTIONS.hard` (base-relative gate exists) |
| IA-02 | Secondary passage | ≥ 0.60 m | soft | existing `intrusion` |
| IA-03 | Door swing and door front | arc + 0.60 m strip | hard | keep |
| IA-04 | Window access | nothing ≥ sill height within 0.40 m | soft; hard for wallHugging ≥ 1.0 m tall | `windowFrontArea` > 0 + kind and height |
| IA-05 | Double bed access | both sides ≥ 0.60 m, foot ≥ 0.60 m (floor 0.50) | soft | `BED_USE_ZONE` foot 0.6; for beds ≥ 1.4 m wide, a side zone into a wall counts |
| IA-06 | Bed placement | head not under a window; foot not in line with a door within 1.0 m | soft | `reachesWindow` on the head edge; ray from the door centre |
| IA-07 | Sofa to coffee table | 0.40–0.50 m edge gap | soft | narrow the optimum (0.45 today) |
| IA-08 | TV distance | eye to screen 1.2–1.6 × diagonal, inside the 1.5–3.5 m envelope | soft | if a `televizyon` exists: diag ≈ width / 0.87; eye ≈ seat front + 0.5 m; screen ≈ unit back + 0.1 m |
| IA-09 | TV faces the main seat | ≤ 30° | soft | keep `VIEWING_ANGLE_RAD` |
| IA-10 | Dining chair sides to wall/obstacle | ≥ 0.75 m (0.90 preferred; 1.0 m when it is also a walkway) | soft, floor 0.60 | `yemek-masasi` UZ 0.6 → 0.75 + residual toward 0.90 |
| IA-11 | Wardrobe front | hinged ≥ 0.90 m, sliding ≥ 0.70 m | soft | UZ `gardirop` 0.9 unless sliding |
| IA-12 | Desk not with its back to a door | door within 3 m and dot(front, toDoor) < −0.5 | soft | Pair: `angleError` to door centres |
| IA-13 | Work triangle (sink, hob, fridge) | each leg 1.2–2.7 m, sum ≤ 7.9 m, no tall unit across a leg | soft | centres of `evye`, `ocak`, `buzdolabi`; segment against wallHugging footprints |
| IA-14 | Hob | ≥ 0.30 m worktop each side; not beside a fridge or tall unit; not under a window | soft (window: hard) | neighbours on the same `tezgah`; `reachesWindow` |
| IA-15 | Appliance front | ≥ 0.60 m (0.90 for dishwasher and oven) | soft | UZ front for `buzdolabi`, `bulasik-makinesi`, `firin`, `camasir-makinesi`, `kurutma-makinesi`, `mutfak-dolabi` |
| IA-16 | Facing kitchen runs | ≥ 1.00 m (1.20 preferred) | soft | overlap of facing `mutfak-dolabi` zones |
| IA-17 | WC | front ≥ 0.60 m hard, 0.75 m soft; centreline ≥ 0.40 m to the side | hard/soft | UZ `klozet` + new unsafe code |
| IA-18 | Basin, shower, bath fronts | ≥ 0.70 m (0.60 hard) | soft | UZ `lavabo`, `lavabo-dolabi`, `dusakabin`, `kuvet` |
| IA-19 | Splash zone | no lamp, `elektronik`, `kucuk-ev-aleti` or `vantilator` within 0.60 m of a shower or bath; washing machine exempt | hard | Pair distance |
| IA-20 | Radiator | furniture ≥ 0.15 m off a `petek`; no wardrobe, bed or tall unit over it | soft | Pair against items and captured objects |
| IA-21 | Curtains | one per window, on its rail | hard | exists |
| IA-22 | Tall units (≥ 1.2 m) | back to a wall | soft | `backToSomeWall` (`scoring.ts:235`) |

\* IA-01 hard needs the owner's go. It can turn today's 0.6 m placements into `WALKWAY_BLOCKED` or `ROOM_FULL`.

AI-15 notes (display only): "anchor tall units" in KIDS rooms; rooms below PAİY Art. 29 minimums get a note, never an error.

### 3b. Prompt section (relations prefix; the brief prefix takes lines 1, 2 and the last)

```
Interior-architect priorities, in order: safety, circulation, function, looks.
- Plan what an interior architect would find ideal; price is never a reason to choose.
- Keep door swings and the way from the entrance to every door and window clear; aim for 0.8-0.9 m walkways.
- One focal wall per area. Seating faces the focal point; the coffee table sits in front of the sofa.
- A double bed has its head on a solid wall, not under a window, not in line with the door; keep both sides free.
- The dining table needs free floor on every chair side (about 0.9 m to walls); never push it into a corner.
- A desk faces a wall or the window side, never with its back to the door.
- Kitchens: sink, hob and fridge form a short triangle along the worktop; the hob is never under a window or beside the fridge or a tall unit.
- Bathrooms: keep the floor in front of the WC, basin and shower free; no lamps or electronics near the shower or bath.
- No tall furniture in front of windows or radiators; only curtains belong at windows, one per window.
- When space is tight, drop decoration before function.
```

About 185 words; no schema fields.

## 4. Rollout plan for the AI window

One spec per step (architect, code, reviewers):
1. **IA-R1, use-zone constants** (`kinds.ts`): IA-05, IA-10, IA-11, IA-15, IA-17/18 fronts.
2. **IA-R2, pair predicates** with unit fixtures: IA-06, IA-08, IA-12, IA-13, IA-14, IA-19, IA-20.
3. **IA-R3, prompt section** (§3b). This changes the prefix hash and the brief cache.
4. **IA-R4, hard switches:** IA-01, the IA-04 tall-unit rule, IA-17 0.60, IA-19.

**$0 evaluation first.** Build the scene-engine, then run
`layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate --render`, with `e9c0` for information only.
- Baseline (AI-20c): gate pass, 486/486 deterministic, 3011 placed, 0 essentials lost.
- The solve changes, so the gate is: no newly rejected arm, 0 essentials lost, placed ≥ baseline − 1%.
- IA-R3 cannot be replayed at $0, because cached briefs and relations predate the prompt.

**Metrics:** `layoutQuality` (`walkwayWidthM` ≥ 0.8 share, `useZoneIntrusions`, `windowFrontItems`, `floatingRatio`), `groupCohesion`,
the CRAMPED proxy, solver `ROOM_FULL`, `essentialPlacedShare`, and the judge's `placementSense` mean with CRAMPED/BLOCKS_DOOR rates
(Sonnet subagents, no API money).

**Coverage gap.** The corpora are mainly living, dining, office and bedroom rooms, with ~13 kitchen mentions and ~2 bathroom mentions
in `hardsuite`. Kitchen and bathroom rules need deterministic fixtures in `layout/*.test.ts` first.

**Paid runs:** only after a $0 pass, only for IA-R3 and IA-R4, with ≤ $1 per suite through `test/live/guard.ts` on `keyif_ai_eval`.
Stop if `ROOM_FULL` rises by more than 2 points or `placementSense` falls.

**Owner's go needed for:** any paid run, IA-01 hard, the larger dining/wardrobe zones (more `ROOM_FULL` in small rooms), and
shipping the prompt to the phone.

## 5. Open questions

1. IA-01: should 0.80 m be a hard (base-relative) gate, or stay soft with 0.60 m hard?
2. Does the catalogue carry the wardrobe door type and the TV screen diagonal? If not, default to 0.9 m and width / 0.87.
3. Are `evye` and `ocak` placed items, or only `tezgah` hosts (AI-19)? The work triangle needs their positions.
4. Do radiators reach the solver (captured objects or products)?
5. Do bathroom rules wait for a BATHROOM eval room set?
6. Should IA-06 (bed foot in line with the door, a Turkish cultural preference) be on by default?
