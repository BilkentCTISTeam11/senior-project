# AI-31 C4 / C5: dining table clear of walls, every seat sees the TV (spec v2)

The architect reviewed v1 on 2026-11-25. v2 applies all nine required changes.

- Branch: `feat/ai-design-rules`, after d056b7c4.
- Bench baselines: `out/placement-bench/ai31-c4` (active) and `ai31-c4-on`.
- Source: `AI-31-rule-candidates.md` C4 (h31-2) and C5 (a-capture-8).
- Status: implemented 2026-11-25 (C4 + C5; commit 0d4b9d03). Deviations from the text:
  (1) `LayoutContext` gains an optional `seatingIntent?: 'conversation'`; `seating.allSeatsView` is n/a when it is set, and the pipeline's rules observer sets it only for an explicit conversation request (the final scene carries no intent).
  (2) The rule measures to the screen centre of `tvScreenOf` (the TV item's mid-depth), the generator to the TV unit's front plane; the two costs differ by up to about 0.08 per scene (checked on the living fixture, tolerance 0.1).
  (3) The C4 gate reads `costs.clearance > 0` (present only with the option) instead of a `pinchedSides` metric, so `GateVerdict` is unchanged; `metrics.pinchedSides` and `minEmptyLaneM` are still emitted with the option.
  (4) `sideClearance` takes an optional fifth argument `only` (the generator passes the empty sides) and a `round` flag on the table; `ProductDims` carries no round/oval shape, so neither the generator nor the rule sets `round` yet (square and round tables are treated as rectangles, flush-capable).
  (5) The rule's metrics also hold `laneDeficitM`, `worstLaneM`, `worstIsEnd` (the cost and explain need them); the explain with no pinched side reads "There is enough room to walk round the table." The seat word in the C5 explain is "sofa" or "armchair".
  (6) Registry order: both rules are appended after `seating.orphanCoffee`; `LEGACY_RULE_IDS` gains `dining.clearance` and `seating.seatView`.
  (7) No bench render change: `render.ts` already lists every rule report generically.
  Review fixes (2026-11-25): (8) a chaired side is never `flush` in the rule (chair backs at a wall leave no pull-out room: pinched); (9) `minLaneM` / `minEmptyLaneM` ignore flush sides (0.6 when all sides are open or flush); (10) C5 judges only the TV group: seats with a facing (`kanepe`, `moduler-kanepe`, `koltuk`, `berjer`; no `puf` / `armut-koltuk`), in front of the screen plane, within 4.5 m of it and turned at most 90 deg away; n/a when none qualifies. h31-2's east-end contact computes to 0.40 (8 of 20 samples), not 0.33. The flush/pinched step is a deliberate cliff: a pinched empty side also loses the symmetry exemption, so small rooms can pay about 3-4 in total.
- Bench 2026-11-25 (`AI_SEATING_GROUPS=true`, runs one after the other): default shadow `ai31-c45` vs `ai31-c2-shadow` 0 placement changes; `AI_DESIGN_RULES=active` with both rules shadow `ai31-c45-act` vs `ai31-c4` 0 changes. `dining.tableClearance:active` (`ai31-c45-c4b`): only h31-2 changes. The first run (`ai31-c45-c4`, flush at 0.8) let the table slide 0.4 m south so its east end met the inner wall for 0.7 of 0.9 m (contact 0.85, 0.2 m past the corner) and called that flush; (11) `FLUSH_CONTACT` is therefore 0.95 (19 of 20 samples), and the final run puts the table (2.0, 2.85) wholly in the west arm, east end flush along the arm wall, both chair rows clear. `seating.allSeatsView:active` (`ai31-c45-c5`): 11 scenes change (a-owner, a-wide, a-partly-furnished, a-balcony, b-owner, s31-5, a-capture-1..4, a-capture-8), one more than the 5-10 the review expected; every one keeps its archetype except a-capture-8 (U -> U-open), the worst seat drops 4-12 deg and the group moves 0.25-0.5 m nearer the TV, still inside the 1.5-2.5 x diagonal band. All 12 changed scenes go to the owner's rating page before either rule is activated (kill criterion in the C5 section).
- **Owner rating round 2026-11-25 (page v5, db `ratings-c45`, written in one batch at the owner's word):** s31-3 (C1) better; C5 better on 8 (a-wide, a-partly-furnished, a-balcony, b-owner, s31-5, a-capture-1..4), same on 2 (a-owner: a mirror image, worst seat still 45 deg; a-capture-8: gain offset by the TV now facing the east window, the glare rule judging the main seat only), worse on none, so the kill criterion did not fire; C4 h31-2 **worse** ("the end is still flush on the inner wall, the table moved away from the kitchen"). Follow-up (uncommitted): `seating.orphanCoffee` and `seating.allSeatsView` default to **active** (global shadow still caps them); C4 gains `FLUSH_END_COST = 1` (`costs.flushEnd`, rule metric `flushEnds`) for an empty short END flush against a wall or solid (a flush long side stays free; ends follow the longer axis, a square table has none; the gate still keys on `clearance` only). Bench: `AI_DESIGN_RULES=active` `ai31-c46-act` vs `ai31-c4` changes the 11 C5 scenes plus s31-3; `dining.tableClearance:active` `ai31-c46-c4` vs that changes h31-2 only: table (2.0, 1.85) in the wide north band, both ends open, serving 1.3 m (was 1.5), walkway 0.7 m. C4 stays shadow until the owner rates h31-2 again. New candidate from a-capture-8: `tv.screenGlare` judges the main seat only, not every seat.
- **h31-2 re-rate 2026-11-25 (page v6, db `ratings-c46`):** better. `dining.tableClearance` now defaults to **active** too. Bench `ai31-c47-act` (all defaults, `AI_DESIGN_RULES=active`) vs `ai31-c46-act`: only h31-2 changes, identical to `ai31-c46-c4b`.
- **Dining dedupe fix 2026-11-25** (probe finding): `diningArchetypesWithReasons` kept the first pool entry of each 0.6 m cluster by pool score, which ignores the walkway (`path`) and the real serving route, so a narrow-walkway pose could hide a better one of the same cluster. The pool score is a lower bound of the final score (`path >= 0`, `servingPath >= servingLb`), so an entry is now skipped only when a nearby accepted candidate already scores no worse than that bound; a challenger is validated on its own budget (4 x limit) and replaces its neighbours when it ends strictly better. With it, a pinched side (cost 1 + ...) tied a 0.7 m walkway in h31-2 (1.97 against 2.0, the owner's rejected pose against the approved one), so `PINCH_BASE_COST` is 2. Bench: shadow `ai31-dd-shadow` vs `ai31-c2-shadow` 0 changes; active `ai31-dd-act2` vs `ai31-c47-act` changes s31-3 only (table 0.2 m toward the kitchen, servingPath 0.28 -> 0, the coffee table follows).
- Both rules enter the registry as **shadow**. In shadow they only report, and placements stay identical to today.
- Their generator options are passed only when the rule is active, using a conditional key as `rugNoTable` does. The trace gains `rules[]` entries.

## Facts (verified by the architect against `ai31-c4/results.json` and the code)

**h31-2** (flow A, DINING, L-shaped room)
- Polygon: `[[0,0],[4.8,0],[4.8,2.4],[2.8,2.4],[2.8,4.8],[0,4.8]]`. The inner corner is (2.8, 2.4).
- Table `dining-table-160` at (2.0, 2.25), rot 0: x 1.2..2.8, z 1.8..2.7.
- Chairs sit at z 1.475 and 3.025 (x 1.6 and 2.4).
- The empty east end touches the inner wall x = 2.8 only for z 2.4..2.7, which is about 0.3 of 0.9.
- The committed candidate is rank 1, score 0, `against-wall`, with note `TABLE_AGAINST_WALL`. The gate was not involved, because the input was invalid.
- `against()` (`diningArchetypes.ts:242-249`):
  - It is called only for empty sides.
  - Any overlap of the 0.6 m strip with the outside of the polygon or a stationary item exempts the side.
- The rater asked for a 0.4-0.5 m move. This spec targets a 0.6 m lane (rulebook circulation). At a grid centre x = 1.4 both ends have exactly 0.6 m.

**a-capture-8** (flow A, LIVING, U, intent tv)
- The view error is `errs[]` in `scoreGroup` (`toFocal`, `seatingArchetypes.ts:594`). It is the angle between the seat's facing and the direction from the **seat centre** to the screen's front-plane centre `(0, F.front)`.
- Sofa about 13° (the trace says 12.93°). Armchairs about **26°** and **45°**.
- `tvAngle` (`:630-632`):
  - It charges the best seat beyond 10° and the viewer (`preferredFar ?? mainSofa`) beyond 15°.
  - It adds a per-seat step of 0.4 beyond 60° and 2.5 beyond 100°.
  - A seat between 30° and 60° costs nothing.

## Shared geometry: `rules/tableClearance.ts`

There is one pure function, imported by both the generator and the post-hoc rule:

```ts
sideClearance(table: {centre, theta, halfW, halfD}, polygon, solids: Vec2[][], sideOuter?: number[4]): Array<{ side: 'A'|'B'|'EA'|'EB', laneM: number, contact: number, cls: 'open'|'flush'|'pinched' }>
```

- **Frame:** the table frame (`toLocal`/`toWorld`), so rot π/2 and non-cardinal walls work.
- **`laneM`:** the clear depth outward from the side's outer line. The probe strip is as long as the side. It steps 0.05 m up to 0.6 and is blocked by leaving the polygon or by overlapping a solid; this is the `against()` test.
  - The outer line is the table edge.
  - `sideOuter` optionally pushes it out to the chair backs; the report uses this for chaired sides.
- **`contact`:** the fraction of the side's edge that lies within 0.05 m of a polygon edge (distance to the edge segment) **or of a stationary solid**. A table end against a sideboard or wall unit therefore stays flush, as it is today.
- **Classification:**
  - `open` when `laneM >= 0.6 - 1e-6`.
  - Otherwise `flush` when `contact >= 0.8`.
  - Otherwise `pinched`.
- **Round or oval tables** (bounding rect only): `flush` never applies. Such a table is `open` or `pinched`. A round table tangent to a wall is pinched, which is intended.

## C4: `dining.tableClearance`

**Registry.** Shadow, `rooms: ['ANY']`, `needs: ['diningTable']`.

**Rule (report).** Post-hoc, per committed `yemek-masasi`, all four sides. Chaired sides use the chair backs as the outer line.

| Output | Value |
|---|---|
| Metrics | `pinchedSides`, `minLaneM` |
| Cost | `2.0 + (0.6 − lane) * 2` per pinched side (v1: 1.0; raised 2026-11-25, see the dedupe note); the jump is deliberate |
| Explain (EN) | "The table's {end/side} leaves {lane} cm to the wall; 60 cm is needed to walk round it." |
| Explain (TR) | "Masanın {uç/yan} tarafında duvara {lane} cm kalıyor; etrafından geçmek için 60 cm gerekir." |

**Generator (active only).**
- **Wiring:**
  - `DiningOptions.designRules` becomes `{ servingPath: boolean; tableClearance?: boolean }` (`diningArchetypes.ts:62`).
  - `designRuleOptions().dining` (`seating-group.ts:151`) spreads `tableClearance: true` only when the rule is active.
  - Both `diningArchetypesWithReasons` and `evaluateDiningLayout` already receive that option.
- **Behaviour:**
  - With the option set, an empty side is wall-exempt (symmetry, `TABLE_AGAINST_WALL`) only if `sideClearance` says `flush`.
  - Each pinched **empty** side adds `costs.clearance` (formula above).
  - Chaired sides are already covered by `pulloutOf` (hard 0.6 m, soft 0.75 m) and are not charged again.
- Option unset: no `clearance` key, `against()` path unchanged.
- **Gate:** `pinchedSides > 0` blocks ALREADY_GOOD for the input unless the best generated candidate is pinched too. This is the same pattern as `windowBlock` and `rugRule`. Without it, a cost of at most about 3.2 per side sits under margin 5 and the rule would be inert for existing layouts.

**Expected.**
- h31-2 (active): the table moves west to x 1.4 or further, or turns. Its east end then has at least 0.6 m.
- Small rooms: a 0.3 m end gap was exempt before and now costs about 1.6. The bench lists **every** dining scene that changes; none are assumed unchanged.

## C5: `seating.allSeatsView`

**Registry.** Shadow, `needs: ['tv']`.

**Rule (report).**
- Applies to a seating group with a TV focal, intent tv (or auto resolved to tv). It does not apply to conversation.
- Per seat it measures the same angle as `errs[]`: from seat centre to screen front-plane centre. The screen centre comes from the helper the `tv.ts` rules use (about `:102`), so the report and the generator agree.
- `worstSeatDeg` is the maximum over the seats.
- **Cost:** `0.03 * Σ max(0, min(err, 60) − 30)` over **all** seats, with no viewer exclusion. A viewer at 30° or less costs 0 anyway. Above 60° the existing 0.4 and 2.5 steps take over.
- **Explain (EN):** "The {seat} views the screen at {deg}°; within 30° is comfortable."
- **Explain (TR):** "{seat} ekrana {deg}° açıyla bakıyor; 30° içi rahattır."

**Generator (active only).**
- `designRuleOptions()` adds `allSeatsView: true` to the seating options only when the rule is active.
- `scoreGroup` adds `costs.seatView = wTv * term` when `F.isTv` and the intent is not conversation. The existing-layout scorer uses the same term.
- Gate: generator-only. A 45° armchair is not serious enough to block ALREADY_GOOD; at most about 0.9 per seat, under margin 5. This is documented, not an oversight.

**Expected and kill criterion.**
- a-capture-8: the 45° armchair costs 0.44. About 14 TV scenes carry a nonzero term (0.4-1.1):
  - a-owner, a-wide, a-partly-furnished, a-balcony, b-owner.
  - s31-5, s31-6, h31-3, h31-5.
  - a-capture-1..4, a-capture-8.
- Several are rank-1/2 ties. Expect **5-10 flips**.
- All flips go on the rating page.
- The rule stays shadow until the owner rates them. If the owner rates any flip worse than its baseline, the weight is halved (0.015) and the bench is rerun before anything is activated.

## Tests

- **`rules/tableClearance.test.ts`:**
  - h31-2 L room: east end pinched, lane 0, contact about 0.33.
  - A table along a wall: flush.
  - An end against a sideboard: flush.
  - Lane exactly 0.6 (centre x 1.4): open.
  - Rot π/2 and a non-cardinal wall.
  - A round table at a wall: pinched.
  - Chaired side measured from the chair backs.
  - EN and TR explain text.
- **`rules/allSeatsView.test.ts`:**
  - U with armchairs at 26° and 45°, cost 0.45 ± 0.02.
  - Conversation intent: n/a.
  - No TV: n/a.
  - The value matches `scoreGroup`'s `errs[]` on the same scene.
- **`diningArchetypes.test.ts`:**
  - With `tableClearance`, the h31-2 polygon gives no pinched end.
  - Without it, the result and notes are identical, including `TABLE_AGAINST_WALL`.
- **`seatingArchetypes.test.ts`:** `costs.seatView` is present only with `allSeatsView` and equals the rule's cost.
- **Gate:** `seating-gate.spec.ts` or the dining gate spec gets a pinched input with an unpinched best candidate, giving GENERATED, and a pinched input when the best is also pinched, giving ALREADY_GOOD.
- **Bench:**
  - Default (shadow): 0 placement changes.
  - Then `dining.tableClearance:active` and `seating.allSeatsView:active`, one run after the other, never in parallel. Each lists every changed scene.

## Out of scope

- C3 (reading lamp).
- Turning armchairs off the cardinal angles.
