# Renoda S4.4 — Visual Intelligence V2, Personalization and Verified Alternatives

- Branch `feat/ai-design-rules`, worktree `/Users/utkukaya/renoda/senior-project-ai-design-rules`.
- Base: S4.3 checkpoint `2243a304e`, report `204eec499`.
- Everything is offline and read-only with respect to user designs. No paid provider calls (`ANTHROPIC_API_KEY` blank in every run), no production activation, no push, no `apps/` change.

## 0. Verdict

**CONDITIONAL GO for S4.5** (independent design-quality evaluation plus a development-only integration scope). **NO-GO for production.**

What holds:
- visual-v2 is additive and versioned (`e8e40c47`). V1 `67fe2476`, spatial-v1 `94fea5fe` and visual-v1 `425268b2` are unchanged.
- Comparisons are now continuous and tolerance-based, and they work. On the arm without a preserved baseline (A′, §5.2):
  - 21/22 pools are eligible comparisons, against 0/22 reorders for v1 in S4.3;
  - the ranking reorders 2 pools, retains ties in 18 and conflicts in 1, and never leaves the eligible band or selects a gate-failing candidate.
- Preferences change valid choices only inside the band:
  - unspecified profiles give results identical to neutral (22/22 per arm);
  - style preferences have no effect without catalogue tags;
  - 0 must-not-override violations;
  - 0 profile-driven new oracle issues.
- Every presented alternative is individually re-verified (14 checks):
  - at most 3 per fixture, with 0 cap violations;
  - forged or stale reports are not accepted;
  - every suggestion requires approval.

What does not hold, and why this is not a plain GO:
1. **The held-out improvement is minimal and not net positive.**
   - On A′, oracle headroom exists in 10 pools.
   - v2 improved 1 of them and regressed 1 other, in a pool where no candidate is acceptable.
   - Safety and intent regressions: 0.
   - A non-zero, independently judged improvement exists, but a net quality gain is **not demonstrated**.
   - On the baseline-preserving control arm A, v2 correctly abstains in 22/22 pools, so it cannot improve there by design.
2. **Personalization effect is weak.** On A′ only 1/20 "change-to-set" expectations were met and 2/176 selections were profile-driven. The mechanism is safe but rarely decisive.
3. **The Phase C oracle gate failed.**
   - 46/1,496 candidate×fixture pairs pass the verifier but are ineligible under the independent oracle; the target was 0.
   - 8/43 presented alternatives are oracle-ineligible.
   - A root-cause investigation found no demonstrated unsafe candidate (§7.3): the disagreements are oracle semantics, one fixture artefact and one product decision.
   - The gate is still reported as **failed**. It is not reclassified as a pass.
4. **Absolute verification rejects the user's own layout in most fixtures.**
   - The baseline fails `circulation` in 73/88 fixtures.
   - In 30 fixtures where the oracle expected the baseline to stay a valid option, the verifier reports "no satisfactory alternative" because of circulation alone.
   - This is a headline limitation for any product use (§7.4).

## 1. Commits (all local, unpushed)

| Commit | Content |
|---|---|
| `56e4f21e3` | B1/C1–C3 round 1: `DesignPreferenceProfile` contract, `CandidateConstraints`, `verifyCandidate`, `selectAlternatives`, `buildSuggestion` |
| `aabd6d1a1` | Review fixes for round 1 (4 HIGH, 7 MEDIUM, 5 LOW): branded re-verified reports, scene envelope, absolute mode, frozen cap, dims check, provenance precedence |
| `03217954a` | **Freeze:** held-out benchmark-v2 (corpus, oracle v2, probes, seeds, constraint fixtures, profiles) and arm-A selections, committed before any v2 code |
| `cf5d00354` | Frozen profile and constraint mappings; first Phase C evaluation (records the 46 disagreements) |
| `b61e83ba2` | visual-v2 measures, ranking, profile comparison, alternatives bridge |
| `f5cee0869` | Review fixes for v2 (3 HIGH, 4 MEDIUM, 5 LOW) plus trusted `carried` relations in constraints; v2 hash `e8306c61` → `e8e40c47` |
| `1b7b71f37` | **Protocol amendment, frozen before any v2 run on it:** arm A′ (`baseline: 'none'`), focal/symmetry mapping and carried mapping amendment |
| `5513bcbb2` | Final evaluation harness (single run on `f5cee0869`) |
| (this report) | `RENODA_S4_4_REPORT.md` |

New code lives in:
- `packages/scene-engine/src/layout/preferences/**`
- `packages/scene-engine/src/layout/alternatives/**`
- `packages/scene-engine/src/layout/visual-composition/v2/**`
- `packages/scene-engine/src/layout/visual-composition/benchmark-v2/**`
- `packages/scene-engine/src/layout/visual-composition/evaluation-v2/**`

Existing files were touched only to add export lines: `layout/index.ts` and `visual-composition/index.ts`.

**Process.**
- Opus orchestrated. Two Sonnet workers ran on non-overlapping files:
  - WA authored the benchmark and evaluation, blind to the implementation;
  - WB built the implementation, blind to `benchmark*/**` and `evaluation*/**`.
- Two independent blind reviews were held: one on round 1 and one on v2. Every finding was fixed with a regression test before evaluation.
- A separate read-only investigator classified the 46 Phase C disagreements.

## 2. visual-v2 architecture

**Version.**
- `VISUAL_KNOWLEDGE_V2` hash `e8e40c47` links Design Knowledge V1 `67fe2476`, spatial-v1 `94fea5fe` and visual-v1 `425268b2`.
- The visual-v1 hash is pinned by a test and unchanged.
- The v2 hash covers the measure definitions, tolerances, `nearMissMaxM` and `activityMin`.

**Measures.** There are 16 `vc2:*` measures. Each declares its dimension, unit, orientation, tier, evidence class, tolerance, stage and applicability text.

| Measure | Dimension | Tier | Evidence | Tolerance | Stage |
|---|---|---|---|---|---|
| `align.axis` (mean near-miss deviation from room axes; deliberate angles excluded) | alignment | 1 | objective | 0.1° | 1 |
| `align.centreline` (near-miss offsets to shared group centre-lines over group size; intentional offsets excluded) | alignment | 1 | objective | 0.01 | 1 |
| `cohesion.gap` (distance beyond related-gap reference, saturating at 1 per member) | cohesion | 1 | objective | 0.1 | 1 |
| `cohesion.compact` (footprint over convex hull) | cohesion | 2 | provisional | 0.02 | 1 |
| `weight.lateral` (volume-weighted centroid offset over half-extent) | visualWeight | 2 | subjective | 0.03 | 1 |
| `proportion.context` (group footprint over room; member length over anchor) | proportion | observe | objective, observation only | — | 1 |
| `space.occupancy` | negativeSpace | observe | objective | — | 1 |
| `space.fragmentation` (1 − largest free region share) | negativeSpace | 1 | provisional | 0.02 | **2** |
| `space.largestFree` | negativeSpace | 2 | provisional | 0.01 | **2** |
| `space.doorOpenness` | negativeSpace | 2 | provisional | 0.02 | **2** |
| `focal.coneBreach` (share of seats facing no focal within the cone) | focal | 1 | objective for TV; provisional for non-TV focals | 0.01 | 1 |
| `focal.seatAngle` | focal | 2 | subjective | 1° | 1 |
| `focal.conversation` | focal | 2 | subjective | 1° | 1 |
| `focal.ambiguity` | focal | observe | objective | — | 1 |
| `balance.pair` (mirror residual over pair span; role-pattern or declared pairs) | balance | 1 | provisional | 0.02 | 1 |
| `rhythm.spacing` (spacing CV of collinear like items) | rhythm | 2 | subjective | 0.03 | 1 |

**Focals.**
- `FocalDeclaration` is `{id, itemId | point, kind: fireplace|window|art|view|tv, source: user|scene}`. Registry TVs are added automatically.
- No TV and no single dominant focal is required.
- A seat is fine when it faces any focal within the cone.
- Several focals produce an `ambiguity` observation, not an issue.

**Symmetry pairs.**
- `SymmetryDeclaration` is `{pair, aboutItemId?, source}`.
- Declared pairs are measured even where v1 did not detect them.
- Asymmetry is never flagged where no symmetry is implied or declared.

**Measured facts, heuristics and preferences are separated by evidence class.** Wording follows the class:
- *measured*: objective value against a referenced or reused standard;
- *provisional*: a Renoda heuristic band, labelled provisional;
- *preference-based*: only under a profile.

No universal proportion standard is used: proportion is observation only. No citations were invented.

**v1 wording and applicability issues fixed in v2.** v1 itself is not modified.
- Cohesion text separates the referenced gap (internal `QUALITY_LIMITS`) from the provisional compactness heuristic. v1 conflated them as a "referenced limit".
- Symmetry applicability states exactly when symmetry is judged, and that asymmetry is otherwise never judged.
- Turkish uses "İma" (v1 had "Ima").

**Ranking** (`compareCandidatesV2`).
1. **Eligible band.** Members are the selector's near-tie set with head fields equal to A (same 12 integer keys), same status, no unplaced difference and no unreachable opening. A is kept first; candidates over budget or past the deadline are excluded and reported.
2. **Verification.** When constraints are supplied, every band member must pass `verifyCandidate`, and unverified members are excluded. Aesthetics never compensate for safety, mandatory, functional or circulation levels; those are already fixed by the head keys and the verifier.
3. **Applicability.** A dimension is compared only when every compared candidate measured it with the same scope keys. Missing measurements and vanished pairs are `incomparable` and never count as zero or as a win.
4. **Tier 1, neutral.** Pareto dominance over the tier-1 dimensions with per-dimension tolerances; differences within tolerance are ties.
   - Conflict: A is returned and the alternatives are retained.
   - Tie: tier 2 may run.
   - No comparable dimension: A is returned (`no_comparable_dimension`).
   - There is no universal score.
5. **Tier 2, preference.** This is a lexicographic order over profile entries, by provenance and then weight. It runs **only on a tier-1 tie** (`tier2Eligible`). Ties are retained, and anything unresolved returns A.
6. **Neutral record.** The neutral comparison is always computed as well, so every result records `neutral.selectedId`, `profile.changedSelection` and `dominatedA`.

**Baseline guard.** When the selector's decision is made by baseline preservation (`baselineNearTie`, the `NEAR_TIE_BASELINE` / `NO_ACCEPTABLE_BASELINE` rationale codes, or a baseline winner), v2 abstains. Aesthetics must not override minimal-displacement preservation of the user's design.

**Staging.** Stage 1 holds the cheap per-candidate measures, for at most `budget.candidates` (default 12) candidates. Stage 2 is the free-space raster (reusing the S4.2 raster approach), run only for at most `budget.finalists` (default 3) candidates and only when stage 1 left a tie. There is an optional deadline.

**Caching.**
- Stage-1 and stage-2 measures and the final results are memoised on a key covering:
  - each scene, the room, the dimensions and `graph.hash`;
  - the knowledge hash, profile hash, focals, symmetry pairs and catalogue-tag availability;
  - constraints, mode, verifier room, products and graph;
  - budget including `deadlineMs`;
  - per-candidate status, unplaced, unreachable openings, `isBaseline`, and the selection's `decidedBy`, rationale and acceptable flag.
- Results truncated by a deadline are never memoised. This was review finding H1, fixed with a test.

## 3. Before/after coverage (visual-v1 → visual-v2)

| Gap named in S4.3 | v1 | v2 |
|---|---|---|
| Shared centre-line alignment | not measured | `align.centreline` (continuous, intentional offset excluded) |
| Context-aware proportions | raw ratios, no context | `proportion.context` against group/room context (observation only) |
| Functional-group weight distribution | divergence count | continuous `weight.lateral` (profile-tier) |
| Negative space | occupancy band only | bounded stage-2 fragmentation, largest free region, door openness |
| Non-TV focals | TV registry only | declared fireplace, window, art and view focals; multiple or ambiguous focals as an observation |
| Missing symmetry pairs | greedy role detection only | min-residual pairing plus declared pairs, measured even if v1 missed them |
| Cohesion and rhythm | divergence counts | continuous gap (saturating) and compactness; spacing CV |
| Ranking signal | divergence counts identical across candidates (0/22 reorders in S4.3) | continuous values with tolerances: 21/22 eligible comparisons on A′, 2 reorders and 1 conflict detected |

Unavailable evidence on the held-out set (A′, 176 profile rows):
- `styleTags`/`materials: no_catalogue_tags` 21 each;
- `no_positional_effect` 42 + 21 (tags exist but do not change with position);
- 0 incomparable dimensions in neutral comparisons.

## 4. Held-out benchmark (A3), frozen before v2

**`benchmark-v2/`, frozen in `03217954a`.**

| Pin | SHA |
|---|---|
| Corpus | `885ef78c…44e2125e` |
| Oracle source | `d3b1c1af…ee35856` |
| Arm A | `a714fb49…7c855c513` |

The freeze test asserts that the oracle imports only `./fixtures`. The S4.3 pins (corpus `891343ba…`, oracle `1ddafe63…`, arm A `2c1089ff…`) still pass.

**Scenarios.**
- 11 scenarios, all room shapes unseen in S4.1–S4.3: T, U, trapezoid, galley with two doors, two doors plus a two-window wall, open living-dining-work with zones, compact square, chamfered, L bedroom-study, wide-shallow, narrow.
- 22 engine-valid seeds:
  - hard issues 0, unreachable openings 0, invalid 0, floor subjects, cells and excess 0, all asserted;
  - stored at full precision (rounding to 3 decimals alone caused `ROOM_BOUNDARY` failures).
- 374 candidates, 366 of which are gate-passing.

**Oracle v2.**
- Built on its own geometry; continuous measures with authored thresholds and tie tolerances.
- Covers alignment, proportion, balance, negative space (own 0.1 m raster), focal (author-marked, several per room), symmetry (author-marked pairs), cohesion and rhythm.
- 16 synthetic probes and 5 labelled pairs reproduce their labels, including acceptable asymmetry, an intentional offset, and an aligned-vs-mirrored tie.

**Personalization.**
- 8 profiles in the oracle's own representation:
  - unspecified;
  - conversation-open;
  - tv-compact;
  - work-asymmetric (inferred open);
  - guest-symmetric-oak;
  - style-oak-tags;
  - style-oak-no-tags;
  - conflict: explicit conversation over inferred TV.
- 176 pool×profile expectations, plus 3 must-not-override controls.

**Alternatives.**
- 88 trusted constraint fixtures (free, scoped, single, frozen per pool).
- 14,960 per-candidate eligibility labels (10 checks × 1,496 pairs).
- Near-duplicate definition: all items within 0.30 m and 15°.
- Expected outcomes cover alternatives, one-valid, baseline-retained and no-satisfactory.

**Frozen mappings, written before any v2 result.**

| Mapping | Pins | Content |
|---|---|---|
| Profiles and constraints (`cf5d00354`) | source `8d6285c3…`, outputs `03407da0…` | OProfile → `DesignPreferenceProfile`; fixtures → `CandidateConstraints` |
| Focals and symmetry (`1b7b71f37`) | source `33022a5c…`, outputs `5dc2d80c…` | focal and symmetry declarations |
| Carried amendment (`1b7b71f37`) | source `63e2db52…`, outputs `30c80ab3…` | rug→coffee pairs into `carried`, in 24 of 88 constraint sets |

**Protocol amendment (disclosed).**
- On the control arm A (`baseline: 'candidate'`), the selector's winner is the preserved baseline in 22/22 pools (`decidedBy`: `baselineNearTie` 8, `displacement` 14), so v2's baseline guard fires everywhere.
- This was observed on a discarded pre-review run (`b61e83ba2`).
- **Arm A′** keeps the same 22 seeds but uses `baseline: 'none'`: the seed is an ordinary candidate.
  - Its selector outcomes were inspected without any v2 call: 0 baseline winners, band ≥2 in 21/22 pools.
  - It was then frozen (arm `68b0bb11…`, expectations `95852751…`) by the **unchanged** oracle and committed in `1b7b71f37`.
  - v2 ran on A′ exactly once, on the fix commit.

**Headroom.**
- Control A: improvable 2, a-optimal 8, no-acceptable 12; meaningful bands with a strictly better candidate: 9.
- A′: improvable 3, a-optimal 7, no-acceptable 12; meaningful bands: 10.
- 12/22 pools have no acceptable candidate under the oracle. Some of that comes from constant issues the engine never fixes, such as tall items in front of a window focal and unmirrored lamps. Those pools test abstention, not ranking.

**Tuning disclosure.**
- WA tuned some authored bands and dropped constant-fail pairs (living-room lamp symmetry, chair rhythm sets) while building, before the pins.
- Constraint circulation widths were loosened from 0.8–1.0 m to 0.6–0.8 m because the original values failed nearly every living-room candidate.
- Nothing was changed after any result. The pre-review numbers on `b61e83ba2` were discarded.

## 5. Matched selection results (neutral profile, single final run on `f5cee0869`)

### 5.1 Control arm A (baseline preserved)

| Metric | Value |
|---|---|
| Eligible comparisons | 0/22 (v2 abstains by design: `baseline_decision`) |
| Outcomes | `a_retained` 22/22 |
| Reorders / improvements / regressions | 0 / 0 / 0 |
| Oracle-headroom pools left unimproved | 9 (deliberately; see verdict) |

This is the intended safety behaviour: aesthetics never displace a preserved user layout. In that setting, aesthetic value can only surface through approval-gated alternatives (§7).

### 5.2 Arm A′ (no preserved baseline)

| Metric | Value (n = 22) |
|---|---|
| Eligible comparisons (band ≥2) | 21 |
| Outcomes | tie 18, alternatives (tier-1 conflict) 1, reordered 2, a_retained 1 |
| Abstentions by reason | `v2_tie` 18, `dimensions_conflict` 1 (`t-shaped-living/tv-north`, band 12), `band_too_small` 1 (`open-living-dining-work/default`, a-optimal) |
| Reorders | 2 |
| Oracle-improved | 1: `open-living-dining-work/zoned`, oracle excess 1.2 → 0 |
| Oracle-regressed | 1: `narrow-bedroom/bed-south`, 10.34 → 10.58 (a no-acceptable pool) |
| Neutral changes (different, not better) | 0 |
| `dominatedA` (A Pareto-dominated in neutral comparison but retained) | 3 |
| Oracle-headroom pools / improved | 10 / 1 |
| Best-in-band reached (oracle) | 12 (A already best among eligible: 11) |
| Left band or head fields / selected gate-failing candidate | 0 / 0 (asserted) |
| Incomparable dimensions | 0 |

**Reading.**
- v2 discriminates where v1 could not: 21 meaningful comparisons, and conflicts are detected instead of hidden.
- Its tolerances keep 18/21 as ties, so it acts conservatively. The independent oracle sees headroom in 10 pools; v2 converted 1 and harmed 1, a net-zero quality result.
- Selection versus generation: in 11 pools A is already the oracle's best eligible candidate. Most of the remaining loss is in no-acceptable pools, where generation (not selection) is the limit.

## 6. Preference profiles (B1–B3)

### 6.1 Contract (`layout/preferences`, `preference-profile-v1`)

**`DesignPreferenceProfile`** has `version`, `ownerId`, `revision` and the following fields:
- `activityPriorities`: seating, dining, work, sleeping, reading, tv, conversation, storage, each 0..1;
- `zonePriorities`;
- `balance`: symmetric / asymmetric / unconstrained;
- `visualWeight`, `alignment`, `rhythm`, and `openness` 0..1;
- `styleTags`, `materials`, `colours`;
- `roomOverrides` and `groupOverrides`.

**Sourced values.** Every scalar is `Sourced<T>` with provenance `explicit > accepted_suggestion > inferred > unspecified`.
- `effectivePreferences(profile, {roomId, groupId})` resolves overrides by precedence; inferred never overrides explicit.
- `validateDesignPreferenceProfile` returns a frozen deep copy. It rejects out-of-range values, unknown keys and inferred-over-explicit at the same scope.
- `updateProfile` rejects weaker provenance (`weaker_provenance`, `unspecified_clears_value`), rejects unknown patch keys, and bumps the revision.
- `profileHash` is key-order independent.

**Protection is not a preference.** Protected furniture and regions live only in `CandidateConstraints`. `validateConstraints` rejects preference-shaped fields and `source` values other than `user` / `server`.

**Ownership, revision and server-side validation (requirements for integration).**
- The profile is owned by `ownerId`.
- The server must validate on every write, increment `revision`, and refuse a write based on a stale revision.
- Only an explicit user act may write `explicit`. Suggestions become `accepted_suggestion` only on user acceptance.
- No tracking, no inference from missing data, no DB migration in S4.4; fixtures are immutable.

### 6.2 Comparison mapping (`profileComparisonOf`)

| Profile field | Effect |
|---|---|
| tv vs conversation (activity priorities) | `focal.seatAngle` vs `focal.conversation` (tier 2) |
| openness | largest free region / door openness / compactness, with a dead zone around 0.5 |
| work vs guest | per-kind cohesion entries |
| symmetric | `balance.pair` (profile pairs) |
| explicit asymmetric | drops only the provisional role-pattern basis of `balance.pair`; declared pairs stay |
| alignment `relaxed` | **no effect**: objective measures are not droppable, reported `objective_measure_not_droppable` |
| style, material, colour | no effect; reported `no_catalogue_tags` or `no_positional_effect` |

- Activity priorities at or below 0.3 are ignored (`activityMin`).
- Weights are bounded and listed per entry. Preferences never become violations; ties are retained.

### 6.3 Per-profile results (176 rows per arm)

| Metric | Control A | A′ |
|---|---|---|
| Expected: no-change / change-to-set / retain-within-set | 110 / 25 / 41 | 128 / 20 / 28 |
| no-change rows changed from A | 0/110 | 13/128. 11 are the neutral reorders of §5.2 inherited by every profile; changed from neutral: 2/128 |
| change-to-set met | 0/25 (v2 abstains) | **1/20** (`open-living-dining-work/zoned`, tv-compact) |
| retain-within-set met | 41/41 | 25/28 (3 misses, all `open-living-dining-work/zoned`, from the neutral reorder) |
| Unnecessary changes | 0 | 4/28 retain rows changed from A |
| Profile-driven selection changes | 0 | 2/176, both tv-compact (`wide-shallow-media-wall/tv-west`, `narrow-bedroom/default`) |
| Unspecified == neutral | 22/22 identical | 22/22 identical |
| Style without catalogue tags = neutral | 22/22 | 22/22 |
| Explicit over inferred (conflict profile) | — | explicit conversation entry used; inferred values never decide; selection equals neutral |
| Must-not-override controls | 3 rows, 0 violations | 3 rows, 0 violations |
| Profile-driven new oracle issue dimensions (functional cost) | 0 | 0 |
| Gate failures | 0 | 0 |

**Reading.**
- The precedence, compatibility and hard-constraint properties hold.
- Different profiles can prefer different eligible layouts (unit tests show centred vs offset and explicit asymmetric cases), but on the held-out pools profiles rarely decide, because tier 2 runs only on tier-1 ties and most bands lack measures the profile cares about.
- The personalization benchmark is therefore **mostly unmet on effect** (1/20) while **met on safety**.

## 7. Verified alternatives (C1–C3)

### 7.1 Eligibility contract and verifier

**`CandidateConstraints`** fields: `source` (user|server), `baseRevision`, `baselineFingerprint`, `protectedObjectIds`, `protectedRegions[{id, polygon}]`, `movementScopeIds`, `mandatory[]` (present | pose | near), `requiredCirculationWidthM`, and optional `carried[{hostId, childId}]` (validated: ids exist, no self, duplicate or cycle).

**`verifyCandidate`** runs 14 checks per candidate; `verified` is true only if every check passes. Mode is `absolute` (default) or `no_regression`.

| Check | What it verifies |
|---|---|
| `constraints` | the constraint set validates |
| `identity` | revision, baseline fingerprint, room id, and that referenced ids exist |
| `inventory` | every non-pose item field unchanged, no added or removed items |
| `sceneEnvelope` | everything outside item poses unchanged: walls, openings, zones, lighting, floor, kitchen runs, compositions |
| `scope` | only in-scope items move (plus their carried children) |
| `protectedPoses` | protected items unchanged, 1e-6 m and 1e-6 rad |
| `carried` | scene host/slot links and declared pairs move rigidly together |
| `protectedRegions` | no moved or unprotected footprint intrudes; zero-area contact is not intrusion; unmoved protected objects are exempt (product decision) |
| `dims` | every item measurable; otherwise the geometric checks become unmeasurable |
| `physicalSafety` | no hard issues; in absolute mode pre-existing issues also fail |
| `openingAccess` | openings remain reachable |
| `mandatory` | mandatory items present, at the required pose or near the required item |
| `functionalFloors` | violations compared by `ruleId|itemIds` identity |
| `circulation` | S4.2 functional-zoning analysis at the required width |

All measurement uses the baseline envelope with the candidate's item poses.

**Report trust.**
- Reports are frozen and branded by the verifier (`isIssuedReport`).
- `reportVerified` recomputes the verdict from the checks.
- Reports are bound to a full-scene hash and the baseline hash (64-bit, non-cryptographic; the API must use sha256).

**Reuse.** The verifier reuses `buildPieces`/`itemDims`, the validation hard issues, functional-zoning circulation, functional floors and `poseHashOf`/`candidateIdOf`. No new generator was built.

**Integration boundary not exercised offline.**
- Authenticated authorship of constraints (`source` is a declared string).
- Design version and optimistic concurrency.
- Card sealing.
- sha256 digests.
- Re-verification at accept time against the live design.
- Persistence, undo, authorization and audit.

See §7.6.

### 7.2 Selection (`selectAlternatives`)

- Re-verifies every candidate itself with one shared context; caller reports are never trusted.
- `MAX_ALTERNATIVES = 3` is frozen. A non-finite `max` gives 0; invalid thresholds give `invalid_input`.
- Deduplication covers `duplicate_id`, `duplicate_scene`, near-duplicates (≤5 cm and ≤5° on every item), and `not_different_enough` (pose distance including y <25 cm and <15° from any picked alternative, whatever the changed-item set).
- The baseline is retained only by full-scene hash equality and only after it passes verification.
- Ordering comes from a comparator: neutral objective key order, or `v2Comparator`.
- Results: `alternatives` (1–3) or `no_satisfactory_alternative`, plus `baselineRetained` and per-candidate rejections.

### 7.3 Phase C results (88 fixtures, 1,496 candidate×fixture pairs, v2 comparator)

**Per-check agreement with the frozen oracle labels.** Round 2 data, unchanged in the final run except carried.

| Check | Verifier pass / oracle fail | Verifier fail / oracle pass | Note |
|---|---|---|---|
| inventory, physicalSafety, mandatory, identity | 0 | 0 | all pass both; the failure side is not exercised by the fixtures |
| scope | 0 | 0 | 531 pass / 965 fail, perfect agreement |
| protectedPoses | 0 | 4 | |
| carried, original mapping | 92 | 0 | pairs exist only in the oracle fixtures |
| carried, amended mapping | 0 | 4 | TP 1400, TN 92 |
| protectedRegions | 182 | 30 | |
| functionalFloors | 0 | 32 | oracle floor is a looser own rule |
| circulation | 54 | 705 | largest disagreement, in both directions |

**Unsafe-presentation gate (target 0): FAILED.**

| Measure | Original mapping (headline) | Carried-amended mapping (secondary) |
|---|---|---|
| Verified but oracle-ineligible pairs | **46** | 34 |
| Presented alternatives that are oracle-ineligible | **8/43** | 6/43 |

**Root cause of the 46 (read-only investigation, all 22 pools re-run and measured).** No candidate was found unsafe on inspection. 3 of the 46 are the baseline itself offered as a candidate, failing the oracle identically.

| Group | n | Classification | Evidence |
|---|---|---|---|
| compact-studio `free` + l-shaped `free`, circulation 0.6 m | 19 | oracle semantics | The oracle tests one point 0.7 m straight in from the door centre, blocked by an unmoved lamp or bed 0.18–0.30 m away. A real 0.6 m route exists (0.875 m between wall and lamp); using any free door-strip cell, all 19 pass. |
| t-shaped default `scoped`, circulation 0.7 m | 9 | oracle semantics | The only passage is a 0.725 m gap, which the oracle's 0.1 m and 0.05 m rasters miss; a 0.025 m raster passes all 9. |
| l-shaped `scoped`, protectedRegions | 5 | oracle semantics | The bed edge touches the door strip along a 0.2 m line with zero area; the oracle counts closed-boundary contact. Requiring area >1e-6 would flip 0 of 332 eligible candidates. |
| compact-studio `frozen`, regions + circulation | 1 | **product decision** | The baseline's protected, unmoved 1.6 m lamp sits inside the authored door strip (0.0437 m²). The verifier exempts unmoved protected objects. |
| t-shaped tv-north, carried | 12 | fixture artefact | No scene has a host link. In every seed the coffee table is not on the rug (centres 1.2 m apart, 0 overlap). The engine has no coffee-on-rug carried relation. Fixed going forward by the trusted `carried` field, which agrees with the oracle on all 1,496 pairs. |

**Outcomes and suggestions.**
- Outcome agreement with frozen expectations: 35/88.
  - baseline-retained→alternatives 11 (no requirement to beat the baseline, before suggestion gating);
  - baseline-retained→no-satisfactory 30 (§7.4);
  - no-satisfactory→baseline-retained 5.
- Presented alternatives: 43, cap violations 0. Against the baseline under the oracle: better 8, tie 32, worse 3.
- Diversity: 40 presented pairs, 9 near-duplicates under the oracle's looser 0.30 m / 15° definition (the verifier uses 5 cm/5° and 25 cm/15°). Median displacement from the baseline 1.27 m (0–3.42 m).
- Suggestions: 4 built, all `objective_improvement`. 39 were refused with `no_improvement_in_either_tier`, so most presented alternatives would not become user-facing suggestions. 0 empty EN/TR texts.

### 7.4 Absolute mode rejects the user's own layout

The baseline's own per-check outcome over the 88 fixtures:
- passes 15;
- `circulation` fails 73;
- `protectedRegions` fails 2.

In all 30 "baseline-retained → no-satisfactory" fixtures the baseline fails circulation only. The oracle judges 19 of those 30 baselines eligible.

**Consequence.** In absolute mode the system frequently cannot present the user's unchanged design as valid, and therefore reports "no satisfactory alternative". Before any product use, decide one of the following:
- calibrate circulation (endpoints, width, window/zone routes) against human judgement; or
- present pre-existing circulation shortfalls as disclosed pre-existing issues (`no_regression` mode exists).

This is an owner/product decision, not a tuning knob for S4.4.

### 7.5 Example trade-off explanations (generated from measurements)

From `s44-final-phaseC.json`:
- **`t-shaped-living/tv-north#scoped`, candidate `c:63ef0058`.**
  - EN: "Alternative layout moving 3 item(s); every safety and constraint check passed. Approval is required. alignment improves: 0.076 → 0 (measured)."
  - TR: "3 öğeyi taşıyan alternatif yerleşim; tüm güvenlik ve kısıt kontrolleri geçti. Onay gerekir. hizalama iyileşiyor: 0,076 → 0 (ölçüldü)."
- **`compact-studio/default#free`, candidates `c:1b9f33d6` and `c:25a896b9`.** One item each; alignment 0.019 → 0 (measured).

**Explanation rules.**
- When pre-existing issues remain, the text says "already present … remain" instead of "every check passed".
- A regression without a stated trade-off refuses the suggestion (`regression_without_tradeoff_evidence`). Trade-off notes are generated from rounded measured values.
- Preference-only gains are labelled `preference_recommendation`, require a profile and no preference regression, and say "Kullanıcı tercihi" / "Caller preference".
- Objective claims require every contributing measure to be objective. A non-TV focal cone breach is provisional.

**Known gap.** The suggestion text lists only improvements and regressions; it does not yet state missing evidence prominently.

### 7.6 Carrying an exact materialized alternative through sealed proposals (design only, no live path)

**Current API behaviour.**
- `ActionPlanSchema` carries move intents, not poses (capped at `MOVE_ITEM_IDS_MAX`), and destinations are re-derived at accept.
- A full-room alternative cannot be expressed through the action plan without truncation and loss of exactness.

**Proposed sibling variant: `MaterializedLayoutProposal`.** It lives in the same sealed plan-card slot, with `PlanProposalSchema` becoming a discriminated union on `kind`. It contains:
- `designId`, `baseVersion` and `sceneDigest` (the existing `sceneDigestOf`);
- `candidateId` and `poseHash`;
- `poses[]`: the exact absolute pose of **every** item, unmoved ones included, sorted, with no cap;
- `constraints` and `constraintsHash`;
- `verification {verificationHash, checks}`;
- `knowledgeVersions` and profile `{ownerId, revision, hash}`;
- `suggestionKind`, EN/TR text and `requiresApproval: true`;
- a sha256 digest over all of the above.

Every other item field comes from the base scene; the verifier already requires them unchanged.

**Lifecycle.**
1. The server builds the constraints from the request and the live design, verifies, selects (at most 3) and seals; it recomputes the hashes before sealing.
2. **On accept:**
   - require the same design version and scene digest;
   - rebuild the constraints from the sealed copy, never from the client;
   - materialize the scene and re-run `verifyCandidate` against the **current** design;
   - require `verified` and an equal `verificationHash`;
   - write **one revision with undo** through the normal design-save path.
   - Any mismatch writes nothing and returns a structured refusal per check id.
3. There is no auto-accept path.

**Open owner decisions.**
- The schema change touches a frozen area.
- The card row-size budget.
- Three cards versus one card with three attempts.
- Calibration of the provisional tolerances.

## 8. Performance and budgets

**Latency** (`compareCandidatesV2`, A′, 22 pools, fresh cache):
- cold: median 2 ms, max 11 ms;
- warm: median 1 ms, max 1 ms.

On control A all pools abstain before measuring (0 ms).

**Counters** (A′, neutral):
- stage-1 assessments 197;
- stage-2 rasters 11;
- skippedOverBudget 69;
- stage2Skipped 14;
- deadlineHit 0;
- verifyCount 0 in A/B (no constraints passed there; Phase C verifies all 1,496 pairs).

**Staged pipeline.**
1. Cheap gates (selector head keys and the band).
2. Stage-1 measures for at most 12 candidates.
3. Tier-1 / tier-2 decision.
4. Stage-2 raster only for at most 3 finalists on a tie.
5. Final verification of every returned alternative inside `selectAlternatives`.

The full raster is never run per candidate.

**Quality and budget trade-off** (A′, 22 pools):

| Candidates | Finalists 1 / 3 / 5 | Outcomes | Reorders / improved / regressed | Stage-2 count (1 / 3 / 5) |
|---|---|---|---|---|
| 6 | identical | tie 19, reordered 2, a_retained 1 | 2 / 1 / 0 | 0 / 8 / 36 |
| 12 (default) | identical | tie 18, alternatives 1, reordered 2, a_retained 1 | 2 / 1 / 1 | 0 / 11 / 15 |
| 16 | identical to 12 | tie 18, alternatives 1, reordered 2, a_retained 1 | 2 / 1 / 1 | 0 / 9 / 17 |

**Reading.**
- More stage-2 finalists add work but **no** outcome change, which repeats the S4.3 finding.
- The candidate budget matters: 6 → 12 adds one conflict detection and one oracle regression; 12 → 16 adds nothing.
- Stage 2 is therefore evidence-neutral on this set; finalists = 1 would be a valid cost reduction pending wider evaluation.

**Cache keys** cover geometry, openings and envelope, dimensions, graph, knowledge versions, constraints and mode, profile, focals, pairs, tag availability and budget (§2). The review's three stale-cache defects were fixed and regression-tested:
- deadline-truncated results were served to later calls;
- band-exclusion fields were missing from the key;
- the verifier room, products and graph were missing from the key.

**No editor path is touched.**

## 9. Catalogue appearance metadata — enrichment plan (plan only)

**Current state** (evidence: `packages/catalog-manifest/data/seed-v2-metadata.json`, `apps/api/prisma/schema.prisma`).
- `materials`, `colours` and `styleTags` are populated in **0 of 267** seed records (212 ABO, 28 renoda-sam3d, 27 renoda-fixture; 534 images; a primary GLB for each; 65 categories).
- The older hand-written `seed/catalog.json` (45 products) has the fields filled in free-text Turkish.
- The object importer and the surface importer use different closed vocabularies, so three incompatible vocabularies exist and none covers the ABO furniture.

**ABO importer.** `tools/catalog-cv2/extract-abo-listing-facts.py` reads color, color_code, material, fabric_type, finish_type, pattern, style and item_shape; it excludes item_keywords and bullets. Its output is private, and it feeds only family variant labels and facet tokens, not the `Product` arrays. No local copy of the facts exists, so the number of the 267 with usable source data is **unknown** and needs an offline run on the owner's archive.

**Existing API and engine.**
- The vendor DTO already accepts the three arrays (max 12, no vocabulary check). There is no provenance and no admin curation endpoint.
- `appearance.ts` treats tags as claims and reports unavailability. It has no synonym layer, and the measured-colour observation type is unused.

**Sources by trust tier.**

| Tier | Source | Notes |
|---|---|---|
| T1 | vendor | claim until reviewed |
| T2 | ABO listing fields | CC BY 4.0 per the importer; confirm the listings terms. Dictionary-mapped, never raw text |
| T3 | offline, deterministic GLB base-colour clustering | colour only, with coverage; refused when coverage is low; risks from baked lighting and brand-texture removal |
| T4 | manual curation | required for style |
| T5 | image-model inference | optional and future; needs owner approval and a spend cap; suggestion queue only, never auto-accepted. **$0 in this plan** |

**Provenance schema** (proposal, no migration). One `AppearanceClaim` per `(productId, field, value)` with:
- a canonical vocabulary id and `vocabVersion`;
- `source`, `method` and `methodVersion`, and `evidenceRef`;
- ordinal `confidence` (high/medium/low);
- colour `coverage`;
- `status` (proposed/accepted/rejected/superseded), `reviewedBy` and `reviewedAt`.

The published arrays are the projection of accepted claims, so engine reads do not change. The three existing vocabularies are reconciled through a reviewed mapping table.

**Validation.**
- Automated: vocabulary membership, cardinality caps, cross-source conflict detection (no automatic winner), family-axis consistency, idempotence.
- Sampling review: ≥20% or ≥30 per batch. Proposed error ceilings: colour 5%, material 10%, style 15%, with the 95% upper bound reported. Inter-reviewer kappa ≥0.6.

**Incremental rollout.**
1. Pilot about 30 records (T2 + T3 + manual comparison).
2. About 100 priority records: sofas, armchairs, rugs, tables, storage, TV units.
3. The rest of the seed.
4. The live import, only after step 2 meets the thresholds, through the usual deploy gates.
5. Vendor pick-lists.

**Missing data.**
- Unknown stays unknown: an empty array means no accepted claim. There are no category defaults.
- A pair is judged only when both items have accepted values in the same vocabulary version.
- Unavailable fields carry no weight, and explanations say "not assessed".

**Compatibility evaluation.**
- No compatibility claim without a blinded pairwise human study: about 40 controlled render pairs, at least 8 raters, duplicated and attention-check pairs.
- Metrics: engine-vs-majority agreement with bootstrap CI, strong-majority subset, Fleiss/Krippendorff reliability, intra-rater consistency.
- Baselines: random, no-appearance arm, hue heuristic.
- Unavailable pairs are never counted correct.

**Owner decisions.**
1. Approve the pilot runs (offline).
2. Name the vocabulary owner and reviewers.
3. Choose the schema direction.
4. Decide on image-model inference (default no).
5. Approve rater recruitment and compensation.
6. Confirm the priority categories.

Full plan: `/tmp/renoda-s4-4/artifact/final/enrichment-plan.md`.

## 10. Regression results

All runs had `ANTHROPIC_API_KEY` blank. Logs are in `/tmp/renoda-s4-4/`. `git diff 204eec499 HEAD` touches no `apps/` file and no frozen path.

| Suite | Result | Log |
|---|---|---|
| Engine: `visual-composition` (v1, v2, S4.3 and S4.4 benchmark freezes, mappings, A′ freeze, final A/B and Phase C), `design-knowledge` (incl. V1 legacy fingerprints), `functional-zoning`, `graph`, `preferences`, `alternatives`, `designStandards`, `walkway` | 41 files, **1005/1005** | `final-engine.log` |
| `itemDims.guard` | 1 failed / 1 passed. **Pre-existing:** every hit is in `apps/api` (`src/ai/chat/design-tools.ts` and `src/admin/**`). No `apps/` file changed since S4.3. No hit from scene-engine. | `final-guard.log` |
| Scene-engine and API `tsc --noEmit` | clean / clean | `final-engine-tsc.log`, `final-api-tsc.log` |
| API `src/ai/propose`, `src/ai/layout`, `src/ai/capture` | 62 files, **1352/1352**. The solver-runner timing flake did not occur in this run. | `final-api.log` |
| Bench `renoda-bench` | 26 files, **740/740** | `final-bench.log` |
| `presentation-checklist` | 64 passed, 2 expected failures. **2 pre-existing failures**, scenario 9: "sofa has 1.5 m of room in front" and "the sofa moved". Same as S4.1–S4.3. | `final-checklist.log` |
| Frozen inputs | `docs/evals/**`, `docs/evals-plans/**`, S3.x frozen cases, and the S4.1/S4.2/S4.3 corpora, oracles and pins have no diff since `204eec499`. The S4.3 and S4.4 freeze tests and all mapping and A′ pins pass. | — |

Placement and application behaviour are unchanged: no `apps/` diff, and no engine-core file is modified. The new modules are additive and called by nothing outside the tests.

## 11. Limitations (carried forward plus new)

**New in S4.4.**
1. Held-out quality gain is net zero on A′ (1 improved, 1 regressed of 10 headroom pools) and zero by design on baseline-preserving pools.
2. The personalization effect is weak (1/20 change-to-set), because tier 2 only breaks tier-1 ties. Activity priorities and openness rarely decide.
3. The Phase C oracle gate failed (46 / 8 presented). It is classified as oracle semantics, not demonstrated unsafety, but it is not independently re-adjudicated by a human.
4. Absolute circulation rejects the user's unchanged layout in 73/88 fixtures; circulation calibration against human judgement is needed.
5. The verifier's scene hash is 64-bit non-cryptographic. The scene revision is a caller-supplied opaque string. Constraint authorship is not provable offline (`source` is declared).
6. Protected-object exemption in protected regions is a product decision awaiting the owner.
7. `carried` relations must be declared by a trusted server source; the engine has no support/rests-on semantics for floor items.
8. All tolerances (v2 measures, `POSE_TOLERANCE`, `ALTERNATIVE_THRESHOLDS`, `activityMin` 0.3, openness dead zone) are Renoda-provisional and uncalibrated.
9. Missing tests and gaps:
   - no end-to-end test of tier-1 status `none` (predicate-only test);
   - no positive `dominatedA` fixture in unit tests (observed 3/22 on A′);
   - no dedicated swapped-floor-violation fixture;
   - group-level profile overrides are not applied in comparison (room scope only).
10. Benchmark limits:
    - 12/22 pools have no acceptable candidate;
    - symmetry is exercised mainly by bedrooms, the wide-shallow room and the probes;
    - must-not-override controls are few (3);
    - the oracle's own circulation, floor and carried rules differ from engine semantics (§7.3).
11. Suggestion text does not surface missing evidence prominently. Turkish number formatting depends on ICU (text is not hashed).

**Carried forward.**
- `itemDims.guard` pre-existing failure in `apps/api/src/ai/chat/design-tools.ts` (documented lines).
- Two pre-existing `presentation-checklist` failures (scenario 9 "sofa has 1.5 m of room in front", "the sofa moved").
- The `PooledLayoutRunner` solver-runner timing flake.
- Visual-v1 and visual-v2 are offline-only and not wired into any API or editor path.
- Appearance metadata absent (0/267).
- The S4.1–S4.3 production NO-GO conditions remain.

## 12. Proposed S4.5 — independent design-quality evaluation and development-only integration scope

1. **Human design-quality evaluation (primary).**
   - A blinded pairwise study with designers or target users on the A′ pools and Phase C alternatives:
     - v2 picks vs A;
     - tie sets;
     - presented alternatives vs baseline.
   - Measure agreement with the oracle and with v2. Adjudicate the 46 verifier/oracle disagreements and the 19 baselines with disputed circulation.
   - Pre-register before viewing. No tuning on the held-out sets.
2. **Circulation calibration decision.** Choose between absolute and pre-existing-disclosed presentation, and endpoint semantics (door strip, window access), using the study above. Owner sign-off.
3. **Development-only integration scope (no production activation).**
   - A feature-flagged, dev-only API path that produces `MaterializedLayoutProposal` cards:
     - server-built constraints;
     - sha256 binding;
     - accept-time re-verification against the live design;
     - one revision with undo.
   - Exercised only on local or e2e data, with the frozen-schema change explicitly approved first.
4. **Personalization effect study.** Check whether tier-2-only influence is too weak for users. Any widening (for example, bounded tier-2 influence inside provisional conflicts) must be pre-registered and evaluated on fresh pools.
5. **Appearance pilot** (§9), if the owner approves; offline and with no paid calls.

**Out of scope:** production activation, paid calls, bulk enrichment.

## 13. Reproduction

Logs: `/tmp/renoda-s4-4/`. Artifacts: `/tmp/renoda-s4-4/artifact/final/`:
- `s44-final-A-ab-profiles-perf.json`
- `s44-final-Aprime-ab-profiles-perf.json`
- `s44-final-phaseC.json`
- `enrichment-plan.md`

Root-cause notes: `/tmp/renoda-s4-4/inv-46.md`.

```
cd packages/scene-engine
pnpm exec vitest run src/layout/visual-composition/benchmark-v2 src/layout/visual-composition/evaluation-v2/mappings*.test.ts src/layout/visual-composition/evaluation-v2/aprime-freeze.test.ts
pnpm exec vitest run src/layout/visual-composition/evaluation-v2/v2-ab.test.ts src/layout/visual-composition/evaluation-v2/v2-alternatives.test.ts --maxWorkers=1   # pool generation 2–8 min under load
```

## 14. Git checkpoint and working tree

- Last code and evaluation commit: `5513bcbb2`. This report is committed directly on top of it, as the next commit on `feat/ai-design-rules`; that commit is the S4.4 checkpoint.
- Nothing is pushed.
- Untracked and deliberately not committed: `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`.
- No other modified or untracked files.
