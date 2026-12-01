# Renoda AI Layout Engine: Technical Audit

**Scope:** Renoda's AI assistant, from a natural-language request ("Arrange the furniture in this room logically") to final furniture poses in the 3D scene.
**Method:** Read-only investigation of the working tree of branch `feat/ai-design-rules`
(worktree `senior-project-ai-design-rules`, pnpm monorepo, includes uncommitted AI-31 work), plus existing non-destructive bench tests and two real proposal captures recorded on 2026-11-30.
**No code was modified.**
**Date:** 2026-12-01

**Evidence labels:**
- **[V]** verified by reading the code at the cited line.
- **[O]** observed by running an existing test or reading a real capture.
- **[P]** prediction derived from code and not executed.
- **[U]** could not be verified from the repository.

Line numbers refer to the files on disk at audit time. They drift as the uncommitted work changes.

Repository layout used throughout:

| Short name | Path |
|---|---|
| web | `apps/web/src` (React editor and chat UI) |
| api | `apps/api/src` (NestJS backend, LLM calls, proposal pipeline) |
| engine | `packages/scene-engine/src` (geometry, validation, layout solver, group generators) |

---

## 0. Executive summary

1. **The LLM never produces coordinates [V].** Two LLM calls are involved.
   - The *chat* LLM (Sonnet/Opus) only emits a pending "rearrange" card: a note, optional item ids and products.
   - A second *relations* LLM (`AI_MODEL`, default `claude-haiku-5-5`) emits a small vocabulary of semantic relations per item: `against`, `centeredOn`, `facing`, `beside`, `under`, `onSurface`, `above`, `onWindow`, `zone`.
   - A deterministic engine turns the relations into poses.
2. **The engine has three layers [V]:**
   - **L1** is a generic greedy relation solver that places one item at a time and uses a lexicographic score.
   - **L2** is a set of hand-built group generators for the living/TV group and the dining group (plus a bedroom scorer). Each enumerates thousands of complete group layouts with an additive point cost.
   - **L3** is pipeline gates that choose between the input layout, the L1 result and L2 candidates.
   - L2 and L3 are behind feature flags. With the flags at their code defaults, only L1 runs.
3. **Quality depends on the combination of furniture [V].** Holistic, designer-like reasoning exists only for a few hardcoded combinations:
   - 1–3 seats + coffee table + rug + TV;
   - dining table + 2–8 chairs;
   - these two together;
   - a lone sofa.
   Everything else is placed by the greedy L1 solver, which has no global objective.
4. **Most failures observed in real runs come from where the components meet, not from one bad algorithm [O][V]:**
   - the relations LLM is not told where items currently are;
   - its answers are silently pruned (the "one relation object per item" rule dropped the sofa's `facing` relation in a real run);
   - group detection is fragile;
   - gate order allowed a bad result to be accepted because the input was also bad;
   - quality checks exist only on some routes;
   - the same design rule (TV distance, coffee gap, rug size) is defined 3–5 times with different numbers.
5. **Root causes, ranked:**
   1. The design knowledge is not represented as a reusable model. It lives as per-combination generators, slug tables and duplicated constants.
   2. L1 has no global layout objective, and the search is greedy with about 8 candidates per item.
   3. The relations interface between LLM and engine is lossy.
   4. There is no single quality gate shared by all routes.
   5. Scoring and gating are inconsistent across layers.
   LLM "reasoning ability" is a secondary factor.
6. **Recommendation:** keep the validator, walkway raster, candidate generators, L2 generators and capture/bench tooling. Add three things:
   - a declarative **functional-relationship model** (roles, pairwise relationships with distance/angle bands, zones), from which both generation and scoring are derived;
   - **one whole-layout objective** used by every route and every gate;
   - a **group-level search** (generate zone plans, then group candidates, then local improvement) that is generic over the relationship model instead of hand-written per combination.

---

## 1. Current architecture

### 1.1 Component diagram

```
┌──────────────────────────── apps/web (browser) ─────────────────────────────┐
│ Assistant.tsx ──text──▶ chat SSE ◀── "placement" card (rearrange)            │
│ DesignCards.tsx (PlacementCard.confirm)                                      │
│        │ intent {kind:'rearrange', note, moveItemIds?}                       │
│        ▼                                                                     │
│ useChatPlacement.tsx ──setForm(PLACE_ONLY, moveConsent)──▶ ai.store.ts       │
│        ▲                                         │ POST /designs/:id/ai/propose│
│        │ preview / apply / undo (editor.store)   │ body = FULL SceneDocument  │
└────────┼─────────────────────────────────────────┼───────────────────────────┘
         │ ProposalCore (full proposed scene)      ▼
┌────────┴─────────────────────── apps/api ─────────────────────────────────────┐
│ chat/  ChatService ── Claude Sonnet/Opus ── tools: get_my_design,             │
│        propose_rearrange (returns a CARD only; no geometry)                   │
│                                                                               │
│ propose/ AiProposeService.propose → ProposalPipeline.run                      │
│   A1 brief LLM, A4 selection LLM   (skipped for PLACE_ONLY)                   │
│   A5 relations LLM (AI_MODEL=Haiku) → relations on aliases (a1, e1, o1, z-…)  │
│        tolerant parser (drops/trims) → translate aliases → LayoutInput        │
│   A6 solve: scene-engine solveLayout (L1)                                     │
│   [flags] L2 group generators + L3 gates (seating-group.ts, mixedGroupsGate,  │
│           living-guard.ts, joint-zoning.ts, mixed-kitchen-zoning.ts)          │
│   optional repair LLM (only for unplaced items)                               │
│   final validation: validateScene → BLOCK / unreachable opening = fail        │
└───────────────────────────────────────────────────────────────────────────────┘
         │ uses
┌────────┴──────────────────── packages/scene-engine ───────────────────────────┐
│ layout/solve.ts (greedy loop) · candidates.ts · scoring.ts · effective.ts     │
│ groups.ts · kinds.ts · useZones.ts · walkway.ts · coffeeFront.ts              │
│ layout/seatingArchetypes.ts · diningArchetypes.ts · bedroomScoring.ts         │
│ layout/rules/* (design-rule registry; off | shadow | active)                  │
│ validation.ts (validateScene: BLOCK / WARNING)                                │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Responsibilities

| Component | Responsibility | Produces coordinates? |
|---|---|---|
| Chat LLM (`AI_CHAT_MODEL_BALANCED/STRONG`, defaults Sonnet / Opus; `api/config/env.schema.ts:166-168`) | Understand the user's request. Call `get_my_design`, then `propose_rearrange`. | No. The tool schema has no geometry fields (`api/ai/chat/design-tools.ts:30-54`). |
| Web | Send the full editor scene. Preview, validate, apply as one undo step. | No |
| Relations LLM (`AI_MODEL`, default `claude-haiku-5-5`) | Emit relations per item alias (`api/ai/propose/stages/relations.ts:23-42`) | No. The prompt says "never coordinates" (`stages/common.ts:30`) and "You never compute positions". |
| Pipeline (`api/ai/propose/pipeline.ts`) | Orchestration, budgets, alias translation, gates, final validation | No (passes engine output through) |
| L1 solver (`engine/layout/solve.ts`) | Candidate poses per item and greedy selection | **Yes** |
| L2 generators (`engine/layout/seatingArchetypes.ts`, `diningArchetypes.ts`) | Whole-group pose enumeration | **Yes** (committed as fixed poses) |
| Validator (`engine/validation.ts:1118 validateScene`) | Hard geometric legality | No |

**Answer to "LLM coordinates vs relations":** the LLM produces **semantic relations**, and the engine resolves them [V].

### 1.3 Feature flags (read at call time)

| Flag | Code default | Effect | Local dev `.env` during audit |
|---|---|---|---|
| `AI_SEATING_GROUPS` | off | Master switch for L2/L3 (seating, dining, mixed gate, joint zoning, accent passes) and for the chat `intent` field. Reader: `seating-group.ts:14`. | true |
| `AI_SEATING_GENERATOR` | **on** (only `0/false/off` disables) | L2 generator vs "ghost fix only" | unset (on) |
| `AI_DESIGN_RULES` | off | `off` / `shadow` (measure only) / `active` (rules steer generators). Reader: `engine/layout/rules/modes.ts:9`. | active |
| `AI_TARGETED_MOVE` | off | Chat can name items to move. Gives `get_my_design` item positions. Bypasses all group logic. | 1 |
| `AI_PLACE_MIXED_DINING` | off | Chat "place" of living + dining via a generator | 1 |
| `AI_PLACE_VIA_GENERATOR` | off | Experimental | – |

`.env.example` says to keep `AI_SEATING_GROUPS` off in production. `infra/.env.production.example:57` sets it to true. **Actual production values: [U].**

---

## 2. End-to-end execution flow ("arrange the furniture logically")

| # | Stage | Where | What happens |
|---|---|---|---|
| 1 | Save and send | `web/assistant/Assistant.tsx:484-510` | The open design is saved first, because chat tools read the *saved* design. The body is `{text, mode, designId}`; no scene is sent. |
| 2 | Chat routing | `api/ai/chat/router.ts` | Text with a `designId` is at least "standard" (Sonnet). Phrases like "tüm oda" are "complex" (Opus). The fast tier (Haiku) has **no design tools** (`chat.service.ts:332`). |
| 3 | Chat LLM | `chat.prompt.ts` | Arrange rule (verbatim): "When the user asks to arrange, tidy or fix the layout … first read get_my_design. If it already has items, call propose_rearrange". |
| 4 | Scene the chat LLM sees | `design-tools.ts:469-483` | Room bbox (`widthM`, `depthM`), ceiling, openings; ≤ 40 items with `{name, category, dimsCm}`. **Positions only if `AI_TARGETED_MOVE`.** No floor polygon, no wall indices. |
| 5 | Card | `design-tools.ts:314-365` | Returns `{kind:'rearrange', note(≤200), moveItemIds?, seatingIntent?, products}`. The card is streamed to the web. |
| 6 | User confirms | `web/assistant/DesignCards.tsx:227-244`, `web/editor/useChatPlacement.tsx:253` | `setForm({mode:'PLACE_ONLY', moveConsent:true, brief: note})`. **`seatingIntent` is dropped by the web** (no occurrence in `apps/web/src`) [V]. |
| 7 | Request | `web/editor/ai/ai.api.ts:100-125`, `ai.store.ts:311` | `POST /designs/:id/ai/propose` with the **full SceneDocument**, `allowMoveManual:true`. The client timeout is 98 s. |
| 8 | Service | `api/ai/propose/propose.service.ts:53-233` | Steps in order: ownership, idempotency, version check, entitlement, baseline evaluate (BLOCK → `BASELINE_BLOCKED`), lease, quotas, `pipeline.run`. |
| 9 | Prelude | `pipeline.ts:545-558` | No `moveItemIds`, so **every scene item is a moved instance**. |
| 10 | Brief/selection LLMs | `pipeline.ts:560-727` | Skipped for PLACE_ONLY. |
| 11 | Instances | `pipeline.ts:1151-1176 buildInstances` | Moved items become rows `{alias, slot:'moved', category, anchor, sizeM}`. **No current pose is included** [V]. |
| 12 | Group pre-plan (flagged) | `pipeline.ts:1283-1383`, `seating-group.ts:221-306` | Detects seating/dining. Living + dining gives `MIXED_GROUPS`, then `mixedGroupsGate` (`pipeline.ts:~1500-1770`). |
| 13 | Relations LLM (A5) | `pipeline.ts:2100-2108` | Haiku, `effort:'low'`, 4096 tokens. Input: room summary (walls with index/length/compass/opposite walls, openings), 9 server zones `z-left…z-centre`, fixed items with positions, moved items without positions, and the brief. Over 20 items, the call is split into parallel chunks. |
| 14 | Tolerant parse | `stages/relations.ts:~150-310` | Bad fields are trimmed and bad relations dropped. Codes: `SHAPE, UNKNOWN_ITEM, DUPLICATE, UNKNOWN_REF, …`. **"One relation per item: the first wins"** (`relations.ts:238-239`). |
| 15 | Translate | `pipeline.ts:2321` | Aliases become real ids. The anchor is derived from the relation kind. |
| 16 | L1 solve | `engine/layout/solve.ts:230` via `coffeeFront.ts:122` | Greedy placement (section 3). The solve runs in a worker pool (`AI_SOLVER_WORKERS`). |
| 17 | L2/L3 (flagged) | `pipeline.ts`, `seating-group.ts` | L2 group candidates are compared with the input and the L1 result. The winner is committed as fixed poses, and the rest is re-solved with L1. |
| 18 | Repair LLM (optional) | `pipeline.ts:2187-2222` | Runs **only** when items are unplaced or relations are invalid. It never runs for a valid but poor layout. |
| 19 | Final gate | `pipeline.ts:755-805` | Fails on any `BLOCK`, unreachable opening, or unpriced item. `ITEM_OVERLAP`, `WALKWAY_CLEARANCE` and `DOOR_CLEARANCE` are only WARNINGs here (the L1 solver itself treats them as hard). |
| 20 | Respond | `pipeline.ts:2399-2501` | `ProposalCore` (the full proposed scene, unplaced reasons, warnings). Not saved to the design. |
| 21 | Preview / apply / undo | `web/editor/ai/ai.store.ts:459, 672`, `editor.store.ts:4324` | Merge into the current scene and re-validate. Only *new* BLOCKs veto. One history commit, so one undo restores the previous scene. |

**Budgets [V]** (`api/ai/propose/stage-runner.ts:62-85`):
- 80 s deadline + 2 s grace, with 8 s reserved for the solver;
- $0.03 cost cap per proposal;
- at most 5 calls (hard limit 10);
- **one retry for the whole proposal**.

---

## 3. Layout engine

### 3.1 L1: greedy relation solver (always on)

Call chain: `solveLayout` (solve.ts:230) → `solveLayoutWith` (288) → `solveRetries` (354) → `preferenceSolve` (832) → `solveCore` (914) → `solveWith` (928). The greedy loop is at solve.ts:1574.

1. **Effective relations** (`engine/layout/effective.ts:185`). The model's relations are merged with code defaults that fill *absent fields only*:
   - wall-hugging, bed and focal kinds go back to a wall;
   - a coffee table goes in `front` of the sofa at `coffeeGap 0.45 m`;
   - armchairs go in a `ring` around the coffee table;
   - a rug covers the coffee table;
   - nightstands go `beside` the bed;
   - dining/desk seats get slots;
   - the TV unit gets a `focal` pair on the wall the sofa faces.
   Constants are `PAIR_OFFSETS` (effective.ts:105-124) and `VIEWING_BAND` 1.5–3.5 m (effective.ts:131).
2. **Ordering** (`solve.ts:1496-1530`): largest footprint first, then the larger area×height. Group members follow their anchor in `ROLE_ORDER`. Hard dependencies are `onSurface`, `above`, `beside`, `under`, `centeredOn item`; `facing` only adds an ordering edge.
3. **Candidate generation** (`engine/layout/candidates.ts:292`; lazy and best-first by heuristic):
   - **Wall slots** (516-687): every 0.2 m from the centre outward, back to the wall, snapped flush (`SNAP_THRESHOLD 0.12`). Samples in front of windows are deferred.
   - **Free floor** (689-736): the relation point, then 0.15/0.25/0.5 m offsets, then a 0.25 m grid in the zone, then a 0.25 m grid over the room. Without a relation, the start point is the **room bbox centre** (`relationPoint`, candidates.ts:44-87).
   - **Surface** (449-488): the host's top surface (`itemSurfaceSupport`). This is how the TV is placed on the TV unit.
   - **Dining chairs**: slot poses only.
   - **Rotations**: wall normal; a neighbour's rotation; the angle toward the `facing` target, axis-snapped within 15° (`effective.ts:759-776`); otherwise 0/90/180/270°.
4. **Selection per item** (`select`, solve.ts:1642-1736):
   - Candidates are validated in generation order.
   - The search **stops after about 8 admissible candidates** (`ADMISSIBLE_ALTERNATIVES = 8`, solve.ts:97; ×4 inside zones).
   - A "perfect" score stops immediately.
   - There is **no backtracking, no global objective and no random restarts.**
5. **Group transactions** (solve.ts:1743, 1950-1980): an anchor plus up to 8 soft members are posed together, giving one level of lookahead. A group envelope reserves space for the group (solve.ts:178-219).
6. **Whole-layout retries** (solve.ts:354-680; coffeeFront.ts:87-137): no-loss re-solve, relaxed side-on, reseat, displacement, ghost fallback and a coffee-front variant.
   - They are kept by **count of placed items / pinned drift**, not by layout quality.
   - The exception is `keepCoffeeFront`, which compares `layout/quality.ts` metrics.

### 3.2 L2: group generators (flag `AI_SEATING_GROUPS`)

**Seating/TV generator** (`engine/layout/seatingArchetypes.ts`):
- **Enumeration** (≈1000-1050): focal wall × spot × formation {single, L, facing, U, U-open} × seat order × table turn {0, 90°} × table slide (0.25 m steps) × lateral shift {0, ±0.6 m} × seat gaps {0.35, 0.7, 1.2, wall}.
- **Ranking and validation:** the pool is trimmed to max(1200, 40·limit) and ranked by additive cost. At most 12·limit (192) candidates are validated (`validateScene` + walkway). The top 16 distinct candidates are returned.
- **Seats:** at most 3 (`TOO_MANY_SEATS`).
- **Rotations:** quarter turns only (`notQuarterTurn` reject).
- **Lone-sofa mode:** a sofa with no table, rug or TV.

**Dining generator** (`engine/layout/diningArchetypes.ts`):
- table centre on a 0.2 m grid × 2 turns × chair patterns (long sides and ends) × rug turn;
- chairs sit 0.06 m off the table edge, facing it;
- a pull-out of at least 0.6 m behind each chair is a hard gate.

**Bedroom:** scorer only (`engine/layout/bedroomScoring.ts`), used to keep the input or take the L1 result. **There is no bedroom, desk or study generator** [V].

### 3.3 L3: gates (api)

**Single-group rearrange path** (`seating-group.ts:221-306`, `pipeline.ts:1283-1383`):
1. Score the input group and the L1 group with the L2 cost (`evaluateSeatingLayout`).
2. Keep one of them if it is within `ALREADY_GOOD_MARGIN = 5` points of the best candidate (seating-group.ts:116) and passes the extra clauses (rugRule, sightLine, lone-sofa terms, windowBlock < 3, glare < 1.25).
3. Otherwise commit generated rank 1, 2 or 3 and re-solve the rest with L1. Losing an item gives `REST_ITEM_UNPLACED`.

**Mixed living + dining path** (`pipeline.ts:~1500-1770 mixedGroupsGate`):
1. Plan each group with the other group fixed at its *input* poses.
2. Run the commit checks in order: overlap, rest-solve, zone clearance, re-gate, no new BLOCK, `LIVING_WORSE_THAN_INPUT` (`living-guard.ts`, margin 0.5), `LIVING_BELOW_FLOOR` (absolute floor, `living-guard.ts:101`).
3. If that fails, run **joint zoning** (`joint-zoning.ts`): split the long axis with 40% or 50% for dining, at either end; 2 dining × 6 living candidates per split; the dining end is nearest the serving source or the entrance door.
4. If that fails, keep the input (`FALLBACK_INPUT_KEPT`).

### 3.4 Individual items or groups?

| Items | How they are placed |
|---|---|
| Living (sofa / armchairs / coffee table / rug / TV) and dining (table + chairs) | As whole groups, but only with the flag and only within the supported combinations (section 5.4) |
| Everything else: wardrobe, bed, desk, bookcase, lamps, plants; and the living/dining groups when the flag is off or the combination is unsupported | **One item at a time** by L1 |

The engine **does** compare multiple complete candidates at L2/L3. It **does not** at L1, which simply validates and greedily accepts.

---

## 4. Scoring system

### 4.1 Hard constraints

| Constraint | Code | Validator severity | L1 solver | Where |
|---|---|---|---|---|
| Inside room / boundary | `ROOM_BOUNDARY` | BLOCK | hard | validation.ts:702 |
| Ceiling / headroom | `VERTICAL_BOUNDARY`, `TOO_TALL_FOR_ROOM` | BLOCK | hard | validation.ts:719-736 |
| Door / window frames | `OPENING_FRAME_COLLISION` | BLOCK | hard | validation.ts:865-885 |
| Columns, joinery | `STRUCTURE_COLLISION`, `JOINERY_*` | BLOCK | hard | validation.ts:884-901 |
| Door swing arc | `DOOR_SWING` | BLOCK | hard | validation.ts:913 |
| Surface support (TV on unit) | `ANCHOR_SURFACE` | BLOCK | hard | validation.ts:~1221-1380, surfaceSupport.ts |
| Floor-item overlap | `ITEM_OVERLAP` | **WARNING** | **hard** | validation.ts:1405-1430; solve.ts:87-95 |
| Door front strip (0.6 m) | `DOOR_CLEARANCE` | **WARNING** | **hard** | validation.ts:927 |
| Opening reachability: 0.6 m path from the entrance to **every** opening, windows included | `WALKWAY_CLEARANCE` | **WARNING** | **hard** | walkway.ts; validation.ts:1563 |
| Captured scan objects | `CAPTURED_OVERLAP` | WARNING | hard | validation.ts:1434 |

The solver promotes four validator WARNINGs to hard (`unsafeCodes`, solve.ts:87-95). The **final pipeline gate does not** (pipeline.ts:793). This means:
- an editor-made layout can be legal for the validator but unreachable for the solver;
- a group committed by L2 is protected only by the generator's own checks.

### 4.2 L1 score: lexicographic vector (`engine/layout/scoring.ts:494-504`)

```ts
return [ 0,                                                   // hard (inadmissible never scored)
  explicit * EXPLICIT_VIOLATION_WEIGHT + missedDefault + alignment, // violation
  soft.intrusion ?? 0,                                        // use-zone overlap (m²)
  windowFrontArea(...) + strip,                               // window front (m²)
  soft.comfort ?? 0,                                          // breaks 0.8 m corridor (0/1)
  residual, facing, 0.15 - nearest, sampleIndex ];
```

| Key (rank) | Formula | Weight / constant | Line |
|---|---|---|---|
| violation (1) | Named-wall relation not flush (gap > 0.02 m) or angle > 10° → `explicit++`; outside model zone → `explicit++`; missed wall default → +1; seat turned > 30° off the TV or > 90° off its target → +1; opening misalignment `err/(scale+err)` | `EXPLICIT_VIOLATION_WEIGHT = 2`, `FACING_VIOLATION_WEIGHT = 1` | scoring.ts:408-493 |
| intrusion (2) | m² overlap with other items' use zones (front 0.45–0.8 m by kind) | 1 | solve.ts:1445; useZones.ts:60-113; kinds.ts:132-148 |
| windowFront (3) | m² of footprint within 0.4 m of a window | `WINDOW_FRONT_M = 0.4` | scoring.ts:222, 285-354 |
| comfort (4) | 1 if the candidate breaks a 0.8 m corridor that existed before | soft | useZones.ts:28-31 |
| residual (5) | Distance to relation point / room diagonal; flush gap; distance along wall from centre/aim; rug corners | 1 | scoring.ts:391-451 |
| facing (6) | Angle error to the preferred facing | 1 | scoring.ts:460-467 |
| clearance (7) | `0.15 − min(0.15, nearest neighbour gap)` | 1 | scoring.ts:489 |
| sampleIndex | Generation order | tie-break | |

**Combination:** strict lexicographic comparison (`compareScores`, scoring.ts:534). Earlier keys dominate completely, so there is no trade-off between keys.

**Does it guide the search?** Only inside the first ~8 admissible candidates per item. The generation order *is* the search.

### 4.3 L2 seating cost (`seatingArchetypes.ts`; additive points, "1 = mild, ≥ 5 = serious")

| Term | Formula (as coded) | Line |
|---|---|---|
| tvDistance | `wTv·1.5·|d/diag − 2.0|` plus band penalty (band 1.5–2.5·diag, soft 1.2–3.5·diag, slopes 2 and 6); `diag = TV width / 0.87` | 748-753 |
| tvAngle | `wTv·(0.08·max(0, best−10°) + viewer step + per-seat > 100°: 2.5, > 60°: 0.4)` | 755 |
| facing (conversation) | Pair-distance penalties (ideal 2.1–3.0 m), perpendicular pairs, diameter > 3.6 m: 10/m, 2.5 per seat facing away | 760-774 |
| deadFloor | `min(2, 0.5·max(0, freeW − groupW − 1.5))` | 787 |
| centring | `min(2, 0.8·max(0, |airFront − airBehind| − 0.5))` | 794 |
| tvGap | `max(0, 0.6 − gap)·5` + per seat `max(0, 0.5 − gap)·6` | 800-806 |
| coffee | gap < 0.35: 8/m; 0.35–0.50: 0; larger: 2.5/m (+3/m beyond 0.9) | 812 |
| axis | `5·max(0, |table offset| − 0.05)` | 824 |
| rug / rugRule | 0.35 per uncovered front leg, +2 if the table is off the rug, rule breach 3 (soft pass 3 + 10/m) | 826-886 |
| balance | `2·max(0, |visual-weight centroid − axis| − 0.1)` with weight = area·(0.6 + H/2) | 890-893 |
| placement | Sofa back gap 0.2–0.9 m: 2.5 ("neither against the wall nor properly floating") | 896-905 |
| focalWall | TV on window wall +1.5, on door wall +0.8 | 923 |
| doorBack, window, windowBlock | Seat back to door within 1.5 m: +1; solid in door swing: +4; window access/light zones 0.3–4; window coverage > 15% → 3 + … | 1080-1145 |
| path | `(0.9 − walkwayWidth)·10` | 1346/1366 |
| lone sofa | loneWall / loneFront / zoneClear: 3 + slope each; loneCentre 0.25/m | 949-980 |
| flag terms | seatView 0.03/°, coffeeComfort 6/m, seatEndClear 3/m, tvWallCentre 0.5/m, tvGlare 2.5·fraction, tvWallChange 1.5, armchairView 0.03/° | various; `rules/*.ts` |

**Intent weights** (`INTENT_WEIGHTS`, 395-398): `tv: {tv 1, facing 1, perp .5, axis 1, tvGap 1}`, `conversation: {tv .2, facing 2, perp 1, axis .2, tvGap .2}`.

**Hard rejects:** seatOverlap; seat–table gap < 0.30; seat > 60° from both table and focal; no seat within 30° of the TV; table < 0.35 m from the TV unit; rug oversize (`RUG_PAST_GROUP_M 0.5` per side) or on seat (`RUG_ON_SEAT_M 0.35`); dining in the sight line / within 0.9 m (only with the `diningZone` option); walkway < 0.6; `validateScene` not ok.

### 4.4 L2 dining cost (`diningArchetypes.ts:217-317`)

| Term | Formula |
|---|---|
| symmetry | 8/m off axis beyond 0.06; 1 per chair imbalance; 0.7 for a lone end |
| endChairs | 0.4 each |
| crowd | 8/m |
| facing | 2.5 per chair not facing (toward < 0.95) |
| overlap | 2 |
| frontGap | ≤ 2 |
| pullout | 10/m below 0.75 m (hard at 0.6) |
| centring | 2/m beyond 0.25, ≤ 4 |
| axis | 0.5 |
| rug | ≤ 4 + ≤ 3 + 1 |
| windowBlock, doorSwing, path | 4 for doorSwing; shared formulas otherwise |
| flags | tableClearance 2 + 2·(0.6 − lane); flushEnd 1; servingPath `min(6, 2·(d − 1.5)) + 1.5·crossings` |

### 4.5 Guards and floors (api, uncommitted AI-31 work)

| Function | Rule | Line |
|---|---|---|
| `livingDesignerScore` | distance `2·(max(0, 1.8 − d) + max(0, d − 3.5))`; facing > 30° → 3 + 0.1/°; dining in sight line → 5; coffee 4/m outside 0.35–0.50 + 2/m lateral > 0.2 | living-guard.ts:63-86 |
| "worse" check | result > input + 0.5 | living-guard.ts:17 |
| `livingFloorCheck` (absolute) | facing ≤ 30°, sofa-front→TV 1.5–3.5 m, no dining furniture in the sight line, coffee gap 0.30–0.55 m and between sofa and TV | living-guard.ts:101-125 |
| `diningGuardScore` | chair > 30° off: 3; chair gap > 0.30: 4/m; living–dining gap < 0.9: 2/m | living-guard.ts:131-165 |

### 4.6 Design-rule registry (`engine/layout/rules/registry.ts`)

Rules: servingPath, tv.screenGlare, tv.centreHeight, tv.unitWidth, rugCoversSeats, orphanCoffee, tableClearance, allSeatsView.
- Mode is off/shadow/active (`AI_DESIGN_RULES`).
- In shadow mode they **only measure**. In active mode some are wired into the L2 generators.
- `rugCoversSeats`, `tv.centreHeight` and `tv.unitWidth` default to shadow.

### 4.7 Post-hoc metrics (evaluation only)

- `engine/layout/quality.ts` (walkway, orientation errors, floating, window front);
- `engine/layout/cohesion.ts` (focal 1.5–3.5 m, coffee 0.3–0.6 …).

They are used by benches and `keepCoffeeFront`. They are not a global objective.

### 4.8 Missing, ineffective or conflicting criteria

| Problem | Evidence |
|---|---|
| **Two incompatible aggregations.** L1 is lexicographic and L2 is additive. L3 judges L1's result with the L2 cost, which L1 never optimised. | scoring.ts:494; seating-group.ts:264-292 |
| **The same rule has different numbers in 3–5 places.** Sofa→TV: generator 1.5–2.5·diag, guard 1.8–3.5 m, floor/cohesion/solver 1.5–3.5 m. Coffee gap: 0.35–0.50 / 0.30–0.55 / 0.3–0.6 / default 0.45. Rug oversize: generator 0.5 m per side vs `rules/rugCoversSeats.ts` 0.3 m. Chair facing: generator ≈ 18° vs guard 30°. Seat slug lists differ between files. | audit notes C §4.3 |
| **Lexicographic rank inversions.** `windowFront` (rank 3) beats `residual` (rank 5), so an item pinned by the model can be pushed off its relation point to avoid a window band. `violation` beats everything, so one missed wall default outweighs any facing quality. The 0.8 m comfort corridor is binary. | scoring.ts:494-504 |
| **`clearance` key counts rugs and tucked chairs as 0 m neighbours,** so `isPerfect` rarely fires (cost only). | validation.ts:1523-1536 |
| **No criterion for:** generic symmetry/rhythm along a wall, alignment of multiple items to a shared axis, visual balance across walls, circulation *between zones* (only entrance → openings), approach space to a bed side or wardrobe in L1, room-type/zone semantics beyond LLM rectangles. | audit notes B §5-6 |
| **Absolute quality floor exists only on the mixed living + dining rearrange route.** FULL_ROOM, single-group rearrange, mixed-kitchen and chat "place" routes have none. | pipeline.ts (only callers of `livingFloorCheck`) |
| **The repair LLM triggers only on unplaced items,** never on a valid but poor layout. | pipeline.ts:210, 2187 |

---

## 5. Spatial and semantic intelligence

### 5.1 How the engine knows what an item is

Only via `ProductDims.categorySlug`, a Turkish catalogue slug (`hali`, `kanepe`, `sehpa`, `tv-unitesi`, `yemek-masasi`, `sandalye` …). There are **three separate classification tables**:
1. `validation.ts:171-237 productKind`
2. `kinds.ts:22-67 LAYOUT_KIND_SLUGS`
3. group/seat lists duplicated in `groups.ts`, `effective.ts`, `seatingArchetypes.ts:177`, `rules/tv.ts`, `rules/allSeatsView.ts`, `living-guard.ts`

The only generic fallback: an unlisted FLOOR item with height ≥ 1.0 m and depth ≤ 0.7 m is treated as wall-hugging (`kinds.ts:84-106`). **No product "function" attribute is used** [V].

### 5.2 Capability matrix

| Capability | Status | Generic or hardcoded | Evidence |
|---|---|---|---|
| Functional relationships | Partial | Generic *mechanism* (5 kind-pair rules `seat/front/ring/focal/flank`, 4 group types), keyed to slug tables | groups.ts:131-290; effective.ts:424-640 |
| Facing / orientation | Yes | `facing` relation is generic; seat-turned-away violation only for the `seating` kind; TV viewing band for TV × sofa/armchair | scoring.ts:460-485; effective.ts:105-138 |
| Functional grouping | Yes (living, dining, bed, desk), with holistic layout only for living/dining | Hardcoded generators | seatingArchetypes.ts; diningArchetypes.ts |
| Room zoning | Weak | LLM picks among 9 fixed bbox rectangles; joint zoning only for TV-living + dining; mixed kitchen only in FULL_ROOM with a cabinet run | room-summary.ts `serverZones`; joint-zoning.ts; mixed-kitchen-zoning.ts |
| Furniture-to-wall | Yes | Kind-based wall default, flush snapping | effective.ts; candidates.ts:516-687; snap.ts |
| Accessibility / circulation | Partial | Generic reachability (0.6 m hard, 0.8 m soft) from the entrance to openings only | walkway.ts |
| Clearance / usable space | Partial (soft) | Use zones per slug (front 0.45–0.8 m), chair pull-out (dining generator), bed side access (bedroom scorer only) | kinds.ts:132-148; diningArchetypes.ts; bedroomScoring.ts |
| Collision avoidance | Yes (hard in solver) | Generic | validation.ts; solve.ts:87-95, 1169-1221 |
| Support / vertical placement | Yes | Generic surface anchor + height map; wall mount height by slug; ceiling items | candidates.ts:449-488; surfaceSupport.ts |
| Alignment | Partial | Axis snap within 15° (generic); `beside` back-alignment; `centeredOn opening` | effective.ts:759; scoring.ts:29 |
| Symmetry | Partial | Dining chairs, nightstands, seating axis only | diningArchetypes.ts; bedroomScoring.ts |
| Visual balance | Partial | Seating group `balance` term only | seatingArchetypes.ts:890 |
| Non-quarter-turn layouts | No | Rejected in L2 | `notQuarterTurn` |

**Conclusion:** the low-level geometry is generic and solid: collision, support, walls, reachability, the relation vocabulary. The *design intelligence* (what makes a living room or dining area good) is **hardcoded per combination**, and each new combination needs a new generator or new slug-table entries.

### 5.3 Fragility of group detection [V]

- **Living generator.** `prepare` collects *all* seats, the first `sehpa`, the first `hali` and all `yan-sehpa` in the scene, not only moved ones. If any of them is not requested or is locked, the whole living generator returns `LOCKED_OR_UNSUPPORTED` (seatingArchetypes.ts:456-470). One unmoved dining rug therefore disables living-group design.
- **Mixed detection.** It is triggered by the slug pair `yemek-masasi` + a seat slug (seating-group.ts:231). The "living set" is *everything else that moved*.
- **Living guard.** It requires a sofa *and* a TV in the input (living-guard.ts:41-52). Armchair-only or conversation groups get no guard, no floor and no joint zoning.

### 5.4 Combinations with holistic (group-level) treatment

| Combination | Treatment |
|---|---|
| H1 | 1–3 seats {kanepe, moduler-kanepe, koltuk, berjer, puf, armut-koltuk} + ≤ 1 sehpa + ≤ 1 hali + side tables + a focal (TV/fireplace/bare wall) |
| H2 | Lone sofa |
| H3 | Dining table + 2–8 chairs + optional rug |
| H4 | H1 + H3 in a rearrange (mixed gate, joint zoning) |
| H5 | Mixed kitchen (FULL_ROOM only) |
| H6 | Bedroom (scorer only) |

**Not covered** (fall back to greedy L1): desk/study, more than 3 seats, two coffee tables, two dining tables, benches, reading corners, bed + seating, bookcase walls, any new category.

---

## 6. Concrete scenario: dining table + 4 chairs + sofa + TV + TV stand

**Request:** "Arrange the furniture in this room logically."

### 6.1 Observed evidence [O]

Two real runs by the project owner were captured on 2026-11-30. Both used a 5.0 × 6.5 m room:
- door on wall 0 at offset 0.9 m, width 0.9 m;
- window on wall 2 at offset 2 m, width 1.2 m, sill 0.9 m.

The furniture was the scenario's items **plus a coffee table and a rug**. Captures: `renoda-captures/layout/proposal-013a8fe84f86bf93`, `…/proposal-0a300935adf86212`; outside the repo.

**Run 013a8fe8 (reasonable input: sofa on the west wall facing a TV on the east wall, dining in the middle).**
- *What the relations LLM emitted* (stage-0001):
  - chairs `beside` the table, `left`/`right` with a 0.1 m gap, i.e. a row, not around the table;
  - sofa `facing` the TV unit with `zone z-centre`, but **no `against` wall**;
  - TV unit `against wall 3`;
  - rug `under` the sofa only.
- *Seating record:* dining `INPUT_KEPT`; living generator `FALLBACK / NO_FEASIBLE_CANDIDATE`.
- *Result at that time (before the AI-31 fixes):* the fallback greedy solve put the sofa on the window wall, partly over the window, and the TV unit on the door wall. The TV was **5.8 m from the sofa, with the dining table in the line of sight**. This was far worse than the input.

**Run 0a300935 (bad input: dining in the middle, sofa on the window wall, TV on the door wall).**
- *Stage-0001:* the sofa relation came back as `"zone": "z-nw','facing':'a27"`, with the model gluing `facing` into the zone string. The repair step (`diagnostics.repaired`) kept the zone and **dropped `facing`**.
- *Stage-0002 (the retry):* the model sent `{item: a26, zone}` and `{item: a26, facing: a27}` as two objects. The parser's "first wins" rule dropped the second as `DUPLICATE`, **again losing `facing`** (`relations.ts:238-239`).
- *Seating record:* dining `INPUT_KEPT`; living `FALLBACK / NO_FEASIBLE_CANDIDATE`.
- *Result at that time:* the sofa faced the window wall; the coffee table was behind it on the window side; the TV unit was on the east wall at 90° to the sofa. It was accepted because the never-worse guard was *relative* and the input scored even worse.

**Current code, replaying both runs with the captured model answers.** The bench specs were run during this audit:

```
cd apps/api && AI_SEATING_GROUPS=true AI_DESIGN_RULES=active \
  pnpm exec vitest run -c test/placement-bench/vitest.config.ts \
  test/placement-bench/tv-dining-rearrange.spec.ts test/placement-bench/tv-dining-bad-start.spec.ts
→ tv-dining-rearrange 5/5 passed, tv-dining-bad-start 3/3 passed
```

- **Good input:** the kept-dining plan has no feasible living group, so **joint zoning** moves the dining group to the entrance end and the living group to the window end.
- **Bad input:** the kept-dining result fails the absolute floor (`LIVING_BELOW_FLOOR`), and joint zoning commits a floor-passing plan:
  - sofa faces the TV;
  - sofa front to TV 2.00 m;
  - coffee gap 0.42 m;
  - living–dining gap 1.26 m;
  - sight line clear.
- A targeted move does not pull the dining group in.
- **Caveat:** these fixes are recent and uncommitted. The owner had not retested them in the app at audit time. Captures are only for the newest owner runs.

### 6.2 Stage-by-stage trace of the exact 7-item scenario (no coffee table, no rug) [P]

The exact 7-item room was **not executed**. The trace below is derived from code.

1. **Chat.** Sonnet reads `get_my_design` (no positions unless `AI_TARGETED_MOVE`) and calls `propose_rearrange` with a note. No `seatingIntent` reaches the server, because the web drops it.
2. **Request.** PLACE_ONLY, `allowMoveManual`, no targets. All 7 items are moved instances (`a1…a7`) with **no current pose**.
3. **Relations LLM (Haiku, low effort).** Typical output, based on the two captures: chairs `beside` the table (left/right) or bare; sofa `facing` the TV unit plus a `zone`; TV unit `against` some wall; TV `onSurface` the TV unit. Risks:
   - a second relation object for the same item is dropped;
   - there is no explicit "sofa against wall";
   - the 9 zones are bbox rectangles that ignore openings.
4. **Effective relations (L1).** The relations recognised are:
   - TV `onSurface` TV unit (support);
   - TV unit = `focal`, sofa → focal pair: the TV unit goes on the wall the sofa faces, within the viewing band 1.5–3.5 m;
   - chairs → dining `seat` slots around the table (pitch ≥ 0.6 m, tuck 0.1 m).
   The sofa is a seating anchor with no coffee table, and the sofa/TV pair is not related to the dining group at all.
5. **With flags off (code default):** greedy L1 only.
   - **Order** (by footprint): sofa, table, TV unit, chairs, TV.
   - **Sofa:** placed first, from its relation point (a zone centre or the room centre) or a wall slot if the model said `against`. Its `facing` target is not yet placed, so `facing` is only an ordering edge.
   - **Table:** placed next, in its zone, with no knowledge of the future sofa→TV sight line.
   - **TV unit:** goes on the wall the sofa faces, if that wall slot is still admissible.
   - **Not checked anywhere in L1:** whether the dining group blocks the sofa→TV line of sight; any separation between the living and dining zones.
   - The first ~8 admissible candidates per item decide everything.
6. **With `AI_SEATING_GROUPS` (+ `AI_DESIGN_RULES=active`):** the table + sofa slugs give `MIXED_GROUPS`, so `mixedGroupsGate` runs:
   - **Dining:** the dining generator plans table + 4 chairs (2 + 2, pull-out ≥ 0.6 m) with the living group at its input poses. The input is kept if it is within 5 points.
   - **Living:** the seating generator gets 1 seat, no table, no rug, a TV focal and intent `tv`. Lone-sofa mode does not apply because a TV exists. It plans `single` formations against each TV wall spot with `diningZone` clearance 0.9 m and a sight-line reject.
   - **If the kept dining group leaves no room:** `NO_FEASIBLE_CANDIDATE`, then joint zoning (the living guard applies because there is a sofa and a TV unit) splits the room along its long axis, with dining at the entrance or serving end.
   - **Floor check:** `livingFloorCheck` applies facing ≤ 30°, distance 1.5–3.5 m and a clear sight line. There is no coffee clause because no coffee table exists.
   - **If nothing passes:** the input is kept.
7. **Final gate.** No BLOCK and all openings reachable. The result goes to the preview.

### 6.3 Why the result can be functionally incorrect

| Failure | Mechanism | Evidence |
|---|---|---|
| Sofa not facing the TV | `facing` dropped by the parser (duplicate or repaired zone string) | [O] captures |
| Chairs in a row / odd sides | The LLM uses `beside` for chairs. The L1 seat slots fix this only when the default applies (the model's field takes precedence if present). | [O] stage-0001; [V] effective.ts:218-266 |
| TV seen across the dining table | No sight-line criterion in L1; the sight-line check exists only in the mixed L2 path | [V] |
| Sofa floating mid-room or on the window wall | No wall relation from the model; zone centre as the start point; greedy order (sofa first) | [O] 013a; [V] candidates.ts:44-87 |
| Living and dining zones not separated | Zoning only via LLM bbox rectangles in L1; joint zoning only with flags + sofa + TV | [V] |
| Bad result accepted | Relative never-worse guard (now partly fixed by the absolute floor, on the mixed route only) | [O] 0a30; [V] |
| Arrangement ignores the existing good layout | Moved items have no current pose in the LLM prompt, so every rearrange starts from a blank slate | [V] pipeline.ts:1170-1176 |
| Window/door logic overrides design | Walkway reachability to *every window* at 0.6 m is hard. This blocked centring a 1.99 m sofa under a 1.2 m window in an owner test. | [V] walkway.ts; [O] earlier owner test |

---

## 7. Root-cause analysis (ranked by impact)

| Rank | Root cause | Category | Impact | Evidence |
|---|---|---|---|---|
| **1** | **Design knowledge is not a reusable model.** Functional relationships (seat↔focal distance/angle, seat↔table gap, chair↔table tuck, zone separation, sight lines, approach clearances) are encoded as (a) per-combination generators, (b) three slug tables and (c) constants duplicated with different values across L1, L2, the guards, the rules and the metrics. Each new combination or failure needs new code. Coverage holes therefore fall straight to greedy L1. | Missing semantic relationships + scene representation | Highest: determines every unsupported room and every inconsistency | §4.8, §5.1-5.4; seatingArchetypes.ts:456-470; living-guard.ts:101; rules/rugCoversSeats.ts |
| **2** | **L1 has no whole-layout objective, and its search is greedy and myopic:** largest-first order, about 8 admissible candidates per item, no backtracking, retries judged by item count. Inter-item design relationships that are not encoded as a relation (sight line, zone separation) are invisible to it. | Optimisation algorithm + candidate generation | High: it is the default path and the fallback for every L2 failure | solve.ts:97, 1496-1530, 1642-1736; §3.1 |
| **3** | **The LLM↔engine interface is lossy.** The relations LLM: <ul><li>does not see current poses of moved items;</li><li>is limited to one relation object per item, so extra objects are silently dropped;</li><li>cannot express "sofa against wall *and* centred on the window *and* facing TV" robustly within the refinement rules;</li><li>picks among 9 coarse bbox zones;</li><li>runs on Haiku at low effort with one retry for the whole proposal.</li></ul> `seatingIntent` from chat is dropped by the web. | Integration + prompt design + scene representation | High: wrong or missing relations in real runs | [O] captures; relations.ts:238-239; pipeline.ts:1170-1176; stage-runner.ts:302 |
| **4** | **No single quality gate across routes.** <ul><li>The final gate checks only legality (BLOCK/reachability).</li><li>Designer floors and never-worse checks exist only in `mixedGroupsGate`/joint zoning.</li><li>The repair loop reacts only to unplaced items.</li></ul> A legal but poor layout is returned whenever it comes from another route. | Constraint enforcement + integration | Medium–high | pipeline.ts:755-805, 2187; living-guard.ts callers |
| **5** | **Inconsistent scoring semantics:** <ul><li>lexicographic L1 vs additive L2;</li><li>L3 compares L1 output using a cost L1 never optimised;</li><li>rank inversions (windowFront > residual);</li><li>hand-tuned "points" with no shared scale;</li><li>several criteria that only measure (rules in shadow mode).</li></ul> | Scoring functions | Medium | scoring.ts:494-504; seating-group.ts:116, 264-292; rules/modes.ts |
| 6 | **Fragile group detection and routing:** <ul><li>one unmoved rug disables the living generator;</li><li>the mixed path splits on the slug pair;</li><li>the guard requires sofa + TV;</li><li>a targeted move bypasses all group logic;</li><li>some behaviour differs by route (FULL_ROOM vs rearrange vs place).</li></ul> | Integration | Medium | seatingArchetypes.ts:456-470; seating-group.ts:231; pipeline.ts:1297 |
| 7 | **Hard rules that override design intent:** <ul><li>window reachability at 0.6 m treats every window like a door;</li><li>the L2 seating generator is quarter-turn only;</li><li>3 seats at most.</li></ul> | Constraint enforcement | Low–medium (specific cases) | walkway.ts; `notQuarterTurn`; `TOO_MANY_SEATS` |
| 8 | **LLM reasoning itself** | LLM reasoning | Low–medium. Errors are mostly format errors and under-specification that the interface makes likely. The engine, not the LLM, owns geometry. | [O] captures |

**Verdict on the candidate causes listed in the brief:**

| Candidate cause | Verdict |
|---|---|
| Missing semantic relationships | Primary (#1) |
| Optimisation algorithm | Major (#2) |
| Candidate generation | Major (#2) |
| Integration | Major (#3, #4, #6) |
| Scene representation | Contributing (#1, #3) |
| Scoring functions | Contributing (#5) |
| Constraint enforcement | Contributing (#4, #7) |
| Prompt design | Contributing (#3) |
| LLM reasoning | Minor (#8) |

---

## 8. Existing components that should be preserved

| Component | Why keep it |
|---|---|
| `engine/validation.ts` `validateScene` (BLOCK/WARNING, surface support, door swings, frames, structures) | Mature, generic, shared by client and server; the correct authority for legality |
| `engine/layout/walkway.ts` raster reachability | Generic, fast and deterministic. Its policy (windows as targets) should become configurable, not replaced. |
| `engine/layout/candidates.ts` (wall slots, surface spots, floor grids, flush snapping) | Good primitive pose generators, reusable by any higher-level search |
| Relation vocabulary + alias translation + tolerant parser | Keeps the LLM out of geometry, which is the correct split. Extend it; do not abandon it. |
| L2 generators (`seatingArchetypes.ts`, `diningArchetypes.ts`) | Proven group enumerators with real validation. They should become *instances* of a generic group generator, and their cost terms become relationship definitions. |
| `living-guard.ts` floor concept, joint zoning | The right ideas (absolute floor, zone plans), currently too narrow in scope |
| Design-rule registry with off/shadow/active modes | A good rollout mechanism for new criteria |
| Bench harness (`apps/api/test/placement-bench/*`), captures (`AI_CAPTURE_LAYOUT_DIR`), `presentation-checklist.spec.ts` | Essential for regression-safe iteration and replay of real runs |
| Web preview/apply as one undo step | Correct UX contract |

**Nothing above is shown to be insufficient enough to warrant replacement.** The problems lie in what sits between and above these components.

---

## 9. Recommended architectural improvements (prioritised)

Effort: **S** < 1 week, **M** 1–3 weeks, **L** > 3 weeks (one engineer; rough estimate).

### P0: fast, high impact (interface and gates)

1. **Fix the lossy relations interface (S).**
   - Merge multiple relation objects for the same item (field-wise) instead of "first wins". Report a conflict only when fields actually clash.
   - Reject escaped or JSON-in-string values with a targeted retry rather than silently dropping fields.
   - Carry `seatingIntent` through the web card.
   - Include **current poses** of moved items in the relations prompt (as `currentM` + wall), so "rearrange" can preserve good parts.
2. **One designer quality gate for every route (S–M).**
   - Generalise `livingFloorCheck` / `diningGuardScore` into a single `layoutFloorCheck(scene)` that iterates over detected groups.
   - Call it after *every* commit path: single-group, FULL_ROOM, mixed-kitchen, place, ghost-fix fallback.
   - Add a repair or fallback trigger for "valid but below floor", not only for "unplaced".
3. **Single source of truth for design constants (S).** One `designStandards.ts` (TV distance in TV diagonals and metres, coffee gap, rug margins, chair tuck/facing, zone gap, walkway widths), imported by L1 defaults, L2 costs, guards, rules and metrics.

### P1: the generic relationship model (highest long-term impact)

4. **Declarative functional-relationship model (M–L).** Replace slug lists and per-combination logic with data:
   - **Roles** per product, derived from category plus *dimensional/functional attributes* (has a seat front, is a focal, is a surface, needs approach depth). Keep the slug as one input, not the only one.
   - **Relationship templates** between roles: `faces(seat, focal, distance = k·focalWidth ∈ [a, b], angle ≤ θ)`, `front(table, seat, gap ∈ [g1, g2])`, `around(chair, table, tuck, pitch)`, `flank(nightstand, bed)`, `clear(approach, depth)`, `sightLine(seat, focal, blockers = other groups)`, `separate(zoneA, zoneB, ≥ d)`.
   - **Groups** emerge as connected components of satisfied templates. Arbitrary combinations (3 sofas, desk + bookcase, bed + reading chair) are then handled without new code. Only a new *template* needs definition, not each combination.
   - From each template, derive automatically: (a) candidate anchors for generation, (b) a normalised cost term, (c) a floor check. This removes the 3–5× duplication.
5. **One normalised whole-layout objective (M).**
   - A weighted sum of template satisfaction (each normalised to [0, 1] per violation unit), circulation (zone-to-zone paths, not only entrance → openings), clearance, balance/symmetry and window/door terms.
   - Used by L1 retries, L2 ranking, L3 gates and the final gate.
   - Keep hard constraints in the validator only.
   - The lexicographic L1 vector can stay as the *per-item local* ranking, but whole layouts must be compared with the shared objective.

### P2: search

6. **Hierarchical generic search (L).**
   - **(a) Zone plan.** Allocate functional zones (living, dining, sleeping, work) from groups and room shape: generalise `joint-zoning.ts` from 2 groups and a long-axis split to N groups with openings and serving sources.
   - **(b) Group candidates.** Generate per zone from templates, reusing `candidates.ts` and the existing L2 enumerators as specialised fast paths.
   - **(c) Combine.** Beam search over the group candidates.
   - **(d) Improve.** Local improvement (swap walls, shift, rotate; cheap because validation is incremental), scored by the shared objective.
   - **(e) Leftovers.** The greedy L1 handles only accessories and leftovers.
   - The time budget already exists (8 s solver reserve; worker pool).
7. **Make hard rules intent-aware (S–M).** Window reachability as a configurable policy (doors and balcony doors: hard; windows: soft or "reachable from either side"). This avoids blocking classic "sofa under window" layouts while keeping the owner's safety intent. *This is an owner decision: the owner previously chose to keep the current rule.*

### P3: LLM role

8. **Use the LLM for intent, not micro-relations (M).**
   - With a template model, the LLM chooses *which* template variants and zones apply: "TV wall = north", "dining near kitchen", "conversation layout", "keep the bed where it is".
   - The engine enumerates and scores.
   - Upgrade the relations stage from Haiku/low effort for whole-room rearranges, or keep Haiku but make its output smaller and robust.
   - Add an LLM *critic* step (optional): show the result as a structured summary and ask for a ranked list of violations. Map them to template weights. Never to coordinates.

### Suggested order

| Order | Items | Why |
|---|---|---|
| 1 | P0-1, P0-2, P0-3 | Days of work; directly addresses the observed failures |
| 2 | P1-4 + P1-5, behind a shadow-mode flag using the existing registry and benches | Measure the new objective against existing scenes before letting it steer |
| 3 | P2-6 | Retire per-combination generators gradually, once the template model reproduces their bench results |

---

## 10. Verification status and open items

| Item | Status |
|---|---|
| LLM emits relations only; engine computes poses | [V] |
| Flow, stage order, budgets, flags | [V] (production flag values [U]) |
| L1 algorithm, score vector, constants | [V] (spot-checked `ADMISSIBLE_ALTERNATIVES = 8` at solve.ts:97 and the score vector at scoring.ts:494-504) |
| L2 cost terms and constants | [V] from code reading; some line numbers approximate (±10) |
| Duplicate-relation drop (`relations.ts:238-239`) and loss of `facing` in real runs | [V] + [O] |
| Moved items sent without current pose (`pipeline.ts:1170-1176`) | [V] |
| Unmoved rug disables living generator (`seatingArchetypes.ts:456-470`) | [V] code; not reproduced with a scene |
| `seatingIntent` dropped by web | [V] (`grep` finds no occurrence in `apps/web/src`) |
| Bench results for the scenario family | [O] 5/5 + 3/3 passing on current uncommitted code |
| Exact 7-item scenario without coffee table/rug | [P] not executed |
| Brief/selection prompts, AI panel FULL_ROOM UI, `AiClient` schema enforcement | [U] not read |
| Production environment, real-user outcome rates | [U] |

**Note for the reviewer:** the AI-31 changes cited (absolute floor, joint zoning, lone-sofa mode, rug limit 0.5 m per side) are **uncommitted work in progress**. Anything described as "current code" refers to that working tree, not to a released build.
