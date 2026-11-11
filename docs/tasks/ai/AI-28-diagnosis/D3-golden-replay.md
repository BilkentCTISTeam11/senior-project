# AI-28 D3 — golden replay (measurement only)

HEAD d6dd9e52; three offline real-pipeline PLACE_ONLY runs, zero pins, FakeAi; all complete, zero unplaced. Source: `apps/api/test/placement-bench/fixtures/scenes.json` a-owner `expectedReference.poses`.
The result is **not a clean golden-satisfying replay**: the requested assumptions conflict with the fixture and the chosen rug relation. Interpret verdicts below accordingly.

## Relations and predicate checks
A5 aliases correspond to loveseat a1, coffee a2, wing a3, TV unit a4, TV a5, sofa a6, rug a7. Submitted each arm:
`a1 against wall2 facing a4; a2 centeredOn z-centre; a3 against wall1 facing a2; a4 against wall0; a5 onSurface a4; a6 against wall3 facing a2; a7 under [a6,a1,a3,a2]`.
All are valid RelationsOutput; translated relations in `arm0.json` and `arm1.json` preserve them; arm2 retarget changed TV to wall2 and removed loveseat wall constraint.
Engine `viewingOf` on original golden: sofa→TV gap 1.57 m, error 53.42°, **not viewing**; loveseat→TV 4.23 m, 0°, **outside viewing band**. Thus “main sofa faces TV” cannot honestly be asserted as satisfied. Sofa and wing face coffee at 0°; loveseat faces TV 0°; TV rests on unit. Wall poses and centre coffee are as above.
Engine `groupCohesion`: sofa-coffee gap 1.20 m fails; rug overlaps coffee but **0% sofa** and fails rug predicate. D2's front-leg proxies: original golden 0/2 for all three seats. Therefore `under` names desired targets but does not describe actual full group coverage. Coffee is in front direction of sofa but far outside 0.3–0.6 m; exact gap, coordinates, rotation, front-leg coverage and ordered U shape cannot be fully expressed by A5.

## Pose distance from original golden, metres / degrees
| Item | Arm0 HEAD | Arm1 ghost fix | Arm2 ghost + unlocked retarget |
|---|---:|---:|---:|
| sofa | 2.26 / 90° | 0.00 / 0° | 0.00 / 0° |
| loveseat | 0.80 / 0° | 0.00 / 0° | 2.47 / 180° |
| wing | 1.60 / 0° | 1.40 / 0° | 1.40 / 0° |
| coffee | 0.97 / 116° | 0.75 / 180° | 0.75 / 180° |
| rug | 0.38 / 180° | 0.90 / 0° | 0.42 / 90° |
| tvstand | 0.00 / 0° | 0.00 / 0° | 5.18 / 180° |
| tv | 0.00 / 0° | 0.00 / 0° | 5.18 / 180° |

## Intent measurements and feasibility

| Scene | TV gap m / angle | Coffee gaps m (loveseat, wing, sofa) | Rug legs | Path m | Cohesion |
|---|---|---|---|---|---|
| Golden | 1.57 / 53° | 1.34, 1.17, 1.20 | 0, 0, 0 / 2 each | 0.0 | 1/4 |
| Golden wing −0.7 m | 1.57 / 53° | 1.34, 0.47, 1.20 | 0, 2, 0 / 2 each | 0.7 | 1/4 |
| Arm0 | 4.10 / 16° | 0.74, 2.41, 0.59 | 0, 0, 0 / 2 each | 0.9 | 2/4 |
| Arm1 | 1.57 / 53° | 1.34, 1.98, 0.45 | 0, 0, 0 / 2 each | 0.9 | 2/4 |
| Arm2 | 1.57 / 53° | 0.09, 1.98, 0.45 | 1, 0, 0 / 2 each | 0.9 | 3/4 |
Seat-to-seat facing angles, all item poses, orthogonal rotations, coffee-centre offset, per-item movement, scores, validator issues and full solver input/result are in `out/diagnosis/d3/arm{0,1,2}.json`; path is a 0.1 m raster tier capped at 0.9 m, not continuous width.
Original golden: `validateScene` BLOCK `OPENING_FRAME_COLLISION`, WARNING `WALKWAY_CLEARANCE`; 0.6 m access fails. Wing −0.7 m: validation passes, measured path 0.7 m. All three outputs validate and have path 0.9 m.

## Score and verdict
`candidateScore` vectors were evaluated per item with each arm's kept effective relations, full-scene validation, sample index 0 and omitted optional soft intrusion/comfort (therefore zero); these are **diagnostic partial vectors**, not the historical search scores or a whole-layout score. They cannot establish an overall winner, especially arm2's changed relations. Full vectors are in JSON.
For the feasible wing-shifted reference, the wing vector begins `[0,2,0,0,0,0.0949,…]` versus output arm1 `[0,0,0,0,0,0.000068,…]`: the shifted wing violates the scripted against-wall relation. The original wing has window-front score 0.34 and is hard-invalid. Hence the present objective favors the output **for this component**; this is not a proven global objective verdict.
Arm0 fails the 0.3 m/15° criterion for five of seven items. Arm1 greatly improves sofa/loveseat but still misses coffee, wing and rug; arm2 moves TV and loveseat far away. The toggles do **not** alone close the gap. Neither the search-defect nor objective-defect rule can be established as a whole-layout verdict: the original is infeasible, the feasible variant changes a scripted relation, and the solver does not expose comparable complete-layout objective vectors. Further measurement should capture actual candidate-level scores including soft terms and winner decisions, then use a feasible reference and relations it satisfies.

## Restoration
Temporary `ed32e96e` solver diff and unlocked-retarget edit restored to HEAD; temporary harness removed; `pnpm --filter @keyif/scene-engine build` passed. No live calls or server restarts. Status equals the supplied pre-D3 list **except pre-existing untracked `out/`**, already present before D3 and retained for requested reports; no tracked user edits changed. Report and JSON under `out/` are untracked.
