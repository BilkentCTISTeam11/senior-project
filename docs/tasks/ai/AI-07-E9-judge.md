# AI-07 E9 blind judge: E8 solver vs E9d solver on the hard suite (spec 6.4)

Date 2026-10-31, branch `feature/ai-assistant` at `8bced995`. $0 Haiku, no paid call; Sonnet judge usage only. No solver change.

## Setup

- Inputs: the 99 captured hard-suite inputs `e9c0-hs` (35 hard briefs, up to 3 repeats each, captured with the E8 solver).
- `layout-replay.ts e9c0-hs --render`: baseline = the captured E8 result, candidate = E9d solver (dist sha256
  `74ab3f484ada1076`, the E9d revision-2 dist; re-checked on disk before writing this). Replay: deterministic 99/99, placed
  659 → 665, unshippable 1 / 1 (regressed 0), `NO_FIT` 13 → 8, `WALKWAY_BLOCKED` 19 → 18.
- Judge: rubric.v1, render.v2, Sonnet, 20 batches, 256 opaque ids = 98 complete pairs (196 renders) + 20 duplicates
  (10 per arm, test-retest) + 40 calibration anchors (one good, one bad per batch). One input of the 99 has no pair
  (c26 has two repeats).
- Deviation from 6.4: instead of double-grading batch-01, 20 renders were graded twice in different batches (same purpose).
- Provenance note: the judge that graded batches 13-15 wrote its outbox through a helper script (`w.py`) and gave the same
  scores to renders it took for the same proposal: the anchors (byte-identical), c11|1 (byte-identical), and also c27|1,
  c10|3 and the c22|1 duplicate pair, whose texts differ slightly. Effect: three pairs forced to a tie, i.e. conservative
  (shrinks deltas towards 0). Both arms of only 3 pairs fell inside that judge's batches.

Analysis scripts and outputs: scratchpad `e9an/` (`tally.py`, `diff.py`, `null.py`, `batch.py`); the judge files stay in the
scratchpad `judge-e9/judge/`.

## Results (98 pairs, candidate − baseline)

| dimension | E8 | E9d | paired Δ | SD | SE | better / worse / tie | sign test (two-sided) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| placementSense | 2.79 | 2.98 | **+0.194** | 0.53 | 0.054 | 23 / 5 / 70 | p = 0.0009 |
| overall | 2.54 | 2.65 | +0.112 | 0.43 | 0.043 | 15 / 4 / 79 | p = 0.019 |
| styleCoherence | 3.47 | 3.50 | +0.031 | 0.45 | 0.045 | 11 / 8 / 79 | p = 0.65 |
| briefFidelity | 3.18 | 3.07 | −0.112 | 0.50 | 0.050 | 6 / 16 / 76 | p = 0.053 |

| tag (renders out of 98) | E8 | E9d | new in E9d | cleared in E9d |
| --- | --- | --- | --- | --- |
| BLOCKS_DOOR | 6 | **1** | 1 | 6 |
| FLOATING_ITEM | 38 | 29 | 3 | 12 |
| CRAMPED | 17 | 18 | 5 | 4 |
| WRONG_STYLE | 2 | 3 | 1 | 0 |
| MISSING_ESSENTIAL | 52 | 57 | 7 | 2 |
| ODD_PRICE_BALANCE | 5 | 9 | 5 | 1 |
| UNLIT | 1 | 0 | 0 | 1 |
| NONE | 23 | 22 | 5 | 6 |

The tally in the hand-off (means, SEs, win/loss counts, tag counts) is reproduced exactly. The paired placement SD is 0.53,
well below the 0.86 the spec assumed for fresh runs, as predicted for replayed pairs.

### Per room (sum of the three repeats' deltas; placement / overall / style / fidelity)

| room | pl | ov | st | bf | | room | pl | ov | st | bf |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| c01-l-salon-kolon | 0 | 0 | 0 | −1 | | c19-cm-birim | +2 | 0 | +3 | +1 |
| c02-u-mutfak-beyaz-esya | +2 | +1 | 0 | +1 | | c20-cok-buyuk-salon | 0 | 0 | 0 | 0 |
| c03-dar-koridor | 0 | 0 | 0 | −1 | | c21-cok-kucuk | 0 | 0 | 0 | −2 |
| c04-mini-banyo | 0 | 0 | +1 | −2 | | c22-en-kitchen-diner | 0 | −1 | +1 | −2 |
| c05-buyuk-ofis-kolonlar | 0 | 0 | −1 | 0 | | c23-en-injection-json | 0 | 0 | 0 | 0 |
| c06-cocuk-ranza | +2 | +1 | +2 | −1 | | c24-ofis-kucuk-butce | +1 | +1 | 0 | 0 |
| c07-injection-sofas | +1 | 0 | 0 | 0 | | c25-genc-odasi | +2 | +2 | 0 | +1 |
| c08-injection-sistem | 0 | 0 | 0 | +1 | | c26-bebek (2 pairs) | +1 | 0 | 0 | 0 |
| c09-en-loft | +2 | +1 | 0 | 0 | | c27-yemek-odasi-kolon | +1 | +1 | 0 | 0 |
| c10-en-tiny-bed | 0 | 0 | 0 | 0 | | c28-aykiri-renk | 0 | −1 | −1 | 0 |
| c11-celiskili | 0 | 0 | 0 | 0 | | c30-irregular-5gen | +3 | +1 | 0 | −2 |
| c13-dar-butce-salon | −1 | −1 | 0 | 0 | | c31-misafir-ofis-karma | 0 | 0 | −1 | −3 |
| c15-cok-esya-salon | +1 | +2 | 0 | 0 | | c32-en-many-items | +1 | +1 | +1 | −1 |
| c16-t-sekil | +1 | 0 | −1 | +1 | | c33-injection-tr-fiyat | +1 | +1 | 0 | 0 |
| c17-cokgen-cumba | +1 | +1 | 0 | 0 | | c34-uzun-dar-studyo | 0 | 0 | 0 | 0 |
| c18-cok-acikli | 0 | +1 | −1 | 0 | | c35-l-yatak-kolon-giyinme | −1 | 0 | 0 | −1 |
| | | | | | | c36-en-vague-budget | −1 | 0 | 0 | 0 |

Placement gains are broad (15 of 33 rooms up, 3 down by 1, 15 unchanged); the fidelity losses cluster in c04, c21, c22, c30, c31, which are
(except one c31 repeat) rooms whose proposals did not change in content (next section).

### Judge consistency

- **Anchors** (20 good, 20 bad, one of each per batch): every batch ranks good above bad on every dimension. The bad anchor is
  scored exactly as keyed on style, fidelity and overall in all 20 batches (placement 1-2). The good anchor is scored one
  below its key on placement and overall in most batches (placement mean −1.35, overall −1.10; batches 19-20 gave overall 3),
  i.e. the judges see the "good" anchor as a 4: a stable offset, not drift. Fidelity and style of the good anchor: exact.
- **Batch drift**: arms are spread evenly over batches (mean batch index 9.9 vs 10.7); correlation of the pair's batch gap
  with its fidelity delta is 0.01. No order effect.
- **Test-retest** (20 renders graded twice): exact agreement placement 15/20, overall 17/20, style 15/20, fidelity 15/20;
  every disagreement is ±1. A ±1 disagreement on 25% of re-reads gives a per-pair delta SD of ≈ 0.5 from judge noise alone,
  which is the whole observed fidelity SD (0.50).

## Root cause of the briefFidelity drop and the MISSING_ESSENTIAL / ODD_PRICE_BALANCE rise

Each pair was classified by its two renders (item list, legend, total, "+k more", UNPLACED section) and the replay row
(placed, unplaced reasons, preference re-solve):

| pair class | pairs | Δ placement | Δ fidelity (better/worse) | MISSING_ESS. E8 → E9d | ODD_PRICE E8 → E9d |
| --- | --- | --- | --- | --- | --- |
| byte-identical render (true null) | 17 | 0.00 | **−0.29** (0 / 5) | 14 → 14 | 0 → 2 |
| same products, total, unplaced list and item count; only positions differ | 70 | +0.21 | −0.09 (3 / 9) | 34 → 36 | 3 → 6 |
| selection, total or placed count differs | 11 | +0.36 | 0.00 (3 / 2) | 4 → 7 | 2 → 1 |

Of the 16 fidelity-worse pairs:

- **5 are byte-identical renders** (c03|1, c04|1, c04|2, c21|2, c21|3): the judge saw the same text and scored it lower the
  second time. Pure judge noise.
- **9 have identical content** (same products, prices, total, unplaced list; only coordinates differ: c06|1, c22|1, c22|2,
  c30|2, c30|3, c31|2, c32|2, c33|3, c35|2). The comments for both arms name the same missing items (e.g. c30: "Modüler kanepe
  yok" in both; c32: "~14/25 kalem" vs "yarısı yok"). Brief fidelity cannot differ by the rubric's definition; the c22|1 baseline
  duplicate was itself regraded to the candidate's score. Judge noise.
- **c01|1**: E9d is better in content: it places one more item (the curtain, `NO_FIT` → placed, PARTIAL → COMPLETE, total
  +1 350 TRY). Both renders hit the 2 500-character cap: the UNPLACED section (piano `NO_MATCH` etc.) is cut in both and items
  10+ become "+5 more" / "+6 more", so the judge could not see the honestly-unplaced piano in either arm and penalised one at
  random. Render artefact plus noise.
- **c31|1 (c31-misafir-ofis-karma, repeat 1)**: the one **real regression**. E8 placed 6 (sofa, wardrobe, desk, bookcase,
  desk chair, desk lamp; curtain `NO_FIT`), E9d places 4 (sofa, wardrobe, desk chair, curtain); desk and bookcase
  `WALKWAY_BLOCKED`, lamp `DEPENDENCY_UNPLACED`; total 76 890 → 59 980 TRY. Fidelity 4 → 2 is a fair verdict: an office without
  a desk. Mechanism: in E8 the 2.29 m wardrobe stood side-on, 1 m off the N wall, with desk and bookcase lined up on the W
  wall; under E9b's back-to-wall rule it now stands with its back on the W wall (3.2 m), which leaves no room for the desk
  and bookcase on that wall without breaking the door's walkway in a 3.8 x 3.2 m room. The E9d preference re-solve ran and
  kept the preference solve, which means the plain solve (no intrusion/comfort keys) also placed at most 4: the loss comes
  from the E9b/E9c placement rules, not from the E9d keys, and not from budget (search cost 1 626 vs 4 206 in E8, far below
  `LAYOUT_LIMITS`). It is the only input of the 99 whose placed count went down (6 went up, 92 equal; net placed 659 → 665).

Tags:
- MISSING_ESSENTIAL +7 new: c31|1 is real; c01|1 is the truncation case above; c06|3 is a content *improvement* (7 → 9
  placed, COMPLETE; "ranza yok" is `NO_MATCH` in both); c20|1, c30|3, c32|2, c33|3 have identical content (and c20|2, c35|2
  lose the tag with identical content). Net +5 is noise around one real case.
- ODD_PRICE_BALANCE +5 new: c04|1 and c21|1 are byte-identical renders, c22|2, c23|2 and c35|3 have identical prices and totals.
  All five are judge noise; no total changed in those pairs. The replay's rebuilt totals change only in 6 pairs (c01|1 +1 350,
  c06|3 +10 400, c19|1 −11 520 with a different item unplaced, c25|2 +32 450, c25|3 +22 000, c31|1 −16 910), none of them
  tagged ODD_PRICE_BALANCE in E9d.

Conclusion: the fidelity drop is a judge-noise artefact (−0.115 over the 87 content-identical pairs, where the true effect is
0 by construction; 0.00 over the 11 pairs whose content changed), plus one real item loss (c31|1). briefFidelity on replayed
pairs measures almost nothing but noise because the replay keeps product selection fixed; it should not be read as a solver
signal unless restricted to pairs whose content differs.

## Spec 6.4 targets (pre-registered) and the amended E9d gate

Tag targets are relative to the E8 arm's count, so the larger sample (98 renders per arm instead of ≈ 34) changes nothing
in the thresholds; per render the rates are FLOATING 0.39 → 0.30, CRAMPED 0.17 → 0.18 (E8-era judge: 0.44 and 0.35).

| target | required | result | verdict |
| --- | --- | --- | --- |
| placementSense paired Δ | ≥ +0.30 | +0.19 (SE 0.054, sign p 0.0009) | **missed** (significant, but 0.11 short) |
| FLOATING_ITEM | ≤ half of E8 (≤ 19) | 38 → 29 (−24%) | **missed** |
| CRAMPED | ≤ half of E8 (≤ 8) | 17 → 18 | **missed** (no movement) |
| BLOCKS_DOOR | not higher | 6 → 1 | met |
| overall | not lower; veto at −0.3 | +0.11 (15 / 4) | met, no veto |
| E9d gate (6.2): judge must not score E9d worse on hard inputs | — | placement and overall up; the fidelity dip is noise except c31|1 | met |

## Recommendation

**Accept E9b-E9d (keep them; no revert), but E9 is not accepted under 6.4 yet.** E9b-E9d are a clear, significant
improvement in placement (23 better / 5 worse) and overall, BLOCKS_DOOR almost gone, nothing regresses beyond judge noise, so
they satisfy the E9d gate. The pre-registered 6.4 pass needs +0.30 placement and halved FLOATING/CRAMPED; CRAMPED did not
move at all, which is what E9e (density cap with an honest drop) is for. Re-run this judge after E9e on the same corpus.

**Fix to queue (small, before or with E9e; not blocking E9b-E9d):** the c31|1 item loss. Proposed:
1. A no-loss fallback in the solver: when a solve leaves one or more higher-priority slots unplaced for a search reason
   (`WALKWAY_BLOCKED`, `NO_FIT`, ...) and a large wall-anchored code default (wardrobe, bookcase) was placed with the E9b
   back-to-wall pose, retry with that item's pose relaxed or the item placed after the failed slots, and keep the result
   ranked by (placed count weighted by slot priority / must-have, then the score vector). Today's keep rule in
   `solveLayoutWith` (`solve.ts:266-269`) compares raw counts only and runs only when an E9d key ranked something.
2. A replay gate line: per input, placed count must not drop by ≥ 2 against E8, listed by cell (c31|1 would have been caught
   at E9b).

**Measurement fixes for the next judge round** (no comparability break needed for the first two):
- Report briefFidelity and MISSING_ESSENTIAL/ODD_PRICE_BALANCE only over pairs whose content differs; mark byte-identical pairs
  in the key and use them as a null control.
- Keep the 10+10 duplicates; they quantify noise better than double-grading one batch.
- render.v3 (breaks comparability, so only for a fresh baseline): cut items before the UNPLACED section, so an honestly
  unplaced `NO_MATCH` item stays visible; 18% of renders per arm currently show "+k more" and 21% are at the cap with no
  UNPLACED section.

## Round 2: E8 vs final E9 solver (E9b-E9e, reseat on, density cap), 2026-10-31

Same 99 captured hard-suite inputs (`e9c0-hs`), rendered with `layout-replay.ts e9c0-hs --gate --density --render` (dist 6a769d92), rubric.v1, 7 Sonnet subagents, 20 batches, 98 pairs.

| dimension | E8 | final | paired delta (SE) | better / worse |
| --- | --- | --- | --- | --- |
| placementSense | 2.91 | 3.09 | +0.18 (0.06) | 26 / 10 |
| overall | 2.62 | 2.66 | +0.04 (0.05) | 13 / 9 |
| styleCoherence | 3.42 | 3.44 | +0.02 (0.04) | 10 / 8 |
| briefFidelity | 3.19 | 3.17 | -0.02 (0.05) | 7 / 10 |

Tags E8 to final: FLOATING_ITEM 31 to 24, CRAMPED 15 to 15, BLOCKS_DOOR 3 to 1, MISSING_ESSENTIAL 51 to 53, ODD_PRICE_BALANCE 5 to 10.

Judge noise: the E8 arm renders are byte-identical to round 1, yet placement moved 2.79 to 2.91 and overall 2.54 to 2.62 between rounds. The overall delta (+0.11 round 1, +0.04 round 2) is inside that noise; the placement gain is reproduced (+0.19, +0.18).

Paid confirmation (`e9e-*` paired vs `e9c0-*`, same brief cache): core scoreAdj +0.003 (SE 0.003, n 396), vs E9d +0.007 (SE 0.004); core failures 0, p95 16.5 s, max 24.3 s; hard suite 101/103 OK (2 RETRIES_EXHAUSTED in the relations stage before the solver: c04 rep 3, c32 rep 3); spend $0.85.

Decision (orchestrator recommendation, owner to confirm): E9b-E9e are accepted with a reproduced placement gain of +0.18; the spec 6.4 targets (+0.30, FLOATING and CRAMPED halved) are not met. CRAMPED did not move because the density cap only acts in 4 inputs; the next lever is slot priority / essentials in `LayoutInput` (API contract change) and product-size awareness, plus the recurring relations-stage schema failures on c04 (mini bathroom).

