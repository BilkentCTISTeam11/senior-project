# AI-07 E10 replay record

Running record of the $0 replays and paid runs of `AI-07-E10-spec.md`. Sections are added per part.

## CRAMPED proxy registration (E10a2, spec 4.3.6), 2026-10-31

Registered **before E10d is measured** (spec 4.3.6, risk 9). Source: `density-calibrate.ts --hard e9c0-hs --judge-history`
over the committed `apps/api/test/live/eval/judge-history/{e9,e9e}` (judge rounds 1 and 2, rubric.v1, render.v2), working tree
`feature/ai-assistant` `f8e49bcd` + E10a2, scene-engine dist sha256 `0cbe47eb17ba6dd8`, frozen brief index list sha256
`21c33eb100fc90cfa4f9d83a56c37543aa14dcbca920d4b42b73f413edc26f0c` (1412 files).

- Arms used (rebuildable from the current tree): round 1 baseline (captured E8), round 2 baseline (captured E8), round 2
  candidate (working tree + `--density`). Left out: round 1 candidate (E9d-era solver). 294 renders (98 per arm, duplicates
  excluded), 47 tagged CRAMPED.
- Fidelity: every rebuilt render (324 including the 30 in-round duplicates) is byte-equal to the text the judge saw (original
  inboxes in the orchestrator scratchpad, not committed).
- Test-retest of the tag: the 98 E8 scenes tagged in both rounds: CRAMPED 17 / 15, agreement 0.918, Cohen's kappa 0.701;
  in-round duplicates 23/30 agree.

| proxy (pooled 294 renders) | TP | FP | FN | TN | precision | recall | balanced accuracy |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **walkwayWidthM < 0.8 or useZoneIntrusions > 0** | 41 | 68 | 6 | 179 | 0.376 | 0.872 | **0.799** |
| useZoneIntrusions > 0 | 28 | 21 | 19 | 226 | 0.571 | 0.596 | 0.755 |
| useZoneIntrusions > 1 | 17 | 5 | 30 | 242 | 0.773 | 0.362 | 0.671 |
| walkwayWidthM < 0.8 | 26 | 57 | 21 | 190 | 0.313 | 0.553 | 0.661 |
| pre-solve estimate > 0.35 (best of family) | 25 | 32 | 22 | 215 | 0.439 | 0.532 | 0.701 |
| densityRatio > 0.3 (= cap − 0.35; best of family) | 23 | 31 | 24 | 216 | 0.426 | 0.489 | 0.682 |

Per arm group, the registered proxy: round 1 E8 BA 0.816, round 2 E8 0.804, round 2 E9 candidate 0.770.

**Registered proxy: `walkwayWidthM < 0.8 or useZoneIntrusions > 0`** (balanced accuracy 0.799 ≥ 0.6), the E10d default trigger of
spec 4.5.2 (walkway at `YIELD_OPTIONS.walkwayM` 0.8, or a use-zone intrusion). The Q11 `densityRatio` fallback is not needed.
Code: `REGISTERED_CRAMPED_PROXY` in `apps/api/test/live/eval/cramped-proxy.ts`; the replay reports it per split. Caveat: the
quality metric counts every use-zone intrusion pair, while the E10d trigger counts a yieldable item intruding into an
essential's zone, a subset; the proxy is a mechanism check (finding 14), acceptance stays with the judge.

Method notes (`AI-07-E10a2-review.md` finding 7):
- The pooled 294 renders count the 98 E8 scenes twice (tagged in both rounds, identical proxy values), so E8 scenes carry double
  weight. Per arm group the registered proxy scores 0.816 (round 1 E8), 0.804 (round 2 E8), 0.770 (round 2 E9). The scene-level
  figure over round 2 only (98 E8 + 98 E9 renders, each scene once): **balanced accuracy 0.787** (TP 25, FP 43, FN 5, TN 123;
  precision 0.368, recall 0.833). The registration does not depend on the double weight.
- Round 3's "CRAMPED vs the registered proxy" on `e9c0-hs` is in-sample for the E8 arm (the data the proxy was chosen on);
  report the agreement on the held-out `e9c0-v` slice separately.
- E10d's gate ("registered proxy −30%") measures the mechanism's own trigger; it is not quality evidence. Acceptance stays with
  the judge rounds (spec section 6).
- `crampedCrossTab` refuses to register (`proxy: null`) when any rebuilt render differs from the text the judge saw
  (`--judge-inbox`), and prints how many renders of a checked round had no inbox file, so a later re-run after a renderer or
  solver change cannot register silently. Re-run after the review fixes: 324/324 equal, 0 without an inbox file, same
  registration (0.799).

## E10d T calibration (spec 4.5.6), 2026-10-31

$0, working tree `9f50ed37` + E10d (uncommitted), solver from `src` (identical to the rebuilt dist), frozen brief index
`21c33eb1…f0c`. Arms per input in one process: E9 (no importance), E10b (importance, yield off: `maxYields: 0`), T = 2, T = 3.
`e9e-*` without density, `e9c0-*` with `--density`. Full numbers: `AI-07-E10d-validation.md`.

| gate (spec 4.5) | T = 2 e9e | T = 2 e9c0 | T = 3 e9e | T = 3 e9c0 |
| --- | --- | --- | --- | --- |
| hard CRAMPED proxy vs E9 arm (≤ −30%) | 29 → 28 (−3.4%) **miss** | 27 → 26 (−3.7%) **miss** | 29 → 21 (−27.6%) **miss** | 27 → 16 (−40.7%) met |
| solver ROOM_FULL, share of core inputs (≤ 3%) | 0.75% | 1.51% | **6.03%** | **7.04%** |
| eval essentials lost to yields per 100 inputs (≤ 1) | 0.40 | 0.00 | **2.42** | **1.81** |
| essentials lost vs E10b | 0 | 0 | 0 | 0 |

**Choice: T = 2** (pre-registered). T = 2 misses the proxy gate, but T = 3 does not meet every gate (ROOM_FULL share, eval
essentials lost to yields, and on `e9e-hs` the proxy too), so the spec's rule keeps T = 2. The miss is structural: the hard
suite's cramped rooms are crowded by essentials (pairs essential–essential; 290 of 540 placed hs FLOOR items are essential) and
only 14 placed hs items are p2 (4 of 29 flagged e9e-hs inputs have any T = 2 candidate besides a simulated headboard). For the
orchestrator: the proxy gate is not met; E10d stands as a safety valve, not as a CRAMPED fix.

## E10e-a capacity calibration (spec 4.6.5.1-2), 2026-11-01

$0, working tree `4f0e1b30` + E10e-a (uncommitted), scene-engine dist sha256 `fbfc1d508c68cb37` (unchanged solver), frozen brief
index `21c33eb1…f0c`. Full numbers: `AI-07-E10e-a-validation.md`. Spend: $0 (cumulative unchanged, $0.010).

- **Band rule** (edges 0-8, 8-12, 12-18, 18-26, 26+; 992 inputs of `e9e-*` + `e9c0-*` pooled): raw N 4 / 4 / 10 / 4 / 13, monotone
  4 / 4 / 7 / 7 / 13. Rooms per band 4 / 8 / 7 / 10 / 10. The monotone fit changes two bands → **single-parameter fallback
  triggered**.
- **Fallback scan** (emulated G1 arm, `N = floor(usable / a)`, a 1.5-6.0 by 0.25): `e9e-hs` proxy 29 → 29 for a ≤ 2.75 and
  29 → 28 (−3.4%) for a ≥ 3.0; `e9c0-hs` 27 → 26 / 25. **No a meets the −30% gate**; the choice rule selects none.
- Ceiling of G1 (N = 0): emulated 29 → 28 (`e9e-hs`); raw 29 → 20 (−31%) with 167 eval essentials removed. G2 (lower density cap)
  acts on 0 hard inputs at caps down to 0.15.
- `CAPACITY_RULE` stays **provisional** at a = 2.0 (largest scanned a with the guard in ≤ 10% of core cells: 7.5%), **not
  frozen**. Per spec 4.6.5.2 the orchestrator reports to the owner before E10e-b.

## E10e-c capacity re-fit (spec 4.6.4.1, R2-5), 2026-11-01 — FROZEN

$0, `feature/ai-assistant` `f43b0140` + E10e-c (uncommitted), frozen brief index `21c33eb1…f0c`, `capacity-calibrate.ts --warning`
over the pooled `e9e-*` + `e9c0-*` rows (992). Requested floor instances are emulated (`mustHave` ∪ eval essentials). The
judge set is 196 E8 renders (both rounds' captured baseline, duplicates excluded). Full table: `AI-07-E10e-c-validation.md`.

- **`CAPACITY_RULE = { kind: 'perItem', a: 2.5 }`.** This is the best judge balanced accuracy of the warning "requested > floor(usable / a)"
  among the `a` values that keep the warning in ≤ 15% of core inputs.
  - Judge: BA 0.715 (precision 0.362, recall 0.656). Proxy check: BA 0.564.
  - Warning share: core 9.3% (5 of 6 core rooms), hard 30.1% (10 rooms).
- **`TIGHT_FLOOR_M2 = 12`.** The tight rule fires in 37.9% of core inputs at a = 2.5, under the 40% cap, so the 8 m² fallback
  does not apply.
- One number for three uses (the guide, the warning, the tight trigger). It is frozen in `capacity.ts` before E10e-b and before
  the P2 prefix hash. The provisional a = 2.0 of E10e-a is superseded.
- Review F2 (2026-11-01):
  - a = 2.5 is selected by the 15% core cap. The BA differences among a = 2.25-3.0 are within noise (about 32 CRAMPED positives).
  - The 196 E8 renders count the 98 scenes of both judge rounds twice; cross-round repeats were not deduplicated by `cellKey`.
  - The fit inputs are the hard-suite inputs round 3 judges again. **Pre-registered:** round-3 warning precision is reported
    as in-sample, and separately for inputs outside the fit set where they exist.

## P2 CRAMPED noise margin M (spec 4.6.6, R2-3), recorded before P2, 2026-11-01

Registered proxy (`walkwayWidthM < 0.8 or useZoneIntrusions > 0`) on the **captured** result of each existing hard run:

| run | inputs | flagged | rate |
| --- | --- | --- | --- |
| e9b-hs | 96 | 42 | .4375 |
| e9d-hs | 98 | 31 | .3163 |
| e9e-hs | 97 | 29 | .2990 |
| e9c0-hs | 99 | 41 | .4141 |

- max − min = .1385.
- 2σ (2 × the sample sd of the four rates) = .1384.
- **M = .1385 (rate)**, the larger of the two. For P2, the CRAMPED no-regression guard reads: the proxy rate on `e10e-hs` ≤
  `e9e-hs` .2990 + .1385 = **.4375** (about 42 of 97 inputs). Core is reported.
- Caveat: the four runs span three solver states (E8, E9b/E9d, E9e), so M includes real solver differences, not only sampling
  noise. It is loose by construction.

## P2 (paid), 2026-11-01

Runs `e10e-ta`, `e10e-tb`, `e10e-v` and `e10e-hs`:
- HEAD `86716247`;
- fresh briefs (no reuse) on the new prompt;
- layout capture on;
- sequential shards;
- caps 0.35 / 0.40 / 0.35 / 0.30.

**Spend from `cells.jsonl`: $0.9973.**

| shard | spend |
| --- | --- |
| ta | $0.2151 |
| tb | $0.2874 |
| v | $0.2449 |
| hs | $0.2498 |

**Cumulative allowance spend: $0.010 + $0.997 = $1.007** of $50 (hard stop at $45).

Other facts:
- 533 brief-cache files were added; the frozen index is untouched.
- 0 excluded cells.
- No key appears in any log or output (grep-checked).

Gate report: `AI-07-E10e-P2.md`.
