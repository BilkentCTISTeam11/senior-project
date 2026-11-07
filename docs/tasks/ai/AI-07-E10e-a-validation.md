# AI-07 E10e-a validation: capacity table, G1 guard (not wired), replay and calibration

Spec: `AI-07-E10-spec.md` revision 2026-11-01, sections 3, 4.6 (4.6.1, 4.6.3, 4.6.5), 5, 7, 8, 11b; re-review R1-R9 and Q13-Q20
in `AI-07-E10-spec-review.md`. Base `feature/ai-assistant` `4f0e1b30`; uncommitted at the time of writing. Implementation:
Claude sub-agent. No paid call, no `pnpm install`, no DB access, no `git stash`, no commit. Nothing under
`apps/api/test/live/eval/out/` was written; `judge-history/` is untouched. Prompts, the brief schema (`named`) and the pipeline
wiring are unchanged (E10e-b).

**Summary: the code is in place and safe, and the pre-registered simulated gate is missed by a wide margin.** The band rule hits
its single-parameter fallback. No `a` in the scan 1.5-6.0 m² per item meets the emulated proxy gate. Even an emulated guard that
removes **every** optional floor item (N = 0) moves the `e9e-hs` proxy only 29 → 28 (−3.4%; gate −30%). G2 as specified (a lower
E9e density cap) does nothing on the hard suite. Only the raw arm with N = 0 reaches −31%, and it does so by removing 167 eval
essentials in 97 inputs. **Per spec 4.6.5.2 the orchestrator takes this to the owner before E10e-b. No rule was tuned to rescue
it.**

## Changes

1. **New `apps/api/src/ai/propose/capacity.ts`.**
   - `FLOOR_OBJECT_CATEGORIES` (52 leaves) and `NOT_FLOOR_OBJECT_CATEGORIES` (each other leaf, with its reason). Every leaf of
     `CATEGORY_TREE` is in exactly one of them.
     - Reference: the default mount in `category-roles.json`, with two deliberate exceptions that do not follow that table
       in this branch (review finding 1):
       - `yatak-basligi` is in (its default there is wall): the eval fixture's headboards are FLOOR-anchored and stand beside
         the bed. It can count a bed's floor twice.
       - `televizyon` is out (its default there is floor): a TV stands on a counted `tv-unitesi` or hangs on the wall.
     - Excluded: rugs, every light (`lambader` included), wall, ceiling, surface, opening and material categories, `tezgah`
       (it sits on base cabinets) and `televizyon`.
     - Included even though they are borderline (R8): `bitki`, `kutu-sepet`, `supurge`, `vantilator`, `ses-sistemi`. They
       stand on the floor, and this matches the prompt's "rugs, lamps and wall, ceiling or surface items do not count".
   - `roomCapacity(room, existing: SceneDocument, dims, rule = CAPACITY_RULE)` returns `{ band, usableFloorM2, floorItems }`.
     - `usableFloorM2` = `floorArea(room)` − `layoutDensityEstimate(room, existing, dims, []).fixedM2`, rounded to 0.5 m².
     - It depends on the room only (Q16).
   - Band helpers, and the `CapacityRule` type (`bands` | `perItem`).
   - `capacityGuard(slots, N, extraExempt)` is the pure G1 arithmetic:
     - `max(0, N − E)` optional floor instances are allowed;
     - lowest priority goes first; within a priority, count > 1 slots are trimmed toward 1 before any whole slot is dropped;
       a tie goes to the later slot;
     - seat rule (`sandalye`, `tabure` beside `yemek-masasi`, `toplanti-masasi`, `calisma-masasi`): a seat is never trimmed
       below 2 and never dropped alone; the table goes with its non-exempt seats as one unit at the table's priority, and never
       when a seat or the table is exempt;
     - exempt slots are never touched.
   - `CAPACITY_RULE` is **provisional** (`perItem`, a = 2.0, see below) and documented as not frozen.
2. **`slots.ts` `planSlots`.**
   - New optional `PlanInput.floorCapacity` (N) and `pinnedFloorItems` (pinned floor products count in E, because they are not
     brief slots).
   - The guard runs after the window and accent filters and before the slot cap.
   - Exempt = `mustHave` or `named`. `named` is read structurally from the slot and OR-merged in a side map, so `PlanSlot` and
     the plan bytes do not change. No parsed brief carries `named` before E10e-b.
   - Each removed instance gets one `ROOM_FULL` `DroppedSlot` row (same category, fresh server id, `itemId: null` downstream).
   - Without `floorCapacity` the code path is skipped.
   - **The pipeline does not pass it** (R4).
3. **New `apps/api/test/live/eval/capacity-sim.ts`.**
   - `armMeta`: in the emulated arm, eval-essential slots become `mustHave`, which makes them exempt, essential under
     `--importance`, and kept by the density drop.
   - `simulateCapacity` runs `capacityGuard` on the frozen brief's `metaOf` slots. It maps removed instances to captured
     requests by instance number and strips them with `withoutInstances`.
4. **`density-sim.ts`.** Step 3 of `simulateDensity` is extracted unchanged into the exported `withoutInstances`. The
   `e9c0 --density` arms reproduce the E10d numbers: E9 hard 27, E10b hard 26.
5. **`layout-replay.ts`: `--capacity g1 raw|emulated [--capacity-a <m²>]`.**
   - It implies importance filled from the brief, and is refused on a captured corpus and with `--strip-importance`.
   - The guard runs before the density drop.
   - Removed requests are left out of the placed-drop gate and the lost items, as the E9e drop is.
   - New per-split table: guard acts, guard rows, requests removed (placed by baseline), eval essentials lost, plan within the
     guide.
   - G2 is not built (4.6.1.4); it was measured with a scratch script (below).
6. **New `apps/api/test/live/eval/capacity-calibrate.ts`.** It implements the rule of 4.6.5.1 (interpretation below), the
   judge-per-band check (Q17) and the fallback scan of `a`.

## Tests

Superseded in part by the owner-decision 5 section below. That section moved the guard tests and dropped the `slots.spec.ts`
ones; the counts after the review fixes are in "Review fixes".

- **New `capacity.spec.ts`, 57 tests at the time.**
  - Table:
    - tree leaves equal table ∪ not-table, and the two are disjoint;
    - no rug or light is in the table;
    - one test per fixture category (40 distinct OBJECT categories): "mostly FLOOR, not rug, no light fixture" ⇔ in the table.
  - `roomCapacity`:
    - an empty room gives the free floor in 0.5 m² steps;
    - an existing wardrobe subtracts about 2 m², and a rug subtracts nothing;
    - it is deterministic, independent of item order, and takes no brief (3 parameters);
    - the band edges hold;
    - both rule kinds work.
  - `capacityGuard`:
    - `max(0, N − E)` holds, and E > N touches nothing;
    - pinned extras count in E;
    - non-floor slots are untouched;
    - the full trim order at N = 6…0;
    - seat rule: table + 6 chairs → 4 → 2, then the tied later p3 slot goes, then table and chairs go together; an exempt table
      stops the chairs at 2; an exempt chair protects the table; a single seat beside a desk goes only with the desk;
    - it is deterministic.
- **`slots.spec.ts`, 9 new tests.**
  - Without `floorCapacity` the plan is byte-identical; a capacity the plan fits in is byte-identical too.
  - `max(0, N − E)` with rug, lamp, wall, surface and curtain slots untouched; must-haves that reach N leave no optional items.
  - A `named` slot is exempt (OR-merged); pinned floor items count.
  - Seat rule through `planSlots`.
  - One `ROOM_FULL` row per instance, with unique ids `s5`/`s6` after the kept slots.
  - The guard runs before the slot cap: `TOO_MANY_SLOTS` falls.
- **`eval-layout.spec.ts`, 4 new tests.**
  - `simulateCapacity` removes an optional TV unit with its `facing` reference and does not mutate the input; the emulated arm
    keeps it; `none` and loose rules do nothing.
  - `--capacity g1 raw|emulated` end to end: report rows, placed-drop gate clean, refusals. This test has `{ timeout: 30_000 }`.
  - `pav`, and `fitBands` (reference, interpolation, fallback triggers).
- **Runs.**
  - `@keyif/api` `vitest run src/ai`: **45 files, 858 passed**.
  - `tsc --noEmit` (api, including `test/`) is clean.
  - scene-engine is not touched; its dist was rebuilt and is unchanged, sha256 `fbfc1d508c68cb37`.

## Standing gate (4.8)

`layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical`: **495/495 byte-identical, deterministic 495/495, moved 0,
exit 0**. The solver is unchanged.

## Calibration (4.6.5.1), $0

Inputs: 992 inputs of `e9e-*` (495) and `e9c0-*` (497), pooled, with the frozen brief index `21c33eb1…f0c` (1412 files). All 992
inputs have a brief match.
- `planned` = the frozen brief's planned floor-object instances.
- The proxy is the registered CRAMPED proxy on the E9 arm: `e9e` captured; `e9c0` the working tree with `--density`.
- "Rooms" are distinct `templateKey`s.

Interpretation, fixed before the scan:
- the reference is the core inputs at exactly the band's lower median;
- `rate(k)` is over the band's pooled inputs with exactly k planned;
- if no k qualifies, the smallest k is used;
- PAV is weighted by inputs, then rounded down.

| band | inputs (core/hard) | rooms | core median | reference | raw N | monotone N |
| --- | --- | --- | --- | --- | --- | --- |
| 0-8 | 23 (0/23) | 4 | - | - | 4 (interpolated) | 4 |
| 8-12 | 300 (264/36) | 8 | 4 | 0.444 | 4 | 4 |
| 12-18 | 296 (266/30) | 7 | 4 | 0.333 | 10 | **7** |
| 18-26 | 186 (132/54) | 10 | 4 | 0.125 | 4 | **7** |
| 26+ | 187 (134/53) | 10 | 4 | 0.000 | 13 | 13 |

- One band (0-8) has fewer than 5 rooms.
- The monotone fit changes **two** bands (12-18 and 18-26), so the **single-parameter fallback is triggered**:
  `N = floor(usableFloorM2 / a)`.
- The core inputs come from only 6 rooms, so the per-count rates are thin. The full per-count table is in the scratchpad
  `calib-*/report.md`.

Judge check (Q17; 294 `e9c0-hs` judge-history renders, duplicates excluded; judge vs proxy CRAMPED rate):

| band | judge rate | proxy rate |
| --- | --- | --- |
| 0-8 | .306 | .361 |
| 8-12 | .176 | .353 |
| 12-18 | .133 | .467 (**flag**, > 2×) |
| 18-26 | .198 | .321 |
| 26+ | .062 | .383 (**flag**) |

The flags are recorded, not refitted.

Fallback scan: emulated G1 arm, `N = floor(usable / a)`, a = 1.5…6.0 in steps of 0.25. The `e9e-hs` E9 arm is its captured arm
(proxy 29). The `e9c0-hs` E9 arm is `--density` (proxy 27).

| a | e9e-hs proxy | e9c0-hs proxy | core inputs where the guard acts (e9e, of 398) |
| --- | --- | --- | --- |
| 1.5 | 29 (0%) | 26 | 7 (1.8%) |
| 1.75 | 29 | 26 | 17 (4.3%) |
| **2.0** | 29 | 26 | **30 (7.5%)** |
| 2.25 | 29 | 26 | 46 (11.6%) |
| 2.5 | 29 | 26 | 58 (14.6%) |
| 2.75 | 29 | 26 | 67 (16.8%) |
| 3.0-6.0 | **28 (−3.4%)** | 25 (−7.4%) | 88-181 (22-45%) |

**No `a` meets the gate.** The best value is −3.4% on `e9e-hs`, reached from a = 3.0 upward, where the guard already acts in at
least 22% of core cells. The spec's choice rule ("the smallest a that meets") selects nothing.

`CAPACITY_RULE` is left at **a = 2.0, marked provisional and not frozen**. It is the largest scanned `a` that keeps the guard
share gate (≤ 10% of core). It exists only so the code and the replay have a default; it is not a calibration result.

Information only (rules not adopted):
- **Band rule** with its monotone values (4/4/7/7/13):
  - emulated: `e9e-hs` 29 → 29; `e9c0-hs` 26;
  - raw: 29 → 27, with 31 eval essentials lost in 97 inputs.
- **Ceiling of G1, N = 0** (every optional floor item removed):
  - emulated: `e9e-hs` 29 → **28**, `e9c0-hs` 27 → 25; the guard acts on only 15 of 97 hard inputs, because the hard briefs'
    object slots are almost all eval essentials (656 object slots, of which 96 are not essentials);
  - raw: 29 → **20 (−31%)**, but 167 eval essentials are removed entirely, placed items drop 658 → 456, and
    `evalEssentialCoverage` falls .956 → .625.
- **G2** (a lower E9e density cap with keep = mustHave ∪ essentials; scratch `g2.ts`): at caps 0.65 → 0.15 it acts on **0** hard
  inputs, both corpora; the proxy stays 29 and 26. `densityDrops` drops nothing when the kept items alone exceed the cap (E9e
  review finding 1), and that is always the case on the hard suite. On core it acts in 3-24 of 398 cells. So G2 does not meet
  the gate either, and is not built.

## Simulated gates at the provisional a = 2.0 (4.6.5.2)

Arms per corpus:
- **E9**: `e9e` captured; `e9c0` working tree `--density`.
- **E10b**: `--importance` (+ `--density`).
- **G1**: `--capacity g1 raw|emulated --reversed-check --gate` (+ `--density` for `e9c0`).

Core is train + validation.

| quantity | e9e emulated | e9e raw | e9c0 emulated | e9c0 raw |
| --- | --- | --- | --- | --- |
| hard CRAMPED proxy, E9 → E10b → G1 (gate −30% vs E9) | 29 → 29 → **29 (0%)** | 29 → 29 → 28 (−3.4%) | 27 → 26 → **26 (−3.7%)** | 27 → 26 → 25 (−7.4%) |
| core proxy E9 → G1 | 102 → 96 | 102 → 96 | 98 → 97 | 98 → 97 |
| guard acts, core cells (gate ≤ 10%) | 30/398 = **7.5%** | 32/398 = 8.0% | 30/398 = 7.5% | 32/398 = 8.0% |
| guard acts, hard | 0/97 | 12/97 | 0/99 | 12/99 |
| guard rows (all) | 43 | 68 | 43 | 68 |
| eval essentials removed entirely by the guard, per 100 inputs | **0** (by construction) | **3.23** (16; hard 16.5/100) | 0 | 3.22 (16) |
| must-have instances removed | **0** | **0** | 0 | 0 |
| `evalEssentialCoverage` hard, E10b → G1 | .956 → .956 | .956 → .928 | .925 → .920 | .925 → .903 |
| placed (all), E10b → G1 | 2997 → 2972 | 2997 → 2953 | 3019 → 2991 | 3019 → 2977 |
| plan within the guide (optional planned ≤ max(0, N − E)) | 465/495 | 451/495 | 467/497 | 453/497 |
| deterministic / reversed | 495/495, 495/495 | 495/495, 495/495 | 497/497, 497/497 | 497/497, 497/497 |
| `--gate` | exit 0 | exit 0 | **exit 2** (below) | exit 0 |

How the gate rows read:
- **Proxy gate: missed on both arms and both corpora.**
- **Guard share ≤ 10% of core: met.**
- **mustHave dropped = 0: met.**
- Eval essentials dropped: 0 on emulated by construction. The raw arm shows 3.2 per 100 inputs (hard 16.5 per 100). That is
  the risk if the model ignores the named rule; the categories include `tv-unitesi` (c34), `tabure` + `yemek-masasi` (c02),
  `sifonyer` (c10) and `camasir-makinesi` (c04).
- S2 on `e9e` emulated vs E9: every metric moves by ≤ 0.004, except `useZoneIntrusions` −0.018, which is an improvement.

**`e9c0` emulated `--gate` exit 2.** The cause is the emulated importance, not the guard (the guard acts on 0 hard inputs here).
- c31|1 (`ad801e069e51`) places 6 → 4 and loses `calisma-masasi`, `kitaplik` and `masa-lambasi`, which are now essential, against
  the captured E8 arm.
- c19|1 trades a simulated `yatak-basligi` (E9g, Q7).
- The three b10 cells are the reviewed `ESSENTIAL_LOST_ALLOWED` residuals.
- This is the solver's E10b keep behaviour under the larger essential set the named rule will create. It is worth an architect
  look before E10e-b. It is not an E10e-a defect.

Solve times were measured with up to seven replays running in parallel, so they are not comparable with E10b/E10d timings and
are not gated here.

## Brief-cache audit (4.6.5.3, frozen index)

Eval essentials planned that are already `mustHave`:

| | core | hard (`e9e`) | hard (`e9c0`) |
| --- | --- | --- | --- |
| all essentials | 978/1185 = **82.5%** | 281/560 = **50.2%** | 49.7% |
| floor-object essentials | 88.7% | 57.5% | 56.6% |

- The 46% in the memo counts requested essentials, including those not planned.
- `mustHave` among object slots that are not essentials (the "before" of the inflation gate): core 20.7%, hard 22.9% (`e9e`).
- Planned floor instances (the "before" of P2): core mean 4.55 per input, hard 6.37 (`e9e`) and 6.42 (`e9c0`). The core median
  is 4 in every band. Per band and count the figures are in `rows.json`.

## Deviations and notes (for the reviewers)

1. **Simulated gate missed. This is the main result.** Under the measured rules G1 cannot reach the −30% hard proxy at any
   capacity, because the hard rooms are crowded by items the user names. This is the E10d diagnosis again, one level upstream.
   The orchestrator takes this to the owner before any paid run (4.6.5.2).
2. **`CAPACITY_RULE` is provisional (a = 2.0) and not frozen.** No rule meets the gate. Nothing about it is written as frozen
   into `AI-07-E10-replay.md`; that record has the calibration and the miss.
3. **Calibration interpretation** (fixed before the scan, item list above): "at their median" is read as exactly the lower
   median; `rate(k)` uses inputs at exactly k. The fallback triggers because two bands change in the monotone fit, not because
   of thin bands. The scan's `a` criterion uses the primary corpus `e9e-hs` (spec section 4: `e9e-*` primary), with `e9c0-hs`
   reported beside it; neither meets.
4. **Signatures.**
   - `roomCapacity` takes a `SceneDocument`, not `working.items`: the fixed part needs captured obstacles from the scene. In
     E10e-b the wiring passes `working`.
   - `planSlots` takes N as `floorCapacity` plus `pinnedFloorItems` (E10e-b computes it from `input.pinned` and the table).
5. **`named` in E10e-a.** It is read structurally from brief slots and OR-merged in a side map. No `PlanSlot` field is added, so
   E10e-b only adds the schema field, the pinned → named rule and the prompt.
6. **Simulation limits** (also in `capacity-sim.ts`):
   - the guard runs on `metaOf` slots, after the slot cap and the quota;
   - planned instances without a solver request are counted but remove nothing;
   - A3-A5 resampling and the prompt's own planning restraint are not simulated.
   - In the emulated arm, eval-essential slots are also essential for the solver and kept by the density drop, as the named →
     mustHave rule would make them.
7. **Table decisions** to confirm in review:
   - `tezgah` and `televizyon` are out;
   - `bitki`, `kutu-sepet`, `supurge`, `vantilator`, `ses-sistemi` and `semsiye-tente` are in;
   - `set` is in: it is a FLOOR fixture category, though not plannable.
8. **`withoutInstances` refactor.** It is pure extraction. The E9 and E10b arms on `e9c0` reproduce E10d's counts (27 and 26).

## Owner decision 5 (2026-11-01): no requested item is removed; the guard does not ship

This follows spec revision 2, 4.6.1 ("keep the capacity evidence, remove the guard"). The sections above describe the measurement
as it was run, with the guard still in `planSlots` but not wired.

**Removed from `src`:**
- `apps/api/src/ai/propose/slots.ts` and `slots.spec.ts` are restored to `4f0e1b30`.
  `git diff 4f0e1b30 -- apps/api/src/ai/propose/slots.ts apps/api/src/ai/propose/slots.spec.ts` is empty.
  This removes `floorCapacity`, `pinnedFloorItems`, the `named` side map, the guard block, the `ROOM_FULL` instance rows and the
  9 guard tests.
- `capacityGuard`, `GuardSlot`, `GuardResult` and the seat-rule constants are moved unchanged from `capacity.ts` into the
  eval-only `apps/api/test/live/eval/capacity-sim.ts`. `src/` code never imports them.
- Their 10 tests are moved from `capacity.spec.ts` into `apps/api/src/ai/eval/eval-layout.spec.ts`.

**Kept:**
- `capacity.ts`: the floor table, `roomCapacity`, the band helpers and the provisional `CAPACITY_RULE` (a = 2.0).
- `capacity.spec.ts`: the table and `roomCapacity` tests.
- `capacity-calibrate.ts`, `--capacity`, `withoutInstances`, and the `AI-07-E10-replay.md` section.

**Gates after the change:**
- `vitest run src/ai`: 45 files, **849 passed**. That is 858 − the 9 removed `slots.spec.ts` guard tests; the 10 moved guard tests
  still run.
- `tsc --noEmit` is clean.
- The 4.8 gate on `e9e-*` (`--gate --expect-identical`): 495/495 byte-identical, exit 0.
- The `--capacity g1 emulated|raw --gate` replay on `e9e-*` at a = 2.0 reproduces the table above exactly:
  - emulated: guard acts in core 30/398, hard 0/97, hard proxy 29;
  - raw: core 32/398, hard 12/97, 16 essentials lost, hard proxy 28;
  - both exit 0. The capacity report tables are identical to the first run.

**Gate, reworded (review finding 2, accepted):** `grep -rn capacityGuard apps/api/src --exclude='*.spec.ts'` is **empty**. The
only hit without that filter is `apps/api/src/ai/eval/eval-layout.spec.ts`, the home spec 4.6.1 itself names for the moved tests.
That file ships nothing: `tsconfig.build.json` excludes `**/*.spec.ts` and `src/ai/eval/**`.

## Review fixes (`AI-07-E10e-a-review.md`, approve with minor changes)

| finding | fix |
| --- | --- |
| 1 | `capacity.ts` comment and this doc give the real reasons for `yatak-basligi` (in) and `televizyon` (out); the CV2-12a reference is removed |
| 2 | gate reworded above (`--exclude='*.spec.ts'`, empty) |
| 3 | spec 4.6 sentence corrected: at best −3.4% / −7.4% from a ≥ 3.0 and at N = 0; 0% / −3.7% for a ≤ 2.75. `capacity-calibrate.ts` labels the change columns "vs E9 (incl. importance fill)" and reports the E10b arms (importance, no guard) beside them |
| 4 | `simulateDensity` never re-adds an unplaced entry that was a captured request (`capture.input.requests`). The `e9c0` G1 rows were re-run, and the guard tables and proxies are unchanged (emulated hard 26, raw 25; E9 27) |
| 5 | new `roomCapacity` test: a captured floor obstacle and a column each subtract about 1 m², and a wardrobe over the obstacle subtracts the union (2 m²) once |
| 6 | Tests section marked superseded; 37 → 40 fixture categories |
| 7 | the guard's "deterministic" test now asserts that the input slots are not mutated |
| 8 | `--capacity-a` without `--capacity` prints the usage and exits 1 |
| 9 | `plannedSlotsOf` helper replaces the sentinel-rule call; the core corpora load once per scan |

Checks after the fixes:
- `vitest run src/ai`: 45 files, **850 passed** (`capacity.spec.ts` 48).
- `tsc --noEmit` is clean.
- `--capacity g1 emulated|raw --gate` on `e9e-*` and (`--density`) on `e9c0-*` at a = 2.0: the guard tables are identical to the
  runs above.
  - `e9e`: both arms exit 0.
  - `e9c0`: emulated exit 2, for the same reason as above (c31|1 and the residuals); raw exit 0.

## Files

- After owner decision 5, `slots.ts` and `slots.spec.ts` are unchanged against `4f0e1b30`.
- New:
  - `apps/api/src/ai/propose/capacity.ts`
  - `apps/api/src/ai/propose/capacity.spec.ts`
  - `apps/api/test/live/eval/capacity-sim.ts`
  - `apps/api/test/live/eval/capacity-calibrate.ts`
  - this file
- Changed:
  - `apps/api/test/live/eval/density-sim.ts`
  - `apps/api/test/live/eval/layout-replay.ts`
  - `apps/api/src/ai/eval/eval-layout.spec.ts`
  - `docs/tasks/ai/AI-07-E10-replay.md` (calibration section)
- Scratchpad (not committed): `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10ea/`
  - `calib*/` and `calib-*.log`: rows, band table, scan;
  - `g1em-*`, `g1raw-*`, `e10b-*`, `e9-e9c0`, `max-*`, `gate-e9e`: replay outputs;
  - `scripts/`: `audit.ts`, `bands.ts`, `g2.ts`, `replay.sh`.
