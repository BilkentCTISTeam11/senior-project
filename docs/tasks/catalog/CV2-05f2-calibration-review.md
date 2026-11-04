# CV2-05f2 review: record-level dHash calibration (79e2512, context 552ae10)

Reviewer: independent code review, 2026-10-29. Branch `feature/cv2-05f-run`, HEAD 552ae10. Nothing modified except this file; no server, pane %31, other worktree or database touched.

## Verdict: APPROVE

The criterion change is correct and matches S5 exactly. There are no blockers. Below are five suggestions and a few nits; none of them changes a result of the run already made.

## Evidence I ran

- `KEYIF_A_TOOLS=<scratchpad>/atools python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'` in `tools/catalog-cv2`: 104 tests OK, 2 skipped (scale test, plus the one the run log already counts).
- `KEYIF_SCALE=1 ... discover -p 'test_cv2_05f_scale.py'`: OK in 96 s. N=7299, accepted 7026, quarantined 273, flagged 69, bundle 60.9 MB, peak RSS 438 MiB (run log: 452 MiB, same figures otherwise). The run log numbers reproduce.
- Tools list: `shasum -a 256 cv2-05f-tools.sha256` = `2ed98d40...3ec3`, as the run log states. `git diff 79e2512~1 79e2512` on the list changes exactly two rows (`cv2-05f-screens.py` -> `c493e58e...`, `run-cv2-05f.py` -> `810faf8f...`); both digests match the files on disk. `fixture_cv2_05f.py` and the tests are not pinned tools (same as before), so leaving them off the list is consistent. 552ae10 does not touch the list or any pinned tool.
- Policy file: `shasum -a 256 cv2-05f-policy.json` = `276ccb73...5c17`, equal to the run log. `images` = {cap 10, threshold 4, minDistinct 2, minShortEdge 800}; this equals the template `tools/catalog-cv2/cv2-05f-policy.json` value (4). `calibration.criterion`, `referenceCount` 212 and `referencesSha256` agree with the run log. I could not open the server receipt (`eeb32fe4...`), so receipt-vs-policy is checked only through the run log figures (maxSafe 10, policy 4, 18 dropped in 17 records, distances 0x5, 1x2, 2x2, 3x6, 4x3 = 18): they are internally consistent and consistent with the policy.
- My own fuzz (scratchpad `rv05f-prop.py`, not committed): 20,000 random image sets (0-6 images, mixed sub-800 edges, duplicated shas, dHash distances 0-64), minDistinct 2 and 3, thresholds -1,0,2,4,10. `dropped_duplicates` count always equals `eligible - kept` of `image_distinctness` (0 mismatches). `images_near_duplicate` is monotone in the threshold for every minDistinct=2 case (0 violations), and I found non-monotone cases for minDistinct=3 (see S1).

## Does the rule match S5?

Yes. `record_level_safe_threshold` calls the very function S5 calls (`screens.images_near_duplicate`, `build-cv2-05f-manifest.py` line 263), with the same policy dict apart from the threshold, so the definition of "distinct" (greedy, sorted by (sha256, dhash), within `threshold` bits of a kept image is a duplicate), the minimum (`minDistinct`) and the sha-distinct precondition (`sha_distinct >= minimum`, which is S5's `image_set_insufficient` split) are identical by construction. Excluded images: calibration pre-filters references with `eligible_distinct_images` (sha-distinct, short edge >= minShortEdge), counts the rest in `excludedImages`, and `image_distinctness` then applies the same filter again (idempotent); S5 hands the unfiltered list to the same function, which filters identically. One difference, in the safe direction: calibration requires a hash for every reference image (`reference_image_hash_missing`), while S5 silently drops images with no hash from the sample.

## Largest-safe computation

Correct for the policy in force. Loop `cap..-1`, first threshold at which no record is blocked; -1 never merges, so it terminates; empty record list or records with fewer than 2 sha-distinct images return `cap` (they cannot be blocked; the precondition makes `images_near_duplicate` false) - tested. Ties/cap: equal-distance cases are handled by `<=` exactly as in S5; threshold = cap is reachable and tested (`cap` result). A threshold above the cap cannot pass because the largest safe value is at most the cap.

## Suggestions

1. **S1 (should fix, cheap): check the policy threshold directly, not `policy <= largestSafe`.** The `<=` test is equivalent only because blocking is monotone in the threshold for `minDistinct == 2` (blocked iff every other eligible image is within `t` bits of the first one in sort order). For `minDistinct >= 3` the greedy count is not monotone (fuzz found examples), so a threshold below the "largest safe" value could still block a record. Policy pins `minDistinct` 2, so nothing is wrong today, but the receipt's `maxSafeThreshold` suggests a stronger guarantee than it gives. Either assert `minDistinct == 2` in `_calibrate`, or test `not any(images_near_duplicate(images, policy))` for the actual policy threshold (and keep `maxSafeThreshold` as information).
2. **S2: `dropped_duplicates` re-implements the greedy loop** instead of sharing it with `image_distinctness`. They agree today (fuzz: 0 mismatches), but a later change to one will drift silently, and the receipt would then list duplicates S5 does not drop. Consider one helper returning kept and dropped, or a test that asserts `eligible - len(dropped) == kept` on random input (my fuzz is 15 lines).
3. **S3: the 9 dropped images at 3-4 bits are not shown to be re-encodes.** The policy `dhashNote` calls the dropped images "correct near-duplicates"; that is evidenced for the five distance-0 records only. 3-4 bits of a 64-bit dHash can also be two different shots of a plain product on white. The effect of a wrong drop is over-quarantine (`images_near_duplicate` only when fewer than 2 remain), not a bad accept, and the second pilot had 0 such quarantines, so this is low risk. A 5-minute look at the 9 receipt pairs (kept sha vs dropped sha) before the full-pool S5 would close it. Also note the calibration criterion is weak evidence for the value 4: `maxSafeThreshold` is the cap (10), so 4 is chosen by the template, not derived. The note says that; I only want the reader not to read the receipt as a derivation.
4. **S4: spec text is stale.** `CV2-05f-bulk-abo-pipeline.md` line 280 ("all image pairs of the 267 reviewed seed records stay distinct") and line 488(e) ("dHash threshold keeps all image pairs of the 267 distinct") still state the pair-level acceptance that this commit replaces. The run log records the decision, but the spec is the reference reviewers read. Add a one-line amendment pointing to 79e2512.
5. **S5: the scale test is a useful regression/scale smoke, not a check of the dHash change.** It runs the full drive + build on 7,299 synthetic candidates with the fake executor (real timings, memory and bundle size reproduced), but (a) the comment says "every reason class occurs" and nothing asserts it (e.g. that `images_near_duplicate`, `image_set_insufficient`, `bounds_invalid` are each present in `statuses`/reasons), so a regression that stops a class from firing would pass; (b) the "linear-looking time" claim in the docstring is only a 600 s ceiling; (c) it does not touch calibration. Adding the reason-class assertion makes it meaningful at no runtime cost.

## Test coverage of the change

- Old failure case: `test_calibration_is_record_level_a_re_encoded_pair_no_longer_fails_and_is_listed` (3-image record, distance-0 pair, `pairLevelMaxSafeThreshold == -1`, one dropped duplicate named) - good, it fails under the old rule.
- Step-down: `..._steps_the_threshold_down...` (4 refused with `largest_safe_2`, 2 accepted, nothing dropped at 2) - good, exercises the refusal path end to end.
- Pure functions: safe threshold (cap, 2, min over records, record with <2 images) and `dropped_duplicates` at 4, 2, -1 - good.
- Gaps (nits): no test that a threshold above the cap (e.g. 12) is refused; none for sub-800 or same-sha images inside `record_level_safe_threshold` (covered indirectly by the older ignore-test); the step-down test removes the earlier receipt with a conditional-expression statement (`os.remove(...) if ... else None`), which reads badly, an `if` is clearer.

## Nits

- `dhashHammingThreshold` is not range-checked: -5 or 2.5 passes (-5 behaves like -1; a string raises `TypeError` instead of a refusal). Consider `need(isinstance(t, int) and -1 <= t <= cap, ...)`.
- `raise ValueError('unreachable')` would also fire for `cap < -1`; a `need` on the cap would give a real error code.
- Policy `status` still says "Committed before the pilot; the pilot may not change it (2.3.7)". The policy was re-pinned between pilot 1 and pilot 2 (documented in the run log as a restage with the first base and pilot kept as attempt1). Say so in the status text so the file does not contradict the log.
- `keptSha256` in the receipt is the nearest kept image (ties by sha); fine, but name it "nearest kept" in the docstring.

## Good

Reusing `images_near_duplicate` instead of a parallel definition is the right call and is what makes the parity claim hold; the receipt now carries criterion, pair-level figure, policy value and the dropped list, so the choice is auditable; the step-down error code names the value the operator should use; the old pair-level figure is kept as information.
