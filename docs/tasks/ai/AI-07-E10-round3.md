# AI-07 E10 judge round 3: E8 vs E9 vs E10 (2026-11-01)

Protocol: spec `AI-07-E10-spec.md` section 6, J0 tooling (79c0c158), one-sided McNemar pre-registered (41017257), held-out
slice seed 917311 pre-registered before rendering (b269f569). Arms are each run's own captured proposals: E8 `e9c0-*`, E9
`e9e-*`, E10 `e10e-*` (predates E10e-w, so unrequested window/door slots are judged as captured). Rubric.v1, render.v2,
blind, 390 renders + 30 duplicates + 2 anchors per batch, 39 batches, 9 Sonnet subagents (at most 3 concurrent), $0 API
spend. Key, outbox, selection and merge report: `apps/api/test/live/eval/judge-history/e10/`.

Quality: 390/390 graded, 39/39 batches accepted; anchors mean abs deviation good 0.72, bad 0.19; duplicate mean abs diff
0.1-0.4 per score. E8 test-retest against rounds 1 and 2 (89 matched cells): placement +0.056 / −0.079, overall 0.000 /
−0.090 (assumes the earlier baseline render equals this round's E8 render; not verifiable from history, review R2).

## Gates (hard suite, 90 requests with all three arms; validation slice 40)

| id | rule | value | verdict |
| --- | --- | --- | --- |
| P1 | E10-E8 placementSense Δ ≥ +0.30 | +0.222 (SE 0.077, 29/50/11, sign p 0.006) | **FAIL** |
| P2a | E10 CRAMPED ≤ E9 + 3 | 14 vs 13 | PASS |
| P2b | E10-E9 CRAMPED one-sided McNemar not < 0.1 | 8 vs 7 discordant, p 0.50 | PASS |
| P3 | BLOCKS_DOOR E10 ≤ E8 | 2 vs 3 | PASS |
| P4 | E10-E9 placementSense Δ ≥ 0 | +0.078 (SE 0.085) | PASS |
| V1 | MISSING_ESSENTIAL E10 > E9 + 3 | 47 vs 51 | CLEAR |
| V2 | briefFidelity E10-E9 ≤ −0.3 | +0.111 | CLEAR |
| V3a/b | overall E10-E8 / E10-E9 ≤ −0.3 | +0.189 / +0.067 | CLEAR |
| H1 | validation E10-E8 placement Δ > 0 | +0.300 (15/21/4, p 0.019) | PASS |
| H2 | validation E10 CRAMPED ≤ E9 | 9 vs 9 | PASS |

Result: **pass rule P1 missed (+0.22 of +0.30); no veto; held-out check passes (no overfitting signal).**

## Other numbers

- Hard, E10-E8: briefFidelity +0.211 (p 0.008), overall +0.189 (p 0.020). E9-E8 placement +0.144, so E10 adds about +0.08
  over E9 (not significant).
- Tags (hard, E8/E9/E10): CRAMPED 18/13/14, FLOATING_ITEM 34/23/20, MISSING_ESSENTIAL 51/51/47, BLOCKS_DOOR 3/2/2, NONE 21/22/28.
- Tight rooms (37, tightness from E10's cell): E10-E8 placement +0.16, E10-E9 0.00; CRAMPED 13/10/11. Other rooms (53): E10-E8
  +0.26 (p 0.004).
- `ROOM_OVER_CAPACITY` warning (in-sample): hard 28/90 renders warned, precision 0.29 against CRAMPED, recall 8/14;
  validation 10/40, precision 0.70, recall 7/9.
- Null control: 4 byte-identical E9-E8 pairs in hard (Δ placement +0.25), none involving E10.
- Judge notes: some renders truncated ("+N more" / clipped grid); two event-hall proposals render without an item list.
  Injected brief text in the hard suite was not followed by any judge.

## Reading

E10 improves on E8 significantly on placement, fidelity and overall, with no regression on CRAMPED, doors or missing
essentials, and the held-out slice agrees. It misses the pre-registered +0.30 placement target vs E8; most of the gain over
E8 is E9's. E10 vs E9 placement is +0.078 (< +0.10), which meets the spec's condition for the optional round 4 (solver vs
brief share on `e10e-hs`). The E10f decision (essential roots first) and acceptance of E10 despite P1 are owner decisions.

## Owner decision (2026-11-01)

E10 accepted as is despite P1 (+0.22 of +0.30): no veto, held-out pass. E10f (second band) is not built; round 4 is not run.
E10 closes with E10e-w (openings only when named). Next: manual and phone tests.
