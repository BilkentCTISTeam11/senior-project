# CV3-05a — Kitchen editor UX on web and WebView

ClickUp: `z8tj1hrvfg` (parent `z8tj1hrvfa`). Status: **spec rev 2.1, 2026-11-04** (05a1a as implemented, §4.6 block).
- Rev 1 had two independent reviews, both "approve with changes":
  - the architect review ([CV3-05a-architect-review.md](CV3-05a-architect-review.md): M1–M9, m1–m16);
  - the interior-architect review ([CV3-05a-interior-review.md](CV3-05a-interior-review.md): R1–R16).
- Every finding is applied or routed as the owner decided; the disposition is in §15. No code has changed.
- **Rev 2** changes: the owner answers (below); the interior kitchen programme and the shared obstacle predicate (§4);
  the drag, drop and save rules (§5–§6); the gesture fixes (§6.4); the non-modal sheet (§6.1); the part split (§10).

Source: branch `feature/cv3-01a` at `2b61a30d`. It includes `dbb970f6` (cornice returns, CV3-04 O7) and the cornice
review fix.

**Owner decisions (2026-11-04)**

| # | Decision |
|---|---|
| OD1 (Q1) | **Tool location:** a "Mutfak" item in the Özelleştir menu plus a "Mutfak tasarla" card at the top of the catalogue's Mutfak branch. No rail button. Template products stay out of search and favourites; `mutfak-modulu` stays hidden. |
| OD2 (Q2) | **Auto-fill on** by default, with **"Boş başla"** as the alternative. |
| OD3 (Q3) | **Default look:** white matt fronts, steel bar handle, white carcass, **worktop "Beyaz kuvars"** (`white-quartz`), plinth in the front colour, cornice off. |
| OD4 (Q4) | **Corners:** L corner module by default, with the interior fallbacks: L is disabled, with its reason, when an opening or a wall end is within 0.90 m. Three chips (L köşe / Kör köşe / Köşesiz) plus one **"Devam eden duvar"** toggle, defaulting to the longer wall (§4.2). |
| OD5 (Q5) | **Wall units on** by default. Height from the ceiling: **0.90 when the lowest ceiling over the run is ≥ 2.45 m, else 0.72**; the bottom never goes below **1.40 m**. Doors: the corner side or the longest stretch; the other side is opt-in (+1 placement). |
| OD6 (Q6) | **Fridge is a mandatory explicit choice** in setup: **Solo** (70 cm gap, default) / **Ankastre** (tall unit) / **Mutfakta değil**. It goes at the run end closed by a side wall. Fill = standard widths plus the scribe-filler rules (§4.4). |
| OD7 (scope) | Every 05a rule of the interior review is in 05a (R1–R11). R12 (end panel in the front colour) is an owner-gated line-revision follow-up. R13–R15 go to CV3-06; R16 is later. |

Builds on:
- [CV3-00](CV3-00-custom-furniture-plan.md) rev 3.2;
- [CV3-01a](CV3-01a-contracts.md);
- [CV3-01b](CV3-01b-config-tables.md);
- [CV3-02](CV3-02-carcass-geometry.md);
- [CV3-03](CV3-03-run-engine.md) rev 2.1 with every "As implemented" block;
- [CV3-04](CV3-04-run-parts.md) rev 2.1 with 04a/04b/04c and O7;
- [CV2-13](CV2-13-mobile-editor-gestures.md) §A/§B (the gesture model the owner accepted on 2026-10-28);
- validation notes CV3-02/03/04;
- ClickUp `z8tj1hrenu` and `z8tj1hv0ue`.

## 1. Scope

**In:**
- the **Mutfak** tool: pick walls (straight, L, U; room walls or one partition face), choose the corners, the fridge
  and the options, create the BASE runs and optional WALL runs, and auto-fill them with a kitchen programme (sink,
  cooking-zone marker, fridge position, scribe fillers, end panels);
- module editing: insert, move along the run, swap, resize, configure, change type, delete;
- run settings: fronts, handle, carcass, worktop, plinth, cornice ("Tavana kadar kapat"), corners, gap fill, end
  panels, adding a wall run, reattach, delete;
- opening the 03c locks through one run-action channel that keeps server parity;
- touch, mouse and keyboard input at phone width and in the Expo WebView, aligned with CV2-13 §B for run members;
- planner warnings: aisle, short worktop, wall obstacles;
- the room- and structure-edit warnings and the floor-plan run outline (handed over by CV3-03 §1 and CV3-04 §1);
- the tests, and the owner phone test (including the Low Power re-measurement, CV3-03 §10).

**Out:**
- appliances, slots, sinks/hobs as recess guests, `HOB_CLEARANCE` and the 06 programme rules R13–R15 (06);
- prices (05b);
- islands (D7);
- moving a module between runs;
- changing a run's wall (only reattach);
- the CV2-13 redesign for **free** items;
- R12 (line revision, owner-gated, §13);
- R16 (later);
- gas meters and fuse boxes as obstacles: there is no category for them today (§13).

## 2. Verified current state (`2b61a30d`)

| Fact | Source |
|---|---|
| **Locks:** `isRunLocked` covers members and slot guests. `changesRunContent` refuses any generic commit that changes run content except deletion. | `apps/web/src/editor/runs.ts:33-37`, `:63-95`; `editor.store.ts:1983-1992` |
| **Member refusals:** `moveItem`, `setItemAnchor`, `setRotation`, `replaceItem` and `swapFamilyMember` refuse members. | `editor.store.ts:2239`, `:2330`, `:2360-2362`, `:2468`, `:2548` |
| **Commit:** `commit()` derives poses last. Transient commits add no undo entry. `setDragging(false)` pushes undo **without any check**. Undo depth 30. | `editor.store.ts:1919-1966`, `:1983-2016`, `:150` |
| **Save:** `doSave` does not look at `dragging`. Autosave runs after 2 min idle. A server BLOCK is shown as `editor.blockedSave`. | `EditorPage.tsx:17`, `:84-116`, `:121-128` |
| **Server save:** refuses **any** BLOCK left after the S/G baselines. | `apps/api/src/rooms/designs.service.ts:316-323`, `:765-772` |
| **`addItem`** refuses products without `asset.glbUrl`. | `editor.store.ts:2018-2023` |
| **Engine ops:** `place` checks overflow, corner limits and doors only. Window, stack and corner-module conflicts appear only in validation. | `runs/ops.ts:58-92`; `runs/issues.ts:85-131`; `runs/structural.ts:169` |
| **Corner limits** exist only for checked corners. A NONE corner keeps the assignment that clears (Q first on a tie). L forces owner Q. | `runs/corners.ts:121`, `:177-186`, `:189-199` |
| **Gaps and extent:** gaps do not count before a fixed corner end; the extent starts at `t = 0`, so a door inside it conflicts. | `runs/layout.ts:108-123` |
| **`openEnds`:** `start`/`end` are low-u/high-u **in wall direction**, plus `legB` and mid-run ends (gaps, steps). | `runs/parts.ts:77-81`, `:735-740` |
| **Door spans** already include `OPENING_END_MARGIN` 0.05. | `openings.ts:14`, `:36`; `runs/openings.ts` |
| **Hinge:** `hinge 'L'` puts the handle on the module's local +X edge, so the hinge is on local −X. That is the viewer's left when facing the front (local +X = the run's wall `dir` on room walls). | `carcass/parts.ts:362-380` |
| **Limits:** `RUN_ITEM_LIMIT` 60 per design (validation) and per run above the stored count (API). 8 runs. `placementCount` counts a run as one placement. The free plan has 15. | `customFurniture.ts:16`, `:184-191`, `:350-358`; `designs.service.ts:528-541`; `bootstrap/plans.ts:40` |
| **Slots:** empty slots raise no issue; slot codes need a guest. | `customFurniture.ts:150-180`, `:330-337` |
| **Palette read** (flag on, ACTIVE line, current revision payloads) exists. The editor catalogue covers only products in the scene (C8). | `config-lines.controller.ts:87-95`; `config-lines.service.ts:163-206`; `editor.api.ts:179-196` |
| **Line data:** 17 templates; carcass `panelT 0.018`, `plinthH 0.10`, `toeRecess 0.05`, `wallUnitBottom 1.45`; worktops include `white-quartz`. | `renoda-standard-line.v1.json` |
| **Camera:** `enabled={!dragging}` on the orbit controls. The locked-tap slop is 10 px; CV2-13 §B uses 6 px. | `three/CameraRig.tsx:368`; `PlacedItemMesh.tsx:1453`; CV2-13 §3 B1 |
| **Sheet:** the phone wrapper is `absolute inset-0`, with a backdrop button that closes the sheet; 78 % height; one `sheet` slot in the store. | `sheets/Sheet.tsx:35-47`; `editor.store.ts:137-148` |
| **Page-zoom lock:** CV2-13 §A is not implemented (no `touch-action`, `touch-callout` or `gesturestart` in the editor). | grep `apps/web/src/editor` |
| **No-go categories** exist: `petek`, `kombi`, `termosifon`, `klima`. There is none for a gas meter or fuse box. | `catalog-manifest/data/canonical-leaves.json:44`, `:68`, `:87` |
| **Plan deviation:** CV3-00 §5.3 names a CV2-12 `requestPlacement` layer; it does not exist. | grep `requestPlacement apps/web/src` → none |

## 3. Decisions (ADRs)

**ADR-05a-1: one run-action channel; the generic guard stays.**
- `commit()` keeps `changesRunContent`.
- Every run edit is a named store action on `commitRun` (§5.1).
- Rejected: teaching every generic action about runs. That is more surface, and every free-item path (drag, nudge,
  anchor, replace) could then move a member by accident.
- No bypass remains (architect review, M6): undo and redo restore states validated earlier; `setRoom` writes no run
  field; saving waits while dragging (§5.1).

**ADR-05a-2: no new scene field.**
- The corner direction is stored by geometry: the owner's end module at `ownerOffsetMin`, the joiner's at
  `joinerReserve`.
- The server's `normalise` only derives poses (`designs.service.ts:432`). Offsets, and so the choice, survive reloads,
  other clients and normalisation.
- The UI reads the current choice from `layout.corners` (`type`, `owner`) and stores nothing.
- The run look is the members' config. Plinth and cornice finishes are written explicitly and follow the fronts (§5.2).
- The fridge gap is where runs stop, not a stored item.
- No new capability key; v1/v2 stay as they are.
- Given up: an explicit `corners.owner` would survive a later rearrangement. Here, once the corner modules are moved
  away, the owner follows the arrangement again, which matches r4.

**ADR-05a-3: one shared obstacle predicate (`runObstacles`), and `RUN_GAP` ignores gaps it explains.**

```ts
interface RunObstacle { t0: number; t1: number; kind: 'door' | 'window' | 'tall' | 'noGo'; blocks: boolean; id: string }
function runObstacles(runs: RunsLayout, runId: string, scene: SceneDocument, dims: ProductDimsMap,
                      opts?: { planning?: boolean }): RunObstacle[];
```

- **Hard spans** (`blocks: true`, exactly the engine's BLOCK predicates, factored out of `issues.ts` and `runs/openings.ts`):
  - **BASE runs:**
    - doors;
    - windows whose sill is below a BASE-family member top + `WINDOW_WORKTOP_CLEARANCE`, using that member's
      `bottomOf + height`; the planner and chips use the template envelope top over the local floor.
  - **WALL runs:**
    - doors whose top is above the lowest member bottom;
    - windows that overlap the wall-unit band vertically;
    - BASE-run members taller than `FLOOR_TALL_MIN_HEIGHT` on the same wall or face.
  - **Tall members:** windows (`WALL_UNIT_OVER_WINDOW`).
- **Soft spans** (`blocks: false`):
  - `noGo`: placed items whose product category is in `KITCHEN_NO_GO = {petek, kombi, termosifon, klima}` and whose
    footprint lies within 0.30 m of the wall (R5);
    - BASE runs: floor or low items (bottom < 0.86 m);
    - WALL runs: wall-mounted items whose band overlaps the wall-unit band;
    - margin 0.05 m;
    - the engine reads the category slug from `ProductDims`;
  - with `planning: true` only, the planner comfort margins: doors **+0.05** (0.10 in total, R8), and windows **+0.05**
    on each side for WALL runs and tall units (R8). The engine's BLOCK margins stay as they are.
- **`RUN_GAP` suppression** (W only; m2):
  - a gap `[g0, g1]` is not reported when it lies inside the union of this run's obstacle spans, each widened by
    `FILLER_RANGE[1]` (0.15) on both sides;
  - the planning margins are not used here, so the server and the editor agree;
  - linear: the obstacles are sorted once per run, and the tall lookup uses the existing per-wall index of tall
    members (CV3-03b security 1);
  - a test pins that the `straight-door` golden's `RUN_GAP` (wall run, t0 1.2, width 0.8) is unchanged.
- **Users:**
  - the engine's `RUN_GAP`;
  - the planner (§4.3);
  - `fillRun` (it skips explained gaps);
  - the insert target chips;
  - the mid-drag check (§5.3).

## 4. Engine and planner (05a1a, pure TS, `packages/scene-engine/src/runs/plan.ts`)

### 4.1 Kitchen roles
`kitchenRoles(catalog, lineId)` resolves each role by module type, slots and option declarations, never by slug. The
mapping onto the 17 seed templates is unique (architect review, verified).

| Role | Rule |
|---|---|
| `baseFill` | `BASE`, no slots |
| `sinkBase` | `BASE_SINK` |
| `drawerBase` | `BASE_DRAWER` |
| `baseFiller` | `FILLER` |
| `cornerL` / `cornerBlind` | `BASE_CORNER_L` / `BASE_CORNER_BLIND` |
| `wallFill(h)` | `WALL`, height range contains `h`, no `panelOnly`, `doors` not only `[0]` |
| `wallFiller` | `WALL` declaring `panelOnly` |
| `wallCorner` | `WALL_CORNER` |
| `fridgeTall` / `ovenTall` / `tall` | `TALL_APPLIANCE` + `FRIDGE_INT` / + `OVEN_TALL`; `TALL` |
| `endPanel` | `END_PANEL` |

- If `baseFill`, `baseFiller` or `endPanel` is missing, the tool is disabled (`editor.kitchen.unavailable`).
- If `sinkBase` or `drawerBase` is missing, the planner omits that marker and the summary says so.
- `newModuleConfig(entry, {width, height?}, look)`:
  - `templateRev = currentRev`;
  - `depth = params.depth.min`;
  - options from the declared `default`, else the first value;
  - finishes only for the kinds in the template's `finishKinds`;
  - it must pass `resolveConfig`, else `refuse.config`.
- The fridge and oven tall templates have slots (06). An empty slot raises no issue (m15, §2).

### 4.2 Chain and corners
`kitchenChain(room, picks)`:
- Picks are normalised (sorted along the CCW ring, with the wrap from index n−1 to 0) and must form a contiguous
  chain of 1–3 room walls, or be exactly one structure face.
- A reflex vertex splits the chain into unlinked straights.
- Refusals:
  - `tooMany`;
  - `notAdjacent`;
  - `faceMixed` (a face picked together with anything else, m4);
  - `hasRun`: the picked stretch overlaps a run of the same kind. A second run on the same wall is allowed when the
    stretches are disjoint (door splits, m4).

`CornerChoice = {type: 'L' | 'BLIND' | 'NONE', owner: 'P' | 'Q'}` (OD4):
- **UI:** three chips (L köşe / Kör köşe / Köşesiz) and one **"Devam eden duvar"** toggle. The toggle is shown only for
  Kör and Köşesiz; its default is the **longer** wall, and Q on a tie. L forces owner Q.
- **Disable L with its reason** (`corner.lBlocked`, R9) when, within 0.90 m of the vertex on either leg, there is:
  - a hard or planning obstacle;
  - a wall end;
  - a no-go item.
- **Then preselect:**
  - Kör when its owner leg has 1.055 m free (`ownerOffsetMin` 0.055 + 1.00) and the joiner leg has 0.60 m;
  - else Köşesiz.
- **Tie-break** between allowed choices: prefer the one that leaves 0 or ≥ 0.30 m before the next obstacle on each
  leg, never 0.15–0.30 m (R9).
- Outside 90° ± 5°, only Köşesiz.
- **WALL runs** choose `WALL_CORNER` (owner Q) or NONE. The default is `WALL_CORNER` when the WALL height is 0.72 or
  0.90 and its leg is free for 0.60 m. Otherwise NONE, with the **same owner as the BASE choice** (m1).
- `planCorner(room, vertex, kind, choice, ends)` returns `{ownerOffsetMin, joinerReserve}` for a forced assignment.
  It is a refactor of `resolvePair`'s `assign` with no behaviour change (the corner goldens stay).

Pinned at 90°:

| Choice | Owner min | Joiner reserve |
|---|---|---|
| BASE L | 0 (`[0, 0.90]`) | 0.90 |
| BASE BLIND 1.00 | 0.055 | 0.60 |
| BASE NONE | 0 | 0.60 |
| WALL corner | 0 (`[0, 0.60]`) | 0.60 |
| WALL NONE | 0 | 0.35 |

`editLimits(layouts, runId)`: L and BLIND keep the engine limits. For NONE, the run's limit is the owner minimum when
the partner's end already clears the joiner reserve; otherwise it is the joiner reserve (r4). An empty partner means
no limit; the post-check (§5.3) still applies.

### 4.3 Frames, heights and the fridge
- **Segments** are in wall coordinates `u` from the wall start, minus `runObstacles(…, {planning: true})`.
- **Doors split runs:**
  - on a corner wall, the stretch at the corner (a U back wall with a door becomes two runs, one per corner);
  - on a straight run, the longest stretch, ties toward the wall start;
  - the other stretch is an opt-in extra run (`doorSegment`, +1 placement, OD5).
- **Minimum lengths (R10):** a BASE run is not created or offered below 0.60 m, nor a WALL run below 0.40 m. The
  summary warns `shortWorktop` when the total BASE length is under 1.80 m.
- **End classes** follow CV3-04 §4.3:
  - **wall-closed:** against a room wall at a vertex that is not reflex and is ≤ 90° + 5°, or the attached end of a
    partition;
  - **corner joint**;
  - **open:** everything else (door side, fridge gap, partition free end, obtuse vertex).
- **Fixed end:**
  - one corner → that end, `inset 0`;
  - two corners → `START`, `inset 0`;
  - otherwise the wall-closed end, with `inset 0`;
  - with two or none: `START`, `inset` = the stretch start.

  `inset` always puts the fixed end at the first member.
- **Wall-unit height (OD5, R6):**
  - `c` = the lowest ceiling over the run's span (the I5 helper);
  - `h = 0.90` when `c ≥ 2.45`, else 0.72;
  - then `bottom = min(wallUnitBottom + h, c) − h`. When `bottom < 1.40`, step down to 0.54; if it is still below 1.40,
    no WALL run is created on that wall (summary `wallTooLow`);
  - with a tall unit or Ankastre fridge, the tall height is `wallUnitBottom + h` (2.35 for 0.90, 2.17 for 0.72 or
    0.54).
- **"Tavana kadar kapat":** when `c − top ∈ [0.02, 0.20]`, setup and run settings offer the cornice at height
  `floor_cm(c − top)` in the front finish. It is off by default (O6).
- **Fridge (OD6, R1):** a required choice. There is no default except Solo pre-selected and visible in the summary.
  - **Where:** the wall-closed end of the longest BASE stretch. It is never a corner end and never under a window. When
    no stretch has a wall-closed end, it goes at the far end, with summary `fridgeNoWall`.
  - **Solo:** width chips 60 / 70 (default) / 80 / 90.
    - The reserved gap is `[wall, wall + 0.05 + W]`; the 0.05 is the hinge-side clearance, R1.
    - The gap is outside every run's extent (no `RUN_GAP`), and it is forbidden for WALL fill as well.
    - The BASE run end next to it is open, so it gets an end panel.
  - **Ankastre:** `fridgeTall` 0.60 at that end, with a forced scribe filler between it and the wall (R2). The WALL run
    stops before it. Its hinge is on the side away from the worktop (R11).
  - **Mutfakta değil:** nothing is reserved.
  - **Optional extras:** Fırın boy / Kiler next to the fridge on the worktop side. They are off by default.
- **Aisle (R4):**
  - `runAisle(room, layout)` measures from 3 points on each BASE run's front (envelope depth + 0.02 overhang) along the
    inward normal to the opposite wall, a structure, or another run's front;
  - a U whose leg-to-leg front distance is < 0.90 m is refused (`aisle.refuseU`, suggesting L);
  - 0.90–1.00 m gives a summary W (`aisle.narrow`), as does any BASE run whose front is < 1.00 m from a wall or
    structure;
  - these are planner and run-settings warnings only, not validation codes, so there is no parity impact.
- **No-go items (R5):** they are soft obstacles. The summary names them ("Kombi nedeniyle üst dolap bırakılmadı").
  Nothing is ever built around a combi or gas appliance.

### 4.4 Programme and fill
Per BASE run, in order:
1. corner modules;
2. fridge or tall;
3. **sink** (R7);
4. **cooking-zone marker** (R7);
5. fill of the remaining intervals;
6. end panels;
7. hinges.

**Sink (`sinkBase`, R7):**
- The width is 0.80, else 0.90, else 0.60: the first that fits.
- Its ideal place is centred under the widest window on a BASE run whose sill is ≥ 0.88 (so not a hard obstacle) and
  that is not a no-go span such as a radiator. Without one, it goes at the centre of the longest run's free interval.
- The chosen offset is the 1 cm grid position nearest the ideal at which every **internal** interval (between fixed
  modules, or between a fixed module and a corner module) has a length in `REACHABLE` (§4.4 fill), and every
  open-end interval leaves a rest < 0.05 m.
- Ties go toward the fixed end.

**Cooking-zone marker (`drawerBase` 0.60, R7):**
- Same run as the sink when feasible, else the adjacent run.
- Constraints:
  - not under a window;
  - not adjacent to a corner module, tall unit or fridge gap;
  - ≥ 0.40 m from a side wall;
  - 0.60–1.20 m of worktop between it and the sink. Across a corner, the distance is the sum of both near edges'
    distances from the vertex minus 0.60.
- Ideal: 0.90 m from the sink; nearest feasible on a 1 cm grid, under the same interval rule.
- If nothing is feasible, there is no marker, with summary `noCookingZone`.

**Fill (`fillSegment(Λ, {forced, optional})`):**
- Λ is an interval after the fixed modules, obstacles and panel reservations (M4/R3: `panelT` from the line's
  `carcassDefaults`, per planned open end).
- Let `N = floor(Λ·100 + 1e-6)` cm.
- **Widths:** `{30, 40, 45, 50, 60, 80, 90} ∩ standards(fill role)`. Costs (×5 integers): 60 → 5; 80, 90 → 10;
  30/40/45/50 → 15. `REACHABLE` = the sums of these widths (0, 30, 40, 45, 50, 60 and every multiple of 5 from 70).
- **Fillers:** width 3–15 cm, cost `25 + |f − 5|` (target 5 cm, R2).
  - One filler is **forced** at each wall-closed end of the interval (R2).
  - At most one **optional** filler at a corner end, only when the run has no wall-closed end (a U back run).
  - Fillers are placed only next to a module (R3b).
- **Order of choice:**
  1. the largest coverage `ΣM + Σf ≤ N`;
  2. the lowest cost;
  3. the fewest pieces;
  4. the widths largest-first;
  5. smaller fillers.
- **Algorithm (m3):**
  - a DP over the exact module sum `s` for the minimum (cost, pieces);
  - a greedy largest-first reconstruction (`w` is taken when `best[s−w] + c(w) = best[s]`), which gives the
    lexicographic optimum without relying on a tie-break over the vector;
  - an outer loop over `s` and the filler widths.
- **No module fits** (N < 30): nothing is placed; a lone filler is never placed (R3b). The space stays free and the
  summary lists it.
- **Rests:**
  - a forced filler leaves a rest under 1 cm, kept at the wall (scribe; no issue);
  - an open end can keep a rest of up to 4 cm (for example N 76–79 without a filler); it sits beyond the end panel,
    outside the extent, and raises no issue;
  - a corner end (a U back run) can show a `CORNER_GAP` W when its rest is above 3 mm. This is documented and tested.
- **Order inside an interval:** largest first, from the run's fixed end. A forced filler sits against its wall.

**Fill vectors** (computed and cross-checked; unit tests; widths in cm; `+F` is a forced filler, `(F)` an optional
one):

| Λ (m) | forced | Result |
|---|---|---|
| 3.00 | 0 | 60 60 60 60 60 |
| 2.50 | 0 | 90 80 80 |
| 2.10 | 0 | 90 60 60 |
| 1.65 | 0 | 60 60 45 |
| 0.77 | 0 | 45 30 (rest 2 cm, open end) |
| 0.35 | 0 | 30 (rest 5 cm, open end) |
| 0.25 / 0.12 | 0 | nothing |
| 2.43 | 0 + optional | 60 60 60 60 (F3) |
| 1.20 | 0 + optional | 60 60 |
| 3.00 | 1 | 90 80 60 60 +F10 |
| 2.45 | 1 | 60 60 60 60 +F5 |
| 2.40 | 1 | 90 80 60 +F10 |
| 1.80 | 1 | 90 80 +F10 |
| 1.50 | 1 | 80 60 +F10 |
| 0.82 | 1 | 45 30 +F7 |
| 0.77 | 1 | 40 30 +F7 |
| 0.65 | 1 | 60 +F5 |
| 0.40 | 1 | 30 +F10 |
| 0.33 | 1 | 30 +F3 |
| 3.47 | 1 | 80 80 60 60 60 +F7 |
| 4.13 | 1 | 90 80 60 60 60 60 +F3 (cost 67 against 73 for 80 80 60×4 +F13; not a tie) |
| 2.104 | 1 | 80 60 60 +F10 (4 mm at the wall) |
| 3.00 | 2 | 90 80 60 60 +F5 +F5 |
| 2.40 | 2 | 90 80 60 +F5 +F5 |

**End panels (M4):**
- When "Açık uçlara yan panel" is on, `panelT` is reserved in Λ for every planned open end.
- After placement, `planEndPanels(room, scene, runIds)` maps each `openEnds` `u` to `t` through `fixedSideOf` and
  `sigma`:
  - **far end:** the panel is appended;
  - **fixed end without a corner:** `inset −= panelT` and every offset `+= panelT`, keeping the world poses;
  - **`legB`:** into the partner run after leg B, when it exists;
  - **mid-run gaps:** a panel on each gap edge when `gap − 2·panelT ≥ 0`, else skipped and listed;
  - **worktop steps:** none (they are banded, CV3-04 MJ1).
- The panel height is 0.86, or the neighbour's height next to a tall unit.
- WALL runs get no panel; O7's cornice returns close them.
- End panels keep the carcass finish until R12 (§13).

**Hinges (R11):** the planner sets `hinge` on single-door modules (width ≤ 0.60, `hinge` declared):
- toward the nearest closed end: a side wall, a tall unit or the fridge gap;
- away from an adjacent corner module;
- the Ankastre fridge away from the worktop.

`'L'` means a hinge on local −X, i.e. the viewer's left (§2). It is applied once at planning; the user can change it.

### 4.5 Kitchen vectors (scene tests; `u` = metres from the wall start; ceiling 2.60, so wall units are 0.90; fronts at 90°)
- **K1 — straight 4.20 m, wall to wall, window `[1.50, 2.70]` with sill 0.90, Solo 70.**
  - The fridge is at the START end (the window is centred, so the tie goes to START): gap `[0, 0.75]`.
  - BASE run `END` / `inset 0`:
    - panel `[0.782, 0.80]` (a 1.4 cm rest widens the gap);
    - 90 `[0.80, 1.70]`;
    - sink 80 `[1.70, 2.50]`;
    - 30 `[2.50, 2.80]` and 40 `[2.80, 3.20]` (hinge R);
    - drawer marker 60 `[3.20, 3.80]` (0.70 from the sink; 0.90 is infeasible);
    - 30 `[3.80, 4.10]` (hinge R);
    - F10 `[4.10, 4.20]`.
  - WALL run `END/0`: 30 `[0.75, 1.05]`, 40 `[1.05, 1.45]`, gap over the window (no `RUN_GAP`), 60 `[2.75, 3.35]`, 80
    `[3.35, 4.15]`, F5 `[4.15, 4.20]`. Nothing over the fridge.
  - Issues: none.
- **K2 — L: Q = 3.00 (vertex at its start), P = 2.40; far ends wall-closed; no openings; Solo 70; L corner.**
  - The fridge is at Q's far end: gap `[2.25, 3.00]`.
  - Q BASE `START/0`: L90 `[0, 0.90]`, 50 `[0.90, 1.40]` (hinge R, away from the corner), sink 80 `[1.40, 2.20]`, panel
    `[2.20, 2.218]`. No cooking zone fits: summary `noCookingZone`.
  - P BASE `END/0`, t from the vertex: 80 `[0.90, 1.70]`, 60 `[1.70, 2.30]` (hinge L, toward the side wall), F10
    `[2.30, 2.40]`.
  - Q WALL: WC60 `[0, 0.60]`, 60, 60, 45 `[1.80, 2.25]` (hinge R).
  - P WALL from 0.60: 90, 80, F10.
  - Corners are reciprocal; 4 placements; issues: none.
- **K3 — straight 3.60 m, wall to wall, door span `[0.20, 1.10]` (engine; planning `[0.15, 1.15]`), Mutfakta değil.**
  - BASE `END/0`: panel `[1.162, 1.18]`, 80 `[1.18, 1.98]`, sink 80 `[1.98, 2.78]`, 30 `[2.78, 3.08]`, 45 `[3.08, 3.53]`
    (both hinge R), F7 `[3.53, 3.60]`.
  - `[0, 0.15]` is not created (R10).
  - No cooking zone (`noCookingZone`).
  - WALL: 60 ×4 + F5 from 1.15.
  - The door-side panel does not touch the door span (fixes rev 1's false vector).
- **K4 — U, walls 2.40 / 3.00 / 2.40, room 3.00 × 2.40; L at both corners; Mutfakta değil; no windows.**
  - Back run: L90, sink 80 `[0.90, 1.70]` (tie toward the fixed end), 40 `[1.70, 2.10]`.
  - Legs: 80 60 +F10 (left, joiner); L90 + 80 60 +F10 (right).
  - Aisle: 3.00 − 2·0.62 = 1.76 m. OK.
- **K5 — the same U in a room 1.80 m wide:** leg-to-leg aisle 0.56 m → U refused (`aisle.refuseU`); L allowed.

### 4.6 Plan output and property test
`planKitchen(room, scene, catalog, request) → {runs, members, summary} | {refused}`:
- BASE runs get `plinth {plinthH, toeRecess, finish = front}` and `worktop {finish = white-quartz}` (OD3).
- WALL runs get `cornice` only when "Tavana kadar kapat" is on.
- Property test: rectangular and L rooms 2–6 m, 0–2 openings, every fridge option and corner choice. `validateScene`
  gives no BLOCK, and only listed WARNINGs: `CORNER_DEAD` (NONE), `CORNER_GAP` (U back rest), and `RUN_GAP 'shift'` only
  where the test lists it.
- Benchmark: `planKitchen` U ≤ 20 ms on the CI desktop, reported.

### As implemented (05a1a, rev 2.1 after the code, architect and interior reviews)

Commits `5d743c3a` (05a1a) and the review fix round. The reviews are
[CV3-05a1a-code-review.md](CV3-05a1a-code-review.md), the "05a1a re-check" in
[CV3-05a-architect-review.md](CV3-05a-architect-review.md) and the "Planner output review" in
[CV3-05a-interior-review.md](CV3-05a-interior-review.md).

**`runObstacles` (ADR-05a-3, R1, MJ2, n4).**
- `RunObstacle` also has `tallOnly`: a window above the worktop, a frame volume above it, or wall units over a tall
  band. It blocks tall members only and never explains a gap.
- `RunObstacleKind` adds `'structure'`.
- Options: `planning`, `baseTop`, `wallBand`, `tallTop`, `depth`, `room`.
- The hard set is now the engine's full set, as spans in the run's module band (clipped exactly):
  - the run's own doors and windows;
  - inward door swings of other walls and partitions (`DOOR_SWING`, floor members);
  - opening frames and sill ledges of any wall or face that reach the band, by height (`OPENING_FRAME_COLLISION`;
    above the worktop they are `tallOnly` for BASE runs);
  - columns and partitions (`STRUCTURE_COLLISION`).
- `planning` adds only the comfort margins: doors +0.05, windows +0.05 for WALL runs and talls.
- `runIssues(layout, scene, dims, room)` is the server path; the baselines are unchanged (W only).
- A public share computes dims with its product filter, so an unpublished no-go item can drop out and the share may
  show a `RUN_GAP` the owner does not (W only; accepted, n4).

**`RUN_GAP` rule (note 19).** A gap is explained when it lies inside the union of its run's obstacle spans (not
`tallOnly`) widened by `RUN_GAP_OBSTACLE_SLACK` = 0.30 (line v1: the narrowest fill module), and every obstacle-free
part of it is shorter than 0.30 (exclusive). Golden pins:
- `straight-door` is unchanged (its free part 1.20 → 1.55 is 0.35);
- `issues.test` `RUN_STACK_CONFLICT`: the wall-run gap under the tall unit is explained, so its `RUN_GAP` went (mn5).

**Parts (R2, note 20).**
- `wallEndClearance(polygon, wallIndex, side, depth)` (corners.ts, the `ownerWallMin` sweep) is the one acute
  wall-end clearance. The planner keeps wall-closed ends that far out, and `parts.ts` `wallEndClosed` calls an end
  within the clearance closed. The 90° goldens are unchanged; 89° and 87° are tested.
- `WORKTOP_CORNER_OPEN 'gap'` is not reported on an implicit (unlinked) corner when a hard obstacle lies between a
  run's end member and the vertex. Pairing in `resolveCorners` is unchanged (no G-key change).

**Planner deviations kept from rev 2.**
- *Splitting:* doors, structures, other runs and no-go items split a wall into runs (P4); windows and floor steps do
  not. Raised-area edges across the band are 1 mm split points; an area that covers the band only partly blocks it
  (MJ1, planner only).
- *Fixed ends:* an open end at a wall end keeps 1 mm off it. Stored offsets round inward, so no member leaves the room.
- *Corners:*
  - evaluated in chain order on shared walls;
  - `noneOwners` requires both legs free for 0.60;
  - a corner with no allowed choice is left unlinked. Its implicit joiner stops one plain-corner reserve short, and
    the summary says `cornerLeftEmpty`; `summary.corners[i].planned` is what was built (note 11).
  - A plain corner that one run does not reach is unlinked after the fill. The run that reaches it is refilled as a
    wall-closed end with its scribe filler; the other keeps clear (P4).
  - Corner minima are rounded up to the millimetre; off 90° they are computed with the widest fill module (1.20).
  - `planCorner` takes the role templates' sizes (n1).
- *Wall units (P8):* the top stays 2 cm under the lowest ceiling, stepping 0.90 → 0.72 → 0.54 → 0.36. So 1.95 m gives
  the 0.36 short unit and 1.80 m gives none. Under 2.20 m the summary adds `ceilingCheck`.
- *Talls (mn1):* a tall or built-in fridge whose template minimum height does not fit under the ceiling is dropped
  (`tallTooHigh`).
- *Fridge and talls (R3, D13):*
  - a full-height "Boy dolgu" (`boy-dolgu`, FILLER 0.03–0.15 × 2.00–2.40, front and carcass finishes; role
    `tallFiller`) scribes a tall stack to its wall: 5 cm, widening to 15 cm to close a leftover;
  - never a base filler beside a tall unit;
  - a line without the template keeps the interim (the tall straight to the wall, `tallScribe` in the summary).
- *End panels (R12, D13):* `yan-panel` revision 2 offers `frontFinish`; a panel of a revision that offers it is drawn
  in the front finish (`CarcassInput.frontPanel`), and stored revision-1 panels keep the carcass. The planner writes
  the look's front finish on new panels.
- *Line data (D13):* add-only on `renoda-standard-line.v1.json`: the `boy-dolgu` template is appended, and the
  `yan-panel` payload changes. The dev seed needs `--apply --revise-templates` (it creates `boy-dolgu` and revises
  `yan-panel`); the live seed is not covered.
- *Sink and cooking zone (P1, P6):*
  - the cooking zone is scored, not gated: worktop to the sink ≥ 0.40 (0.60–1.20 preferred, ≤ 2.00 measured along the
    fronts round corners); landing ≥ 0.30 each side and ≥ 0.40 to a side wall;
  - it is allowed beside an L module, but not beside a blind corner, a tall unit or the fridge gap;
  - without a window the sink (U back wall first, else the longest stretch, on a 5 cm stride) and the zone are chosen
    together; under a window the sink may move 0.10 m off-centre to reduce fragmentation.
- *Fill (P2, P5):*
  - no two modules under 0.50 side by side (merged into one custom width the template accepts);
  - one 30 at most, and only at a wall end;
  - no optional filler at an interval with an open end;
  - an internal rest widens a module before it becomes a filler;
  - a sub-centimetre rest behind a tall stack goes into the fridge gap or the scribe.
- *Wall runs (P7):* over a solo fridge gap they start at the base run's outer face (its end panel included).
- *End panels:* a panel is skipped (listed) beyond a corner end, outside the room, into an opening frame or a door
  swing, into a run obstacle, or nearer a corner's vertex than the run's minimum there. The fixed-end branch checks
  `panelInside` too (n2).
- *Summary:* `noGo` lines are one per item and kind; a radiator gets `note: 'petekMove'` (P9).
- *Stricter `hasRun`:* a multi-wall chain over a wall that already holds a BASE run is refused.
- *Other review items:* mn2 returns `'nothing'`; mn3 defaults each field; MJ3 adds `runMemberRotation`, which
  `plannedItem` / `sceneWithPlan` write and 05a1b's `buildRunMember` must write too.

**Re-review follow-ups (05a1a re-review and interior re-check).**
- *Facing legs (Q1):* the cooking zone may stand on a run facing the sink's. It is measured straight across, front to
  front, and accepted when the aisle is at least 0.90 and the sink–hob leg at most 2.70. It ranks after every in-range
  place along the worktop. The 2.20 m U and the radiator U now get one.
- *Tall scribe (Q2):* the Boy dolgu stays a 5 cm scribe; a leftover goes to the base modules (B: `F5 | fridge |
  sink 80 | 90 | F5`). Under a window the sink may move up to 0.25 m off-centre, at a cost, to avoid a poor joint.
- *Scribe at walls (R2):* a fixed module (sink, marker) keeps at least 3 cm from a wall-closed end; a filler fills it.
- *Gaps between modules:* a 3–15 cm gap with no module between two modules, or between a module and a wall-closed
  end, gets a filler instead of a `RUN_GAP 'filler'`. The sink and marker scoring avoids filler-only joints between
  modules.
- *Floor steps:* a step split is a zero-width cut. Modules touch it from both sides; the rest goes to the end away
  from the step. End panels and tall-stack shifts never cross a step (`STEP_STRADDLE`).
- *Residual rates:*
  - property test: `shift` 4.3 % and other run warnings 4.4 % of plans, gated at < 6 % each;
  - sweep: about 4.1 % and 5.0 %;
  - no BLOCK.
- *`cornerChangePlan` (R-mn1):* when a minimum shrinks (Δ < 0) and the run's chain reaches its far wall, no member
  moves. The freed corner-end span is returned in `freed` (`runId`, `t0..t1`), and `setCorner` (05a1b) fills it with
  `fillRun`. Tested: L → NONE on a planned 3.0 × 2.4 L.
- *Window rule (mn6):* `runObstacles` decides a window's base-blocking from the run-wide **highest** base-height
  member top (conservative: on a stepped floor a window over the lower part can count as hard). This is warning-only:
  it can only explain a gap or refuse a mid-drag position.
- *`yan-panel` revision numbering (R-mn2):* the front finish (D13) was added to the seeded v1 data in place.
  - On an existing database the seed with `--revise-templates` writes it as **revision 2**; revision 1 stays carcass
    only.
  - A freshly seeded database (a new e2e database, a re-seed) gets it as **revision 1**.
  - So `templateRev: 1` of `yan-panel` differs between environments. Stored members are unaffected (the carcass reads
    the member's own revision). Cross-environment fixtures and support should compare payloads, not revision
    numbers.
- *Prices (R-mn3, for 05b):* `wallEndClosed` now calls an end within `wallEndClearance` of an acute vertex closed.
  Stored runs at acute vertices lose a plinth or cornice return, and `runCostLines` return lengths shrink slightly.
  05b's price snapshots must be taken after this commit, so no stored quote shifts unexplained.

**Vectors (rev 2.1).** K1–K5 are pinned with P1/P2/P6/P7 applied:
- K1: 30 + 40 becomes 70; the wall units start at 0.782.
- K2 and K3 get a cooking zone.
- K4: the zone is on the right leg beside its L.

**`cornerChangePlan` (n3, for 05a1b `setCorner`).** Pure, in `runs/cornerChange.ts`:
- removes or replaces the corner module (the store builds the new config at the current revision);
- shifts the corner-end chain by Δ and ripples it;
- on overflow narrows the far forced filler to 0.03, then drops it, then refuses `overflow`;
- returns `link` for an implicit corner, so the store writes the reciprocal `corners`.

Tested: BASE L ↔ BLIND-P/Q/NONE-P/Q and WALL corner ↔ NONE at 90°, NONE P ↔ Q at 87°, and a corner module refused
at 80°.

**Property tests (mn4, note 18).**
- *Generator:* rectangles, L rooms, skewed quads (85–95°), obtuse rooms; columns, partitions with face A/B picks,
  raised floors, soffits, radiators, combi boilers; ceilings 1.90–2.80; wall-height overrides, door segments, every
  fridge and corner choice.
- *BLOCKs:* none in 564 + 1,882 plans.
- *Allowed warnings:* `CORNER_DEAD`, `CORNER_GAP` and `RUN_GAP 'shift'`; "Boş başla" may also show `RUN_GAP` and
  `WORKTOP_CORNER_OPEN`.
- *Residual warnings, gated by rate:*
  - `RUN_GAP 'shift'`: about 4–5 % of plans;
  - other run warnings: about 6–8 % of plans, all W. They are filler-size gaps of 3–30 cm beside fixed modules and
    `WORKTOP_CORNER_OPEN` (`angle` / `gap`) at skewed or obstacle-split corners. They are listed for a follow-up.
- *Benchmark:* U plan about 1.3–2.4 ms.

## 5. Store (05a1b) and the run-action channel

### 5.1 `commitRun`
`commitRun(mutate, {transient?, limit?}) → RunActionResult`:
1. **Enabled check.** `runEditingEnabled = customFurnitureEnabled && !readOnly`; otherwise refuse with
   `editor.run.locked`.
2. **Mutate and derive.** `mutate`, then `roundRun` (0.1 mm), then `deriveRunPoses` (as `commit`).
3. **Limits.** 8 runs and 60 members (`refuse.runs` / `refuse.modules`). With a `limit`, `placementCount(next) ≤
   limit`, else refuse with `editor.placementLimit` and the `/plans` link.
4. **Parity check** (not transient). Full `validateEditorScene`: `skipWalkway: false`, same baselines.
   - The issue identity is `code + details.runId + (details.key ?? sorted itemIds)` (M6).
   - An identity that is BLOCK in `next` but not in the current scene refuses the action; its Turkish text is the
     reason.
   - A pre-existing BLOCK (for example after a room edit) does not refuse the action, but it still fails the save
     through the existing `editor.blockedSave` path, as on the server. The "Uyarılar" tab lists it.
5. **Write.** One undo entry, `dirty`, autosave. A refusal changes nothing.

**Other guards:**
- `doSave` returns early while `dragging`, so neither Ctrl+S nor autosave sends a transient scene (M6).
- `isRunLocked(scene, id, enabled)` (m16):
  - slot guests stay locked;
  - members refuse the generic actions with `editor.run.useKitchen` when editing is enabled, and with
    `editor.run.locked` when the flag is off.
  - Call sites to update: `PlacedItemMesh` (`:100`, `:270`, `:344-345`, `:1267`), the store guards (`:2239`, `:2330`,
    `:2361`, `:2468`, `:2548`) and the toolbar. A test keeps the flag-off text.

### 5.2 Actions

| Action | Engine | Scene writes | Undo |
|---|---|---|---|
| `loadKitchenCatalog()` | — | none. Palette `GET /config-lines/renoda-standart` + `fetchProductsBatch(templateIds)` + `GET /config-lines/:id/options` → `templateCatalogOf`, merged; refreshes `templates` and the baseline's catalogue (C8) | — |
| `createKitchen(request, limit)` | §4 | runs + members via `buildRunMember` | 1 |
| `insertModule(runId, productId, at, width?)` | `insertIntoRun` ripple, obstacle-checked | new member with its neighbour's look; offsets | 1 |
| `moveModule(id, t, {transient})` | §5.3 | `runOffset` | drag: 1 at drop |
| `swapModule(id, ±1)` | contiguous pair, checked; disabled for corner modules (m10) | 2 offsets | 1 |
| `resizeModule(id, {width?, height?})` | `resizeInRun`; narrower pulls the contiguous chain back | `config`, `templateRev → current`, offsets | 1 (steppers coalesced, m6) |
| `setModuleConfig(id, patch)` | `resolveConfig` | options/finishes, `templateRev → current` | 1 (coalesced) |
| `changeModuleTemplate(id, productId)` | same run kind; width kept or nearest standard | `productId`, `config`, offsets | 1 |
| `removeModule(id)` | `removeFromRun(close: true)`, falls back to `close: false` | removal, offsets, emptied run and partner `corners` (m10) | 1 |
| `setLook(scope, patch)` | per member at `currentRev` | member finishes. **`plinth.finish` and `cornice.finish` follow:** a run whose plinth or cornice finish equalled the old front gets the new front (m5). Skipped members are counted (`lookSkipped`) | 1 |
| `setRunParts(scope, patch)` | — | `worktop.finish`; `plinth.recess/finish` (height = `plinthH`); `cornice` `{height, finish}` or removed | 1 |
| `setCorner(vertex, kind, choice)` | `planCorner` (M7) | see below | 1 |
| `fillRun(runId)` | `fillSegment` on gaps ≥ 0.03 not explained by `runObstacles`, and on the free span; existing members stay | members | 1 |
| `addEndPanels(scope)` | `planEndPanels` | members, `inset`/offsets | 1 |
| `addWallRun(baseRunId)` | planner (WALL, same chain, corners and heights) | runs + members | 1 |
| `reattachRun(runId)` | `suggestReattach`; `inset` recomputed from the members' cached poses so they stay put (m9) | `run.wall`, `inset` | 1 |
| `removeRun(runId)` | `removalPlan` | run, members, guests, partner `corners` | 1 (confirm) |

**`setCorner` (M7):**
- The corner module is replaced through the `changeModuleTemplate` path (new config at the current revision), or
  removed for NONE.
- In each run, the **contiguous chain starting at the corner end** shifts by Δ = new minimum − old first offset:
  - Δ < 0 closes up;
  - Δ > 0 ripples. On `overflow`, the planner drops that run's far forced filler, or narrows it to its 3 cm minimum,
    and checks again. If it still overflows, `refuse.overflow`.
- The blind module's `blindSide` is set from the owner.
- Tests: every BASE transition (L, BLIND-P, BLIND-Q, NONE-P, NONE-Q, pairwise) and both WALL ones, at 90° and at 87°
  (NONE only), plus save → reload → `normalise` round-trips per choice (m1).

**`buildRunMember(run, entry, config, runOffset)`** (`buildPlacedItem.ts`, the 03d hand-off):
- `anchor = CONFIG_MODULE_ANCHOR[moduleType]`, `origin 'MANUAL'`, `assetVersion` from the product (else 1);
- `runId` and `runOffset`;
- a finite provisional pose from `itemWallSegment` (never `walls[wallIndex]`);
- `applyRunPoses` writes the real pose.

**Stepper coalescing (m6):** stepper presses within 600 ms of each other become one transient chain, then one
parity-checked commit with one undo entry.

### 5.3 Drag protocol (M3, M6)
- **`startRunDrag(id, pointerId)`:**
  - after the slop (§6.4), `setDragging(true)` stores the start scene;
  - it builds the edit layout once: the members without the dragged one, `editLimits` and `runObstacles`.
- **Move:**
  - the 1 cm-quantised `t` is snapped with `snapAlongRun` (5 cm);
  - it is valid when `moveInRun` (refuse) accepts it **and** no hard obstacle meets the module (window band for its
    family, tall stack, door);
  - a corner or blind module must stay its run's corner-side end member (`CORNER_MODULE_MISPLACED` predicate, exported
    from `structural.ts`);
  - a valid `t` → `moveModule(..., {transient: true})`, at most once per animation frame. An invalid `t` keeps the last
    valid position and shows the red outline.
- **`endRunDrag(pointerId)`:**
  - commits the last valid position through the full parity check (§5.1 step 4);
  - a new BLOCK reverts to the start scene with its text; otherwise one undo entry.
  - `setDragging(false)` is no longer the drop for run members.
- **`cancelRunDrag()`** (second finger, Esc, pointercancel): revert, no undo entry.

## 6. Interaction design

### 6.1 Entry, setup and the non-modal sheet (05a2)
1. **Entry** (OD1; flag on and editable only):
   - "Mutfak" in the Özelleştir menu;
   - the "Mutfak tasarla" card in the Mutfak catalogue branch.

   `loadKitchenCatalog()` runs on open (spinner; on failure `unavailable`).
2. **Non-modal sheet (M9):**
   - `Sheet` gets `modal={false}`: no backdrop; the wrapper is `pointer-events-none` and only the panel is
     `pointer-events-auto`; at most 45 % of the height on phones;
   - the kitchen sheet and the plan picker get `touch-action: pan-y`, `select-none` and `-webkit-touch-callout: none`.
     This applies CV2-13 A2/A3 to the kitchen surfaces now; the full A1 hook stays with CV2-13;
   - a new `kitchenModule: string | null` overlay state lets the modal module sheet stack over the kitchen sheet.
     Esc closes the top one first;
   - camera focus uses a bottom view offset equal to the sheet height, so the kitchen is not hidden.
3. **Plan picker:**
   - an SVG from `FloorPlanView`'s drawing helpers;
   - room walls are 44 px tap bands; a partition shows faces A and B separately;
   - doors in red, windows in blue, no-go items in grey with their names; walls with a run are dimmed;
   - picked walls are numbered; refusals show inline;
   - the shape label (Düz / L / U);
   - for screen readers, also a button list ("Duvar 2 · 3,00 m").
4. **Setup:**
   - corner chips and "Devam eden duvar" (OD4, §4.2), with the L-blocked reason;
   - **Buzdolabı** (required): Solo [60 | **70** | 80 | 90] / Ankastre / Mutfakta değil;
   - "Fırın boy" and "Kiler" extras;
   - "Üst dolaplar" (on; the height comes from the ceiling, shown as "90 cm (tavan 2,60 m)" and editable to 72 / 90);
   - "Tavana kadar kapat" when it applies;
   - "Otomatik doldur" (on) / "Boş başla";
   - "Açık uçlara yan panel" (on);
   - "Kapının diğer tarafı" (per split wall, off);
   - look (OD3);
   - **summary:** runs, modules, placements and what is left of the plan; sink and cooking zone placed or not; planner
     warnings (`aisle.narrow`, `shortWorktop`, `wallTooLow`, `fridgeNoWall`, `noCookingZone`, no-go notes); free
     stretches.
5. **Ghost preview:** one merged mesh per kind (BASE, WALL), ≤ 2 draws (m8), not raycastable.
6. **Oluştur** → `createKitchen`, one undo step. The sheet then shows the tabs Modüller / Dizi / Uyarılar.

### 6.2 Module editing (05a3)
- **Member toolbar:** ◀ ▶ (swap; disabled on corner modules), "+" (insert after), "Ayarla" (module sheet), Sil.
  Rotate, height, mount and Replace stay hidden.
- **Palette:** groups Alt / Üst / Boy / Köşe / Dolgu & panel. No vendor and no price (a test pins it).
  - Tap inserts at the target: after the selected member, or in "Hedef seçin" mode.
  - Target chips: DOM "+" chips projected from 3D (44 px, at most 12, off-screen ones hidden) at the far and fixed ends
    and on gaps not explained by `runObstacles` that are at least the template's minimum width.
  - On overflow, chips offer narrower standards that fit.
- **Module sheet** (modal, `kitchenModule`):
  - width chips (each disabled chip shows its reason), plus "Özel" −/+ 1 cm with a cm input;
  - **"Konum"** −/+ 1 / 5 cm along the run (m10), so touch screen-reader users can make fine moves;
  - heights (wall 54/72/90 with "üstten hizalanır"; tall 217/235); depth hidden when fixed;
  - options from the declarations; infeasible values disabled; `blindSide` read-only (it changes via `setCorner`);
  - look overrides ("Diziyle aynı");
  - "Türünü değiştir".

### 6.3 Run settings (05a4, "Dizi" tab)
- **Scope:** "Tüm mutfak" (default) or "Bu dizi".
  - Fronts, handle, carcass (swatches with names), worktop.
  - Plinth: its finish follows the fronts (m5), or a chosen front colour; recess 0–10 cm; height shown, not edited.
  - Cornice (WALL runs): on/off, height, finish; "Tavana kadar kapat" preset.
- Corner change (`setCorner`).
- Boşlukları doldur, Yan panelleri ekle, Üst dolap dizisi ekle, Diziyi sil.
- Planner warnings, recomputed live: aisle, short worktop.
- **States:**
  - **detached run:** banner with Yeniden bağla or "Uygun duvar yok"; delete only;
  - **empty run** (crafted): Doldur / Sil;
  - **Uyarılar tab:** run issues in Turkish, plus pre-existing BLOCKs that stop saving; tap selects.
- **Room- and structure-edit warning:** a one-time confirm when an edit touches a wall or structure with a run ("Bu
  duvarda mutfak var; modüller duvarla birlikte hareket eder."). It writes nothing to runs.
- **Floor plan:** run worktop outlines from `runPartsFor`.

### 6.4 Touch, mouse, keyboard (M1, M2, m7; CV2-13 §B)
**Slop:** one value, **6 px**, for run members, matching CV2-13 §B. The 03c locked-tap constant (10 px) becomes the
same shared constant; a test covers it.

| Input | Run member |
|---|---|
| One finger down on any member | `holdOrbitWhileDown` (as 03c), not captured |
| Lift within the slop and < 300 ms, no second finger | select (tap) |
| Unselected member, one-finger travel > slop | release the hold → orbit. A rotation jump is checked: OrbitControls keeps `rotateStart` from the pointerdown it saw. If a jump shows in the R3F test, reset `rotateStart` to the current point on release |
| Selected member, one-finger travel > slop | `startRunDrag`; `setPointerCapture` now, not on pointerdown |
| Second finger (before or during a drag) | handled in a **window capture** `pointerdown` in `touchGesture.ts`: `cancelRunDrag()`, release the hold, and set `controls.enabled = true` **imperatively**, before OrbitControls' own listener sees the pointer (so it registers both fingers) |
| Moves | filtered by `dragPointerId` |
| Long press | no meaning |
| Mouse | press holds orbit rotation during a 3 px slop; then drag (selected or not); click selects |
| Keys (focus not inside a sheet, m7) | ←/→ 1 cm (Shift 10 cm) in the screen direction of ±t; Alt+←/→ swap; Enter opens the module sheet; Delete removes |
| Esc order | cancel the drag → close `kitchenModule` → close the kitchen sheet → deselect |

**Onboarding (`z8tj1hv0ue`):** one hint on the first kitchen entry, "Seçili modülü kaydırmak için sürükleyin · iki
parmakla yakınlaştırın/kaydırın". Dismissal is stored in `localStorage`, with every access in try/catch.

**WebView:** no new bridge messages; safe-area insets; chips and steppers over text inputs; 44 px targets.

### 6.5 Accessibility and i18n
- **Accessibility:**
  - chips are radio groups or `aria-pressed` buttons; disabled ones get `aria-describedby` with their reason;
  - swatches are named;
  - every 3D action has a toolbar, sheet ("Konum") or key equivalent;
  - refusals and results are announced in the `role="status"` live region.
- **New tr/en keys** under `editor.kitchen.*`, with a typecheck coverage test.
  - The rev 1 set (entry, wall picking, shape, corners, setup, refusals, palette, module, run settings).
  - Added in rev 2:
    - corners: `corner.lBlocked`, `corner.continuingWall`;
    - fridge: `fridge.{title,solo,builtIn,none,width}`, `extras.{ovenTall,pantry}`;
    - wall units: `wallHeight.fromCeiling`, `ceilingClose`;
    - planner warnings: `aisle.{refuseU,narrow}`, `shortWorktop`, `wallTooLow`, `fridgeNoWall`, `noCookingZone`,
      `noGo.{petek,kombi,termosifon,klima}`, `freeStretch`;
    - module sheet: `module.position`;
    - locks: `editor.run.useKitchen`.
  - `faceAlone` is renamed `faceMixed`.
- **Sample tr texts:**
  - `aisle.refuseU` "Karşılıklı dolaplar arasında {{cm}} cm kalıyor; U mutfak için en az 90 cm gerekir. L deneyin.";
  - `noGo.kombi` "Kombi nedeniyle bu bölüme üst dolap konmadı.";
  - `ceilingClose` "Tavana kadar kapat ({{cm}} cm korniş)";
  - `corner.lBlocked` "L köşe sığmıyor: köşeye 90 cm içinde {{what}} var."

## 7. Data, flag, capability, quota
- **Writes:** §5.2. Example: the BASE part of K2.

  ```json
  {"kitchenRuns":[
    {"id":"rQ","kind":"BASE","wall":{"wallId":"w1"},"fixedEnd":"START","inset":0,"corners":{"start":"rP"},
     "plinth":{"height":0.1,"recess":0.05,"finish":"white-matt"},"worktop":{"finish":"white-quartz"}},
    {"id":"rP","kind":"BASE","wall":{"wallId":"w0"},"fixedEnd":"END","inset":0,"corners":{"end":"rQ"},
     "plinth":{"height":0.1,"recess":0.05,"finish":"white-matt"},"worktop":{"finish":"white-quartz"}}],
   "items":[{"id":"m1","productId":"<cornerL>","runId":"rQ","runOffset":0,"anchor":"FLOOR",
     "config":{"templateRev":1,"width":0.9,"height":0.86,"depth":0.9,"options":{},"frontFinish":"white-matt",
     "handle":"bar-steel","carcass":"white"}}, "…"]}
  ```
- **Capability:** the editor declares v1 and v2; 05a adds no field.
- **Flag off:** no entry points, no palette request, delete-only members (03c), run settings hidden.
- **Quota (D9):** the setup summary and every run-creating action check `placementCount(next) ≤ limit` (from `useMe`).
  A refusal shows `editor.placementLimit` with the `/plans` link, and the hint "Üst dolaplar kapalı" (it halves the
  runs).
- **Limits:** 8 runs and 60 members are checked before the server's 422.
- **Deviation from CV3-00 §5.3 (m12):** there is no `requestPlacement` layer. Kitchen placement uses store actions
  directly. `?place=` does not apply to template products.

## 8. Performance (M8, m11)
- **Baselines:**
  - R3F smoke on the perf kitchen: 73 draws / 2628 tris (CV3-04 04c). The "+N" budgets below refer to this.
  - Phone: 181 draws normal (03c round 2); CV3-04 Low Power typical use is recorded as "pass" without numbers, so 05a3
    records the numbers.
- **Render:** kitchen mode with a member selected: draws ≤ 73 + 4 and tris ≤ +200. Chips, toolbar and plan are DOM.
- **During a drag (per offset change):**
  - snap, ops and the obstacle check ≤ 0.3 ms;
  - derive, parts and the mesh rebuild ≤ 4 ms on desktop CI;
  - no validation and no shadow redraw mid-drag; one of each on drop.
- **Fallbacks, agreed now and applied in 05a3 when the phone exceeds the gate:**
  1. pass commit's derived layout into `runPartsFor`, so it does not derive twice;
  2. skip `runCostLinesOf` mid-drag;
  3. freeze the kitchen sheet and CostSheet subscriptions while `dragging`;
  4. recompute parts on every other frame.
- **Phone gate, measured in 05a3 on the iPhone** with an overlay screenshot:
  - normal p10 ≥ 45 during a continuous drag;
  - Low Power typical use p50 ≥ 29 and p10 ≥ 25;
  - stress is reported only.

  05a4 re-checks it with the full UI.

## 9. Tests
**Unit:**
- roles, including a missing marker role;
- `kitchenChain`: normalised order, wrap, reflex, `faceMixed`, disjoint second run;
- corner pins; L-blocked fallbacks and the preselect; the WALL default owner;
- `editLimits`;
- `runObstacles`: every hard and soft kind, planning margins, no-go categories; the `RUN_GAP` suppression and the
  golden pin;
- `fillSegment`: the §4.4 table;
- sink and marker placement, including the infeasible cases;
- fridge (Solo / Ankastre / none / `fridgeNoWall`); wall height (2.60 → 0.90, 2.40 → 0.72, 2.10 → 0.54, 1.95 → none);
  "Tavana kadar kapat";
- aisle (K4 OK, K5 refused, a narrow W);
- min run lengths, short worktop;
- end panels: far, fixed, `legB`, mid-gap, does not fit, door side;
- hinges;
- K1–K5;
- the §4.6 property test;
- store: every action (writes, one undo entry, a refusal leaves the state unchanged, reason); the BLOCK identity; a
  pre-existing BLOCK still blocks the save; `doSave` is skipped while dragging; the drag protocol (last valid position
  on drop, revert on a new BLOCK, cancel); `setCorner` matrix and round-trips; `setLook` plinth/cornice follow and
  revision bump; stepper coalescing; `reattachRun` keeps poses; `isRunLocked` call sites and the flag-off text;
  `loadKitchenCatalog` (no `CONFIG_TEMPLATE_UNKNOWN`).

**UI (RTL):**
- plan picker; corner chips and toggle; fridge choice required; disabled chips with their reasons;
- member toolbar (no ◀ ▶ on corner modules);
- Esc order; arrow keys ignored inside sheets;
- non-modal sheet pointer events;
- no vendor link;
- i18n coverage.

**R3F:**
- render budget;
- 20 drag steps → parts computed once per offset change, 0 shadow redraws mid-drag;
- gestures:
  - a 5 px tap on an unselected member selects and **leaves the camera unchanged**;
  - 10 px of travel on an unselected member orbits without a jump;
  - a selected member drags only after 6 px;
  - a second finger cancels and restores the member;
  - a drag over a window keeps the last valid position.

**Playwright** (`kitchen-editor.spec.ts`, `mobile` Pixel 7 + `desktop`; `keyif_cv3_e2e` with the line seeded; flag on):
1. room 4.0 × 3.2 m with a door on wall 2 → design → editor;
2. Mutfak → walls 0 + 1 → fridge Solo 70 → Oluştur. Expect 2 BASE + 2 WALL runs, sink present, no BLOCK, worktop mesh;
3. width chip 80 → ripple; hinge option;
4. run settings: worktop oak, cornice on;
5. drag along the run (desktop mouse; mobile CDP touch); drag onto a window position → it stays at the last valid one;
6. CDP two-finger pinch over the member while it is being dragged → its offset is restored **and** the camera distance
   changed;
7. **Ctrl+S** (no idle wait). The request declares `custom-furniture-v1,custom-furniture-v2`. Reload → equal runs,
   members, offsets, configs and finishes;
8. one undo/redo.

**Owner phone card (05a3 perf gate, 05a4 full):**
- L and U from scratch: fridge position, sink under the window, scribe fillers at walls, corner choices and the L
  fallback;
- a narrow room refuses the U;
- wall-unit height follows the ceiling;
- "Tavana kadar kapat";
- tap, drag, swap, resize and configure; no accidental drags; pinch never moves a module; taps do not drift the camera;
- whole-kitchen look; plinth follows the fronts;
- delete closes the gap; undo;
- detached-run and room-edit warnings;
- fps normal and Low Power with screenshots;
- save, leave, return.

## 10. Parts, order, acceptance (m14)

| Part | Content | Acceptance | Reviewers |
|---|---|---|---|
| **05a1a** engine | `plan.ts` (§4: roles, chain, `planCorner` refactor, `editLimits`, fill, programme, fridge, heights, aisle, end panels, hinges), `runObstacles`, `RUN_GAP` suppression, exported drag predicates | §9 engine unit tests, K1–K5 and the property test green; corner and parts goldens unchanged except the listed `RUN_GAP` pins; typecheck; benchmarks reported | code + architect re-check + **API/security** (the server validation path changes; linear complexity) + interior (programme vectors) |
| **05a1b** store | §5: `commitRun`, actions, `setCorner`, the drag protocol, `buildRunMember`, `loadKitchenCatalog`, the `doSave` guard, `isRunLocked` call sites, refusal i18n | §9 store tests green | code + architect |
| **05a2** Mutfak tool | §6.1 entry, non-modal sheet and stacking, plan picker, setup (fridge, corners, heights, options), ghost, summary, quota, flag gating | UI tests; Playwright steps 1–2 | code + web/editor |
| **05a3** module editing | §6.2, §6.4 gestures (window-capture second finger, slop), drag, keyboard, palette, chips, module sheet; **phone perf gate** | gesture and R3F tests; Playwright steps 3, 5, 6; iPhone fps screenshots | code + web/editor + accessibility; owner (perf) |
| **05a4** run settings + polish | §6.3, warnings tab, room-edit warning, plan outline, onboarding, perf re-check | full Playwright on both projects; owner phone card | code + web/editor; owner |

- Order: **05a1a → 05a1b → 05a2 → 05a3 → 05a4**, with a local commit after each part.
- No deploy: the flag stays off until 06. No migration, no seed, no API change beyond the shared engine (`RUN_GAP`,
  `runObstacles`).

## 11. Risks
| Risk | Mitigation |
|---|---|
| Gesture regressions | CV2-13 §B model, window-capture cancel, hold on every press, R3F and CDP tests, phone card |
| Editor/server divergence | one channel, full validation, BLOCK identity, no save while dragging, reload equality e2e |
| Planner rules diverging from the engine | `runObstacles` is the single source; property test |
| Programme rules give odd layouts on short walls | markers omitted with a summary note rather than forced; K2/K3 vectors cover it; interior review of 05a1a |
| Quota surprise | summary before Oluştur; wall-unit toggle; door segments off |
| Drag cost on Low Power | gate moved to 05a3 with agreed fallbacks |

## 12. Owner questions
None open. The answers are OD1–OD7 in the header.

## 13. Follow-ups (not in 05a)
- **R12:** done under CV3-00 D13 (see "As implemented (05a1a)"); the live seed still needs the owner's go.
- **CV3-06:**
  - R13: hob (not under a window, not in a corner, landings, no wall unit above; hood clearance 0.65 / 0.75 m);
  - R14: dishwasher next to the sink, not first after a corner; the sink-under-low-sill W;
  - R15: the work-triangle W and the appliance niche checks; a washing-machine slot;
  - turning the cooking-zone marker into an oven-under unit with a hob, and the module next to the sink into the
    dishwasher.
- **Later (R16):** aluminium plinth, a bottle pull-out, a higher plinth option, backsplash via CV2 surfaces,
  under-cabinet LED (z8tj1hpgxy), joint alignment.
- **Obstacles:** a category or a user "engel" marker for gas meters and fuse boxes. Captured scan objects as
  obstacles once they carry categories.
- **Gestures:** CV2-13 §A1 (the page-zoom hook) and §B for free items (`z8tj1hrenu`).
- The cornice side question from the CV3-04 phone check is answered by O7 (`dbb970f6`).

## 14. Notes
- Moving modules between runs, extending a run around a new corner, and drag-resize handles in 3D are v1.1
  candidates.

## 15. Review disposition (rev 1 → rev 2)

**Architect review**

| Finding | Disposition |
|---|---|
| M1 tap drift on unselected members | Applied: hold on every press, release to orbit after the slop, 6 px shared with CV2-13 §B, jump check and test (§6.4, §9) |
| M2 pinch during a drag | Applied: window-capture cancel in `touchGesture.ts`, imperative `controls.enabled`, `dragPointerId` filter, capture after the slop, CDP test |
| M3 mid-drag validity | Applied: ops + hard obstacles + corner-module predicate; drop keeps the last valid position (§5.3) |
| M4 end panels | Applied: `panelT` reserved, u→t mapping, mid-run ends, door-side vector corrected (K3) |
| M5 shared obstacles | Applied: `runObstacles` used by the engine, planner, fill, chips and drag (ADR-05a-3) |
| M6 refusal identity, drop, save | Applied: identity defined, full validation, pre-existing BLOCK fails the save, `endRunDrag`, `doSave` skipped while dragging |
| M7 `setCorner` | Applied: chain shift, ripple with the far-filler fallback then refuse, replacement path, test matrix |
| M8 drag perf | Applied: realistic path described, fallbacks agreed, phone gate in 05a3 |
| M9 non-modal sheet and WebView | Applied: pointer events, `touch-action`/`select-none`/callout on kitchen surfaces, `kitchenModule` stacking, focus offset |
| m1 ADR-05a-2 | Applied: read from `layout.corners`, WALL NONE default owner, round-trip tests |
| m2 RUN_GAP formula | Applied: formula, linear, golden pin |
| m3 fill details | Applied: 30 added (also R3), residues stated, DP + greedy reconstruction, width set as an intersection |
| m4 chain | Applied: `faceMixed`, disjoint second run, normalised order with wrap |
| m5 plinth "Kapakla aynı" | Applied: `setLook` rewrites matching plinth/cornice finishes |
| m6 steppers | Applied: 600 ms coalescing |
| m7 keyboard/mouse | Applied: arrows ignored in sheets, Esc order, mouse holds orbit during the slop |
| m8 ghost draws | Applied: merged by kind |
| m9 reattach | Applied: `inset` recomputed from cached poses |
| m10 toolbar/accessibility | Applied: no swap on corner modules, "Konum" stepper |
| m11 perf wording | Applied: baselines named |
| m12 `requestPlacement` | Applied: deviation recorded (§7) |
| m13 tests | Applied: Ctrl+S, M1–M7 tests |
| m14 parts | Applied: 05a1a/05a1b, API/security reviewer on 05a1a, perf gate in 05a3 |
| m15 empty slots | Applied: verified no issue (§2, §4.1) |
| m16 `isRunLocked` | Applied: call sites listed, flag-off text test |

**Interior-architect review** (scope per OD7)

| Finding | Disposition |
|---|---|
| Q1–Q6 | Recorded as OD1–OD6 (owner, 2026-11-04) |
| R1 fridge | Applied (§4.3, OD6) |
| R2 scribe fillers | Applied: forced filler ≥ 3 cm (target 5) at each wall-closed end (§4.4) |
| R3 panel space, lone fillers, 30 cm | Applied (§4.4) |
| R4 aisle | Applied: planner and run-settings warnings, U refusal (§4.3) |
| R5 wall obstacles | Applied for `petek`, `kombi`, `termosifon`, `klima`. Gas meter and fuse box have no category → follow-up (§13) |
| R6 wall height and "Tavana kadar kapat" | Applied (§4.3, OD5) |
| R7 sink and cooking-zone marker | Applied (§4.4) |
| R8 opening margins | Applied as planner margins (doors 0.10 total, windows +0.05 for WALL/tall). The engine BLOCK margin stays 0.05, so stored designs do not change validity |
| R9 corner UX and fallbacks | Applied (§4.2, OD4) |
| R10 minimum lengths | Applied (§4.3) |
| R11 hinges | Applied (§4.4) |
| R12 end-panel colour | Follow-up, owner-gated line revision (§13) |
| R13–R15 | Moved to CV3-06 (§13) |
| R16 | Later (§13) |
| §3 notes (fill around fixed positions, 15 < N < 30) | Applied: intervals are filled separately around the sink and marker; "nothing" kept |
