# M9-4 P1d calibration spec rev 1: architect review (2026-11-14)

**Verdict: APPROVE WITH CHANGES** (5 BLOCK, 10 SHOULD, 2 NIT). The facts table F1-F8 checks out against the code (F4 `admin-access.ts:35-40` + `roles.guard.ts:44-47`; F5 `private-storage.service.ts:157`, `object-crops.ts:29-31`; F3 `room-match.service.ts:28`). The settled conflict (DB approval record, matcher does not read it in P1d) is **accepted**, for one reason the spec does not give: under the parent 3.6 rule (constant + `MATCHER_VERSION` bump) every approval would orphan every label, because 7.1 never mixes versions. That reason must go into 8.4 (finding 6).

## BLOCK

1. **"Owner-only" is enforced as "any SUPER_ADMIN".** The console supports several SUPER_ADMINs (`admin-team.controller.ts:308` counts "another super admin"; `bootstrap/admin.ts:86`). Any of them would see crops of the owner's home (spec :32). Fix: add env `ROOM_MATCH_CALIBRATION_ADMIN_IDS` (the owner's admin user id(s), default empty). A guard on the controller answers 404 `CALIBRATION_DISABLED` to every other admin, after `RolesGuard`. E2e: a second SUPER_ADMIN gets 404 on every route, including crop-url and export.
2. **The population does not equal the AUTO gate: it mixes score scales.** `entry.basis` is the group's flag (`proposal.ts:155`, `plan.ts:167` `scoredWithPhoto: hasPhoto`). The rank-1 candidate itself can still be scored without appearance (`score.ts:188-189`, `missingVector: 'size-only'`) and is held to the 0.70 bar (`plan.ts:133-135`). Those scores leave out the 0.4 appearance weight and are not comparable. Fix (7.1 and the snapshot): require `candidates[0].components.appearance !== null`, add a snapshot column `appearance_scored bool`, and test that a vendor product without a vector never counts.
3. **The LOO gate is empty at the minimum sample.** With exactly `MIN_N` = 5 objects, dropping any one leaves 4 < `MIN_N`, so `T_{-j}` never exists. Then `looN = 0`, and the rule "unstable when looPrecision < 0.90 **and looN >= 1**" (:82) passes the family with no validation at all. Fix: say that an undefined `T_{-j}` means j is not automatic. Mark the family `unstable` when `looN < MIN_N` (or require `n >= MIN_N + 1` before proposing). Add unit cases for n = 5 and n = 6.
4. **The same object counts twice across runs.** UNIQUE `(run_id, captured_id, product_id)` (:47) allows one object to be labelled again in each run of the same version: a doc edit opens a new run, and so does a crop re-upload (run key `schema.prisma` RoomMatchRun `@@unique([roomId, pass, docHash, cropHash, matcherVersion])`). "A group counts once" (:80) only holds inside one run. Fix: in 7.1, keep one row per `(room_id, captured_id, matcher_version)`, from the newest labelled run. The digest covers this deduplicated set. Unit test: the same object in two PHOTO runs yields n = 1.
5. **What "Onayla" means will change later without a new click.** The dialog says "matcher bu ayarı henüz okumuyor" (:91). After P1d-2 ships, the same ACTIVE row would turn AUTO on, and P1c already auto-applies AUTO (`matchPlan.ts:15`). The owner would have approved something inert and got a live behaviour. Fix: in P1d, call the status `APPROVED`, not `ACTIVE`. In 8.4, state that P1d-2 honours only a row approved through the P1d-2 dialog, whose wording says what will happen ("test hesaplarında otomatik yerleşir"), so a P1d approval never takes effect by itself.

## SHOULD

6. **Gaps in the 8.4 contract.**
   (a) The worker cannot read `users` (`infra/matcher-db-role.sql`, parent 11.5), so it cannot tell a test account from a customer for "AUTO only on test accounts". The API enqueuer must pass `autoAllowed` (flag + allowlist, `ROOM_MATCH_AUTO_PUBLIC` later) in the job data and the job id.
   (b) The population predicate (7.1) and `familyOf` must be one shared pure function, in `@keyif/jobs` or scene-schema, not in `apps/api/src/admin/...` (:106). Otherwise the worker's AUTO test drifts from the predicate used to label.
   (c) A threshold-only change must not bump `MATCHER_VERSION`. `tAuto` changes the tier only, never a score, and the config id goes into `params` and the job id.
   (d) Store `score` as `double precision`, not `real` (:46). Float4 rounding moves borderline `score >= T` comparisons and makes the digest depend on how floats are printed.
   (e) Amend parent 3.6 step 4 in the parent doc, so two specs do not disagree.
7. **The comparability key is too narrow.** Parent 11.7 open (a): the vector backfill or the embedder mount does **not** bump the version. So one `matcher_version` can hold runs scored with and without vectors, or with different embedder revisions. Fix: snapshot `run.catalogue_version` and the embedder model/revision from `run.params`. Report them per family, and refuse to propose (422 `MIXED_SCORING`) when the photo rows span more than one embedder revision.
8. **The crop shown may not be the crop that was scored.** A task checks `doc_hash` only (:55). After a crop re-upload, the PHOTO run's `crop_hash` no longer matches the current crops, so the owner would label a photo the matcher never saw. Fix: a PHOTO task and crop-url also require `run.cropHash === roomMatchCropSetHash(current MATCH crops)`; otherwise the task is stale.
9. **The consent re-check is a no-op outside production.** `assertConsent` goes through `ConsentStateService.allows`, which returns true when `DETECTOR_CONSENT_ENFORCED` is off (`consent-state.service.ts:42-46`, default off outside prod, :24-25). Fix: crop-url uses `isCurrent` over `consentChain('OBJECT_PHOTOS')`, so a current row is always required. E2e with enforcement off.
10. **`matchOnly` should reuse the existing table** (:60). Use `MATCH_ONLY_CATEGORY_SLUG` / `matchCategoryForCaptureKey` from `@keyif/scene-schema` (parent F16), not a new list.
11. **Parallel proposes race.** Two proposes can both supersede and then hit the partial unique index, which surfaces as a 500. Fix: `pg_advisory_xact_lock(hashtext('match-calibration:'||version))` in propose, approve and reject (same pattern as `admin-team.controller.ts:22`). Map P2002 to 409. The approve order is: lock, supersede the old ACTIVE/APPROVED row, then activate.
12. **The tuning statistics are biased and the page must say so.**
   - Below `T_choose`, the top-1 is the nearest-*size* product, not the best-looking one (`plan.ts:156-160`). Bands 0.50-0.60 in 7.5 therefore do not measure `T_choose`.
   - Approximate candidates are already filtered to `sizeRaw >= 0.5` (`plan.ts:158`), so the 0.30-0.50 bands in 9 are always empty. The view can only show whether to raise the floor, never lower it.
   - R1 has ground truth only for undecided questions, i.e. |score| below the current margin of 3.0.
13. **Prerequisites and wasted labelling.** F7 means no PHOTO proposal exists until the vector backfill runs and the operator bumps the version. State this as a prerequisite step, along with where the owner labels: the live DB needs a deploy with the flags on. SIZE-basis tasks never count, and the PHOTO re-run asks for the same objects again, so show PHOTO tasks by default and keep SIZE behind a filter.
14. **Be honest about tiny samples.** For n = 5-9 the rule needs every object positive, and `cpLower` at 5/5 is 0.55. The dialog should show n and `cpLower` first, with one sentence: "5-9 örnekte hepsi doğru olmalı; müşteri eşiği ~29 ardışık doğru". Compute `cpLower` and `publicEligible` on the same set, `score >= T`.
15. **Scope.** This is about 9 endpoints, a stats module, a keyboard labelling UI, the tuning view and Playwright. Split it: P1d-a (tasks, labels, crop-url, export, read-only threshold report) and P1d-b (propose/approve/reject, tuning view). Reviews stay small, and P1d-a delivers value while no PHOTO data exists yet.

## NIT

16. **Small fixes.**
   - Specify the order: `RolesGuard` 403 before the flag 404.
   - `created_by` FK `ON DELETE SET NULL`.
   - `evidence` holds aggregates only, never room or object ids, so deleting a room erases its rows (only counts remain).
   - A malformed uuid in the allowlist should disable the feature and log an error, not stop the API from booting on deploy.
   - Score CHECK 0..1.
   - For a merged curtain run, the task leader is the entry without `mergedInto`, whose deltas are against the run width (`proposal.ts:144-146`), not the smallest id.
17. **Missing tests.** All of 1-4 and 8-9; a CLEAR after `S` (bulk SKIP); digest stability across float formatting; export with a deleted source room (rows gone); the approve dialog wording (finding 5).
