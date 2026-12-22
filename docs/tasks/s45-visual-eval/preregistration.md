# S4.5 Phase D: human visual evaluation, pre-registration

Status: PREPARED, NOT COMPLETED. Written 2026-12-06 before any scene was rendered and before any pair list existed.
No human ratings exist. No rater has been recruited. Nothing in this study validates the layout engine
professionally; it only prepares a protocol and materials that a human study could use.

## 1. Purpose

Collect blind human judgements of room layouts so that, later, they can be compared with what the S4.4 engine
and oracle measured. The study asks people what they perceive. It does not tell them which layout is "right".

## 2. Sources (frozen, read only)

- Pools: `packages/scene-engine/src/layout/visual-composition/evaluation-v2/pools.testkit.ts` (arm A, baseline kept as a candidate)
  and `pools-prime.testkit.ts` (arm A', no baseline preserved). 22 pools, same seeds as S4.4.
- `.../alternatives/adjudication/s44-original/s44-final-Aprime-ab-profiles-perf.json` (A' v2-vs-selector rows, profile rows).
- `.../alternatives/adjudication/s44-original/s44-final-phaseC.json` (Phase C per-fixture presented alternatives, status).
- `.../alternatives/adjudication/fixtures.json` (198 circulation/other disputes, engine verdict vs oracle label) and, for
  coverage labelling only, `adjudication-results.json` (`cases[].label`).
- Files are pinned by `s44-original/SHA256SUMS`; the selection script verifies them before it does anything.

## 3. Determinism

- Seed `4545`. Every random choice is `rank = sha256("4545|<purpose>|<key>")`, hex string, ascending lexicographic order.
  Purposes: the stratum name for sampling, `side` for left/right, `order` for presentation order, `id` for the opaque pair id,
  `repeat` for the repeated pairs. No PRNG state, so adding or removing a candidate cannot reshuffle the others.
- The selector is `docs/tasks/s45-visual-eval/tools/select-pairs.mts`, run with `tsx` from `packages/scene-engine`.
- Pairs are never chosen, skipped or replaced because of how a layout looks or which algorithm "wins". The only quality-derived
  inputs are the frozen data fields named below, used for coverage strata.

## 4. Reproduction gate (runs before any pair is built)

The script regenerates the pools by running the frozen testkits (the engine is deterministic; candidate ids are content hashes of scenes) and
STOPS with no output files if any of these fail:

1. `shasum -c SHA256SUMS` of `s44-original` holds.
2. For all 22 A' rows: regenerated `selection.winner.id == armAId`, `compareCandidatesV2(neutral).selectedId == selectedId`,
   `band.length == bandSize`, outcome and reason equal.
3. For all 176 profile rows: regenerated `selectedId` and `neutralId` equal the frozen values.
4. Phase C recomputation over the 88 fixtures: presented ids equal the frozen `per[].ids` and status equal `per[].status`;
   the oracle better/tie/worse totals equal 8/32/3.
5. Every candidate id referenced by a selected pair exists in the regenerated pool for the pair's generation arm.

## 5. Strata, rules and quotas (quota total 32 pairs/layouts plus 2 repeats = 34 items; the shortfall rule applies)

Unit of a pair: one room pool, two layouts of identical inventory, shown on the same camera. Terms: `band` is the
`band` array of the neutral `compareCandidatesV2` result (gate-passing near-tie candidates); `armA` is `armAId`;
`nearDuplicate` is the frozen `oracle.testkit.nearDuplicate` (every item within 0.30 m and 15 degrees).
Generation arm: strata a, c, d, e use A'; strata b, f, g, h use A (as Phase C did).

| Stratum | Quota | Rule |
|---|---|---|
| a1 selector vs v2 | 2 (all) | A' pools where `selectedId != armAId`: armA pick vs v2 pick. Forced, includes near-duplicates. |
| a2 selector vs tie-band member | 4 | A' pools with outcome `tie` (v2 tied). Pools ranked by hash `a2|<pool>`. Pair = armA pick vs partner. Partner = first by hash `a2p|<pool>|<id>` among `band` members `!= armA` that are gate-passing and not near-duplicates of armA. Pool skipped if none. |
| b current vs verified alternative | 9 (3 better, 3 tie, 3 worse) | Presented alternatives of Phase C recomputation, deduplicated by (pool, baseline id, alternative id) across fixtures (`#free`, `#scoped`, `#single` share scenes). Label = frozen oracle `preference(alternative, baseline)`: `a` better, `tie`, `b` worse. 3 per label by hash `b|<pool>|<id>`. Shortfall: fill from remaining presented alternatives by hash regardless of label. Labels only ensure coverage and stay hidden. Pair = baseline vs alternative. |
| c personalization changed the pick | 2 (all) | Profile rows with `changedFromNeutral == true` (frozen: both `tv-compact`). Pair = neutral pick vs profile pick. `changedFromA` is NOT used (that is arm drift). Forced. Profile description shown. |
| d personalization did not change the pick | 3 | Profile rows with profile in {conversation-open, tv-compact, work-asymmetric, guest-symmetric-oak, conflict-explicit-conversation-inferred-tv} and `changedFromNeutral == false`. Excluded: `unspecified`, `style-oak-tags`, `style-oak-no-tags` (no positional effect or no catalogue tags; box geometry cannot show wood). One row per pool, ranked by hash `d|<pool>|<profile>`. Pair = profile pick vs hash-chosen partner from `band` `!= selectedId`, gate-passing, not near-duplicate of the pick. Profile description shown. |
| e asymmetric vs symmetric | 3 (fewer if not available) | A' pools; candidates = `band` members. For each, measures `vc2:balance.pair` from `assessV2Stage1` (neutral, no symmetric intent); value = max over its pair measures; the set of `scopeKey`s must be non-empty and equal between the two layouts. Pair = one layout whose value is `<=` its measure `tolerance` (0.02, treated as symmetric) vs one whose value is `>= 0.10` (treated as asymmetric); both must not be near-duplicates. One pair per pool, hash `e|<pool>|<id1>|<id2>`. Pairs exist only where a pair is implied (bedside role pattern or declared), so the stratum may be small. |
| f functional vs visual trade-off | 3 | Phase C fixtures (A pools) where the baseline fails oracle `circulation` or `functionalFloor`. Candidate = oracle-eligible (all ten checks) layout that the oracle composition ranks WORSE than the baseline (`preference(candidate, baseline) == 'b'`): functionally better, visually worse by measured data. Not near-duplicate of the baseline. One per pool, hash `f|<pool>|<id>`. Pair = baseline vs candidate. |
| g disputed circulation | 4 | `fixtures.json` cases with `origin == 'pair'` where engine circulation (`pass`/`fail`) disagrees with oracle `labels.circulation`, candidate present in the arm-A pool. Quota 2 with adjudication label `oracle-correct`, 2 with `engine-correct` (shortfall: other disagreeing cases by hash). One per pool, hash `g|<id>`. Pair = disputed candidate vs the pool baseline. Adjudication labels are for coverage and stay hidden. |
| h no satisfactory alternative | 2 | Phase C fixtures with frozen status `no_satisfactory_alternative`, deduplicated by pool, hash `h|<pool>`. Single layout (the current layout), rated on acceptability only. |

Cross-stratum rules, applied in this order: a1, c (forced) then g, f, e, b, a2, d, h.
- A pair already chosen (same pool, same unordered pair of ids) is skipped, next in hash order is used.
- At most 3 items per pool overall (forced strata exempt but counted).
- Shortfall: a stratum that cannot fill its quota keeps what exists and is reported empty or short. Quotas are not moved to other strata.

Repeats: 2 repeated pairs, chosen by hash `repeat|<pair key>` among selected two-layout pairs of strata a2, b, d, e, f, g.
Each is shown a second time with sides mirrored and a new opaque id. They are a rater-consistency check and are not announced.

## 6. Blinding and the answer key

- `pairs.json` stores only: opaque id, presentation order, room id, generation arm, `left` and `right` candidate ids, and the
  profile description when one is shown. No stratum, no role, no algorithm name, no side flag, no sort key.
- Left/right is assigned by parity of the first hex digit of `sha256("4545|side|<pair key>")`; the raw flag is not stored in `pairs.json`.
- Pair ids are opaque (`p-` plus six hex digits of `sha256("4545|id|<pair key>")`). Order is the ascending hash `order|<pair key>`.
- `answer-key.json` holds stratum, role of each side (for example `selector-A` and `v2`), coverage labels, near-duplicate flags,
  repeat links and the frozen-data source row. The review page must never load or import it.
- The review page (step 2) gets a stripped manifest generated from `pairs.json`, not the key.
- Whether the key is committed to the repository is the orchestrator's decision; raters must not have repository access.

## 7. Display invariants (fixed now, before rendering)

For one pair: same room geometry, same inventory and item sizes, same lighting, same camera, same display size, same materials.
Only item poses differ. No colour depends on algorithm or side; box colour depends only on product category slug (one fixed palette).
- Perspective: field of view 50 degrees, target = room polygon centroid at y = 0.6 m; eye at y = 2.4 m on the ray from the centroid
  to the polygon vertex farthest from it (lowest index on ties), at 0.9 of the way to that vertex; near-camera walls are hidden.
- Top-down: orthographic, bounding box of the room polygon plus 5 percent margin, -z up, no perspective.
- Same camera for L and R and for the repeats. Same default lights for all pairs.
- Left/right panels are labelled only "Layout L" and "Layout R" (single layouts: "Layout").
- Item size, doors and windows are drawn from the frozen pool specs, with category-coloured boxes (no catalogue meshes).

## 8. Rating form (`rating-form.json`)

Per two-layout pair: functional usability, circulation, visual composition (each L / R / equal / neither),
preference fit (only when a profile description is shown; same options), overall choice (L / R / equally acceptable / neither acceptable),
confidence (low, medium, high) and an optional comment. Single layouts: acceptable / acceptable with issues / not acceptable
for usability, circulation and visual composition, an overall acceptability and the same confidence and comment. There is no
"right answer" framing; raters see no algorithm names, scores or strata.

## 9. Analysis plan (descriptive, written in advance)

1. Per stratum, the share of raters choosing each hidden role overall, with Wilson 95 percent intervals, reported by rater and pooled.
2. Rater consistency from the 2 repeats (same choice after mirroring).
3. Agreement between human overall choice and the frozen oracle preference, reported per stratum, never pooled across strata.
4. Strata a1 and c are tiny; they are reported as case lists, not percentages.
5. No hypothesis test, no claim of superiority, no "validated" wording. Any statement is limited to "in this sample of raters".

Minimum conditions before any result may be reported: at least 8 independent raters, none involved in building the engine, and the
rater background recorded self-reported only. Until then the study stays "prepared, not completed".

## 10. Amendments

Any change after this file is committed is added as a dated section below; the rules above are never edited in place.
Rules that cannot be executed (for example an empty stratum) are reported as such, not repaired by inventing a new rule.

## 11. Known limits

- Candidate pools are the frozen S4.4 benchmark rooms (box geometry, 22 pools), not real user rooms and not real catalogue meshes.
- Wood, colour and style cannot be judged; the style-only profiles are therefore excluded.
- Adjudication labels (stratum g) and oracle labels (stratum b) are the repository's own measurements, not professional judgements.
- The study is small by design and is not powered to detect small differences.

### Execution record (2026-12-06, written after the first run of the selector; no rule above was changed)

- Run on branch `feat/ai-design-rules` at HEAD `8a3eab254`. The reproduction gate passed (all five checks).
- Stratum f filled 1 of 3: the rule found 7 candidate pairs but they lie in one pool only (one per pool). The shortfall rule
  applies; the quota was not moved to another stratum. Stratum b took 9 plus 1 item that is a repeat. Other strata filled their quotas.
- Result: 30 distinct items plus 2 repeats = 32 items (25 two-layout, 5 with a profile description, 2 single layouts).
  Files: `pairs.json`, `answer-key.json`, `selection-log.json`, `rating-form.json`; generator `tools/select-pairs.mts`
  (run from `packages/scene-engine` with `tsx`; about 6 minutes).
- Editorial: only the wording of the stratum e sentence and this section heading were clarified before commit.
