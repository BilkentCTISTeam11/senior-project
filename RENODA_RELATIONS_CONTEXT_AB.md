# A/B: AI_RELATIONS_CONTEXT on the live model (owner-approved, cap 3 USD)

## Verdict: do not enable (for now)
On these scenes, enabling `AI_RELATIONS_CONTEXT=1` gave no benefit and cost a little more:

- **Final layout.** The final layout came out the same in both arms on 46 of 48 runs.
- **Relationship accuracy.** The context arm scored slightly lower, but the difference is not statistically significant.
- **Latency and tokens.** The context arm used about 4% more input tokens and was about 9% slower overall.

The main reason the flag cannot help here: with `AI_SEATING_GROUPS=true`, the code-side seating plan decides the final layout in nearly every run. The relations answer barely reaches the final scene.

## Method
- **Harness.** New file `apps/api/test/live/ab-relations-context.live.ts`, run with `vitest.ai-live.config.ts`. It imports `guard.ts` first and uses `describeLive` and `liveAi()`. Every billed call goes through `RecordingUsage`, which calls `recordLiveSpend`. A fresh rig is built per run.
- **Pipeline.** It runs the real `ProposalPipeline` with the real `inlineLayoutRunner` and the bench world (`worldFor`, the exact-scenario-7 room and products).
- **What hits the real model.** Only the **`relations` and `layout-repair` stages** call the real `AiClient`. `brief`, `selection` and `notes` are scripted with `FakeAi`, so the two arms cannot differ there.
- **Request.** PLACE_ONLY with `allowMoveManual: true`, no pins, `existingSuggestions: false`, brief "Arrange the furniture in this room logically.", `roomContext` LIVING. The pipeline uses `DEFAULT_OPTIONS`: deadline 80 s, cost cap 0.03 USD, at most 5 calls.
- **Flags, both arms.** `AI_SEATING_GROUPS=true` and `AI_DESIGN_RULES=active` (quality gate in shadow). These are cleared in both arms: `AI_DESIGN_RULES_OVERRIDES`, `AI_SEATING_GENERATOR`, `AI_PLACE_VIA_GENERATOR`, `AI_PLACE_MIXED_DINING`. This matches the owner's `.env`.
- **The only difference.** `AI_RELATIONS_CONTEXT` is unset ("off") or `1` ("context").
- **Model.** `claude-haiku-5-5`, the configured `AI_MODEL` from the repo `.env`, not overridden. The base URL is the real provider.
- **Code version.** Commit 16876fc2. The tree was clean apart from the new test file when the run started. Vitest loads its modules once at start, so both arms ran the same code snapshot. `@keyif/scene-engine` was resolved from its `dist` build (built from this tree).
  - The other agent changed `scene-engine/src` and `living-guard.ts` after the run started. Those edits did not affect this run.
- **Order.** 8 trials per scene per arm, 48 runs. Within each trial and scene the arms alternated A-B, then B-A, to balance drift and prompt caching.
- **Dry run.** One run per arm on scene 1 cost 0.0011 and 0.0014 USD. That projected about 0.04 USD for 30 runs, far below the cap, so trials were raised to the allowed maximum of 8.

### Scenes (inline fixtures, 5.0 x 6.5 m room; door on wall 0 at offset 0.9, width 0.9; window on wall 2 at offset 2, width 1.2, sill 0.9)
1. **s1-good8**: table plus 4 chairs, sofa, TV unit and TV.
   - Layout: dining group at (2.5, 1.8). Sofa floats at (1.92, 4.875) facing east, 1.44 m off the west wall. The TV unit and TV stand on the east wall.
   - Checked offline before any spend: `evaluateLayoutQuality` reports **zero floor or comfort violations**, all 8 bench checks pass, sofa-front-to-TV is 2.25 m and the living-dining gap is 1.43 m.
   - The sofa was moved in from x = 1.41, where the distance was 2.71 m and raised a comfort `focalDistance` violation.
2. **s2-bad8**: capture 0a300935, `BAD_START` from exact-scenario-7.ts. The start has 2 floor violations: `seating.focalDistance` (5.34 m) and `seating.sightLine`, where chairs block the view.
3. **s3-good10**: s1 plus a coffee table (0.40 m in front of the sofa, on its axis) and a rug (on the sofa axis, under the front legs). Also checked offline: zero violations and 8/8 bench checks.

### Relationship-accuracy rule
- **What is scored.** The raw relations JSON of each `relations` call. Objects for the same item are merged first, the first value winning per field. Only the request's own items in categories listed below are scored.
- **Score.** Points divided by applicable items. A reference to an alias that is not in the request counts as a miss.

| Item | Passes when |
|---|---|
| Sofa | `facing` is the TV unit or the TV |
| TV | `onSurface` is the TV unit |
| TV unit | `against.wallIndex` is present |
| Chair | `beside`, `centeredOn` (item) or `facing` names the table or another chair, **or** its `zone` equals the table's zone |
| Coffee table | `facing`, `beside` or `centeredOn` (item) names the sofa |
| Rug | `under` includes the sofa |
| Table | not scored |

"relAcc first" is the score of the first relations call (the whole room). "relAcc all calls" is the mean over all relations calls of the run.

## Results (mean / median / min / max, n = 8 per cell)

| Scene | Arm | Completed | relAcc first | relAcc all calls | Floor violations (final) | Comfort violations | Bench checks /8 | Items moved > 0.3 m | Total displacement (m) | Unchanged runs | Fixed the floor violations | Relations ms | Total ms | Relations calls | Repair calls | Cost (USD) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| s1-good8 | off | 8/8 | 0.839 / 0.929 / 0.571 / 1 | 0.839 | 0 | 0 | 8 | 0 | 0 | 8/8 | n/a | 11472 / 9675 / 7937 / 24889 | 13586 / 12155 | 1.12 | 0.375 | 0.00149 / 0.00121 / 0.00093 / 0.00323 |
| s1-good8 | context | 8/8 | 0.821 / 0.929 / 0.286 / 1 | 0.830 | 0 | 0 | 8 | 0 | 0 | 8/8 | n/a | 12460 / 10946 / 8069 / 20658 | 14880 / 13357 | 1.25 | 0.375 | 0.00155 / 0.00137 / 0.00089 / 0.00236 |
| s2-bad8 | off | **7/8** | 0.982 / 1 / 0.857 / 1 | 0.929 | 0 | 0 | 7.75 (min 6) | 7.0 | 12.9 | 1/8 (the failed run) | 7/7 completed runs | 20462 / 19564 / 15996 / 28685 | 22775 / 20593 | 2.25 | 0.25 | 0.00232 / 0.00211 / 0.00175 / 0.00339 |
| s2-bad8 | context | 8/8 | 0.893 / 1 / 0.571 / 1 | 0.926 | 0 | 0.125 | 7.88 (min 7) | 7.25 | 14.1 | 0/8 | 8/8 | 21662 / 21162 / 17635 / 26124 | 24139 / 22160 | 2.0 | 0.25 | 0.00257 / 0.00237 / 0.00192 / 0.00335 |
| s3-good10 | off | 8/8 | 0.792 / 0.889 / 0.444 / 0.889 | 0.792 | 0 | 0 | 8 | 0 | 0 | 8/8 | n/a | 9796 / 9694 / 8373 / 11831 | 11290 / 10778 | 1.0 | 0.25 | 0.00124 / 0.00119 / 0.00104 / 0.00165 |
| s3-good10 | context | 8/8 | 0.653 / 0.778 / 0 / 0.889 | 0.653 | 0 | 0 | 8 | 0 | 0 | 8/8 | n/a | 12637 / 11382 / 10132 / 20180 | 12938 / 11695 | 1.12 | 0 | 0.00146 / 0.00132 / 0.00122 / 0.00236 |

Pooled over all scenes (24 runs per arm):

| | Off | Context | Permutation p (two-sided) |
|---|---|---|---|
| relAcc first | 0.871 | 0.789 | 0.22 (per scene: s1 1.0, s2 0.46, s3 0.37) |
| Relations ms | 13910 | 15586 | 0.34 (s3 alone: 9796 vs 12637, p = 0.005) |
| Total ms | 15884 | 17319 | 0.46 |
| Cost per run (USD) | 0.00168 | 0.00186 | 0.39 |
| Input tokens per run, incl. cache read/write | 6632 | 6890 | n/a |
| Arm spend (USD) | 0.0404 | 0.0446 | n/a |

Per-check hit rates (all relations calls; off vs context):

| Check | Off | Context |
|---|---|---|
| Chair with table | 93/96 | 84/96 |
| Sofa facing TV | 23/31 | 23/33 |
| TV on unit | 27/31 | 28/33 |
| TV unit against wall | 27/31 | 28/33 |
| Rug under sofa | 7/8 | 6/8 |
| Coffee table to sofa | 0/8 | 0/8 |

- **Coffee table.** The model always anchors the coffee table by zone or `centeredOn` zone, never to the sofa, so this rule misses in both arms equally.
- **Chairs in the context arm.** The context arm more often gives each chair the zone of its current spot (z-nw / z-ne) rather than the table's zone. That causes most of its chair misses.

Parser diagnostics, summed over runs:

| Scene / arm | Trimmed | Repaired | Dropped |
|---|---|---|---|
| s1 off | 2 | 2 | 0 |
| s1 context | 2 | 1 | 0 |
| s2 off | 0 | 1 | 0 |
| s2 context | 0 | 2 | 0 |
| s3 off | 1 | 0 | 0 |
| s3 context | 0 | 0 | 0 |

- **Duplicate objects (merged by the parser).** s2 off 1, s2 context 2.
- **Glued `facing` inside a zone string** (the known Haiku failure): off 9 of 34 relations calls, context 6 of 35.
- **Calls that did not succeed:**

| Scene / arm | Non-success calls | Notes |
|---|---|---|
| s2 off | 3 | Includes the 2 consecutive `AI_INVALID_OUTPUT` that failed one proposal |
| s1 off | 1 | |
| s1 context | 1 | |
| s3 context | 1 | |

### What actually decided the final scenes
- **Good starts (s1 and s3, 32 runs).** The seating plan returned `INPUT_KEPT:dining, INPUT_KEPT:seating` every time; one run also had `FALLBACK_INPUT_KEPT`. The final scene was **identical to the start**: zero movement, zero violations, 8/8 bench checks, whatever the model answered.
  - The "no unnecessary movement" protection comes from the code guard, not from the relations context.
- **Bad start (s2).** In 14 of 16 runs the code's joint zoning (`JOINT_ZONING:z-max:0.4`, `LIVING_BELOW_FLOOR`) produced the same final scene in both arms:
  - all 8 items moved, 14.79 m total displacement;
  - both floor violations fixed;
  - sofa-front-to-TV 1.85 m, living-dining gap 1.01 m.

  The two runs that differed:
  - **off, trial 4.** The proposal failed with `RETRIES_EXHAUSTED`: the rest-solve relations call returned invalid output twice (glued-zone JSON). The start was kept, so its floor violations were not fixed. This is the off arm's only failure, but one failure in 8 is not evidence that the flag prevents it.
  - **context, trial 8.** The seating plan returned `INPUT_KEPT:dining`, and the relations solve moved only 2 items (9.18 m). The floors were fixed, but the sofa ended 1.04 m from the TV: a comfort `seating.focalDistance` violation and a failed bench check (1.5–3.5 m). This is arguably worse than the standard result.

## Caveats
- **Sample size.** n = 8 per cell and 48 runs in total. Only the s3 relations latency difference reaches p < 0.05 in a permutation test, with 12 comparisons and no multiple-comparison correction. Treat every difference as directional at most.
- **The relations answer barely matters in this configuration.** With `AI_SEATING_GROUPS=true` it almost never reaches the final scene, so quality and movement cannot separate the arms here. The flag might matter in rooms where the seating plan does not commit or keep the input: other room types, no TV group, or PLACE_ONLY with new items.
- **Scoring rule.** It is strict. Zone-only chairs in a zone different from the table's count as misses, and coffee-table-by-zone always misses. The rule was fixed before the full run and applied equally to both arms.
- **Two context-arm calls unscored.** Their request had no `items` rows the harness could read (a rest-solve message shape), so they were left out of relAcc.
- **Cache warm-up is unbalanced by arm.** Cache writes happened mostly on each arm's first call. ABBA ordering balances this only approximately. The latency effect is small next to the 8–25 s per-call variance.
- **Scope of what was held fixed.** Only Haiku 5.5, one room, one brief. Brief, selection and notes were scripted.

## Budget
- **Spend.** Dry run 0.00249 USD plus full run 0.085055 USD = **0.0875 USD total**, against a 3 USD cap (`AI_LIVE_MAX_USD=3`).
- **Sources.** The figures come from the ledger rows written to the JSONL and `spent-*.txt`. The guard's temporary spend file is deleted by the global-setup teardown after each run.
- **Calls.** 84 billed calls in total: relations, layout-repair and their retries.

## Files
- **Harness:** `/Users/utkukaya/renoda/senior-project-ai-design-rules/apps/api/test/live/ab-relations-context.live.ts` (new, uncommitted). Phases: `AB_PHASE=check` (offline), `dry`, `full`; `AB_TRIALS` up to 8.
- **Per-run JSONL:** `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/ab/runs-full.jsonl` (48 runs) and `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/ab/runs-dry.jsonl` (2 runs).
- **Fixture check:** `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/ab/fixture-check.jsonl`
- **Aggregation script:** `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/ab/aggregate.py`
- **Run log:** `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/ab/full-run.log`
