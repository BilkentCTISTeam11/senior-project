# Detector wall sconce addition

## Request and behavior

The owner authorized adding wall sconces after M07 bedside fixtures were ignored because the detector's 61-class taxonomy lacked this class. Append `wall_sconce` (Turkish: aplik) at index 61, preserving every prior name, prompt and index. Catalog already has lighting.wall_sconce / SCONCE.

Label actual wall-mounted luminaires regardless of illumination; include visible fixture/backplate and arm, exclude unrelated mirror/furniture. Mirror reflections are not physical instances. Review M07 for both physical bedside sconces using stable IDs; preserve all unrelated owner edits, backups and revisions.

## Compatibility

Existing era4 exports must not acquire wall-sconce negatives implicitly. Introduce era5 as an explicit frozen transition from era4, preserving 40/48/58/61 historical scopes. Require verified snapshots and serving timestamp for new exports; fail closed before rollout. Legacy era4 tests should run against the reproducible historical 61-class file. Add regression coverage for 62-class identity, frozen scopes, missing snapshots, pending reviews and prompt/UI compatibility.

## Rollout

Verify live services and source first. Do not interrupt other reviewers or modify unrelated records. If a global snapshot requires stopping shared review services, use a private 62-class configuration for M07 only and document global rollout as pending; do not silently weaken export safeguards. Restart only M07 after saving, preserving backup retention; migrate labels through revision-checked API. No model training, app deployment, push or PR.

## Validation

Run synthetic detector-data tests and review UI checks. Inspect actual versus reflected M07 fixtures at enlarged crops; save only via normal API, verify resulting labels and class list. Remove temporary private pixels and tokens after inspection. Record exact deployed and deferred scope in this document.

## Implemented and validated (2026-11-01)

Independent architect approved the isolated M07 rollout and conservative era5 transition. Independent code reviewer found no correctness blocker and verified the historical 61-class JSON reconstructs byte-for-byte. The synthetic detector-data suite passed **260 tests and 132 subtests**, with **13 environment/platform-dependent skips**. No training was run.

- Committed taxonomy target: 62 classes; `wall_sconce` index 61; first 61 names/prompts unchanged. New class-file SHA256: `51a2bc5c9450b79413b65654e06d4545de5163e7e4d40761357e6f643dfde82d`.
- Era5 supports frozen 40/48/58/61 scopes, reviewed-frame preservation, all-home snapshot coverage, registry/hash checks and pending-review refusal. Global `served_from` remains unset; exports with this new package fail closed before coordinated rollout.
- M07 runs an isolated copy under the encrypted root at `.tmp/m07-wall-sconce/renoda_data`, with its own updated classes and Turkish UI search. Shared server source and other review services were preserved. Backup-retaining wrapper remains in use. A separate pre-restart labels backup was retained inside that private directory.
- M07 was read at revision **93**, including the owner's edits. The normal revision-checked API saved revision **94**, then returned exactly the saved record on a fresh read.
- All 60 M07 frames were checked for the new class. Added **20 positive boxes in 19 frames**: 3–5, 39–40, 42–46, 48–53, 55, 59–60. Two physical IDs: `m07_sconce_far` and `m07_sconce_near`. Enlarged crops and final overlays checked actual fixtures, complete mounting plates, clipping and reflected copies. Frame 54 contains the reflection only and received no positive sconce box.
- Every preexisting box was preserved exactly. Only the intended broad lamp/reflection ignore regions were replaced by the new positives and localized reflection ignores. Unrelated frames, reviewed/exhaustive flags, current finished flag and pending fields were preserved. The owner's current `finished=False` remains unchanged.

## Remaining coordinated rollout

The global era5 snapshot/serving transition is prepared but has **not** been executed, because it requires coordinating shared review-service downtime. Existing server era4 exports remain on their installed code/configuration; they do not include wall sconces as positives. When era5 is rolled out, explicit sconce positives can train even in conservatively frozen 61-class frames; those frames do not silently become negative evidence for absent sconces.

Do not replace shared server source with this package before arranging the all-home snapshot and rollout. Do not infer owner approval of M07 or start training from this annotation change.
