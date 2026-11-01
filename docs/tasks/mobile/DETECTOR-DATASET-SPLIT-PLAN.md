# Detector dataset growth and rotating evaluation plan

Recorded: 2026-11-01. Source: Ulaş's decisions in the annotation conversation.
Status: planning record; no data roles, split manifests, exports or training runs changed.

## Owner's data collection plan

- Current inventory: 60 M videos (M01–M60).
- The owner intends to add 10 more M videos on top of those 60, potentially more. Seventy is a planned count, not an ingested or guaranteed count. New codes must follow the actual ingestion manifest; M61–M70 are not claimed to exist yet.
- Three additional stores are available for future filming. Their video counts are unknown; do not assume an equal number of videos per store or allocate their codes in advance.
- The additional stores are a reserve for future dataset expansion and evaluation. Their final allocation, including any permanently held-out external store, has not been decided.

## Owner's rotating 3/1/1 plan

Divide the eligible M dataset into five groups. In each run, use three groups for training, one for validation, and one for testing. Rotate roles so that every group serves as test once, validation once, and training three times over five independent runs.

This uses every eligible video in all three roles **across separate runs**. Within a run, train, validation and test must be disjoint.

An illustrative role schedule (group membership is not assigned):

| Run | Training groups | Validation group | Test group |
|---|---|---|---|
| 1 | G1, G2, G3 | G4 | G5 |
| 2 | G2, G3, G4 | G5 | G1 |
| 3 | G3, G4, G5 | G1 | G2 |
| 4 | G4, G5, G1 | G2 | G3 |
| 5 | G5, G1, G2 | G3 | G4 |

For exactly 70 videos in equal groups, this means 14 videos per group and **42 train / 14 validation / 14 test per run**. For 60, it means 36/12/12. The rotating 3/1/1 ratio is 60%/20%/20%; it differs from the earlier proposed one-time 50/10/10 split. Actual groups may need unequal video counts to preserve scene independence and balance frames/classes.

## Implementation rules for a valid comparison

These are methodological constraints for implementing the owner's plan, not claims that a split has been performed.

1. Group by capture relationships, not consecutive M codes or random frames. Keep every frame of a video together. Videos showing the same physical products, showroom setup or overlapping scan route belong to the same group; merge connected overlaps rather than allowing them to cross splits.
2. Record store/site and scene/physical-product grouping in a versioned manifest. Balance groups by usable frame counts, class coverage and difficulty where the grouping constraints permit it. Ten videos do not necessarily have the same weight as another ten videos.
3. Start every run independently from the same declared initialization/pretrained checkpoint. Do not carry weights, optimizer state, fitted data statistics or run-specific caches from another fold that has already trained on the current test group. Public-data sources must also respect the declared split and duplicate checks.
4. Use the validation group for checkpoint selection, thresholds and other declared tuning. Freeze each run's choices before reading its test results. Do not repeatedly tune against the five test results; that would turn those results into development feedback. If hyperparameter search itself is to be evaluated, specify nested/grouped validation separately.
5. Report each run and aggregate results, with per-class coverage and variation. Report both the grouping unit and which stores were seen during training; rotating results from overlapping stores do not establish generalization to an unseen store or home.
6. All evaluation videos need reviewed labels. A role assignment is not evidence that annotation is complete or approved. Keep annotation-quality checks independent of model predictions, and retain split/annotation version provenance.
7. Any final model trained on all eligible M videos has no untouched internal M test group left. Reserve fresh, never-used store/home data if a final independent generalization test is required. Whether one or more of the three extra stores will serve that role remains an open owner decision.

## Existing pipeline boundary

The current exporter provides a single training/validation configuration through `owner.val_codes`; the dedicated test-export path enforces held-out-home/site rules. It does not yet implement the five-run M-store schedule above. A future implementation must use explicit per-run manifests/configurations and retain the existing leakage safeguards, rather than relabelling a store as a home or silently bypassing site checks.

The 62-class taxonomy rollout and historical class-scope snapshots are separate from this split plan. Rotating a video's role must not broaden its reviewed class scope or silently create negative labels for newly added classes.

## Next planning step

After the new videos are ingested and the additional stores' inventory is known, build a counts-only inventory of sites, videos, usable frames and scene-overlap groups. Propose concrete five-group memberships for review before changing roles or launching training. Do not assign M51–M60 permanently to validation/test merely from their numbering; the owner's latest plan rotates eligible groups.

Methodological reference: [scikit-learn grouped cross-validation guidance](https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-iterators-for-grouped-data).
