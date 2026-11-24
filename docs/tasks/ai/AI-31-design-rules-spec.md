# AI-31 Design rules: rule registry, room context, serving path, TV viewing

Status: draft v2, 2026-11-23. v1 was revised after the architect review
(scratchpad `AI-31-architect-review.md`; the [B] items are fixed here, see section 11).
Branch `feat/ai-design-rules` (worktree `senior-project-ai-design-rules`, from `feat/ai-chat` e6b432bf).

Inputs:
- `AI-27-interior-design-rulebook.md`: the rules.
- `AI-31-rule-inventory.md`: 189 rules checked against the code. DONE 12, PARTIAL 90, MISSING 87.
- AI-28 plan, option S2: the model chooses intent; the code owns the geometry.
- AI-29 generators: `seatingArchetypes.ts` and `diningArchetypes.ts`.

## 0. Goal and non-goals

**Goal.** Make the assistant reason like an interior designer, in a way that can grow.

- Every rule is one registry entry. An entry holds a measure, numbers, a weight, a source and an explanation sentence.
- A new rule moves from candidate to shadow to active. The placement bench gates each step.
- The first rules are the owner's two examples: the dining serving path and TV viewing quality.

**Non-goals for AI-31.** These are recorded as gaps in the inventory and left for later tasks.

- Generators for bedroom, office, studio, kids room and hallway.
- Living and dining in one request. The generators fall back with `MIXED_GROUPS` (`seating-group.ts:130`). AI-31 reports these rooms only.
- Product selection by size, such as TV unit vs TV or coffee table vs sofa. AI-31 reports these only.
- Asking the user which door leads to the kitchen (D3).

**Production promise.** With `AI_DESIGN_RULES=off`, which is the production default, a proposal does no extra database read, no rule evaluation, and no change.

## 1. What exists (inventory, verified)

**Rule logic is scattered.** It is spread over five places:

- generator cost terms: `seatingArchetypes.ts` header lines 16-41 and `diningArchetypes.ts` lines 20-35
- the solver ranking key: `scoring.ts` candidateScore
- `validateScene` hard gates
- eval-only metrics in `layout/quality.ts`
- the keep-input gates: `evaluate*Layout` with `ALREADY_GOOD_MARGIN` (`seating-group.ts:222-240`)

There are no rule ids at runtime and no explanation text tied to a rule.

**TV, with the flag on:**

- Main-seat distance is 1.5-2.5 x diagonal, preferred 2.0 x (`seatingArchetypes.ts:319-325, 515`). The cone is 30 deg.
- The `focalWall` cost (`:633`) penalises a TV on a window wall or on the door wall.
- The diagonal is TV width / 0.87, or unit width / 1.5 when there is no TV (`:174-175`).
- The TV wall is **lexicographic**, not a cost (`:43`): a candidate may only slide the TV along its current wall.
- With the flag off, the distance check is a flat 1.5-3.5 m band.

**TV, missing:** reflection of a window on the screen, screen centre height for a TV standing on a unit, and unit width vs TV width. Wall TVs are already covered (`mountRules.ts:209`).

**Dining.** Pull-out, centring (2 pt/m beyond 0.25 m, `diningArchetypes.ts:225`), axis, rug, door swing, window block and path are all scored. Nothing measures where the food comes from.

**Room context.**

- The solver does not know the room type.
- `RoomOpening` (`scene-schema/src/index.ts:145-163`) does not know what it leads to.
- The data exists elsewhere:
  - `room.zones[].roomType` (`scene-schema` 464, 493)
  - `HomeSpace.roomType`, which is nullable
  - `HomeConnection {spaceAId, spaceBId|null, openingAId, openingBId, kind, stale}` (`schema.prisma:2137-2229`), linked via `Design.roomId`

  Nothing under `apps/api/src/ai` reads any of these.
- Opening ids in `HomeConnection` are room-document ids (`homes.rules.ts:79-80`). They can vanish: B5 nulls them and sets `stale` (`homes.service.ts:459`).

**Walkway.** `createWalkwayGrid` (`walkway.ts:41-189`) exposes only `freeMask`, `obstacleCells` and `unreachable`:

- It has no distance, path or width output.
- The grid is built for one width.
- Its BFS is 4-connected, starts at the entrance, and short-circuits rooms with one opening (`trivial`).

## 2. Rule registry (R0; no behaviour change)

New folder `packages/scene-engine/src/layout/rules/`.

```ts
import type { RoomType } from '@keyif/scene-schema';          // mirrors the Prisma enum; null/absent -> undefined
export type RuleMode = 'off' | 'shadow' | 'active';
export type ContextNeed = 'roomType' | 'servingSource' | 'tv' | 'diningTable';
export interface RuleContext {
  input: LayoutInput;               // includes input.context (section 3)
  items: readonly PlacedItem[];     // the layout being scored
  caches: RuleCaches;               // walls, shapes, walkway grids, flood results (lazy, per evaluation)
}
export interface RuleSpec<M extends Record<string, number> = Record<string, number>> {
  id: string;                       // 'dining.servingPath', 'tv.screenGlare'
  rooms: readonly (RoomType | 'ANY')[];
  needs: readonly ContextNeed[];
  measure(ctx: RuleContext): M | null;        // null = not applicable
  cost(m: M): number;                         // points, same scale as the generators (1 mild, >= 5 serious)
  weight: number;
  defaultMode: RuleMode;
  source: string;
  explain?(m: M, locale: 'tr' | 'en'): string;
}
export interface RuleResult {
  id: string; mode: RuleMode; status: 'pass' | 'penalty' | 'skipped' | 'n/a' | 'error';
  cost: number; metrics: Record<string, number>; missing?: ContextNeed[]; explain?: string;
}
export function evaluateRules(ctx: RuleContext, modes: Readonly<Record<string, RuleMode>>): RuleResult[];
```

**Isolation.**

- `evaluateRules` catches each rule separately. A throwing rule returns `status: 'error'` and never throws to the caller.
- The planner's try/catch fallback (`seating-group.ts:138, 221`) must not be triggered by a rule.

**Separation.** Shadow results never enter a generator's `costs` record, which feeds `sum(costs)`. They live in a separate `rules` field.

**Pure geometry.** Measures are pure functions of plain geometry: points, rects and segments. Small adapters build them from `PlacedItem` (final layouts and dining candidates) and from the focal-frame `Geom` rects in `seatingArchetypes`, where costs are computed before materialisation (`scoreGroup` `:480-640`). There is no generic `ruleCosts(ctx, ids)` over PlacedItems inside the seating generator.

**Legacy ids.** `LEGACY_RULE_IDS` maps existing cost terms to dot ids, for example `seating.tvDistance` -> `tvDistance`, so ratings and reports can name them. The existing terms are not migrated in AI-31.

**Where results go.** For the final layout, `rules: RuleResult[]` goes into:
- the pipeline's proposal observation (`observe?.proposal`, which exists in dev and test only)
- the bench output (`metrics.ts`)
- the layout capture (`AI_CAPTURE_LAYOUT_DIR`)

Production has no observer, so production records nothing (section 6).

**Explanations.** `explain` is produced only for the final layout. It has no user-facing consumer in AI-31. Chat wiring (the assistant cites the rules its proposal satisfies) is a later task, and it only cites rules whose status is `pass` or `penalty`.

**Tests.**
- Registry ids are unique.
- A skipped rule names its missing need.
- A throwing rule gives `error`, and the other rules are still evaluated.
- A property test over all bench scenes: with a rule in `shadow` vs `off`, every candidate's `score` and the candidate order stay bit-identical.

## 3. Room context (R1)

```ts
export interface LayoutContext {
  roomType?: RoomType;
  zoneTypes?: { zoneId: string; roomType: RoomType | null }[];             // from room.zones (living + dining in one room)
  openings: { id: string; leadsTo: 'room' | 'outside' | 'unknown'; roomType?: RoomType }[];   // sorted by id
  servingSources: { kind: 'kitchenDoor' | 'kitchenRun'; point: Vec2; openingId?: string }[];  // sorted by kind, then id
}
```

**Engine side.** Add `context?: LayoutContext` to `LayoutInput` (`layout/types.ts:21`). Absent means today's behaviour.

- `serialiseLayoutInput` spreads `LayoutInput`, so captures include `context` automatically.
- The context is not part of the input hash (`input-hash.ts`). That is acceptable, because replay uses the stored proposal. The spec states it so nobody relies on the hash for context changes.

**API side.**

- `HomesService` gets one read method: `contextForRoom(roomId) -> {roomType, connections[]}`. It runs one query and has no N+1.
- `apps/api/src/ai/propose/room-context.ts` turns that into `LayoutContext`:
  - Use the opening id on our side: `openingAId` if we are space A, `openingBId` if we are B.
  - `spaceBId = null` means outside.
  - Keep only `kind` DOOR or OPENING. Skip `stale` connections and ids that are not in `room.openings`; for example, `structureOpenings` ids are ignored.
  - Design-layer openings merged by `effectiveRoom` get `unknown`.
  - Room type order: `HomeSpace.roomType`, then the brief room type (`stages/brief.ts:40`), then undefined.
- `PipelineInput` gets `roomContext?: LayoutContext`. `propose.service` resolves it only when `AI_DESIGN_RULES !== 'off'`. The bench injects it directly, because the bench calls `pipeline.run` (`run.ts:22-27`).

**Serving sources.**

1. `kitchenRun`, an open-plan kitchen in this room:
   - Take wall-hugging kitchen items, category `mutfak-dolabi` and appliances on the same wall, grouped per wall.
   - Also take captured kitchen objects (`diningArchetypes.ts:125`).
   - For each group, the source point is the midpoint of the group's front line plus 0.5 m along the wall's inward normal. The front is the side away from the wall the group hugs.
   - An L-shaped run gives two sources, one per wall.
2. `kitchenDoor`:
   - An opening with `roomType KITCHEN`.
   - The source point is the opening centre plus 0.3 m along the inward normal.
3. With neither, the serving rules return `skipped: servingSource`.

**Tests.**
- A fixture home with three connections: dining to kitchen door, dining to hallway, and balcony to outside.
- Edge cases: a stale connection is ignored, a STAIR connection is ignored, a `structureOpenings` id, our space on side B, a null `roomType`, and a standalone room with no `HomeSpace`.

## 4. Walkway flood API (R0b, scene-engine only)

This is the real geometry work. In v1 it was hidden inside T3.

```ts
interface WalkwayGrid {
  ...existing;
  /** 8-connected Dijkstra (sqrt2 diagonals) from the nearest walkable cell to `source`; ignores `trivial`. */
  flood(mask: Uint8Array, source: Vec2): { dist: Float32Array; reached(point: Vec2, radius: number): { distM: number; cell: number } | null };
}
```

**Bottleneck width.**
- Run the flood on the four existing grids, at 0.9, 0.8, 0.7 and 0.6 m (`diningArchetypes.ts:146-148`).
- The widest grid on which the target is reached is the **bottleneck width of the best route**. This is the definition used. It is not "the narrowest point of the shortest path".

**Tests.**
- An empty rectangle: the 8-connected length is within 3 % of Euclidean.
- An L-shaped room: the path goes round the corner.
- The bottleneck is 0.7 m when a 0.75 m gap is the only route.
- A single-opening room works (`trivial` is ignored).
- A blocked source returns null.
- The result is deterministic: the same input gives the same output.

## 5. Rule `dining.servingPath` (R2)

Applies when a `yemek-masasi` is placed and at least one serving source exists.

**Metrics.**

| Metric | Definition |
|---|---|
| `servingDistanceM` | The flood distance, on the 0.6 m grid with the layout's solid items as obstacles, from the nearest source to the nearest **service point**. A service point is a free cell within 0.45 m of the table edge, on a side with no chair or with a gap of 0.6 m or more between chairs. |
| `servingWidthM` | The bottleneck width of that route (section 4). |
| `servingCrossings` | The minimum number of foreign zones a reachable route must cross. Zones: sofa front strip (`useZones`), the new **TV viewing zone** (the rectangle between the main seat front and the TV unit front, as wide as the TV unit), the new **coffee-table zone** (table plus 0.35 m), desk chair zone and bed sides. Computed as a 0/1-weighted flood, so the result is stable. |

**Cost.** These are proposed numbers. D1 is decided after the T3a sweep.

| Term | Proposed cost |
|---|---|
| distance | `max(0, d - 1.5) * 2`, capped at 6 |
| width | **report only** in AI-31. The existing `path` term already charges `(0.9 - w) * 10` on the same raster when the kitchen door is the bottleneck, so charging again would double-count. |
| crossings | 1.5 per crossing; the TV viewing zone counts 2 |
| too close | none. Door access is already charged by `doorSwing` (4). |
| no route | 9, guarding the measure |

**Why v1's cost was wrong.** It was free up to 3.0 m and then 1 pt/m. In a 3.6x4.2 room, door-to-table distances span about 2 to 4.5 m, so the rule could add at most about 1.5 points. That loses against `centring` (2 pt/m), and the table would not move toward the kitchen.

**Sweep before wiring.** Before T3b, run a numeric sweep on bench scenes 1-2. The rule's spread across candidates must be able to beat `centring` plus `symmetry` for a 0.5-1.0 m shift toward the door. The weight is chosen from this sweep. If no weight gives a sensible result without breaking the other scenes, report back instead of forcing it.

**Explanation (tr).** "Masa mutfağa {d} m yürüme mesafesinde; servis yolu başka bir oturma alanından geçmiyor."
(English: "The table is {d} m walking distance from the kitchen; the serving route does not pass through another seating area.")

**Wiring.**

- **T3a, report only.** The rule runs through the registry on the final layout and on the bench. Nothing in the generator changes.
- **T3b, active.** Applies only with `AI_DESIGN_RULES=active` and `AI_SEATING_GROUPS=true`.
  - `scoreDining` adds an admissible Euclidean lower bound of the cost, `serving.lb`, so the pool order already sees it (`:331`).
  - The validation loop, where `path` is computed (`:348`), replaces it with the flood cost for the accepted candidates.
  - The same term is added in `evaluateDiningLayout` (`:365-386`), so the keep-input gate compares like with like. This is the gate-parity test.
- **Budget.** Record the dining generator time on the bench before T3b. After T3b it may rise by at most 30 %.

## 6. TV rules (R3)

### 6.1 `tv.screenGlare`

This rule is new. It is not in AI-27, which only says the TV wall is not a window wall and the sofa stands perpendicular to the windows. The source is the reflection geometry below, plus the owner's request.

**Inputs.**
- The work happens in the focal frame: `n` is the TV wall's inward normal and `t` is the wall direction.
- `c` is the screen centre.
- `hs` is half the TV width. Without a TV, use `unit width / 1.5 / 2`.
- `E` is the front centre of the main seat (`mainView`, `:506-510`).

**Light samples.**
- Take K = 5 points spread along each window.
- Skip windows on the TV wall; `focalWall` already covers them.
- Skip a point P if `(P - c)·n <= 0.05`.

**Per sample.**
1. Mirror P in the screen plane: `P' = P - 2((P - c)·n) n`.
2. The ray from E to P' meets the screen line at `s = ((c - E)·n) / ((P' - E)·n)`, with `0 < s < 1`.
3. The lateral position is `x = (E + s(P' - E) - c)·t`.
4. The sample counts as glare when `|x| <= hs + 0.10`.

**Cost.** `hitFraction` is the share of glare samples, each window weighted by its width. Cost = `2.5 * hitFraction`. There is no front-field tier.

**Expected values.**
- A window opposite the TV gives about 1.
- A window on a side wall gives about 0.
- A window on the TV wall is excluded.
- These three are the analytic tests. The vertical check (reflected ray height vs screen height) is a later version. Curtains and occlusion are ignored, which is conservative.

**Limit.** Because the TV wall is lexicographic, the generator can only slide the TV sideways. A shift of e moves the reflection by only about 0.6e. So with the TV wall fixed, the rule can only report the problem and take part in tie-breaks. **D6:** may glare override the TV-wall choice? If not, the rule stays active as a ranking term with a low effect, and the explanation text flags the glare to the user.

### 6.2 `tv.centreHeight` (shadow)

- Applies only to a TV standing on a unit (`parentItemId` is a `tv-unitesi`). Wall TVs are already DONE.
- Screen centre = unit H + TV H / 2. The target is 1.00-1.20 m. Cost = `|out of band| * 5`.

### 6.3 `tv.unitWidth` (shadow)

- Applies to the TV and TV unit pair.
- The unit must be at least 0.2 m wider than the TV. The recommended unit width is 1.3-1.8 x the TV width.
- Cost is 3 if the TV is wider than the unit. Otherwise it is 1 when the ratio is outside the recommended band.
- This is a selection rule, so it stays in shadow.

The flag-off 1.5-3.5 m distance band is not changed here (D4).

## 7. Flags

New env `AI_DESIGN_RULES`, values `off | shadow | active`. Add it to `config/env.schema.ts` with a spec test, as the existing pattern in `env.schema.spec.ts:20-25` does.

| Where | Value |
|---|---|
| Production | `off` (D2) |
| `.env.example` / local | `shadow` |
| Bench | set per arm |

- With `off`, there is no resolver call and no rule evaluation.
- `active` changes anything only when `AI_SEATING_GROUPS=true`. Flag-matrix test: `active` with the seating flag off gives a byte-identical proposal.
- Bench and local only: `AI_DESIGN_RULES_OVERRIDES=dining.servingPath:active,tv.centreHeight:off`.

## 8. Bench and evaluation (R4)

**Context.** `BenchScene` (`scenes.ts:14-18`) gets an optional `context: LayoutContext`. The runner passes it as `PipelineInput.roomContext`.

**New scenes.**

1. Dining room, 3.6x4.2, kitchen door on a short wall.
2. The same room, kitchen door on a long wall near a corner.
3. Open-plan living-dining with a kitchen run. Report only, because of `MIXED_GROUPS`.
4. Dining room with a door to a hallway only. `servingPath` is skipped.
5. Living room with a window opposite the TV wall.
6. Living room with a window on a side wall.
7. A TV wider than its unit. Report only.

**Held-out set.** Write 5 more scenes and commit them before any tuning, recording the commit hash. Nobody looks at their results during tuning. They are reported separately.

**Ratings.**
- Add a sibling map `reasons: {sceneId: {text, ruleIds?}}` to the ratings file.
- The `ratings` values and their readers (`arms*.ts`) stay unchanged.
- A reason that has no rule id goes to `AI-31-rule-candidates.md`.

**Acceptance.**

- No new validator BLOCKs on any scene.
- The owner-rated set is the 25 entries of `AI-28-F0-ratings-owner.json` plus the AI-29 step ratings. The bench diff tool lists which of these layouts changed. The owner re-rates only those, and none may drop a level.
- Scenes 1 and 2 reach "direct use", and the trace shows the table moved toward the kitchen.
- Scene 5: a glare value of about 1 is reported. Direct use is required only if D6 allows glare to change the TV wall.
- Dining generator time stays within the T3b budget.
- `rules` is present in every bench row and every dev or test observation.

## 9. Rule intake process

Every source below ends in a candidate row in `AI-31-rule-candidates.md`: id, rule text, numbers, source, test scene.

1. Inventory gaps, ordered by what a user would notice.
2. The owner's rating reasons.
3. An offline critic: a vision model reviews the bench SVGs. This runs at development time only, and the owner approves every candidate it raises.
4. Edits users make right after applying a proposal, read from the capture. This is a later task.
5. An expert reviewer from interior architecture (D5).

A candidate enters the registry in `shadow`. It becomes `active` only after a bench run agrees with the owner ratings and shows no regressions.

## 10. Tasks

| Id | Work | Files | Who |
|---|---|---|---|
| T1 | Registry, `evaluateRules`, `LEGACY_RULE_IDS`, `rules` in observation/bench/capture, flag `AI_DESIGN_RULES` + schema test | `layout/rules/*`, `layout/index.ts`, `pipeline.ts` (observe only), bench `metrics.ts`, `config/env.schema.ts` | Sonnet subagent |
| T0 | Walkway `flood` + bottleneck | `walkway.ts`, `walkway.test.ts` | Codex |
| T2 | `LayoutContext`, `HomesService.contextForRoom`, `room-context.ts`, `PipelineInput.roomContext` | `layout/types.ts`, `homes/*`, `ai/propose/*` | Sonnet subagent |
| T5 | Bench `context`, 7 scenes + 5 held-out (committed first), `reasons`, bench-diff list | `placement-bench/*` | Sonnet subagent (after T2) |
| T3a | `dining.servingPath` measure + zones, report only, then the numeric sweep | `layout/rules/servingPath.ts`, `useZones.ts` (new zones) | Codex |
| T4 | `tv.screenGlare` (active path behind flags), `tv.centreHeight`, `tv.unitWidth` | `layout/rules/tv.ts`, `seatingArchetypes.ts` adapter | Codex |
| T3b | Dining wiring: lower bound, flood refinement, gate parity, time budget | `diningArchetypes.ts`, `seating-group.ts` | Codex (after the D1 sweep) |

**T6 (after D6).** Engine work in `seatingArchetypes.ts`, behind `designRules.screenGlare`. When the best candidate on the current TV wall has glare >= 0.4, also generate candidates on other TV-eligible walls, as for a room without a TV wall. These candidates are ranked with `tvGlare` plus a wall-change cost of 1.5 points, so the TV moves only when that clearly pays off. The keep-input gate scores the same way.

**T7 (owner decision 2026-11-24, option a).** Open-plan rooms that move living seating and a dining table together no longer fall back wholesale on `MIXED_GROUPS`. `pipeline.ts` `mixedGroupsGate` splits the moved requests into a dining set (`yemek-masasi`, `sandalye`) and a seating set (everything else) and plans each with `planSeatingGroup` (`mixed: true`: the seating plan ignores `NEEDS_SECOND_ZONE`, because the dining group is the second zone). The other group's items stay as fixed obstacles. Today's solver result is computed once and each group runs the keep-input gate on its own.
- A group whose keeper is the input is committed at its input poses (`INPUT_KEPT:<group>`).
- A group whose keeper is today's solver is left to the solver, and is gated again on the rest-solve result it will really ship with (`SOLVER_GROUP_REGATE` loses the attempt if it no longer qualifies). When every gated group's keeper is the solver, today's result is returned as `ALREADY_GOOD` (no second solve).
- Any other group with a feasible candidate commits it, rank 1 then its alternatives (`COMMITTED:<group>:rank<n>`). A glare-driven TV wall move is a commit, with `TV_WALL_MOVED_GLARE` and `tvWallKept: false`. Two generated groups (or a generated group and a kept input) must not overlap: footprints are inflated by 0.05 m, and a rug counts against the other group's items and rugs.
- The solver places the rest. A lost rest-solve, a failed re-gate or an overlap tries the next alternative; if every attempt fails, or nothing qualifies, the old ghost-fix result is returned with the `MIXED_GROUPS` record, and after attempts `fallbackReason`/`reasons` carry the last reason (`REST_*`, `SOLVER_GROUP_REGATE`, `GROUP_OVERLAP`). The record carries `group: 'mixed'`, the dining sub-plan notes, and `groups` with each group's outcome (`INPUT_KEPT`, `GENERATED` + rank, `SOLVER_LEFT`, `NOT_APPLICABLE`, `FALLBACK`) and gate.
- Engine side (`seatingArchetypes.ts`, scoring of EXISTING layouts only): the hard seat-to-table minimum is 0.25 m for an existing layout (generation keeps 0.30 m). A gap between 0.25 and 0.30 m is not rejected but costs `seatTableTight` (1 point plus 10 per metre under 0.30 m, 1.1 points at 0.289 m). Without it the h31-4 input (gap 0.289 m) could not be scored at all, so its seating group could never be kept. The dining evaluator has an analogous hard `PULLOUT_HARD` (0.6 m) that applies to existing layouts too; it was not changed (the h31-4 dining input scores fine).
- Bench h31-4: shadow keeps both inputs; active keeps the dining input and commits the seating group as a glare move (TV on the east wall, facing the sofa, under 3.5 m). No other scene changed in active or shadow.

**Order.** T1 and T0 in parallel, then T2, then T5 alongside T3a and T4, then the sweep and the owner's D1, then T3b, then the bench and owner rating.

**Rules for agents.** Codex and the subagents run only the test files they touch. The orchestrator runs the full suites and an independent code review before each commit.

## 11. Owner decisions

- **D1.** The serving cost numbers, after the T3a sweep. The proposal is section 5.
- **D2.** `AI_DESIGN_RULES` is `off` in production and `shadow` locally until the bench passes.
- **D3.** Should the assistant ask "which door leads to the kitchen?" when it is unknown? This uses one of the 3 clarifying questions, and most rooms have no home graph. Proposed as the next task.
- **D4.** The flag-off TV band of 1.5-3.5 m: keep it or align it? Also confirm the real production value of `AI_SEATING_GROUPS`. The example env file says true.
- **D5.** An interior-architecture reviewer.
- **D6.** May screen glare override keeping the TV on its current wall?

### Decided 2026-11-23 (owner)
- D1: keep the section 5 cost as proposed: free up to 1.5 m, `min(6, (d - 1.5) * 2)`, crossings 1.5 (TV zone 2), weight 1. Treat the rule as a guard; do not force a pull toward the kitchen (sweep: `AI-31-T3a-sweep.md`).
- D2: as proposed. Production `off`, local `shadow`.
- D6: yes. Screen glare may override keeping the TV on its current wall (T6, below).
- D6 gate (2026-11-24, option b, applied as recommended after the owner said to continue): the 5-point ALREADY_GOOD margin swallowed the largest glare cost (2.5), so T6 never replaced a valid input. A seating layout with `tvGlare` >= 2.5 x 0.5 (half the window light mirrored to the main seat) is now not already good while the best candidate glares less (`SERIOUS_GLARE_FRACTION`, `seating-group.ts`). Effect on the bench (active): s31-5 and a-capture-8 move the TV. Open: for seating the gate returns today's solver result whichever label qualified (`pipeline.ts`, `keepInput` is dining-only), so a qualifying input could approve an unchecked solver layout (h31-3). Owner decision 2026-11-24: keep the input, as for dining. The seating keeper is the cheapest qualifying layout (ties to the input); a kept input commits its group poses (INPUT_KEPT, rank 0), and if its rest-solve fails the generated candidates are tried before today's result. Bench: active s31-7, h31-3 keep the input; with rules in shadow also s31-5, a-capture-8. No owner-rated scene changed.

## 12. Changes from v1 (architect review)

- `walkwayClearance` was wrongly called a clearance raster. The new flood API is task T0.
- The width is now defined as the bottleneck width.
- Crossings are now the stable minimum.
- Types are now defined. `RoomType` comes from `scene-schema`, and `room.zones` is used.
- The kitchen run front is now defined, and captured kitchen objects are included.
- The glare citation was corrected, and a precise formulation was added. D6 was added.
- The serving cost was recalibrated, with a sweep gate before wiring.
- Euclidean lower bound for the pool, flood refinement, and gate parity in `evaluateDiningLayout`.
- No double counting with `path` and `doorSwing`.
- Per-rule error isolation. Shadow results are kept out of `costs`.
- The production default is `off`, with no DB read.
- Bench `PipelineInput.roomContext`, the `reasons` sibling map, and a held-out set committed first.
- Acceptance names the rated set exactly.
